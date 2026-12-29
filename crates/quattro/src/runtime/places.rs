//! Who begins a turn now: everyone with messages. How much runs on this computer at once is the
//! boss's to decide, so nothing here looks at its memory or counts members.
//!
//! Only a daemon started with `--max-running` has a limit (0: nobody is woken, for tests). A lead the
//! boss writes to does not wait for it either. Else first those the boss wrote to, then the project,
//! and in it the thread, with the fewest at work. A member that waits says so ([`Held`],
//! crate::work::waiting). A turn that runs is never stopped.

use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, MutexGuard, PoisonError};

use anyhow::Result;

use crate::app::App;
use crate::model::{Member, Waiting, now};

/// A member whose turn waits for a place.
#[derive(Clone, Debug)]
pub struct Held {
    group: i64,
    since: String,
}

#[derive(Default)]
pub struct Places {
    held: Mutex<HashMap<i64, Held>>,
}

impl Places {
    fn held(&self) -> MutexGuard<'_, HashMap<i64, Held>> {
        self.held.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The place a member waits for, as what it waits on.
    pub fn waited_for(&self, member: i64, max: usize) -> Option<Waiting> {
        let h = self.held().get(&member)?.clone();
        let what = format!("a free place: {max} turns run already");
        Some(Waiting { kind: "place".into(), what, since: h.since, until: None, wakeup: None, card: None, pid: None })
    }
}

/// What runs now.
#[derive(Default)]
struct Load {
    turns: usize,
    /// Turns by thread (a main chat is one), and by project.
    threads: HashMap<i64, usize>,
    projects: HashMap<i64, usize>,
}

impl Load {
    fn of(app: &App) -> Self {
        let mut l = Self::default();
        for h in app.running.lock().unwrap_or_else(PoisonError::into_inner).values() {
            l.add(h.group, h.project_id);
        }
        l
    }

    fn add(&mut self, group: i64, project_id: i64) {
        self.turns += 1;
        *self.threads.entry(group).or_default() += 1;
        *self.projects.entry(project_id).or_default() += 1;
    }
}

/// A member with messages, and what decides when it is its turn.
struct Next {
    member: Member,
    project_id: i64,
    /// The boss wrote to it.
    boss: bool,
    /// The oldest message that waits.
    first: i64,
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
        next.push(Next { project_id: g.project_id.unwrap_or(g.id), boss, first, member });
    }
    let mut load = Load::of(app);
    let mut held = HashMap::new();
    let mut started = HashSet::new();
    let before = app.places.held().clone();
    while let Some(i) = first_of(&next, &load) {
        let n = next.swap_remove(i);
        let never_waits = n.boss && n.member.is_lead;
        if load.turns >= max && !never_waits {
            let since = before.get(&n.member.id).map_or_else(now, |h| h.since.clone());
            held.insert(n.member.id, Held { group: n.member.group_id, since });
        } else {
            // (one that cannot start holds up nobody else)
            if let Err(e) = begin(&n.member) {
                eprintln!("quattro: starting a turn of {}: {e:#}", n.member.name);
                continue;
            }
            load.add(n.member.group_id, n.project_id);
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
        let (thread, project) = (at_work(&load.threads, n.member.group_id), at_work(&load.projects, n.project_id));
        (!n.boss, project, thread, n.first)
    })
}
