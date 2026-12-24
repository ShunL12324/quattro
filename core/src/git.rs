//! What Quattro does with git. Every piece of work has a branch and a working folder of its own; the
//! project's folder is the boss's, and only ever moves forward to a finished merge.

use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};

use anyhow::{Context, anyhow, bail};

#[derive(Debug)]
pub enum Trouble {
    /// Not as things stand; in words for the member who asked.
    No(String),
    /// Two branches change the same lines; which files, in words too.
    Clash(String),
    /// It would touch files with changes in the folder that are not committed; in words too.
    InTheWay(String),
    Broken(anyhow::Error),
}

impl From<anyhow::Error> for Trouble {
    fn from(e: anyhow::Error) -> Self {
        Self::Broken(e)
    }
}

type Git<T> = Result<T, Trouble>;

fn no<T>(why: impl Into<String>) -> Git<T> {
    Err(Trouble::No(why.into()))
}

/// `git status` and the like take the index's lock only to keep what they learned about its files: one that is
/// killed meanwhile leaves the lock behind, and nobody can commit in the folder any more.
pub(crate) const READS_LOCK_NOTHING: (&str, &str) = ("GIT_OPTIONAL_LOCKS", "0");

pub(crate) fn command(dir: &Path) -> Command {
    let mut cmd = Command::new("git");
    // (Windows cuts paths at 260 characters unless told not to)
    cmd.arg("-C").arg(dir).args(["-c", "core.longpaths=true"]);
    cmd.env("LC_ALL", "C").env("GIT_TERMINAL_PROMPT", "0").stdin(Stdio::null());
    cmd.env(READS_LOCK_NOTHING.0, READS_LOCK_NOTHING.1);
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut cmd, 0x0800_0000); // CREATE_NO_WINDOW
    cmd
}

fn output(dir: &Path, args: &[&str]) -> anyhow::Result<Output> {
    command(dir).args(args).output().context("running git (is it installed?)")
}

fn failed(args: &[&str], out: &Output) -> anyhow::Error {
    let what = args.first().copied().unwrap_or_default();
    anyhow!("git {what}: {}", String::from_utf8_lossy(&out.stderr).trim())
}

pub(crate) fn git(dir: &Path, args: &[&str]) -> anyhow::Result<String> {
    let out = output(dir, args)?;
    if !out.status.success() {
        return Err(failed(args, &out));
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim_end().to_string())
}

/// A question git answers with its exit code.
fn is(dir: &Path, args: &[&str]) -> anyhow::Result<bool> {
    let out = output(dir, args)?;
    match out.status.code() {
        Some(0) => Ok(true),
        Some(1) => Ok(false),
        _ => Err(failed(args, &out)),
    }
}

fn head(branch: &str) -> String {
    format!("refs/heads/{branch}")
}

