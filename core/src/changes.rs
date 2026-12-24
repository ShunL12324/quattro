//! A finished merge is compared with its first parent. Open branches are compared with their
//! common ancestor, including the working copy through a private, disposable git index.
use std::collections::{BTreeMap, HashSet};
use std::io::Read as _;
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};

use anyhow::{Context, Result, ensure};
use axum::body::Body;
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};

use crate::contract::*;
use crate::flow::{Error, refuse};
use crate::git;
use crate::store::{Store, Tree};

const MAX_FILES: usize = 2000;
const PATCH_BYTES: usize = 256 * 1024;

#[derive(serde::Deserialize)]
pub(crate) struct Query {
    pub post: Option<i64>,
    pub work: Option<i64>,
    pub path: Option<String>,
    pub side: Option<String>,
}

pub(crate) enum Read {
    List,
    Patch,
    Image,
}

fn image_type(path: &str) -> Option<&'static str> {
    crate::file::image_type(path).or_else(|| match path.rsplit_once('.')?.1.to_ascii_lowercase().as_str() {
        "svg" => Some("image/svg+xml"),
        "ico" => Some("image/x-icon"),
        "tif" | "tiff" => Some("image/tiff"),
        _ => None,
    })
}

fn missing() -> Error {
    refuse(Refusal::NotFound, "no such changed file or side")
}

fn gone(e: anyhow::Error) -> Error {
    refuse(Refusal::Gone, format!("the changes are no longer available: {e}"))
}

struct Range {
    dir: PathBuf,
    base: String,
    tip: String,
    live: bool,
    exclude: HashSet<String>,
}

impl Range {
    fn committed(dir: &Path, base: String, tip: String) -> Self {
        Self { dir: dir.into(), base, tip, live: false, exclude: HashSet::new() }
    }

    fn commit(dir: &Path, hash: &str) -> Result<Self> {
        let parents = git::git(dir, &["rev-list", "--parents", "-n1", hash])?;
        let base = match parents.split_whitespace().nth(1) {
            Some(parent) => parent.into(),
            None => git::git(dir, &["hash-object", "-t", "tree", "--stdin"])?,
        };
        Ok(Self::committed(dir, base, hash.into()))
    }

    fn branch(dir: &Path, branch: &str, into: &str, folder: Option<&str>) -> Result<Self> {
        let tip = git::git(dir, &["rev-parse", "--verify", &format!("refs/heads/{branch}")])?;
        let base = git::git(dir, &["merge-base", &tip, &format!("refs/heads/{into}")])?;
        let mut range = Self::committed(dir, base, tip);
        if let Some(folder) = folder.filter(|p| Path::new(p).exists()) {
            range.dir = root(Path::new(folder))?;
            range.live = true;
        }
        Ok(range)
    }

    fn covers(&self, dir: &Path, hash: &str) -> Result<bool> {
        let ancestor = |tip: &str| -> Result<bool> {
            let status =
                git::command(dir).args(["merge-base", "--is-ancestor", hash, tip]).stderr(Stdio::null()).status()?;
            match status.code() {
                Some(0) => Ok(true),
                Some(1) => Ok(false),
                _ => anyhow::bail!("missing commit {hash}"),
            }
        };
        Ok(ancestor(&self.tip)? && !ancestor(&self.base)?)
    }
}

fn root(dir: &Path) -> Result<PathBuf> {
    Ok(git::git(dir, &["rev-parse", "--show-toplevel"])?.into())
}

// Older databases only kept the branch name. Quattro's merge commits retain that name and both parents.
fn past(dir: &Path, branch: &str) -> Result<Vec<String>> {
    let prefix = format!("Merge {branch}: ");
    let log = git::git(
        dir,
        &["log", "--all", "--merges", "--reverse", "--fixed-strings", "--format=%H%x09%s", &format!("--grep={prefix}")],
    )?;
    Ok(log
        .lines()
        .filter_map(|line| line.split_once('\t'))
        .filter(|(_, s)| s.starts_with(&prefix))
        .map(|(hash, _)| hash.into())
        .collect())
}

