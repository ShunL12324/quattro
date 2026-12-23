//! What is done with a piece's branch: rules, database and git together. Git works outside the database's
//! lock, so each act looks, does, and then writes down what it did; one that broke off in between is
//! simply done again.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use crate::contract::*;
use crate::engine::Ran;
use crate::flow::{self, Error, refuse};
use crate::git::{self, Trouble};
use crate::log;
use crate::model::Who;
use crate::store::{Store, Tree, Tx};

/// A folder that could not be removed is tried again after this long, when something happens.
const AGAIN: Duration = Duration::from_secs(30);

/// Folders of pieces, below the data folder.
pub struct Pieces {
    folder: PathBuf,
    /// Git does one thing at a time in a project.
    projects: Mutex<HashMap<String, Arc<Mutex<()>>>>,
    /// When a piece's folder was last tried to be removed.
    tried: Mutex<HashMap<i64, Instant>>,
}

impl From<Trouble> for Error {
    fn from(t: Trouble) -> Self {
        match t {
            Trouble::No(why) => refuse(Refusal::Conflict, why),
            Trouble::Broken(e) => Self::Broken(e),
        }
    }
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// A path as commands and people take it everywhere.
fn slashes(path: &Path) -> String {
    let s = path.to_string_lossy();
    if cfg!(windows) { s.replace('\\', "/") } else { s.into_owned() }
}

impl Pieces {
    pub fn new(home: &Path) -> Self {
        Self { folder: home.join("work"), projects: Mutex::default(), tried: Mutex::default() }
    }

    fn project(&self, path: &str) -> Arc<Mutex<()>> {
        lock(&self.projects).entry(path.into()).or_default().clone()
    }

    /// `Branch`, `Done` and `Merge`. Waits for git.
    pub fn act(&self, store: &Store, who: Who, request: &Request) -> Result<Did, Error> {
        let key = request.key.trim();
        if key.is_empty() {
            return Err(refuse(Refusal::Invalid, "no key"));
        }
        let (Act::Branch { work } | Act::Done { work, .. } | Act::Merge { work }) = &request.act else {
            return Err(refuse(Refusal::Invalid, "not about a branch"));
        };
        let path = store.write(|tx| -> Result<_, Error> {
            let post = tx.post(flow::the_work(tx, work.0)?.post.0)?;
            Ok(post.map_or(Ok(None), |p| tx.project(p.project.0))?.map(|p| p.path))
        })?;
        let path = path.ok_or_else(|| refuse(Refusal::NotFound, "the project is gone"))?;
        let project = self.project(&path);
        let _only = lock(&project);
        if let Some(did) = store.write(|tx| tx.answered(key))? {
            return Ok(did);
        }
        let asking = |tx: &Tx| match &request.act {
            Act::Merge { .. } => {
                let piece = flow::the_work(tx, work.0)?;
                flow::moderates(tx, &flow::asking(tx, who)?, piece.post.0)?;
                Ok(piece)
            }
            _ => flow::owns(tx, &flow::asking(tx, who)?, work.0),
        };
        let write = |f: &dyn Fn(&Tx, &Work) -> Result<(), Error>| {
            store.write(|tx| {
                f(tx, &asking(tx)?)?;
                let did = Did { rev: tx.rev, id: *work };
                tx.answer(key, did.clone())?;
                Ok(did)
            })
        };
        let (piece, tree) = store.write(|tx| Ok::<_, Error>((asking(tx)?, tx.tree(work.0)?)))?;
        let dir = Path::new(&path);
        match (&request.act, tree) {
            (Act::Branch { .. }, Some(tree)) => {
                self.ensure(&tree)?;
                write(&|_, _| Ok(()))
            }
            (Act::Branch { .. }, None) => {
                let tree = self.plan(store, dir, &piece)?;
                // (known before it is made: whatever happens now, the next try finds it)
                let known = |b: Option<(&str, &str, &str)>| store.write(|tx| tx.set_branch(work.0, b));
                known(Some((&tree.branch, &tree.into, tree.folder.as_deref().unwrap_or_default())))?;
                if let Err(e) = self.ensure(&tree) {
                    known(None)?;
                    return Err(e.into());
                }
                write(&|_, _| Ok(()))
            }
            (Act::Done { result, .. }, tree) => {
                let mut review = false;
                if let Some(tree) = tree {
                    let left = self.uncommitted(&tree)?;
                    if !left.is_empty() {
                        let message = format!("commit on {} first: {}", tree.branch, left.join(", "));
                        return Err(refuse(Refusal::Conflict, message));
                    }
                    review = git::has_branch(dir, &tree.branch)? && git::commits(dir, &tree.branch, &tree.into)? > 0;
                    self.measure(store, &tree)?;
                }
                write(&|tx, piece| flow::done(tx, piece, result, review))
            }
            (_, tree) => {
                let tree = tree.filter(|_| piece.state == WorkState::Review).ok_or_else(|| {
                    let message = match piece.state {
                        WorkState::Done => "is done already",
                        WorkState::Asking => "has a question open; wait for the answer, or withdraw it",
                        _ => "is not done: its owner has not said so yet",
                    };
                    refuse(Refusal::Conflict, format!("piece {} {message}", work.0))
                })?;
                let left = self.uncommitted(&tree)?;
                if !left.is_empty() {
                    let message = format!("its folder has changes that are not committed: {}", left.join(", "));
                    return Err(refuse(Refusal::Conflict, message));
                }
                if !git::is_in(dir, &tree.branch, &tree.into)? {
                    self.measure(store, &tree)?;
                }
                git::merge(dir, &tree.branch, &tree.into, &format!("Merge {}: {}", tree.branch, piece.title))?;
                // (it is in: also when its owner was woken again this moment)
                store.write(|tx| {
                    flow::merged(tx, &flow::the_work(tx, work.0)?)?;
                    let did = Did { rev: tx.rev, id: *work };
                    tx.answer(key, did.clone())?;
                    Ok(did)
                })
            }
        }
    }

