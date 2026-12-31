//! Discover and choose a Git repository inside a project folder that may hold several.

use std::path::{Path, PathBuf};

use anyhow::{Context, Result, bail, ensure};
use git2::{BranchType, Repository};

use crate::changes::{SKIP, canon, in_order};

use super::{cannot_open, contains, open_primary, primary};

const REPO_SCAN_DEPTH: usize = 4;
const MAX_REPOS: usize = 100;
const LISTED_REPOS: usize = 20;

/// One Git repository inside a project folder.
#[derive(Clone, Debug)]
pub(super) struct FoundRepo {
    /// Display name relative to the project folder (with `/`), or `.` for the project folder itself.
    pub(super) name: String,
    /// Checkout directory (canonicalized without Windows' `\\?\` prefix).
    pub(super) path: PathBuf,
}

fn rel_name(root: &Path, path: &Path) -> String {
    let shown = path.strip_prefix(root).unwrap_or(path);
    let text = shown.to_string_lossy().replace('\\', "/");
    if text.is_empty() { ".".into() } else { text }
}

/// `refused`: called with every checkout on the way that could not be opened.
fn scan_repos(
    root: &Path,
    dir: &Path,
    depth: usize,
    found: &mut Vec<FoundRepo>,
    refused: &mut dyn FnMut(&Path, git2::Error),
) {
    if depth > REPO_SCAN_DEPTH || found.len() >= MAX_REPOS {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    let mut subdirs = vec![];
    for e in entries.flatten() {
        let name = e.file_name();
        let name = name.to_string_lossy();
        if name.starts_with('.') || name.ends_with(".worktrees") || SKIP.contains(&name.as_ref()) {
            continue;
        }
        if e.file_type().is_ok_and(|t| t.is_dir()) {
            subdirs.push(e.path());
        }
    }
    subdirs.sort_by_cached_key(|d| in_order(&d.file_name().unwrap_or_default().to_string_lossy()));
    for d in subdirs {
        if found.len() >= MAX_REPOS {
            break;
        }
        if d.join(".git").try_exists().unwrap_or(false) {
            match Repository::open(&d) {
                Ok(repo) if !repo.is_worktree() && !repo.is_bare() && repo.workdir().is_some() => {
                    let path = canon(&d);
                    found.push(FoundRepo { name: rel_name(root, &path), path });
                }
                Ok(_) => {}
                Err(e) => refused(&d, e),
            }
            continue;
        }
        scan_repos(root, &d, depth + 1, found, refused);
    }
}

/// Repositories in a project folder: the folder itself if it is a Git checkout, else nested primary
/// repositories under it.
pub(super) fn discover_repos(folder: &Path) -> Vec<FoundRepo> {
    if folder.join(".git").try_exists().unwrap_or(false) {
        return vec![FoundRepo { name: ".".into(), path: folder.to_path_buf() }];
    }
    let root = canon(folder);
    let mut found = vec![];
    scan_repos(&root, &root, 1, &mut found, &mut |_, _| {});
    found
}

/// The project's repositories that are there but cannot be opened, each with why.
pub(crate) fn unreadable_repos(folder: &Path) -> Vec<(PathBuf, git2::Error)> {
    let mut out = vec![];
    if folder.join(".git").try_exists().unwrap_or(false) {
        out.extend(open_primary(folder).err().map(|e| (folder.to_path_buf(), e)));
    } else {
        let root = canon(folder);
        scan_repos(&root, &root, 1, &mut vec![], &mut |dir, e| out.push((canon(dir), e)));
    }
    // (what is left of a removed one is no repository)
    out.retain(|(_, e)| e.code() != git2::ErrorCode::NotFound);
    out
}

/// Before a project folder is said to have no repository: one that is there is named, with why not.
fn ensure_none_unreadable(folder: &Path) -> Result<()> {
    match unreadable_repos(folder).into_iter().next() {
        Some((dir, e)) => Err(e).with_context(|| cannot_open(&dir)),
        None => Ok(()),
    }
}

/// The project's primary repositories (the folder itself, or nested repositories under it).
pub(crate) fn project_repos(folder: &Path) -> Vec<PathBuf> {
    discover_repos(folder).into_iter().map(|r| r.path).collect()
}

fn format_repo_list(repos: &[FoundRepo]) -> String {
    let shown = repos.iter().take(LISTED_REPOS).map(|r| r.name.as_str()).collect::<Vec<_>>().join(", ");
    if repos.len() > LISTED_REPOS { format!("{shown} and {} more", repos.len() - LISTED_REPOS) } else { shown }
}

fn available_hint(folder: &Path) -> String {
    let repos = discover_repos(folder);
    if repos.is_empty() { String::new() } else { format!("; available repositories: {}", format_repo_list(&repos)) }
}

/// Resolves an explicit `--repo PATH` strictly inside the project folder.
pub(super) fn resolve_explicit_repo(folder: &Path, given: &str, manual: Option<&str>) -> Result<FoundRepo> {
    let trimmed = given.trim();
    ensure!(!trimmed.is_empty(), "--repo needs a repository path inside {}", folder.display());
    let suffix = manual.map_or_else(String::new, |m| format!("; {m}"));
    let p = Path::new(trimmed);
    let candidate = if p.is_absolute() { p.to_path_buf() } else { folder.join(p) };
    let raw_folder = std::fs::canonicalize(folder).with_context(|| format!("reading {}", folder.display()))?;
    let Ok(raw_candidate) = std::fs::canonicalize(&candidate) else {
        bail!("no Git repository at {trimmed:?} in {}{}{suffix}", folder.display(), available_hint(folder));
    };
    ensure!(
        raw_candidate.starts_with(&raw_folder),
        "repository {trimmed:?} is outside the project folder {}{}",
        folder.display(),
        available_hint(folder)
    );
    let path = canon(&raw_candidate);
    ensure!(
        path.join(".git").try_exists()?,
        "no Git repository at {trimmed:?} in {}{}{suffix}",
        folder.display(),
        available_hint(folder)
    );
    let opened = Repository::open(&path).with_context(|| cannot_open(&path))?;
    let repo = primary(&path)?;
    let workdir = repo.workdir().context("primary repository has no checkout")?;
    if raw_candidate != raw_folder {
        let raw_primary = std::fs::canonicalize(workdir)?;
        ensure!(
            raw_primary.starts_with(&raw_folder),
            "repository {trimmed:?} points outside the project folder {}{}",
            folder.display(),
            available_hint(folder)
        );
        ensure!(
            !opened.is_worktree(),
            "{trimmed:?} is a worktree, not a repository; use --repo {}",
            rel_name(&raw_folder, &raw_primary)
        );
    }
    let name = if raw_candidate == raw_folder { ".".into() } else { rel_name(&raw_folder, &raw_candidate) };
    Ok(FoundRepo { name, path })
}

pub(super) fn matching_branches(repo: &Repository, id: i64, selected: Option<&str>) -> Result<Vec<String>> {
    if let Some(name) = selected {
        ensure!(git2::Reference::is_valid_name(&format!("refs/heads/{name}")), "invalid local branch {name:?}");
        return match repo.find_branch(name, BranchType::Local) {
            Ok(_) => Ok(vec![name.to_owned()]),
            Err(e) if e.code() == git2::ErrorCode::NotFound => Ok(vec![]),
            Err(e) => Err(e.into()),
        };
    }
    let mut names = repo
        .references_glob(&format!("refs/heads/q/{id}-*"))?
        .map(|r| Ok(r?.shorthand()?.to_owned()))
        .collect::<Result<Vec<_>>>()?;
    names.sort();
    Ok(names)
}

fn repos_matching_card(repos: &[FoundRepo], id: i64, selected: Option<&str>) -> Result<Vec<(FoundRepo, Vec<String>)>> {
    if let Some(name) = selected {
        ensure!(git2::Reference::is_valid_name(&format!("refs/heads/{name}")), "invalid local branch {name:?}");
    }
    let mut matched = vec![];
    for r in repos {
        let Ok(repo) = primary(&r.path) else { continue };
        let branches = matching_branches(&repo, id, selected)?;
        if !branches.is_empty() {
            matched.push((r.clone(), branches));
        }
    }
    Ok(matched)
}

fn format_matched_repos(many: &[(FoundRepo, Vec<String>)]) -> String {
    many.iter().map(|(r, bs)| format!("{} ({})", r.name, bs.join(", "))).collect::<Vec<_>>().join(", ")
}

pub(super) fn choose_repo_for_worktree(folder: &Path, id: i64, selected_repo: Option<&str>) -> Result<FoundRepo> {
    if let Some(given) = selected_repo {
        return resolve_explicit_repo(folder, given, None);
    }
    if folder.join(".git").try_exists()? {
        return Ok(FoundRepo { name: ".".into(), path: folder.to_path_buf() });
    }
    let repos = discover_repos(folder);
    match repos.as_slice() {
        [] => {
            ensure_none_unreadable(folder)?;
            bail!("no Git checkout at {}", folder.display())
        }
        [only] => Ok(only.clone()),
        _ => match repos_matching_card(&repos, id, None)?.as_slice() {
            [(only, _)] => Ok(only.clone()),
            [] => bail!(
                "several repositories in {}: {}. Choose one with --repo PATH (e.g. quattro worktree {id} --repo {})",
                folder.display(),
                format_repo_list(&repos),
                repos[0].name
            ),
            many => bail!(
                "several repositories have a branch for #card-{id}: {}. Choose one with --repo PATH (e.g. quattro \
                 worktree {id} --repo {})",
                format_matched_repos(many),
                many[0].0.name
            ),
        },
    }
}

pub(super) fn choose_repo_for_merge(
    folder: &Path,
    id: i64,
    selected: Option<&str>,
    selected_repo: Option<&str>,
    done: bool,
    manual: &str,
) -> Result<Option<FoundRepo>> {
    if let Some(given) = selected_repo {
        return Ok(Some(resolve_explicit_repo(folder, given, Some(manual))?));
    }
    if folder.join(".git").try_exists()? {
        return Ok(Some(FoundRepo { name: ".".into(), path: folder.to_path_buf() }));
    }
    let repos = discover_repos(folder);
    match repos.as_slice() {
        [] => {
            ensure_none_unreadable(folder)?;
            bail!("no Git checkout at {}; {manual}", folder.display())
        }
        [only] => Ok(Some(only.clone())),
        _ => choose_among_many(&repos, id, selected, done, manual),
    }
}

fn choose_among_many(
    repos: &[FoundRepo],
    id: i64,
    selected: Option<&str>,
    done: bool,
    manual: &str,
) -> Result<Option<FoundRepo>> {
    let matched = repos_matching_card(repos, id, selected)?;
    match matched.as_slice() {
        [(only, _)] => Ok(Some(only.clone())),
        [] if done => Ok(None),
        [] => {
            let listed = format_repo_list(repos);
            if let Some(name) = selected {
                bail!(
                    "no matching local branch {name:?} for #card-{id} in repositories ({listed}); choose a repository \
                     and branch with --repo PATH --branch NAME, or {manual}"
                );
            }
            bail!(
                "no matching local branch for #card-{id} in repositories ({listed}); use --repo PATH --branch NAME \
                 for a reviewed branch (e.g. quattro merge {id} --repo {} --branch NAME), or {manual}",
                repos[0].name
            );
        }
        many => {
            if let Some(name) = selected {
                let listed = many.iter().map(|(r, _)| r.name.as_str()).collect::<Vec<_>>().join(", ");
                bail!(
                    "several repositories have branch {name:?}: {listed}. Choose one with --repo PATH (e.g. quattro \
                     merge {id} --repo {} --branch {name})",
                    many[0].0.name
                );
            }
            bail!(
                "several repositories have a branch for #card-{id}: {}. Choose one with --repo PATH (e.g. quattro \
                 merge {id} --repo {})",
                format_matched_repos(many),
                many[0].0.name
            );
        }
    }
}

/// The single repository a card's branch lives in, when unambiguous (for `facts`).
pub(crate) fn repo_for_card(
    folder: &Path,
    id: i64,
    selected: Option<&str>,
    selected_repo: Option<&str>,
) -> Option<PathBuf> {
    if let Some(given) = selected_repo {
        return resolve_explicit_repo(folder, given, None).ok().map(|r| r.path);
    }
    if folder.join(".git").try_exists().unwrap_or(false) {
        return Some(folder.to_path_buf());
    }
    let repos = discover_repos(folder);
    match repos.as_slice() {
        [] => None,
        [only] => Some(only.path.clone()),
        _ => match repos_matching_card(&repos, id, selected).ok()?.as_slice() {
            [(only, _)] => Some(only.path.clone()),
            _ => None,
        },
    }
}

/// Other repositories in a multi-repo project that still have an unmerged branch for `#card-{id}`.
pub(super) fn other_unmerged_repos(folder: &Path, current_dir: &Path, id: i64) -> Vec<(String, Vec<String>)> {
    let current = canon(current_dir);
    let mut others = vec![];
    for r in discover_repos(folder) {
        if r.path == current {
            continue;
        }
        let Ok(repo) = primary(&r.path) else { continue };
        let Ok(branches) = matching_branches(&repo, id, None) else { continue };
        let unmerged: Vec<String> = branches
            .into_iter()
            .filter(|b| {
                repo.refname_to_id(&format!("refs/heads/{b}")).ok().and_then(|tip| contains(&repo, tip).ok())
                    != Some(true)
            })
            .collect();
        if !unmerged.is_empty() {
            others.push((r.name, unmerged));
        }
    }
    others
}
