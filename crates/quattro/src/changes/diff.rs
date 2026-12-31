//! Unified diffs (with literal pathspecs and truncation) and per-file added/removed line counts.

use std::collections::HashMap;
use std::path::Path;

use anyhow::{Context, Result, bail};
use serde::Serialize;

use super::{FileChange, base, branch, discover, git, same};

const MAX_DIFF: usize = 400 * 1024;

/// Added and removed lines by path; none for a binary file.
type Counts = HashMap<String, Option<(u64, u64)>>;

/// Lines of the checkout's tracked files against HEAD, both staged and unstaged edits. No process is
/// launched: on a busy Windows machine that alone can take longer than the whole scan.
pub(super) fn tracked_counts(repo: &git2::Repository) -> Result<Counts> {
    let head = match repo.head() {
        Ok(head) => Some(head.peel_to_tree()?),
        Err(e) if matches!(e.code(), git2::ErrorCode::UnbornBranch | git2::ErrorCode::NotFound) => None,
        Err(e) => return Err(e.into()),
    };
    let mut options = git2::DiffOptions::new();
    // looking never writes: others work in this index
    options.update_index(false);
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
pub(super) fn files_since(repo: &git2::Repository, from: git2::Oid) -> Result<Vec<FileChange>> {
    let root = repo.workdir().context("no working folder")?;
    let mut options = git2::DiffOptions::new();
    // looking never writes: others work in this index
    options.update_index(false);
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

/// `git diff` with files on disk notes their new times in the index, also with `--no-optional-locks`.
/// Looking never writes: others work in this index. (Not for `--name-only`, which then lists files
/// that only have another time.)
const KEEP_INDEX: [&str; 2] = ["-c", "diff.autoRefreshIndex=false"];

/// Fallback for repositories that libgit2 cannot read: a single NUL-delimited numstat.
pub(super) fn git_tracked_counts(path: &Path) -> Result<Counts> {
    let diff = |base: &str| {
        git(
            path,
            &[
                KEEP_INDEX[0],
                KEEP_INDEX[1],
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

pub(super) fn untracked_lines(root: &Path, path: &Path, repo: Option<&git2::Repository>) -> Option<u64> {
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

/// A diff as it is shown: its text, cut where it is very long, and how many lines all of it adds and
/// removes (`None` where git's text does not say, as for a merge).
#[derive(Serialize, Debug, PartialEq, Eq)]
pub struct DiffText {
    pub text: String,
    pub added: Option<u64>,
    pub removed: Option<u64>,
}

impl DiffText {
    fn new(mut text: String) -> Self {
        let (added, removed) = count_lines(&text).unzip();
        if text.len() > MAX_DIFF {
            text.truncate(text.floor_char_boundary(MAX_DIFF));
            text.push_str("\n… (diff truncated)");
        }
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
        let literal: &[&str] = if file.is_some() { &["--literal-pathspecs"] } else { &[] };
        git(&repo, &[&KEEP_INDEX, literal, args].concat())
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

#[cfg(test)]
mod tests {
    use super::super::cache::collect;
    use super::super::tests::{repo, run};
    use super::*;
    use std::fmt::Write as _;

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
        let mut text = String::new();
        for n in 0..20 {
            writeln!(text, "line {n}").unwrap();
        }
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
    fn looking_at_a_checkout_never_writes_its_index() {
        let home = tempfile::tempdir().unwrap();
        let dir = &home.path().join("project");
        std::fs::create_dir(dir).unwrap();
        run(dir, &["init", "-q"]);
        std::fs::write(dir.join("a.txt"), "one\n").unwrap();
        run(dir, &["add", "a.txt"]);
        run(dir, &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "first"]);
        // the same text with another time: what a refresh of the index would note down
        let file = std::fs::File::options().write(true).open(dir.join("a.txt")).unwrap();
        file.set_modified(std::time::SystemTime::now() - std::time::Duration::from_secs(3600)).unwrap();
        drop(file);
        let index = || std::fs::read(dir.join(".git/index")).unwrap();
        let before = index();
        let open = || git2::Repository::open(dir).unwrap();
        let head = open().head().unwrap().target().unwrap();
        assert!(super::super::native_status(&open()).unwrap().is_empty());
        assert!(index() == before, "the status");
        assert!(tracked_counts(&open()).unwrap().is_empty());
        assert!(index() == before, "the counted lines");
        assert!(files_since(&open(), head).unwrap().is_empty());
        assert!(index() == before, "the files since a commit");
        assert!(git_tracked_counts(dir).unwrap().is_empty());
        assert!(index() == before, "the lines counted by git");

        // a worktree has a base too, and an index of its own
        let tree = home.path().join("tree");
        run(dir, &["worktree", "add", "-qb", "work", tree.to_str().unwrap()]);
        let own = || std::fs::read(dir.join(".git/worktrees/tree/index")).unwrap();
        let file = std::fs::File::options().write(true).open(tree.join("a.txt")).unwrap();
        file.set_modified(std::time::SystemTime::now() - std::time::Duration::from_secs(3600)).unwrap();
        drop(file);
        let before = own();
        for what in ["working", "changed"] {
            for file in [None, Some("a.txt")] {
                // (the time alone is no change to show)
                assert_eq!(diff(dir, &crate::app::dunce(&tree), what, file).unwrap().text, "", "{what} {file:?}");
                assert!(own() == before, "the comparison: {what} {file:?}");
            }
        }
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
    fn a_long_diff_is_cut_and_counted_whole() {
        let home = tempfile::tempdir().unwrap();
        let dir = home.path();
        repo(dir);
        let padding = "x".repeat(40);
        let lines = |word: &str| {
            let mut text = String::new();
            for n in 0..7000 {
                writeln!(text, "-- {word} {n} {padding}").unwrap();
            }
            text
        };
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
}
