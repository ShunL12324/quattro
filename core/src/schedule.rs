//! Which sessions run now. Asked after every write and every ended run; nothing polls.

use crate::flow::{self, Given};
use crate::store::{Ready, Store, Tx};

/// So many more may run when the boss caused them: talking to someone does not wait for a place.
const FOR_THE_BOSS: usize = 2;

/// Starts what may start with at most `max` runs at a time. What each is told is read (`tell`) in the write in which
/// it starts: what comes later is not in that, and goes to the run on the way.
pub fn start_told<T>(store: &Store, max: usize, tell: impl Fn(&Tx, &Given) -> T) -> rusqlite::Result<Vec<(Given, T)>> {
    store.write(|tx| {
        let mut started = Vec::new();
        while let Some(next) = due(&tx.ready()?, &tx.running()?, max) {
            if let Some(project) = tx.project_of_post(next.post)?
                && tx.check_folder(&project)?
            {
                continue;
            }
            let Some(given) = flow::begin(tx, next)? else { break };
            let told = tell(tx, &given);
            started.push((given, told));
        }
        Ok(started)
    })
}

#[cfg(test)]
pub fn start(store: &Store, max: usize) -> rusqlite::Result<Vec<Given>> {
    Ok(start_told(store, max, |_, _| ())?.into_iter().map(|(given, ())| given).collect())
}

/// Who runs next, if there is a place: what the boss caused, then moderators, then the rest. Among those,
/// the post with the fewest runs (`running`: the post of each run), then whoever waits longest.
fn due<'a>(ready: &'a [Ready], running: &[i64], max: usize) -> Option<&'a Ready> {
    let rank = |r: &Ready| match (r.boss, r.moderates) {
        (true, _) => 0,
        (_, true) => 1,
        _ => 2,
    };
    let in_post = |post: i64| running.iter().filter(|p| **p == post).count();
    ready
        .iter()
        .filter(|r| running.len() < if r.boss { max + FOR_THE_BOSS } else { max })
        .min_by_key(|r| (rank(r), in_post(r.post), r.since))
}

/// Runs at a time: one for each 4 GB of memory, 3 to 12 (a Claude Code session takes 0.3 to 0.6 GB).
pub fn max_running() -> usize {
    let mut system = sysinfo::System::new();
    system.refresh_memory();
    usize::try_from(system.total_memory() / (4 << 30)).unwrap_or(3).clamp(3, 12)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::contract::{Act, Id, Request};
    use crate::model::Who;

    #[test]
    fn the_longest_waiting_first_and_never_more_than_fit() {
        let (store, dir) = (Store::memory(), tempfile::tempdir().unwrap());
        let act = |key: &str, act: Act| flow::act(&store, Who::Boss, &Request { key: key.into(), act }).unwrap().id;
        let project = act("p", Act::Project { path: dir.path().to_string_lossy().into_owned() });
        let posts: Vec<Id> = (0..5)
            .map(|i| act(&format!("{i}"), Act::Post { project, body: format!("post {i}"), origin: None }))
            .collect();
        // (the boss caused them: two more than fit)
        let first = start(&store, 1).unwrap();
        assert_eq!(first.iter().map(|g| Id(g.session.post)).collect::<Vec<_>>(), posts[..3]);
        assert!(start(&store, 1).unwrap().is_empty());
        // a session runs once at a time, also when more comes for it
        act("s", Act::Say { post: posts[0], parent: None, body: "more".into() });
        flow::end(&store, first[1].session.id, first[1].turn, None).unwrap();
        let next = start(&store, 1).unwrap();
        assert_eq!(next.iter().map(|g| Id(g.session.post)).collect::<Vec<_>>(), [posts[3]]);
    }

    #[test]
    fn who_is_next() {
        let ready = |since: i64, post: i64, boss: bool, moderates: bool| Ready {
            session: since,
            post,
            work: None,
            boss,
            moderates,
            since,
        };
        let all = [
            ready(1, 1, false, false),
            ready(2, 1, false, false),
            ready(3, 2, false, false),
            ready(4, 1, false, true),
            ready(5, 1, true, false),
        ];
        let (mut left, mut running, mut order) = (all.to_vec(), vec![], vec![]);
        while let Some(next) = due(&left, &running, 9).cloned() {
            left.retain(|r| r.since != next.since);
            running.push(next.post);
            order.push(next.since);
        }
        assert_eq!(order, [5, 4, 3, 1, 2], "the boss's, the moderator's, then posts in turn");
        assert_eq!(due(&all[..4], &[7, 8, 9], 3).map(|r| r.since), None);
        assert_eq!(due(&all, &[7, 8, 9, 9], 3).map(|r| r.since), Some(5));
        assert_eq!(due(&all, &[7, 8, 9, 9, 9], 3).map(|r| r.since), None);
    }
}