/// The branch the folder has checked out.
pub fn checked_out(dir: &Path) -> Git<String> {
    if !output(dir, &["rev-parse", "--git-dir"])?.status.success() {
        return no("this project is not a git repository");
    }
    if !output(dir, &["rev-parse", "--verify", "-q", "HEAD^{commit}"])?.status.success() {
        return no("this repository has no commit yet");
    }
    let out = output(dir, &["symbolic-ref", "--short", "-q", "HEAD"])?;
    if !out.status.success() {
        return no("the project's folder has no branch checked out (a detached HEAD)");
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

/// Where the folder is in its repository: empty, or `sub/folder/`.
pub fn inside(dir: &Path) -> anyhow::Result<String> {
    git(dir, &["rev-parse", "--show-prefix"])
}

pub fn checkpoint(dir: &Path) -> Option<(String, String)> {
    let commit = git(dir, &["rev-parse", "--verify", "HEAD^{commit}"]).ok()?;
    Some((commit, inside(dir).ok()?))
}

pub fn contains_checkpoint(dir: &Path, commit: &str, prefix: &str) -> bool {
    inside(dir).is_ok_and(|p| p == prefix) && git(dir, &["cat-file", "-e", &format!("{commit}^{{commit}}")]).is_ok()
}

/// Registered working folders and their branches, as recorded by the candidate repository.
pub fn worktrees(dir: &Path) -> anyhow::Result<Vec<(String, String)>> {
    let list = git(dir, &["worktree", "list", "--porcelain", "-z"])?;
    Ok(list
        .split("\0\0")
        .filter_map(|entry| {
            let mut fields = entry.split('\0');
            let path = fields.next()?.strip_prefix("worktree ")?;
            let branch = fields.find_map(|field| field.strip_prefix("branch refs/heads/"))?;
            Some((path.into(), branch.into()))
        })
        .collect())
}

/// Reconnects the registered worktrees after the main repository moved, keeping their indexes and files.
pub fn repair(dir: &Path) -> anyhow::Result<()> {
    git(dir, &["worktree", "repair"]).map(drop)
}

pub fn has_branch(dir: &Path, branch: &str) -> anyhow::Result<bool> {
    is(dir, &["show-ref", "--verify", "--quiet", &head(branch)])
}

/// The branch checked out in `folder`; made from `into` when there is none, made again when only the
/// folder is gone.
pub fn ensure(dir: &Path, folder: &Path, branch: &str, into: &str) -> anyhow::Result<()> {
    if folder.join(".git").exists() {
        return Ok(());
    }
    // (else git says that the branch is checked out in the folder that is gone)
    forget(dir, folder, branch)?;
    let path = folder.to_string_lossy();
    if has_branch(dir, branch)? {
        git(dir, &["worktree", "add", "-q", "--", &path, branch])?;
    } else {
        git(dir, &["worktree", "add", "-q", "--no-track", "-b", branch, "--", &path, &head(into)])?;
    }
    Ok(())
}

/// Drops what the repository knows of our folder that is gone. Nobody else's: a worktree of the boss's on a drive
/// that is away looks gone too, and `git worktree prune` would cost its index and its HEAD.
fn forget(dir: &Path, folder: &Path, branch: &str) -> anyhow::Result<()> {
    if folder.is_dir() {
        // (only an empty one goes)
        let _ = std::fs::remove_dir(folder);
    }
    let name = |path: &Path| {
        let up = path.parent().and_then(|p| std::fs::canonicalize(p).ok()).map(|p| crate::model::plain_path(&p));
        let path = up.zip(path.file_name()).map_or_else(|| path.into(), |(up, name)| Path::new(&up).join(name));
        path.to_string_lossy().replace('\\', "/")
    };
    let ours = name(folder);
    let list = git(dir, &["worktree", "list", "--porcelain", "-z"])?;
    for entry in list.split("\0\0") {
        let mut fields = entry.trim_start_matches('\0').split('\0');
        let Some(path) = fields.next().and_then(|f| f.strip_prefix("worktree ")) else { continue };
        let has_ours = fields.any(|f| f.strip_prefix("branch ").is_some_and(|b| b == head(branch)));
        if (has_ours || crate::flow::same_folder(&name(Path::new(path)), &ours)) && !Path::new(path).exists() {
            // (twice: also a locked one)
            git(dir, &["worktree", "remove", "--force", "--force", "--", path])?;
        }
    }
    Ok(())
}

/// The commit that the folder is at.
fn tip(folder: &Path) -> anyhow::Result<Option<String>> {
    let out = output(folder, &["rev-parse", "--verify", "-q", "HEAD^{commit}"])?;
    Ok(out.status.success().then(|| String::from_utf8_lossy(&out.stdout).trim().to_string()))
}

/// What the folder is at, when that is not in its branch: another branch, or a commit.
pub fn astray(folder: &Path, branch: &str) -> anyhow::Result<Option<String>> {
    let Some(tip) = tip(folder)? else { return Ok(None) };
    if has_branch(folder, branch)? && is(folder, &["merge-base", "--is-ancestor", &tip, &head(branch)])? {
        return Ok(None);
    }
    Ok(Some(checked_out(folder).unwrap_or(tip)))
}

/// A commit that the folder is at and that nothing else has gets a branch, named after `branch`; which one.
pub fn keep_tip(folder: &Path, branch: &str) -> anyhow::Result<Option<String>> {
    let Some(tip) = tip(folder)? else { return Ok(None) };
    let refs = ["refs/heads", "refs/remotes", "refs/tags"];
    let args = [&["for-each-ref", "--count=1", "--format=%(refname)", "--contains", &tip][..], &refs].concat();
    if !git(folder, &args)?.is_empty() {
        return Ok(None);
    }
    for more in 1.. {
        let name = if more == 1 { format!("{branch}-left") } else { format!("{branch}-left-{more}") };
        if !has_branch(folder, &name)? {
            git(folder, &["update-ref", &head(&name), &tip, ""])?;
            return Ok(Some(name));
        }
    }
    unreachable!("there is always another number")
}

/// Files with changes that are not committed.
pub fn uncommitted(folder: &Path) -> anyhow::Result<Vec<String>> {
    let out = git(folder, &["status", "--porcelain", "-z", "--no-renames", "--untracked-files=all"])?;
    Ok(out.split('\0').filter_map(|l| l.get(3..)).map(String::from).collect())
}

/// How many commits the branch has that `into` has not.
pub fn commits(dir: &Path, branch: &str, into: &str) -> anyhow::Result<u64> {
    let count = git(dir, &["rev-list", "--count", &format!("{}..{}", head(into), head(branch))])?;
    count.parse().context("git counted no commits")
}

/// What a branch changes.
#[derive(Debug, Default)]
pub struct Changes {
    /// From the top of the repository.
    pub paths: Vec<String>,
    pub added: i64,
    pub removed: i64,
}

/// What the branch changes against where it left `into`. With its folder, also what is not committed there.
pub fn changes(dir: &Path, folder: Option<&Path>, branch: &str, into: &str) -> anyhow::Result<Changes> {
    let base = git(dir, &["merge-base", &head(into), &head(branch)])?;
    let mut sum = Changes::default();
    if let Some(folder) = folder {
        // New files too: the page lists them, and a piece may have nothing else so far.
        for file in crate::changes::working(folder, base)? {
            sum.added += i64::try_from(file.added)?;
            sum.removed += i64::try_from(file.removed)?;
            sum.paths.push(file.path);
        }
        return Ok(sum);
    }
    between(dir, &base, &head(branch))
}

/// What a merge brought into the branch it was made on.
pub fn brought(dir: &Path, merge: &str) -> anyhow::Result<Changes> {
    between(dir, &format!("{merge}^1"), merge)
}

fn between(dir: &Path, base: &str, tip: &str) -> anyhow::Result<Changes> {
    let mut sum = Changes::default();
    let out = git(dir, &["diff", "--numstat", "-z", "--no-renames", "--no-ext-diff", base, tip])?;
    for line in out.split('\0').filter(|l| !l.is_empty()) {
        let mut parts = line.splitn(3, '\t');
        // (`-` for a file that is not text)
        let mut lines = || parts.next().and_then(|n| n.parse::<i64>().ok()).unwrap_or(0);
        sum.added += lines();
        sum.removed += lines();
        sum.paths.push(parts.next().unwrap_or_default().to_string());
    }
    Ok(sum)
}

/// A commit made in a folder by `git commit` (not one that came with a merge or a pull).
#[derive(Debug)]
pub struct Commit {
    pub hash: String,
    /// Seconds since 1970.
    pub at: i64,
    pub subject: String,
    /// It was written anew in place of this one.
    pub instead_of: Option<String>,
}

/// The commits made in the folder from one second to another, oldest first, as its reflog has them.
pub fn made(dir: &Path, from: i64, to: i64) -> anyhow::Result<Vec<Commit>> {
    // (each worktree has a reflog of its own: what is committed in a piece's folder is not in here)
    let args = ["log", "-g", "-n", "500", "--no-show-signature", "--date=unix", "--format=%H%x09%gd%x09%gs", "HEAD"];
    let log = git(dir, &args)?;
    let lines: Vec<Vec<&str>> = log.lines().map(|l| l.splitn(3, '\t').collect()).collect();
    let mut made = Vec::new();
    for (i, line) in lines.iter().enumerate() {
        let [hash, when, what] = line[..] else { continue };
        let at = when.rsplit_once("@{").and_then(|(_, t)| t.trim_end_matches('}').parse().ok()).unwrap_or(0);
        let Some((how, subject)) = what.split_once(": ") else { continue };
        if !(from..=to).contains(&at) || !matches!(how, "commit" | "commit (initial)" | "commit (amend)") {
            continue;
        }
        let before = || lines.get(i + 1).and_then(|l| l.first()).map(|h| (*h).to_string());
        let instead_of = if how == "commit (amend)" { before() } else { None };
        made.push(Commit { hash: hash.into(), at, subject: subject.into(), instead_of });
    }
    made.reverse();
    Ok(made)
}

/// The files a commit changes, from the top of the repository.
pub fn files_of(dir: &Path, commit: &str) -> anyhow::Result<Vec<String>> {
    let args = ["diff-tree", "--no-commit-id", "--name-only", "-z", "-r", "--root", "--no-renames", commit];
    Ok(git(dir, &args)?.split('\0').filter(|f| !f.is_empty()).map(String::from).collect())
}

pub fn is_in(dir: &Path, branch: &str, into: &str) -> anyhow::Result<bool> {
    is(dir, &["merge-base", "--is-ancestor", &head(branch), &head(into)])
}

/// Merges of the branch into `into` that the branch does not have itself, oldest first; their messages begin
/// with `prefix`.
pub fn merges(dir: &Path, branch: &str, into: &str, prefix: &str) -> anyhow::Result<Vec<String>> {
    let range = format!("{}..{}", head(branch), head(into));
    let log = git(dir, &["log", "--first-parent", "--merges", "--reverse", "--format=%H%x09%s", &range, "--"])?;
    let its = log.lines().filter_map(|l| l.split_once('\t')).filter(|(_, s)| s.starts_with(prefix));
    Ok(its.map(|(hash, _)| hash.into()).collect())
}

/// The branch goes into `into`, which the folder must have checked out. The merge is worked out beside the
/// folder; the folder then moves forward to it, or, when that would touch what is not committed there, stays as
/// it is.
pub fn merge(dir: &Path, branch: &str, into: &str, message: &str) -> Git<Option<String>> {
    let now = checked_out(dir)?;
    if now != into {
        return no(format!("{} has {now} checked out, and this goes into {into}", dir.display()));
    }
    // (merged already, by a core that ended before it could write that down)
    if is_in(dir, branch, into)? {
        return Ok(None);
    }
    let (ours, theirs) = (git(dir, &["rev-parse", &head(into)])?, git(dir, &["rev-parse", &head(branch)])?);
    let args = ["merge-tree", "--write-tree", "-z", "--name-only", "--no-messages", &ours, &theirs];
    let out = output(dir, &args)?;
    let text = String::from_utf8_lossy(&out.stdout).into_owned();
    let mut parts = text.split('\0').filter(|p| !p.is_empty());
    let tree = parts.next().unwrap_or_default().trim();
    match out.status.code() {
        Some(0) => {}
        Some(1) => {
            let files: Vec<&str> = parts.collect();
            return Err(Trouble::Clash(format!("{branch} conflicts with {into} in: {}", files.join(", "))));
        }
        _ => return Err(failed(&args, &out).into()),
    }
    let mut commit = identity(dir)?;
    commit.extend(["commit-tree", tree, "-p", &ours, "-p", &theirs, "-m", message]);
    let made = git(dir, &commit)?;
    forward(dir, into, &ours, &made)?;
    Ok(Some(made))
}

/// The branch and the folder that has it checked out go from one commit to a later one: both or neither. Not with
/// `git merge --ff-only`: that moves whatever branch is checked out by then, and overwrites files that git ignores.
pub fn forward(dir: &Path, into: &str, ours: &str, made: &str) -> Git<()> {
    let stays = |why: &str| {
        Err(Trouble::InTheWay(format!("the folder of {into} could not move forward to the merge: {}", why.trim())))
    };
    let top = PathBuf::from(git(dir, &["rev-parse", "--show-toplevel"])?);
    let files = replaced(&top, ours, made)?;
    if !files.is_empty() {
        return stays(&format!(
            "it would replace files there that are not in git (git ignores them, or nobody added them): {}",
            files.join(", ")
        ));
    }
    // (a file only touched is no change; it says so when there are others)
    output(&top, &["update-index", "-q", "--refresh"])?;
    // Git holds the branch, and with it the folder's HEAD, from `prepare` on: nobody switches branches meanwhile.
    let mut held = command(&top)
        .args(["update-ref", "-m", &format!("merge {made}: Fast-forward"), "--stdin"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .context("running git")?;
    let mut tell = held.stdin.take().context("no way to tell git")?;
    let mut said = BufReader::new(held.stdout.take().context("git says nothing")?).lines();
    let mut ask = |what: &str, answer: &str| {
        tell.write_all(what.as_bytes()).is_ok()
            && said.by_ref().map_while(Result::ok).find(|l| l.starts_with(answer)).is_some_and(|l| l.ends_with(": ok"))
    };
    let result = if !ask(&format!("start\nupdate {} {made} {ours}\nprepare\n", head(into)), "prepare") {
        None
    } else if checked_out(&top).ok().as_deref() != Some(into) {
        Some(stays("another branch was checked out there meanwhile"))
    } else {
        let out = output(&top, &["read-tree", "-m", "-u", ours, made])?;
        if !out.status.success() {
            Some(stays(&String::from_utf8_lossy(&out.stderr)))
        } else if ask("commit\n", "commit") {
            Some(Ok(()))
        } else {
            output(&top, &["read-tree", "-m", "-u", made, ours])?;
            None
        }
    };
    // (told nothing more, it lets go of what it holds)
    drop(tell);
    let mut why = String::new();
    if let Some(mut stderr) = held.stderr.take() {
        let _ = stderr.read_to_string(&mut why);
    }
    held.wait().context("running git")?;
    result.unwrap_or_else(|| stays(&why))?;
    // (as after any merge; a repository with large files elsewhere has one)
    let _ = output(&top, &["hook", "run", "--ignore-missing", "post-merge", "--", "0"]);
    Ok(())
}

/// Files outside git that going from one commit to the other would replace.
fn replaced(top: &Path, from: &str, to: &str) -> anyhow::Result<Vec<String>> {
    let added = git(top, &["diff", "--name-only", "-z", "--no-renames", "--no-ext-diff", "--diff-filter=A", from, to])?;
    let mut there = std::collections::BTreeSet::new();
    for file in added.split('\0').filter(|f| !f.is_empty()) {
        // what is there by its name, or a file where one of its folders is to be
        let file = Path::new(file);
        let found = file.ancestors().take_while(|a| !a.as_os_str().is_empty()).find_map(|a| {
            let kind = std::fs::symlink_metadata(top.join(a)).ok()?;
            Some((a, a == file || !kind.is_dir()))
        });
        if let Some((at, true)) = found {
            there.insert(format!(":(literal,icase){}", at.to_string_lossy().replace('\\', "/")));
        }
    }
    let mut files = Vec::new();
    // (Windows limits a command line to 32 K characters)
    for some in there.into_iter().collect::<Vec<_>>().chunks(50) {
        let args: Vec<&str> =
            ["ls-files", "-z", "--others", "--"].into_iter().chain(some.iter().map(|s| &**s)).collect();
        files.extend(git(top, &args)?.split('\0').filter(|f| !f.is_empty()).map(String::from));
    }
    Ok(files)
}

/// Who commits, for a repository that does not say.
fn identity(dir: &Path) -> anyhow::Result<Vec<&'static str>> {
    let known = is(dir, &["config", "user.email"])? && is(dir, &["config", "user.name"])?;
    Ok(if known { vec![] } else { vec!["-c", "user.name=Quattro", "-c", "user.email=quattro@localhost"] })
}

/// Commits what is left in the folder; not on a branch that is not its own.
pub fn commit_all(folder: &Path, branch: &str, message: &str) -> anyhow::Result<()> {
    if uncommitted(folder)?.is_empty() {
        return Ok(());
    }
    if checked_out(folder).is_ok_and(|b| b != branch)
        && let Some(tip) = tip(folder)?
    {
        git(folder, &["update-ref", "--no-deref", "HEAD", &tip])?;
    }
    git(folder, &["add", "-A"])?;
    let mut commit = identity(folder)?;
    commit.extend(["commit", "-q", "--no-verify", "--no-gpg-sign", "-m", message]);
    git(folder, &commit).map(drop)
}

/// Removes a branch's folder. One that a program still uses stays whole, for a later try.
pub fn remove(dir: &Path, folder: &Path, branch: &str) -> anyhow::Result<()> {
    if folder.exists() {
        let gone = folder.with_extension("gone");
        if gone.exists() {
            bail!("{} is still there", gone.display());
        }
        // (on Windows this fails, and changes nothing, while something in it is open)
        std::fs::rename(folder, &gone).with_context(|| format!("moving {} away", folder.display()))?;
        // (links in it are removed, not followed)
        std::fs::remove_dir_all(&gone).with_context(|| format!("removing {}", gone.display()))?;
    }
    forget(dir, folder, branch)
}

/// Deletes the branch if `into` has all of it; whether it is gone. Not with `git branch -D`: that writes the
/// repository's config anew each time, and on Windows whatever git of somebody else's opens it at that moment is
/// refused.
pub fn delete_branch(dir: &Path, branch: &str, into: &str) -> anyhow::Result<bool> {
    if !has_branch(dir, branch)? {
        return Ok(true);
    }
    let tip = git(dir, &["rev-parse", &head(branch)])?;
    if !is(dir, &["merge-base", "--is-ancestor", &tip, &head(into)])? {
        return Ok(false);
    }
    let there = git(dir, &["for-each-ref", "--format=%(worktreepath)", &head(branch)])?;
    anyhow::ensure!(there.is_empty(), "the branch {branch} is checked out in {there}");
    // (only as it was looked at: somebody may commit on it this moment)
    git(dir, &["update-ref", "-d", &head(branch), &tip])?;
    Ok(true)
}

/// Whether the repository in `folder`, which is inside the working folder `top`, has something that nothing else has:
/// changes, or commits that are on no remote. (A clone as it came has not; nor has a folder that is no repository.)
pub fn has_its_own(folder: &Path, top: &Path) -> anyhow::Result<bool> {
    if !inside(folder).is_ok_and(|p| p.is_empty()) {
        return Ok(false);
    }
    if !uncommitted(folder)?.is_empty() {
        return Ok(true);
    }
    let Some(tip) = tip(folder)? else { return Ok(false) };
    if same_repository(folder, top)? {
        return Ok(git(folder, &["for-each-ref", "--count=1", "--contains", &tip, "refs/heads"])?.is_empty());
    }
    let args = ["log", "-1", "--format=%H", &tip, "--branches", "--glob=refs/stash", "--not", "--remotes"];
    Ok(!git(folder, &args)?.is_empty())
}

pub fn same_repository(one: &Path, other: &Path) -> anyhow::Result<bool> {
    let of = |dir| git(dir, &["rev-parse", "--path-format=absolute", "--git-common-dir"]);
    Ok(crate::flow::same_folder(&of(one)?, &of(other)?))
}

/// A copy of the repository that stands on its own.
pub fn copy(from: &Path, to: &Path) -> anyhow::Result<()> {
    let (from, to) = (from.to_string_lossy(), to.to_string_lossy());
    git(Path::new("."), &["clone", "-q", "--no-hardlinks", "--", &from, &to]).map(drop)
}

/// Files that git ignores; a folder it ignores whole is one, with a `/` at its end.
pub fn ignored(folder: &Path) -> anyhow::Result<Vec<String>> {
    let args = ["status", "--porcelain", "-z", "--no-renames", "--untracked-files=all", "--ignored=matching"];
    let out = git(folder, &args)?;
    Ok(out.split('\0').filter_map(|l| l.strip_prefix("!! ")).map(String::from).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_branch_goes_without_a_new_config_and_not_while_it_is_checked_out() {
        let temp = tempfile::tempdir().unwrap();
        let (dir, tree) = (temp.path().join("project"), temp.path().join("tree"));
        std::fs::create_dir(&dir).unwrap();
        git(&dir, &["init", "-q", "-b", "main"]).unwrap();
        git(&dir, &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "x"]).unwrap();
        git(&dir, &["worktree", "add", "-q", "-b", "post-1/2", &tree.to_string_lossy()]).unwrap();
        // (written anew, it would be another file: this one stays as it is)
        let config = dir.join(".git/config");
        let long_ago = std::time::SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(1_000_000_000);
        std::fs::File::options().write(true).open(&config).unwrap().set_modified(long_ago).unwrap();
        assert!(delete_branch(&dir, "post-1/2", "main").is_err());
        git(&dir, &["worktree", "remove", &tree.to_string_lossy()]).unwrap();
        assert!(delete_branch(&dir, "post-1/2", "main").unwrap());
        assert!(!has_branch(&dir, "post-1/2").unwrap());
        assert_eq!(config.metadata().unwrap().modified().unwrap(), long_ago);
    }
}
