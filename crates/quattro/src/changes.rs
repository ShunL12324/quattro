//! What the team changed, read-only. Every git repository under a group's directory is a
//! "root": the repo containing the directory, nested independent repos, submodules, and the
//! linked worktrees members work in. Each root reports its uncommitted files, the commits a
//! worktree has that its base branch does not, and its recent commits; any of them can be
//! opened as a diff. Directories without git are covered by per-turn snapshots (snapshots.rs).

use std::path::{Path, PathBuf};
use std::process::Command;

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
const MAX_ROOTS: usize = 30;
const MAX_DIFF: usize = 400 * 1024;

#[derive(Serialize, Clone, Debug)]
pub struct FileChange {
    pub path: String,
    /// M modified · A added · D deleted · R renamed · ? untracked · U conflict
    pub status: String,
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
    /// The branch a worktree's work is compared with (the main checkout's branch).
    pub base: Option<String>,
    pub files: Vec<FileChange>,
    pub ahead: Vec<Commit>,
    pub recent: Vec<Commit>,
}

fn git(dir: &Path, args: &[&str]) -> Result<String> {
    let mut cmd = Command::new("git");
    cmd.arg("-C").arg(dir).args(args);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let out = cmd.output().context("running git (is it installed?)")?;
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

fn inside(path: &Path, dir: &Path) -> bool {
    match (std::fs::canonicalize(path), std::fs::canonicalize(dir)) {
        (Ok(p), Ok(d)) => p.starts_with(d),
        _ => path.starts_with(dir),
    }
}

/// One spelling per directory (canonical, without Windows' `\\?\` prefix), so paths compare reliably.
fn canon(p: &Path) -> PathBuf {
    std::fs::canonicalize(p).map(|c| PathBuf::from(crate::app::dunce(&c))).unwrap_or_else(|_| p.to_path_buf())
}

/// Repositories at or under `dir`: (path, kind). The repo containing `dir` comes first.
pub fn discover(dir: &Path) -> Vec<(PathBuf, &'static str)> {
    let mut roots: Vec<(PathBuf, &'static str)> = vec![];
    if let Ok(top) = git(dir, &["rev-parse", "--show-toplevel"]) {
        roots.push((canon(Path::new(top.trim())), "repo"));
    }
    let mut found = vec![];
    scan(dir, 0, &mut found);
    for repo in found {
        let repo = canon(&repo);
        if roots.iter().any(|(r, _)| same(r, &repo)) {
            continue;
        }
        let sub = git(&repo, &["rev-parse", "--show-superproject-working-tree"]).unwrap_or_default();
        roots.push((repo, if sub.trim().is_empty() { "nested" } else { "submodule" }));
        if roots.len() >= MAX_ROOTS {
            break;
        }
    }
    // members' worktrees of any of these repos, wherever they live
    let mut worktrees = vec![];
    for (repo, _) in &roots {
        let list = git(repo, &["worktree", "list", "--porcelain"]).unwrap_or_default();
        for line in list.lines() {
            if let Some(p) = line.strip_prefix("worktree ") {
                let p = canon(Path::new(p.trim()));
                if !roots.iter().chain(worktrees.iter()).any(|(r, _)| same(r, &p)) && p.is_dir() {
                    worktrees.push((p, "worktree"));
                }
            }
        }
    }
    roots.extend(worktrees.into_iter().take(MAX_ROOTS.saturating_sub(roots.len())));
    roots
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
    for d in subdirs {
        scan(&d, depth + 1, found);
    }
}

fn commits(repo: &Path, range: &[&str]) -> Vec<Commit> {
    // the subject last: it is the only field that may hold anything
    let mut args = vec!["log", "--format=%h%x09%cr%x09%cI%x09%s"];
    args.extend_from_slice(range);
    git(repo, &args)
        .unwrap_or_default()
        .lines()
        .filter_map(|l| {
            let mut p = l.splitn(4, '\t');
            let (sha, when, committed_at) = (p.next()?.into(), p.next()?.into(), p.next()?.into());
            Some(Commit { sha, when, committed_at, subject: p.next().unwrap_or("").into() })
        })
        .collect()
}

/// `git status --porcelain -z`, without paths that belong to another root.
fn status(repo: &Path, others: &[PathBuf]) -> Vec<FileChange> {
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
        let full = repo.join(path);
        // a path inside a deeper root (submodule, nested repo) is reported by that root
        if others.iter().any(|o| o != repo && o.starts_with(repo) && full.starts_with(o)) {
            continue;
        }
        let status = match (x, y) {
            ('?', _) => "?",
            ('U', _) | (_, 'U') | ('A', 'A') | ('D', 'D') => "U",
            ('R', _) => "R",
            ('A', _) => "A",
            ('D', _) | (_, 'D') => "D",
            _ => "M",
        };
        out.push(FileChange { path: path.trim_end_matches('/').to_string(), status: status.into() });
    }
    out
}

/// Every root under the group directory with its changes.
pub fn collect(dir: &Path) -> Vec<Root> {
    let found = discover(dir);
    let paths: Vec<PathBuf> = found.iter().map(|(p, _)| p.clone()).collect();
    let main_branch = |p: &Path| git(p, &["rev-parse", "--abbrev-ref", "HEAD"]).map(|b| b.trim().to_string());
    found
        .iter()
        .map(|(path, kind)| {
            let branch = main_branch(path).unwrap_or_default();
            // a worktree is compared with the branch checked out in the main repository
            let base = (*kind == "worktree")
                .then(|| {
                    let common = git(path, &["rev-parse", "--path-format=absolute", "--git-common-dir"]).ok()?;
                    let main = PathBuf::from(common.trim()).parent()?.to_path_buf();
                    main_branch(&main).ok()
                })
                .flatten();
            let ahead = match &base {
                Some(b) if b != &branch => commits(path, &["-n", "30", &format!("{b}..HEAD")]),
                _ => vec![],
            };
            let recent = if *kind == "worktree" { vec![] } else { commits(path, &["-n", "5"]) };
            let name = if *kind == "worktree" {
                branch.clone()
            } else if inside(path, dir) {
                let rel = path
                    .canonicalize()
                    .ok()
                    .and_then(|p| dir.canonicalize().ok().and_then(|d| p.strip_prefix(d).ok().map(Path::to_path_buf)));
                match rel {
                    Some(r) if !r.as_os_str().is_empty() => r.to_string_lossy().replace('\\', "/"),
                    // the group's own directory goes by its folder name
                    _ => dir.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| ".".into()),
                }
            } else {
                crate::app::dunce(path)
            };
            Root { path: crate::app::dunce(path), name, kind, files: status(path, &paths), branch, base, ahead, recent }
        })
        .collect()
}

