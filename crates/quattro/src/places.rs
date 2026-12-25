//! Who may begin a turn now. Turns are engine processes, so what counts is the memory this computer
//! has left, not a number of members:
//!
//! - the boss writes to a lead, of a project or of a thread: it never waits;
//! - up to [`ALWAYS`] turns run whatever else fills the computer;
//! - beyond that a turn begins while memory for it is free with a reserve left ([`crate::memory`]).
//!   One begun a moment ago takes its share only bit by bit, so what it will still take is counted;
//! - `--max-running` is the most there ever are (0: nobody is woken, for tests).
//!
//! Who waits longest is not always next: first those the boss wrote to, then the project, and in
//! it the thread, with the fewest at work. A member that waits says so ([`Held`], crate::waiting), and
//! members at rest are put away sooner meanwhile ([`PARK_SHORT`]). A turn that runs is never stopped.
//! While an update waits (crate::handover), members whose engine cannot be handed over start nothing.

use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use anyhow::Result;

use crate::app::App;
use crate::memory::Free;
use crate::model::{Member, Waiting, now};

/// Turns that run however little memory is free: the team is never stopped for good by what else
/// runs on the computer.
const ALWAYS: usize = 4;
/// What a member at work takes, measured with 40 of them: about 110 MB of RAM and 310 MB promised.
const RAM: u64 = 150 << 20;
const PROMISED: u64 = 350 << 20;
/// How long a turn takes to grow to that.
const GROWS: Duration = Duration::from_secs(60);
/// While memory is short, a member at rest is put away after this.
pub const PARK_SHORT: Duration = Duration::from_secs(20);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Why {
    Memory,
    Limit,
    Update,
}

/// A member whose turn waits for a place.
#[derive(Clone, Debug)]
pub struct Held {
    group: i64,
    why: Why,
    since: String,
}

#[derive(Default)]
pub struct Places {
    held: Mutex<HashMap<i64, Held>>,
    #[cfg(test)]
    pub free: Mutex<Option<Free>>,
}

impl Places {
    fn held(&self) -> MutexGuard<'_, HashMap<i64, Held>> {
        self.held.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The place a member waits for, as what it waits on.
    pub fn waited_for(&self, member: i64, max: usize) -> Option<Waiting> {
        let h = self.held().get(&member)?.clone();
        let (kind, what) = match h.why {
            Why::Memory => ("memory", "a free place: this computer is short of memory".to_string()),
            Why::Limit => ("place", format!("a free place: {max} turns run already")),
            Why::Update => ("update", "the update".to_string()),
        };
        Some(Waiting { kind: kind.into(), what, since: h.since, until: None, wakeup: None, card: None, pid: None })
    }
}

fn free(_app: &App) -> Free {
    #[cfg(test)]
    return _app.places.free.lock().unwrap().unwrap_or_else(crate::memory::unknown);
    #[cfg(not(test))]
    crate::memory::free()
}

/// What runs now.
struct Load {
    free: Free,
    turns: usize,
    /// Members' shares that turns begun a moment ago have still to take.
    growing: f64,
    /// Turns by thread (a main chat is one), and by project.
    threads: HashMap<i64, usize>,
    projects: HashMap<i64, usize>,
}

impl Load {
    fn of(app: &App) -> Self {
        let mut l = Self { free: free(app), turns: 0, growing: 0.0, threads: HashMap::new(), projects: HashMap::new() };
        for h in app.running.lock().unwrap_or_else(PoisonError::into_inner).values() {
            l.add(h.group, h.project, h.begun.map_or(0.0, |at| still_to_take(at.elapsed())));
        }
        l
    }

    fn add(&mut self, group: i64, project: i64, growing: f64) {
        self.turns += 1;
        self.growing += growing;
        *self.threads.entry(group).or_default() += 1;
        *self.projects.entry(project).or_default() += 1;
    }

    fn fits(&self, more: f64) -> bool {
        let shares = self.growing + more;
        let left = |free: u64, share: u64| free as f64 >= self.free.reserve() as f64 + shares * share as f64;
        left(self.free.ram, RAM) && left(self.free.promised, PROMISED)
    }

    /// Why one more turn has to wait; `more`: what it takes, in members' shares.
    fn refuses(&self, more: f64, max: usize) -> Option<Why> {
        if self.turns >= max {
            Some(Why::Limit)
        } else if self.turns < ALWAYS || self.fits(more) {
            None
        } else {
            Some(Why::Memory)
        }
    }
}

fn still_to_take(age: Duration) -> f64 {
    1.0 - (age.as_secs_f64() / GROWS.as_secs_f64()).min(1.0)
}

/// Whether the next member would find no memory.
pub fn short(app: &App) -> bool {
    !Load::of(app).fits(1.0)
}

