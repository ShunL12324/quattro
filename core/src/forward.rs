//! A branch and the folder that has it checked out go from one commit to a later one: both, or neither. Not with
//! `git merge --ff-only`: that moves whatever branch is checked out by then, and overwrites files that git ignores.
//!
//! Git's own locks keep others out meanwhile, held by git processes that wait for more to read: they let go when we
//! end, however that is. What happened is looked up, not taken from what the commands say on the way. A core that is
//! killed in between leaves files that are already what the merge brings, and those are in nobody's way.

use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Output, Stdio};
use std::time::{Duration, Instant};

use anyhow::Context;

use crate::git::{self, Git, Trouble, git};
use crate::left;

/// Between two looks at whether somebody else's git is through.
const LOOK: Duration = Duration::from_millis(50);
const LOOKS: usize = 40;
/// For a git to start and take its lock.
const START: Duration = Duration::from_secs(20);

const SUBMODULE: &str = "160000";

/// A path that the merge changes; without a mode it is not there.
struct Change {
    path: String,
    was: String,
    mode: String,
    hash: String,
}

impl Change {
    fn comes(&self) -> bool {
        self.was == "000000"
    }

    fn goes(&self) -> bool {
        self.mode == "000000"
    }
}

fn stays<T>(into: &str, why: &str) -> Git<T> {
    Err(Trouble::InTheWay(format!("the folder of {into} could not move forward to the merge: {}", why.trim())))
}

fn stderr(out: &Output) -> String {
    String::from_utf8_lossy(&out.stderr).into_owned()
}

/// Git with something to read, and maybe another index than the folder's.
fn run(top: &Path, index: Option<&Path>, args: &[&str], input: &str) -> anyhow::Result<Output> {
    let mut cmd = git::command(top);
    cmd.args(args).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    if let Some(index) = index {
        cmd.env("GIT_INDEX_FILE", index);
    }
    let mut child = cmd.spawn().context("running git")?;
    let mut stdin = child.stdin.take().context("no way to tell git")?;
    // (it may say more than a pipe holds before it has read all)
    std::thread::scope(|s| {
        s.spawn(move || stdin.write_all(input.as_bytes()));
        child.wait_with_output().context("running git")
    })
}

