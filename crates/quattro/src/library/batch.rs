//! Many documents of the library moved or deleted in one step, and that step taken back.

use std::collections::HashSet;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use crate::coded::coded;
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::json;

use super::{clean, exact_path, is_markdown, normalize, resolve_existing, resolve_history, version_path, versions_dir};

#[derive(Deserialize, Serialize)]
pub struct Batch {
    pub ops: Vec<Op>,
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum Op {
    Move {
        from: String,
        to: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        expected: Option<String>,
    },
    Remove {
        name: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        expected: Option<String>,
    },
    Recover {
        name: String,
        version: String,
    },
}

// Live documents and their history share the library filesystem. Plan all file renames
// before touching either. Never overwrite a destination, even if it appeared after planning.
struct Rename {
    from: PathBuf,
    to: PathBuf,
}

fn label(root: &Path, path: &Path) -> String {
    path.strip_prefix(root).unwrap_or(path).to_string_lossy().replace(std::path::MAIN_SEPARATOR, "/")
}

fn destination_exists(name: &str) -> anyhow::Error {
    coded("library_destination_exists", json!({ "name": name }), format!("destination already exists: {name}"))
}

fn checked_path(root: &Path, path: &Path) -> Result<()> {
    path.strip_prefix(root)?;
    for current in path.ancestors().take_while(|p| p.starts_with(root)) {
        let meta = match fs::symlink_metadata(current) {
            Ok(m) => m,
            Err(e) if e.kind() == ErrorKind::NotFound => continue,
            Err(e) => return Err(e.into()),
        };
        #[cfg(windows)]
        let link = std::os::windows::fs::MetadataExt::file_attributes(&meta) & 0x400 != 0;
        #[cfg(not(windows))]
        let link = meta.is_symlink();
        if link {
            let name = label(root, current);
            return Err(coded(
                "library_batch_link",
                json!({ "name": name }),
                format!("library path contains a link: {name}"),
            ));
        }
    }
    Ok(())
}

fn revision(path: &Path, name: &str, expected: Option<&str>) -> Result<String> {
    let meta = fs::metadata(path).map_err(|e| match e.kind() {
        ErrorKind::NotFound => super::not_found(name),
        _ => e.into(),
    })?;
    ensure!(meta.is_file(), coded("library_not_document", json!({ "name": name }), format!("not a document: {name}")));
    let stamp = |time: std::io::Result<std::time::SystemTime>| {
        time.ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |t| t.as_nanos())
    };
    let key = format!("{}-{}-{}", meta.len(), stamp(meta.modified()), stamp(meta.created()));
    ensure!(
        expected.is_none_or(|e| e == key),
        coded("library_batch_stale", json!({ "name": name }), format!("document changed since this operation: {name}"))
    );
    Ok(key)
}

fn case_only_rename(a: &Path, b: &Path) -> bool {
    a != b && a.canonicalize().ok().zip(b.canonicalize().ok()).is_some_and(|(a, b)| a == b)
}

fn rename(from: &Path, to: &Path) -> Result<()> {
    if case_only_rename(from, to) {
        return Ok(fs::rename(from, to)?);
    }
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Storage::FileSystem::MoveFileExW;
        let wide = |path: &Path| -> Result<Vec<u16>> {
            let parent = path.parent().context("missing directory")?.canonicalize()?;
            let absolute = parent.join(path.file_name().context("missing name")?);
            Ok(absolute.as_os_str().encode_wide().chain([0]).collect())
        };
        let (from, to) = (wide(from)?, wide(to)?);
        // SAFETY: both buffers are NUL-terminated and live through the call. Zero flags
        // preserves file attributes and refuses to overwrite any existing destination.
        #[expect(unsafe_code, reason = "MoveFileExW can preserve attributes without replacing the destination")]
        let moved = unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), 0) };
        if moved == 0 {
            return Err(std::io::Error::last_os_error().into());
        }
    }
    #[cfg(not(windows))]
    {
        let mut path = tempfile::TempPath::try_from_path(from)?;
        path.disable_cleanup(true); // A failed move must leave the original intact.
        path.persist_noclobber(to).map_err(|e| e.error)?;
    }
    Ok(())
}

fn history_files(dir: &Path) -> Result<Vec<PathBuf>> {
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(vec![]),
        Err(e) => return Err(e.into()),
    };
    let mut files = vec![];
    for entry in entries {
        let entry = entry?;
        // A child directory can hold a different, previously removed document's versions.
        if !entry.file_type()?.is_dir() {
            files.push(entry.path());
        }
    }
    Ok(files)
}

