//! The group's folder as the side panel's file tree: one level at a time (a folder's entries are
//! read when it is opened) and a file's text for preview. Read-only, and only inside the folder.

use std::path::{Component, Path, PathBuf};

use anyhow::{Context, Result};
use serde::Serialize;
use serde_json::json;

use crate::coded::coded;

/// A file's text is shown up to this size (larger ones are only named).
const MAX_PREVIEW: u64 = 512 * 1024;

#[derive(Serialize, Debug, PartialEq)]
pub struct Entry {
    pub name: String,
    /// Relative to the group's folder, with `/`.
    pub path: String,
    pub dir: bool,
    /// Bytes (files only).
    pub size: Option<u64>,
}

#[derive(Serialize)]
pub struct Preview {
    pub path: String,
    pub size: u64,
    /// `None` when the file is too large or not text.
    pub text: Option<String>,
}

fn outside() -> anyhow::Error {
    coded("path_outside", json!({}), "not a path inside the group's folder")
}

/// `rel` inside `root`: refuses absolute paths, `..`, and links that lead out of the folder.
fn inside(root: &Path, rel: &str) -> Result<PathBuf> {
    let rel = Path::new(rel.trim_start_matches(['/', '\\']));
    if rel.components().any(|c| !matches!(c, Component::Normal(_) | Component::CurDir)) {
        return Err(outside());
    }
    let root = root.canonicalize().map_err(|_| {
        let shown = root.display().to_string();
        coded("folder_missing", json!({ "path": shown }), format!("the group's folder {shown} is missing"))
    })?;
    let path =
        root.join(rel).canonicalize().map_err(|_| coded("file_not_found", json!({}), "no such file or folder"))?;
    if !path.starts_with(&root) {
        return Err(outside());
    }
    Ok(path)
}

fn rel_of(root: &Path, path: &Path) -> String {
    let root = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    path.strip_prefix(&root).unwrap_or(path).to_string_lossy().replace('\\', "/")
}

/// The entries of a folder: folders first, then files, each by name. `.git` is left out (it is
/// git's own bookkeeping, shown in the 改动 tab instead).
pub fn list(root: &Path, rel: &str) -> Result<Vec<Entry>> {
    let dir = inside(root, rel)?;
    let mut out: Vec<Entry> = std::fs::read_dir(&dir)
        .with_context(|| format!("reading {}", dir.display()))?
        .flatten()
        .filter(|e| e.file_name() != ".git")
        .map(|e| {
            let meta = e.metadata().ok();
            let dir = meta.as_ref().is_some_and(|m| m.is_dir());
            Entry {
                name: e.file_name().to_string_lossy().into_owned(),
                path: rel_of(root, &e.path()),
                dir,
                size: if dir { None } else { meta.map(|m| m.len()) },
            }
        })
        .collect();
    out.sort_by(|a, b| b.dir.cmp(&a.dir).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    Ok(out)
}

/// A file's bytes are sent up to this size (`/file?raw=1`).
pub const MAX_RAW: u64 = 64 << 20;

/// A file's bytes, as they are (the same checks as the preview), up to `cap`.
pub fn bytes(root: &Path, rel: &str, cap: u64) -> Result<(PathBuf, Vec<u8>)> {
    let path = inside(root, rel)?;
    let meta = std::fs::metadata(&path)?;
    if meta.is_dir() {
        return Err(coded("is_folder", json!({}), "that is a folder"));
    }
    if meta.len() > cap {
        let mb = cap >> 20;
        return Err(coded("file_too_large", json!({ "mb": mb }), format!("the file is larger than {mb} MB")));
    }
    let bytes = std::fs::read(&path)?;
    Ok((path, bytes))
}

/// A file's text for preview.
pub fn read(root: &Path, rel: &str) -> Result<Preview> {
    let path = inside(root, rel)?;
    let meta = std::fs::metadata(&path)?;
    if meta.is_dir() {
        return Err(coded("is_folder", json!({}), "that is a folder"));
    }
    let text = if meta.len() <= MAX_PREVIEW {
        std::fs::read(&path).ok().and_then(|b| String::from_utf8(b).ok()).filter(|t| !t.contains('\0'))
    } else {
        None
    };
    Ok(Preview { path: rel_of(root, &path), size: meta.len(), text })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn raw_bytes_inside_the_folder_and_capped() {
        let root = std::env::temp_dir().join(format!("quattro-raw-{}", std::process::id()));
        std::fs::create_dir_all(root.join("sub")).unwrap();
        std::fs::write(root.join("sub/a.bin"), [0u8, 1, 2, 255]).unwrap();
        let (path, b) = bytes(&root, "sub/a.bin", MAX_RAW).unwrap();
        assert_eq!(b, vec![0u8, 1, 2, 255]);
        assert!(path.ends_with("a.bin"));
        assert!(bytes(&root, "sub/a.bin", 3).is_err());
        for bad in ["../x", "sub/../../x", "sub"] {
            assert!(bytes(&root, bad, MAX_RAW).is_err(), "{bad}");
        }
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn the_tree_stays_inside_the_folder() {
        let root = std::env::temp_dir().join(format!("quattro-files-test-{}", std::process::id()));
        std::fs::create_dir_all(root.join("src/deep")).unwrap();
        std::fs::create_dir_all(root.join(".git")).unwrap();
        std::fs::write(root.join("README.md"), "# hi\n").unwrap();
        std::fs::write(root.join("src/main.rs"), "fn main() {}\n").unwrap();
        std::fs::write(root.join("blob.bin"), [0u8, 1, 2]).unwrap();

        let top = list(&root, "").unwrap();
        let names: Vec<&str> = top.iter().map(|e| e.name.as_str()).collect();
        assert_eq!(names, ["src", "blob.bin", "README.md"]); // folders first, .git left out
        let src = list(&root, "src").unwrap();
        assert_eq!(src.iter().map(|e| e.path.as_str()).collect::<Vec<_>>(), ["src/deep", "src/main.rs"]);

        assert_eq!(read(&root, "src/main.rs").unwrap().text.as_deref(), Some("fn main() {}\n"));
        assert_eq!(read(&root, "blob.bin").unwrap().text, None);
        assert!(read(&root, "../outside.txt").is_err());
        assert!(list(&root, "src/../..").is_err());
        let _ = std::fs::remove_dir_all(root);
    }
}
