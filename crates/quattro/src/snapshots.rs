//! What each turn changed in the group's directory, for any project (git or not): a manifest of
//! every file (size, modification time, content hash) before and after the turn; the difference
//! is the turn's file list. Small text files are kept as content blobs so a change can be shown
//! as a diff. Stored under `<home>/snapshots/<group>/`; nothing is written into the project.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};

/// Directories a turn's record skips (version control, dependencies, build output, caches).
const SKIP: &[&str] = &[
    ".git",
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
    ".quattro",
    ".worktrees",
];
/// Above this many files the turn record is skipped (the git view covers big repositories).
const MAX_FILES: usize = 20_000;
/// Files kept as blobs (diffable): text, at most this size …
const MAX_BLOB: u64 = 512 * 1024;
/// … while the group's blob store stays under this size.
const MAX_STORE: u64 = 200 * 1024 * 1024;

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
pub struct Entry {
    pub len: u64,
    pub mtime: u128,
    /// Content hash (hex) when the file is kept as a blob.
    pub blob: Option<u64>,
}

pub type Manifest = BTreeMap<String, Entry>;

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct FileChange {
    pub path: String,
    /// A added · M modified · D deleted
    pub status: String,
    pub before: Option<u64>,
    pub after: Option<u64>,
}

pub struct Store {
    dir: PathBuf,
}

fn fnv(bytes: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in bytes {
        h ^= *b as u64;
        h = h.wrapping_mul(0x0100_0000_01b3);
    }
    h
}

fn is_text(bytes: &[u8]) -> bool {
    !bytes.iter().take(8000).any(|b| *b == 0) && std::str::from_utf8(bytes).is_ok()
}

impl Store {
    pub fn new(home: &Path, group_id: i64) -> Self {
        Self { dir: home.join("snapshots").join(group_id.to_string()) }
    }

    fn blob_path(&self, h: u64) -> PathBuf {
        self.dir.join("blobs").join(format!("{h:016x}"))
    }

    fn last_path(&self) -> PathBuf {
        self.dir.join("last.json")
    }

    fn store_size(&self) -> u64 {
        std::fs::read_dir(self.dir.join("blobs"))
            .map(|d| d.flatten().filter_map(|e| e.metadata().ok()).map(|m| m.len()).sum())
            .unwrap_or(0)
    }

    pub fn blob(&self, h: u64) -> Option<String> {
        std::fs::read_to_string(self.blob_path(h)).ok()
    }

    /// The directory's manifest now. Files that changed since the previous snapshot are read,
    /// hashed and (if small text) kept; unchanged ones reuse the previous entry.
    pub fn snapshot(&self, root: &Path) -> Result<Option<Manifest>> {
        static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
        let _one_at_a_time = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let mut files = vec![];
        if !walk(root, root, &mut files) {
            return Ok(None); // too many files to record per turn
        }
        let last: Manifest =
            std::fs::read(self.last_path()).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        std::fs::create_dir_all(self.dir.join("blobs"))?;
        let mut budget = MAX_STORE.saturating_sub(self.store_size());
        let mut out = Manifest::new();
        for (rel, len, mtime) in files {
            let prev = last.get(&rel).copied();
            let entry = match prev {
                Some(p) if p.len == len && p.mtime == mtime => p,
                _ => {
                    let mut blob = None;
                    if len <= MAX_BLOB
                        && let Ok(bytes) = std::fs::read(root.join(&rel))
                        && is_text(&bytes)
                    {
                        let h = fnv(&bytes);
                        let path = self.blob_path(h);
                        if path.exists() {
                            blob = Some(h);
                        } else if (bytes.len() as u64) <= budget {
                            std::fs::write(&path, &bytes)?;
                            budget -= bytes.len() as u64;
                            blob = Some(h);
                        }
                    }
                    Entry { len, mtime, blob }
                }
            };
            out.insert(rel, entry);
        }
        std::fs::write(self.last_path(), serde_json::to_vec(&out)?)?;
        Ok(Some(out))
    }
}