/// A diff from one root: uncommitted (`working`, optionally one file), a worktree's unmerged work
/// (`ahead`), or one commit (its sha). The root must be one of the group's roots.
pub fn diff(dir: &Path, root: &str, what: &str, file: Option<&str>) -> Result<String> {
    let roots = discover(dir);
    let (repo, kind) = roots
        .into_iter()
        .find(|(p, _)| crate::app::dunce(p) == root || same(p, Path::new(root)))
        .context("not one of this group's repositories")?;
    let file = file.filter(|f| !f.is_empty());
    let text = match what {
        "working" => {
            let untracked = match file {
                Some(f) => {
                    !git(&repo, &["status", "--porcelain", "--untracked-files=all", "--", f])?.trim().is_empty()
                        && git(&repo, &["ls-files", "--error-unmatch", "--", f]).is_err()
                }
                None => false,
            };
            match (file, untracked) {
                (Some(f), true) => git(&repo, &["diff", "--no-color", "--no-index", "--", null_path(), f])?,
                (Some(f), false) => git(&repo, &["diff", "--no-color", "HEAD", "--", f])
                    .or_else(|_| git(&repo, &["diff", "--no-color", "--cached", "--", f]))?,
                (None, _) => git(&repo, &["diff", "--no-color", "HEAD"])?,
            }
        }
        "ahead" => {
            if kind != "worktree" {
                bail!("only a worktree has unmerged work");
            }
            let common = git(&repo, &["rev-parse", "--path-format=absolute", "--git-common-dir"])?;
            let main = PathBuf::from(common.trim()).parent().context("main repository")?.to_path_buf();
            let base = git(&main, &["rev-parse", "--abbrev-ref", "HEAD"])?;
            let range = format!("{}...HEAD", base.trim());
            let mut args = vec!["diff", "--no-color", range.as_str()];
            if let Some(f) = file {
                args.extend(["--", f]);
            }
            git(&repo, &args)?
        }
        sha if sha.len() >= 4 && sha.len() <= 40 && sha.chars().all(|c| c.is_ascii_hexdigit()) => {
            let mut args = vec!["show", "--no-color", "--format=%h %s%n%an · %cr%n", sha];
            if let Some(f) = file {
                args.extend(["--", f]);
            }
            git(&repo, &args)?
        }
        _ => bail!("unknown diff {what:?}"),
    };
    Ok(if text.len() > MAX_DIFF {
        let mut cut = MAX_DIFF;
        while !text.is_char_boundary(cut) {
            cut -= 1;
        }
        format!("{}\n… (diff truncated)", &text[..cut])
    } else {
        text
    })
}

fn null_path() -> &'static str {
    "/dev/null" // git understands /dev/null on every platform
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
    fn finds_nested_repos_and_their_changes() {
        let base = std::env::temp_dir().join(format!("quattro-changes-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        // a plain folder holding two independent repos
        repo(&base.join("web"));
        repo(&base.join("api"));
        std::fs::write(base.join("web/a.txt"), "two\n").unwrap();
        std::fs::write(base.join("api/new.txt"), "x\n").unwrap();
        let roots = collect(&base);
        let names: Vec<&str> = roots.iter().map(|r| r.name.as_str()).collect();
        assert!(names.contains(&"web") && names.contains(&"api"), "{names:?}");
        let web = roots.iter().find(|r| r.name == "web").unwrap();
        assert_eq!(web.files.len(), 1);
        assert_eq!(web.files[0].status, "M");
        let api = roots.iter().find(|r| r.name == "api").unwrap();
        assert_eq!(api.files[0].status, "?");
        let d = diff(&base, &web.path, "working", Some("a.txt")).unwrap();
        assert!(d.contains("-one") && d.contains("+two"), "{d}");
        let d = diff(&base, &api.path, "working", Some("new.txt")).unwrap();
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

        let roots = collect(&top);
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
        let d = diff(&top, &fe.path, "ahead", None).unwrap();
        assert!(d.contains("+b"), "{d}");
        let _ = std::fs::remove_dir_all(&base);
    }
}
