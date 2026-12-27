//! Per-group snapshot caching, partial first-scan streaming, parallel scan execution, and per-root memoization.

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use anyhow::Result;

use super::{Changes, FileChange, History, MAX_ROOTS, Root, canon, discover, inspect};

/// Repositories read at the same time (so also the git processes).
const MAX_WORKERS: usize = 8;

/// How long a first request waits for the whole result before it takes what is ready.
const FIRST_WAIT: Duration = Duration::from_millis(100);

#[derive(Default)]
pub struct Cache {
    groups: Mutex<HashMap<i64, Arc<GroupChanges>>>,
}

/// When a scan began, and what it found.
type Scanned = (Instant, Arc<Changes>);

struct GroupChanges {
    dir: PathBuf,
    latest: Arc<Mutex<Option<Scanned>>>,
    /// Held during a scan, with what it can reuse from the one before.
    scan: Arc<tokio::sync::Mutex<Memo>>,
    /// The first scan's repositories so far, in display order.
    partial: tokio::sync::watch::Sender<Arc<Changes>>,
    invalidated: Mutex<Instant>,
}

impl GroupChanges {
    async fn refresh(&self, since: Instant, previous: Option<Instant>) -> Result<Arc<Changes>> {
        // Concurrent opens share one scan. A turn ending mid-scan queues a newer one.
        let mut memo = self.scan.clone().lock_owned().await;
        let since = since.max(*self.invalidated.lock().unwrap());
        let latest = self.latest.lock().unwrap().clone();
        if let Some((started, roots)) = &latest
            && *started >= since
            && Some(*started) != previous
        {
            return Ok(roots.clone());
        }
        let started = Instant::now();
        let dir = self.dir.clone();
        let first = latest.is_none();
        let (latest, partial) = (self.latest.clone(), self.partial.clone());
        // (the scan keeps the lock, also when nobody waits for it any more, and until its result is
        // stored: who waits for the lock finds it, and does not scan again)
        let roots = tokio::task::spawn_blocking(move || {
            let roots = Arc::new(collect_with(&dir, &mut memo, |ready| {
                if first {
                    partial.send_replace(Arc::new(Changes { roots: ready.to_vec(), roots_hidden: 0 }));
                }
            }));
            *latest.lock().unwrap() = Some((started, roots.clone()));
            partial.send_replace(Default::default());
            roots
        })
        .await?;
        Ok(roots)
    }

    fn background(self: Arc<Self>, since: Instant) -> tokio::task::JoinHandle<Result<Arc<Changes>>> {
        tokio::spawn(async move {
            let result = self.refresh(since, None).await;
            if let Err(err) = &result {
                eprintln!("quattro: refreshing changes: {err}");
            }
            result
        })
    }

    /// The first result: all of it if that is quick, else the repositories ready by then.
    async fn first(self: Arc<Self>, since: Instant) -> Result<Snapshot> {
        let mut partial = self.partial.subscribe();
        let mut scan = self.background(since);
        let some = async {
            tokio::time::sleep(FIRST_WAIT).await;
            partial.wait_for(|c| !c.roots.is_empty()).await.map(|c| c.clone())
        };
        tokio::select! {
            changes = &mut scan => Ok(Snapshot { changes: changes??, stale: false, partial: false }),
            Ok(changes) = some => Ok(Snapshot { changes, stale: true, partial: true }),
        }
    }
}

/// What a request for a group's changes gets.
pub struct Snapshot {
    pub changes: Arc<Changes>,
    /// A newer result is on its way: ask again with `fresh`.
    pub stale: bool,
    /// The first scan is not over: more repositories follow.
    pub partial: bool,
}

impl Cache {
    pub async fn get(&self, id: i64, dir: PathBuf, fresh: bool) -> Result<Snapshot> {
        let group = {
            let mut groups = self.groups.lock().unwrap();
            if groups.get(&id).is_none_or(|g| g.dir != dir) {
                groups.insert(
                    id,
                    Arc::new(GroupChanges {
                        dir,
                        latest: Default::default(),
                        scan: Default::default(),
                        partial: Default::default(),
                        invalidated: Mutex::new(Instant::now()),
                    }),
                );
            }
            groups[&id].clone()
        };
        let whole = |changes| Snapshot { changes, stale: false, partial: false };
        let since = Instant::now() - Duration::from_secs(2);
        let cached = group.latest.lock().unwrap().clone();
        let Some((started, changes)) = cached else {
            return if fresh { Ok(whole(group.refresh(since, None).await?)) } else { group.first(since).await };
        };
        if fresh {
            // Refresh even when a file changed just after the last snapshot. If another
            // reader already refreshed that snapshot, share its result.
            return Ok(whole(group.refresh(since, Some(started)).await?));
        }
        let stale = started < since || started < *group.invalidated.lock().unwrap();
        if stale {
            group.background(since);
        }
        Ok(Snapshot { changes, stale, partial: false })
    }