pub fn apply(root: &Path, batch: Batch) -> Result<Batch> {
    ensure!(!batch.ops.is_empty(), coded("library_selection_empty", json!({}), "no documents selected"));
    let mut renames = Vec::new();
    let mut undo = Vec::new();
    for op in batch.ops {
        match op {
            Op::Move { from, to, expected } => {
                plan_move(root, &from, &to, expected.as_deref(), &mut renames, &mut undo)?;
            }
            Op::Remove { name, expected } => {
                plan_remove(root, &name, expected.as_deref(), &mut renames, &mut undo)?;
            }
            Op::Recover { name, version } => {
                plan_recover(root, &name, &version, &mut renames, &mut undo)?;
            }
        }
    }
    verify_renames(root, &renames)?;
    execute_renames(root, &renames)?;
    prune_empty_parents(root, &renames);
    undo.reverse();
    Ok(Batch { ops: undo })
}

fn plan_move(
    root: &Path,
    from: &str,
    to: &str,
    expected: Option<&str>,
    renames: &mut Vec<Rename>,
    undo: &mut Vec<Op>,
) -> Result<()> {
    let (from, src) = resolve_existing(root, from)?;
    let to = if is_markdown(&from) { normalize(to)? } else { clean(to)? };
    ensure!(
        from != to,
        coded("library_same_name", json!({ "name": to }), format!("document already has that name: {to}"))
    );
    let dst = exact_path(root, &to)?;
    checked_path(root, &src)?;
    let key = revision(&src, &from, expected)?;
    checked_path(root, &dst)?;
    ensure!(!dst.try_exists()? || case_only_rename(&src, &dst), destination_exists(&to));
    let (old, new) = (versions_dir(root, &from), versions_dir(root, &to));
    checked_path(root, &old)?;
    checked_path(root, &new)?;
    if !case_only_rename(&old, &new) {
        ensure!(
            history_files(&new)?.is_empty(),
            coded(
                "library_history_exists",
                json!({ "name": to }),
                format!("the name already has version history: {to}")
            )
        );
        for src in history_files(&old)? {
            let dst = new.join(src.file_name().context("missing version name")?);
            renames.push(Rename { from: src, to: dst });
        }
    }
    renames.push(Rename { from: src, to: dst });
    undo.push(Op::Move { from: to, to: from, expected: Some(key) });
    Ok(())
}

fn plan_remove(
    root: &Path,
    name: &str,
    expected: Option<&str>,
    renames: &mut Vec<Rename>,
    undo: &mut Vec<Op>,
) -> Result<()> {
    let (name, src) = resolve_existing(root, name)?;
    checked_path(root, &src)?;
    revision(&src, &name, expected)?;
    checked_path(root, &versions_dir(root, &name))?;
    let archived = version_path(root, &name);
    let version = archived.file_name().context("missing version name")?.to_string_lossy().into_owned();
    renames.push(Rename { from: src, to: archived });
    undo.push(Op::Recover { name, version });
    Ok(())
}

fn plan_recover(root: &Path, name: &str, version: &str, renames: &mut Vec<Rename>, undo: &mut Vec<Op>) -> Result<()> {
    let name = resolve_history(root, name)?;
    ensure!(
        !version.is_empty()
            && !version.starts_with('.')
            && !version.contains(['/', '\\', ':'])
            && Path::new(version).file_name() == Some(version.as_ref()),
        coded("library_invalid_version", json!({ "name": name }), format!("invalid version for {name}"))
    );
    let archived = versions_dir(root, &name).join(version);
    checked_path(root, &archived)?;
    ensure!(
        archived.try_exists()?,
        coded("library_version_missing", json!({ "name": name }), format!("the saved version of {name} is missing"))
    );
    let key = revision(&archived, &name, None)?;
    renames.push(Rename { from: archived, to: exact_path(root, &name)? });
    undo.push(Op::Remove { name, expected: Some(key) });
    Ok(())
}

fn verify_renames(root: &Path, renames: &[Rename]) -> Result<()> {
    let mut sources = HashSet::new();
    let mut targets = HashSet::new();
    for r in renames {
        checked_path(root, &r.from)?;
        checked_path(root, &r.to)?;
        ensure!(r.from.is_file(), super::not_found(&label(root, &r.from)));
        ensure!(
            sources.insert(&r.from) && targets.insert(&r.to),
            coded("library_selection_duplicate", json!({}), "duplicate source or destination in selection")
        );
        ensure!(!r.to.try_exists()? || case_only_rename(&r.from, &r.to), destination_exists(&label(root, &r.to)));
    }
    Ok(())
}

fn execute_renames(root: &Path, renames: &[Rename]) -> Result<()> {
    for (i, r) in renames.iter().enumerate() {
        let dest = r.to.parent().context("missing destination directory")?;
        if let Err(e) = fs::create_dir_all(dest).map_err(anyhow::Error::from).and_then(|()| rename(&r.from, &r.to)) {
            for prior in renames[..i].iter().rev() {
                rename(&prior.to, &prior.from).map_err(|rollback| {
                    coded(
                        "library_rollback_failed",
                        json!({}),
                        format!("could not roll back {}: {rollback:#}; original error: {e:#}", prior.from.display()),
                    )
                })?;
            }
            if e.downcast_ref::<std::io::Error>().is_some_and(|e| e.kind() == ErrorKind::AlreadyExists) {
                return Err(destination_exists(&label(root, &r.to)));
            }
            return Err(e.context(format!("moving {}", r.from.display())));
        }
    }
    Ok(())
}

