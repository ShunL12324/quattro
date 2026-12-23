//! What is done with a piece's branch: rules, database and git together. Git works outside the database's
//! lock, so each act looks, does, and then writes down what it did; one that broke off in between is
//! simply done again.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use crate::contract::*;
use crate::engine::Ran;
use crate::flow::{self, Error, Went, refuse};
use crate::git::{self, Trouble};
use crate::log;
use crate::model::Who;
use crate::store::{Store, Tree, Tx, Whole};

/// A folder that could not be removed is tried again after this long, when something happens.
const AGAIN: Duration = Duration::from_secs(30);

/// Folders of pieces, below the data folder.
pub struct Pieces {
    folder: PathBuf,
    /// Git does one thing at a time in a project.
    projects: Mutex<HashMap<String, Arc<Mutex<()>>>>,
    /// When a folder was last tried to be removed: a piece's, or (`true`) a post's.
    tried: Mutex<HashMap<(bool, i64), Instant>>,
}

/// Folders to put away: of pieces, and of posts.
pub struct Left(Vec<Tree>, Vec<Whole>);

impl Left {
    pub fn is_empty(&self) -> bool {
        self.0.is_empty() && self.1.is_empty()
    }
}

impl From<Trouble> for Error {
    fn from(t: Trouble) -> Self {
        match t {
            Trouble::No(why) | Trouble::Clash(why) => refuse(Refusal::Conflict, why),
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

/// How a project's folder is called in the working folder `top`; `inside`: where it is in its repository.
fn shown(top: &Path, inside: &str) -> String {
    slashes(&top.join(inside)).trim_end_matches('/').to_string()
}

fn merge_message(piece: &Work, tree: &Tree) -> String {
    format!("Merge {}: {}", tree.branch, piece.title)
}

/// The first ones, for a message.
fn few(mut files: Vec<String>) -> Vec<String> {
    let more = files.len().saturating_sub(10);
    files.truncate(10);
    if more > 0 {
        files.push(format!("and {more} more"));
    }
    files
}

impl Pieces {
    pub fn new(home: &Path) -> Self {
        Self { folder: home.join("work"), projects: Mutex::default(), tried: Mutex::default() }
    }

    fn project(&self, path: &str) -> Arc<Mutex<()>> {
        lock(&self.projects).entry(path.into()).or_default().clone()
    }

    /// `Branch`, `Done`, `Merge` and `Solve`. Waits for git.
    pub fn act(&self, store: &Store, who: Who, request: &Request) -> Result<Did, Error> {
        if let Act::Solve { post, .. } = &request.act {
            self.bring_in(store, who, post.0, request.key.trim())?;
            return flow::act(store, who, request);
        }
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
                let mut went = Went::Nowhere;
                if let Some(tree) = tree {
                    let left = self.uncommitted(&tree)?;
                    if !left.is_empty() {
                        let message = format!("commit on {} first: {}", tree.branch, left.join(", "));
                        return Err(refuse(Refusal::Conflict, message));
                    }
                    self.measure(store, &tree)?;
                    if git::has_branch(dir, &tree.branch)? && git::commits(dir, &tree.branch, &tree.into)? > 0 {
                        went = self.meet(store, &piece, &tree)?;
                    }
                }
                write(&|tx, piece| flow::done(tx, piece, result, went))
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
                let whole = self.whole_of(store, &piece, &tree)?;
                let there = whole.as_ref().and_then(|w| self.top(w.folder.as_deref()));
                git::merge(there.as_deref().unwrap_or(dir), &tree.branch, &tree.into, &merge_message(&piece, &tree))?;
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

    /// A piece that is done goes where the others of its post are. Lines that another one changed too are for its
    /// owner to bring together; whatever else is in the way is for the moderator.
    fn meet(&self, store: &Store, piece: &Work, tree: &Tree) -> Result<Went, Error> {
        let whole = self.whole_of(store, piece, tree)?.filter(|_| piece.state != WorkState::Asking);
        let Some(there) = whole.and_then(|w| self.top(w.folder.as_deref())) else { return Ok(Went::NotYet) };
        match git::merge(&there, &tree.branch, &tree.into, &merge_message(piece, tree)) {
            Ok(()) => Ok(Went::In),
            Err(Trouble::No(_)) => Ok(Went::NotYet),
            Err(Trouble::Clash(why)) => {
                let what = format!(
                    "{why}. Take {} into your branch, solve them, check, commit, and say `quattro done` again",
                    tree.into
                );
                Err(refuse(Refusal::Conflict, what))
            }
            Err(e) => Err(e.into()),
        }
    }

    /// The post's branch, if the piece goes into it, with its folder there. (Pieces of an older Quattro go
    /// straight into the project's.)
    fn whole_of(&self, store: &Store, piece: &Work, tree: &Tree) -> Result<Option<Whole>, Error> {
        let whole = store.write(|tx| tx.whole(piece.post.0))?.filter(|w| w.branch == tree.into);
        if let Some(whole) = &whole {
            self.ensure_whole(whole)?;
        }
        Ok(whole)
    }

    /// Before the post is solved: what its pieces did goes into the project's branch, all at once.
    fn bring_in(&self, store: &Store, who: Who, post: i64, key: &str) -> Result<(), Error> {
        let Some(whole) = store.write(|tx| tx.whole(post))? else { return Ok(()) };
        let project = self.project(&whole.project);
        let _only = lock(&project);
        let title = store.write(|tx| {
            if tx.answered(key)?.is_some() {
                return Ok(None);
            }
            flow::moderates(tx, &flow::asking(tx, who)?, post)?;
            flow::all_done(tx, post)?;
            Ok::<_, Error>(tx.post(post)?.map(|p| p.title))
        })?;
        let (Some(title), dir) = (title, Path::new(&whole.project)) else { return Ok(()) };
        let folder = whole.folder.clone().unwrap_or_default();
        if let Some(top) = self.top(whole.folder.as_deref()).filter(|t| t.exists()) {
            let left = few(git::uncommitted(&top)?);
            if !left.is_empty() {
                return Err(refuse(Refusal::Conflict, format!("commit in {folder} first: {}", left.join(", "))));
            }
        }
        if !git::has_branch(dir, &whole.branch)? || git::commits(dir, &whole.branch, &whole.into)? == 0 {
            return Ok(());
        }
        let (branch, into) = (&whole.branch, &whole.into);
        git::merge(dir, branch, into, &format!("Merge {branch}: {title}")).map_err(|e| match e {
            Trouble::Clash(why) => {
                let what =
                    format!("{why}. In {folder}, take {into} in, solve them, check, commit, and solve the post again");
                refuse(Refusal::Conflict, what)
            }
            Trouble::No(why) => refuse(Refusal::Conflict, format!("the post is not solved, its work is not in: {why}")),
            e => e.into(),
        })
    }

    /// The post's branch and folder, made when its first piece needs them.
    fn whole(&self, store: &Store, dir: &Path, post: &Post, word: &str) -> Result<Whole, Error> {
        let known = store.write(|tx| tx.whole(post.id.0))?;
        if let Some(whole) = known.as_ref().filter(|w| w.folder.is_some()) {
            self.ensure_whole(whole)?;
            return Ok(whole.clone());
        }
        let into = git::checked_out(dir)?;
        for more in 1.. {
            let tail = if more == 1 { String::new() } else { format!("-{more}") };
            let folder = self.folder.join(format!("{word}-{}{tail}", post.n));
            // (one that did not go in goes on)
            let branch = known.as_ref().map_or_else(|| format!("post-{}/all{tail}", post.n), |w| w.branch.clone());
            if !folder.exists() && (known.is_some() || !git::has_branch(dir, &branch)?) {
                let whole = Whole {
                    post: post.id.0,
                    project: dir.to_string_lossy().into_owned(),
                    branch,
                    into: known.map_or(into, |w| w.into),
                    folder: Some(shown(&folder, &git::inside(dir)?)),
                };
                store.write(|tx| tx.set_whole(&whole))?;
                self.ensure_whole(&whole)?;
                return Ok(whole);
            }
        }
        unreachable!("there is always another number")
    }

    /// The names a piece's branch and folder get: ones that nothing has.
    fn plan(&self, store: &Store, dir: &Path, piece: &Work) -> Result<Tree, Error> {
        git::checked_out(dir)?;
        let (post, project) = store.write(|tx| -> Result<_, Error> {
            let post = tx.post(piece.post.0)?.ok_or_else(|| refuse(Refusal::NotFound, "the post is gone"))?;
            let project = tx.project(post.project.0)?.map(|p| p.name).unwrap_or_default();
            Ok((post, project))
        })?;
        let word: String = project.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').take(24).collect();
        let word = if word.is_empty() { "project" } else { &word };
        let (n, into) = (post.n, self.whole(store, dir, &post, word)?.branch);
        for more in 1.. {
            let tail = if more == 1 { String::new() } else { format!("-{more}") };
            let branch = format!("post-{n}/{}{tail}", piece.id.0);
            let folder = self.folder.join(format!("{word}-{n}-{}{tail}", piece.id.0));
            if !folder.exists() && !git::has_branch(dir, &branch)? {
                return Ok(Tree {
                    work: piece.id.0,
                    project: dir.to_string_lossy().into_owned(),
                    branch,
                    into,
                    folder: Some(shown(&folder, &git::inside(dir)?)),
                    closed: false,
                    merged: false,
                    dropped: false,
                });
            }
        }
        unreachable!("there is always another number")
    }

    /// The top of a working folder of ours (a project can be a folder inside its repository).
    fn top(&self, folder: Option<&str>) -> Option<PathBuf> {
        let folder = Path::new(folder?);
        let own = folder.strip_prefix(slashes(&self.folder)).ok()?.components().next()?;
        Some(self.folder.join(own))
    }

    fn ensure(&self, tree: &Tree) -> anyhow::Result<()> {
        self.make(&tree.project, tree.folder.as_deref(), &tree.branch, &tree.into)
    }

    fn ensure_whole(&self, whole: &Whole) -> anyhow::Result<()> {
        self.make(&whole.project, whole.folder.as_deref(), &whole.branch, &whole.into)
    }

    fn make(&self, project: &str, folder: Option<&str>, branch: &str, into: &str) -> anyhow::Result<()> {
        let Some(top) = self.top(folder) else { return Ok(()) };
        std::fs::create_dir_all(&self.folder)?;
        git::ensure(Path::new(project), Path::new(&slashes(&top)), branch, into)
    }

    fn uncommitted(&self, tree: &Tree) -> anyhow::Result<Vec<String>> {
        let top = self.top(tree.folder.as_deref()).filter(|t| t.exists());
        Ok(few(top.map_or(Ok(vec![]), |top| git::uncommitted(&top))?))
    }

    fn measure(&self, store: &Store, tree: &Tree) -> anyhow::Result<()> {
        let top = self.top(tree.folder.as_deref()).filter(|t| t.exists());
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
    pub fn untidy(&self, store: &Store) -> rusqlite::Result<Left> {
        let mut left = store.write(|tx| Ok::<_, rusqlite::Error>(Left(tx.trees_left()?, tx.wholes_left()?)))?;
        let mut tried = lock(&self.tried);
        let mut due = |what: (bool, i64)| {
            let due = tried.get(&what).is_none_or(|at| at.elapsed() > AGAIN);
            if due {
                tried.insert(what, Instant::now());
            }
            due
        };
        left.0.retain(|t| due((false, t.work)));
        left.1.retain(|w| due((true, w.post)));
        Ok(left)
    }

    /// Removes the folders of pieces that ended, and the branches that nobody needs. Nothing written is
    /// lost: what is not committed is, before, and a branch with something of its own stays.
    pub fn tidy(&self, store: &Store, Left(trees, wholes): &Left) {
        for tree in trees {
            if let Err(e) = self.put_away(store, tree) {
                log(&format!("the folder of piece {}: {e:#}", tree.work));
            }
        }
        for whole in wholes {
            if let Err(e) = self.put_whole_away(store, whole) {
                log(&format!("the folder of post {}: {e:#}", whole.post));
            }
        }
        // (what an earlier try could only move away)
        for entry in std::fs::read_dir(&self.folder).into_iter().flatten().flatten() {
            if entry.path().extension().is_some_and(|e| e == "gone") {
                let _ = std::fs::remove_dir_all(entry.path());
            }
        }
    }

    /// A folder goes; what is not committed in it is, before.
    fn clear(&self, dir: &Path, folder: Option<&str>, message: &str) -> anyhow::Result<()> {
        let Some(top) = self.top(folder) else { return Ok(()) };
        if top.join(".git").exists() {
            git::commit_all(&top, message)?;
        }
        git::remove(dir, &top)
    }

    fn put_whole_away(&self, store: &Store, whole: &Whole) -> anyhow::Result<()> {
        let project = self.project(&whole.project);
        let _only = lock(&project);
        let dir = Path::new(&whole.project);
        self.clear(dir, whole.folder.as_deref(), "Left when the post was solved")?;
        let there = git::has_branch(dir, &whole.branch)?;
        if there && !git::is_in(dir, &whole.branch, &whole.into)? {
            return Ok(store.write(|tx| tx.set_whole(&Whole { folder: None, ..whole.clone() }))?);
        }
        if there {
            git::delete_branch(dir, &whole.branch)?;
        }
        Ok(store.write(|tx| tx.whole_is_in(whole.post))?)
    }

    fn put_away(&self, store: &Store, tree: &Tree) -> anyhow::Result<()> {
        let project = self.project(&tree.project);
        let _only = lock(&project);
        let dir = Path::new(&tree.project);
        self.clear(dir, tree.folder.as_deref(), "Left when the piece ended")?;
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
                Act::Branch { .. } | Act::Done { .. } | Act::Merge { .. } | Act::Solve { .. } => {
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

        fn solve(&self) -> Result<Id, Refused> {
            let (title, section, body) = (None, None, None);
            self.does(self.moderator, Act::Solve { post: self.post, result: "Done".into(), title, section, body })
        }

        /// The folder where the pieces come together.
        fn whole(&self) -> PathBuf {
            self.store.write(|tx| tx.whole(self.post.0)).unwrap().unwrap().folder.unwrap().into()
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
        assert_eq!((branch.into.as_str(), branch.files, branch.added, branch.removed), ("post-1/all", 1, 1, 1));
        assert_eq!(branch.paths, ["a.txt"]);
        let w = b.row(one);
        assert_eq!((w.state, w.result.as_deref()), (WorkState::Done, Some("It works")));
        assert!(w.done_at.is_some() && !w.dropped);

        // together, and not in the project's folder, where the boss is at something else
        let whole = b.whole();
        let read = |dir: &Path, f: &str| std::fs::read_to_string(dir.join(f)).unwrap();
        assert_eq!((read(&whole, "a.txt"), read(&whole, "b.txt")), ("one\n2\nthree\n".into(), "b\n".into()));
        std::fs::write(b.dir.join("mine.txt"), "mine").unwrap();
        assert_eq!(sh(&b.dir, &["status", "--porcelain"]), "?? mine.txt");
        assert!(!b.dir.join("b.txt").exists());
        // the moderator puts something right there
        std::fs::write(whole.join("b.txt"), "B\n").unwrap();
        assert!(b.solve().unwrap_err().message.contains("b.txt"));
        commit(&whole, "b.txt", "B\n");
        b.solve().unwrap();
        assert_eq!((read(&b.dir, "a.txt"), read(&b.dir, "b.txt")), ("one\n2\nthree\n".into(), "B\n".into()));
        assert_eq!(read(&b.dir, "mine.txt"), "mine");
        // the folders go once nobody is at the pieces
        b.tidy();
        assert!(of_kai.exists() && whole.exists());
        b.end_runs();
        b.tidy();
        assert!(!of_kai.exists() && !of_rex.exists());
        let branch = b.row(one).branch.unwrap();
        assert!(branch.merged && branch.folder.is_none());
        assert_eq!(branch.paths, ["b.txt"], "its names outlive the branch");
        b.tidy();
        assert!(!whole.exists());
        assert_eq!(sh(&b.dir, &["branch", "--list", "--format=%(refname:short)"]), "main");
    }

    #[test]
    fn a_merge_that_does_not_go_changes_nothing() {
        let b = bench(Some(""));
        let ((one, kai), (two, rex)) = (b.piece("kai"), b.piece("rex"));
        for (work, who, line) in [(one, kai, "1"), (two, rex, "eins")] {
            b.does(who, Act::Branch { work }).unwrap();
            commit(&b.folder(work), "a.txt", &format!("{line}\ntwo\nthree\n"));
        }
        b.done(one, kai).unwrap();
        // both changed the first line: its owner brings the other's into the branch
        let refused = b.done(two, rex).unwrap_err();
        assert!(refused.code == Refusal::Conflict && refused.message.contains("a.txt"), "{refused:?}");
        assert_eq!((sh(&b.whole(), &["status", "--porcelain"]).as_str(), b.row(two).state), ("", WorkState::Doing));
        let mix = |dir: &Path, with: &str| {
            let id = ["-c", "user.name=t", "-c", "user.email=t@example.invalid"];
            sh(dir, &[&id[..], &["merge", "-q", "-X", "ours", with, "-m", with]].concat());
        };
        mix(&b.folder(two), "post-1/all");
        b.done(two, rex).unwrap();

        // the boss changed the same file and did not commit it
        std::fs::write(b.dir.join("a.txt"), "the boss's\n").unwrap();
        let before = sh(&b.dir, &["rev-parse", "HEAD"]);
        let refused = b.solve().unwrap_err();
        assert!(refused.code == Refusal::Conflict && refused.message.contains("a.txt"), "{refused:?}");
        assert_eq!(std::fs::read_to_string(b.dir.join("a.txt")).unwrap(), "the boss's\n");
        assert_eq!(sh(&b.dir, &["rev-parse", "HEAD"]), before);
        // and then did: the moderator brings the two together
        commit(&b.dir, "a.txt", "the boss's\ntwo\nthree\n");
        let refused = b.solve().unwrap_err();
        assert!(refused.message.contains("post-1/all conflicts with main in: a.txt"), "{refused:?}");
        mix(&b.whole(), "main");
        // the project's folder is somewhere else by now
        sh(&b.dir, &["checkout", "-q", "-b", "other"]);
        assert!(b.solve().unwrap_err().message.contains("other"));
        sh(&b.dir, &["checkout", "-q", "main"]);
        b.solve().unwrap();
        assert!(std::fs::read_to_string(b.dir.join("a.txt")).unwrap().starts_with("eins\n"));

        // more to do in the same post starts from there
        b.end_runs();
        b.tidy();
        b.tidy();
        b.does(Who::Boss, Act::Say { post: b.post, parent: None, body: "More".into() }).unwrap();
        let (three, kai) = b.piece("kai");
        b.does(kai, Act::Branch { work: three }).unwrap();
        assert!(std::fs::read_to_string(b.folder(three).join("a.txt")).unwrap().starts_with("eins\n"));
        commit(&b.folder(three), "c.txt", "c");
        b.done(three, kai).unwrap();
        b.solve().unwrap();
        assert!(b.dir.join("c.txt").exists());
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
        assert_eq!(sh(&b.dir, &["branch", "--list", "--format=%(refname:short)"]), "main\npost-1/all");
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
        b.solve().unwrap();
        assert!(b.dir.join("b.txt").exists());
        b.end_runs();
        b.tidy();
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