pub fn forward(dir: &Path, into: &str, ours: &str, made: &str) -> Git<()> {
    let top = PathBuf::from(git(dir, &["rev-parse", "--show-toplevel"])?);
    let changes = changes(&top, ours, made)?;
    // (a file only touched is no change; it says so when there are others)
    git::output(&top, &["update-index", "-q", "--refresh"])?;
    let path = |name: &str| git(&top, &["rev-parse", "--path-format=absolute", "--git-path", name]).map(PathBuf::from);
    let index = path("index")?;
    let locks = [path("index.lock")?, path("HEAD.lock")?, path(&format!("{}.lock", git::head(into)))?];

    // From here on nobody else's git changes the index, and with it the files
    let mut held = None;
    for _ in 0..3 {
        let before = staged(&top, ours)?;
        let Some(holder) = hold_index(&top, &index)? else { break };
        if staged(&top, ours)? == before {
            held = Some((holder, before));
            break;
        }
        // somebody is at it: changing branches, maybe, which ends a moment after it let go of the index
        drop(holder);
        std::thread::sleep(LOOK * 6);
    }
    let Some((held, staged)) = held else {
        return stays(
            into,
            &locked(&locks).unwrap_or_else(|| "another git is at work there; try again in a moment".into()),
        );
    };
    // nor the branch, nor which one is checked out.
    let mut branch = Branch::hold(&top, into, ours, made)?;
    if !branch.held {
        let why = branch.end()?;
        drop(held);
        return stays(into, &locked(&locks).unwrap_or(why));
    }
    if git::checked_out(&top).ok().as_deref() != Some(into) {
        return stays(into, "another branch was checked out there meanwhile");
    }

    // Anything the boss has at a path that the merge changes stops it. What is as merged already is nobody's own.
    let staged: HashMap<String, Change> = parse(&staged)?.into_iter().map(|c| (c.path.clone(), c)).collect();
    // (the folder of a submodule is not touched when it only goes to another commit)
    let edited = git(&top, &["diff", "--name-only", "-z", "--no-renames", "--no-ext-diff", "--ignore-submodules=all"])?;
    let edited: HashSet<&str> = edited.split('\0').collect();
    let (submodules, loose) = replaced(&top, &changes)?;
    let differs = |c: &&Change| edited.contains(&*c.path) || loose.contains(&c.path);
    let mut same = there(&top, changes.iter().filter(differs))?;
    same.extend(changes.iter().filter(|c| staged.contains_key(&c.path) && !differs(c)).map(|c| c.path.clone()));
    let own = changes.iter().filter(|c| {
        staged.get(&c.path).is_some_and(|s| (&s.mode, &s.hash) != (&c.mode, &c.hash))
            || differs(c) && !same.contains(&c.path)
    });
    // (a file in the place of a folder is no change by itself)
    let mut lost: Vec<&str> = own.map(|c| &*c.path).collect();
    lost.extend(loose.iter().chain(&submodules).map(|f| &**f).filter(|f| !same.contains(*f)));
    lost.sort_unstable();
    lost.dedup();
    if !lost.is_empty() {
        let why = "it changes files that have something there that is in no commit (changed, deleted, staged, ignored \
                   or never added), or a submodule with work of its own";
        return stays(into, &format!("{why}: {}", lost.join(", ")));
    }

    let beside = index.with_file_name("index.quattro");
    // (of a git that was ended with an earlier core)
    let _ = std::fs::remove_file(index.with_file_name("index.quattro.lock"));
    let moved = files(&top, (&index, &beside), &changes, &same, (ours, made));
    let _ = std::fs::remove_file(&beside);
    let moved = moved.and_then(|why| match why.or_else(|| not_gone(&top, &changes)) {
        Some(why) => Ok(Some(why)),
        None => held.write(&changes),
    });
    let written = changes.iter().filter(|c| !same.contains(&c.path));
    if let Some(why) = moved.unwrap_or_else(|e| Some(format!("{e:#}"))) {
        take_back(&top, written)?;
        return stays(into, &why);
    }
    branch.commit();
    let why = branch.end()?;
    if git(&top, &["rev-parse", &git::head(into)])? != made {
        let back = self::changes(&top, made, ours)?;
        run(&top, None, &TAKE_ENTRIES, &entries(back.iter().filter(|c| !staged.contains_key(&c.path))))?;
        take_back(&top, written)?;
        return stays(into, &why);
    }
    git::output(&top, &["update-index", "-q", "--refresh"])?;
    if git(&top, &["config", "--default", "false", "--type=bool", "core.sparseCheckout"]).is_ok_and(|v| v == "true") {
        git::output(&top, &["sparse-checkout", "reapply"])?;
    }
    // (as after any merge; a repository with large files elsewhere has one)
    git::output(&top, &["hook", "run", "--ignore-missing", "post-merge", "--", "0"])?;
    Ok(())
}

/// Git's locks that are in the way. They may be of a git at work or of one that was cut off: only the boss knows.
fn locked(files: &[PathBuf]) -> Option<String> {
    let there = files.iter().filter_map(|f| {
        let since = f.metadata().ok()?.modified().ok()?;
        Some(format!("{} (for {} min now)", f.display(), since.elapsed().unwrap_or_default().as_secs() / 60))
    });
    let there: Vec<String> = there.collect();
    (!there.is_empty()).then(|| {
        format!(
            "git is locked there by {}. Either a git is at work and this goes in a moment, or one was cut off (by a \
             power cut, say) and it stays. If it stays, do not delete anything: tell the boss, who can delete these \
             files when no git is running there",
            there.join(", ")
        )
    })
}

fn changes(top: &Path, from: &str, to: &str) -> anyhow::Result<Vec<Change>> {
    parse(&git(top, &["diff", "--raw", "-z", "--no-abbrev", "--no-renames", "--no-ext-diff", from, to])?)
}

fn parse(raw: &str) -> anyhow::Result<Vec<Change>> {
    let mut parts = raw.split('\0').filter(|p| !p.is_empty());
    let mut changes = Vec::new();
    while let (Some(what), Some(path)) = (parts.next(), parts.next()) {
        let mut what = what.trim_start_matches(':').split(' ').map(String::from);
        let mut next = || what.next().context("git said something else");
        let (was, mode, _, hash) = (next()?, next()?, next()?, next()?);
        changes.push(Change { path: path.into(), was, mode, hash });
    }
    Ok(changes)
}

/// The changes that the files show already.
fn there<'a>(top: &Path, changes: impl Iterator<Item = &'a Change>) -> anyhow::Result<HashSet<String>> {
    let (mut found, mut asked) = (HashSet::new(), Vec::new());
    for c in changes {
        match std::fs::symlink_metadata(top.join(&c.path)) {
            Ok(m) if m.is_file() && c.mode.starts_with("100") && !c.path.contains('\n') => asked.push(c),
            Err(_) if c.goes() => _ = found.insert(c.path.clone()),
            _ => {}
        }
    }
    if !asked.is_empty() {
        let paths: String = asked.iter().map(|c| format!("{}\n", c.path)).collect();
        // (as git would add them: line ends and filters)
        let out = run(top, None, &["hash-object", "--stdin-paths"], &paths)?;
        let hashes = String::from_utf8_lossy(&out.stdout).into_owned();
        found.extend(asked.iter().zip(hashes.lines()).filter(|(c, h)| c.hash == *h).map(|(c, _)| c.path.clone()));
    }
    Ok(found)
}