/// What the piece changed: one merge as a rule; more, or a merge and what its branch has since, when a core ended
/// between a merge and writing it down.
fn work_ranges(dir: &Path, tree: &Tree, saved: &[String]) -> Result<Vec<Range>> {
    let mut ranges = saved.iter().map(|hash| Range::commit(dir, hash)).collect::<Result<Vec<_>>>()?;
    if ranges.is_empty() || (!tree.merged && git::has_branch(dir, &tree.branch)?) {
        ranges.push(work_range(dir, tree)?);
    }
    Ok(joined(ranges))
}

fn work_range(dir: &Path, tree: &Tree) -> Result<Range> {
    if tree.merged {
        let hashes = past(dir, &tree.branch)?;
        return Range::commit(dir, hashes.last().context("missing piece merge")?);
    }
    // A dropped piece's branch is retained even after the post branch has been put away.
    if tree.dropped && !git::has_branch(dir, &tree.into)? {
        let tip = git::git(dir, &["rev-parse", "--verify", &format!("refs/heads/{}", tree.branch)])?;
        let base = git::git(dir, &["merge-base", "HEAD", &tip])?;
        return Ok(Range::committed(dir, base, tip));
    }
    Range::branch(dir, &tree.branch, &tree.into, tree.folder.as_deref())
}

/// Consecutive contributions form a single comparison, including a moderator's edits to its own earlier files.
fn joined(mut ranges: Vec<Range>) -> Vec<Range> {
    let mut i = 0;
    while i < ranges.len() {
        if !ranges[i].live
            && let Some(j) =
                ranges.iter().position(|r| r.base == ranges[i].tip && r.base != r.tip && r.exclude.is_empty())
            && i != j
        {
            ranges[j].base = ranges[i].base.clone();
            ranges.remove(i);
            i = 0;
        } else {
            i += 1;
        }
    }
    ranges
}

fn ranges(store: &Store, q: &Query, allowed: Option<Id>) -> Result<Vec<Range>, Error> {
    let (dir, trees, whole, archives, made, dirty) = store.write(|tx| {
        let post = match (q.post, q.work) {
            (Some(post), None) => post,
            (None, Some(work)) => tx.work(work)?.ok_or_else(missing)?.post.0,
            _ => return Err(refuse(Refusal::Invalid, "give one post or work")),
        };
        let p = tx.post(post)?.ok_or_else(missing)?;
        if allowed.is_some_and(|id| id != p.project) {
            return Err(refuse(Refusal::NotAllowed, "members read their own project"));
        }
        let dir = tx.project(p.project.0)?.ok_or_else(missing)?.path;
        let trees =
            if let Some(work) = q.work { tx.tree(work)?.into_iter().collect() } else { tx.trees_in_post(post)? };
        let trees = trees
            .into_iter()
            .map(|t| Ok((tx.change_merges(post, Some(t.work))?, t)))
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok((
            PathBuf::from(dir),
            trees,
            tx.whole(post)?,
            tx.change_merges(post, None)?,
            tx.made_in_post(post)?,
            tx.dirty_start(post)?,
        ))
    })?;
    if trees.is_empty()
        && (q.work.is_some() || (whole.is_none() && archives.is_empty() && made.is_empty() && dirty.is_none()))
    {
        return Ok(vec![]);
    }
    let dir = root(&dir).map_err(gone)?;
    if q.work.is_some() {
        let its = trees.iter().map(|(saved, t)| work_ranges(&dir, t, saved)).collect::<Result<Vec<_>>>();
        return Ok(its.map_err(gone)?.into_iter().flatten().collect());
    }
    let collect = || -> Result<Vec<Range>> {
        // Only search history for older pieces or an interrupted archive write. Normally the saved
        // hashes, or the still-open post branch, take us straight to the right trees.
        let branches: HashSet<_> = trees
            .iter()
            .filter(|(saved, t)| {
                t.merged
                    && t.into.starts_with("post-")
                    && (saved.is_empty() || (whole.is_none() && archives.is_empty()))
            })
            .map(|(_, t)| &t.into)
            .collect();
        let mut older = Vec::new();
        for branch in branches {
            older.extend(past(&dir, branch)?);
        }
        older.retain(|hash| !archives.contains(hash));
        older.extend(archives);
        let archives = older;
        let whole_branch = whole.as_ref().map(|w| w.branch.clone());
        let mut ranges = archives.iter().map(|h| Range::commit(&dir, h)).collect::<Result<Vec<_>>>()?;
        if let Some(w) = whole {
            let range = Range::branch(&dir, &w.branch, &w.into, w.folder.as_deref())?;
            ranges.push(range);
        }
        // 'made' also records direct commits in the post's own branch. The whole branch already includes those.
        let mut outside = Vec::new();
        for hash in made {
            let mut covered = false;
            for range in &ranges {
                if range.covers(&dir, &hash)? {
                    covered = true;
                    break;
                }
            }
            if !covered {
                outside.push(Range::commit(&dir, &hash)?);
            }
        }
        outside.append(&mut ranges);
        let mut ranges = outside;
        for (saved, t) in trees {
            if t.dropped {
                continue;
            }
            // Merged pieces on the post branch are already in the whole. Legacy pieces went straight into the project.
            if (t.merged || !saved.is_empty())
                && (whole_branch.as_ref() == Some(&t.into) || (!archives.is_empty() && t.into.starts_with("post-")))
            {
                continue;
            }
            ranges.extend(work_ranges(&dir, &t, &saved)?);
        }
        if let Some(initial) = dirty {
            let mut range = Range::committed(&dir, git::git(&dir, &["rev-parse", "HEAD"])?, String::new());
            range.live = true;
            range.exclude = serde_json::from_str(&initial)?;
            ranges.push(range);
        }
        Ok(joined(ranges))
    };
    collect().map_err(gone)
}

