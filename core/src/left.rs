//! What is in a working folder and nowhere else: git takes neither the files it ignores nor a repository of its own
//! along with the branch, and the folder goes when the work ends.

use std::path::{Path, PathBuf};

use anyhow::Context;

use crate::git;

/// Folders that a tool fills and fills again: dependencies and caches.
const REBUILT: [&str; 44] = [
    "node_modules",
    "bower_components",
    "vendor",
    "target",
    "pods",
    "deriveddata",
    "coverage",
    "htmlcov",
    "test-results",
    "playwright-report",
    "tmp",
    "temp",
    "logs",
    "venv",
    ".venv",
    "__pycache__",
    ".eggs",
    ".tox",
    ".nox",
    ".mypy_cache",
    ".pytest_cache",
    ".ruff_cache",
    ".hypothesis",
    ".cache",
    ".gradle",
    ".next",
    ".nuxt",
    ".output",
    ".svelte-kit",
    ".turbo",
    ".parcel-cache",
    ".vite",
    ".astro",
    ".angular",
    ".expo",
    ".dart_tool",
    ".nyc_output",
    ".pnpm-store",
    ".yarn",
    ".terraform",
    ".idea",
    ".vs",
    "xcuserdata",
    ".sass-cache",
];

/// What a build makes, as good as rebuilt but for something to hand over in it: a document, an archive, an installer,
/// and in a folder for what is given to others any program. Programs elsewhere are what every build leaves.
const BUILT: [&str; 8] = ["dist", "build", "out", "bin", "obj", "release", "gen", "generated"];
const TO_GIVE: [&str; 2] = ["dist", "release"];
const TO_HAND_OVER: [&str; 25] = [
    "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "odt", "epub", "msi", "dmg", "pkg", "deb", "apk", "ipa",
    "appimage", "aab", "msix", "appx", "iso", "zip", "7z", "rar", "tar", "tgz",
];

const REBUILT_FILES: [&str; 6] =
    [".ds_store", "thumbs.db", "desktop.ini", ".eslintcache", ".coverage", "next-env.d.ts"];
const REBUILT_KINDS: [&str; 12] =
    ["log", "tmp", "temp", "pid", "pyc", "pyo", "o", "obj", "class", "swp", "tsbuildinfo", "pdb"];

/// Something that would be gone with the folder.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Left {
    /// A file, or a whole folder (with `/` at its end), from the top.
    Ignored(String),
    Repository(String),
}

impl Left {
    pub fn path(&self) -> &str {
        match self {
            Self::Ignored(path) | Self::Repository(path) => path,
        }
    }
}

fn lower(name: &std::ffi::OsStr) -> String {
    name.to_string_lossy().to_lowercase()
}

/// A folder that is filled again by the tool that filled it. (Two of them say so themselves.)
fn rebuilt(folder: &Path) -> bool {
    folder.file_name().is_some_and(|n| {
        let name = lower(n);
        REBUILT.contains(&&*name) || name.ends_with(".egg-info")
    }) || folder.join("CACHEDIR.TAG").exists()
        || folder.join("pyvenv.cfg").exists()
}

fn rebuilt_file(file: &Path) -> bool {
    file.file_name().is_some_and(|n| REBUILT_FILES.contains(&&*lower(n)))
        || file.extension().is_some_and(|e| REBUILT_KINDS.contains(&&*lower(e)))
}

fn to_hand_over(file: &Path) -> bool {
    let name = file.file_name().map(lower).unwrap_or_default();
    let kind = file.extension().map(lower).unwrap_or_default();
    TO_HAND_OVER.contains(&&*kind)
        || name.ends_with(".tar.gz")
        || kind == "exe"
            && (name.contains("setup")
                || name.contains("install")
                || file.parent().and_then(Path::file_name).is_some_and(|f| TO_GIVE.contains(&&*lower(f))))
}

/// `bundle` in cargo's `target`, one for each kind of build.
fn bundles(target: &Path) -> Vec<PathBuf> {
    if target.file_name().is_none_or(|n| lower(n) != "target") {
        return Vec::new();
    }
    let below = |f: &Path| std::fs::read_dir(f).into_iter().flatten().flatten().map(|e| e.path()).collect::<Vec<_>>();
    let kinds = below(target);
    let builds = kinds.iter().flat_map(|k| below(k)).collect::<Vec<_>>();
    kinds.iter().chain(&builds).map(|b| b.join("bundle")).filter(|b| b.is_dir()).collect()
}

