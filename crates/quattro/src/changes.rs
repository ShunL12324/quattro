//! What the team changed, read-only. Every git repository under a group's directory is a
//! "root": the repo rooted at the directory, nested independent repos, submodules, and the
//! linked worktrees members work in. Each root reports its uncommitted files, the commits a
//! worktree has that its base branch does not, and its recent commits; any of them can be
//! opened as a diff.

mod cache;
mod diff;
mod graph;

use std::path::{Path, PathBuf};

use anyhow::{Context, Result, bail};
use serde::Serialize;

pub use cache::{Cache, Snapshot};
pub use diff::diff;
pub use graph::graph;

use cache::{CountsKey, HistoryKey, RootMemo, stamp};
use diff::{files_since, git_tracked_counts, tracked_counts, untracked_lines};

/// Directories never scanned for repositories (dependencies, build output, caches).
pub(crate) const SKIP: &[&str] = &[
    "node_modules",
    "target",
    "dist",
    "build",
    "out",
    ".venv",
    "venv",
    "__pycache__",
    ".next",
    ".nuxt",
    ".cache",
    ".gradle",
    ".idea",
    ".vscode",
    ".quattro",
    "vendor",
    "Pods",
];
const SCAN_DEPTH: usize = 4;
/// Repositories listed at most …
pub const MAX_ROOTS: usize = 30;
/// … chosen among this many, those with changes first.
const MAX_FOUND: usize = 100;
/// A worktree's unmerged commits listed at most.
const MAX_AHEAD: usize = 30;

#[derive(Default, Serialize, Clone, Debug, PartialEq, Eq)]
pub struct FileChange {
    pub path: String,
    /// M modified · A added · D deleted · R renamed · ? untracked · U conflict
    pub status: String,
    /// Net lines relative to HEAD. Binary, conflicted or unreadable files have no counts.
    pub added: Option<u64>,
    pub removed: Option<u64>,
}

#[derive(Serialize, Clone, Debug)]
pub struct Commit {
    pub sha: String,
    pub subject: String,
    /// git's relative time in English ("2 hours ago"), for the CLI
    pub when: String,
    /// The commit time (ISO 8601), which the app says in its own language
    pub committed_at: String,
}

#[derive(Serialize, Clone, Debug)]
pub struct Root {
    /// Absolute path (also the root's id in diff requests).
    pub path: String,
    /// Shown name: the path relative to the group directory, or the branch for a worktree.
    pub name: String,
    /// repo · nested · submodule · worktree
    pub kind: &'static str,
    pub branch: String,
    /// The branch a worktree's work is compared with ([`base`]).
    pub base: Option<String>,
    pub files: Vec<FileChange>,
    /// Every file a worktree's branch changed since it left its base, committed or not, with the lines
    /// from there to the file as it is now (none: not a branch with a base, or it could not be read).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub changed: Option<Vec<FileChange>>,
    /// The worktree's unmerged commits, newest first: [`MAX_AHEAD`] at most …
    pub ahead: Vec<Commit>,
    /// … of this many.
    pub ahead_total: usize,
    pub recent: Vec<Commit>,
    /// Where the repository is hosted (GitHub, GitLab), when it is.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub web: Option<Web>,
    /// `branch` is on that remote (a link to it opens).
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub pushed: bool,
}

impl Root {
    /// The card a worktree was made for: its branch says so, or its folder while no branch is checked
    /// out there (a rebase) or one of another name.
    pub fn card(&self) -> Option<i64> {
        if self.kind != "worktree" {
            return None;
        }
        branch_card_id(&self.branch).or_else(|| {
            let path = Path::new(&self.path);
            let beside = path.parent()?.file_name()?.to_string_lossy().ends_with(".worktrees");
            beside.then(|| card_id(&path.file_name()?.to_string_lossy())).flatten()
        })
    }
}

/// A file that another open thread's branch changes too.
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct Shared {
    pub path: String,
    pub threads: Vec<i64>,
}

/// A repository, and whose work it is.
#[derive(Serialize)]
pub struct Placed<'a> {
    #[serde(flatten)]
    pub root: &'a Root,
    /// The project's card it was made for …
    #[serde(skip_serializing_if = "Option::is_none")]
    pub card: Option<i64>,
    /// … and the thread that card is in (none: the main chat's).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thread: Option<i64>,
    /// As last looked for, every few minutes ([`crate::work`]); committed files too.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub shared: Vec<Shared>,
}

/// A group's repositories with their changes ([`MAX_ROOTS`] are shown), and how many more there are.
#[derive(Serialize, Debug, Default)]
pub struct Changes {
    pub roots: Vec<Root>,
    pub roots_hidden: usize,
}

/// The files each branch checked out in a worktree of the repository changed since it left its [`base`],
/// committed there or not. Only branches `wanted` says yes to are read.
pub fn touched(dir: &Path, wanted: impl Fn(&str) -> bool) -> Result<Vec<(String, std::collections::BTreeSet<String>)>> {
    let list = git(dir, &["worktree", "list", "--porcelain"])?;
    let head = git(dir, &["rev-parse", "HEAD"])?;
    let mut out = vec![];
    for tree in list.split("\n\n") {
        let line = |key: &str| tree.lines().find_map(|l| l.strip_prefix(key));
        let (Some(path), Some(branch)) = (line("worktree "), line("branch refs/heads/")) else { continue };
        let path = Path::new(path);
        if !wanted(branch) || !path.is_dir() {
            continue;
        }
        let repo = git2::Repository::open(path)?;
        let Ok((_, left_at)) = base(&repo, branch, head.trim()) else { continue };
        out.push((branch.to_string(), files_since(&repo, left_at)?.into_iter().map(|f| f.path).collect()));
    }
    Ok(out)
}

pub(crate) fn git_output(dir: &Path, args: &[&str]) -> Result<std::process::Output> {
    let mut cmd = crate::daemon::start::blocking("git");
    cmd.arg("-C").arg(dir).args(args);
    cmd.output().context("running git (is it installed?)")
}

