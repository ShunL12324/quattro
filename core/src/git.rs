//! What Quattro does with git. Every piece of work has a branch and a working folder of its own; the
//! project's folder is the boss's, and only ever moves forward to a finished merge.

use std::path::Path;
use std::process::{Command, Output, Stdio};

use anyhow::{Context, anyhow, bail};

#[derive(Debug)]
pub enum Trouble {
    /// Not as things stand; in words for the member who asked.
    No(String),
    /// Two branches change the same lines; which files, in words too.
    Clash(String),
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

fn output(dir: &Path, args: &[&str]) -> anyhow::Result<Output> {
    let mut cmd = Command::new("git");
    // (Windows cuts paths at 260 characters unless told not to)
    cmd.arg("-C").arg(dir).args(["-c", "core.longpaths=true"]).args(args);
    cmd.env("LC_ALL", "C").env("GIT_TERMINAL_PROMPT", "0").stdin(Stdio::null());
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut cmd, 0x0800_0000); // CREATE_NO_WINDOW
    cmd.output().context("running git (is it installed?)")
}

fn failed(args: &[&str], out: &Output) -> anyhow::Error {
    let what = args.first().copied().unwrap_or_default();
    anyhow!("git {what}: {}", String::from_utf8_lossy(&out.stderr).trim())
}

fn git(dir: &Path, args: &[&str]) -> anyhow::Result<String> {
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
        return no("this project is not a git repository: change the files in its folder");
    }
    if !output(dir, &["rev-parse", "--verify", "-q", "HEAD^{commit}"])?.status.success() {
        return no("this repository has no commit yet: change the files in the project's folder");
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

pub fn has_branch(dir: &Path, branch: &str) -> anyhow::Result<bool> {
    is(dir, &["show-ref", "--verify", "--quiet", &head(branch)])
}

/// The branch checked out in `folder`; made from `into` when there is none, made again when only the
/// folder is gone.
pub fn ensure(dir: &Path, folder: &Path, branch: &str, into: &str) -> anyhow::Result<()> {
    if folder.join(".git").exists() {
        return Ok(());
    }
    // (forgets the folder that is gone, else git says that the branch is checked out there)
    git(dir, &["worktree", "prune"])?;
    let path = folder.to_string_lossy();
    if has_branch(dir, branch)? {
        git(dir, &["worktree", "add", "-q", "--", &path, branch])?;
    } else {
        git(dir, &["worktree", "add", "-q", "--no-track", "-b", branch, "--", &path, &head(into)])?;
    }
    Ok(())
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

/// What the branch changes against where it left `into`: files, lines added, lines removed. With its
/// folder, also what is not committed there.
pub fn changes(dir: &Path, folder: Option<&Path>, branch: &str, into: &str) -> anyhow::Result<(i64, i64, i64)> {
    let base = git(dir, &["merge-base", &head(into), &head(branch)])?;
    let diff = ["diff", "--numstat", "-z", "--no-renames", "--no-ext-diff", &base];
    let out = match folder {
        Some(folder) => git(folder, &diff)?,
        None => git(dir, &[&diff[..], &[&head(branch)]].concat())?,
    };
    let mut sum = (0, 0, 0);
    for line in out.split('\0').filter(|l| !l.is_empty()) {
        // (`-` for a file that is not text)
        let mut lines = line.split('\t').map(|n| n.parse::<i64>().unwrap_or(0));
        sum = (sum.0 + 1, sum.1 + lines.next().unwrap_or(0), sum.2 + lines.next().unwrap_or(0));
    }
    Ok(sum)
}

pub fn is_in(dir: &Path, branch: &str, into: &str) -> anyhow::Result<bool> {
    is(dir, &["merge-base", "--is-ancestor", &head(branch), &head(into)])
}

/// The branch goes into `into`, which the folder must have checked out. The merge is worked out beside the
/// folder; the folder then moves forward to it, or, when that would touch what is not committed there, stays as
/// it is.
pub fn merge(dir: &Path, branch: &str, into: &str, message: &str) -> Git<()> {
    let now = checked_out(dir)?;
    if now != into {
        return no(format!("{} has {now} checked out, and this goes into {into}", dir.display()));
    }
    // (merged already, by a core that ended before it could write that down)
    if is_in(dir, branch, into)? {
        return Ok(());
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
    let out = output(dir, &["merge", "--ff-only", "--no-autostash", "-q", &made])?;
    if !out.status.success() {
        let why = String::from_utf8_lossy(&out.stderr);
        return no(format!("the folder of {into} could not move forward to the merge: {}", why.trim()));
    }
    Ok(())
}

/// Who commits, for a repository that does not say.
fn identity(dir: &Path) -> anyhow::Result<Vec<&'static str>> {
    let known = is(dir, &["config", "user.email"])? && is(dir, &["config", "user.name"])?;
    Ok(if known { vec![] } else { vec!["-c", "user.name=Quattro", "-c", "user.email=quattro@localhost"] })
}

/// Commits what is left in the folder.
pub fn commit_all(folder: &Path, message: &str) -> anyhow::Result<()> {
    if uncommitted(folder)?.is_empty() {
        return Ok(());
    }
    git(folder, &["add", "-A"])?;
    let mut commit = identity(folder)?;
    commit.extend(["commit", "-q", "--no-verify", "--no-gpg-sign", "-m", message]);
    git(folder, &commit).map(drop)
}

/// Removes a branch's folder. One that a program still uses stays whole, for a later try.
pub fn remove(dir: &Path, folder: &Path) -> anyhow::Result<()> {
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
    git(dir, &["worktree", "prune"]).map(drop)
}

pub fn delete_branch(dir: &Path, branch: &str) -> anyhow::Result<()> {
    if has_branch(dir, branch)? {
        git(dir, &["branch", "-q", "-D", "--", branch])?;
    }
    Ok(())
}
