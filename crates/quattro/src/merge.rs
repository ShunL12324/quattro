//! Integrate a reviewed card in the primary checkout. Git and the card status hold all retry state.

mod repos;

use std::fs::OpenOptions;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result, bail, ensure};
use git2::{BranchType, Oid, Repository, RepositoryState};

use crate::app::App;
use crate::changes::{canon, git_output};
use crate::model::{BOSS, Group};
use crate::store::{CardPatch, MergedFolder};
use crate::tasks::CardStatus;

pub(crate) use repos::{project_repos, repo_for_card, unreadable_repos};

use repos::{FoundRepo, choose_repo_for_merge, choose_repo_for_worktree, matching_branches, other_unmerged_repos};

fn git(dir: &Path, args: &[&str]) -> Result<String> {
    let out = git_output(dir, args)?;
    if !out.status.success() {
        bail!("git {}: {}{}", args[0], String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
    }
    Ok(String::from_utf8(out.stdout)?)
}

fn open_primary(dir: &Path) -> Result<Repository, git2::Error> {
    let repo = Repository::open(dir)?;
    if repo.is_worktree() { Repository::open(repo.commondir()) } else { Ok(repo) }
}

/// What stands before the library's reason, which does not say where.
fn cannot_open(dir: &Path) -> String {
    format!("Quattro cannot open the repository {}", dir.display())
}

fn primary(dir: &Path) -> Result<Repository> {
    open_primary(dir).with_context(|| cannot_open(dir))
}

fn branch_for(repo: &Repository, id: i64, selected: Option<&str>) -> Result<Option<String>> {
    let mut names = matching_branches(repo, id, selected)?;
    ensure!(names.len() <= 1, "multiple branches for #card-{id}: {}. Choose one with --branch NAME", names.join(", "));
    Ok(names.pop())
}

/// Read registered worktrees, including locked or missing folders. A detached checkout has no branch.
fn worktree(dir: &Path, reference: &str) -> Result<Option<PathBuf>> {
    let list = git(dir, &["worktree", "list", "--porcelain", "-z"])?;
    let field = format!("branch {reference}");
    let mut found = None;
    for record in list.split("\0\0") {
        if record.split('\0').any(|s| s == field) {
            let path =
                record.split('\0').next().and_then(|s| s.strip_prefix("worktree ")).context("missing worktree path")?;
            ensure!(found.is_none(), "{reference} is checked out in multiple worktrees; inspect them before cleanup");
            found = Some(PathBuf::from(path));
        }
    }
    Ok(found)
}

fn clean(dir: &Path, include_untracked: bool) -> Result<()> {
    let state = Repository::open(dir)?.state();
    ensure!(state == RepositoryState::Clean, "finish the current Git operation ({state:?}) in {}", dir.display());
    let flags = if include_untracked {
        ["status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none"]
    } else {
        ["status", "--porcelain", "--untracked-files=no", "--ignore-submodules=untracked"]
    };
    let files = git(dir, &flags)?;
    ensure!(files.is_empty(), "uncommitted files in {}:\n{files}", dir.display());
    Ok(())
}

fn contains(repo: &Repository, tip: Oid) -> Result<bool> {
    let head = repo.head()?.peel_to_commit()?.id();
    Ok(head == tip || repo.graph_descendant_of(head, tip)?)
}

fn integrate(repo: &Repository, dir: &Path, tip: Oid) -> Result<()> {
    clean(dir, false)?;
    let result = git(
        dir,
        &["-c", "merge.autoStash=false", "merge", "--no-edit", "--ff", "--no-overwrite-ignore", &tip.to_string()],
    );
    if let Err(error) = result {
        if repo.path().join("MERGE_HEAD").exists() {
            let files = git(dir, &["diff", "--name-only", "--diff-filter=U"]).unwrap_or_default();
            git(dir, &["merge", "--abort"])
                .with_context(|| format!("merge failed ({error}); abort also failed in {}", dir.display()))?;
            bail!("merge rolled back in {}. Conflicting paths:\n{files}{error}", dir.display());
        }
        return Err(error);
    }
    ensure!(contains(repo, tip)?, "could not verify that HEAD includes {tip}");
    Ok(())
}

/// On Windows a locked file can survive `worktree remove` after Git has already forgotten its
/// worktree. Renaming the directory first fails intact in that case. Git tracks its new path.
#[cfg(windows)]
fn stage_removal(dir: &Path, tree: &Path) -> Result<PathBuf> {
    let nonce = getrandom::u64().map_err(|e| anyhow::anyhow!("naming cleanup directory: {e}"))?;
    let staged = tree.with_file_name(format!(".quattro-cleanup-{nonce:x}"));
    ensure!(!staged.try_exists()?, "cleanup destination already exists: {}", staged.display());
    git(
        dir,
        &[
            "worktree",
            "move",
            "--",
            tree.to_str().context("invalid worktree path")?,
            staged.to_str().context("invalid cleanup path")?,
        ],
    )
    .with_context(|| format!("moving {} for removal", tree.display()))?;
    Ok(staged)
}

/// A folder [`stage_removal`] made: checked and renamed by an earlier cleanup, so a retry goes on
/// deleting it without checking it again (what is left of it is no longer a clean checkout).
fn staged(tree: &Path) -> bool {
    tree.file_name().is_some_and(|n| n.to_string_lossy().starts_with(".quattro-cleanup-"))
}

/// Deletes a staged worktree's files ourselves, its `.git` file last (by `git worktree remove`):
/// Git for Windows cannot delete paths over 260 characters (deep `node_modules/.pnpm`), so it
/// forgot the worktree and left the folder. `remove_dir_all` takes long paths and read-only files
/// and removes junctions without following them. A file still held by a process that is just
/// exiting (an editor, an indexer, antivirus) gets a few more tries; until then the `.git` file
/// keeps the folder registered, so the same command can finish the job.
#[cfg(windows)]
fn empty_staged(tree: &Path) -> Result<()> {
    use std::os::windows::fs::FileTypeExt;

    let mut tries = 0;
    loop {
        let mut failed = None;
        for entry in std::fs::read_dir(tree)? {
            let entry = entry?;
            if entry.file_name() == ".git" {
                continue;
            }
            let path = entry.path();
            let kind = entry.file_type()?;
            let removed = if kind.is_symlink_file() {
                // Changing permissions through a link would affect its target.
                std::fs::remove_file(&path)
            } else if kind.is_file() {
                std::fs::remove_file(&path).or_else(|e| {
                    // a read-only file: writable first
                    let mut perms = std::fs::metadata(&path)?.permissions();
                    if !perms.readonly() {
                        return Err(e);
                    }
                    #[expect(
                        clippy::permissions_set_readonly_false,
                        reason = "this Windows-only cleanup clears the read-only attribute on a regular file"
                    )]
                    perms.set_readonly(false);
                    std::fs::set_permissions(&path, perms)?;
                    std::fs::remove_file(&path)
                })
            } else {
                // a folder, or a link to one (removed as a link, not followed)
                std::fs::remove_dir_all(&path)
            };
            match removed {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => failed = Some((path, e)),
                _ => {}
            }
        }
        let Some((path, e)) = failed else { return Ok(()) };
        tries += 1;
        if tries == 5 {
            return Err(e).with_context(|| format!("deleting {}", path.display()));
        }
        std::thread::sleep(std::time::Duration::from_millis(300 * tries));
    }
}