fn prune_empty_parents(root: &Path, renames: &[Rename]) {
    for r in renames {
        let mut parent = r.from.parent();
        while let Some(dir) = parent.filter(|p| *p != root) {
            if fs::remove_dir(dir).is_err() {
                break;
            }
            parent = dir.parent();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    fn batch(ops: Value) -> Batch {
        serde_json::from_value(json!({"ops":ops})).unwrap()
    }

    #[test]
    fn batch_move_and_remove_undo_keep_exact_bytes_and_versions() {
        let home = tempfile::tempdir().unwrap();
        let root = home.path();
        fs::write(root.join("a.md"), b"# manually added\r\n").unwrap();
        fs::write(root.join("b.bin"), [0, 1, 2]).unwrap();
        let versions = versions_dir(root, "a.md");
        fs::create_dir_all(versions.join("child.md")).unwrap();
        fs::write(versions.join("v1.md"), b"old").unwrap();
        fs::write(versions.join("child.md/v2.md"), b"unrelated history").unwrap();
        let undo = apply(
            root,
            batch(json!([
                {"op":"move","from":"a","to":"folder/renamed"},
                {"op":"remove","name":"b.bin"}
            ])),
        )
        .unwrap();
        assert!(!root.join("a.md").exists() && !root.join("b.bin").exists());
        assert_eq!(fs::read(root.join(".versions/folder/renamed.md/v1.md")).unwrap(), b"old");
        assert_eq!(fs::read(versions.join("child.md/v2.md")).unwrap(), b"unrelated history");
        let redo = apply(root, undo).unwrap();
        assert_eq!(fs::read(root.join("a.md")).unwrap(), b"# manually added\r\n");
        assert_eq!(fs::read(root.join("b.bin")).unwrap(), [0, 1, 2]);
        assert_eq!(fs::read(versions.join("v1.md")).unwrap(), b"old");
        assert!(!root.join("folder").exists());
        apply(root, redo).unwrap();
    }

    #[test]
    fn collisions_edits_and_invalid_names_do_not_change_the_selection() {
        let home = tempfile::tempdir().unwrap();
        let root = home.path();
        fs::write(root.join("a.md"), "source").unwrap();
        fs::write(root.join("b.md"), "second").unwrap();
        for to in ["b", "../outside", "other", "other.md/child"] {
            let undo = apply(
                root,
                batch(json!([
                    {"op":"move","from":"a","to":"other"},
                    {"op":"move","from":"b","to":to}
                ])),
            );
            assert!(undo.is_err());
            assert_eq!(fs::read(root.join("a.md")).unwrap(), b"source");
            assert!(!root.join("other.md").exists());
        }
        let undo = apply(root, batch(json!([{"op":"move","from":"a","to":"other"}]))).unwrap();
        fs::write(root.join("other.md"), "replacement").unwrap();
        assert!(apply(root, undo).is_err());
        let undo = apply(root, batch(json!([{"op":"remove","name":"b"}]))).unwrap();
        fs::write(root.join("b.md"), "new file").unwrap();
        assert!(apply(root, undo).is_err());
        assert_eq!(fs::read(root.join("b.md")).unwrap(), b"new file");
        assert_eq!(super::super::versions(root, "b").unwrap().len(), 1);
    }

    #[test]
    fn batch_move_and_remove_keep_extensionless_files_apart_from_markdown_siblings() {
        let home = tempfile::tempdir().unwrap();
        let root = home.path();
        fs::write(root.join("LICENSE"), b"MIT").unwrap();
        fs::write(root.join("LICENSE.md"), b"# Notes").unwrap();

        let undo = apply(root, batch(json!([{"op":"move","from":"LICENSE","to":"legal/LICENSE"}]))).unwrap();
        assert!(!root.join("LICENSE").exists());
        assert_eq!(fs::read(root.join("legal/LICENSE")).unwrap(), b"MIT");
        assert_eq!(fs::read(root.join("LICENSE.md")).unwrap(), b"# Notes");
        apply(root, undo).unwrap();
        assert_eq!(fs::read(root.join("LICENSE")).unwrap(), b"MIT");

        let undo = apply(root, batch(json!([{"op":"remove","name":"LICENSE"}]))).unwrap();
        assert!(!root.join("LICENSE").exists());
        assert_eq!(fs::read(root.join("LICENSE.md")).unwrap(), b"# Notes");
        apply(root, undo).unwrap();
        assert_eq!(fs::read(root.join("LICENSE")).unwrap(), b"MIT");
        assert_eq!(fs::read(root.join("LICENSE.md")).unwrap(), b"# Notes");
    }
}