/// Collects (relative path, size, mtime) of every file; false when there are too many.
fn walk(root: &Path, dir: &Path, out: &mut Vec<(String, u64, u128)>) -> bool {
    let Ok(entries) = std::fs::read_dir(dir) else { return true };
    for e in entries.flatten() {
        let name = e.file_name();
        if SKIP.contains(&name.to_string_lossy().as_ref()) {
            continue;
        }
        let Ok(meta) = e.metadata() else { continue };
        if meta.is_dir() {
            if !walk(root, &e.path(), out) {
                return false;
            }
        } else if meta.is_file() {
            if out.len() >= MAX_FILES {
                return false;
            }
            let rel = e.path().strip_prefix(root).map(|p| p.to_string_lossy().replace('\\', "/")).unwrap_or_default();
            let mtime =
                meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_nanos()).unwrap_or(0);
            out.push((rel, meta.len(), mtime));
        }
    }
    true
}

/// What changed between two manifests.
pub fn compare(before: &Manifest, after: &Manifest) -> Vec<FileChange> {
    let mut out = vec![];
    for (path, a) in after {
        match before.get(path) {
            None => out.push(FileChange { path: path.clone(), status: "A".into(), before: None, after: a.blob }),
            Some(b) if b.len != a.len || b.blob != a.blob || (b.blob.is_none() && b.mtime != a.mtime) => {
                out.push(FileChange { path: path.clone(), status: "M".into(), before: b.blob, after: a.blob })
            }
            _ => {}
        }
    }
    for (path, b) in before {
        if !after.contains_key(path) {
            out.push(FileChange { path: path.clone(), status: "D".into(), before: b.blob, after: None });
        }
    }
    out
}

/// A unified diff of one recorded change (empty text when the content was not kept).
pub fn diff(store: &Store, change: &FileChange) -> Result<Option<String>> {
    let read = |h: Option<u64>| -> Option<String> {
        match h {
            None => Some(String::new()),
            Some(h) => store.blob(h),
        }
    };
    let (Some(old), Some(new)) = (
        if change.status == "A" { Some(String::new()) } else { read(change.before) },
        if change.status == "D" { Some(String::new()) } else { read(change.after) },
    ) else {
        return Ok(None);
    };
    if (change.status != "A" && change.before.is_none()) || (change.status != "D" && change.after.is_none()) {
        return Ok(None); // too large or not text: listed, but no diff
    }
    let text = similar::TextDiff::from_lines(&old, &new)
        .unified_diff()
        .context_radius(3)
        .header(&format!("a/{}", change.path), &format!("b/{}", change.path))
        .to_string();
    Ok(Some(text))
}

/// The recorded changes of a run (`<run dir>/changes.json`), if any.
pub fn load(run_dir: &Path) -> Vec<FileChange> {
    std::fs::read(run_dir.join("changes.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

pub fn save(run_dir: &Path, changes: &[FileChange]) -> Result<()> {
    std::fs::write(run_dir.join("changes.json"), serde_json::to_vec(changes)?).context("writing changes.json")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_turn_records_added_modified_and_deleted_files_with_diffs() {
        let base = std::env::temp_dir().join(format!("quattro-snap-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let proj = base.join("proj");
        std::fs::create_dir_all(proj.join("node_modules")).unwrap();
        std::fs::write(proj.join("a.txt"), "one\ntwo\n").unwrap();
        std::fs::write(proj.join("gone.txt"), "bye\n").unwrap();
        std::fs::write(proj.join("node_modules/x.js"), "ignored").unwrap();
        let store = Store::new(&base.join("home"), 1);
        let before = store.snapshot(&proj).unwrap().unwrap();
        assert!(!before.contains_key("node_modules/x.js"));
        // the turn
        std::thread::sleep(std::time::Duration::from_millis(20));
        std::fs::write(proj.join("a.txt"), "one\nTWO\n").unwrap();
        std::fs::remove_file(proj.join("gone.txt")).unwrap();
        std::fs::create_dir_all(proj.join("src")).unwrap();
        std::fs::write(proj.join("src/new.txt"), "hi\n").unwrap();
        let after = store.snapshot(&proj).unwrap().unwrap();
        let mut ch = compare(&before, &after);
        ch.sort_by(|a, b| a.path.cmp(&b.path));
        let got: Vec<(&str, &str)> = ch.iter().map(|c| (c.path.as_str(), c.status.as_str())).collect();
        assert_eq!(got, vec![("a.txt", "M"), ("gone.txt", "D"), ("src/new.txt", "A")]);
        let d = diff(&store, &ch[0]).unwrap().unwrap();
        assert!(d.contains("-two") && d.contains("+TWO"), "{d}");
        let d = diff(&store, &ch[2]).unwrap().unwrap();
        assert!(d.contains("+hi"), "{d}");
        let _ = std::fs::remove_dir_all(&base);
    }
}
