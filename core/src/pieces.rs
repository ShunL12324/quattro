//! What is done with a piece's branch: rules, database and git together. Git works outside the database's
//! lock, so each act looks, does, and then writes down what it did; one that broke off in between is
//! simply done again.

use std::collections::{BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use anyhow::Context;

use crate::contract::*;
use crate::engine::Ran;
use crate::flow::{self, Error, Went, refuse};
use crate::git::{self, Trouble};
use crate::left::{self, Left as Loose};
use crate::log;
use crate::model::Who;
use crate::store::{Store, Tree, Tx, Whole};

/// A folder that could not be removed is tried again after this long, when something happens.
const AGAIN: Duration = Duration::from_secs(30);

/// Folders of pieces, below the data folder.
pub struct Pieces {
    folder: PathBuf,
    /// What was in one that ended and nowhere else.
    kept: PathBuf,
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

/// What was in a folder that went, and nowhere else.
#[derive(Default)]
struct Kept {
    /// Where it is now.
    place: String,
    /// Below there; an empty name for all of it.
    files: Vec<String>,
    /// Made for commits that no branch had.
    branches: Vec<String>,
    /// A branch that is not needed any more, and the folder that has it checked out.
    in_use: Option<(String, String)>,
}

impl Kept {
    fn in_use(name: &str, branch: &git::Branch) -> Self {
        let git::Branch::InUse(folder) = branch else { return Self::default() };
        Self { in_use: Some((name.into(), folder.clone())), ..Self::default() }
    }

    /// Says so in the post, in the boss's language: by the piece's owner, or the moderator. Wakes nobody.
    fn tell(&self, store: &Store, post: i64, piece: Option<&Work>) -> anyhow::Result<()> {
        let mut lines = Vec::new();
        let there = store.write(|tx| tx.post(post))?.context("the post is gone")?;
        let chinese = there.body.chars().any(|c| ('\u{4e00}'..='\u{9fff}').contains(&c));
        if !self.files.is_empty() {
            lines.push(if chinese {
                format!("工作文件夹收掉了。里面有些东西不在 git 里，没有删，挪到了 `{}`", self.place)
            } else {
                format!(
                    "The working folder is gone. Some things in it were not in git; they were not deleted, but moved to \
                     `{}`",
                    self.place
                )
            });
            let names = self.files.iter().filter(|f| !f.is_empty()).map(|f| format!("`{f}`")).collect();
            lines.extend(few(names).iter().map(|f| format!("- {f}")));
        }
        for branch in &self.branches {
            lines.push(if chinese {
                format!("\n有些提交不在任何分支上，留在了新分支 `{branch}`")
            } else {
                format!("\nSome commits were on no branch; they are on a new one now, `{branch}`")
            });
        }
        if let Some((branch, folder)) = &self.in_use {
            lines.push(if chinese {
                format!("分支 `{branch}` 用完了，但 `{folder}` 正开着它，所以都没动")
            } else {
                format!(
                    "The branch `{branch}` is not needed any more, but `{folder}` has it checked out: both are left"
                )
            });
        }
        if lines.is_empty() {
            return Ok(());
        }
        // (a list begins after an empty line)
        if lines.len() > 1 && lines[1].starts_with("- ") {
            lines.insert(1, String::new());
        }
        let author = piece.map_or(there.moderator, |p| p.owner);
        let (key, parent) = (crate::store::random(), piece.map(|p| p.id.0));
        store.write(|tx| tx.add_comment(&key, post, parent, (Some(author.0), None), lines.join("\n").trim()))?;
        Ok(())
    }
}

impl From<Trouble> for Error {
    fn from(t: Trouble) -> Self {
        match t {
            Trouble::No(why) | Trouble::Clash(why) | Trouble::InTheWay(why) => refuse(Refusal::Conflict, why),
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

fn merge_message(branch: &str, title: &str) -> String {
    format!("Merge {branch}: {title}")
}

/// Writes down merges of the branch that a core made which ended before it could do so.
fn recover(
    store: &Store,
    dir: &Path,
    (post, work): (i64, Option<i64>),
    (branch, into): (&str, &str),
) -> anyhow::Result<()> {
    for hash in git::merges(dir, branch, into, &merge_message(branch, ""))? {
        store.write(|tx| tx.save_merge(post, work, &hash))?;
    }
    Ok(())
}

/// A project's name as folders of its work begin.
fn word(project: &str) -> String {
    let word: String = project.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').take(24).collect();
    if word.is_empty() { "project".into() } else { word }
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
        Self { folder: home.join("work"), kept: home.join("kept"), projects: Mutex::default(), tried: Mutex::default() }
    }

    fn project(&self, path: &str) -> Arc<Mutex<()>> {
        lock(&self.projects).entry(path.into()).or_default().clone()
    }

    /// `Project`, `Move`, `Branch`, `Place`, `Done`, `Merge`, `Drop` and `Solve`. Waits for git.
    pub fn act(&self, store: &Store, who: Who, request: &Request) -> Result<Did, Error> {
        if let Act::Solve { post, .. } = &request.act {
            let key = request.key.trim();
            let did = Self::heard(store, who, None, key)
                .and_then(|()| self.bring_in(store, who, post.0, key))
                .and_then(|()| flow::act(store, who, request));
            // (it was said while git was at it)
            return did.or_else(|e| Self::heard(store, who, None, key).and(Err(e)));
        }
        let key = request.key.trim();
        if key.is_empty() {
            return Err(refuse(Refusal::Invalid, "no key"));
        }
        if let Act::Project { path } = &request.act {
            // (a project's folder that was moved and is added again: another project would keep it from the first)
            if who == Who::Boss
                && let Ok((_, real)) = flow::folder(path)
                && let Some(project) = store.write(|tx| {
                    if tx.project_at(&real)?.is_some() { Ok(None) } else { tx.moved_to(Path::new(&real)) }
                })?
                && let Ok(did) = self.relocate(store, who, project, path, key)
            {
                return Ok(did);
            }
            return flow::act(store, who, request);
        }
        if let Act::Move { project, path } = &request.act {
            return self.relocate(store, who, *project, path, key);
        }
        if let Act::Place { post } = &request.act {
            return self.place(store, who, post.0, key);
        }
        let (Act::Branch { work } | Act::Done { work, .. } | Act::Merge { work } | Act::Drop { work, .. }) =
            &request.act
        else {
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
        if let Act::Drop { .. } = &request.act {
            // (not while it goes in)
            return flow::act(store, who, request);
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
                Self::heard(store, who, Some(work.0), key)?;
                let mut went = Went::Nowhere;
                if let Some(tree) = tree {
                    let left = self.uncommitted(&tree)?;
                    if !left.is_empty() {
                        let message = format!("commit on {} first: {}", tree.branch, left.join(", "));
                        return Err(refuse(Refusal::Conflict, message));
                    }
                    if let Some(why) = self.not_along(dir, tree.folder.as_deref(), &tree.branch)? {
                        return Err(refuse(Refusal::Conflict, format!("not done yet: {why}")));
                    }
                    self.measure(store, &tree)?;
                    if git::has_branch(dir, &tree.branch)? && git::commits(dir, &tree.branch, &tree.into)? > 0 {
                        went = self.meet(store, &piece, &tree)?;
                    } else if !store.write(|tx| tx.change_merges(piece.post.0, Some(work.0)))?.is_empty() {
                        went = Went::In;
                    } else {
                        Self::elsewhere(store, dir, piece.post.0, tree.folder.as_deref(), key)?;
                    }
                }
                // (it was said while git was at it)
                write(&|tx, piece| match flow::asking(tx, who)? {
                    Some(me) if tx.open_turn(me.id)?.is_some() && !tx.unread(me.id, Some(work.0))?.is_empty() => {
                        Err(refuse(Refusal::Conflict, "not done yet: something was written to you meanwhile"))
                    }
                    _ => flow::done(tx, piece, result, went),
                })
                .or_else(|e| Self::heard(store, who, Some(work.0), key).and(Err(e)))
            }
            (_, tree) => {
                let tree = tree.filter(|_| piece.state == WorkState::Review).ok_or_else(|| {
                    let message = match piece.state {
                        WorkState::Done => "is done already",
                        WorkState::Asking => "has a question open; wait for the answer, or withdraw it",
                        _ => "is not done: its owner has not said so yet; you are woken then",
                    };
                    refuse(Refusal::Conflict, format!("piece {} {message}", work.0))
                })?;
                let left = self.uncommitted(&tree)?;
                if !left.is_empty() {
                    let message = format!(
                        "piece {} has changes that are not committed; name its owner to commit them: {}",
                        work.0,
                        left.join(", ")
                    );
                    return Err(refuse(Refusal::Conflict, message));
                }
                if let Some(why) = self.not_along(dir, tree.folder.as_deref(), &tree.branch)? {
                    let message = format!("piece {} is not ready; name its owner to put it right: {why}", work.0);
                    return Err(refuse(Refusal::Conflict, message));
                }
                self.measure(store, &tree)?;
                let whole = self.whole_of(store, &piece, &tree)?;
                let there = whole.as_ref().and_then(|w| self.top(w.folder.as_deref()));
                Self::merge_piece(store, there.as_deref().unwrap_or(dir), &piece, &tree).map_err(|e| match e {
                    Trouble::Clash(why) => {
                        let what = format!("{why}. Name the owner of piece {} to solve them in its branch", work.0);
                        refuse(Refusal::Conflict, what)
                    }
                    e => e.into(),
                })?;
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

    /// Refused, with what was written to the one who asks and it did not hear yet; that it was told is kept.
    fn heard(store: &Store, who: Who, work: Option<i64>, key: &str) -> Result<(), Error> {
        let told = store.write(|tx| {
            if tx.answered(key)?.is_some() {
                return Ok(None);
            }
            // (asked again with the same key: the first answer was lost)
            if let Some(told) = tx.refused(key)? {
                return Ok(Some(told));
            }
            let told = flow::unheard(tx, &flow::asking(tx, who)?, work)?;
            if let Some(told) = &told {
                tx.refuse(key, told)?;
            }
            Ok::<_, Error>(told)
        })?;
        told.map_or(Ok(()), |told| Err(refuse(Refusal::Conflict, told)))
    }

    /// Stop confirmed work and finish the removal once the last turn ends.
    /// With `None`, the last turn records the answer under the request key.
    pub fn remove(&self, store: &Store, who: Who, id: Id, stop: bool, key: &str) -> Result<Option<Did>, Error> {
        if who != Who::Boss {
            return Err(refuse(Refusal::NotAllowed, "only the boss can remove a project"));
        }
        let key = key.trim();
        if key.is_empty() {
            return Err(refuse(Refusal::Invalid, "no key"));
        }
        let project = store.write(|tx| tx.project(id.0))?;
        let lane = project.as_ref().map(|p| self.project(&p.path));
        let _only = lane.as_deref().map(lock);
        store.write(|tx| {
            if let Some(did) = tx.answered(key)? {
                return Ok(Some(did));
            }
            let current = tx.project(id.0)?.ok_or_else(|| refuse(Refusal::NotFound, "no such project"))?;
            if project.is_none_or(|p| p.path != current.path) {
                return Err(refuse(Refusal::Conflict, "the project was moved while removing it"));
            }
            let pending = tx.removing(id)?;
            if pending.as_deref() == Some(key) {
                return Ok(None);
            }
            let busy = tx.busy_in(id)?;
            if !stop && !busy.is_empty() {
                let count = busy.iter().map(|s| s.member).collect::<BTreeSet<_>>().len();
                return Err(refuse(Refusal::Conflict, format!("{count} members working or queued")));
            }
            if pending.is_some() {
                return Err(refuse(Refusal::Conflict, "the project is already being removed"));
            }
            for post in busy.iter().map(|s| s.post).collect::<BTreeSet<_>>() {
                tx.stop(post.0, None)?;
            }
            if busy.iter().any(|s| s.state == SessionState::Working) {
                tx.begin_removal(id, key)?;
                return Ok(None);
            }
            Ok(Some(tx.finish_removal(id, key)?))
        })
    }

    fn relocate(&self, store: &Store, who: Who, id: Id, path: &str, key: &str) -> Result<Did, Error> {
        if who != Who::Boss {
            return Err(refuse(Refusal::NotAllowed, "only the boss can move a project"));
        }
        let project =
            store.write(|tx| tx.project(id.0))?.ok_or_else(|| refuse(Refusal::NotFound, "no such project"))?;
        let lane = self.project(&project.path);
        let _only = lock(&lane);
        store.write(|tx| {
            if let Some(did) = tx.answered(key)? {
                return Ok(did);
            }
            let (name, path) = flow::folder(path)?;
            let current = tx.project(id.0)?.ok_or_else(|| refuse(Refusal::NotFound, "no such project"))?;
            if tx.removing(id)?.is_some() {
                return Err(refuse(Refusal::Conflict, "the project is being removed"));
            }
            if current.path != project.path {
                return Err(refuse(Refusal::Conflict, "the project was moved while choosing a folder"));
            }
            if tx.project_at(&path)?.is_some_and(|other| other != id) {
                return Err(refuse(Refusal::Conflict, "another project already uses this folder"));
            }
            let old = Path::new(&current.path);
            if !flow::same_folder(&current.path, &path) && old.is_dir() && tx.folder_matches(id, old)? {
                return Err(refuse(Refusal::Conflict, "the original project folder is still present"));
            }
            let dir = Path::new(&path);
            // (one put back in the old place is the boss's word that it is the project)
            let same_place = flow::same_folder(&current.path, &path);
            if dir.starts_with(&self.folder) || !(same_place || tx.folder_matches(id, dir)?) {
                return Err(refuse(Refusal::Conflict, "choose the original project folder at its new location"));
            }
            let folders = tx.folders_of(id)?;
            if !folders.is_empty() {
                let wrong = |why| refuse(Refusal::Conflict, format!("cannot reconnect the project's work: {why}"));
                let inside = git::inside(dir).map_err(|e| wrong(e.to_string()))?;
                let registered = git::worktrees(dir).map_err(|e| wrong(e.to_string()))?;
                for (folder, branch) in &folders {
                    let top = self.top(Some(folder)).ok_or_else(|| wrong(format!("unknown worktree {folder}")))?;
                    if !flow::same_folder(folder, &shown(&top, &inside)) {
                        return Err(wrong("choose the original project's folder inside the repository".into()));
                    }
                    let real = std::fs::canonicalize(&top).ok().map(|p| crate::model::plain_path(&p));
                    let top_name = slashes(real.as_deref().map_or(&top, Path::new));
                    if !registered.iter().any(|(p, b)| flow::same_folder(p, &top_name) && b == branch) {
                        return Err(wrong(format!(
                            "this repository has no worktree for {branch} at {}",
                            top.display()
                        )));
                    }
                }
                git::repair(dir).map_err(|e| wrong(e.to_string()))?;
            }
            if !current.missing && !flow::same_folder(&current.path, &path) {
                tx.set_missing(id, true)?;
            }
            tx.move_project(id, &name, &path)?;
            let did = Did { rev: tx.rev, id };
            tx.answer(key, did.clone())?;
            Ok(did)
        })
    }

    /// A piece that is done goes where the others of its post are. Lines that another one changed too are for its
    /// owner to bring together; whatever else is in the way is for the moderator.
    fn meet(&self, store: &Store, piece: &Work, tree: &Tree) -> Result<Went, Error> {
        let whole = self.whole_of(store, piece, tree)?.filter(|_| piece.state != WorkState::Asking);
        let Some(there) = whole.and_then(|w| self.top(w.folder.as_deref())) else { return Ok(Went::NotYet) };
        match Self::merge_piece(store, &there, piece, tree) {
            Ok(()) => Ok(Went::In),
            Err(Trouble::No(_) | Trouble::InTheWay(_)) => Ok(Went::NotYet),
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

    fn merge_piece(store: &Store, dir: &Path, piece: &Work, tree: &Tree) -> Result<(), Trouble> {
        if let Some(hash) = git::merge(dir, &tree.branch, &tree.into, &merge_message(&tree.branch, &piece.title))? {
            store.write(|tx| tx.save_merge(piece.post.0, Some(piece.id.0), &hash)).map_err(anyhow::Error::from)?;
        }
        Ok(())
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
            let me = flow::asking(tx, who)?;
            flow::moderates(tx, &me, post)?;
            flow::can_be_solved(tx, me.as_ref(), post)?;
            Ok::<_, Error>(tx.post(post)?.map(|p| p.title))
        })?;
        let (Some(title), dir) = (title, Path::new(&whole.project)) else { return Ok(()) };
        let folder = whole.folder.clone().unwrap_or_default();
        if let Some(top) = self.top(whole.folder.as_deref()).filter(|t| t.exists()) {
            let left = few(git::uncommitted(&top)?);
            if !left.is_empty() {
                return Err(refuse(Refusal::Conflict, format!("commit in {folder} first: {}", left.join(", "))));
            }
            if let Some(why) = self.not_along(dir, Some(&folder), &whole.branch)? {
                return Err(refuse(Refusal::Conflict, format!("the post is not solved yet: in {folder}, {why}")));
            }
        }
        if !git::has_branch(dir, &whole.branch)? {
            return Ok(());
        }
        recover(store, dir, (post, None), (&whole.branch, &whole.into))?;
        if git::commits(dir, &whole.branch, &whole.into)? == 0 {
            if store.write(|tx| tx.change_merges(post, None))?.is_empty() {
                Self::elsewhere(store, dir, post, whole.folder.as_deref(), key)?;
            }
            return Ok(());
        }
        let (branch, into) = (&whole.branch, &whole.into);
        let merged = git::merge(dir, branch, into, &merge_message(branch, &title));
        if let Err(Trouble::InTheWay(_)) = &merged
            && let Some(other) = store.write(|tx| self.wait(tx, post))?
        {
            let what = format!(
                "the post is not solved yet: #{} ({}) is changing the same files in the project's folder. End your \
                 turn; you are woken when it is through, and then solve the post again. There is nothing to ask the \
                 boss for, and leave those files as they are",
                other.n, other.title
            );
            return Err(refuse(Refusal::Conflict, what));
        }
        let hash = merged.map_err(|e| match e {
            Trouble::Clash(why) => {
                let what =
                    format!("{why}. In {folder}, take {into} in, solve them, check, commit, and solve the post again");
                refuse(Refusal::Conflict, what)
            }
            Trouble::No(why) => {
                let what = format!("the post is not solved, its work is not in: {why}. Ask the boss what to do");
                refuse(Refusal::Conflict, what)
            }
            Trouble::InTheWay(why) => {
                let what = format!(
                    "the post is not solved, its work is not in: {why}\nIn {}, commit what is yours of these (a file \
                     that is not in git: move it away), and solve the post again. Leave what is not, and ask the boss \
                     about it",
                    whole.project
                );
                refuse(Refusal::Conflict, what)
            }
            e => e.into(),
        })?;
        if let Some(hash) = hash {
            store.write(|tx| tx.save_merge(post, None, &hash))?;
        }
        Ok(())
    }

    /// The post's work goes in when the other post is through that works in the project's folder; which one.
    fn wait(&self, tx: &Tx, post: i64) -> Result<Option<Post>, Error> {
        let Some(this) = tx.post(post)? else { return Ok(None) };
        let other = tx.works_there(this.project.0)?.filter(|id| *id != post).map_or(Ok(None), |id| tx.post(id))?;
        if let Some(other) = &other {
            Self::wait_for(tx, post, other)?;
        }
        Ok(other)
    }

    /// Until the other one makes room in the project's folder, which it does not while it waits for this one.
    fn wait_for(tx: &Tx, post: i64, other: &Post) -> Result<(), Error> {
        if tx.waits_through(other.id.0, post)? {
            flow::go_first(tx, other)?;
        }
        Ok(tx.set_waits(post, true)?)
    }

    /// Where a moderator changes files itself: in the project's folder, one post at a time, or in the post's own.
    fn place(&self, store: &Store, who: Who, post: i64, key: &str) -> Result<Did, Error> {
        let did = |tx: &Tx| {
            let did = Did { rev: tx.rev, id: Id(post) };
            tx.answer(key, did.clone())?;
            Ok::<_, Error>(did)
        };
        let (there, project) = store.write(|tx| {
            flow::moderates(tx, &flow::asking(tx, who)?, post)?;
            let there = tx.post(post)?.ok_or_else(|| refuse(Refusal::NotFound, "the post is gone"))?;
            let project = tx.project(there.project.0)?.ok_or_else(|| refuse(Refusal::NotFound, "no project"))?;
            Ok::<_, Error>((there, project))
        })?;
        let lane = self.project(&project.path);
        let _only = lock(&lane);
        let dir = Path::new(&project.path);
        // Leave out files that were already dirty when the moderator took the shared checkout.
        let dirty = git::uncommitted(dir).unwrap_or_default();
        let dirty = serde_json::to_string(&dirty).map_err(anyhow::Error::from)?;
        let mut other = None;
        let own = store.write(|tx| {
            if let Some(did) = tx.answered(key)? {
                return Ok(Some(did));
            }
            // (it may have been solved or joined while this waited for git)
            flow::moderates(tx, &flow::asking(tx, who)?, post)?;
            if tx.post(post)?.is_none_or(|p| p.state == PostState::Done) {
                return Err(refuse(Refusal::Conflict, "this post is solved: nothing is changed for it any more"));
            }
            let has_own = tx.whole(post)?.is_some_and(|w| w.folder.is_some());
            let free = !has_own && tx.works_there(project.id.0)?.is_none_or(|p| p == post);
            if !free && git::checked_out(dir).is_ok() {
                return Ok(None);
            }
            // (without a branch checked out there is no other place; one that stands still is not waited for)
            other = tx.works_there(project.id.0)?.filter(|p| *p != post).map_or(Ok(None), |id| tx.post(id))?;
            // (nor is one that was stopped, but its last run may still write there)
            other = other.take().filter(|p| p.state == PostState::Doing || !p.working.is_empty());
            if let Some(other) = &other {
                Self::wait_for(tx, post, other)?;
                return Ok(None);
            }
            if free {
                if tx.works_there(project.id.0)? != Some(post) {
                    tx.set_dirty_start(post, &dirty)?;
                }
                tx.set_works_there(post, true)?;
            }
            did(tx).map(Some)
        })?;
        if let Some(other) = other {
            let what = format!(
                "#{} ({}) is changing files in the project's folder, and without git there is no other place to work. \
                 End your turn; you are woken when it is through. There is nothing to ask the boss for",
                other.n, other.title
            );
            return Err(refuse(Refusal::Conflict, what));
        }
        if let Some(did) = own {
            return Ok(did);
        }
        self.whole(store, dir, &there, &word(&project.name))?;
        store.write(did)
    }

    /// The post's branch and folder, made when they are first needed.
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
                let dirty = serde_json::to_string(&git::uncommitted(dir)?).map_err(anyhow::Error::from)?;
                store.write(|tx| {
                    if tx.works_there(post.project.0)? != Some(post.id.0) {
                        tx.set_dirty_start(post.id.0, &dirty)?;
                    }
                    tx.set_whole(&whole)
                })?;
                self.ensure_whole(&whole)?;
                return Ok(whole);
            }
        }
        unreachable!("there is always another number")
    }

    /// The names a piece's branch and folder get: ones that nothing has.
    fn plan(&self, store: &Store, dir: &Path, piece: &Work) -> Result<Tree, Error> {
        git::checked_out(dir).map_err(|e| match e {
            Trouble::No(why) => {
                Trouble::No(format!("{why}: change the files in the project's folder, without a branch"))
            }
            e => e,
        })?;
        let (post, project) = store.write(|tx| -> Result<_, Error> {
            let post = tx.post(piece.post.0)?.ok_or_else(|| refuse(Refusal::NotFound, "the post is gone"))?;
            let project = tx.project(post.project.0)?.map(|p| p.name).unwrap_or_default();
            Ok((post, project))
        })?;
        let word = word(&project);
        let (n, into) = (post.n, self.whole(store, dir, &post, &word)?.branch);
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

    /// Why what is in a working folder would not all go along with its branch, and what to do about it.
    fn not_along(&self, dir: &Path, folder: Option<&str>, branch: &str) -> anyhow::Result<Option<String>> {
        let Some(top) = self.top(folder).filter(|t| t.join(".git").exists()) else { return Ok(None) };
        if let Some(at) = git::astray(&top, branch)? {
            return Ok(Some(format!(
                "the folder is at {at}, which is not in {branch}, and only {branch} goes in. End a rebase or the like if \
                 one is going on; then `git switch {branch}`, and `git merge {at}` if that is part of the work"
            )));
        }
        let left = left::find(&top, Some(dir))?;
        if left.is_empty() {
            return Ok(None);
        }
        let names = left.iter().map(|l| match l {
            Loose::Ignored(path) => format!("{path} (git ignores it)"),
            Loose::Repository(path) => format!("{path} (a repository of its own, with work that is nowhere else)"),
        });
        Ok(Some(format!(
            "some of what is there does not go along with the branch, and the folder is removed: {}. Commit what belongs \
             in the project: an ignored file with `git add -f`, a repository's files once its `.git` is removed. What \
             else was asked for, hand over with `quattro say --attach PATH`. Then delete these here, and say the same \
             again",
            few(names.collect()).join(", ")
        )))
    }

    /// Nothing was changed in the folder that was asked for: refused once if something was in the project's instead.
    /// It may be the boss's, who works there too, so the same said again holds.
    fn elsewhere(store: &Store, dir: &Path, post: i64, folder: Option<&str>, key: &str) -> Result<(), Error> {
        let (Some(folder), Some(before)) = (folder, store.write(|tx| tx.dirty_before(post))?) else { return Ok(()) };
        let before: Vec<String> = serde_json::from_str(&before).unwrap_or_default();
        let now = git::uncommitted(dir)?;
        let new: Vec<String> = now.iter().filter(|f| !before.contains(f)).cloned().collect();
        if new.is_empty() {
            return Ok(());
        }
        let told = format!(
            "nothing is changed in {folder}, but in the project's folder, {}, there are changes since the work began: \
             {}. If that was you: make the same changes in {folder} and commit them there. Then take back your own by hand in \
             the project's folder, line by line, and delete the files you made; never with git (checkout, restore, \
             reset, clean, stash), which would take the boss's along. If it was not you, leave them. Then say the same \
             again",
            dir.display(),
            few(new).join(", ")
        );
        let now = serde_json::to_string(&now).map_err(anyhow::Error::from)?;
        store.write(|tx| {
            tx.set_dirty_start(post, &now)?;
            tx.refuse(key, &told)
        })?;
        Err(refuse(Refusal::Conflict, told))
    }

    fn measure(&self, store: &Store, tree: &Tree) -> anyhow::Result<()> {
        let top = self.top(tree.folder.as_deref()).filter(|t| t.exists());
        let dir = Path::new(&tree.project);
        let mut changes = git::changes(dir, top.as_deref(), &tree.branch, &tree.into)?;
        // (some of it may be in already: the core ended right after, and its owner went on)
        let Some(piece) = store.write(|tx| tx.work(tree.work))? else { return Ok(()) };
        recover(store, dir, (piece.post.0, Some(tree.work)), (&tree.branch, &tree.into))?;
        for merge in store.write(|tx| tx.change_merges(piece.post.0, Some(tree.work)))? {
            let before = git::brought(dir, &merge)?;
            changes.added += before.added;
            changes.removed += before.removed;
            changes.paths.extend(before.paths);
        }
        changes.paths.sort();
        changes.paths.dedup();
        Ok(store.write(|tx| tx.set_changes(tree.work, &changes))?)
    }

    /// The session ran a command that may have committed in the project's folder, or in its post's. Others commit there too, the
    /// boss among them: a commit is the session's if it was made meanwhile and the command names it.
    pub fn committed(&self, store: &Store, session: i64, ran: &Ran) -> anyhow::Result<()> {
        let (project, whole) = store.write(|tx| -> anyhow::Result<_> {
            let post = tx.session(session)?.map_or(Ok(None), |s| tx.post(s.post))?;
            let whole = post.as_ref().map_or(Ok(None), |p| tx.whole(p.id.0))?;
            Ok((post.map_or(Ok(None), |p| tx.project(p.project.0))?, whole))
        })?;
        let Some(project) = project else { return Ok(()) };
        let own = whole.and_then(|w| self.top(w.folder.as_deref())).filter(|t| t.exists());
        for dir in [Some(Path::new(&project.path)), own.as_deref()].into_iter().flatten() {
            Self::committed_in(dir, store, session, ran)?;
        }
        Ok(())
    }

    fn committed_in(dir: &Path, store: &Store, session: i64, ran: &Ran) -> anyhow::Result<()> {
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
            if let Some(tree) = store.write(|tx| tx.tree(work))?.filter(|t| !t.closed) {
                self.ensure(&tree)?;
            }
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
    /// lost: what is not committed is, before; what git does not take is kept elsewhere, and the post says where; and
    /// a branch with something of its own stays.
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

    /// A folder goes. What is in it and nowhere else does not: returns where that is.
    fn clear(&self, dir: &Path, folder: Option<&str>, branch: &str, message: &str) -> (Kept, anyhow::Result<()>) {
        let mut kept = Kept::default();
        let Some(top) = self.top(folder) else { return (kept, Ok(())) };
        let result = self.empty(dir, &top, branch, message, &mut kept).and_then(|()| git::remove(dir, &top));
        (kept, result)
    }

    fn empty(&self, dir: &Path, top: &Path, branch: &str, message: &str, kept: &mut Kept) -> anyhow::Result<()> {
        if !top.exists() {
            return Ok(());
        }
        let name = top.file_name().unwrap_or_default().to_string_lossy();
        let place = (1..)
            .map(|n| self.kept.join(if n == 1 { name.to_string() } else { format!("{name}-{n}") }))
            .find(|p| !p.exists())
            .unwrap_or_default();
        kept.place = slashes(&place);
        if !top.join(".git").exists() {
            // (git knows nothing of what is in it)
            if left::anything(top)? {
                std::fs::create_dir_all(&self.kept)?;
                std::fs::rename(top, &place)?;
                kept.files.push(String::new());
            }
            return Ok(());
        }
        for left in left::find(top, Some(dir))? {
            match left::keep(top, &left, &place, branch)? {
                Some(branch) => kept.branches.push(branch),
                None => kept.files.push(left.path().into()),
            }
        }
        git::commit_all(top, branch, message)?;
        kept.branches.extend(git::keep_tip(top, branch)?);
        Ok(())
    }

    fn put_whole_away(&self, store: &Store, whole: &Whole) -> anyhow::Result<()> {
        let project = self.project(&whole.project);
        let _only = lock(&project);
        let dir = Path::new(&whole.project);
        if !dir.is_dir()
            // (the boss may have opened the post again since)
            || !store
                .write(|tx| tx.wholes_left())?
                .iter()
                .any(|w| w.post == whole.post && w.project == whole.project && w.folder == whole.folder)
        {
            return Ok(());
        }
        let (kept, cleared) = self.clear(dir, whole.folder.as_deref(), &whole.branch, "Left when the post was solved");
        kept.tell(store, whole.post, None)?;
        cleared?;
        let branch = git::delete_branch(dir, &whole.branch, &whole.into)?;
        Kept::in_use(&whole.branch, &branch).tell(store, whole.post, None)?;
        if branch != git::Branch::Gone {
            return Ok(store.write(|tx| tx.set_whole(&Whole { folder: None, ..whole.clone() }))?);
        }
        Ok(store.write(|tx| tx.whole_is_in(whole.post))?)
    }

    fn put_away(&self, store: &Store, tree: &Tree) -> anyhow::Result<()> {
        let project = self.project(&tree.project);
        let _only = lock(&project);
        let dir = Path::new(&tree.project);
        if !dir.is_dir()
            || store
                .write(|tx| tx.tree(tree.work))?
                .is_none_or(|now| now.project != tree.project || now.folder != tree.folder)
        {
            return Ok(());
        }
        let (kept, cleared) = self.clear(dir, tree.folder.as_deref(), &tree.branch, "Left when the piece ended");
        if let Some(piece) = store.write(|tx| tx.work(tree.work))? {
            kept.tell(store, piece.post.0, Some(&piece))?;
        }
        cleared?;
        // (its branch is gone already when a core ended right after removing it)
        let mut empty = false;
        if !tree.dropped {
            let branch = git::delete_branch(dir, &tree.branch, &tree.into)?;
            if let Some(piece) = store.write(|tx| tx.work(tree.work))? {
                Kept::in_use(&tree.branch, &branch).tell(store, piece.post.0, Some(&piece))?;
            }
            empty = branch == git::Branch::Gone;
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

    mod killed;
    mod lost;
    mod meanwhile;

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
            sh(&top, &["config", "user.name", "t"]);
            sh(&top, &["config", "user.email", "t@example.invalid"]);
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
                Act::Project { .. }
                | Act::Move { .. }
                | Act::Branch { .. }
                | Act::Place { .. }
                | Act::Done { .. }
                | Act::Merge { .. }
                | Act::Drop { .. }
                | Act::Solve { .. } => self.pieces.act(&self.store, who, &request),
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
            self.does(
                self.moderator,
                Act::Solve {
                    post: self.post,
                    result: "Done".into(),
                    todo: None,
                    title,
                    section,
                    body,
                    replaces: vec![],
                },
            )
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
    fn a_piece_is_not_done_before_its_owner_has_read_what_came_for_it_in_the_post() {
        let b = bench(Some(""));
        let (work, kai) = b.piece("kai");
        b.does(b.moderator, Act::Say { post: b.post, parent: None, body: "@kai the gap too".into() }).unwrap();
        let refused = b.done(work, kai).unwrap_err();
        assert_eq!(refused.code, Refusal::Conflict);
        assert!(refused.message.contains("the gap too"), "{}", refused.message);
        assert_ne!(b.row(work).state, WorkState::Done);
        b.done(work, kai).unwrap();
        assert_eq!(b.row(work).state, WorkState::Done);
        assert!(schedule::start(&b.store, 9).unwrap().iter().all(|g| Who::Session(g.session.id) != kai));
    }

    #[test]
    fn moving_a_repository_reconnects_the_whole_post_and_its_dirty_piece() {
        let b = bench(Some("app"));
        let (work, owner) = b.piece("kai");
        b.does(owner, Act::Branch { work }).unwrap();
        let folder = b.folder(work);
        commit(&folder, "committed", "first");
        std::fs::write(folder.join("unfinished"), "second").unwrap();
        sh(&folder, &["add", "unfinished"]);
        std::fs::write(folder.join("unfinished"), "third").unwrap();
        let before = sh(&folder, &["status", "--porcelain"]);
        let moved = b._temp.path().join("renamed");
        std::fs::rename(b.dir.parent().unwrap(), &moved).unwrap();
        let project = b.store.write(|tx| tx.post(b.post.0)).unwrap().unwrap().project;
        let relocate = |who, path: &Path| b.does(who, Act::Move { project, path: path.to_string_lossy().into_owned() });
        assert_eq!(relocate(owner, &moved).unwrap_err().code, Refusal::NotAllowed);
        let other = b._temp.path().join("other");
        std::fs::create_dir_all(other.join("app")).unwrap();
        sh(&other, &["init", "-q", "-b", "main"]);
        assert_eq!(relocate(Who::Boss, &other.join("app")).unwrap_err().code, Refusal::Conflict);
        assert_eq!(relocate(Who::Boss, &moved).unwrap_err().code, Refusal::Conflict);
        assert_eq!(relocate(Who::Boss, &moved.join("app")).unwrap(), project);
        assert_eq!(sh(&folder, &["status", "--porcelain"]), before);
        assert_eq!(std::fs::read_to_string(folder.join("unfinished")).unwrap(), "third");
        assert_eq!(sh(&folder, &["show", ":app/unfinished"]), "second");
        commit(&folder, "unfinished", "done");
        b.done(work, owner).unwrap();
        b.solve().unwrap();
        assert_eq!(std::fs::read_to_string(moved.join("app/committed")).unwrap(), "first");
        assert_eq!(std::fs::read_to_string(moved.join("app/unfinished")).unwrap(), "done");
    }

    #[test]
    fn a_project_put_back_as_another_folder_is_still_the_project() {
        let b = bench(Some(""));
        let id = b.store.write(|tx| tx.post(b.post.0)).unwrap().unwrap().project;
        let missing = || {
            b.store.write(|tx| tx.refresh_folders()).unwrap();
            b.store.write(|tx| tx.project(id.0)).unwrap().unwrap().missing
        };
        let old = b._temp.path().join("old");
        std::fs::rename(&b.dir, &old).unwrap();
        assert!(missing());
        // cloned again: it has the project's history
        sh(b._temp.path(), &["clone", "-q", &old.to_string_lossy(), &b.dir.to_string_lossy()]);
        assert!(!missing());
        // something without it, until the boss says that this is the project
        let clone = b._temp.path().join("clone");
        std::fs::rename(&b.dir, &clone).unwrap();
        std::fs::create_dir(&b.dir).unwrap();
        assert!(missing());
        b.does(Who::Boss, Act::Move { project: id, path: b.dir.to_string_lossy().into_owned() }).unwrap();
        assert!(!missing());
    }

    #[test]
    fn a_moved_folder_that_is_added_again_is_the_same_project() {
        let b = bench(Some(""));
        let id = b.store.write(|tx| tx.post(b.post.0)).unwrap().unwrap().project;
        let add = |path: &Path| b.does(Who::Boss, Act::Project { path: path.to_string_lossy().into_owned() }).unwrap();
        // a clone is another folder, also while the first is gone
        let (moved, clone) = (b._temp.path().join("moved"), b._temp.path().join("clone"));
        sh(b._temp.path(), &["clone", "-q", &b.dir.to_string_lossy(), &clone.to_string_lossy()]);
        std::fs::rename(&b.dir, &moved).unwrap();
        assert_ne!(add(&clone), id);
        assert_eq!(add(&moved), id);
        let project = b.store.write(|tx| tx.project(id.0)).unwrap().unwrap();
        assert_eq!((project.name.as_str(), project.missing), ("moved", false));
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

    #[tokio::test]
    async fn changes_survive_both_merges_and_include_the_working_copy() {
        use crate::changes::{Answer, Query, Read, prepare};
        let b = bench(Some("nested"));
        let (work, owner) = b.piece("kai");
        b.does(owner, Act::Branch { work }).unwrap();
        let folder = b.folder(work);
        let get = |piece: bool, path: Option<&str>, side: Option<&str>, read| {
            let query = Query {
                post: (!piece).then_some(b.post.0),
                work: piece.then_some(work.0),
                path: path.map(String::from),
                side: side.map(String::from),
            };
            prepare(&b.store, None, query, read)
        };
        let patch = |piece, path| {
            let Answer::Patch(p) = get(piece, Some(path), None, Read::Patch).unwrap() else { panic!() };
            p
        };
        let list = |piece| {
            let Answer::List(l) = get(piece, None, None, Read::List).unwrap() else { panic!() };
            l
        };
        let img = "nested/new [1].png";
        let bytes = b"image\0bytes";
        std::fs::write(folder.join("new [1].png"), bytes).unwrap();
        std::fs::write(folder.join("a.txt"), "one\nTWO\nthree\n").unwrap();
        std::fs::write(folder.join("big"), "x".repeat(400_000)).unwrap();
        assert!(patch(true, "nested/big").cut);
        std::fs::remove_file(folder.join("big")).unwrap();
        let files = list(true);
        assert_eq!(files.total, 2);
        assert_eq!(files.files[0].kind, ChangeKind::Changed);
        assert_eq!((files.files[0].added, files.files[0].removed), (1, 1));
        assert_eq!(files.files[1].r#type, ChangeType::Image);
        b.pieces.after(&b.store, work.0).unwrap();
        let branch = b.row(work).branch.unwrap();
        assert_eq!((branch.files, branch.added, branch.removed), (2, 1, 1), "as many as the list has");
        assert_eq!(list(false), files);
        assert_eq!(patch(true, img).patch, "");
        let text = patch(true, "nested/a.txt");
        assert!(text.patch.starts_with("@@") && text.patch.contains("-two\n+TWO") && !text.cut);
        assert!(
            matches!(get(true,Some(img),Some("old"),Read::Image),Err(Error::Refused(r)) if r.code==Refusal::NotFound)
        );
        let Answer::Image(mut cmd, mime) = get(true, Some(img), Some("new"), Read::Image).unwrap() else { panic!() };
        assert_eq!(mime, "image/png");
        assert_eq!(cmd.output().await.unwrap().stdout, bytes);
        assert_eq!(sh(&folder, &["diff", "--cached", "--name-only"]), "");
        commit(&folder, "a.txt", "one\nTWO\nthree\n");
        b.done(work, owner).unwrap();
        commit(&b.whole(), "moderator.txt", "also mine\n");
        b.solve().unwrap();
        b.end_runs();
        b.tidy();
        b.tidy();
        assert!(!folder.exists());
        assert_eq!(list(true), files);
        assert_eq!(list(false).total, 3);
        assert_eq!(patch(true, "nested/a.txt"), text);
        assert!(patch(false, "nested/moderator.txt").patch.contains("+also mine"));
        let Answer::Image(mut cmd, _) = get(false, Some(img), Some("new"), Read::Image).unwrap() else { panic!() };
        assert_eq!(cmd.output().await.unwrap().stdout, bytes);
    }

    #[test]
    fn changes_count_files_beyond_the_list_limit() {
        use crate::changes::{Answer, Query, Read, prepare};
        let b = bench(Some(""));
        let (work, owner) = b.piece("kai");
        b.does(owner, Act::Branch { work }).unwrap();
        let folder = b.folder(work);
        for i in 0..2001 {
            std::fs::write(folder.join(format!("{i:04}.txt")), "line").unwrap();
        }
        let query = Query { post: None, work: Some(work.0), path: None, side: None };
        let Answer::List(list) = prepare(&b.store, None, query, Read::List).unwrap() else { panic!() };
        assert_eq!((list.total, list.files.len()), (2001, 2000));
        assert_eq!(list.files[1999].path, "1999.txt");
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
        use crate::changes::{Answer, Query, Read, prepare};
        let query = || Query { post: Some(b.post.0), work: None, path: None, side: None };
        let Answer::List(list) = prepare(&b.store, None, query(), Read::List).unwrap() else { panic!() };
        assert_eq!(list.files.iter().map(|f| &f.path).collect::<Vec<_>>(), all.iter().collect::<Vec<_>>());
        std::fs::write(b.dir.join("was-dirty"), "already here").unwrap();
        b.does(b.moderator, Act::Place { post: b.post }).unwrap();
        std::fs::write(b.dir.join("live"), "new").unwrap();
        let Answer::List(list) = prepare(&b.store, None, query(), Read::List).unwrap() else { panic!() };
        assert!(list.files.iter().any(|f| f.path == "apps/web/live"));
        assert!(list.files.iter().all(|f| !f.path.ends_with("was-dirty")));

        // without git there is nothing to tell
        let plain = bench(None);
        let Who::Session(vic) = plain.moderator else { panic!() };
        plain.pieces.committed(&plain.store, vic, &ran("git commit -m x", "")).unwrap();
    }

    #[test]
    fn posts_at_work_at_once_do_not_get_into_each_others_way() {
        let b = bench(Some(""));
        let project = b.store.write(|tx| tx.post(b.post.0)).unwrap().unwrap().project;
        let others = b.does(Who::Boss, Act::Post { project, body: "And this".into(), origin: None }).unwrap();
        let given = schedule::start(&b.store, 9).unwrap();
        let two = &given.iter().find(|g| g.session.post == others.0).unwrap();
        let (session, turn, two) = (two.session.id, two.turn, Who::Session(two.session.id));
        let row = |post: Id| b.store.write(|tx| tx.post(post.0)).unwrap().unwrap();
        let own = || b.store.write(|tx| tx.whole(others.0)).unwrap().and_then(|w| w.folder).map(PathBuf::from);
        let solve = |who, post| {
            b.does(
                who,
                Act::Solve {
                    post,
                    result: "Done".into(),
                    todo: None,
                    title: None,
                    section: None,
                    body: None,
                    replaces: vec![],
                },
            )
        };

        // the first has the project's folder, also when it asks again; the second gets one of its own
        for _ in 0..2 {
            b.does(b.moderator, Act::Place { post: b.post }).unwrap();
            assert!(b.store.write(|tx| tx.whole(b.post.0)).unwrap().is_none());
            b.does(two, Act::Place { post: others }).unwrap();
        }
        assert_eq!(b.does(two, Act::Place { post: b.post }).unwrap_err().code, Refusal::NotAllowed);
        std::fs::write(b.dir.join("a.txt"), "half").unwrap();
        commit(&own().unwrap(), "a.txt", "one\ntwo\nthree\nfour\n");

        // the same file: the second waits, and nobody asks the boss
        let refused = solve(two, others).unwrap_err();
        assert!(refused.code == Refusal::Conflict && refused.message.contains("#1"), "{}", refused.message);
        flow::end(&b.store, session, turn, None).unwrap();
        assert_eq!((row(others).state, row(others).waits_for), (PostState::Doing, Some(b.post)));
        assert_eq!(row(b.post).waits_for, None);
        assert!(schedule::start(&b.store, 9).unwrap().is_empty());

        // once the first is through, it is woken and its work goes in
        std::fs::write(b.dir.join("a.txt"), "zero\none\ntwo\nthree\n").unwrap();
        sh(&b.dir, &["commit", "-qam", "first"]);
        solve(b.moderator, b.post).unwrap();
        assert_eq!(row(others).waits_for, None);
        let given = schedule::start(&b.store, 9).unwrap();
        assert_eq!((given.len(), given[0].session.id, given[0].wakes[0].why), (1, session, crate::store::Why::Free));
        solve(two, others).unwrap();
        assert_eq!(std::fs::read_to_string(b.dir.join("a.txt")).unwrap(), "zero\none\ntwo\nthree\nfour\n");
        flow::end(&b.store, session, given[0].turn, None).unwrap();
        b.pieces.tidy(&b.store, &b.pieces.untidy(&b.store).unwrap());
        assert!(own().is_none());

        // solved is solved: the folder is free for the next
        b.does(Who::Boss, Act::Say { post: others, parent: None, body: "More".into() }).unwrap();
        b.does(two, Act::Place { post: others }).unwrap();
        assert!(own().is_none());
    }

    #[test]
    fn a_post_waits_for_what_another_one_makes() {
        let b = bench(None);
        let project = b.store.write(|tx| tx.post(b.post.0)).unwrap().unwrap().project;
        let new = |body: &str| b.does(Who::Boss, Act::Post { project, body: body.into(), origin: None }).unwrap();
        let (second, third) = (new("A backup of it"), new("The same thing"));
        let given = schedule::start(&b.store, 9).unwrap();
        let of = |post: Id| given.iter().find(|g| g.session.post == post.0).unwrap();
        let two = Who::Session(of(second).session.id);
        let row = |post: Id| b.store.write(|tx| tx.post(post.0)).unwrap().unwrap();
        let wait = |who, post, other| b.does(who, Act::Wait { post, other });

        wait(two, second, b.post).unwrap();
        assert_eq!(wait(b.moderator, b.post, second).unwrap_err().code, Refusal::Conflict, "each for the other");
        assert_eq!(wait(two, second, second).unwrap_err().code, Refusal::Invalid);
        flow::end(&b.store, of(second).session.id, of(second).turn, None).unwrap();
        assert_eq!((row(second).state, row(second).waits_for), (PostState::Doing, Some(b.post)));
        assert!(schedule::start(&b.store, 9).unwrap().is_empty());

        // the post that goes on with it is the one to wait for
        b.does(b.moderator, Act::Join { post: b.post, into: third }).unwrap();
        assert_eq!(row(second).waits_for, Some(third));
        let solve = Act::Solve {
            post: third,
            result: "Done".into(),
            todo: None,
            title: None,
            section: None,
            body: None,
            replaces: vec![],
        };
        let three = Who::Session(of(third).session.id);
        assert!(b.does(three, solve.clone()).unwrap_err().message.contains("Do it"), "it hears of what it got first");
        b.does(three, solve).unwrap();
        assert_eq!(row(second).waits_for, None);
        let given = schedule::start(&b.store, 9).unwrap();
        assert_eq!(
            (given.len(), given[0].session.post, given[0].wakes[0].why),
            (1, second.0, crate::store::Why::Ready)
        );
        assert_eq!(wait(two, second, third).unwrap_err().code, Refusal::Conflict, "there is nothing to wait for");
    }

    #[test]
    fn what_is_in_the_way_and_is_nobodys_comes_to_the_moderator() {
        let b = bench(Some(""));
        let (work, kai) = b.piece("kai");
        b.does(kai, Act::Branch { work }).unwrap();
        commit(&b.folder(work), "a.txt", "one\n");
        b.done(work, kai).unwrap();
        std::fs::write(b.dir.join("a.txt"), "the boss's").unwrap();
        assert_eq!(b.solve().unwrap_err().code, Refusal::Conflict);
        assert!(!b.store.write(|tx| tx.waiting_posts(1)).unwrap().iter().any(|p| p.id == b.post));
    }

    #[test]
    fn without_git_one_post_after_the_other_changes_files() {
        let b = bench(None);
        let project = b.store.write(|tx| tx.post(b.post.0)).unwrap().unwrap().project;
        let second = b.does(Who::Boss, Act::Post { project, body: "And this".into(), origin: None }).unwrap();
        let run = schedule::start(&b.store, 9).unwrap().remove(0);
        let two = Who::Session(run.session.id);
        b.does(b.moderator, Act::Place { post: b.post }).unwrap();
        let refused = b.does(two, Act::Place { post: second }).unwrap_err();
        assert!(refused.code == Refusal::Conflict && refused.message.contains("#1"), "{}", refused.message);
        flow::end(&b.store, run.session.id, run.turn, None).unwrap();
        let waits_for = || b.store.write(|tx| tx.post(second.0)).unwrap().unwrap().waits_for;
        assert_eq!(waits_for(), Some(b.post));
        b.solve().unwrap();
        assert_eq!(waits_for(), None);
        let run = schedule::start(&b.store, 9).unwrap().remove(0);
        assert_eq!((run.session.post, run.wakes[0].why), (second.0, crate::store::Why::Free));
        b.does(two, Act::Place { post: second }).unwrap();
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