/// A member with messages, and what decides when it is its turn.
struct Next {
    member: Member,
    project: i64,
    /// The boss wrote to it.
    boss: bool,
    /// The oldest message that waits.
    first: i64,
    /// Its engine still holds it: it takes no more than it has.
    live: bool,
}

/// Begins the turns there is a place for, and keeps who waits for one.
pub fn give(app: &App, members: Vec<Member>, mut begin: impl FnMut(&Member) -> Result<()>) -> Result<()> {
    let max = app.cfg.max_running;
    if max == 0 {
        return Ok(());
    }
    let mut next = vec![];
    for member in members {
        let db = app.db();
        let g = db.group(member.group_id)?;
        let (boss, first) = db.wakes(member.id)?;
        drop(db);
        let live = app.idle.lock().unwrap_or_else(PoisonError::into_inner).get(&member.id).is_some_and(|i| i.live);
        next.push(Next { project: g.project.unwrap_or(g.id), boss, first, live, member });
    }
    let mut load = Load::of(app);
    let updating = app.draining();
    let mut held = HashMap::new();
    let mut started = HashSet::new();
    let before = app.places.held().clone();
    while let Some(i) = first_of(&next, &load) {
        let n = next.swap_remove(i);
        let more = if n.live { 0.0 } else { 1.0 };
        let never_waits = n.boss && n.member.is_lead;
        let update = updating && !crate::engine::adoptable(&n.member.engine);
        if update && never_waits {
            // the boss is not kept waiting: the switch comes now
            app.handover.at_once();
        }
        let refused = || load.refuses(more, max).filter(|_| !never_waits);
        if let Some(why) = update.then_some(Why::Update).or_else(refused) {
            let since = before.get(&n.member.id).map_or_else(now, |h| h.since.clone());
            held.insert(n.member.id, Held { group: n.member.group_id, why, since });
        } else {
            begin(&n.member)?;
            load.add(n.member.group_id, n.project, more);
            started.insert(n.member.id);
        }
    }
    let waiting: Vec<i64> = held.keys().copied().collect();
    // who no longer waits for a place, but did not begin a turn (that says so itself)
    let over: HashSet<i64> =
        before.iter().filter(|(id, _)| !held.contains_key(id) && !started.contains(id)).map(|(_, h)| h.group).collect();
    *app.places.held() = held;
    for id in waiting {
        let w = app.places.waited_for(id, max);
        // (written only when it changed)
        let changed = app.db().set_waiting(id, w.as_ref())?;
        if let Some(m) = changed {
            app.emit_member(&m);
        }
    }
    for g in over {
        app.waiting_changed(g);
    }
    Ok(())
}

/// Whose turn it is: those the boss wrote to, then where the fewest are at work, then the oldest
/// message.
fn first_of(next: &[Next], load: &Load) -> Option<usize> {
    let at_work = |of: &HashMap<i64, usize>, id: i64| of.get(&id).copied().unwrap_or(0);
    (0..next.len()).min_by_key(|i| {
        let n = &next[*i];
        let (thread, project) = (at_work(&load.threads, n.member.group_id), at_work(&load.projects, n.project));
        (!n.boss, project, thread, n.first)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::memory::GB;

    fn load(free_gb: u64, turns: usize, growing: f64) -> Load {
        let free = Free { ram: free_gb * GB, promised: 60 * GB, total: 32 * GB };
        Load { free, turns, growing, threads: HashMap::new(), projects: HashMap::new() }
    }

    #[test]
    fn memory_decides_with_a_few_always_and_a_limit() {
        assert_eq!(load(12, 40, 0.0).refuses(1.0, 64), None);
        assert_eq!(load(4, 10, 0.0).refuses(1.0, 64), Some(Why::Memory), "the reserve stays");
        assert_eq!(load(4, 10, 0.0).refuses(0.0, 64), None, "one still held in memory takes no more");
        assert_eq!(load(1, 3, 0.0).refuses(1.0, 64), None, "a few always run");
        assert_eq!(load(60, 64, 0.0).refuses(1.0, 64), Some(Why::Limit));
        assert_eq!(load(1, 2, 0.0).refuses(1.0, 2), Some(Why::Limit), "a limit below the few holds");
        // 12 GB free leaves 8 beside the reserve: about 54 shares, those still to be taken among them
        assert_eq!(load(12, 60, 50.0).refuses(1.0, 99), None);
        assert_eq!(load(12, 60, 54.0).refuses(1.0, 99), Some(Why::Memory));
        let promised = Load { free: Free { promised: 4 * GB, ..load(30, 0, 0.0).free }, ..load(30, 9, 0.0) };
        assert_eq!(promised.refuses(1.0, 64), Some(Why::Memory), "RAM unused, but none can be asked for");
        assert_eq!([0, 30, 60, 900].map(|s| still_to_take(Duration::from_secs(s))), [1.0, 0.5, 0.0, 0.0]);
    }
}