    /// The names a piece's branch and folder get: ones that nothing has.
    fn plan(&self, store: &Store, dir: &Path, piece: &Work) -> Result<Tree, Error> {
        let into = git::checked_out(dir)?;
        let (n, project) = store.write(|tx| -> Result<_, Error> {
            let post = tx.post(piece.post.0)?.ok_or_else(|| refuse(Refusal::NotFound, "the post is gone"))?;
            Ok((post.n, tx.project(post.project.0)?.map(|p| p.name).unwrap_or_default()))
        })?;
        let word: String = project.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').take(24).collect();
        let word = if word.is_empty() { "project" } else { &word };
        for more in 1.. {
            let tail = if more == 1 { String::new() } else { format!("-{more}") };
            let branch = format!("post-{n}/{}{tail}", piece.id.0);
            let folder = self.folder.join(format!("{word}-{n}-{}{tail}", piece.id.0));
            if !folder.exists() && !git::has_branch(dir, &branch)? {
                let shown = folder.join(git::inside(dir)?);
                return Ok(Tree {
                    work: piece.id.0,
                    project: dir.to_string_lossy().into_owned(),
                    branch,
                    into,
                    folder: Some(slashes(&shown).trim_end_matches('/').to_string()),
                    closed: false,
                    merged: false,
                    dropped: false,
                });
            }
        }
        unreachable!("there is always another number")
    }

    /// The top of a piece's working folder (a project can be a folder inside its repository).
    fn top(&self, tree: &Tree) -> Option<PathBuf> {
        let folder = Path::new(tree.folder.as_deref()?);
        let own = folder.strip_prefix(slashes(&self.folder)).ok()?.components().next()?;
        Some(self.folder.join(own))
    }

    fn ensure(&self, tree: &Tree) -> anyhow::Result<()> {
        let Some(top) = self.top(tree) else { return Ok(()) };
        std::fs::create_dir_all(&self.folder)?;
        git::ensure(Path::new(&tree.project), Path::new(&slashes(&top)), &tree.branch, &tree.into)
    }