/// What is not in git and would be replaced: submodules with something of their own, and files.
fn replaced(top: &Path, changes: &[Change]) -> anyhow::Result<(Vec<String>, Vec<String>)> {
    let mut submodules = Vec::new();
    let gone: Vec<&str> =
        changes.iter().filter(|c| c.was == SUBMODULE && c.mode != SUBMODULE).map(|c| &*c.path).collect();
    let below = |path: &str| gone.iter().any(|g| path == *g || path.starts_with(&format!("{g}/")));
    for path in &gone {
        // (one that only goes stays as a folder)
        let taken = changes.iter().any(|c| !c.goes() && (c.path == *path || c.path.starts_with(&format!("{path}/"))));
        let folder = top.join(path);
        if taken
            && folder.join(".git").exists()
            && (git::has_its_own(&folder, top)? || !left::find(&folder, None)?.is_empty())
        {
            submodules.push((*path).to_string());
        }
    }
    let mut at = std::collections::BTreeSet::new();
    for c in changes.iter().filter(|c| c.comes() && !below(&c.path)) {
        // what is there by its name, or a file where one of its folders is to be
        let file = Path::new(&c.path);
        let found = file.ancestors().take_while(|a| !a.as_os_str().is_empty()).find_map(|a| {
            let kind = std::fs::symlink_metadata(top.join(a)).ok()?;
            Some((a, a == file || !kind.is_dir()))
        });
        if let Some((there, true)) = found {
            at.insert(format!(":(literal,icase){}", there.to_string_lossy().replace('\\', "/")));
        }
    }
    let mut files = Vec::new();
    // (Windows limits a command line to 32 K characters)
    for some in at.into_iter().collect::<Vec<_>>().chunks(50) {
        let args = ["ls-files", "-z", "--others", "--"].into_iter().chain(some.iter().map(|s| &**s));
        let found = git(top, &args.collect::<Vec<_>>())?;
        files.extend(found.split('\0').filter(|f| !f.is_empty()).map(String::from));
    }
    Ok((submodules, files))
}

/// What the index has that the commit has not.
fn staged(top: &Path, commit: &str) -> anyhow::Result<String> {
    git(top, &["diff-index", "--cached", "--raw", "-z", "--no-abbrev", commit])
}

/// Entries for `git update-index --index-info`. (What goes is first: a file may come where a folder was.)
fn entries<'a>(changes: impl Iterator<Item = &'a Change>) -> String {
    let (gone, rest): (Vec<_>, Vec<_>) = changes.partition(|c| c.goes());
    gone.iter().chain(&rest).map(|c| format!("{} {} 0\t{}\0", c.mode, c.hash, c.path)).collect()
}

const TAKE_ENTRIES: [&str; 6] = ["update-index", "-z", "--add", "--remove", "--replace", "--index-info"];

/// The folder's index, locked by a git that waits for entries.
struct Index(Child, Option<ChildStdin>);

fn hold_index(top: &Path, index: &Path) -> anyhow::Result<Option<Index>> {
    let lock = index.with_file_name("index.lock");
    for _ in 0..LOOKS {
        if !lock.exists() {
            let mut cmd = git::command(top);
            let mut child = cmd
                .args(TAKE_ENTRIES)
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::piped())
                .spawn()
                .context("running git")?;
            let stdin = child.stdin.take();
            let mut holder = Index(child, stdin);
            // (a busy computer takes its time to start it)
            let since = Instant::now();
            while since.elapsed() < START {
                if lock.exists() {
                    return Ok(Some(holder));
                }
                if holder.0.try_wait()?.is_some() {
                    break;
                }
                std::thread::sleep(LOOK / 10);
            }
        }
        std::thread::sleep(LOOK);
    }
    Ok(None)
}

impl Index {
    /// Writes the changes and lets go. `Some`: why it could not.
    fn write(mut self, changes: &[Change]) -> anyhow::Result<Option<String>> {
        let told = self.1.take().is_some_and(|mut to| to.write_all(entries(changes.iter()).as_bytes()).is_ok());
        let mut why = String::new();
        if let Some(mut err) = self.0.stderr.take() {
            err.read_to_string(&mut why)?;
        }
        Ok((!self.0.wait()?.success() || !told).then_some(why))
    }
}