    pub fn turn_ended(&self, id: i64) {
        if let Some(group) = self.groups.lock().unwrap().get(&id).cloned() {
            let since = Instant::now();
            *group.invalidated.lock().unwrap() = since;
            group.background(since);
        }
    }

    pub fn remove(&self, id: i64) {
        self.groups.lock().unwrap().remove(&id);
    }
}

/// When a file was last written, and its size.
pub(super) fn stamp(path: &Path) -> Stamp {
    path.symlink_metadata().ok().map(|m| (m.modified().ok(), m.len()))
}

pub(super) type Stamp = Option<(Option<std::time::SystemTime>, u64)>;
pub(super) type ChangedKey = (git2::Oid, HistoryKey, Option<CountsKey>);
pub(super) type HistoryKey = Option<(git2::Oid, Option<git2::Oid>)>;

#[derive(Clone, PartialEq, Eq)]
pub(super) struct CountsKey {
    pub(super) head: Option<git2::Oid>,
    pub(super) index: Stamp,
    pub(super) files: Vec<(String, String, Stamp)>,
}

/// The slow parts of a repository's last scan, each with what it was read from.
#[derive(Default)]
pub(super) struct RootMemo {
    pub(super) history: (HistoryKey, History),
    pub(super) counts: Option<(CountsKey, Vec<FileChange>)>,
    pub(super) changed: Option<(ChangedKey, Vec<FileChange>)>,
}

/// By the repository's path; one that is gone leaves with the next scan.
pub(super) type Memo = HashMap<PathBuf, RootMemo>;

/// Every root under the group directory with its changes, reusing what `memo` still knows. `ready`
/// gets the list so far whenever it grew: only its end grows.
pub(super) fn collect_with(dir: &Path, memo: &mut Memo, ready: impl Fn(&[Root])) -> Changes {
    let (found, more) = discover(dir);
    // When not all can be listed, the group's own repository and those with changes go first.
    let choose = found.len() > MAX_ROOTS;
    let mut quiet = vec![];
    let dir = canon(dir);
    let paths: Vec<_> = found.iter().map(|r| r.path.clone()).collect();
    let old = std::mem::take(memo);
    let none = RootMemo::default();
    let next = AtomicUsize::new(0);
    let (send, results) = std::sync::mpsc::channel();
    let mut roots = Vec::with_capacity(found.len());
    std::thread::scope(|scope| {
        for _ in 0..found.len().min(MAX_WORKERS) {
            let send = send.clone();
            let (next, found, old, none, dir, paths) = (&next, &found, &old, &none, &dir, &paths);
            scope.spawn(move || {
                loop {
                    let at = next.fetch_add(1, Ordering::Relaxed);
                    let Some(r) = found.get(at) else { break };
                    let _ = send.send((at, inspect(r, dir, paths, old.get(&r.path).unwrap_or(none))));
                }
            });
        }
        drop(send);
        let mut waiting = BTreeMap::new();
        let mut taken = 0;
        for (at, (root, kept)) in results {
            memo.insert(found[at].path.clone(), kept);
            waiting.insert(at, root);
            let before = roots.len();
            while let Some(root) = waiting.remove(&taken) {
                taken += 1;
                if choose && root.kind != "repo" && root.files.is_empty() && root.ahead.is_empty() {
                    quiet.push(root);
                } else {
                    roots.push(root);
                }
            }
            if roots.len() > before {
                ready(&roots);
            }
        }
    });
    roots.append(&mut quiet);
    Changes { roots, roots_hidden: more }
}

#[cfg(test)]
pub(super) fn collect(dir: &Path) -> Changes {
    collect_with(dir, &mut Memo::new(), |_| {})
}

#[cfg(test)]
mod tests {
    use super::super::tests::{repo, run};
    use super::*;