/// The folder passed every check and could not be removed for now: somebody is in it, or holds a file.
#[derive(Debug)]
struct InUse;

impl std::fmt::Display for InUse {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        f.write_str("the folder is still in use")
    }
}

/// Git could not move or remove a folder. Only what somebody holds is worth another try; the rest
/// (submodules, for one) Git refuses every time.
fn refused(e: anyhow::Error) -> anyhow::Error {
    if format!("{e:#}").contains("Permission denied") { e.context(InUse) } else { e }
}

/// Removes a checkout that passed its checks (on Windows after [`stage_removal`]).
fn remove_tree(dir: &Path, tree: &Path) -> Result<()> {
    #[cfg(windows)]
    if tree.try_exists()? {
        empty_staged(tree).context(InUse)?;
    }
    // what is left may no longer look clean to Git
    git(dir, &["worktree", "remove", "--force", "--", tree.to_str().context("worktree path is not UTF-8")?])
        .with_context(|| format!("removing {}", tree.display()))
        .map_err(refused)?;
    Ok(())
}

/// Finds ignored regular `.env` or `.env.*` files in a worktree so cleanup never silently deletes
/// hand-made local secrets while still removing ignored build folders like `target/`.
fn ignored_env_files(tree: &Path) -> Result<Vec<String>> {
    let raw = git(tree, &["status", "--porcelain", "-z", "--ignored=matching"])?;
    let mut found = Vec::new();
    let mut entries = raw.split('\0');
    while let Some(entry) = entries.next() {
        if entry.is_empty() {
            continue;
        }
        // Porcelain -z writes a second NUL-terminated path for renames and copies.
        if entry.as_bytes().get(..2).is_some_and(|xy| xy.contains(&b'R') || xy.contains(&b'C')) {
            let _ = entries.next();
            continue;
        }
        let Some(rel) = entry.strip_prefix("!! ") else {
            continue;
        };
        if rel.ends_with('/') {
            continue;
        }
        let full = tree.join(rel);
        let is_env =
            full.file_name().and_then(|n| n.to_str()).is_some_and(|name| name == ".env" || name.starts_with(".env."));
        if is_env && std::fs::symlink_metadata(&full).is_ok_and(|m| m.file_type().is_file()) {
            found.push(rel.to_owned());
        }
    }
    Ok(found)
}

fn cleanup(repo: &Repository, dir: &Path, reference: &str, target: &str, tip: Oid) -> Result<String> {
    ensure!(repo.head()?.name()? == target && contains(repo, tip)?, "target checkout changed; branch kept");
    ensure!(repo.refname_to_id(reference)? == tip, "source branch has new commits; branch kept");
    let removed = if let Some(tree) = worktree(dir, reference)? {
        if tree.try_exists()? && !staged(&tree) {
            let attached = Repository::open(&tree)?;
            ensure!(
                attached.is_worktree()
                    && attached.head()?.name()? == reference
                    && attached.commondir().canonicalize()? == repo.commondir().canonicalize()?,
                "worktree changed; kept {}",
                tree.display()
            );
            ensure!(!attached.path().join("locked").try_exists()?, "worktree is locked; kept {}", tree.display());
            drop(attached);
            clean(&tree, true)?;
            let env_files = ignored_env_files(&tree)?;
            ensure!(
                env_files.is_empty(),
                "ignored env file(s) in {}: {}; move or remove them before cleanup",
                tree.display(),
                env_files.join(", ")
            );
        }
        let original = tree.display().to_string();
        #[cfg(windows)]
        let tree =
            if tree.try_exists()? && !staged(&tree) { stage_removal(dir, &tree).map_err(refused)? } else { tree };
        remove_tree(dir, &tree)?;
        format!("removed {original}")
    } else {
        "no worktree to remove".to_owned()
    };
    ensure!(worktree(dir, reference)?.is_none(), "branch checked out again; branch kept");
    // Compare-and-delete so even a commit made during cleanup keeps its branch.
    git(dir, &["update-ref", "-d", reference, &tip.to_string()]).with_context(|| removed.clone())?;
    Ok(format!("{removed}; removed {reference}"))
}

/// A card's branch name: `q/<card>-<slug>`, the slug from the title's ASCII words (or "card").
pub fn branch_name(id: i64, title: &str) -> String {
    let words: Vec<String> = title
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|w| !w.is_empty())
        .map(str::to_ascii_lowercase)
        .collect();
    let mut slug = String::new();
    for w in words {
        if !slug.is_empty() && slug.len() + 1 + w.len() > 40 {
            break;
        }
        if !slug.is_empty() {
            slug.push('-');
        }
        slug.extend(w.chars().take(40));
    }
    format!("q/{id}-{}", if slug.is_empty() { "card" } else { &slug })
}

/// Where a card branch is checked out: `<repo>.worktrees/<card>-<slug>` beside the primary checkout.
pub fn worktree_dir(primary: &Path, branch: &str) -> PathBuf {
    let name = primary.file_name().map_or_else(|| "repo".into(), |n| n.to_string_lossy().into_owned());
    let leaf = branch.strip_prefix("q/").unwrap_or(branch);
    primary.with_file_name(format!("{name}.worktrees")).join(leaf)
}