    fn uncommitted(&self, tree: &Tree) -> anyhow::Result<Vec<String>> {
        match self.top(tree).filter(|t| t.exists()) {
            Some(top) => {
                let mut files = git::uncommitted(&top)?;
                let more = files.len().saturating_sub(10);
                files.truncate(10);
                if more > 0 {
                    files.push(format!("and {more} more"));
                }
                Ok(files)
            }
            None => Ok(vec![]),
        }
    }

    fn measure(&self, store: &Store, tree: &Tree) -> anyhow::Result<()> {
        let top = self.top(tree).filter(|t| t.exists());
        let changes = git::changes(Path::new(&tree.project), top.as_deref(), &tree.branch, &tree.into)?;
        Ok(store.write(|tx| tx.set_changes(tree.work, &changes))?)
    }

    /// The session ran a command that may have committed in the project's folder. Others commit there too, the
    /// boss among them: a commit is the session's if it was made meanwhile and the command names it.
    pub fn committed(&self, store: &Store, session: i64, ran: &Ran) -> anyhow::Result<()> {
        let project = store.write(|tx| -> anyhow::Result<_> {
            let post = tx.session(session)?.map_or(Ok(None), |s| tx.post(s.post))?;
            Ok(post.map_or(Ok(None), |p| tx.project(p.project.0))?)
        })?;
        let Some(project) = project else { return Ok(()) };
        let dir = Path::new(&project.path);
        if git::checked_out(dir).is_err() {
            return Ok(());
        }
        for commit in git::made(dir, ran.from.0.div_euclid(1000), ran.to.0.div_euclid(1000))? {
            let named = !commit.subject.is_empty() && ran.command.contains(&commit.subject);
            if !named && !commit.hash.get(..7).is_some_and(|h| ran.answer.contains(h)) {
                continue;
            }
            let files = git::files_of(dir, &commit.hash)?;
            store.write(|tx| tx.add_commit(session, &commit, &files))?;
        }
        Ok(())
    }

    /// Before a run about a piece: its folder is there.
    pub fn before(&self, store: &Store, work: i64) -> anyhow::Result<()> {
        if let Some(tree) = store.write(|tx| tx.tree(work))?.filter(|t| !t.closed) {
            let project = self.project(&tree.project);
            let _only = lock(&project);
            self.ensure(&tree)?;
        }
        Ok(())
    }

    /// After a run about a piece: what its branch changes by now.
    pub fn after(&self, store: &Store, work: i64) -> anyhow::Result<()> {
        if let Some(tree) = store.write(|tx| tx.tree(work))?.filter(|t| !t.closed) {
            self.measure(store, &tree)?;
        }
        Ok(())
    }

    /// Whether [`Self::tidy`] has something to do.
    pub fn untidy(&self, store: &Store) -> rusqlite::Result<Vec<Tree>> {
        let mut left = store.write(|tx| tx.trees_left())?;
        let mut tried = lock(&self.tried);
        left.retain(|t| tried.get(&t.work).is_none_or(|at| at.elapsed() > AGAIN));
        for t in &left {
            tried.insert(t.work, Instant::now());
        }
        Ok(left)
    }

    /// Removes the folders of pieces that ended, and the branches that nobody needs. Nothing written is
    /// lost: what is not committed is, before, and a branch with something of its own stays.
    pub fn tidy(&self, store: &Store, left: &[Tree]) {
        for tree in left {
            if let Err(e) = self.put_away(store, tree) {
                log(&format!("the folder of piece {}: {e:#}", tree.work));
            }
        }
        // (what an earlier try could only move away)
        for entry in std::fs::read_dir(&self.folder).into_iter().flatten().flatten() {
            if entry.path().extension().is_some_and(|e| e == "gone") {
                let _ = std::fs::remove_dir_all(entry.path());
            }
        }
    }

