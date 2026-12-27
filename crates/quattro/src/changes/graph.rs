//! Topological commit graph queries, ref/worktree layout reading, branch ownership inference, and paging.

use std::collections::{HashMap, HashSet};
use std::path::Path;

use anyhow::{Context, Result};
use serde::Serialize;

use super::{Checkout, Web, branch, branch_card_id, canon, discover, git, on_remote, remote_web, same};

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
    use super::super::tests::{repo, run};
    use super::*;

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
}