/// The card's worktree (`quattro worktree CARD`): its branch's checkout, made when missing, from
/// the primary checkout's branch. The same names `run` looks for, so a merge finds and cleans it.
/// Returns the folder (with `/`) and the branch.
pub fn make_worktree(
    app: &App,
    group: &Group,
    id: i64,
    by: &str,
    slug: Option<&str>,
    selected_repo: Option<&str>,
) -> Result<String> {
    let card = app.db().card(group.id, id)?;
    ensure!(card.status != CardStatus::Done, "#card-{id} is done");
    ensure!(card.children.is_empty(), "#card-{id} follows its subtasks; make a worktree for each of them");
    ensure!(app.db().member_by_name(group.id, by).is_ok() || by == BOSS, "{by:?} is not in this project");
    let folder = Path::new(&group.cwd);
    let chosen = choose_repo_for_worktree(folder, id, selected_repo)?;
    let repo = primary(&chosen.path)?;
    let dir = canon(repo.workdir().context("primary repository has no checkout")?);
    let branch = match branch_for(&repo, id, None)? {
        Some(b) => b,
        None => {
            let name = match slug {
                Some(s) => format!("q/{id}-{}", s.trim().trim_start_matches(&format!("{id}-"))),
                None => branch_name(id, &card.title),
            };
            ensure!(git2::Reference::is_valid_name(&format!("refs/heads/{name}")), "invalid branch name {name:?}");
            name
        }
    };
    let reference = format!("refs/heads/{branch}");
    let shown = |p: &Path| p.to_string_lossy().trim_start_matches(r"\\?\").replace('\\', "/");
    let mut found = worktree(&dir, &reference)?;
    if found.as_deref().is_some_and(staged) {
        // begun again while its folder was being removed: files are missing there, so a fresh one
        let _lock = lock(&repo)?;
        found = worktree(&dir, &reference)?;
        if let Some(half) = found.take_if(|t| staged(t)) {
            remove_tree(&dir, &half).context("removing what is left of its folder from before; try again")?;
        }
    }
    if let Some(tree) = found {
        return Ok(format!("{}\nbranch {branch} (already there)", shown(&tree)));
    }
    // (git gives the work dir with a trailing separator)
    let tree = worktree_dir(dir.components().as_path(), &branch);
    ensure!(!tree.try_exists()?, "{} exists but is not {branch}'s worktree; look at it first", shown(&tree));
    let path = tree.to_str().context("worktree path is not UTF-8")?;
    if repo.find_branch(&branch, BranchType::Local).is_ok() {
        git(&dir, &["worktree", "add", "--", path, &branch])?;
    } else {
        let head = repo.head().context("primary checkout needs a committed branch")?;
        ensure!(head.is_branch(), "primary checkout is detached at {}", dir.display());
        let base = head.shorthand().context("primary branch name is not UTF-8")?.to_owned();
        ensure!(!base.starts_with("q/"), "primary checkout is on card branch {base}; switch to the integration branch");
        git(&dir, &["worktree", "add", "-b", &branch, "--", path, &base])?;
    }
    Ok(format!("{}\nbranch {branch} (new)", shown(&tree)))
}

/// One integration per repository, even for groups sharing a checkout or during daemon handover.
fn lock(repo: &Repository) -> Result<std::fs::File> {
    let path = repo.commondir().join("quattro-merge.lock");
    let lock = OpenOptions::new().create(true).truncate(false).write(true).open(path)?;
    lock.lock()?;
    Ok(lock)
}

/// Removes the folders of merged tasks that were in use then (whoever merges often stands in it):
/// when a turn ended. Exactly those, and only as [`cleanup`] would at the merge: never with
/// uncommitted files or newer commits. One still in use a day later stays, and the log says why.
pub fn tidy(app: &App) -> Result<()> {
    let folders = app.db().merged_folders()?;
    for f in folders {
        match tidy_one(app, &f) {
            Ok(true) => app.db().forget_merged_folder(f.card)?,
            // (with files not committed, or in use: looked at again after the next turn)
            Ok(false) => {}
            Err(e) if e.is::<InUse>() && app.db().done_today(f.card)? => {}
            Err(e) => {
                eprintln!("quattro: the folder of #card-{} stays: {e:#}", f.card);
                app.db().forget_merged_folder(f.card)?;
            }
        }
    }
    Ok(())
}

/// Whether nothing is left to do for it.
fn tidy_one(app: &App, f: &MergedFolder) -> Result<bool> {
    let dir = Path::new(&f.repo);
    if !dir.join(".git").try_exists()? {
        return Ok(true);
    }
    let repo = Repository::open(dir)?;
    let _lock = lock(&repo)?;
    let reference = format!("refs/heads/{}", f.branch);
    let tip = Oid::from_str(&f.tip)?;
    // begun again, removed by hand, or worked on since: no longer ours to remove
    if !app.db().is_done(f.card)? || repo.refname_to_id(&reference).ok() != Some(tip) {
        return Ok(true);
    }
    // (another branch may be checked out for a while)
    let target = repo.head()?.name()?.to_owned();
    if !contains(&repo, tip)? {
        return Ok(false);
    }
    if let Some(tree) = worktree(dir, &reference)?
        && tree.try_exists()?
        && !staged(&tree)
        && clean(&tree, true).is_err()
    {
        return Ok(false);
    }
    cleanup(&repo, dir, &reference, &target, tip)?;
    Ok(true)
}

pub fn run(
    app: &App,
    group: &Group,
    id: i64,
    by: &str,
    selected: Option<&str>,
    selected_repo: Option<&str>,
) -> Result<String> {
    ensure!(by == BOSS || app.db().lead(group.id)?.name == by, "only the lead or boss can integrate a card");
    let card = app.db().card(group.id, id)?;
    let done = card.status == CardStatus::Done;
    ensure!(card.children.is_empty(), "#card-{id} follows its subtasks; integrate the individual cards");
    let folder = Path::new(&group.cwd);
    let manual = format!("inspect the files in {}, then run quattro card move {id} done", folder.display());
    let Some(chosen) = choose_repo_for_merge(folder, id, selected, selected_repo, done, &manual)? else {
        return Ok(format!("Merge: skipped\nCard: #card-{id} already done\nCleanup: no matching branch"));
    };
    let repo = primary(&chosen.path)?;
    let dir = canon(repo.workdir().context("primary repository has no checkout")?);
    let _lock = lock(&repo)?;
    let card = app.db().card(group.id, id)?;
    let done = card.status == CardStatus::Done;
    ensure!(card.children.is_empty(), "#card-{id} follows its subtasks; integrate the individual cards");
    let Some(branch) = branch_for(&repo, id, selected)? else {
        if done {
            return Ok(format!("Merge: skipped\nCard: #card-{id} already done\nCleanup: no matching branch"));
        }
        if chosen.name == "." {
            bail!("no matching local branch for #card-{id}; use --branch NAME for a reviewed branch, or {manual}");
        }
        bail!(
            "no matching local branch for #card-{id} in {}; use --repo {} --branch NAME for a reviewed branch, or \
             {manual}",
            chosen.name,
            chosen.name
        );
    };
    let reference = format!("refs/heads/{branch}");
    let head = repo.head().context("primary checkout needs a committed target branch")?;
    ensure!(head.is_branch(), "primary checkout is detached at {}", dir.display());
    let target = head.name()?;
    ensure!(reference != target, "{branch} is the primary checkout's branch; {manual}");
    ensure!(
        !target.starts_with("refs/heads/q/"),
        "primary checkout is on card branch {target}; switch to the integration branch"
    );
    let tip = repo.refname_to_id(&reference)?;
    let included = contains(&repo, tip)?;
    if done && !included {
        bail!(
            "Card: #card-{id} already done\nCleanup: {branch} has commits outside {target}; branch and worktree kept"
        );
    }
    if !done
        && let Some(tree) = worktree(&dir, &reference)?
        && tree.try_exists().context("locating source worktree")?
    {
        clean(&tree, true).context("checking source worktree")?;
    }
    if !included {
        integrate(&repo, &dir, tip).with_context(|| format!("merging {branch} into {target}"))?;
    }
    let where_in = if chosen.name == "." { String::new() } else { format!(" in {}", chosen.name) };
    let merged =
        format!("Merge: {branch} {} {target} ({tip}){where_in}", if included { "already in" } else { "merged into" });
    let integrated = Integrated { chosen: &chosen, repo: &repo, dir: &dir, branch, reference: &reference, target, tip };
    finish_merge(app, group, id, by, done, integrated, &merged)
}

struct Integrated<'a> {
    chosen: &'a FoundRepo,
    repo: &'a Repository,
    dir: &'a Path,
    branch: String,
    reference: &'a str,
    target: &'a str,
    tip: Oid,
}

