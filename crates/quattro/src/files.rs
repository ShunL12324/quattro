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

#[derive(Serialize, Debug)]
pub struct Preview {
    pub path: String,
    pub size: u64,
    /// `None` when the file is too large or not text.
    pub text: Option<String>,
}

fn outside() -> anyhow::Error {
    coded("path_outside", json!({}), "not a path inside the project's folder")
}

fn clean_rel(rel: &str) -> Result<(PathBuf, String)> {
    let rel = Path::new(rel.trim_start_matches(['/', '\\']));
    let mut clean = PathBuf::new();
    let mut shown = Vec::new();
    for c in rel.components() {
        match c {
            Component::Normal(part) => {
                clean.push(part);
                shown.push(part.to_string_lossy().into_owned());
            }
            Component::CurDir => {}
            _ => return Err(outside()),
        }
    }
    Ok((clean, shown.join("/")))
}

fn canon_root(root: &Path) -> Result<PathBuf> {
    root.canonicalize().map_err(|_| {
        let shown = root.display().to_string();
        coded("folder_missing", json!({ "path": shown }), format!("the project's folder {shown} is missing"))
    })
}

fn resolve_inside(canon_root: &Path, candidate: &Path) -> Result<PathBuf> {
    let path = candidate.canonicalize().map_err(|_| coded("file_not_found", json!({}), "no such file or folder"))?;
    if !path.starts_with(canon_root) {
        return Err(outside());
    }
    Ok(path)
}

/// `rel` inside `root`: refuses absolute paths, `..`, and links that lead out of the folder.
pub fn inside(root: &Path, rel: &str) -> Result<PathBuf> {
    let (clean, _) = clean_rel(rel)?;
    let root = canon_root(root)?;
    resolve_inside(&root, &root.join(clean))
}

fn is_link(e: &std::fs::DirEntry, meta: Option<&std::fs::Metadata>) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        let _ = e;
        // `FILE_ATTRIBUTE_REPARSE_POINT` covers symlinks and directory junctions.
        meta.is_some_and(|m| m.file_attributes() & 0x400 != 0)
    }
    #[cfg(not(windows))]
    {
        let _ = meta;
        e.file_type().is_ok_and(|t| t.is_symlink())
    }
}

/// The entries of a folder: folders first, then files, each by name. `.git` is left out (it is
/// git's own bookkeeping, shown in the 改动 tab instead).
pub fn list(root: &Path, rel: &str) -> Result<Vec<Entry>> {
    let (clean, base) = clean_rel(rel)?;
    let root = canon_root(root)?;
    let dir = resolve_inside(&root, &root.join(clean))?;
    let mut out: Vec<Entry> = std::fs::read_dir(&dir)
        .with_context(|| format!("reading {}", dir.display()))?
        .flatten()
        .filter(|e| e.file_name() != ".git")
        .map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            let path = if base.is_empty() { name.clone() } else { format!("{base}/{name}") };
            let meta = e.metadata().ok();
            let (is_dir, size) = if is_link(&e, meta.as_ref()) {
                match resolve_inside(&root, &e.path()).ok().and_then(|p| std::fs::metadata(p).ok()) {
                    Some(m) if m.is_dir() => (true, None),
                    Some(m) => (false, Some(m.len())),
                    None => (false, None),
                }
            } else {
                let is_dir = meta.as_ref().is_some_and(|m| m.is_dir());
                (is_dir, if is_dir { None } else { meta.map(|m| m.len()) })
            };
            Entry { name, path, dir: is_dir, size }
        })
        .collect();
    out.sort_by(|a, b| b.dir.cmp(&a.dir).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    Ok(out)
}

/// A file's text for preview.
pub fn read(root: &Path, rel: &str) -> Result<Preview> {
    let (clean, shown) = clean_rel(rel)?;
    let root = canon_root(root)?;
    let path = resolve_inside(&root, &root.join(clean))?;
    let meta = std::fs::metadata(&path)?;
    if meta.is_dir() {
        return Err(coded("is_folder", json!({}), "that is a folder"));
    }
    let text = if meta.len() <= MAX_PREVIEW {
        std::fs::read(&path).ok().and_then(|b| String::from_utf8(b).ok()).filter(|t| !t.contains('\0'))
    } else {
        None
    };
    Ok(Preview { path: shown, size: meta.len(), text })
}

#[cfg(test)]
mod tests {
    use super::*;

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

    fn link_dir(target: &Path, link: &Path) {
        #[cfg(unix)]
        std::os::unix::fs::symlink(target, link).unwrap();
        #[cfg(windows)]
        {
            match std::os::windows::fs::symlink_dir(target, link) {
                Ok(()) => {}
                // Unprivileged Windows without Developer Mode: fall back to a directory junction.
                Err(e) if e.raw_os_error() == Some(1314) => {
                    use std::os::windows::process::CommandExt;
                    let out = std::process::Command::new("cmd")
                        .creation_flags(0x0800_0000)
                        .args(["/c", "mklink", "/J", link.to_str().unwrap(), target.to_str().unwrap()])
                        .output()
                        .unwrap();
                    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
                }
                Err(e) => panic!("creating directory link: {e}"),
            }
        }
    }

    #[test]
    fn linked_folders_open_under_their_tree_path_and_stay_inside() {
        let base = std::env::temp_dir().join(format!("quattro-files-links-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let root = base.join("project");
        let outside = base.join("outside");
        std::fs::create_dir_all(root.join("src/deep")).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(root.join("src/main.rs"), "fn main() {}\n").unwrap();
        std::fs::write(root.join("src/deep/leaf.rs"), "// leaf\n").unwrap();
        std::fs::write(outside.join("secret.txt"), "secret\n").unwrap();

        link_dir(&root.join("src"), &root.join("shortcut"));
        link_dir(&outside, &root.join("escape"));

        let top = list(&root, "").unwrap();
        assert_eq!(
            top,
            [
                Entry { name: "shortcut".into(), path: "shortcut".into(), dir: true, size: None },
                Entry { name: "src".into(), path: "src".into(), dir: true, size: None },
                Entry { name: "escape".into(), path: "escape".into(), dir: false, size: None },
            ]
        );

        let opened = list(&root, "shortcut").unwrap();
        assert_eq!(
            opened.iter().map(|e| (e.path.as_str(), e.dir)).collect::<Vec<_>>(),
            [("shortcut/deep", true), ("shortcut/main.rs", false),]
        );
        let nested = list(&root, "shortcut/deep").unwrap();
        assert_eq!(nested.iter().map(|e| e.path.as_str()).collect::<Vec<_>>(), ["shortcut/deep/leaf.rs"]);

        let preview = read(&root, "shortcut/main.rs").unwrap();
        assert_eq!(preview.path, "shortcut/main.rs");
        assert_eq!(preview.text.as_deref(), Some("fn main() {}\n"));

        let code = |e: anyhow::Error| e.downcast_ref::<crate::coded::Coded>().map(|c| c.code);
        assert_eq!(code(read(&root, "shortcut").unwrap_err()), Some("is_folder"));
        assert_eq!(code(list(&root, "escape").unwrap_err()), Some("path_outside"));
        assert_eq!(code(read(&root, "escape").unwrap_err()), Some("path_outside"));

        let _ = std::fs::remove_dir_all(&base);
    }
}