/// Files and folders of repositories in a folder, without what is rebuilt. Links are not followed.
fn walk(folder: &Path, files: &mut Vec<PathBuf>, repositories: &mut Vec<PathBuf>) -> std::io::Result<()> {
    for entry in std::fs::read_dir(folder)? {
        let (path, kind) = {
            let e = entry?;
            (e.path(), e.file_type()?)
        };
        if !kind.is_dir() {
            if !rebuilt_file(&path) {
                files.push(path);
            }
        } else if path.join(".git").exists() {
            repositories.push(path);
        } else if !rebuilt(&path) && path.file_name().is_some_and(|n| n != ".git") {
            walk(&path, files, repositories)?;
        }
    }
    Ok(())
}

/// Whether the project's folder has the same.
fn same(one: &Path, other: &Path) -> bool {
    let (Ok(a), Ok(b)) = (one.metadata(), other.metadata()) else { return false };
    if a.is_dir() && b.is_dir() {
        let Ok(mut entries) = std::fs::read_dir(one) else { return false };
        return entries.all(|e| e.is_ok_and(|e| same(&e.path(), &other.join(e.file_name()))));
    }
    a.is_file() && b.is_file() && a.len() == b.len() && std::fs::read(one).ok() == std::fs::read(other).ok()
}

/// What of the working folder `top` would be gone with it, but for what the project's folder has as well and what a
/// tool makes again.
pub fn find(top: &Path, project: Option<&Path>) -> anyhow::Result<Vec<Left>> {
    let project = project.map(|p| git::git(p, &["rev-parse", "--show-toplevel"])).transpose()?.map(PathBuf::from);
    let short = |path: &Path| path.strip_prefix(top).unwrap_or(path).to_string_lossy().replace('\\', "/");
    let mut left = Vec::new();
    for name in git::ignored(top)? {
        let path = top.join(&name);
        // (the folder itself, if it is one, and those it is in)
        let mut folders = path.ancestors().skip(usize::from(!name.ends_with('/'))).take_while(|a| *a != top);
        if folders.clone().any(rebuilt) {
            // (where a Rust app's installers are, among all that a build leaves)
            let mut files = Vec::new();
            for bundle in bundles(&path) {
                walk(&bundle, &mut files, &mut Vec::new())?;
            }
            left.extend(files.iter().filter(|f| to_hand_over(f)).map(|f| Left::Ignored(short(f))));
            continue;
        }
        if rebuilt_file(&path) || project.as_ref().is_some_and(|p| same(&path, &p.join(&name))) {
            continue;
        }
        let built = folders.any(|f| f.file_name().is_some_and(|n| BUILT.contains(&&*lower(n))));
        let (mut files, mut repositories) = (Vec::new(), Vec::new());
        if name.ends_with('/') {
            walk(&path, &mut files, &mut repositories)?;
        } else {
            files.push(path);
        }
        if built {
            files.retain(|f| to_hand_over(f));
            left.extend(files.iter().map(|f| Left::Ignored(short(f))));
        } else if !files.is_empty() || !repositories.is_empty() {
            left.push(Left::Ignored(name));
        }
    }
    let mut repositories = Vec::new();
    walk(top, &mut Vec::new(), &mut repositories)?;
    for path in repositories {
        let name = short(&path);
        let inside = |l: &Left| l.path().ends_with('/') && format!("{name}/").starts_with(l.path());
        if !left.iter().any(inside) && git::has_its_own(&path, top)? {
            left.push(Left::Repository(name));
        }
    }
    Ok(left)
}

/// Moves it out of the folder, below `kept`; or gives it a branch in the project's repository, named after `branch`,
/// if that is where its history is.
pub fn keep(top: &Path, left: &Left, kept: &Path, branch: &str) -> anyhow::Result<Option<String>> {
    let (from, to) = (top.join(left.path()), kept.join(left.path().trim_end_matches('/')));
    if matches!(left, Left::Repository(_)) && git::same_repository(&from, top)? {
        git::commit_all(&from, "", "Left when the work ended")?;
        return git::keep_tip(&from, branch);
    }
    if matches!(left, Left::Repository(_)) && !from.join(".git").is_dir() {
        // (a submodule: its history is below the project's repository, and goes with the folder too)
        git::commit_all(&from, "", "Left when the work ended")?;
        std::fs::create_dir_all(to.parent().unwrap_or(kept))?;
        return git::copy(&from, &to).map(|()| None);
    }
    std::fs::create_dir_all(to.parent().unwrap_or(kept))?;
    std::fs::rename(&from, &to).with_context(|| format!("moving {} away", from.display()))?;
    if matches!(left, Left::Repository(_)) {
        // (to git, which may know it, this is one that nobody fetched: no change)
        std::fs::create_dir(&from)?;
    }
    Ok(None)
}

/// Whether there is anything in a folder that no tool makes again.
pub fn anything(folder: &Path) -> std::io::Result<bool> {
    let (mut files, mut repositories) = (Vec::new(), Vec::new());
    walk(folder, &mut files, &mut repositories)?;
    Ok(!files.is_empty() || !repositories.is_empty())
}