pub(crate) fn git(dir: &Path, args: &[&str]) -> Result<String> {
    // (reading never takes the index lock, which could fail a member's own git command)
    let out = git_output(dir, &[&["--no-optional-locks"], args].concat())?;
    // `git diff --no-index` exits 1 when the files differ; that is a result, not a failure
    let differs = args.contains(&"--no-index") && out.status.code() == Some(1);
    if !out.status.success() && !differs {
        bail!("{}", String::from_utf8_lossy(&out.stderr).trim());
    }
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

fn same(a: &Path, b: &Path) -> bool {
    match (std::fs::canonicalize(a), std::fs::canonicalize(b)) {
        (Ok(a), Ok(b)) => a == b,
        _ => a == b,
    }
}

/// One spelling per directory (canonical, without Windows' `\\?\` prefix), so paths compare reliably.
pub(crate) fn canon(p: &Path) -> PathBuf {
    match std::fs::canonicalize(p) {
        Ok(c) => {
            let plain = PathBuf::from(crate::app::dunce(&c));
            if plain.exists() { plain } else { c }
        }
        Err(_) => PathBuf::from(crate::app::dunce(p)),
    }
}

struct Checkout {
    path: PathBuf,
    kind: &'static str,
    base: Option<String>,
}

fn branch(repo: &git2::Repository) -> Result<String> {
    let head = repo.find_reference("HEAD")?;
    Ok(head.symbolic_target()?.and_then(|r| r.strip_prefix("refs/heads/")).unwrap_or("HEAD").to_string())
}

/// Where a repository is hosted on the web, from its remote's URL: the app links branches,
/// commits and tags there.

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct Web {
    /// github · gitlab
    pub kind: &'static str,
    /// The repository's page, e.g. `https://github.com/owner/repo`.
    pub base: String,
}

/// The web page of a GitHub or GitLab remote URL (`git@host:o/r.git`, `ssh://git@host/o/r`,
/// `https://user:token@host/o/r.git`), without credentials; `None` for other hosts and local paths.
fn web_of(url: &str) -> Option<Web> {
    let url = url.trim();
    let (scheme, authority, path) = match url.split_once("://") {
        Some((scheme, rest)) => {
            let (authority, path) = rest.split_once('/')?;
            (scheme.to_ascii_lowercase(), authority, path)
        }
        // scp-like `user@host:path` (a one-letter "host" is a Windows drive)
        None => {
            let (authority, path) = url.split_once(':')?;
            if authority.len() < 2 || authority.contains(['/', '\\']) {
                return None;
            }
            ("ssh".to_string(), authority, path)
        }
    };
    let host_port = authority.rsplit_once('@').map_or(authority, |(_, h)| h).to_ascii_lowercase();
    let http = matches!(scheme.as_str(), "http" | "https");
    if !http && !matches!(scheme.as_str(), "ssh" | "git" | "git+ssh" | "ssh+git") {
        return None;
    }
    // an ssh port is not the web server's
    let host = if http { host_port } else { host_port.split(':').next().unwrap_or("").to_string() };
    let name = host.split(':').next().unwrap_or("");
    // `github.com-work`: an ssh config alias for github.com
    let (kind, host) = match name {
        n if n == "github.com" || n.starts_with("github.com-") => ("github", "github.com".to_string()),
        n if n == "gitlab.com" || n.starts_with("gitlab.com-") => ("gitlab", "gitlab.com".to_string()),
        n if n.contains("github") => ("github", host),
        n if n.contains("gitlab") => ("gitlab", host),
        _ => return None,
    };
    let path = path.trim_matches('/');
    let path = path.strip_suffix(".git").unwrap_or(path).trim_end_matches('/');
    if path.split('/').filter(|s| !s.is_empty()).count() < 2 || path.contains(['?', '#', ' ']) {
        return None;
    }
    let web_scheme = if scheme == "http" { "http" } else { "https" };
    Some(Web { kind, base: format!("{web_scheme}://{host}/{path}") })
}

/// The remote the app links to (`origin`, else the one the current branch tracks) and its web
/// page, when it is on GitHub or GitLab.
fn remote_web(repo: &git2::Repository) -> Option<(String, Web)> {
    let tracked = || -> Option<String> {
        let name = format!("refs/heads/{}", branch(repo).ok()?);
        String::from_utf8(repo.branch_upstream_remote(&name).ok()?.to_vec()).ok()
    };
    let name = repo.find_remote("origin").map(|_| "origin".to_string()).ok().or_else(tracked)?;
    let remote = repo.find_remote(&name).ok()?;
    web_of(remote.url().ok()?).map(|web| (name, web))
}

/// Whether `branch` is on `remote` (as last fetched or pushed): only then does a link to it open.
fn on_remote(repo: &git2::Repository, remote: &str, branch: &str) -> bool {
    // (a detached HEAD is no branch; `<remote>/HEAD` is the remote's default, not it)
    !branch.is_empty() && branch != "HEAD" && repo.find_reference(&format!("refs/remotes/{remote}/{branch}")).is_ok()
}

fn worktrees(path: &Path) -> Result<(Vec<PathBuf>, Option<String>)> {
    let repo = git2::Repository::open(path)?;
    let mut paths = vec![];
    let main = if repo.is_worktree() {
        let main = git2::Repository::open(repo.commondir())?;
        if let Some(p) = main.workdir() {
            paths.push(canon(p));
        }
        main
    } else {
        repo
    };
    let base = if main.is_bare() {
        None
    } else {
        let name = branch(&main)?;
        Some(if name == "HEAD" { main.head()?.peel_to_commit()?.id().to_string() } else { name })
    };
    let list = main.worktrees()?;
    let mut names = list.iter_bytes().map(std::str::from_utf8).collect::<Result<Vec<_>, _>>()?;
    names.sort_by_cached_key(|name| in_order(name));
    for name in names {
        if let Ok(tree) = main.find_worktree(name)
            && tree.path().is_dir()
        {
            paths.push(canon(tree.path()));
        }
    }
    Ok((paths, base))
}

// Keep Git as a fallback for repository extensions that libgit2 cannot read.
fn git_worktrees(path: &Path) -> Result<(Vec<PathBuf>, Option<String>)> {
    let top = git(path, &["rev-parse", "--show-toplevel"])?;
    if !same(path, Path::new(top.trim())) {
        bail!("not a repository root");
    }
    let list = git(path, &["worktree", "list", "--porcelain", "-z"])?;
    let mut records = list.split("\0\0");
    let mut main = records.next().unwrap_or_default().split('\0');
    let main_path = main.next().and_then(|s| s.strip_prefix("worktree "));
    let fields: Vec<_> = main.collect();
    let base = fields
        .iter()
        .find_map(|s| s.strip_prefix("branch refs/heads/"))
        .or_else(|| fields.iter().find_map(|s| s.strip_prefix("HEAD ")))
        .map(str::to_owned);
    let mut paths = vec![];
    if !fields.contains(&"bare")
        && let Some(main) = main_path
        && git(path, &["rev-parse", "--absolute-git-dir"])
            .is_ok_and(|dir| Path::new(dir.trim()).join("commondir").exists())
    {
        paths.push(canon(Path::new(main)));
    }
    paths.extend(
        records
            .filter_map(|r| r.split('\0').next()?.strip_prefix("worktree "))
            .map(Path::new)
            .filter(|p| p.is_dir())
            .map(canon),
    );
    Ok((paths, base))
}

fn submodule(path: &Path) -> bool {
    let Some(parent) = path.parent() else { return false };
    let parent_repo = git2::Repository::discover(parent);
    if parent_repo.as_ref().is_err_and(|e| e.code() == git2::ErrorCode::NotFound) {
        return false;
    }
    if let Ok(repo) = parent_repo
        && let Some(workdir) = repo.workdir()
        && let Ok(rel) = path.strip_prefix(canon(workdir))
        && let Ok(index) = repo.index()
    {
        return index.get_path(rel, 0).is_some_and(|entry| entry.mode == 0o160000);
    }
    git(path, &["rev-parse", "--show-superproject-working-tree"]).is_ok_and(|s| !s.trim().is_empty())
}

/// Rooted at the group or nested under it, plus linked worktrees for those repositories: up to
/// [`MAX_FOUND`], and how many more were found.
fn discover(dir: &Path) -> (Vec<Checkout>, usize) {
    let mut found = vec![];
    if dir.join(".git").exists() {
        found.push(dir.to_path_buf());
    }
    scan(dir, 0, &mut found);
    let mut roots = vec![];
    let mut linked = vec![];
    let mut more = 0;
    for path in found {
        if roots.len() >= MAX_FOUND {
            more += 1; // (its own worktrees are not looked for)
            continue;
        }
        let local = path == dir;
        let path = canon(&path);
        let Ok((others, base)) = worktrees(&path).or_else(|_| git_worktrees(&path)) else { continue };
        let kind = if local {
            "repo"
        } else if submodule(&path) {
            "submodule"
        } else {
            "nested"
        };
        roots.push(Checkout { path, kind, base: None });
        linked.extend(others.into_iter().map(|path| Checkout { path, kind: "worktree", base: base.clone() }));
    }
    for r in linked {
        if roots.iter().any(|local| local.path == r.path) {
            continue;
        }
        if roots.len() >= MAX_FOUND {
            more += 1;
        } else {
            roots.push(r);
        }
    }
    (roots, more)
}

/// Sorts names as a Windows disk lists them. A Mac lists a folder in no order that means anything, and
/// the order decides which repositories are left out when there are too many.
pub(crate) fn in_order(name: &str) -> (String, String) {
    (name.to_uppercase(), name.to_string())
}

fn scan(dir: &Path, depth: usize, found: &mut Vec<PathBuf>) {
    if depth > SCAN_DEPTH {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    let mut subdirs = vec![];
    for e in entries.flatten() {
        let name = e.file_name();
        let name = name.to_string_lossy();
        if name == ".git" {
            if depth > 0 {
                found.push(dir.to_path_buf());
            }
            continue;
        }
        if name.starts_with('.') || name.ends_with(".worktrees") || SKIP.contains(&name.as_ref()) {
            continue;
        }
        if e.file_type().map(|t| t.is_dir()).unwrap_or(false) {
            subdirs.push(e.path());
        }
    }
    subdirs.sort_by_cached_key(|d| in_order(&d.file_name().unwrap_or_default().to_string_lossy()));
    for d in subdirs {
        scan(&d, depth + 1, found);
    }
}

/// Commits as listed, and how many there are in all (with a base; else only those listed).
type History = (Vec<Commit>, usize);

/// git's English relative time.
fn age(committed_at: &str) -> String {
    let Ok(at) = chrono::DateTime::parse_from_rfc3339(committed_at) else { return String::new() };
    let age = (chrono::Utc::now() - at.to_utc()).num_seconds().max(0);
    let (count, unit) =
        [(31536000, "year"), (2592000, "month"), (86400, "day"), (3600, "hour"), (60, "minute"), (1, "second")]
            .into_iter()
            .find(|(span, _)| age >= *span)
            .map_or((0, "second"), |(span, unit)| (age / span, unit));
    format!("{count} {unit}{} ago", if count == 1 { "" } else { "s" })
}

/// Walk the same `head` or base..head range as git log without launching a process.
fn history(repo: &git2::Repository, head: git2::Oid, base: Option<git2::Oid>, limit: usize) -> Result<History> {
    let mut walk = repo.revwalk()?;
    walk.set_sorting(git2::Sort::TIME)?;
    walk.push(head)?;
    if let Some(base) = base {
        walk.hide(base)?;
    }
    let listed = walk
        .by_ref()
        .take(limit)
        .map(|oid| {
            let commit = repo.find_commit(oid?)?;
            let time = commit.time();
            let utc = chrono::DateTime::from_timestamp(time.seconds(), 0).context("invalid commit time")?;
            let zone = chrono::FixedOffset::east_opt(time.offset_minutes() * 60).context("invalid git timezone")?;
            let committed_at = utc.with_timezone(&zone).to_rfc3339_opts(chrono::SecondsFormat::Secs, false);
            Ok(Commit {
                sha: commit.as_object().short_id()?.as_str().context("invalid commit id")?.into(),
                subject: String::from_utf8_lossy(commit.summary_bytes().unwrap_or_default()).into_owned(),
                when: age(&committed_at),
                committed_at,
            })
        })
        .collect::<Result<Vec<_>>>()?;
    let total = listed.len() + if base.is_some() { walk.count() } else { 0 };
    Ok((listed, total))
}

/// Git's own log, for repository formats and extensions libgit2 cannot read.
fn git_history(path: &Path, base: Option<&str>, limit: usize) -> History {
    let max = limit.to_string();
    let range = base.map(|b| format!("{b}..HEAD"));
    // the subject last: it is the only field that may hold anything
    let mut args = vec!["log", "--format=%h%x09%cr%x09%cI%x09%s"];
    args.extend(["-n", &max]);
    args.extend(range.as_deref());
    let listed: Vec<_> = git(path, &args)
        .unwrap_or_default()
        .lines()
        .filter_map(|l| {
            let mut p = l.splitn(4, '\t');
            let (sha, when, committed_at) = (p.next()?.into(), p.next()?.into(), p.next()?.into());
            Some(Commit { sha, when, committed_at, subject: p.next().unwrap_or("").into() })
        })
        .collect();
    let total = match &range {
        Some(range) if listed.len() == limit => {
            git(path, &["rev-list", "--count", range]).ok().and_then(|n| n.trim().parse().ok())
        }
        _ => None,
    };
    let total = total.unwrap_or(listed.len());
    (listed, total)
}

/// The history of HEAD (without its base's), read again only when one of the two moved.
fn commits(
    path: &Path,
    repo: Option<&git2::Repository>,
    base: Option<&str>,
    limit: usize,
    old: &RootMemo,
    new: &mut RootMemo,
) -> History {
    let native = || -> Result<(HistoryKey, History)> {
        let repo = repo.context("no repository")?;
        let head = match repo.head() {
            Ok(head) => head.peel_to_commit()?.id(),
            Err(e) if matches!(e.code(), git2::ErrorCode::UnbornBranch | git2::ErrorCode::NotFound) => {
                return Ok((None, Default::default()));
            }
            Err(e) => return Err(e.into()),
        };
        let base = base.map(|b| repo.revparse_single(b).map(|o| o.id())).transpose()?;
        let key = Some((head, base));
        if old.history.0 == key {
            let (mut listed, total) = old.history.1.clone();
            for c in &mut listed {
                c.when = age(&c.committed_at);
            }
            return Ok((key, (listed, total)));
        }
        Ok((key, history(repo, head, base, limit)?))
    };
    match native() {
        Ok(read) => {
            new.history = read;
            new.history.1.clone()
        }
        Err(_) => git_history(path, base, limit),
    }
}

fn native_status(repo: &git2::Repository) -> Result<Vec<FileChange>> {
    let mut options = git2::StatusOptions::new();
    // looking never writes: others work in this index
    options.update_index(false);
    options.include_untracked(true).recurse_untracked_dirs(true).exclude_submodules(true).renames_head_to_index(true);
    let entries = repo.statuses(Some(&mut options))?;
    let mut files = Vec::with_capacity(entries.len());
    for entry in entries.iter() {
        let flags = entry.status();
        let status = if flags.is_conflicted() {
            "U"
        } else if flags.is_index_renamed() {
            "R"
        } else if flags.is_index_new() {
            "A"
        } else if flags.is_index_deleted() || flags.is_wt_deleted() {
            "D"
        } else if flags.is_wt_new() {
            "?"
        } else {
            "M"
        };
        let delta = entry.index_to_workdir().or_else(|| entry.head_to_index()).context("missing file delta")?;
        let path = delta.new_file().path_bytes().context("missing file path")?;
        let path = String::from_utf8_lossy(path).trim_end_matches('/').to_string();
        // git rm --cached leaves a staged deletion and a separate untracked working file.
        if flags.is_index_deleted() && flags.is_wt_new() {
            files.push(FileChange { path: path.clone(), status: "?".into(), ..Default::default() });
        }
        files.push(FileChange { path, status: status.into(), ..Default::default() });
    }
    Ok(files)
}

/// Fallback for repositories that libgit2 cannot read.
fn git_status(repo: &Path) -> Vec<FileChange> {
    let raw = git(repo, &["status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignore-submodules=all"])
        .unwrap_or_default();
    let mut out = vec![];
    let mut parts = raw.split('\0');
    while let Some(entry) = parts.next() {
        if entry.len() < 4 {
            continue;
        }
        let (xy, path) = entry.split_at(3);
        let (x, y) = (xy.as_bytes()[0] as char, xy.as_bytes()[1] as char);
        if x == 'R' || x == 'C' {
            parts.next(); // the original name follows a rename
        }
        let status = match (x, y) {
            ('?', _) => "?",
            ('U', _) | (_, 'U') | ('A', 'A') | ('D', 'D') => "U",
            ('R', _) => "R",
            ('A', _) => "A",
            ('D', _) | (_, 'D') => "D",
            _ => "M",
        };
        out.push(FileChange {
            path: path.trim_end_matches('/').to_string(),
            status: status.into(),
            ..Default::default()
        });
    }
    out
}

/// [`files_since`] the commit where the branch left its base, compared again only when the history or the
/// uncommitted files changed. After [`commits`] and [`status`], whose keys it uses.
fn changed(repo: &git2::Repository, left_at: git2::Oid, old: &RootMemo, new: &mut RootMemo) -> Option<Vec<FileChange>> {
    let key = (left_at, new.history.0, new.counts.as_ref().map(|(key, _)| key.clone()));
    let files = match &old.changed {
        Some((read, files)) if *read == key => files.clone(),
        _ => files_since(repo, left_at).ok()?,
    };
    new.changed = Some((key, files.clone()));
    Some(files)
}

/// The changed files. Their lines are counted again only when something that decides them changed:
/// HEAD, the index, which files are changed, or one of those files.
fn status(
    path: &Path,
    repo: Option<&git2::Repository>,
    others: &[PathBuf],
    old: &RootMemo,
    new: &mut RootMemo,
) -> Vec<FileChange> {
    let mut files = repo.and_then(|r| native_status(r).ok()).unwrap_or_else(|| git_status(path));
    files.retain(|f| {
        let full = path.join(&f.path);
        !others.iter().any(|o| o != path && o.starts_with(path) && full.starts_with(o))
    });
    if files.is_empty() {
        return files;
    }
    // (read before counting: a file written meanwhile no longer matches at the next scan)
    let key = repo.map(|r| CountsKey {
        head: r.head().ok().and_then(|h| h.target()),
        index: stamp(&r.path().join("index")),
        files: files.iter().map(|f| (f.path.clone(), f.status.clone(), stamp(&path.join(&f.path)))).collect(),
    });
    if let Some((counted, files)) = &old.counts
        && key.as_ref() == Some(counted)
    {
        new.counts = old.counts.clone();
        return files.clone();
    }
    let tracked = if files.iter().any(|f| f.status != "?" && f.status != "U") {
        repo.and_then(|r| tracked_counts(r).ok()).or_else(|| git_tracked_counts(path).ok())
    } else {
        None
    };
    for f in &mut files {
        let counts = match f.status.as_str() {
            "?" => untracked_lines(path, Path::new(&f.path), repo).map(|n| (n, 0)),
            "U" => None,
            _ => tracked.as_ref().and_then(|map| map.get(&f.path).copied().unwrap_or(Some((0, 0)))),
        };
        (f.added, f.removed) = counts.unzip();
    }
    new.counts = key.map(|key| (key, files.clone()));
    files
}

/// What the work checked out on `branch` is compared with, and the commit where it left that: a card's
/// branch with the one it was begun from ([`crate::checks::branch::base_of`]), others with the main checkout's.
fn base(repo: &git2::Repository, branch: &str, main: &str) -> Result<(String, git2::Oid)> {
    if branch_card_id(branch).is_some()
        && let Ok(base) = crate::checks::branch::base_of(repo, branch)
    {
        return Ok((base.name, base.left_at));
    }
    let head = repo.head()?.peel_to_commit()?.id();
    let left_at = repo.merge_base(head, repo.revparse_single(main)?.peel_to_commit()?.id())?;
    Ok((main.into(), left_at))
}

fn inspect(r: &Checkout, dir: &Path, paths: &[PathBuf], old: &RootMemo) -> (Root, RootMemo) {
    let mut memo = RootMemo::default();
    let repo = git2::Repository::open(&r.path).ok();
    let branch = repo
        .as_ref()
        .and_then(|r| branch(r).ok())
        .or_else(|| git(&r.path, &["rev-parse", "--abbrev-ref", "HEAD"]).ok().map(|b| b.trim().to_owned()))
        .unwrap_or_default();
    let name = if r.kind == "worktree" {
        branch.clone()
    } else {
        match r.path.strip_prefix(canon(dir)).or_else(|_| r.path.strip_prefix(dir)) {
            Ok(rel) if !rel.as_os_str().is_empty() => rel.to_string_lossy().replace('\\', "/"),
            Ok(_) => dir
                .file_name()
                .or_else(|| r.path.file_name())
                .map_or_else(|| crate::app::dunce(&r.path), |n| n.to_string_lossy().into_owned()),
            Err(_) => crate::app::dunce(&r.path),
        }
    };
    let since = match (&repo, &r.base) {
        (Some(repo), Some(main)) if *main != branch => base(repo, &branch, main).ok(),
        _ => None,
    };
    let base = since.as_ref().map(|(name, _)| name).or(r.base.as_ref());
    let mut read = |base, limit| commits(&r.path, repo.as_ref(), base, limit, old, &mut memo);
    let (ahead, ahead_total) = match base {
        Some(base) if *base != branch => read(Some(base), MAX_AHEAD),
        _ => Default::default(),
    };
    let recent = if r.kind == "worktree" { vec![] } else { read(None, 5).0 };
    let remote = repo.as_ref().and_then(remote_web);
    let pushed = match (&repo, &remote) {
        (Some(repo), Some((name, _))) => on_remote(repo, name, &branch),
        _ => false,
    };
    let files = status(&r.path, repo.as_ref(), paths, old, &mut memo);
    let changed = repo.as_ref().zip(since.as_ref()).and_then(|(r, (_, at))| changed(r, *at, old, &mut memo));
    let root = Root {
        path: crate::app::dunce(&r.path),
        name,
        kind: r.kind,
        branch,
        base: base.cloned(),
        files,
        changed,
        ahead,
        ahead_total,
        recent,
        web: remote.map(|(_, web)| web),
        pushed,
    };
    (root, memo)
}

/// Extracts a card id from a Quattro branch name like `q/606-git-graph` or `q/606`.
pub(crate) fn branch_card_id(branch: &str) -> Option<i64> {
    card_id(branch.strip_prefix("q/")?)
}

/// The card's id at the start of `606-git-graph` (its branch without `q/`, or its worktree's folder).
fn card_id(rest: &str) -> Option<i64> {
    let digits: String = rest.chars().take_while(char::is_ascii_digit).collect();
    if digits.is_empty() {
        return None;
    }
    let after = rest.trim_start_matches(|c: char| c.is_ascii_digit());
    if !after.is_empty() && !after.starts_with('-') && !after.starts_with('/') {
        return None;
    }
    digits.parse().ok()
}

#[cfg(test)]
mod tests {
    use std::collections::{HashMap, HashSet};
    use std::fmt::Write as _;

    use super::cache::{Memo, collect, collect_with};
    use super::*;

    pub(super) fn run(dir: &Path, args: &[&str]) {
        let ok = crate::daemon::start::blocking("git").arg("-C").arg(dir).args(args).output().unwrap().status.success();
        assert!(ok, "git {args:?}");
    }

    pub(super) fn repo(dir: &Path) {
        std::fs::create_dir_all(dir).unwrap();
        run(dir, &["init", "-q", "-b", "main"]);
        std::fs::write(dir.join("a.txt"), "one\n").unwrap();
        run(dir, &["add", "."]);
        run(dir, &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init"]);
    }

    #[test]
    fn remote_urls_give_the_repository_page() {
        let web = |url: &str| web_of(url).map(|w| format!("{} {}", w.kind, w.base));
        let gh = Some("github https://github.com/o/r".to_string());
        assert_eq!(web("git@github.com:o/r.git"), gh, "scp-like");
        assert_eq!(web("git@github.com:o/r"), gh);
        assert_eq!(web("ssh://git@github.com/o/r.git"), gh);
        assert_eq!(web("ssh://git@github.com:22/o/r"), gh, "an ssh port is not the web's");
        assert_eq!(web("https://github.com/o/r.git"), gh);
        assert_eq!(web("https://github.com/o/r/"), gh);
        assert_eq!(web("HTTPS://GitHub.com/o/r"), gh);
        assert_eq!(web("https://ghp_secret@github.com/o/r.git"), gh, "a token is dropped");
        assert_eq!(web("https://me:secret@github.com/o/r.git"), gh, "credentials are dropped");
        assert_eq!(web("git@github.com-work:o/r.git"), gh, "an ssh config alias");
        assert_eq!(web("git@gitlab.com:group/sub/r.git"), Some("gitlab https://gitlab.com/group/sub/r".into()));
        assert_eq!(
            web("http://gitlab.corp.local:8080/team/r.git"),
            Some("gitlab http://gitlab.corp.local:8080/team/r".into()),
            "self-hosted, its scheme and port kept"
        );
        assert_eq!(web("git@github.example.com:o/r.git"), Some("github https://github.example.com/o/r".into()));
        for none in [
            "git@bitbucket.org:o/r.git",
            "https://example.com/o/r.git",
            "C:\\repos\\r",
            "C:/repos/github/r",
            "/srv/git/github/r.git",
            "file:///srv/github/r.git",
            "https://github.com/o",
            "",
        ] {
            assert_eq!(web(none), None, "{none}");
        }
    }

    /// The repository's page, and which branches are on its remote, reach the app.
    #[test]
    fn hosted_repositories_and_their_pushed_branches() {
        let home = tempfile::tempdir().unwrap();
        let dir = home.path().join("app");
        repo(&dir);
        run(&dir, &["remote", "add", "origin", "https://token@github.com/o/app.git"]);
        run(&dir, &["update-ref", "refs/remotes/origin/main", "HEAD"]);
        run(&dir, &["branch", "local-only"]);
        run(&dir, &["worktree", "add", "-q", "-b", "q/7-x", &home.path().join("app.worktrees/7-x").to_string_lossy()]);

        let changes = collect(&dir);
        let main = changes.roots.iter().find(|r| r.kind == "repo").unwrap();
        assert_eq!(main.web, Some(Web { kind: "github", base: "https://github.com/o/app".into() }));
        assert!(main.pushed, "main is on origin");

        let g = graph(&dir, None, None, None, &HashMap::new(), &HashSet::new()).unwrap();
        assert_eq!(g.web.as_ref().map(|w| w.base.as_str()), Some("https://github.com/o/app"));
        let pushed: HashMap<&str, bool> = g
            .commits
            .iter()
            .flat_map(|c| &c.refs)
            .filter(|r| r.kind == "branch")
            .map(|r| (r.name.as_str(), r.pushed))
            .collect();
        assert_eq!(pushed.get("main"), Some(&true));
        assert_eq!(pushed.get("local-only"), Some(&false));
        assert!(g.worktrees.iter().all(|w| w.pushed == (w.branch == "main")), "{:?}", g.worktrees);

        // no hosted remote: nothing to link
        run(&dir, &["remote", "set-url", "origin", "git@bitbucket.org:o/app.git"]);
        assert_eq!(collect(&dir).roots[0].web, None);
        assert!(graph(&dir, None, None, None, &HashMap::new(), &HashSet::new()).unwrap().web.is_none());
    }

    #[test]
    fn a_worktree_says_its_card() {
        let home = std::env::temp_dir().join(format!("quattro-card-of-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&home);
        let dir = home.join("app");
        repo(&dir);
        run(&dir, &["checkout", "-q", "-b", "q/5-here"]);
        for (branch, at) in [("q/7-x", "app.worktrees/7-x"), ("other", "app.worktrees/8-y"), ("mine", "9-z")] {
            run(&dir, &["worktree", "add", "-q", "-b", branch, &home.join(at).to_string_lossy()]);
        }
        // (as in a rebase: no branch)
        run(&home.join("app.worktrees/7-x"), &["checkout", "-q", "--detach"]);
        let mut cards: Vec<_> = collect(&dir).roots.iter().map(|r| (r.kind, r.card())).collect();
        cards.sort();
        assert_eq!(cards, [("repo", None), ("worktree", None), ("worktree", Some(7)), ("worktree", Some(8))]);
        let _ = std::fs::remove_dir_all(&home);
    }

    /// Repositories past the limit are counted, not dropped silently; a worktree's unmerged
    /// commits past theirs say there are more.
    #[test]
    fn what_is_left_out_is_counted() {
        let top = std::env::temp_dir().join(format!("quattro-many-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&top);
        for i in 0..MAX_FOUND + 2 {
            git2::Repository::init(top.join(format!("r{i:03}"))).unwrap();
        }
        let (roots, more) = discover(&top);
        assert_eq!((roots.len(), more), (MAX_FOUND, 2));
        // more than are listed: those with changes come first, the others keep their order
        git2::Repository::init(&top).unwrap();
        for name in ["r040", "r090"] {
            std::fs::write(top.join(name).join("new"), "x").unwrap();
        }
        let grew = std::cell::RefCell::new(vec![]);
        let names = |roots: &[Root]| roots.iter().map(|r| r.name.clone()).collect::<Vec<_>>();
        let changes = collect_with(&top, &mut Memo::new(), |ready| grew.borrow_mut().push(names(ready)));
        let listed = names(&changes.roots);
        assert_eq!((listed.len(), changes.roots_hidden), (MAX_FOUND, 3));
        assert_eq!(listed[1..5], ["r040", "r090", "r000", "r001"]);
        assert!(grew.into_inner().iter().all(|part| listed.starts_with(part)));
        let _ = std::fs::remove_dir_all(&top);

        let base = std::env::temp_dir().join(format!("quattro-ahead-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let main = base.join("app");
        repo(&main);
        let tree = base.join("app-wt");
        run(&main, &["worktree", "add", "-q", "-b", "work", tree.to_str().unwrap()]);
        for i in 0..=MAX_AHEAD {
            run(
                &tree,
                &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", &format!("c{i}")],
            );
        }
        let roots = collect(&main).roots;
        let wt = roots.iter().find(|r| r.kind == "worktree").unwrap();
        assert_eq!((wt.ahead.len(), wt.ahead_total), (MAX_AHEAD, MAX_AHEAD + 1));
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn a_branch_lists_what_it_changed_since_it_left_its_base() {
        let top = tempfile::tempdir().unwrap();
        let main = top.path().join("main");
        std::fs::create_dir_all(&main).unwrap();
        repo(&main);
        let commit = |dir: &Path| {
            run(dir, &["add", "."]);
            run(dir, &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "c"]);
        };
        let mut text = String::new();
        for n in 0..20 {
            writeln!(text, "line {n}").unwrap();
        }
        for (name, data) in [("both", "one\n"), ("back", "same\n"), ("gone", "one\ntwo\n"), ("old", &text)] {
            std::fs::write(main.join(name), data).unwrap();
        }
        commit(&main);
        run(&main, &["worktree", "add", "-q", "-b", "work", "../work"]);
        let work = top.path().join("work");
        let changed = || {
            let root = collect(&main).roots.into_iter().find(|r| r.kind == "worktree").unwrap();
            let mut files: Vec<_> =
                root.changed.unwrap().into_iter().map(|f| (f.path, f.status, f.added.zip(f.removed))).collect();
            files.sort();
            files
        };
        let is = |path: &str, status: &str, lines| (path.to_string(), status.to_string(), Some(lines));
        assert_eq!(changed(), []);
        // committed …
        std::fs::write(work.join("both"), "one\ntwo\n").unwrap();
        std::fs::write(work.join("back"), "other\n").unwrap();
        std::fs::write(work.join("文件"), "new\n").unwrap();
        std::fs::remove_file(work.join("gone")).unwrap();
        run(&work, &["mv", "old", "renamed"]);
        commit(&work);
        // … then more on top that is not, while the base goes on
        std::fs::write(work.join("both"), "two\nthree\n").unwrap();
        std::fs::write(work.join("back"), "same\n").unwrap();
        std::fs::write(work.join("untracked"), "a\nb\n").unwrap();
        std::fs::write(main.join("elsewhere"), "x\n").unwrap();
        commit(&main);
        let expected = [
            is("both", "M", (2, 1)),
            is("gone", "D", (0, 2)),
            is("renamed", "R", (0, 0)),
            is("untracked", "?", (2, 0)),
            is("文件", "A", (1, 0)),
        ];
        assert_eq!(changed(), expected);
        let root = crate::app::dunce(&work);
        let both = diff(&main, &root, "changed", Some("both")).unwrap().text;
        assert!(both.contains("-one") && both.contains("+two") && both.contains("+three"), "{both}");
        assert!(diff(&main, &root, "changed", Some("untracked")).unwrap().text.contains("+a"));
        // merged: nothing is left of it
        commit(&work);
        run(&main, &["-c", "user.name=t", "-c", "user.email=t@t", "merge", "-q", "work"]);
        assert_eq!(changed(), []);
    }

    #[test]
    fn a_cards_branch_is_compared_with_the_one_it_was_begun_from() {
        let top = tempfile::tempdir().unwrap();
        let main = top.path().join("main");
        std::fs::create_dir_all(&main).unwrap();
        repo(&main);
        let add = |dir: &Path, name: &str| {
            std::fs::write(dir.join(name), "x\n").unwrap();
            run(dir, &["add", "."]);
            run(dir, &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", name]);
        };
        run(&main, &["worktree", "add", "-q", "-b", "next", "../next"]);
        add(&top.path().join("next"), "of next");
        run(&main, &["worktree", "add", "-q", "-b", "q/7-step", "../step", "next"]);
        let step = top.path().join("step");
        add(&step, "own");
        std::fs::write(step.join("draft"), "x\n").unwrap();
        let roots = collect(&main).roots;
        let root = |branch: &str| roots.iter().find(|r| r.branch == branch).unwrap();
        let paths = |r: &Root| r.changed.iter().flatten().map(|f| f.path.clone()).collect::<Vec<_>>();
        let (next, own) = (root("next"), root("q/7-step"));
        assert_eq!(
            (own.base.as_deref(), own.ahead_total, paths(own)),
            (Some("next"), 1, vec!["draft".into(), "own".into()])
        );
        assert_eq!((next.base.clone(), next.ahead_total, paths(next)), (root_base(&main), 1, vec!["of next".into()]));
        let ahead = diff(&main, &own.path, "ahead", None).unwrap().text;
        assert!(ahead.contains("own") && !ahead.contains("of next"), "{ahead}");
        // … and no other branch from there seems to change the same files
        let touched = touched(&main, |b| b.starts_with("q/")).unwrap();
        assert_eq!(touched, [("q/7-step".to_string(), ["draft", "own"].map(String::from).into())]);
    }

    fn root_base(main: &Path) -> Option<String> {
        branch(&git2::Repository::open(main).unwrap()).ok()
    }

    #[test]
    fn native_status_matches_git_for_staged_and_unstaged_files() {
        let path = std::env::temp_dir().join(format!("quattro-status-{}", std::process::id()));
        repo(&path);
        for f in ["deleted", "untracked again"] {
            std::fs::write(path.join(f), "content").unwrap();
        }
        run(&path, &["add", "."]);
        run(&path, &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "files"]);
        run(&path, &["mv", "a.txt", "new name.txt"]);
        run(&path, &["rm", "--cached", "untracked again"]);
        std::fs::remove_file(path.join("deleted")).unwrap();
        std::fs::write(path.join("new name.txt"), "edited after rename").unwrap();
        std::fs::write(path.join("new untracked"), "content").unwrap();
        let entries = |files: Vec<FileChange>| {
            let mut list: Vec<_> = files.into_iter().map(|f| (f.path, f.status)).collect();
            list.sort();
            list
        };
        assert_eq!(
            entries(native_status(&git2::Repository::open(&path).unwrap()).unwrap()),
            entries(git_status(&path))
        );
        std::fs::remove_dir_all(path).unwrap();
    }

    #[test]
    fn finds_nested_repos_and_their_changes() {
        let base = std::env::temp_dir().join(format!("quattro-changes-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        // a plain folder holding two independent repos
        repo(&base.join("web"));
        repo(&base.join("api"));
        std::fs::write(base.join("web/a.txt"), "two\n").unwrap();
        std::fs::write(base.join("api/new.txt"), "x\n").unwrap();
        let roots = collect(&base).roots;
        let names: Vec<&str> = roots.iter().map(|r| r.name.as_str()).collect();
        assert!(names.contains(&"web") && names.contains(&"api"), "{names:?}");
        let web = roots.iter().find(|r| r.name == "web").unwrap();
        assert_eq!(web.files.len(), 1);
        assert_eq!(web.files[0].status, "M");
        let api = roots.iter().find(|r| r.name == "api").unwrap();
        assert_eq!(api.files[0].status, "?");
        let d = diff(&base, &web.path, "working", Some("a.txt")).unwrap().text;
        assert!(d.contains("-one") && d.contains("+two"), "{d}");
        let d = diff(&base, &api.path, "working", Some("new.txt")).unwrap().text;
        assert!(d.contains("+x"), "{d}");
        assert!(diff(&base, "/somewhere/else", "working", None).is_err());

        // A worktree created beside a nested repo stays classified as a worktree, not a separate nested repo.
        let wt = base.join("web.worktrees").join("3-fix");
        run(&base.join("web"), &["worktree", "add", "-q", "-b", "q/3-fix", wt.to_str().unwrap()]);
        let roots = collect(&base).roots;
        let found = roots.iter().find(|r| r.branch == "q/3-fix").unwrap();
        assert_eq!((found.kind, found.base.as_deref(), found.card()), ("worktree", Some("main"), Some(3)));
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn a_repo_with_a_submodule_a_nested_repo_and_a_worktree() {
        let base = std::env::temp_dir().join(format!("quattro-changes-sub-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        repo(&base.join("lib"));
        let top = base.join("app");
        repo(&top);
        // a registered submodule
        let lib = base.join("lib").to_string_lossy().replace('\\', "/");
        run(&top, &["-c", "protocol.file.allow=always", "submodule", "add", "-q", &lib, "deps/lib"]);
        run(&top, &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "add submodule"]);
        // an independent repo cloned inside, not registered
        repo(&top.join("tools/gen"));
        // a member's worktree with one commit its base does not have
        let wt = base.join("wt-fe");
        run(&top, &["worktree", "add", "-q", "-b", "fe/1-x", wt.to_str().unwrap()]);
        std::fs::write(wt.join("b.txt"), "b\n").unwrap();
        run(&wt, &["add", "."]);
        run(&wt, &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "feature"]);
        // uncommitted edits in the submodule and in the nested repo
        std::fs::write(top.join("deps/lib/a.txt"), "sub\n").unwrap();
        std::fs::write(top.join("tools/gen/a.txt"), "nested\n").unwrap();

        let roots = collect(&top).roots;
        let kind = |n: &str| roots.iter().find(|r| r.name == n).map(|r| r.kind);
        assert_eq!(kind("app"), Some("repo"));
        assert_eq!(kind("deps/lib"), Some("submodule"));
        assert_eq!(kind("tools/gen"), Some("nested"));
        assert_eq!(kind("fe/1-x"), Some("worktree"));
        // the parent repo does not repeat what belongs to the submodule or the nested repo
        let main = roots.iter().find(|r| r.name == "app").unwrap();
        assert!(
            main.files.iter().all(|f| !f.path.starts_with("deps/") && !f.path.starts_with("tools/")),
            "{:?}",
            main.files
        );
        assert_eq!(roots.iter().find(|r| r.name == "deps/lib").unwrap().files.len(), 1);
        assert_eq!(roots.iter().find(|r| r.name == "tools/gen").unwrap().files.len(), 1);
        let fe = roots.iter().find(|r| r.name == "fe/1-x").unwrap();
        assert_eq!(fe.base.as_deref(), Some("main"));
        assert_eq!(fe.ahead.len(), 1);
        let d = diff(&top, &fe.path, "ahead", None).unwrap().text;
        assert!(d.contains("+b"), "{d}");
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn extended_paths_discover_repositories_and_preserve_unc_shares() {
        let base = std::env::temp_dir().join(format!("quattro-extended-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let top = base.join("app");
        let nested = top.join("sub");
        repo(&top);
        repo(&nested);

        let extended = std::fs::canonicalize(&top).unwrap();
        let (found, more) = discover(&extended);
        assert_eq!(more, 0);
        assert_eq!(found.len(), 2);
        assert_eq!(found[0].path, PathBuf::from(crate::app::dunce(&extended)));
        assert_eq!(found[1].path, PathBuf::from(crate::app::dunce(&std::fs::canonicalize(&nested).unwrap())));

        let g = graph(&extended, None, Some(5), None, &HashMap::new(), &HashSet::new()).unwrap();
        assert_eq!(g.roots.len(), 2);
        assert_eq!(g.roots[0].name, "app");
        assert_eq!(g.roots[1].name, "sub");
        assert_eq!(crate::app::dunce(Path::new(r"\\?\UNC\server\share\repo")), r"\\server\share\repo");

        let _ = std::fs::remove_dir_all(&base);
    }
}