    #[test]
    fn a_scan_reuses_only_what_did_not_change() {
        let top = std::env::temp_dir().join(format!("quattro-memo-{}", std::process::id()));
        let main = top.join("main");
        std::fs::create_dir_all(&main).unwrap();
        repo(&main);
        run(&main, &["worktree", "add", "-q", "-b", "work", "../work"]);
        let work = top.join("work");
        let mut memo = Memo::new();
        // what a scan with the memo says is what one without it says
        let mut scan = || {
            let seen = std::cell::RefCell::new(vec![]);
            let changes = collect_with(&main, &mut memo, |ready| seen.borrow_mut().push(ready.len()));
            let json = |c: &Changes| {
                let mut v = serde_json::to_value(c).unwrap();
                for root in v["roots"].as_array_mut().unwrap() {
                    for list in ["ahead", "recent"] {
                        for commit in root[list].as_array_mut().unwrap() {
                            commit.as_object_mut().unwrap().remove("when"); // may pass a second in between
                        }
                    }
                }
                v
            };
            assert_eq!(json(&changes), json(&collect(&main)));
            let seen = seen.into_inner();
            assert!(seen.is_sorted() && seen.last() == Some(&changes.roots.len()));
            changes.roots.into_iter().find(|r| r.kind == "worktree").unwrap()
        };
        assert!(scan().files.is_empty());
        // a tracked and a new file, then both edited again (first to as many bytes as were committed)
        for (text, lines) in [("two\n", 1), ("one\ntwo\n", 2), ("one\ntwo\nthree\n", 3)] {
            std::fs::write(work.join("new.txt"), text).unwrap();
            std::fs::write(work.join("a.txt"), text).unwrap();
            let files = scan().files;
            assert_eq!(files.len(), 2);
            assert_eq!(files.iter().find(|f| f.path == "new.txt").unwrap().added, Some(lines));
            assert_eq!(scan().files, files);
        }
        // staged, committed, then the base catches up
        run(&work, &["add", "."]);
        assert!(scan().files.iter().any(|f| f.status == "A"));
        run(&work, &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "work"]);
        let done = scan();
        assert!(done.files.is_empty());
        assert_eq!((done.ahead.len(), done.ahead_total), (1, 1));
        run(&main, &["merge", "-q", "--ff-only", "work"]);
        assert_eq!(scan().ahead_total, 0);
        // a worktree that is gone leaves the memo as well
        run(&main, &["worktree", "remove", "--force", "../work"]);
        collect_with(&main, &mut memo, |_| {});
        assert_eq!(memo.len(), 1);
        std::fs::remove_dir_all(top).unwrap();
    }

    #[tokio::test]
    async fn a_slow_first_scan_gives_what_is_ready_then_everything() {
        let dir = std::env::temp_dir().join(format!("quattro-partial-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        repo(&dir);
        let cache = Cache::default();
        assert!(!cache.get(1, dir.clone(), true).await.unwrap().partial);
        // as if the first scan were still at work, with one repository done
        let group = cache.groups.lock().unwrap()[&1].clone();
        let whole = group.latest.lock().unwrap().take().unwrap().1;
        let scanning = group.scan.lock().await;
        let root = whole.roots[0].clone();
        group.partial.send_replace(Arc::new(Changes { roots: vec![root], roots_hidden: 0 }));
        let first = cache.get(1, dir.clone(), false).await.unwrap();
        assert!(first.partial && first.stale && first.changes.roots.len() == 1);
        drop(scanning);
        let rest = cache.get(1, dir.clone(), true).await.unwrap();
        assert!(!rest.partial && !rest.stale);
        assert!(group.partial.borrow().roots.is_empty());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn changes_cache_shares_scans_and_serves_the_last_result_during_refresh() {
        let base = std::env::temp_dir().join(format!("quattro-cache-{}", std::process::id()));
        let repo_dir = base.join("project");
        let plain_dir = base.join("empty");
        std::fs::create_dir_all(&plain_dir).unwrap();
        repo(&repo_dir);
        let cache = Cache::default();
        let (a, b) = tokio::join!(cache.get(1, repo_dir.clone(), false), cache.get(1, repo_dir.clone(), true));
        let (a, old) = (a.unwrap(), b.unwrap().changes);
        // (on a busy computer the first one takes what is ready instead of waiting)
        assert!(a.partial || Arc::ptr_eq(&old, &a.changes));
        assert!(old.roots[0].files.is_empty());
        let entry = cache.groups.lock().unwrap()[&1].clone();
        let scanning = entry.scan.lock().await;
        std::fs::write(repo_dir.join("added.txt"), "new").unwrap();
        cache.turn_ended(1);
        let cached = cache.get(1, repo_dir.clone(), false).await.unwrap();
        assert!(cached.stale && !cached.partial && Arc::ptr_eq(&old, &cached.changes));
        drop(scanning);
        let refreshed = cache.get(1, repo_dir, true).await.unwrap().changes;
        assert_eq!(refreshed.roots[0].files[0].path, "added.txt");
        assert!(cache.get(1, plain_dir, false).await.unwrap().changes.roots.is_empty());
        let subfolder = base.join("project/only-files");
        std::fs::create_dir(&subfolder).unwrap();
        assert!(collect(&subfolder).roots.is_empty());
        std::fs::create_dir(subfolder.join(".git")).unwrap();
        assert!(collect(&subfolder).roots.is_empty());
        std::fs::remove_dir_all(base).unwrap();
    }
}
