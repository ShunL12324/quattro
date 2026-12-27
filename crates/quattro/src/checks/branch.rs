//! What a branch holds by itself: its commits and files since it left the branch it is meant for.
//! What is not committed is not in it.

use anyhow::{Context, Result};
use git2::{BranchType, Oid, Repository};
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct Since {
    /// The branch it is compared with: the nearest one that is no card's branch.
    pub base: String,
    /// Where it left the base (full commit id).
    pub left_at: String,
    /// Commits the base has that this one has not.
    pub moved_on: usize,
    /// Its own, newest first. None: all of it is in the base.
    pub commits: Vec<Commit>,
    pub files: Vec<File>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Commit {
    pub id: String,
    pub subject: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct File {
    pub path: String,
    /// Lines; a binary file has none.
    pub added: Option<u64>,
    pub removed: Option<u64>,
}

/// `repo`: any checkout of the repository.
pub fn since_base(repo: &Repository, branch: &str) -> Result<Since> {
    let tip = repo.find_branch(branch, BranchType::Local)?.get().peel_to_commit()?;
    let base = base_of(repo, branch)?;
    let mut walk = repo.revwalk()?;
    walk.set_sorting(git2::Sort::TOPOLOGICAL | git2::Sort::TIME)?;
    walk.push(tip.id())?;
    walk.hide(base.tip)?;
    let mut commits = vec![];
    for id in walk {
        let c = repo.find_commit(id?)?;
        let id = c.as_object().short_id()?.as_str().unwrap_or_default().to_string();
        commits.push(Commit { id, subject: String::from_utf8_lossy(c.summary_bytes().unwrap_or_default()).into() });
    }
    // (from where it left the base, not against what the base became since)
    let from = repo.find_commit(base.left_at)?.tree()?;
    let mut diff = repo.diff_tree_to_tree(Some(&from), Some(&tip.tree()?), None)?;
    diff.find_similar(None)?;
    let mut files = vec![];
    for (i, delta) in diff.deltas().enumerate() {
        let path = delta.new_file().path_bytes().or(delta.old_file().path_bytes()).unwrap_or_default();
        let path = String::from_utf8_lossy(path).into_owned();
        // (a binary file has no patch)
        let lines = match git2::Patch::from_diff(&diff, i)? {
            Some(p) if !p.delta().flags().is_binary() => Some(p.line_stats()?),
            _ => None,
        };
        files.push(File { path, added: lines.map(|l| l.1 as u64), removed: lines.map(|l| l.2 as u64) });
    }
    Ok(Since { base: base.name, left_at: base.left_at.to_string(), moved_on: base.moved_on, commits, files })
}

/// The branch another one is meant for.
pub struct Base {
    pub name: String,
    pub tip: Oid,
    /// The last commit both have.
    pub left_at: Oid,
    /// Commits it has that the other one has not.
    pub moved_on: usize,
}

/// Of the branches that are no card's, the one `branch` has the fewest commits more than; the main
/// checkout's first among equals.
pub fn base_of(repo: &Repository, branch: &str) -> Result<Base> {
    let tip = repo.find_branch(branch, BranchType::Local)?.get().peel_to_commit()?.id();
    let main = Repository::open(repo.commondir())?;
    let main = main.head().ok().filter(git2::Reference::is_branch).and_then(|h| h.shorthand().ok().map(String::from));
    let mut best: Option<((usize, bool, usize), String, Oid)> = None;
    for other in repo.branches(Some(BranchType::Local))? {
        let (other, _) = other?;
        let name = String::from_utf8_lossy(other.name_bytes()?).into_owned();
        let is_main = main.as_ref() == Some(&name);
        if name == branch || (name.starts_with("q/") && !is_main) {
            continue;
        }
        let Ok(at) = other.get().peel_to_commit() else { continue };
        // (no commit in common: another history)
        if repo.merge_base(tip, at.id()).is_err() {
            continue;
        }
        let (own, moved_on) = repo.graph_ahead_behind(tip, at.id())?;
        let rank = (own, !is_main, moved_on);
        if best.as_ref().is_none_or(|(r, ..)| rank < *r) {
            best = Some((rank, name, at.id()));
        }
    }
    let ((.., moved_on), name, at) = best.context("no branch to compare with")?;
    Ok(Base { name, tip: at, left_at: repo.merge_base(tip, at)?, moved_on })
}

#[cfg(test)]
pub(crate) mod tests {
    use std::path::{Path, PathBuf};

    use super::*;
    use crate::changes::git;

    pub(crate) fn commit(dir: &Path, files: &[(&str, &str)], subject: &str) {
        for (path, text) in files {
            std::fs::write(dir.join(path), text).unwrap();
        }
        git(dir, &["add", "."]).unwrap();
        git(dir, &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", subject]).unwrap();
    }

    /// A repository on `main`, with a card's branch in a worktree of its own.
    pub(crate) fn repo() -> (tempfile::TempDir, PathBuf, PathBuf) {
        let home = tempfile::tempdir().unwrap();
        let (dir, tree) = (home.path().join("repo"), home.path().join("tree"));
        std::fs::create_dir(&dir).unwrap();
        git(&dir, &["init", "-q", "-b", "main"]).unwrap();
        commit(&dir, &[("a.txt", "one\ntwo\n"), ("old.txt", "1\n2\n3\n4\n5\n")], "first");
        git(&dir, &["worktree", "add", "-q", "-b", "q/7-links", &tree.to_string_lossy()]).unwrap();
        (home, dir, tree)
    }

    #[test]
    fn a_branch_since_its_base() {
        let (_home, dir, tree) = repo();
        let since = |branch| since_base(&Repository::open(&tree).unwrap(), branch);
        let empty = since("q/7-links").unwrap();
        assert_eq!((empty.base.as_str(), empty.commits.len(), empty.files.len()), ("main", 0, 0));

        std::fs::rename(tree.join("old.txt"), tree.join("new.txt")).unwrap();
        commit(&tree, &[("a.txt", "one\n2\nthree\n")], "links");
        std::fs::write(tree.join("pic.bin"), [0u8, 1, 0]).unwrap();
        commit(&tree, &[], "picture");
        commit(&dir, &[("other.txt", "x")], "elsewhere");
        let s = since("q/7-links").unwrap();
        assert_eq!((s.base.as_str(), s.moved_on), ("main", 1));
        assert_eq!(s.left_at, git(&dir, &["rev-parse", "main~1"]).unwrap().trim());
        assert_eq!(s.commits.iter().map(|c| c.subject.as_str()).collect::<Vec<_>>(), ["picture", "links"]);
        let files: Vec<_> = s.files.iter().map(|f| (f.path.as_str(), f.added, f.removed)).collect();
        assert_eq!(
            files,
            [("a.txt", Some(2), Some(1)), ("new.txt", Some(0), Some(0)), ("pic.bin", None, None)],
            "what the base got since is not in it"
        );

        // begun from another line of work than the main checkout's: that one is its base
        git(&dir, &["branch", "next", "q/7-links~1"]).unwrap();
        git(&dir, &["branch", "q/8-else", "q/7-links"]).unwrap();
        let s = since("q/7-links").unwrap();
        assert_eq!((s.base.as_str(), s.moved_on, s.commits.len()), ("next", 0, 1), "a card's branch is no base");
    }
}
