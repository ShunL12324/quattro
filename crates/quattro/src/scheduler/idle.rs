//! Track idle sessions and park their processes once the engine-specific grace period expires.

use std::collections::HashMap;
use std::sync::Arc;
use std::sync::PoisonError;
use std::time::Instant;

use crate::app::App;
use crate::engine;
use crate::model::Member;
use crate::runtime::places;

/// A member not working whose engine still holds it in memory: since when, and on which engine
/// (the one whose process it is, should the member's engine change meanwhile).
pub struct Idle {
    pub engine: String,
    pub since: Instant,
    /// Its engine has just worked, so it surely is in memory (unknown for one of a previous daemon).
    pub live: bool,
}

impl Idle {
    pub fn now(engine: &str, live: bool) -> Self {
        Self { engine: engine.to_string(), since: Instant::now(), live }
    }
}

/// Members not working when the daemon starts count as idle from now: sessions a previous daemon
/// left live are put away after a while too.
pub(super) fn idle_from_start(app: &Arc<App>) {
    let members: Vec<Member> = {
        let db = app.db();
        let groups = db.groups().unwrap_or_default();
        groups.iter().flat_map(|g| db.members(g.id).unwrap_or_default()).collect()
    };
    let running = app.running.lock().unwrap_or_else(PoisonError::into_inner);
    let mut idle = app.idle.lock().unwrap_or_else(PoisonError::into_inner);
    for m in members.into_iter().filter(|m| !running.contains_key(&m.id)) {
        idle.entry(m.id).or_insert_with(|| Idle::now(&m.engine, false));
    }
}

/// The idle members whose engine process is put away now: idle for their engine's
/// [`engine::park_after`] (its conversation is kept; the next message brings it back). A shared
/// process counts from its most recently idle member, so one member idle for long does not take
/// it from another that just finished. While memory is `short` they all go sooner,
/// `paused` members at once (a shared process once nobody else needs it).
fn due_to_park(
    idle: &HashMap<i64, Idle>,
    running: impl Fn(i64) -> bool,
    paused: impl Fn(i64) -> bool,
    now: Instant,
    short: bool,
) -> Vec<i64> {
    let after = |engine: &str| if short { places::PARK_SHORT } else { engine::park_after(engine) };
    let mut latest: HashMap<&str, Instant> = HashMap::new();
    for (_, i) in idle.iter().filter(|(id, i)| engine::shared_process(&i.engine) && !paused(**id)) {
        let at = latest.entry(i.engine.as_str()).or_insert(i.since);
        *at = (*at).max(i.since);
    }
    idle.iter()
        .filter(|(id, i)| {
            let shared = latest.get(i.engine.as_str()).copied();
            if running(**id) || (paused(**id) && shared.is_none()) {
                return !running(**id);
            }
            let since = shared.unwrap_or(i.since);
            now.saturating_duration_since(since) >= after(&i.engine)
        })
        .map(|(id, _)| *id)
        .collect()
}

pub(super) fn park_idle(app: &Arc<App>) {
    let short = places::short(app);
    let paused = app.db().paused_members().unwrap_or_default();
    let due: Vec<i64> = {
        let running = app.running.lock().unwrap_or_else(PoisonError::into_inner);
        let mut idle = app.idle.lock().unwrap_or_else(PoisonError::into_inner);
        let due = due_to_park(&idle, |id| running.contains_key(&id), |id| paused.contains(&id), Instant::now(), short);
        for id in &due {
            idle.remove(id);
        }
        due
    };
    for id in due {
        // the member may have left meanwhile
        if let Ok(m) = app.db().member(id) {
            let app = app.clone();
            tokio::spawn(async move {
                if !engine::park(&m).await {
                    still_there(&app, &m);
                }
            });
        }
    }
}

/// An idle member's engine could not be put away yet: it is looked at again after a while, unless a
/// turn has begun meanwhile (its end counts then).
pub(super) fn still_there(app: &App, m: &Member) {
    let running = app.running.lock().unwrap_or_else(PoisonError::into_inner);
    if !running.contains_key(&m.id) {
        let mut idle = app.idle.lock().unwrap_or_else(PoisonError::into_inner);
        idle.entry(m.id).or_insert_with(|| Idle::now(&m.engine, true));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    /// An hour from now: on Windows an `Instant` cannot lie before the computer's start, and the tests
    /// look back from here.
    fn later() -> Instant {
        Instant::now() + Duration::from_secs(3600)
    }

    fn idle_for(now: Instant, engine: &str, minutes: u64) -> Idle {
        Idle { engine: engine.into(), since: now.checked_sub(Duration::from_secs(minutes * 60)).unwrap(), live: true }
    }

    fn sorted(mut ids: Vec<i64>) -> Vec<i64> {
        ids.sort();
        ids
    }

    #[test]
    fn each_engine_is_put_away_after_its_own_idle_time() {
        let now = later();
        let idle: HashMap<i64, Idle> = [
            (1, idle_for(now, "agy", 1)),
            (2, idle_for(now, "agy", 2)),
            (3, idle_for(now, "claude", 2)),
            (4, idle_for(now, "claude", 3)),
            (5, idle_for(now, "codex", 9)),
            (6, idle_for(now, "other", 10)),
        ]
        .into();
        assert_eq!(sorted(due_to_park(&idle, |_| false, |_| false, now, false)), vec![2, 4, 6]);
        // a member working again is not put away
        assert_eq!(sorted(due_to_park(&idle, |id| id == 4, |_| false, now, false)), vec![2, 6]);
        // while memory is short they go after seconds, whatever their engine
        assert_eq!(sorted(due_to_park(&idle, |_| false, |_| false, now, true)), vec![1, 2, 3, 4, 5, 6]);
        let just = HashMap::from([(1, idle_for(now, "claude", 0))]);
        assert!(due_to_park(&just, |_| false, |_| false, now, true).is_empty());
    }

    #[test]
    fn a_shared_process_waits_for_its_most_recently_idle_member() {
        let now = later();
        // codex member 1 idle for long, member 2 finished a minute ago: the app-server stays
        let mut idle: HashMap<i64, Idle> =
            [(1, idle_for(now, "codex", 30)), (2, idle_for(now, "codex", 1)), (3, idle_for(now, "claude", 5))].into();
        assert_eq!(due_to_park(&idle, |_| false, |_| false, now, false), vec![3]);
        // all of them idle long enough: put away together
        idle.insert(2, idle_for(now, "codex", 10));
        assert_eq!(sorted(due_to_park(&idle, |_| false, |_| false, now, false)), vec![1, 2, 3]);
    }

    #[test]
    fn paused_members_are_put_away_at_once() {
        let now = later();
        let mut idle: HashMap<i64, Idle> =
            [(1, idle_for(now, "claude", 0)), (2, idle_for(now, "codex", 0)), (3, idle_for(now, "codex", 0))].into();
        // codex member 3 of another project has just worked: the process they share stays
        assert_eq!(due_to_park(&idle, |_| false, |id| id < 3, now, false), vec![1]);
        idle.remove(&3);
        assert_eq!(sorted(due_to_park(&idle, |_| false, |id| id < 3, now, false)), vec![1, 2]);
        assert!(due_to_park(&idle, |_| true, |_| true, now, false).is_empty(), "a turn at work ends first");
    }
}