struct Diff<'a> {
    range: &'a Range,
    // This index can mark untracked files intent-to-add without staging anything in the member's index.
    temp: Option<tempfile::TempDir>,
}

fn output(cmd: &mut Command) -> Result<Vec<u8>> {
    let out = cmd.output()?;
    ensure!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    Ok(out.stdout)
}

impl<'a> Diff<'a> {
    fn new(range: &'a Range, path: Option<&str>) -> Result<Self> {
        let temp = range.live.then(tempfile::tempdir).transpose()?;
        let d = Self { range, temp };
        if let Some(temp) = &d.temp {
            let index = git::git(&range.dir, &["rev-parse", "--path-format=absolute", "--git-path", "index"])?;
            if Path::new(&index).exists() {
                std::fs::copy(index, temp.path().join("index"))?;
            }
            // Only add paths that exist. An explicit path may be absent, ignored, or have existed only in the base.
            let mut ls = d.cmd();
            ls.args(["ls-files", "--others", "--exclude-standard", "-z", "--"]);
            ls.args(path);
            let new = output(&mut ls)?;
            if !new.is_empty() {
                let names = temp.path().join("paths");
                std::fs::write(&names, new)?;
                output(d.cmd().args(["add", "-N", "--pathspec-file-nul", "--pathspec-from-file"]).arg(names))?;
            }
        }
        Ok(d)
    }

    fn cmd(&self) -> Command {
        let mut cmd = git::command(&self.range.dir);
        cmd.arg("--literal-pathspecs");
        if let Some(temp) = &self.temp {
            cmd.env("GIT_INDEX_FILE", temp.path().join("index"));
        }
        cmd
    }

    fn diff(&self, flags: &[&str], path: Option<&str>) -> Command {
        let mut cmd = self.cmd();
        cmd.args(["diff", "--no-renames", "--no-ext-diff", "--no-textconv", "--no-color", "--no-relative"])
            .args(flags)
            .arg(&self.range.base);
        if !self.range.live {
            cmd.arg(&self.range.tip);
        }
        cmd.arg("--").args(path);
        cmd
    }