    fn put_away(&self, store: &Store, tree: &Tree) -> anyhow::Result<()> {
        let project = self.project(&tree.project);
        let _only = lock(&project);
        let dir = Path::new(&tree.project);
        if let Some(top) = self.top(tree) {
            if top.join(".git").exists() {
                git::commit_all(&top, "Left when the piece ended")?;
            }
            git::remove(dir, &top)?;
        }
        let empty = !tree.dropped && git::has_branch(dir, &tree.branch)? && git::is_in(dir, &tree.branch, &tree.into)?;
        if empty {
            git::delete_branch(dir, &tree.branch)?;
        }
        store.write(|tx| {
            // (it never had anything of its own: the piece changed no files)
            if empty && !tree.merged { tx.set_branch(tree.work, None) } else { tx.folder_gone(tree.work) }
        })?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::schedule;
    use crate::store::random;

    struct Bench {
        store: Store,
        pieces: Pieces,
        dir: PathBuf,
        post: Id,
        moderator: Who,
        _temp: tempfile::TempDir,
    }

    fn sh(dir: &Path, args: &[&str]) -> String {
        let out = std::process::Command::new("git").arg("-C").arg(dir).args(args).output().unwrap();
        assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    }

    fn commit(dir: &Path, file: &str, text: &str) {
        std::fs::write(dir.join(file), text).unwrap();
        sh(dir, &["add", "-A"]);
        sh(dir, &["-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", file]);
    }

    /// A project at `inside` of a repository (`None`: without git), its post's moderator, and kai and rex.
    fn bench(inside: Option<&str>) -> Bench {
        let temp = tempfile::tempdir().unwrap();
        let top = temp.path().join("my app");
        let dir = top.join(inside.unwrap_or(""));
        std::fs::create_dir_all(&dir).unwrap();
        if inside.is_some() {
            sh(&top, &["init", "-q", "-b", "main"]);
            sh(&top, &["config", "core.autocrlf", "false"]);
            commit(&dir, "a.txt", "one\ntwo\nthree\n");
        }
        let store = Store::memory();
        let path = dir.to_string_lossy().into_owned();
        let boss = |act: Act| flow::act(&store, Who::Boss, &Request { key: random(), act }).unwrap().id;
        let post = boss(Act::Post { project: boss(Act::Project { path }), body: "Do it".into(), origin: None });
        let moderator = Who::Session(schedule::start(&store, 3).unwrap()[0].session.id);
        let b = Bench { pieces: Pieces::new(&temp.path().join("home")), store, dir, post, moderator, _temp: temp };
        for name in ["kai", "rex"] {
            b.does(b.moderator, Act::Hire { post, name: name.into(), role: "x".into(), stay: false }).unwrap();
        }
        b
    }

    impl Bench {
        fn does(&self, who: Who, act: Act) -> Result<Id, Refused> {
            let request = Request { key: random(), act };
            let did = match request.act {
                Act::Branch { .. } | Act::Done { .. } | Act::Merge { .. } => {
                    self.pieces.act(&self.store, who, &request)
                }
                _ => flow::act(&self.store, who, &request),
            };
            match did {
                Ok(did) => Ok(did.id),
                Err(Error::Refused(r)) => Err(r),
                Err(e) => panic!("{e:?}"),
            }
        }

        /// A piece, and its owner at it.
        fn piece(&self, owner: &str) -> (Id, Who) {
            let work = self
                .does(
                    self.moderator,
                    Act::Start {
                        post: self.post,
                        title: "Part".into(),
                        body: "Do it".into(),
                        owner: owner.into(),
                        helpers: vec![],
                        after: vec![],
                    },
                )
                .unwrap();
            let given = schedule::start(&self.store, 9).unwrap();
            let its = given.iter().find(|g| g.work == Some(work.0)).unwrap();
            (work, Who::Session(its.session.id))
        }

        fn row(&self, work: Id) -> Work {
            self.store.write(|tx| tx.work(work.0)).unwrap().unwrap()
        }

        fn folder(&self, work: Id) -> PathBuf {
            self.row(work).branch.unwrap().folder.unwrap().into()
        }

        fn done(&self, work: Id, who: Who) -> Result<Id, Refused> {
            self.does(who, Act::Done { work, result: "It works".into() })
        }

        fn merge(&self, work: Id) -> Result<Id, Refused> {
            self.does(self.moderator, Act::Merge { work })
        }

        fn end_runs(&self) {
            for open in self.store.open_turns().unwrap() {
                flow::end(&self.store, open.session, open.turn, None).unwrap();
            }
        }

        fn tidy(&self) {
            self.pieces.tidy(&self.store, &self.pieces.untidy(&self.store).unwrap());
        }
    }

    #[test]
    fn two_branches_go_in_beside_what_the_boss_has_not_committed() {
        let b = bench(Some(""));
        let ((one, kai), (two, rex)) = (b.piece("kai"), b.piece("rex"));
        for (work, who) in [(one, kai), (two, rex)] {
            b.does(who, Act::Branch { work }).unwrap();
        }
        let (of_kai, of_rex) = (b.folder(one), b.folder(two));
        assert!(of_kai != of_rex && of_kai.join("a.txt").exists());
        // asked again, it changes nothing
        std::fs::write(of_kai.join("b.txt"), "b\n").unwrap();
        b.does(kai, Act::Branch { work: one }).unwrap();
        assert!(b.folder(one) == of_kai && of_kai.join("b.txt").exists());
        // only what is committed counts
        let refused = b.done(one, kai).unwrap_err();
        assert!(refused.code == Refusal::Conflict && refused.message.contains("b.txt"), "{refused:?}");
        assert_eq!(b.merge(one).unwrap_err().code, Refusal::Conflict, "its owner has not said so");
        commit(&of_kai, "b.txt", "b\n");
        commit(&of_rex, "a.txt", "one\n2\nthree\n");
        b.done(one, kai).unwrap();
        b.done(two, rex).unwrap();
        let branch = b.row(two).branch.unwrap();
        assert_eq!((branch.into.as_str(), branch.files, branch.added, branch.removed), ("main", 1, 1, 1));
        assert_eq!(branch.paths, ["a.txt"]);
        let review = b.row(one);
        assert!(review.state == WorkState::Review && review.done_at.is_some() && !review.dropped);

        // the boss is at something else in the project's folder
        std::fs::write(b.dir.join("mine.txt"), "mine").unwrap();
        b.merge(one).unwrap();
        b.merge(two).unwrap();
        let read = |f: &str| std::fs::read_to_string(b.dir.join(f)).unwrap();
        assert_eq!(
            (read("a.txt"), read("b.txt"), read("mine.txt")),
            ("one\n2\nthree\n".into(), "b\n".into(), "mine".into())
        );
        assert_eq!(sh(&b.dir, &["status", "--porcelain"]), "?? mine.txt");
        let w = b.row(one);
        assert_eq!((w.state, w.result.as_deref()), (WorkState::Done, Some("It works")));
        // the folders go once nobody is at the pieces
        b.tidy();
        assert!(of_kai.exists());
        b.end_runs();
        b.tidy();
        assert!(!of_kai.exists() && !of_rex.exists());
        let branch = b.row(one).branch.unwrap();
        assert!(branch.merged && branch.folder.is_none());
        assert_eq!(branch.paths, ["b.txt"], "its names outlive the branch");
        assert_eq!(sh(&b.dir, &["branch", "--list", "--format=%(refname:short)"]), "main");
    }

    #[test]
    fn a_merge_that_does_not_go_changes_nothing() {
        let b = bench(Some(""));
        let ((one, kai), (two, rex)) = (b.piece("kai"), b.piece("rex"));
        for (work, who, line) in [(one, kai, "1"), (two, rex, "eins")] {
            b.does(who, Act::Branch { work }).unwrap();
            commit(&b.folder(work), "a.txt", &format!("{line}\ntwo\nthree\n"));
            b.done(work, who).unwrap();
        }
        // the boss changed the same file and did not commit it
        std::fs::write(b.dir.join("a.txt"), "the boss's\n").unwrap();
        let before = sh(&b.dir, &["rev-parse", "HEAD"]);
        let refused = b.merge(one).unwrap_err();
        assert!(refused.code == Refusal::Conflict && refused.message.contains("a.txt"), "{refused:?}");
        assert_eq!(std::fs::read_to_string(b.dir.join("a.txt")).unwrap(), "the boss's\n");
        assert_eq!(sh(&b.dir, &["rev-parse", "HEAD"]), before);
        sh(&b.dir, &["checkout", "-q", "--", "a.txt"]);
        b.merge(one).unwrap();

        // both changed the first line
        let refused = b.merge(two).unwrap_err();
        assert!(refused.code == Refusal::Conflict && refused.message.contains("a.txt"), "{refused:?}");
        assert_eq!(sh(&b.dir, &["status", "--porcelain"]), "");
        assert_eq!(b.row(two).state, WorkState::Review);
        // its owner brings main into the branch
        let folder = b.folder(two);
        let id = ["-c", "user.name=t", "-c", "user.email=t@example.invalid"];
        sh(&folder, &[&id[..], &["merge", "-q", "-X", "ours", "main", "-m", "main"]].concat());
        b.merge(two).unwrap();
        assert!(std::fs::read_to_string(b.dir.join("a.txt")).unwrap().starts_with("eins\n"));

        // the project's folder is somewhere else by now
        let (three, kai) = (b.end_runs(), b.piece("kai")).1;
        b.does(kai, Act::Branch { work: three }).unwrap();
        commit(&b.folder(three), "c.txt", "c");
        b.done(three, kai).unwrap();
        sh(&b.dir, &["checkout", "-q", "-b", "other"]);
        assert!(b.merge(three).unwrap_err().message.contains("other"));
    }

    #[test]
    fn a_branch_without_commits_is_nothing_to_merge() {
        let b = bench(Some(""));
        let (work, kai) = b.piece("kai");
        b.does(kai, Act::Branch { work }).unwrap();
        let folder = b.folder(work);
        b.done(work, kai).unwrap();
        assert_eq!(b.row(work).state, WorkState::Done);
        assert_eq!(b.merge(work).unwrap_err().code, Refusal::Conflict);
        b.end_runs();
        b.tidy();
        assert!(!folder.exists() && b.row(work).branch.is_none());
        assert_eq!(sh(&b.dir, &["branch", "--list", "--format=%(refname:short)"]), "main");
    }

    #[test]
    fn what_was_written_for_a_dropped_piece_stays_on_its_branch() {
        let b = bench(Some(""));
        let (work, kai) = b.piece("kai");
        b.does(kai, Act::Branch { work }).unwrap();
        let folder = b.folder(work);
        std::fs::write(folder.join("half.txt"), "half").unwrap();
        b.does(b.moderator, Act::Drop { work, result: "Not needed".into() }).unwrap();
        b.end_runs();
        b.tidy();
        assert!(!folder.exists());
        let branch = b.row(work).branch.unwrap();
        assert!(!branch.merged && branch.folder.is_none() && b.row(work).dropped);
        assert_eq!(sh(&b.dir, &["show", &format!("{}:half.txt", branch.name)]), "half");
    }

    #[test]
    fn a_folder_that_is_gone_is_made_again_from_its_branch() {
        let b = bench(Some(""));
        let (work, kai) = b.piece("kai");
        b.does(kai, Act::Branch { work }).unwrap();
        let folder = b.folder(work);
        commit(&folder, "b.txt", "b");
        std::fs::remove_dir_all(&folder).unwrap();
        b.pieces.before(&b.store, work.0).unwrap();
        assert!(folder.join("b.txt").exists());
    }

    #[test]
    fn a_project_inside_its_repository() {
        let b = bench(Some("apps/web"));
        let (work, kai) = b.piece("kai");
        b.does(kai, Act::Branch { work }).unwrap();
        let folder = b.folder(work);
        assert!(folder.ends_with("apps/web") && folder.join("a.txt").exists(), "{}", folder.display());
        commit(&folder, "b.txt", "b");
        b.done(work, kai).unwrap();
        b.merge(work).unwrap();
        assert!(b.dir.join("b.txt").exists());
        b.end_runs();
        b.tidy();
        assert_eq!(std::fs::read_dir(&b.pieces.folder).unwrap().count(), 0);
    }

    #[test]
    fn what_a_member_commits_in_the_projects_folder_is_told_from_the_rest() {
        let b = bench(Some("apps/web"));
        let Who::Session(vic) = b.moderator else { panic!() };
        let ran = |command: &str, answer: &str| Ran {
            command: command.into(),
            answer: answer.into(),
            from: Ms(0),
            to: Ms(i64::MAX),
        };
        let tell = |ran: &Ran| b.pieces.committed(&b.store, vic, ran).unwrap();
        let changed = || {
            let rows = b.store.sync(&Watch { post: Some(b.post), ..Watch::default() }).unwrap().rows;
            let its = rows.session.into_iter().find(|s| s.id.0 == vic).unwrap().changed;
            its.into_iter().map(|c| c.path).collect::<Vec<_>>()
        };
        // (each is committed with its file's name as the message)
        commit(&b.dir, "名字 1.txt", "vic's");
        commit(&b.dir, "boss.txt", "the boss's, meanwhile");
        tell(&ran("git commit -m '名字 1.txt'", ""));
        assert_eq!(changed(), ["apps/web/名字 1.txt"]);
        // a message that is not in the command: the answer names the commit
        commit(&b.dir, "b.txt", "vic's");
        let hash = sh(&b.dir, &["rev-parse", "HEAD"]);
        tell(&ran("git commit -F message", &format!("[main {}] b.txt", &hash[..7])));
        tell(&ran("git commit -F message", &format!("[main {}] b.txt", &hash[..7])));
        let mut both = changed();
        both.sort();
        assert_eq!(both, ["apps/web/b.txt", "apps/web/名字 1.txt"]);
        // nothing of another time
        commit(&b.dir, "late.txt", "x");
        tell(&Ran { to: Ms(1000), ..ran("git commit -m late.txt", "") });
        // the boss's commit written anew has the boss's file in it
        let id = ["-c", "user.name=t", "-c", "user.email=t@example.invalid"];
        let amend = |message: &str| sh(&b.dir, &[&id[..], &["commit", "-q", "--amend", "-m", message]].concat());
        amend("anew");
        tell(&ran("git commit --amend -m anew", ""));
        assert_eq!(changed().len(), 2);
        // its own does not
        commit(&b.dir, "c.txt", "vic's");
        tell(&ran("git commit -m c.txt", ""));
        std::fs::write(b.dir.join("d.txt"), "vic's").unwrap();
        sh(&b.dir, &["add", "-A"]);
        amend("c and d");
        tell(&ran("git commit --amend -m 'c and d'", ""));
        let mut all = changed();
        all.sort();
        assert_eq!(all, ["apps/web/b.txt", "apps/web/c.txt", "apps/web/d.txt", "apps/web/名字 1.txt"]);
        // without git there is nothing to tell
        let plain = bench(None);
        let Who::Session(vic) = plain.moderator else { panic!() };
        plain.pieces.committed(&plain.store, vic, &ran("git commit -m x", "")).unwrap();
    }

    #[test]
    fn without_git_the_work_is_done_in_the_projects_folder() {
        let b = bench(None);
        let (work, kai) = b.piece("kai");
        let refused = b.does(kai, Act::Branch { work }).unwrap_err();
        assert!(refused.code == Refusal::Conflict && refused.message.contains("not a git repository"), "{refused:?}");
        assert!(b.row(work).branch.is_none());
        b.done(work, kai).unwrap();
        assert_eq!(b.row(work).state, WorkState::Done);
        // a repository without a commit is no better
        sh(&b.dir, &["init", "-q"]);
        let (work, rex) = b.piece("rex");
        assert!(b.does(rex, Act::Branch { work }).unwrap_err().message.contains("no commit"));
    }
}