impl Drop for Index {
    fn drop(&mut self) {
        // (without an entry it writes nothing)
        drop(self.1.take());
        let _ = self.0.wait();
    }
}

/// The branch on its way to another commit, locked by a git that waits for the word; the folder's HEAD too, as long as
/// it is on the branch.
struct Branch {
    git: Child,
    tell: Option<ChildStdin>,
    said: std::io::Lines<BufReader<std::process::ChildStdout>>,
    held: bool,
}

impl Branch {
    fn hold(top: &Path, branch: &str, from: &str, to: &str) -> anyhow::Result<Self> {
        let mut git = git::command(top)
            .args(["update-ref", "-m", &format!("merge {to}: Fast-forward"), "--stdin"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .context("running git")?;
        let tell = git.stdin.take();
        let said = BufReader::new(git.stdout.take().context("git says nothing")?).lines();
        let mut it = Self { git, tell, said, held: false };
        it.held = it.ask(&format!("start\nupdate {} {to} {from}\nprepare\n", git::head(branch)), "prepare: ok");
        Ok(it)
    }

    fn ask(&mut self, what: &str, answer: &str) -> bool {
        self.tell.as_mut().is_some_and(|t| t.write_all(what.as_bytes()).is_ok())
            && self.said.by_ref().map_while(Result::ok).any(|l| l == answer)
    }

    fn commit(&mut self) {
        self.ask("commit\n", "commit: ok");
    }

    /// Lets go, without a change if it was not told to commit. What git complained of.
    fn end(mut self) -> anyhow::Result<String> {
        drop(self.tell.take());
        let mut why = String::new();
        if let Some(mut err) = self.git.stderr.take() {
            err.read_to_string(&mut why)?;
        }
        self.git.wait()?;
        Ok(why)
    }
}

impl Drop for Branch {
    fn drop(&mut self) {
        drop(self.tell.take());
        let _ = self.git.wait();
    }
}

/// Changes the files, with an index beside the folder's own. `Some`: why not all of them.
fn files(
    top: &Path,
    (index, beside): (&Path, &Path),
    changes: &[Change],
    same: &HashSet<String>,
    (ours, made): (&str, &str),
) -> anyhow::Result<Option<String>> {
    std::fs::copy(index, beside).context("copying git's index")?;
    if !same.is_empty() {
        let known = entries(changes.iter().filter(|c| same.contains(&c.path)));
        let out = run(top, Some(beside), &TAKE_ENTRIES, &known)?;
        if !out.status.success() {
            return Ok(Some(stderr(&out)));
        }
        run(top, Some(beside), &["update-index", "-q", "--refresh"], "")?;
    }
    let out = run(top, Some(beside), &["read-tree", "-m", "-u", ours, made], "")?;
    Ok((!out.status.success()).then(|| stderr(&out)))
}

/// What the merge deletes and is there all the same: git only warns when Windows does not let it.
fn not_gone(top: &Path, changes: &[Change]) -> Option<String> {
    // (a name that only changes its case is still found by the old one)
    let come: HashSet<String> = changes.iter().filter(|c| !c.goes()).map(|c| c.path.to_lowercase()).collect();
    let there = |c: &&Change| std::fs::symlink_metadata(top.join(&c.path)).is_ok_and(|m| !m.is_dir());
    let still = changes.iter().filter(|c| c.goes() && !come.contains(&c.path.to_lowercase())).filter(there);
    let still: Vec<&str> = still.map(|c| &*c.path).collect();
    (!still.is_empty()).then(|| format!("a program has files open that it deletes: {}", still.join(", ")))
}

/// Files that were changed before it broke off are as before again. (Windows, say, does not let git replace one that a
/// program has open, and git has written others by then.)
fn take_back<'a>(top: &Path, changes: impl Iterator<Item = &'a Change> + Clone) -> anyhow::Result<()> {
    let written = there(top, changes.clone())?;
    let mut old = String::new();
    for c in changes.filter(|c| written.contains(&c.path)) {
        let file = top.join(&c.path);
        if c.comes() {
            std::fs::remove_file(&file)?;
            // (only empty ones go)
            let mut folders = file.ancestors().skip(1).take_while(|a| *a != top);
            while folders.next().is_some_and(|f| std::fs::remove_dir(f).is_ok()) {}
        } else if c.was != SUBMODULE {
            old.push_str(&c.path);
            old.push('\0');
        }
    }
    let out = run(top, None, &["checkout-index", "-f", "-z", "--stdin"], &old)?;
    anyhow::ensure!(out.status.success(), "taking back a merge that broke off: {}", stderr(&out));
    Ok(())
}