    fn files(&self, path: Option<&str>) -> Result<Vec<ChangedFile>> {
        let data = output(&mut self.diff(&["--raw", "--numstat", "-z"], path))?;
        let mut records = data.split(|b| *b == 0).peekable();
        let mut kinds = Vec::new();
        while records.peek().is_some_and(|r| r.starts_with(b":")) {
            let raw = records.next().context("missing status")?;
            kinds.push(match raw.last() {
                Some(b'A') => ChangeKind::Added,
                Some(b'D') => ChangeKind::Removed,
                _ => ChangeKind::Changed,
            });
            records.next().context("missing path")?;
        }
        kinds
            .into_iter()
            .zip(records)
            .map(|(kind, line)| {
                let mut parts = line.splitn(3, |b| *b == b'\t');
                let mut number = || parts.next().and_then(|n| std::str::from_utf8(n).ok()?.parse::<usize>().ok());
                let (added, removed) = (number(), number());
                let path = String::from_utf8_lossy(parts.next().context("missing numstat path")?).into_owned();
                let ty = if image_type(&path).is_some() {
                    ChangeType::Image
                } else if added.is_none() {
                    ChangeType::Binary
                } else {
                    ChangeType::Text
                };
                Ok(ChangedFile { path, kind, added: added.unwrap_or(0), removed: removed.unwrap_or(0), r#type: ty })
            })
            .collect()
    }

    fn hunks(&self, path: &str, budget: usize) -> Result<FilePatch> {
        let mut child =
            self.diff(&["--patch", "--unified=3"], Some(path)).stdout(Stdio::piped()).stderr(Stdio::null()).spawn()?;
        let mut bytes = Vec::new();
        let size = child.stdout.take().context("no git output")?.take((PATCH_BYTES + 1) as u64).read_to_end(&mut bytes);
        if bytes.len() > PATCH_BYTES || size.is_err() {
            let _ = child.kill();
        }
        let status = child.wait()?;
        size?;
        let mut cut = bytes.len() > PATCH_BYTES;
        ensure!(cut || status.success(), "git diff failed");
        let start = bytes.windows(4).position(|s| s == b"\n@@ ").map_or(bytes.len(), |n| n + 1);
        let hunks = &bytes[start..];
        cut |= hunks.len() > budget;
        let patch = String::from_utf8_lossy(&hunks[..budget.min(hunks.len())]).into_owned();
        Ok(FilePatch { patch, cut })
    }

    fn image(&self, path: &str, old: bool) -> Result<tokio::process::Command> {
        let blob = if old || !self.range.live {
            let tree = if old { &self.range.base } else { &self.range.tip };
            format!("{tree}:{path}")
        } else {
            // Read through git, including its treatment of symlinks; never open a client-supplied filesystem path.
            output(self.cmd().args(["add", "--", path]))?;
            git_output_string(self.cmd().args(["rev-parse", "--verify", &format!(":{path}")]))?
        };
        let mut cmd = tokio::process::Command::from(git::command(&self.range.dir));
        cmd.args(["cat-file", "blob", &blob]).kill_on_drop(true).stdout(Stdio::piped()).stderr(Stdio::null());
        Ok(cmd)
    }
}

fn git_output_string(cmd: &mut Command) -> Result<String> {
    Ok(String::from_utf8(output(cmd)?)?.trim_end().into())
}

/// What a member's folder has against `base`, committed or not, new files too.
pub(crate) fn working(folder: &Path, base: String) -> Result<Vec<ChangedFile>> {
    let range = Range { dir: root(folder)?, base, tip: String::new(), live: true, exclude: HashSet::new() };
    Diff::new(&range, None)?.files(None)
}

pub(crate) async fn read(
    store: std::sync::Arc<crate::core::Core>,
    allowed: Option<Id>,
    q: Query,
    read: Read,
) -> Result<Response, Error> {
    let result = tokio::task::spawn_blocking(move || prepare(&store.store, allowed, q, read))
        .await
        .map_err(|e| Error::Broken(e.into()))??;
    match result {
        Answer::List(l) => Ok(axum::Json(l).into_response()),
        Answer::Patch(p) => Ok(axum::Json(p).into_response()),
        Answer::Image(mut cmd, mime) => {
            let mut child = cmd.spawn().map_err(|e| gone(e.into()))?;
            let stdout = child.stdout.take().ok_or_else(missing)?;
            // Owning the child in the stream also stops git when the client closes the image.
            let stream = futures_util::stream::try_unfold((child, stdout), |(mut child, mut stdout)| async move {
                use tokio::io::AsyncReadExt;
                let mut buf = vec![0; 65536];
                let n = stdout.read(&mut buf).await?;
                if n == 0 {
                    if !child.wait().await?.success() {
                        return Err(std::io::Error::other("git cat-file failed"));
                    }
                    return Ok(None);
                }
                buf.truncate(n);
                Ok(Some((buf, (child, stdout))))
            });
            Ok((
                StatusCode::OK,
                [
                    (header::CONTENT_TYPE, mime),
                    (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
                    (header::CONTENT_SECURITY_POLICY, "default-src 'none'; sandbox"),
                ],
                Body::from_stream(stream),
            )
                .into_response())
        }
    }
}

pub(crate) enum Answer {
    List(ChangeList),
    Patch(FilePatch),
    Image(tokio::process::Command, &'static str),
}

pub(crate) fn prepare(store: &Store, allowed: Option<Id>, q: Query, read: Read) -> Result<Answer, Error> {
    let path = match read {
        Read::List => None,
        _ => {
            let p = q.path.as_deref().ok_or_else(missing)?;
            if p.is_empty()
                || p.contains('\0')
                || Path::new(p).components().any(|c| !matches!(c, Component::Normal(_)))
                || p.split('/').any(|s| s.is_empty() || s == "." || s == ".." || s.eq_ignore_ascii_case(".git"))
                || (cfg!(windows) && p.contains(['\\', ':']))
            {
                return Err(refuse(Refusal::Invalid, "give a repository-relative file path"));
            }
            Some(p)
        }
    };
    let old = match (&read, q.side.as_deref()) {
        (Read::Image, Some("old")) => true,
        (Read::Image, Some("new")) => false,
        (Read::Image, _) => return Err(refuse(Refusal::Invalid, "give old or new")),
        _ => false,
    };
    let mut files = BTreeMap::<String, ChangedFile>::new();
    let mut patch = FilePatch { patch: String::new(), cut: false };
    let mut image = None;
    for range in &ranges(store, &q, allowed)? {
        if path.is_some_and(|p| range.exclude.contains(p)) {
            continue;
        }
        let diff = Diff::new(range, path).map_err(gone)?;
        for f in diff.files(path).map_err(gone)? {
            if path.is_some_and(|p| p != f.path) || range.exclude.contains(&f.path) {
                continue;
            }
            let first = !files.contains_key(&f.path);
            if matches!(read, Read::Patch) && !patch.cut && f.r#type == ChangeType::Text {
                let h = diff.hunks(&f.path, PATCH_BYTES.saturating_sub(patch.patch.len())).map_err(gone)?;
                patch.patch.push_str(&h.patch);
                patch.cut = h.cut;
            }
            if matches!(read, Read::Image) && (!old || first) {
                image = match (f.kind, old, image_type(&f.path)) {
                    (ChangeKind::Added, true, _) | (ChangeKind::Removed, false, _) | (_, _, None) => None,
                    (_, _, Some(mime)) => Some(Answer::Image(diff.image(&f.path, old).map_err(gone)?, mime)),
                };
            }
            files
                .entry(f.path.clone())
                .and_modify(|entry| {
                    entry.added += f.added;
                    entry.removed += f.removed;
                    entry.r#type = f.r#type;
                    if f.kind == ChangeKind::Removed {
                        entry.kind = f.kind;
                    } else if entry.kind == ChangeKind::Removed {
                        entry.kind = ChangeKind::Changed;
                    }
                })
                .or_insert(f);
        }
    }
    match read {
        Read::List => {
            Ok(Answer::List(ChangeList { total: files.len(), files: files.into_values().take(MAX_FILES).collect() }))
        }
        Read::Patch if !files.is_empty() => Ok(Answer::Patch(patch)),
        Read::Patch => Err(missing()),
        Read::Image => image.ok_or_else(missing),
    }
}
