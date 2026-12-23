//! Which sessions run now. Asked after every write and every ended run; nothing polls.

use crate::flow::{self, Given};
use crate::store::Store;

/// Starts what may start with at most `max` runs at a time, the longest waiting first.
pub fn start(store: &Store, max: usize) -> rusqlite::Result<Vec<Given>> {
    store.write(|tx| {
        let free = max.saturating_sub(tx.running()?);
        let mut started = Vec::new();
        for session in tx.ready()?.into_iter().take(free) {
            started.extend(flow::begin(tx, session)?);
        }
        Ok(started)
    })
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
        let first = start(&store, 3).unwrap();
        assert_eq!(first.iter().map(|g| Id(g.session.post)).collect::<Vec<_>>(), posts[..3]);
        assert!(start(&store, 3).unwrap().is_empty());
        // a session runs once at a time, also when more comes for it
        act("s", Act::Say { post: posts[0], parent: None, body: "more".into() });
        flow::end(&store, first[1].session.id, first[1].turn, &[], None).unwrap();
        let next = start(&store, 3).unwrap();
        assert_eq!(next.iter().map(|g| Id(g.session.post)).collect::<Vec<_>>(), [posts[3]]);
    }
}
