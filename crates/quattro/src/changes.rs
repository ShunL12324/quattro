//! What the team changed, read-only. Every git repository under a group's directory is a
//! "root": the repo rooted at the directory, nested independent repos, submodules, and the
//! linked worktrees members work in. Each root reports its uncommitted files, the commits a
//! worktree has that its base branch does not, and its recent commits; any of them can be
//! opened as a diff.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use anyhow::{Context, Result, bail};
use serde::Serialize;

/// Directories never scanned for repositories (dependencies, build output, caches).
const SKIP: &[&str] = &[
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
/// Repositories read at the same time (so also the git processes).
const MAX_WORKERS: usize = 8;
const MAX_DIFF: usize = 400 * 1024;
/// A worktree's unmerged commits listed at most.
const MAX_AHEAD: usize = 30;
const DEFAULT_GRAPH_LIMIT: usize = 80;
const MAX_GRAPH_LIMIT: usize = 200;
const MAX_SHA_SCAN: usize = 2000;

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct GraphRef {
    /// head · branch · remote · tag
    pub kind: &'static str,
    pub name: String,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub head: bool,
    /// Member owning the worktree for this branch, when known.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub owner: Option<String>,
    /// A branch that is on the linked remote ([`Graph::web`]).
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub pushed: bool,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct GraphCommit {
    pub sha: String,
    pub short: String,
    pub parents: Vec<String>,
    pub subject: String,
    pub author: String,
    pub committed_at: String,
    pub refs: Vec<GraphRef>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub is_head: bool,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct GraphWorktree {
    pub path: String,
    pub branch: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub owner: Option<String>,
    pub head: String,
    /// The branch is on the linked remote ([`Graph::web`]).
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub pushed: bool,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct GraphRootOption {
    pub path: String,
    pub name: String,
    pub kind: &'static str,
}

#[derive(Serialize, Clone, Debug)]
pub struct Graph {
    /// Absolute path of the repository shown (passed as `root` to `/diff`).
    pub root: String,
    pub root_name: String,
    pub roots: Vec<GraphRootOption>,
    pub head: Option<String>,
    pub worktrees: Vec<GraphWorktree>,
    pub commits: Vec<GraphCommit>,
    pub has_more: bool,
    pub next_before: Option<String>,
    /// Where the repository is hosted (GitHub, GitLab), when it is.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub web: Option<Web>,
}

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
    let mut cmd = Command::new("git");
    cmd.arg("-C").arg(dir).args(args);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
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
fn canon(p: &Path) -> PathBuf {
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
    let host = if http { host_port.clone() } else { host_port.split(':').next().unwrap_or("").to_string() };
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
fn in_order(name: &str) -> (String, String) {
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
        if name.starts_with('.') || SKIP.contains(&name.as_ref()) {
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
            .map(|(span, unit)| (age / span, unit))
            .unwrap_or((0, "second"));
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

/// Added and removed lines by path; none for a binary file.
type Counts = HashMap<String, Option<(u64, u64)>>;

/// Lines of the checkout's tracked files against HEAD, both staged and unstaged edits. No process is
/// launched: on a busy Windows machine that alone can take longer than the whole scan.
fn tracked_counts(repo: &git2::Repository) -> Result<Counts> {
    let head = match repo.head() {
        Ok(head) => Some(head.peel_to_tree()?),
        Err(e) if matches!(e.code(), git2::ErrorCode::UnbornBranch | git2::ErrorCode::NotFound) => None,
        Err(e) => return Err(e.into()),
    };
    let mut options = git2::DiffOptions::new();
    options.ignore_submodules(true);
    let mut diff = repo.diff_tree_to_workdir_with_index(head.as_ref(), Some(&mut options))?;
    diff.find_similar(Some(git2::DiffFindOptions::new().renames(true)))?;
    let mut counts = HashMap::new();
    for (at, delta) in diff.deltas().enumerate() {
        let file = if delta.status() == git2::Delta::Deleted { delta.old_file() } else { delta.new_file() };
        let name = String::from_utf8_lossy(file.path_bytes().context("missing file path")?).into_owned();
        // (whether a file is binary is known only once its patch is made)
        counts.insert(name, delta_lines(&diff, at)?);
    }
    Ok(counts)
}

/// Added and removed lines of a diff's file; none for a binary one.
fn delta_lines(diff: &git2::Diff, at: usize) -> Result<Option<(u64, u64)>> {
    Ok(match git2::Patch::from_diff(diff, at)? {
        Some(patch) if !patch.delta().flags().is_binary() => {
            let (_, added, removed) = patch.line_stats()?;
            Some((added as u64, removed as u64))
        }
        _ => None,
    })
}

/// The files that differ between the commit `from` and the checkout as it is now, committed or not, new
/// ones too.
fn files_since(repo: &git2::Repository, from: git2::Oid) -> Result<Vec<FileChange>> {
    let root = repo.workdir().context("no working folder")?;
    let mut options = git2::DiffOptions::new();
    options.ignore_submodules(true).include_untracked(true).recurse_untracked_dirs(true);
    let mut diff = repo.diff_tree_to_workdir_with_index(Some(&repo.find_commit(from)?.tree()?), Some(&mut options))?;
    diff.find_similar(Some(git2::DiffFindOptions::new().renames(true)))?;
    let mut files = vec![];
    for (at, delta) in diff.deltas().enumerate() {
        use git2::Delta;
        let status = match delta.status() {
            Delta::Untracked => "?",
            Delta::Added => "A",
            Delta::Deleted => "D",
            Delta::Renamed => "R",
            Delta::Conflicted => "U",
            _ => "M",
        };
        let file = if status == "D" { delta.old_file() } else { delta.new_file() };
        let path = String::from_utf8_lossy(file.path_bytes().context("missing file path")?).into_owned();
        // (a repository inside this one has its own entry)
        if path.ends_with('/') {
            continue;
        }
        let counts = match status {
            "?" => untracked_lines(root, Path::new(&path), Some(repo)).map(|n| (n, 0)),
            "U" => None,
            _ => delta_lines(&diff, at)?,
        };
        // committed, then put back as it was
        if status == "M" && counts == Some((0, 0)) && delta.old_file().mode() == delta.new_file().mode() {
            continue;
        }
        let (added, removed) = counts.unzip();
        files.push(FileChange { path, status: status.into(), added, removed });
    }
    Ok(files)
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

/// Fallback for repositories that libgit2 cannot read: a single NUL-delimited numstat.
fn git_tracked_counts(path: &Path) -> Result<Counts> {
    let diff = |base: &str| {
        git(
            path,
            &[
                "diff",
                "--numstat",
                "-z",
                "--no-ext-diff",
                "--no-textconv",
                "--find-renames",
                "--ignore-submodules=all",
                base,
                "--",
            ],
        )
    };
    let raw = diff("HEAD").or_else(|error| {
        if git(path, &["rev-parse", "--verify", "HEAD"]).is_ok() {
            return Err(error);
        }
        // A newly initialized repository has an index and working tree but no HEAD.
        let empty = git(path, &["hash-object", "-t", "tree", "--stdin"])?;
        diff(empty.trim())
    })?;
    let mut fields = raw.split_terminator('\0');
    let mut counts = HashMap::new();
    while let Some(record) = fields.next() {
        let mut parts = record.splitn(3, '\t');
        let added = parts.next().context("missing additions")?;
        let removed = parts.next().context("missing deletions")?;
        let mut name = parts.next().context("missing numstat path")?;
        if name.is_empty() {
            fields.next().context("missing old path")?;
            name = fields.next().context("missing new path")?;
        }
        counts.insert(name.to_owned(), added.parse().ok().zip(removed.parse().ok()));
    }
    Ok(counts)
}

fn untracked_lines(root: &Path, path: &Path, repo: Option<&git2::Repository>) -> Option<u64> {
    use std::io::Read;
    let file = root.join(path);
    let meta = file.symlink_metadata().ok()?;
    if meta.is_symlink() {
        let target = std::fs::read_link(file).ok()?;
        let text = target.as_os_str().as_encoded_bytes();
        return Some(text.iter().filter(|&&b| b == b'\n').count() as u64 + u64::from(!text.ends_with(b"\n")));
    }
    if !meta.is_file() {
        return None;
    }
    let attr = repo.and_then(|r| r.get_attr_bytes(path, "diff", git2::AttrCheckFlags::FILE_THEN_INDEX).ok()).flatten();
    let attr = git2::AttrValue::from_bytes(attr);
    if attr == git2::AttrValue::False {
        return None;
    }
    let mut file = std::fs::File::open(file).ok()?;
    let mut buf = [0; 32 * 1024];
    let mut sniff = 8000;
    let mut lines = 0;
    let mut partial = false;
    loop {
        let n = file.read(&mut buf).ok()?;
        if n == 0 {
            return Some(lines + u64::from(partial));
        }
        let prefix = sniff.min(n);
        if attr != git2::AttrValue::True && buf[..prefix].contains(&0) {
            return None;
        }
        sniff -= prefix;
        lines += buf[..n].iter().filter(|&&b| b == b'\n').count() as u64;
        partial = buf[n - 1] != b'\n';
    }
}

/// When a file was last written, and its size.
fn stamp(path: &Path) -> Stamp {
    path.symlink_metadata().ok().map(|m| (m.modified().ok(), m.len()))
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

type Stamp = Option<(Option<std::time::SystemTime>, u64)>;
type ChangedKey = (git2::Oid, HistoryKey, Option<CountsKey>);
type HistoryKey = Option<(git2::Oid, Option<git2::Oid>)>;

#[derive(Clone, PartialEq, Eq)]
struct CountsKey {
    head: Option<git2::Oid>,
    index: Stamp,
    files: Vec<(String, String, Stamp)>,
}

/// What the work checked out on `branch` is compared with, and the commit where it left that: a card's
/// branch with the one it was begun from ([`crate::branch::base_of`]), others with the main checkout's.
fn base(repo: &git2::Repository, branch: &str, main: &str) -> Result<(String, git2::Oid)> {
    if branch_card_id(branch).is_some()
        && let Ok(base) = crate::branch::base_of(repo, branch)
    {
        return Ok((base.name, base.left_at));
    }
    let head = repo.head()?.peel_to_commit()?.id();
    let left_at = repo.merge_base(head, repo.revparse_single(main)?.peel_to_commit()?.id())?;
    Ok((main.into(), left_at))
}

/// The slow parts of a repository's last scan, each with what it was read from.
#[derive(Default)]
struct RootMemo {
    history: (HistoryKey, History),
    counts: Option<(CountsKey, Vec<FileChange>)>,
    changed: Option<(ChangedKey, Vec<FileChange>)>,
}

/// By the repository's path; one that is gone leaves with the next scan.
type Memo = HashMap<PathBuf, RootMemo>;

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
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| crate::app::dunce(&r.path)),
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

/// Every root under the group directory with its changes, reusing what `memo` still knows. `ready`
/// gets the list so far whenever it grew: only its end grows.
fn collect_with(dir: &Path, memo: &mut Memo, ready: impl Fn(&[Root])) -> Changes {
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
fn collect(dir: &Path) -> Changes {
    collect_with(dir, &mut Memo::new(), |_| {})
}

/// A diff as it is shown: its text, cut where it is very long, and how many lines all of it adds and
/// removes (`None` where git's text does not say, as for a merge).
#[derive(Serialize, Debug, PartialEq, Eq)]
pub struct DiffText {
    pub text: String,
    pub added: Option<u64>,
    pub removed: Option<u64>,
}

impl DiffText {
    fn new(text: String) -> Self {
        let (added, removed) = count_lines(&text).unzip();
        let text = if text.len() > MAX_DIFF {
            let mut cut = MAX_DIFF;
            while !text.is_char_boundary(cut) {
                cut -= 1;
            }
            format!("{}\n… (diff truncated)", &text[..cut])
        } else {
            text
        };
        Self { text, added, removed }
    }
}

/// The lines a unified diff adds and removes. How long each part is, its head says: a removed line that
/// begins with `-- ` looks like the head of a file.
fn count_lines(diff: &str) -> Option<(u64, u64)> {
    let length = |range: &str| range.split_once(',').map_or(Some(1), |(_, n)| n.parse::<u64>().ok());
    let (mut added, mut removed) = (0, 0);
    // what is left of the part being read
    let (mut old, mut new) = (0u64, 0u64);
    for line in diff.split('\n') {
        if old > 0 || new > 0 {
            match line.as_bytes().first() {
                Some(b'+') => (added, new) = (added + 1, new.saturating_sub(1)),
                Some(b'-') => (removed, old) = (removed + 1, old.saturating_sub(1)),
                Some(b'\\') => {}
                _ => (old, new) = (old.saturating_sub(1), new.saturating_sub(1)),
            }
        } else if line.starts_with("@@@") {
            return None;
        } else if let Some(head) = line.strip_prefix("@@ -") {
            let (from, rest) = head.split_once(" +")?;
            (old, new) = (length(from)?, length(rest.split_once(" @@")?.0)?);
        }
    }
    Some((added, removed))
}

/// A diff from one root: uncommitted (`working`, optionally one file), a worktree's unmerged commits
/// (`ahead`), those and what is uncommitted (`changed`), or one commit (its sha). The root must be one of the group's roots.
pub fn diff(dir: &Path, root: &str, what: &str, file: Option<&str>) -> Result<DiffText> {
    let (roots, _) = discover(dir);
    let checkout = roots
        .into_iter()
        .find(|r| crate::app::dunce(&r.path) == root || same(&r.path, Path::new(root)))
        .context("not one of this project's repositories")?;
    let repo = checkout.path;
    let file = file.filter(|f| !f.is_empty());
    let compared = || {
        let main = checkout.base.as_ref().context("only a worktree has a base to compare with")?;
        let repo = git2::Repository::open(&repo)?;
        base(&repo, &branch(&repo)?, main)
    };
    let read_diff = |args: &[&str]| {
        if file.is_some() { git(&repo, &[&["--literal-pathspecs"][..], args].concat()) } else { git(&repo, args) }
    };
    let text = match what {
        "working" | "changed" => {
            let from = if what == "changed" { compared()?.1.to_string() } else { "HEAD".into() };
            let untracked = match file {
                Some(f) => {
                    !read_diff(&["status", "--porcelain", "--untracked-files=all", "--", f])?.trim().is_empty()
                        && read_diff(&["ls-files", "--error-unmatch", "--", f]).is_err()
                }
                None => false,
            };
            match (file, untracked) {
                (Some(f), true) => read_diff(&["diff", "--no-color", "--no-index", "--", null_path(), f])?,
                (Some(f), false) => read_diff(&["diff", "--no-color", &from, "--", f])
                    .or_else(|_| read_diff(&["diff", "--no-color", "--cached", "--", f]))?,
                (None, _) => read_diff(&["diff", "--no-color", &from])?,
            }
        }
        "ahead" => {
            let name = compared().ok().map(|(name, _)| name).or(checkout.base.clone());
            let range = format!("{}...HEAD", name.context("only a worktree with a base has unmerged work")?);
            let mut args = vec!["diff", "--no-color", range.as_str()];
            if let Some(f) = file {
                args.extend(["--", f]);
            }
            read_diff(&args)?
        }
        sha if sha.len() >= 4 && sha.len() <= 40 && sha.chars().all(|c| c.is_ascii_hexdigit()) => {
            let mut args = vec!["show", "--no-color", "--format=%h %s%n%an · %cr%n", sha];
            if let Some(f) = file {
                args.extend(["--", f]);
            }
            read_diff(&args)?
        }
        _ => bail!("unknown diff {what:?}"),
    };
    Ok(DiffText::new(text))
}

fn null_path() -> &'static str {
    "/dev/null" // git understands /dev/null on every platform
}

/// Extracts a card id from a Quattro branch name like `q/606-git-graph` or `q/606`.
pub(crate) fn branch_card_id(branch: &str) -> Option<i64> {
    card_id(branch.strip_prefix("q/")?)
}

/// The card's id at the start of `606-git-graph` (its branch without `q/`, or its worktree's folder).
fn card_id(rest: &str) -> Option<i64> {
    let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
    if digits.is_empty() {
        return None;
    }
    let after = &rest[digits.len()..];
    if !after.is_empty() && !after.starts_with('-') && !after.starts_with('/') {
        return None;
    }
    digits.parse().ok()
}

fn infer_owner(branch: &str, card_owners: &HashMap<i64, String>, members: &HashSet<String>) -> Option<String> {
    if let Some(id) = branch_card_id(branch)
        && let Some(owner) = card_owners.get(&id)
    {
        return Some(owner.clone());
    }
    // Fallback: a branch prefixed or named by a member (e.g. `moss/feat`).
    if let Some((prefix, _)) = branch.split_once('/')
        && members.contains(prefix)
    {
        return Some(prefix.to_string());
    }
    if members.contains(branch) {
        return Some(branch.to_string());
    }
    None
}

/// What the graph shows of a repository besides its commits.
#[derive(Debug, PartialEq, Eq)]
struct Layout {
    remotes: HashSet<String>,
    /// The branch checked out in the picked folder (`HEAD` when detached).
    head: Option<String>,
    /// The main checkout and the linked worktrees that are on a branch.
    worktrees: Vec<GraphWorktree>,
}

/// Without a process: on a busy machine each one takes longer to start than all this to read.
fn layout(repo: &git2::Repository) -> Result<Layout> {
    let remotes = repo.remotes()?.iter_bytes().map(|n| String::from_utf8_lossy(n).into_owned()).collect();
    let main = git2::Repository::open(repo.commondir())?;
    let tip = |branch: &str| {
        let tip = main.find_reference(&format!("refs/heads/{branch}")).ok().and_then(|r| r.target());
        tip.unwrap_or(git2::Oid::ZERO_SHA1).to_string()
    };
    let mut worktrees = vec![];
    let mut add = |path: &Path, branch: String| {
        let path = path.to_string_lossy().replace('\\', "/").trim_end_matches('/').to_string();
        worktrees.push(GraphWorktree { path, head: tip(&branch), branch, owner: None, pushed: false });
    };
    if let Some(path) = main.workdir() {
        let branch = branch(&main)?;
        if branch != "HEAD" {
            add(path, branch);
        }
    }
    for name in main.worktrees()?.iter_bytes() {
        let name = std::str::from_utf8(name)?;
        // (its HEAD is read from the repository: the folder itself may be gone)
        let head = std::fs::read_to_string(main.path().join("worktrees").join(name).join("HEAD"))?;
        if let Some(branch) = head.trim().strip_prefix("ref: refs/heads/") {
            add(main.find_worktree(name)?.path(), branch.to_string());
        }
    }
    let head = repo.head().is_ok().then(|| branch(repo)).transpose()?;
    Ok(Layout { remotes, head, worktrees })
}

/// Fallback for repositories that libgit2 cannot read.
fn git_layout(path: &Path) -> Layout {
    let lines = git(path, &["remote"]).unwrap_or_default();
    let head = git(path, &["rev-parse", "--abbrev-ref", "HEAD"]).ok();
    let worktrees = git(path, &["worktree", "list", "--porcelain", "-z"]).unwrap_or_default();
    Layout {
        remotes: lines.lines().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string).collect(),
        head: head.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()),
        worktrees: parse_worktrees_porcelain(&worktrees),
    }
}

/// Sets each worktree's owner, and gives the owners by branch.
fn own_worktrees(
    list: &mut [GraphWorktree],
    card_owners: &HashMap<i64, String>,
    members: &HashSet<String>,
) -> HashMap<String, String> {
    let mut owners = HashMap::new();
    for w in list {
        w.owner = infer_owner(&w.branch, card_owners, members);
        if let Some(who) = &w.owner {
            owners.insert(w.branch.clone(), who.clone());
        }
    }
    owners
}

/// Parses `git worktree list --porcelain -z` into linked/main worktree records.
fn parse_worktrees_porcelain(raw: &str) -> Vec<GraphWorktree> {
    let mut list = vec![];
    for record in raw.split("\0\0") {
        if record.is_empty() {
            continue;
        }
        let mut path = None;
        let mut head = String::new();
        let mut branch = None;
        let mut bare = false;
        for line in record.split('\0') {
            if let Some(p) = line.strip_prefix("worktree ") {
                path = Some(p.to_string());
            } else if let Some(h) = line.strip_prefix("HEAD ") {
                head = h.to_string();
            } else if let Some(b) = line.strip_prefix("branch refs/heads/") {
                branch = Some(b.to_string());
            } else if line == "bare" {
                bare = true;
            }
        }
        if bare {
            continue;
        }
        let (Some(path), Some(branch)) = (path, branch) else { continue };
        list.push(GraphWorktree { path, branch, owner: None, head, pushed: false });
    }
    list
}

/// Parses the `%D` ref decoration string of a commit.
fn parse_refs(
    decorations: &str,
    remotes: &HashSet<String>,
    branch_owners: &HashMap<String, String>,
    card_owners: &HashMap<i64, String>,
    members: &HashSet<String>,
) -> (Vec<GraphRef>, bool) {
    let mut refs = vec![];
    let mut is_head = false;
    for raw in decorations.split(", ").map(str::trim).filter(|s| !s.is_empty()) {
        if raw == "HEAD" {
            is_head = true;
            refs.push(GraphRef { kind: "head", name: "HEAD".into(), head: true, owner: None, pushed: false });
            continue;
        }
        if let Some(target) = raw.strip_prefix("HEAD -> ") {
            is_head = true;
            let owner = branch_owners.get(target).cloned().or_else(|| infer_owner(target, card_owners, members));
            refs.push(GraphRef { kind: "branch", name: target.to_string(), head: true, owner, pushed: false });
            continue;
        }
        if let Some(tag) = raw.strip_prefix("tag: ") {
            refs.push(GraphRef { kind: "tag", name: tag.to_string(), head: false, owner: None, pushed: false });
            continue;
        }
        // Skip symbolic remote pointers like `origin/HEAD -> origin/master`.
        if raw.contains(" -> ") {
            continue;
        }
        let is_remote = raw.split_once('/').is_some_and(|(prefix, _)| remotes.contains(prefix));
        if is_remote {
            refs.push(GraphRef { kind: "remote", name: raw.to_string(), head: false, owner: None, pushed: false });
        } else {
            let owner = branch_owners.get(raw).cloned().or_else(|| infer_owner(raw, card_owners, members));
            refs.push(GraphRef { kind: "branch", name: raw.to_string(), head: false, owner, pushed: false });
        }
    }
    // Sort: HEAD first, then tags (rare release markers), then owned worktree branches, other branches, remotes.
    refs.sort_by_key(|r| match (r.head, r.kind, r.owner.is_some()) {
        (true, _, _) => 0,
        (false, "tag", _) => 1,
        (false, "branch", true) => 2,
        (false, "branch", false) => 3,
        _ => 4,
    });
    (refs, is_head)
}

/// Parses `git log --format=%x1e%H%x1f%h%x1f%P%x1f%aI%x1f%an%x1f%D%x1f%s` output.
fn parse_graph_log(
    raw: &str,
    remotes: &HashSet<String>,
    branch_owners: &HashMap<String, String>,
    card_owners: &HashMap<i64, String>,
    members: &HashSet<String>,
) -> Vec<GraphCommit> {
    let mut commits = vec![];
    for record in raw.split('\x1e') {
        let record = record.trim_matches(['\r', '\n']);
        if record.is_empty() {
            continue;
        }
        let mut fields = record.splitn(7, '\x1f');
        let (
            Some(sha),
            Some(short),
            Some(parents_s),
            Some(committed_at),
            Some(author),
            Some(decorations),
            Some(subject),
        ) = (fields.next(), fields.next(), fields.next(), fields.next(), fields.next(), fields.next(), fields.next())
        else {
            continue;
        };
        if sha.is_empty() {
            continue;
        }
        let parents = parents_s.split_whitespace().map(str::to_string).collect();
        let (refs, is_head) = parse_refs(decorations, remotes, branch_owners, card_owners, members);
        commits.push(GraphCommit {
            sha: sha.to_string(),
            short: short.to_string(),
            parents,
            subject: subject.trim_end_matches(['\r', '\n']).to_string(),
            author: author.to_string(),
            committed_at: committed_at.to_string(),
            refs,
            is_head,
        });
    }
    commits
}

fn root_label(dir: &Path, path: &Path, kind: &'static str) -> String {
    if kind == "repo" || same(dir, path) {
        return path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "repo".into());
    }
    path.strip_prefix(canon(dir))
        .or_else(|_| path.strip_prefix(dir))
        .map(|p| p.to_string_lossy().replace('\\', "/"))
        .unwrap_or_else(|_| path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default())
}

/// Topological commit graph for one repository under a group's directory.
pub fn graph(
    dir: &Path,
    requested_root: Option<&str>,
    limit: Option<usize>,
    before: Option<&str>,
    card_owners: &HashMap<i64, String>,
    members: &HashSet<String>,
) -> Result<Graph> {
    let (discovered, _) = discover(dir);
    let primary: Vec<&Checkout> = discovered.iter().filter(|c| c.kind != "worktree").collect();
    let choices: Vec<&Checkout> = if primary.is_empty() { discovered.iter().collect() } else { primary };
    if choices.is_empty() {
        return Ok(Graph {
            root: String::new(),
            root_name: String::new(),
            roots: vec![],
            head: None,
            worktrees: vec![],
            commits: vec![],
            has_more: false,
            next_before: None,
            web: None,
        });
    }

    let roots: Vec<GraphRootOption> = choices
        .iter()
        .map(|c| GraphRootOption {
            path: crate::app::dunce(&c.path),
            name: root_label(dir, &c.path, c.kind),
            kind: c.kind,
        })
        .collect();

    let picked = match requested_root.filter(|s| !s.is_empty()) {
        Some(want) => discovered
            .iter()
            .find(|r| crate::app::dunce(&r.path) == want || same(&r.path, Path::new(want)))
            .context("not one of this project's repositories")?,
        None => choices[0],
    };

    let repo_path = &picked.path;
    let root_str = crate::app::dunce(repo_path);
    let root_name = root_label(dir, repo_path, picked.kind);
    let limit = limit.unwrap_or(DEFAULT_GRAPH_LIMIT).clamp(1, MAX_GRAPH_LIMIT);

    let repo = git2::Repository::open(repo_path).ok();
    let Layout { remotes, head, mut worktrees } =
        repo.as_ref().and_then(|r| layout(r).ok()).unwrap_or_else(|| git_layout(repo_path));
    let branch_owners = own_worktrees(&mut worktrees, card_owners, members);

    let fmt = "--format=%x1e%H%x1f%h%x1f%P%x1f%aI%x1f%an%x1f%D%x1f%s";
    let before = before.map(str::trim).filter(|s| !s.is_empty());

    let (mut commits, has_more, next_before) = match before {
        Some(token) if token.chars().all(|c| c.is_ascii_digit()) => {
            let skip: usize = token.parse().unwrap_or(0);
            let skip_arg = format!("--skip={skip}");
            let max_arg = format!("--max-count={}", limit + 1);
            let raw = git(repo_path, &["log", "--all", "--topo-order", &skip_arg, &max_arg, fmt]).unwrap_or_default();
            let mut all = parse_graph_log(&raw, &remotes, &branch_owners, card_owners, members);
            let more = all.len() > limit;
            if more {
                all.truncate(limit);
            }
            let next = more.then(|| (skip + all.len()).to_string());
            (all, more, next)
        }
        Some(sha) => {
            let max_arg = format!("--max-count={MAX_SHA_SCAN}");
            let raw = git(repo_path, &["log", "--all", "--topo-order", &max_arg, fmt]).unwrap_or_default();
            let all = parse_graph_log(&raw, &remotes, &branch_owners, card_owners, members);
            let start = all.iter().position(|c| c.sha == sha || c.short == sha).map(|i| i + 1).unwrap_or(all.len());
            let mut page: Vec<GraphCommit> = all.into_iter().skip(start).take(limit + 1).collect();
            let more = page.len() > limit;
            if more {
                page.truncate(limit);
            }
            let next = more.then(|| (start + page.len()).to_string());
            (page, more, next)
        }
        None => {
            let max_arg = format!("--max-count={}", limit + 1);
            let raw = git(repo_path, &["log", "--all", "--topo-order", &max_arg, fmt]).unwrap_or_default();
            let mut all = parse_graph_log(&raw, &remotes, &branch_owners, card_owners, members);
            let more = all.len() > limit;
            if more {
                all.truncate(limit);
            }
            let next = more.then(|| all.len().to_string());
            (all, more, next)
        }
    };

    // branches on the linked remote can be opened on the web
    let remote = repo.as_ref().and_then(remote_web);
    if let (Some(repo), Some((name, _))) = (&repo, &remote) {
        for w in &mut worktrees {
            w.pushed = on_remote(repo, name, &w.branch);
        }
        for r in commits.iter_mut().flat_map(|c| &mut c.refs).filter(|r| r.kind == "branch") {
            r.pushed = on_remote(repo, name, &r.name);
        }
    }
    let web = remote.map(|(_, web)| web);
    Ok(Graph { root: root_str, root_name, roots, head, worktrees, commits, has_more, next_before, web })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(dir: &Path, args: &[&str]) {
        let ok = Command::new("git").arg("-C").arg(dir).args(args).output().unwrap().status.success();
        assert!(ok, "git {args:?}");
    }

    fn repo(dir: &Path) {
        std::fs::create_dir_all(dir).unwrap();
        run(dir, &["init", "-q", "-b", "main"]);
        std::fs::write(dir.join("a.txt"), "one\n").unwrap();
        run(dir, &["add", "."]);
        run(dir, &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init"]);
    }

    #[test]
    fn diffs_use_the_exact_filename() {
        let home = tempfile::tempdir().unwrap();
        let main = home.path().join("project");
        let work = home.path().join("feature");
        repo(&main);
        run(&main, &["worktree", "add", "-qb", "work", work.to_str().unwrap()]);
        let root = crate::app::dunce(&work);
        let file = "[id].txt";
        let write = |name, body| std::fs::write(work.join(name), body).unwrap();
        let commit = || {
            run(&work, &["add", "."]);
            run(&work, &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "change"]);
        };
        write("i.txt", "other\n");
        commit();
        write("i.txt", "unrelated\n");
        write(file, "selected\n");
        let check = |what, added| {
            let output = diff(&main, &root, what, Some(file)).unwrap().text;
            assert!(output.contains(added) && !output.contains("unrelated"), "{output}");
        };
        check("working", "+selected");
        commit();
        let head = git(&work, &["rev-parse", "HEAD"]).unwrap();
        check(head.trim(), "+selected");
        check("ahead", "+selected");
        write(file, "updated\n");
        write("i.txt", "unrelated again\n");
        check("working", "+updated");
        check("changed", "+updated");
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
    fn file_counts_cover_net_edits_renames_deletions_and_untracked_content() {
        let home = tempfile::tempdir().unwrap();
        let dir = home.path();
        repo(dir);
        for (name, data) in [("rename me", "unchanged\n"), ("gone", "one\ntwo"), ("bin", "a\0old")] {
            std::fs::write(dir.join(name), data).unwrap();
        }
        run(dir, &["add", "."]);
        run(dir, &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "more files"]);
        run(dir, &["mv", "rename me", "new name"]);
        std::fs::remove_file(dir.join("gone")).unwrap();
        std::fs::write(dir.join("bin"), b"a\0new").unwrap();
        std::fs::write(dir.join("a.txt"), "one\ntwo\nthree\n").unwrap();
        run(dir, &["add", "a.txt"]);
        std::fs::write(dir.join("a.txt"), "two\nthree\nfour\n").unwrap();
        std::fs::write(dir.join("new"), "one\r\npartial").unwrap();
        std::fs::write(dir.join("empty"), "").unwrap();
        std::fs::write(dir.join("image.bin"), b"\0data").unwrap();
        let root = collect(dir).roots.pop().unwrap();
        let counts = |name| {
            let f = root.files.iter().find(|f| f.path == name).unwrap();
            f.added.zip(f.removed)
        };
        assert_eq!(counts("a.txt"), Some((3, 1)));
        assert_eq!(counts("new name"), Some((0, 0)));
        assert_eq!(counts("gone"), Some((0, 2)));
        assert_eq!(counts("empty"), Some((0, 0)));
        assert_eq!(counts("new"), Some((2, 0)));
        assert_eq!(counts("bin"), None);
        assert_eq!(counts("image.bin"), None);
        // the same as git counts, also with line endings it converts and a file moved and edited
        run(dir, &["config", "core.autocrlf", "true"]);
        let text: String = (0..20).map(|n| format!("line {n}\n")).collect();
        std::fs::write(dir.join("long"), &text).unwrap();
        run(dir, &["add", "long"]);
        run(dir, &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "long"]);
        run(dir, &["mv", "long", "moved"]);
        std::fs::write(dir.join("moved"), text.replace('\n', "\r\n") + "more\r\n").unwrap();
        let native = tracked_counts(&git2::Repository::open(dir).unwrap()).unwrap();
        assert_eq!(native["moved"], Some((1, 0)));
        assert_eq!(native, git_tracked_counts(dir).unwrap());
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
        let text: String = (0..20).map(|n| format!("line {n}\n")).collect();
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
    fn unborn_counts_compare_the_working_file_to_an_empty_tree() {
        let home = tempfile::tempdir().unwrap();
        let dir = home.path();
        run(dir, &["init", "-q"]);
        std::fs::write(dir.join("first"), "one\n").unwrap();
        run(dir, &["add", "first"]);
        std::fs::write(dir.join("first"), "one\ntwo\n").unwrap();
        let f = collect(dir).roots.pop().unwrap().files.pop().unwrap();
        assert_eq!((f.added, f.removed), (Some(2), Some(0)));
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

    #[test]
    fn a_long_diff_is_cut_and_counted_whole() {
        let home = tempfile::tempdir().unwrap();
        let dir = home.path();
        repo(dir);
        let lines = |word: &str| (0..7000).map(|n| format!("-- {word} {n} {}\n", "x".repeat(40))).collect::<String>();
        std::fs::write(dir.join("long"), lines("old")).unwrap();
        run(dir, &["add", "."]);
        run(dir, &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "long"]);
        std::fs::write(dir.join("long"), lines("new")).unwrap();
        let root = collect(dir).roots.pop().unwrap();
        let cut = diff(dir, &root.path, "working", Some("long")).unwrap();
        assert!(cut.text.ends_with("(diff truncated)") && cut.text.len() < MAX_DIFF + 100);
        assert_eq!((cut.added, cut.removed), (Some(7000), Some(7000)));
        // the list says the same
        assert_eq!((root.files[0].added, root.files[0].removed), (cut.added, cut.removed));
        // the diff of a merge has a sign for each parent: no number, not a wrong one
        let merge = DiffText::new("diff --cc a\n@@@ -1,1 -1,1 +1,1 @@@\n- a\n -b\n++c\n".into());
        assert_eq!((merge.added, merge.removed), (None, None));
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
    fn graph_parses_refs_owners_merges_and_paging() {
        let mut remotes = HashSet::new();
        remotes.insert("origin".to_string());
        let mut card_owners = HashMap::new();
        card_owners.insert(606, "moss".to_string());
        let mut members = HashSet::new();
        members.insert("moss".to_string());
        members.insert("pip".to_string());

        let wt = "worktree /repo\0HEAD aaaa1111\0branch refs/heads/master\0\0worktree /wt/606\0HEAD bbbb2222\0branch refs/heads/q/606-git-graph\0\0";
        let mut wts = parse_worktrees_porcelain(wt);
        let branch_owners = own_worktrees(&mut wts, &card_owners, &members);
        assert_eq!(wts.len(), 2);
        assert_eq!(branch_owners.get("q/606-git-graph").map(String::as_str), Some("moss"));

        let raw = "\x1eaaaa1111\x1faaaa111\x1fbbbb2222 cccc3333\x1f2026-12-16T02:40:00+08:00\x1fShun\x1fHEAD -> master, tag: v0.1.51, origin/master, origin/HEAD -> origin/master\x1fMerge branch 'q/606-git-graph'\n\x1ebbbb2222\x1fbbbb222\x1fcccc3333\x1f2026-12-16T02:35:00+08:00\x1fMoss\x1fq/606-git-graph\x1fAdd git graph tab\n";
        let commits = parse_graph_log(raw, &remotes, &branch_owners, &card_owners, &members);
        assert_eq!(commits.len(), 2);
        assert!(commits[0].is_head);
        assert_eq!(commits[0].parents, vec!["bbbb2222", "cccc3333"]);
        assert_eq!(commits[0].refs.len(), 3);
        assert_eq!(
            commits[0].refs[0],
            GraphRef { kind: "branch", name: "master".into(), head: true, owner: None, pushed: false }
        );
        assert_eq!(
            commits[0].refs[1],
            GraphRef { kind: "tag", name: "v0.1.51".into(), head: false, owner: None, pushed: false }
        );
        assert_eq!(
            commits[0].refs[2],
            GraphRef { kind: "remote", name: "origin/master".into(), head: false, owner: None, pushed: false }
        );
        assert_eq!(
            commits[1].refs,
            vec![GraphRef {
                kind: "branch",
                name: "q/606-git-graph".into(),
                head: false,
                owner: Some("moss".into()),
                pushed: false
            }]
        );
    }

    #[test]
    fn graph_endpoint_reads_real_repo_branches_tags_and_pages() {
        let base = std::env::temp_dir().join(format!("quattro-graph-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let top = base.join("app");
        repo(&top);
        run(&top, &["tag", "v0.1.0"]);
        let wt = base.join("wt-606");
        run(&top, &["worktree", "add", "-q", "-b", "q/606-git-graph", wt.to_str().unwrap()]);
        std::fs::write(wt.join("g.txt"), "graph\n").unwrap();
        run(&wt, &["add", "."]);
        run(&wt, &["-c", "user.name=moss", "-c", "user.email=m@t", "commit", "-qm", "branch commit"]);
        std::fs::write(top.join("m.txt"), "main\n").unwrap();
        run(&top, &["add", "."]);
        run(&top, &["-c", "user.name=lead", "-c", "user.email=l@t", "commit", "-qm", "main commit"]);

        let mut card_owners = HashMap::new();
        card_owners.insert(606, "moss".to_string());
        let members = HashSet::from(["moss".to_string(), "lead".to_string()]);

        let page1 = graph(&top, None, Some(2), None, &card_owners, &members).unwrap();
        assert_eq!(page1.commits.len(), 2);
        assert!(page1.has_more);
        assert_eq!(page1.next_before.as_deref(), Some("2"));
        assert!(page1.worktrees.iter().any(|w| w.branch == "q/606-git-graph" && w.owner.as_deref() == Some("moss")));

        let page2 = graph(&top, None, Some(2), page1.next_before.as_deref(), &card_owners, &members).unwrap();
        assert_eq!(page2.commits.len(), 1);
        assert!(!page2.has_more);
        assert!(page2.commits[0].refs.iter().any(|r| r.kind == "tag" && r.name == "v0.1.0"));

        // Read without git, it is what git says: from both folders, with a remote, a detached
        // worktree and one whose folder is gone.
        run(&top, &["remote", "add", "origin", "https://github.com/o/r.git"]);
        run(&top, &["worktree", "add", "-q", "--detach", "../loose"]);
        run(&top, &["worktree", "add", "-q", "-b", "lost", "../lost"]);
        std::fs::remove_dir_all(base.join("lost")).unwrap();
        for dir in [&top, &wt, &base.join("loose")] {
            let sorted = |mut l: Layout| {
                l.worktrees.sort_by(|a, b| a.branch.cmp(&b.branch));
                l
            };
            let native = layout(&git2::Repository::open(dir).unwrap()).unwrap();
            assert_eq!(native.worktrees.len(), 3);
            assert_eq!(sorted(native), sorted(git_layout(dir)));
        }

        // SHA cursor also works.
        let by_sha = graph(&top, None, Some(5), Some(&page1.commits[1].sha), &card_owners, &members).unwrap();
        assert_eq!(by_sha.commits.len(), 1);
        assert_eq!(by_sha.commits[0].sha, page2.commits[0].sha);

        // Unrelated root path is rejected.
        let err =
            format!("{:#}", graph(&top, Some("/somewhere/else"), None, None, &card_owners, &members).unwrap_err());
        assert_eq!(err, "not one of this project's repositories");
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