fn finish_merge(
    app: &App,
    group: &Group,
    id: i64,
    by: &str,
    done: bool,
    it: Integrated<'_>,
    merged: &str,
) -> Result<String> {
    let folder = Path::new(&group.cwd);
    let remaining = if !done && it.chosen.name != "." { other_unmerged_repos(folder, it.dir, id) } else { vec![] };
    let closed = if done {
        true
    } else if remaining.is_empty() {
        app.update_card(group.id, by, id, CardPatch { status: Some(CardStatus::Done), ..Default::default() })
            .with_context(|| format!("{merged}\nCard: could not close #card-{id}; retry quattro merge {id}"))?;
        true
    } else {
        false
    };
    let card_line = if closed {
        format!("Card: #card-{id} done")
    } else {
        let others = remaining.iter().map(|(r, bs)| format!("{r} ({})", bs.join(", "))).collect::<Vec<_>>().join(", ");
        format!(
            "Card: #card-{id} kept open (unmerged branch in {others}; run quattro merge {id} --repo {})",
            remaining[0].0
        )
    };
    let summary = format!("{merged}\n{card_line}");
    match cleanup(it.repo, it.dir, it.reference, it.target, it.tip) {
        Ok(cleaned) => {
            if closed {
                app.db().forget_merged_folder(id)?;
            }
            Ok(format!("{summary}\nCleanup: {cleaned}"))
        }
        Err(e) if e.is::<InUse>() => {
            let why = crate::engine::one_line(&e.root_cause().to_string(), 300);
            if closed {
                let repo = it.dir.to_str().context("repository path is not UTF-8")?.to_owned();
                let folder = MergedFolder { card: id, repo, branch: it.branch, tip: it.tip.to_string() };
                app.db().keep_merged_folder(&folder)?;
                eprintln!("quattro: the folder of #card-{id} stays for now: {e:#}");
                Ok(format!(
                    "{summary}\nCleanup: its folder is still in use; Quattro removes it after a turn, once nobody is \
                     in it ({why})"
                ))
            } else {
                Ok(format!(
                    "{summary}\nCleanup: its folder is still in use; retry quattro merge {id} --repo {} once nobody \
                     is in it ({why})",
                    it.chosen.name
                ))
            }
        }
        Err(e) => Err(e.context(format!("{summary}\nCleanup: incomplete; retry the same command"))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app::Config;
    use crate::store::Store;
    use std::sync::Arc;

    struct Project {
        root: PathBuf,
        app: Arc<App>,
        group: Group,
        card: i64,
    }

    impl Project {
        fn new(tag: &str) -> Self {
            let root = std::env::temp_dir().join(format!("quattro-merge-{tag}-{}", std::process::id()));
            let dir = root.join("project");
            std::fs::create_dir_all(&dir).unwrap();
            let app = App::new(
                Config { home: root.clone(), port: 0, max_running: 1, bin: PathBuf::new(), token: String::new() },
                Store::memory(),
            );
            let group = app.create_group("demo", dir.to_str().unwrap(), Default::default()).unwrap();
            let card = app.create_card(group.id, "lead", "reviewed work", "", None, None, &[]).unwrap().id;
            Self { root, app, group, card }
        }

        fn dir(&self) -> &Path {
            Path::new(&self.group.cwd)
        }

        fn init(&self) {
            git(self.dir(), &["init", "-q", "-b", "main"]).unwrap();
            git(self.dir(), &["config", "user.name", "Test"]).unwrap();
            git(self.dir(), &["config", "user.email", "test@example.invalid"]).unwrap();
            commit(self.dir(), "one");
        }

        fn tree(&self) -> PathBuf {
            let tree = self.root.join("member work");
            git(self.dir(), &["worktree", "add", "-b", &format!("q/{}-task", self.card), tree.to_str().unwrap()])
                .unwrap();
            tree
        }

        fn merge(&self) -> Result<String> {
            run(&self.app, &self.group, self.card, "lead", None, None)
        }
        fn done(&self) -> bool {
            self.app.db().card(self.group.id, self.card).unwrap().status == CardStatus::Done
        }
    }

    impl Drop for Project {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }

    #[cfg(windows)]
    #[test]
    fn staged_cleanup_removes_file_links_and_keeps_the_target() {
        let home = tempfile::tempdir().unwrap();
        let tree = home.path().join("staged");
        std::fs::create_dir(&tree).unwrap();
        let target = home.path().join("outside");
        std::fs::write(&target, b"keep").unwrap();
        let link = tree.join("file-link");
        match std::os::windows::fs::symlink_file(&target, &link) {
            Err(e) if e.raw_os_error() == Some(1314) => {
                eprintln!("Skipping symlink creation: this Windows account lacks the privilege");
                return;
            }
            result => result.unwrap(),
        }
        empty_staged(&tree).unwrap();
        assert!(std::fs::read_dir(&tree).unwrap().next().is_none());
        assert_eq!(std::fs::read(target).unwrap(), b"keep");
    }

    #[test]
    fn card_branch_names() {
        assert_eq!(branch_name(5, "Fix GitHub issue #2: dismiss"), "q/5-fix-github-issue-2-dismiss");
        assert_eq!(branch_name(7, "成员出错时自动告知 lead"), "q/7-lead");
        assert_eq!(branch_name(8, "全部中文"), "q/8-card");
        assert_eq!(worktree_dir(Path::new("/w/quattro"), "q/8-card"), Path::new("/w/quattro.worktrees").join("8-card"));
    }

    #[test]
    fn a_repository_that_cannot_be_opened_is_named() {
        let mut p = Project::new("unopened");
        let typed = p.dir().to_path_buf();
        // a second spelling of the same folder on every platform, as `/var` on a Mac or `RUNNER~1` on Windows
        let respelled = typed.join("..").join("project");
        assert_ne!(canon(&respelled), respelled);
        let check = |p: &Project, repo: Option<&str>, named: &Path| {
            let made = make_worktree(&p.app, &p.group, p.card, "lead", None, repo);
            let merged = run(&p.app, &p.group, p.card, "lead", None, repo);
            for e in [made.unwrap_err(), merged.unwrap_err()] {
                let e = format!("{e:#}");
                let why = e.strip_prefix(&format!("{}: ", cannot_open(named))).unwrap_or_else(|| panic!("{e}"));
                assert!(why.contains("version"), "{e}");
            }
        };
        // a format that no Git library knows
        let refuse = |dir: &Path| git(dir, &["config", "core.repositoryformatversion", "99"]).unwrap();
        // one inside the project folder, found or given: by its resolved path
        let inner = typed.join("inner");
        std::fs::create_dir(&inner).unwrap();
        git(&inner, &["init", "-q"]).unwrap();
        refuse(&inner);
        for folder in [&typed, &respelled] {
            p.group.cwd = folder.to_str().unwrap().into();
            check(&p, None, &canon(&inner));
            check(&p, Some("inner"), &canon(&inner));
        }
        // the project folder itself: as the project has it, or resolved when given
        p.init();
        refuse(&typed);
        for folder in [&typed, &respelled] {
            p.group.cwd = folder.to_str().unwrap().into();
            check(&p, None, folder);
            check(&p, Some("."), &canon(&typed));
        }
    }

    #[test]
    fn a_card_worktree_is_made_once_where_merge_finds_and_cleans_it() {
        let p = Project::new("worktree");
        p.init();
        let made = make_worktree(&p.app, &p.group, p.card, "lead", None, None).unwrap();
        let (path, note) = made.split_once('\n').unwrap();
        assert!(path.ends_with(&format!("project.worktrees/{}-reviewed-work", p.card)), "{made}");
        assert!(!path.contains('\\'), "{path}");
        assert_eq!(note, format!("branch q/{}-reviewed-work (new)", p.card));
        let tree = PathBuf::from(path);
        assert!(tree.join("file.txt").is_file());
        // again: the same folder, nothing new
        let again = make_worktree(&p.app, &p.group, p.card, "lead", Some("other"), None).unwrap();
        assert!(again.starts_with(path) && again.ends_with("(already there)"), "{again}");
        // work there, then merge: merged, card done, worktree and branch gone
        commit(&tree, "two");
        let report = p.merge().unwrap();
        assert!(p.done(), "{report}");
        assert!(!tree.exists(), "{report}");
        let repo = Repository::open(p.dir()).unwrap();
        assert!(repo.find_branch(&format!("q/{}-reviewed-work", p.card), BranchType::Local).is_err());
        assert_eq!(std::fs::read_to_string(p.dir().join("file.txt")).unwrap(), "two");
        // someone outside the group may not
        let other = p.app.create_card(p.group.id, "lead", "next", "", None, None, &[]).unwrap().id;
        let err = format!("{:#}", make_worktree(&p.app, &p.group, other, "stranger", None, None).unwrap_err());
        assert_eq!(err, "\"stranger\" is not in this project");
        let _ = std::fs::remove_dir_all(p.root.join("project.worktrees"));
    }

    fn commit(dir: &Path, body: &str) {
        std::fs::write(dir.join("file.txt"), body).unwrap();
        git(dir, &["add", "file.txt"]).unwrap();
        git(dir, &["commit", "-qm", body]).unwrap();
    }

    #[test]
    fn merge_accepts_a_missing_checkout_but_stops_at_an_unreadable_one() {
        let p = Project::new("missing-checkout");
        p.init();
        let tree = p.tree();
        commit(&tree, "delivered");
        std::fs::rename(&tree, p.root.join("moved-aside")).unwrap();

        // Existing contents that Git cannot inspect must still block integration.
        std::fs::create_dir(&tree).unwrap();
        std::fs::write(tree.join(".git"), "invalid git file").unwrap();
        assert!(p.merge().unwrap_err().to_string().contains("checking source worktree"));
        assert!(!p.done());
        assert_eq!(std::fs::read_to_string(p.dir().join("file.txt")).unwrap(), "one");

        std::fs::remove_file(tree.join(".git")).unwrap();
        std::fs::remove_dir(&tree).unwrap();
        let result = p.merge().unwrap();
        assert!(p.done() && result.contains("removed refs/heads/"), "{result}");
        assert_eq!(std::fs::read_to_string(p.dir().join("file.txt")).unwrap(), "delivered");
    }

    #[test]
    fn manual_delivery_and_branch_selection() {
        let p = Project::new("manual");
        assert!(p.merge().unwrap_err().to_string().contains("inspect the files"));
        p.init();
        assert!(p.merge().unwrap_err().to_string().contains("no matching local branch"));
        assert!(run(&p.app, &p.group, p.card, "member", None, None).is_err());
        for slug in ["first", "second"] {
            git(p.dir(), &["branch", &format!("q/{}-{slug}", p.card)]).unwrap();
        }
        assert!(p.merge().unwrap_err().to_string().contains("multiple branches"));
        assert!(!p.done());
        let name = format!("q/{}-first", p.card);
        let result = run(&p.app, &p.group, p.card, BOSS, Some(&name), None).unwrap();
        assert!(result.contains("no worktree to remove") && p.done());
    }

    #[test]
    fn conflict_rolls_back_and_uncommitted_work_is_kept() {
        let p = Project::new("conflict");
        p.init();
        let tree = p.tree();
        commit(&tree, "source");
        commit(p.dir(), "target");
        let head = git(p.dir(), &["rev-parse", "HEAD"]).unwrap();
        std::fs::write(p.dir().join("file.txt"), "mine").unwrap();
        assert!(format!("{:#}", p.merge().unwrap_err()).contains("uncommitted files"));
        git(p.dir(), &["restore", "file.txt"]).unwrap();
        let error = format!("{:#}", p.merge().unwrap_err());
        assert!(error.contains("rolled back") && error.contains("file.txt"), "{error}");
        assert_eq!(git(p.dir(), &["rev-parse", "HEAD"]).unwrap(), head);
        assert!(clean(p.dir(), true).is_ok() && tree.is_dir() && !p.done());
    }

    #[test]
    fn untracked_main_files_only_block_a_merge_if_they_would_be_overwritten() {
        let p = Project::new("untracked");
        p.init();
        let tree = p.tree();
        std::fs::write(tree.join("new.txt"), "delivered").unwrap();
        git(&tree, &["add", "new.txt"]).unwrap();
        git(&tree, &["commit", "-qm", "deliver file"]).unwrap();
        let incoming = p.dir().join("new.txt");
        let unrelated = p.dir().join("local.txt");
        std::fs::write(&incoming, "mine").unwrap();
        std::fs::write(&unrelated, "keep").unwrap();
        assert!(format!("{:#}", p.merge().unwrap_err()).contains("new.txt"));
        assert_eq!(std::fs::read_to_string(&incoming).unwrap(), "mine");
        assert!(!p.done());
        std::fs::remove_file(&incoming).unwrap();
        p.merge().unwrap();
        assert_eq!(std::fs::read_to_string(incoming).unwrap(), "delivered");
        assert_eq!(std::fs::read_to_string(unrelated).unwrap(), "keep");
    }

    #[test]
    fn retry_cleanup_keeps_new_work_and_skips_completed_steps() {
        let p = Project::new("retry");
        p.init();
        let tree = p.tree();
        commit(&tree, "delivered");
        git(p.dir(), &["worktree", "lock", tree.to_str().unwrap()]).unwrap();
        assert!(format!("{:#}", p.merge().unwrap_err()).contains("Cleanup: incomplete"));
        assert!(p.done() && tree.is_dir());
        assert_eq!(std::fs::read_to_string(p.dir().join("file.txt")).unwrap(), "delivered");
        git(p.dir(), &["worktree", "unlock", tree.to_str().unwrap()]).unwrap();
        let pending = tree.join("draft.txt");
        std::fs::write(&pending, "draft").unwrap();
        assert!(format!("{:#}", p.merge().unwrap_err()).contains("draft.txt"));
        std::fs::remove_file(pending).unwrap();
        commit(&tree, "more");
        assert!(p.merge().unwrap_err().to_string().contains("branch and worktree kept"));
        git(p.dir(), &["merge", "--ff-only", &format!("q/{}-task", p.card)]).unwrap();
        assert!(p.merge().unwrap().contains("already in"));
        assert!(!tree.exists());
        assert!(p.merge().unwrap().contains("no matching branch"));
    }

    /// What `pnpm install` and `cargo build` leave in a worktree on Windows: paths over 260
    /// characters, read-only files and junctions (here one to a folder outside the worktree, which
    /// must survive). Git alone fails on these with "Filename too long" and leaves the folder.
    #[cfg(windows)]
    #[test]
    fn deep_read_only_and_linked_files_are_cleaned_up_in_one_run() {
        let p = Project::new("deep-tree");
        p.init();
        std::fs::write(
            p.dir().join(".gitignore"),
            "node_modules/
target/
",
        )
        .unwrap();
        git(p.dir(), &["add", ".gitignore"]).unwrap();
        git(p.dir(), &["commit", "-qm", "ignore"]).unwrap();
        let tree = p.tree();
        commit(&tree, "delivered");
        let deep = ["node_modules", ".pnpm", &"a".repeat(60), &"b".repeat(60), &"c".repeat(60), &"d".repeat(60)]
            .iter()
            .fold(tree.clone(), |p, part| p.join(part));
        std::fs::create_dir_all(&deep).unwrap();
        let file = deep.join(format!("{}.js", "e".repeat(40)));
        std::fs::write(&file, "x").unwrap();
        assert!(file.to_string_lossy().len() > 300);
        let read_only = |f: &Path| {
            let mut perms = std::fs::metadata(f).unwrap().permissions();
            perms.set_readonly(true);
            std::fs::set_permissions(f, perms).unwrap();
        };
        read_only(&file);
        std::fs::create_dir_all(tree.join("target")).unwrap();
        std::fs::write(tree.join("target").join("lock"), "x").unwrap();
        read_only(&tree.join("target").join("lock"));
        let outside = p.root.join("store");
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(outside.join("kept.txt"), "kept").unwrap();
        let link = tree.join("node_modules").join("linked");
        let made = crate::daemon::start::blocking("cmd")
            .args(["/c", "mklink", "/J", link.to_str().unwrap(), outside.to_str().unwrap()])
            .output()
            .unwrap();
        assert!(made.status.success(), "{}", String::from_utf8_lossy(&made.stderr));

        let out = p.merge().unwrap();
        assert!(out.contains("Cleanup: removed"), "{out}");
        assert!(!tree.exists());
        assert!(std::fs::read_dir(&p.root).unwrap().flatten().all(|e| !staged(&e.path())));
        assert_eq!(std::fs::read_to_string(outside.join("kept.txt")).unwrap(), "kept");
    }

    #[cfg(windows)]
    #[test]
    fn file_held_open_keeps_the_registered_tree_until_retry() {
        use std::os::windows::fs::OpenOptionsExt;
        let p = Project::new("locked-file");
        p.init();
        let tree = p.tree();
        commit(&tree, "delivered");
        let held = OpenOptions::new().read(true).share_mode(3).open(tree.join("file.txt")).unwrap();
        assert!(p.merge().unwrap().contains("still in use"), "said, not an error: it is merged");
        assert!(p.done() && tree.join(".git").is_file());
        drop(held);
        p.merge().unwrap();
        assert!(!tree.exists());
        assert!(p.app.db().merged_folders().unwrap().is_empty());
    }

    /// Who merges from inside the task's folder holds it until their shell is gone.
    #[cfg(windows)]
    #[test]
    fn a_merged_folder_somebody_stood_in_goes_after_the_turn() {
        let p = Project::new("stood-in");
        p.init();
        let tree = p.tree();
        commit(&tree, "delivered");
        let mut shell = crate::daemon::start::blocking("cmd")
            .args(["/c", "pause"])
            .current_dir(&tree)
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::null())
            .spawn()
            .unwrap();
        assert!(p.merge().unwrap().contains("still in use"));
        tidy(&p.app).unwrap();
        assert!(p.done() && tree.join("file.txt").is_file(), "still in it");
        shell.kill().unwrap();
        shell.wait().unwrap();
        // files nobody committed keep it
        std::fs::write(tree.join("late.txt"), "x").unwrap();
        tidy(&p.app).unwrap();
        assert!(tree.join("late.txt").is_file());
        std::fs::remove_file(tree.join("late.txt")).unwrap();
        tidy(&p.app).unwrap();
        assert!(!tree.exists());
        assert!(p.app.db().merged_folders().unwrap().is_empty());
        assert!(git(p.dir(), &["branch", "--list", "q/*"]).unwrap().is_empty(), "its branch too");
    }

    /// Git never moves a checkout with submodules: said as it is, and not tried again.
    #[cfg(windows)]
    #[test]
    fn a_folder_git_refuses_to_move_is_not_called_in_use() {
        let p = Project::new("submodule");
        p.init();
        let tree = p.tree();
        let other = p.dir().to_str().unwrap().to_owned();
        git(&tree, &["-c", "protocol.file.allow=always", "submodule", "add", "-q", &other, "sub"]).unwrap();
        git(&tree, &["commit", "-qm", "with a submodule"]).unwrap();
        let error = format!("{:#}", p.merge().unwrap_err());
        assert!(error.contains("Cleanup: incomplete") && error.contains("submodules"), "{error}");
        assert!(p.done() && tree.is_dir());
        assert!(p.app.db().merged_folders().unwrap().is_empty());
    }

    /// In use for more than a day: it stays, and nobody tries again.
    #[cfg(windows)]
    #[test]
    fn a_folder_held_for_a_day_is_given_up() {
        use std::os::windows::fs::OpenOptionsExt;
        let p = Project::new("held-long");
        p.init();
        let tree = p.tree();
        commit(&tree, "delivered");
        let _held = OpenOptions::new().read(true).share_mode(3).open(tree.join("file.txt")).unwrap();
        let said = p.merge().unwrap();
        assert!(said.contains("still in use") && said.contains("Permission denied"), "{said}");
        tidy(&p.app).unwrap();
        assert_eq!(p.app.db().merged_folders().unwrap().len(), 1);
        p.app.db().sql("UPDATE cards SET updated_at = '2020-01-01T00:00:00.000+08:00'");
        tidy(&p.app).unwrap();
        assert!(tree.is_dir() && p.app.db().merged_folders().unwrap().is_empty());
    }

    /// A task begun again while its folder was half deleted gets a whole one.
    #[cfg(windows)]
    #[test]
    fn a_half_deleted_folder_is_not_handed_out() {
        let p = Project::new("half-deleted");
        p.init();
        let tree = p.tree();
        commit(&tree, "delivered");
        let half = stage_removal(p.dir(), &tree).unwrap();
        std::fs::remove_file(half.join("file.txt")).unwrap();
        let said = make_worktree(&p.app, &p.group, p.card, BOSS, None, None).unwrap();
        assert!(said.contains("(new)") && !said.contains(".quattro-cleanup-"), "{said}");
        let fresh = PathBuf::from(said.lines().next().unwrap());
        assert_eq!(std::fs::read_to_string(fresh.join("file.txt")).unwrap(), "delivered");
        assert!(!half.exists() && clean(&fresh, true).is_ok());
    }

    #[test]
    fn a_merged_folder_used_again_is_left_alone() {
        let p = Project::new("used-again");
        p.init();
        let tree = p.tree();
        commit(&tree, "delivered");
        let branch = format!("q/{}-task", p.card);
        let tip = git(&tree, &["rev-parse", "HEAD"]).unwrap().trim().to_owned();
        git(p.dir(), &["merge", "-q", &branch]).unwrap();
        let repo = p.dir().to_str().unwrap().to_owned();
        let kept = MergedFolder { card: p.card, repo, branch, tip };
        let set = |status: &str| {
            let patch = CardPatch { status: Some(status.to_owned().into()), ..Default::default() };
            p.app.db().update_card(p.group.id, p.card, &patch).unwrap();
        };
        // begun again
        set("doing");
        p.app.db().keep_merged_folder(&kept).unwrap();
        tidy(&p.app).unwrap();
        assert!(tree.exists() && p.app.db().merged_folders().unwrap().is_empty());
        // a commit since
        set("done");
        commit(&tree, "more");
        p.app.db().keep_merged_folder(&kept).unwrap();
        tidy(&p.app).unwrap();
        assert!(tree.exists() && p.app.db().merged_folders().unwrap().is_empty());
    }

    fn init_repo(dir: &Path) {
        std::fs::create_dir_all(dir).unwrap();
        git(dir, &["init", "-q", "-b", "main"]).unwrap();
        git(dir, &["config", "user.name", "Test"]).unwrap();
        git(dir, &["config", "user.email", "test@example.invalid"]).unwrap();
        commit(dir, "one");
    }

    #[test]
    fn single_repo_keeps_existing_behavior_and_rejects_wrong_repo_flag() {
        let p = Project::new("single-repo-flag");
        p.init();
        let err = format!("{:#}", make_worktree(&p.app, &p.group, p.card, "lead", None, Some("other")).unwrap_err());
        assert!(err.contains("no Git repository at \"other\""), "{err}");

        let made = make_worktree(&p.app, &p.group, p.card, "lead", None, Some(".")).unwrap();
        let tree = PathBuf::from(made.lines().next().unwrap());
        commit(&tree, "two");
        let head_before = git(p.dir(), &["rev-parse", "HEAD"]).unwrap();

        let err = format!("{:#}", run(&p.app, &p.group, p.card, "lead", None, Some("other")).unwrap_err());
        assert!(err.contains("no Git repository at \"other\""), "{err}");
        assert_eq!(git(p.dir(), &["rev-parse", "HEAD"]).unwrap(), head_before);
        assert!(!p.done());

        let out = run(&p.app, &p.group, p.card, "lead", None, Some(".")).unwrap();
        assert!(p.done() && !tree.exists(), "{out}");
        assert_eq!(std::fs::read_to_string(p.dir().join("file.txt")).unwrap(), "two");
    }

    #[test]
    fn single_nested_repo_works_without_repo_flag() {
        let p = Project::new("single-nested");
        let repo_a = p.dir().join("backend");
        init_repo(&repo_a);

        let made = make_worktree(&p.app, &p.group, p.card, "lead", None, None).unwrap();
        let tree = PathBuf::from(made.lines().next().unwrap());
        assert!(made.contains("backend.worktrees/"), "{made}");
        commit(&tree, "from-nested");

        let out = p.merge().unwrap();
        assert!(p.done() && out.contains("in backend") && !tree.exists(), "{out}");
        assert_eq!(std::fs::read_to_string(repo_a.join("file.txt")).unwrap(), "from-nested");
    }

    #[test]
    fn multi_repo_names_choices_and_never_touches_wrong_repo() {
        let p = Project::new("multi-choices");
        let repo_a = p.dir().join("repo-a");
        let repo_b = p.dir().join("services").join("repo-b");
        init_repo(&repo_a);
        init_repo(&repo_b);

        let err = format!("{:#}", make_worktree(&p.app, &p.group, p.card, "lead", None, None).unwrap_err());
        assert!(err.contains("repo-a") && err.contains("services/repo-b") && err.contains("--repo"), "{err}");
        assert!(git(&repo_a, &["branch", "--list", "q/*"]).unwrap().is_empty());
        assert!(git(&repo_b, &["branch", "--list", "q/*"]).unwrap().is_empty());

        let made = make_worktree(&p.app, &p.group, p.card, "lead", None, Some("repo-a")).unwrap();
        let tree_a = PathBuf::from(made.lines().next().unwrap());
        assert!(made.contains("repo-a.worktrees/") && made.contains("(new)"), "{made}");
        assert!(git(&repo_b, &["branch", "--list", "q/*"]).unwrap().is_empty());

        // Now only repo-a has the card's branch, so omitting --repo finds it unambiguously.
        let again = make_worktree(&p.app, &p.group, p.card, "lead", None, None).unwrap();
        assert!(again.contains("repo-a.worktrees/") && again.ends_with("(already there)"), "{again}");

        commit(&tree_a, "from-a");
        let head_a = git(&repo_a, &["rev-parse", "HEAD"]).unwrap();
        let head_b = git(&repo_b, &["rev-parse", "HEAD"]).unwrap();
        std::fs::write(repo_b.join("file.txt"), "dirty-b").unwrap();

        // Explicitly choosing repo-b must fail and never touch repo-a or repo-b.
        let wrong = format!("{:#}", run(&p.app, &p.group, p.card, "lead", None, Some("services/repo-b")).unwrap_err());
        assert!(wrong.contains("no matching local branch") && wrong.contains("services/repo-b"), "{wrong}");
        assert_eq!(git(&repo_a, &["rev-parse", "HEAD"]).unwrap(), head_a);
        assert_eq!(git(&repo_b, &["rev-parse", "HEAD"]).unwrap(), head_b);
        assert_eq!(std::fs::read_to_string(repo_b.join("file.txt")).unwrap(), "dirty-b");
        assert!(tree_a.is_dir() && !p.done());

        // Omitting --repo now unambiguously merges repo-a and leaves repo-b untouched.
        let out = p.merge().unwrap();
        assert!(p.done() && out.contains("in repo-a") && !tree_a.exists(), "{out}");
        assert_eq!(std::fs::read_to_string(repo_a.join("file.txt")).unwrap(), "from-a");
        assert_eq!(git(&repo_b, &["rev-parse", "HEAD"]).unwrap(), head_b);
        assert_eq!(std::fs::read_to_string(repo_b.join("file.txt")).unwrap(), "dirty-b");

        // Retry after done skips cleanly.
        let retry = p.merge().unwrap();
        assert!(retry.contains("already done") && retry.contains("no matching branch"), "{retry}");
    }

    #[test]
    fn multi_repo_refuses_ambiguous_merge_and_keeps_card_open_until_last_repo_merges() {
        let p = Project::new("multi-both");
        let repo_a = p.dir().join("repo-a");
        let repo_b = p.dir().join("repo-b");
        init_repo(&repo_a);
        init_repo(&repo_b);

        let tree_a = PathBuf::from(
            make_worktree(&p.app, &p.group, p.card, "lead", Some("a"), Some("repo-a")).unwrap().lines().next().unwrap(),
        );
        let tree_b = PathBuf::from(
            make_worktree(&p.app, &p.group, p.card, "lead", Some("b"), Some("repo-b")).unwrap().lines().next().unwrap(),
        );
        commit(&tree_a, "from-a");
        commit(&tree_b, "from-b");

        let head_a = git(&repo_a, &["rev-parse", "HEAD"]).unwrap();
        let head_b = git(&repo_b, &["rev-parse", "HEAD"]).unwrap();

        // Ambiguous worktree without --repo lists both repos and branches.
        let wt_err = format!("{:#}", make_worktree(&p.app, &p.group, p.card, "lead", None, None).unwrap_err());
        assert!(wt_err.contains("repo-a") && wt_err.contains("repo-b") && wt_err.contains("--repo"), "{wt_err}");

        // Ambiguous merge without --repo refuses and touches neither repo.
        let err = format!("{:#}", p.merge().unwrap_err());
        assert!(err.contains("repo-a") && err.contains("repo-b") && err.contains("--repo"), "{err}");
        assert_eq!(git(&repo_a, &["rev-parse", "HEAD"]).unwrap(), head_a);
        assert_eq!(git(&repo_b, &["rev-parse", "HEAD"]).unwrap(), head_b);
        assert!(tree_a.is_dir() && tree_b.is_dir() && !p.done());

        // Ambiguous explicit --branch present in both repos refuses without touching either.
        git(&repo_a, &["branch", "shared-branch"]).unwrap();
        git(&repo_b, &["branch", "shared-branch"]).unwrap();
        let shared_err =
            format!("{:#}", run(&p.app, &p.group, p.card, "lead", Some("shared-branch"), None).unwrap_err());
        assert!(
            shared_err.contains("repo-a") && shared_err.contains("repo-b") && shared_err.contains("--repo"),
            "{shared_err}"
        );
        assert_eq!(git(&repo_a, &["rev-parse", "HEAD"]).unwrap(), head_a);
        assert_eq!(git(&repo_b, &["rev-parse", "HEAD"]).unwrap(), head_b);

        // Merging repo-a touches only repo-a and keeps the card open naming repo-b.
        let first = run(&p.app, &p.group, p.card, "lead", None, Some("repo-a")).unwrap();
        assert!(first.contains("kept open") && first.contains("repo-b") && first.contains("--repo repo-b"), "{first}");
        assert!(!p.done() && !tree_a.exists() && tree_b.is_dir());
        assert_eq!(std::fs::read_to_string(repo_a.join("file.txt")).unwrap(), "from-a");
        assert_eq!(git(&repo_b, &["rev-parse", "HEAD"]).unwrap(), head_b);

        // Now only repo-b has an unmerged branch for the card; merging closes the card.
        let second = p.merge().unwrap();
        assert!(p.done() && second.contains("in repo-b") && !tree_b.exists(), "{second}");
        assert_eq!(std::fs::read_to_string(repo_b.join("file.txt")).unwrap(), "from-b");
    }

    #[test]
    fn multi_repo_rejects_outside_missing_non_repo_and_worktree_paths() {
        let p = Project::new("multi-safety");
        let repo_a = p.dir().join("repo-a");
        let repo_b = p.dir().join("repo-b");
        let outside = p.root.join("outside");
        init_repo(&repo_a);
        init_repo(&repo_b);
        init_repo(&outside);
        std::fs::create_dir_all(p.dir().join("docs")).unwrap();
        std::fs::create_dir_all(repo_a.join("sub")).unwrap();

        // Give the outside repo a matching card branch to prove it is never touched.
        git(&outside, &["checkout", "-qb", &format!("q/{}-outside", p.card)]).unwrap();
        commit(&outside, "outside-work");
        git(&outside, &["checkout", "-q", "main"]).unwrap();
        let outside_head = git(&outside, &["rev-parse", "HEAD"]).unwrap();

        for bad in ["../outside", outside.to_str().unwrap()] {
            let wt_err = format!("{:#}", make_worktree(&p.app, &p.group, p.card, "lead", None, Some(bad)).unwrap_err());
            assert!(wt_err.contains("outside the project folder"), "{bad}: {wt_err}");
            let m_err = format!("{:#}", run(&p.app, &p.group, p.card, "lead", None, Some(bad)).unwrap_err());
            assert!(m_err.contains("outside the project folder"), "{bad}: {m_err}");
        }
        assert_eq!(git(&outside, &["rev-parse", "HEAD"]).unwrap(), outside_head);

        for missing in ["missing", "docs", "repo-a/sub"] {
            let err =
                format!("{:#}", make_worktree(&p.app, &p.group, p.card, "lead", None, Some(missing)).unwrap_err());
            assert!(
                err.contains("no Git repository") && err.contains("repo-a") && err.contains("repo-b"),
                "{missing}: {err}"
            );
        }

        // Passing a worktree path inside the project folder suggests the primary repository.
        let made = make_worktree(&p.app, &p.group, p.card, "lead", None, Some("repo-a")).unwrap();
        let wt_rel = PathBuf::from(made.lines().next().unwrap())
            .strip_prefix(canon(p.dir()))
            .unwrap()
            .to_string_lossy()
            .replace('\\', "/");
        let err = format!("{:#}", run(&p.app, &p.group, p.card, "lead", None, Some(&wt_rel)).unwrap_err());
        assert!(err.contains("worktree") && err.contains("--repo repo-a"), "{err}");
    }

    #[test]
    fn cleanup_removes_ignored_build_directory() {
        let p = Project::new("ignored-build");
        p.init();
        std::fs::write(p.dir().join(".gitignore"), "target/\n.env*\n").unwrap();
        git(p.dir(), &["add", ".gitignore"]).unwrap();
        git(p.dir(), &["commit", "-qm", "ignore build and env"]).unwrap();
        let tree = p.tree();
        commit(&tree, "delivered");

        std::fs::create_dir_all(tree.join("target")).unwrap();
        std::fs::write(tree.join("target").join("out.bin"), b"compiled").unwrap();
        // An ignored directory whose name starts with `.env.` is not a regular file.
        std::fs::create_dir_all(tree.join(".env.cache")).unwrap();
        std::fs::write(tree.join(".env.cache").join("tmp"), b"cache").unwrap();

        let out = p.merge().unwrap();
        assert!(p.done() && out.contains("Cleanup: removed"), "{out}");
        assert!(!tree.exists(), "worktree with only ignored build folders should be removed");
    }

    #[test]
    fn cleanup_refuses_to_delete_ignored_env_file_and_keeps_it_intact() {
        let p = Project::new("ignored-env");
        p.init();
        std::fs::write(p.dir().join(".gitignore"), "target/\n.env\n.env.*\n").unwrap();
        git(p.dir(), &["add", ".gitignore"]).unwrap();
        git(p.dir(), &["commit", "-qm", "ignore env"]).unwrap();
        let tree = p.tree();
        commit(&tree, "delivered");

        let env_local = tree.join(".env.local");
        std::fs::write(&env_local, "SECRET_TOKEN=keep-me\n").unwrap();
        std::fs::create_dir_all(tree.join("target")).unwrap();
        std::fs::write(tree.join("target").join("out.bin"), b"compiled").unwrap();

        let err = format!("{:#}", p.merge().unwrap_err());
        assert!(err.contains("Cleanup: incomplete") && err.contains(".env.local"), "{err}");
        assert!(p.done(), "merge and card completion still succeeded");
        assert!(tree.is_dir(), "worktree must stay intact");
        assert_eq!(std::fs::read_to_string(&env_local).unwrap(), "SECRET_TOKEN=keep-me\n");

        // Once the env file is moved away, retrying cleanup removes the worktree and branch.
        std::fs::remove_file(&env_local).unwrap();
        let retry = p.merge().unwrap();
        assert!(retry.contains("Cleanup: removed"), "{retry}");
        assert!(!tree.exists());
    }
}
