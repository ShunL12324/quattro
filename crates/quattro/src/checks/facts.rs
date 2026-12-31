//! What Quattro itself knows about a piece of work when a member hands it in or closes it: its
//! commits and files, what is not committed, which checks ran on exactly these files. Nobody fills
//! anything in but what was not tried, and nothing is refused over it.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::mpsc::RecvTimeoutError;
use std::time::Duration;

use anyhow::{Result, bail};
use git2::{BranchType, ErrorClass, ErrorCode, Repository};
use serde::{Deserialize, Serialize};

use crate::app::App;
use crate::changes::git;
use crate::checks::branch::{Commit, File, Since};
use crate::checks::passed::Pass;
use crate::model::{BOSS, Card, Group, Message, SaidKind, now};
use crate::store::{CardPatch, MessageExtra};
use crate::tasks::CardStatus;

/// So many of each list are stored; the totals count all.
const LISTED: usize = 200;
/// Names in a line.
const NAMED: usize = 4;
/// Handing in never waits longer for the facts. (A test's result does not depend on how busy the computer is.)
const WAIT: Duration = Duration::from_secs(if cfg!(test) { 300 } else { 15 });

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct Facts {
    /// The card's branch (`q/<card>-…`); `None`: it has none, `uncommitted` is the project folder's.
    pub branch: Option<String>,
    /// More branches of the same card, not looked at.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub also: Vec<String>,
    /// Commits here are not in `base`: not merged.
    pub since: Option<Since>,
    pub commits: usize,
    pub files: usize,
    pub added: u64,
    pub removed: u64,
    /// Files changed or new, not committed.
    pub uncommitted: Vec<String>,
    pub uncommitted_files: usize,
    /// Checks on exactly these files, passed (`code` 0) or failed, the newest first.
    pub checks: Vec<Pass>,
    /// Checks that failed on earlier files of the branch.
    pub failed_before: Vec<Pass>,
    /// In the member's words.
    pub not_tried: Option<String>,
    /// `quattro merge` said no, and why.
    pub refused: Option<Refused>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Refused {
    pub at: String,
    pub reason: String,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Moment {
    HandedIn,
    Merged,
    MergeRefused,
    /// Closed without a merge.
    Closed,
}

/// The facts as they were at one moment, kept with the card.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Proof {
    pub card: i64,
    pub moment: Moment,
    pub by: String,
    pub at: String,
    #[serde(flatten)]
    pub facts: Facts,
}

/// What is still not merged or not committed (`GET …/left`).
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct Left {
    /// A branch holds work that its base has not, or a repository cannot be read, so that nobody knows.
    pub unfinished: bool,
    /// Only for the second reason: there is nothing known to merge.
    #[serde(default)]
    pub only_unreadable: bool,
    pub lines: Vec<String>,
}

impl Left {
    /// What helps, for whoever is stopped by it.
    pub fn advice(&self) -> &'static str {
        if self.only_unreadable {
            "Repair the repository, or, to close without knowing, run the same command with --force."
        } else {
            "Commit and merge the work that is left (`quattro merge CARD`), or, if it is meant to stay like this, run \
             the same command with --force."
        }
    }
}

impl Facts {
    fn read(home: &Path, cwd: &Path, card: i64, selected: Option<&str>, selected_repo: Option<&str>) -> Result<Self> {
        let dir_owned =
            crate::merge::repo_for_card(cwd, card, selected, selected_repo).unwrap_or_else(|| cwd.to_path_buf());
        let repo_dir = dir_owned.as_path();
        let repo = Repository::open(repo_dir)?;
        let mut branches = of_card(&repo, card)?.into_iter();
        let branch = selected.map(str::to_owned).or_else(|| branches.next());
        let also = branches.filter(|b| Some(b) != branch.as_ref()).collect();
        let mut f = Self { branch, also, ..Self::default() };
        // (a branch checked out nowhere has nothing uncommitted)
        let dir = match &f.branch {
            Some(b) => {
                let mut since = crate::checks::branch::since_base(&repo, b)?;
                f.commits = since.commits.len();
                f.files = since.files.len();
                f.added = since.files.iter().filter_map(|f| f.added).sum();
                f.removed = since.files.iter().filter_map(|f| f.removed).sum();
                since.commits.truncate(LISTED);
                since.files.truncate(LISTED);
                f.since = Some(since);
                checkout(repo_dir, b)?
            }
            None => Some(repo_dir.to_path_buf()),
        };
        if let Some(dir) = &dir {
            f.uncommitted = uncommitted(dir)?;
            f.uncommitted_files = f.uncommitted.len();
            f.uncommitted.truncate(LISTED);
        }
        let ran = crate::checks::passed::all(home);
        if !ran.is_empty() {
            let tree = match (&dir, &f.branch) {
                (Some(dir), _) => crate::checks::passed::tree(dir),
                (None, Some(b)) => Some(repo.find_branch(b, BranchType::Local)?.get().peel_to_tree()?.id().to_string()),
                _ => None,
            };
            let (here, before): (Vec<_>, Vec<_>) =
                ran.into_iter().partition(|p| !p.tree.is_empty() && Some(&p.tree) == tree.as_ref());
            f.checks = here;
            f.failed_before = before
                .into_iter()
                .filter(|p| p.code != 0 && f.branch.as_ref() == Some(&p.branch))
                .take(LISTED)
                .collect();
        }
        Ok(f)
    }

    fn unfinished(&self) -> bool {
        self.branch.is_some() && (self.commits > 0 || self.uncommitted_files > 0)
    }

    /// Where the work is, in a few short lines.
    fn place(&self, merged: bool) -> Vec<String> {
        let mut out = vec![];
        match (&self.branch, &self.since) {
            (Some(b), Some(s)) if self.commits > 0 => {
                let moved = match s.moved_on {
                    0 => String::new(),
                    n => format!("; {} has {} since", s.base, count(n, "newer commit")),
                };
                let merged = if merged { "merged" } else { "not merged" };
                out.push(format!(
                    "branch {b}: {}, {} +{} -{}, {merged} into {}{moved}",
                    count(self.commits, "commit"),
                    count(self.files, "file"),
                    self.added,
                    self.removed,
                    s.base
                ));
            }
            (Some(b), Some(s)) => out.push(format!("branch {b}: no commit that {} has not", s.base)),
            _ => out.push("no branch for this card".into()),
        }
        if !self.also.is_empty() {
            out.push(format!("more branches of this card: {}", some(&self.also, self.also.len())));
        }
        if self.uncommitted_files > 0 {
            let place = if self.branch.is_some() { "" } else { " in the project folder" };
            let n = count(self.uncommitted_files, "file");
            out.push(format!("NOT COMMITTED{place}: {n} ({})", some(&self.uncommitted, self.uncommitted_files)));
        }
        if let Some(r) = &self.refused {
            out.push(format!("quattro merge was refused at {}: {}", r.at.get(11..16).unwrap_or(&r.at), r.reason));
        }
        out
    }

    /// All of it in a few short lines, for whoever looks at the work.
    fn lines(&self, merged: bool) -> Vec<String> {
        let mut out = self.place(merged);
        // (one line for each check, its latest run)
        let latest = |runs: &[Pass], ok: bool| {
            let mut seen: Vec<(String, String)> = vec![];
            for p in runs.iter().filter(|p| (p.code == 0) == ok) {
                if !seen.iter().any(|(what, _)| *what == p.what) {
                    let who = if p.member.is_empty() { String::new() } else { format!(", {}", p.member) };
                    seen.push((p.what.clone(), format!("{} ({}{who})", p.what, clock(p.at))));
                }
            }
            seen
        };
        let list = |runs: &[(String, String)]| {
            let texts: Vec<String> = runs.iter().map(|(_, text)| text.clone()).collect();
            some(&texts, texts.len())
        };
        let (passed, failed) = (latest(&self.checks, true), latest(&self.checks, false));
        if !passed.is_empty() {
            out.push(format!("passed on exactly these files: {}", list(&passed)));
        }
        if !failed.is_empty() {
            out.push(format!("FAILED on exactly these files: {}", list(&failed)));
        }
        if self.checks.is_empty() && (self.branch.is_some() || self.uncommitted_files > 0) {
            out.push("no check known for these files".into());
        }
        // (what passes now is no news)
        let mut before = latest(&self.failed_before, false);
        before.retain(|(what, _)| !passed.iter().chain(&failed).any(|(now, _)| now == what));
        if !before.is_empty() {
            out.push(format!("failed on earlier files, not run since: {}", list(&before)));
        }
        if let Some(t) = &self.not_tried {
            out.push(format!("not tried: {t}"));
        }
        out
    }

    fn in_full(&self, merged: bool) -> Vec<String> {
        let mut out = self.lines(merged);
        let lines = |n: Option<u64>| n.map_or("?".into(), |n| n.to_string());
        if let Some(s) = &self.since {
            out.extend(s.commits.iter().map(|Commit { id, subject }| format!("{id} {subject}")));
            let file = |File { path, added, removed }: &File| format!("{path} +{} -{}", lines(*added), lines(*removed));
            out.extend(s.files.iter().map(file));
        }
        out
    }
}

impl Proof {
    /// Everything, for who asks for it (`quattro card show`).
    pub fn in_full(&self) -> String {
        let how = match self.moment {
            Moment::HandedIn => "handed in",
            Moment::Merged => "merged",
            Moment::MergeRefused => "refused by quattro merge",
            Moment::Closed => "closed without a merge",
        };
        let at = self.at.get(..16).unwrap_or(&self.at).replace('T', " ");
        let facts = self.facts.in_full(self.moment == Moment::Merged);
        format!("What Quattro knew when it was {how} ({}, {at}):\n- {}", self.by, facts.join("\n- "))
    }
}

fn count(n: usize, what: &str) -> String {
    format!("{n} {what}{}", if n == 1 { "" } else { "s" })
}

/// The first few of a list of `all`.
fn some(list: &[String], all: usize) -> String {
    let shown = list.iter().take(NAMED).cloned().collect::<Vec<_>>().join(", ");
    if all > NAMED { format!("{shown} and {} more", all - NAMED) } else { shown }
}

pub fn clock(at: i64) -> String {
    let at = chrono::DateTime::from_timestamp(at, 0).unwrap_or_default().with_timezone(&chrono::Local);
    let today = at.date_naive() == chrono::Local::now().date_naive();
    at.format(if today { "%H:%M" } else { "%m-%d %H:%M" }).to_string()
}

/// The branches made for a card, the one with the newest commit first.
fn of_card(repo: &Repository, card: i64) -> Result<Vec<String>> {
    let mut all = vec![];
    for r in repo.references_glob(&format!("refs/heads/q/{card}-*"))? {
        let r = r?;
        all.push((std::cmp::Reverse(r.peel_to_commit()?.time().seconds()), r.shorthand()?.to_string()));
    }
    all.sort();
    Ok(all.into_iter().map(|(_, name)| name).collect())
}

/// Where a branch is checked out.
fn checkout(dir: &Path, branch: &str) -> Result<Option<PathBuf>> {
    let list = git(dir, &["worktree", "list", "--porcelain"])?;
    let line = format!("branch refs/heads/{branch}");
    let tree = list.split("\n\n").find(|t| t.lines().any(|l| l == line));
    let path = tree.and_then(|t| t.lines().find_map(|l| l.strip_prefix("worktree "))).map(PathBuf::from);
    Ok(path.filter(|p| p.is_dir()))
}

/// (Quattro's own folder is no part of the work.)
fn uncommitted(dir: &Path) -> Result<Vec<String>> {
    let raw =
        git(dir, &["status", "--porcelain", "-z", "--untracked-files=all", "--", ":/", ":(exclude,top).quattro"])?;
    let mut fields = raw.split_terminator('\0');
    let mut out = vec![];
    while let Some(f) = fields.next() {
        let (Some(state), Some(path)) = (f.get(..2), f.get(3..)) else { continue };
        out.push(path.to_string());
        if state.contains(['R', 'C']) {
            fields.next(); // the old name
        }
    }
    Ok(out)
}

/// The facts of a card now; `None` outside a git repository, or when they cannot be read (the log says why).
fn now_of(app: &App, group: &Group, card: i64, selected: Option<&str>, selected_repo: Option<&str>) -> Option<Facts> {
    match read_within(app, group, card, selected, selected_repo, WAIT) {
        Ok(facts) => Some(facts),
        Err(e) => {
            if !no_repository(&e) {
                eprintln!("quattro: the facts of #card-{card} are not known: {e:#}");
            }
            None
        }
    }
}

fn no_repository(e: &anyhow::Error) -> bool {
    e.downcast_ref::<git2::Error>()
        .is_some_and(|e| e.class() == ErrorClass::Repository && e.code() == ErrorCode::NotFound)
}

fn read_within(
    app: &App,
    group: &Group,
    card: i64,
    selected: Option<&str>,
    selected_repo: Option<&str>,
    limit: Duration,
) -> Result<Facts> {
    let (send, wait) = std::sync::mpsc::channel();
    let (home, cwd) = (app.cfg.home.clone(), PathBuf::from(&group.cwd));
    let selected = selected.map(str::to_owned);
    let selected_repo = selected_repo.map(str::to_owned);
    std::thread::spawn(move || {
        // nobody listens any more once the wait is over
        let _ = send.send(Facts::read(&home, &cwd, card, selected.as_deref(), selected_repo.as_deref()));
    });
    let mut facts = match wait.recv_timeout(limit) {
        Ok(read) => read?,
        Err(RecvTimeoutError::Timeout) => bail!("git took longer than {limit:?}"),
        Err(RecvTimeoutError::Disconnected) => bail!("reading them broke off"),
    };
    let last = app.db().proofs(group.id, Some(card))?.into_iter().next();
    if facts.unfinished() {
        facts.refused =
            last.filter(|p| p.moment != Moment::Merged && p.facts.branch == facts.branch).and_then(|p| p.facts.refused);
    }
    Ok(facts)
}

fn keep(app: &App, card: i64, moment: Moment, by: &str, facts: Facts) {
    let proof = Proof { card, moment, by: by.into(), at: now(), facts };
    if let Err(e) = app.db().add_proof(&proof) {
        eprintln!("quattro: the facts of #card-{card} are not kept: {e:#}");
    }
}

/// What a card's hand-in says: the lines, and what is kept once it went through.
fn hand_in(app: &App, group: &Group, card: i64, not_tried: Option<String>) -> (Vec<String>, Option<Facts>) {
    let not_tried = not_tried.map(|t| t.trim().to_string()).filter(|t| !t.is_empty());
    let Some(mut facts) = now_of(app, group, card, None, None) else {
        // (no repository: only what the member says)
        let Some(t) = not_tried else { return (vec![], None) };
        return (vec![format!("not tried: {t}")], Some(Facts { not_tried: Some(t), ..Facts::default() }));
    };
    facts.not_tried = not_tried;
    let mut lines = facts.lines(false);
    if facts.not_tried.is_none() {
        lines.push("not tried: nothing said".into());
    }
    if facts.commits > 0 {
        lines.push(format!("commits and files: quattro card show {card}"));
    }
    (lines, Some(facts))
}

/// Posts a message; one that hands in a step takes the facts along.
pub fn post(app: &Arc<App>, group: &Group, sender: &str, text: &str, extra: &MessageExtra) -> Result<Message> {
    let mut extra = extra.clone();
    let Some(card) = resolve_hand_in(app, group, sender, &mut extra)? else {
        extra.facts.extend(extra.not_tried.take().map(|t| format!("not tried: {}", t.trim())));
        return app.post(group.id, sender, text, &extra);
    };
    let (lines, facts) = hand_in(app, group, card, extra.not_tried.take());
    extra.facts = lines;
    let m = app.post(group.id, sender, text, &extra)?;
    if let Some(f) = facts {
        keep(app, card, Moment::HandedIn, sender, f);
    }
    Ok(m)
}

/// Pin the inferred card before reading Git, so posting rechecks ownership of that same card.
fn resolve_hand_in(app: &App, group: &Group, sender: &str, extra: &mut MessageExtra) -> Result<Option<i64>> {
    let Some(step) = extra.step.as_mut().filter(|s| s.kind == SaidKind::Finished && sender != BOSS) else {
        return Ok(None);
    };
    let db = app.db();
    step.card = crate::work::plan(&db, group, &db.members(group.id)?, sender, step, &[])?.said.card;
    Ok(step.card)
}

/// Changes a card; one handed back to the lead, or closed, keeps the facts.
pub fn change(app: &Arc<App>, group: &Group, by: &str, id: i64, mut patch: CardPatch) -> Result<Card> {
    let before = app.db().card(group.id, id)?;
    let lead = app.db().lead(group.id)?.name;
    let closes =
        (patch.status == Some(CardStatus::Done) || patch.dropped.is_some()) && before.status != CardStatus::Done;
    let to_lead = patch.assignee.as_deref().is_some_and(|a| a.trim_start_matches('@') == lead);
    let handed =
        to_lead && by != lead && before.assignee.as_deref() == Some(by) && before.status != CardStatus::Done && !closes;
    if !handed {
        let card = app.update_card(group.id, by, id, patch)?;
        if closes {
            closed_later(app, group, by, vec![id]);
        }
        return Ok(card);
    }
    let (lines, facts) = hand_in(app, group, id, patch.not_tried.take());
    patch.facts = lines;
    let card = app.update_card(group.id, by, id, patch)?;
    if let Some(f) = facts {
        keep(app, id, Moment::HandedIn, by, f);
    }
    Ok(card)
}

/// Keeps the facts of cards just closed (closing changes nothing of them: nobody waits).
pub fn closed_later(app: &Arc<App>, group: &Group, by: &str, cards: Vec<i64>) {
    let (app, group, by) = (app.clone(), group.clone(), by.to_string());
    std::thread::spawn(move || cards.iter().for_each(|id| closed(&app, &group, &by, *id)));
}

fn closed(app: &App, group: &Group, by: &str, id: i64) {
    if let Some(f) = now_of(app, group, id, None, None).filter(|f| f.branch.is_some()) {
        keep(app, id, Moment::Closed, by, f);
    }
}

/// `quattro merge`: what went in is kept, or why it did not.
pub fn merge(app: &App, group: &Group, id: i64, by: &str, branch: Option<&str>, repo: Option<&str>) -> Result<String> {
    let was_done = app.db().card(group.id, id)?.status == CardStatus::Done;
    let facts = now_of(app, group, id, branch, repo).filter(|f| f.branch.is_some() && !was_done);
    let report = crate::merge::run(app, group, id, by, branch, repo);
    let done = app.db().card(group.id, id)?.status == CardStatus::Done;
    if let Some(mut f) = facts {
        if done || report.is_ok() {
            f.refused = None;
            keep(app, id, Moment::Merged, by, f);
        } else if let Err(e) = &report {
            let reason = format!("{e:#}").split_whitespace().collect::<Vec<_>>().join(" ");
            f.refused = Some(Refused { at: now(), reason: reason.chars().take(300).collect() });
            keep(app, id, Moment::MergeRefused, by, f);
        }
    }
    report
}

/// The card's branch that holds work its base has not, or files not committed; `None`: nothing to merge.
pub fn unmerged(cwd: &Path, card: i64) -> Result<Option<String>> {
    for dir in crate::merge::project_repos(cwd) {
        // (`left` says which cannot be opened, before the card is closed)
        let Ok(repo) = Repository::open(&dir) else { continue };
        for branch in of_card(&repo, card)? {
            let committed = !crate::checks::branch::since_base(&repo, &branch)?.commits.is_empty();
            if committed || checkout(&dir, &branch)?.is_some_and(|wt| uncommitted(&wt).is_ok_and(|f| !f.is_empty())) {
                return Ok(Some(branch));
            }
        }
    }
    Ok(None)
}

/// What of a card, or of every card of the chat, is not merged or not committed.
pub fn left(app: &App, group: &Group, card: Option<i64>) -> Result<Left> {
    let cards = match card {
        Some(id) => vec![app.db().card(group.id, id)?.id],
        None => app.db().cards_light(group.id)?.into_iter().map(|c| c.id).collect(),
    };
    let mut left = Left::default();
    for (dir, e) in crate::merge::unreadable_repos(Path::new(&group.cwd)) {
        let why = format!("{e:#}").split_whitespace().collect::<Vec<_>>().join(" ");
        (left.unfinished, left.only_unreadable) = (true, true);
        left.lines.push(format!(
            "Quattro cannot read the repository {}, so it does not know whether work there is not merged: {why}",
            dir.display()
        ));
    }
    let Ok(repo) = Repository::open(&group.cwd) else { return Ok(left) };
    for id in cards {
        let branches = of_card(&repo, id)?;
        if branches.is_empty()
            && card.is_some()
            && let Some(f) = now_of(app, group, id, None, None).filter(|f| f.uncommitted_files > 0)
        {
            left.lines.extend(f.place(false));
        }
        for branch in branches {
            if let Some(mut f) = now_of(app, group, id, Some(&branch), None).filter(Facts::unfinished) {
                f.also.clear(); // each unfinished branch has its own entry here
                (left.unfinished, left.only_unreadable) = (true, false);
                left.lines.extend(f.place(false).into_iter().map(|l| format!("#card-{id}: {l}")));
            }
        }
    }
    // (work done without a branch lies there)
    if card.is_none() {
        let files = uncommitted(Path::new(&group.cwd)).unwrap_or_default();
        if !files.is_empty() {
            let n = count(files.len(), "file");
            left.lines.push(format!("not committed in the project folder: {n} ({})", some(&files, files.len())));
        }
    }
    Ok(left)
}

/// Closes a thread; the chat it came from hears what of its work is not merged or not committed.
pub fn close_thread(app: &App, group: &Group, by: &str, result: &str, force: bool) -> Result<Group> {
    let left = left(app, group, None).unwrap_or_default();
    // (files in the project folder alone may be anybody's)
    let lines = if left.unfinished || by != BOSS { left.lines } else { vec![] };
    app.close_thread_with(group.id, by, result, force, &lines)
}

/// The facts that came with a message (its own, or a notice's), as lines under it.
pub fn of_message(m: &Message) -> String {
    let Some(meta) = &m.meta else { return String::new() };
    let facts = meta["facts"].as_array().or_else(|| meta["params"]["facts"].as_array());
    let lines: Vec<&str> = facts.into_iter().flatten().filter_map(|l| l.as_str()).collect();
    if lines.is_empty() {
        return String::new();
    }
    format!("\n      What Quattro knows:\n      - {}", lines.join("\n      - "))
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;
    use crate::app::Config;
    use crate::checks::branch::tests::{commit, repo};
    use crate::model::Said;
    use crate::store::{MemberConfig, Store};

    /// A project in a repository, and a thread with kai's step whose branch is checked out in `tree`.
    struct Work {
        home: tempfile::TempDir,
        tree: PathBuf,
        app: Arc<App>,
        main: Group,
        thread: Group,
        card: i64,
    }

    fn work() -> Work {
        let (home, dir, tree) = repo();
        for (key, value) in [("user.name", "t"), ("user.email", "t@t")] {
            git(&dir, &["config", key, value]).unwrap();
        }
        let token = "local".to_string();
        let cfg = Config { home: home.path().into(), port: 0, max_running: 16, bin: PathBuf::new(), token };
        let app = App::new(cfg, Store::memory());
        let main = {
            let db = app.db();
            let g = db.create_group("demo", &dir.to_string_lossy()).unwrap();
            let claude = MemberConfig { engine: Some("claude".into()), ..Default::default() };
            db.create_member(g.id, "lead", true, &claude).unwrap();
            db.create_member(g.id, "kai", false, &claude).unwrap();
            g
        };
        let to = crate::work::To { title: "Links".into(), goal: "They work.".into(), ..Default::default() };
        let thread = app.open_thread(main.id, "lead", &to).unwrap();
        let card = app.create_card(thread.id, "lead", "Links", "", Some("kai"), None, &[]).unwrap().id;
        git(&tree, &["branch", "-m", &format!("q/{card}-links")]).unwrap();
        Work { home, tree, app, main, thread, card }
    }

    impl Work {
        fn now(&self) -> Facts {
            read_within(&self.app, &self.thread, self.card, None, None, WAIT).unwrap()
        }

        /// A check of the member's ended with `code`, on the files as they are.
        fn ran(&self, cmd: &str, code: i32) {
            let words: Vec<String> = cmd.split(' ').map(String::from).collect();
            let check = crate::checks::passed::Check::of(self.home.path(), &self.tree, &words).unwrap();
            let at = chrono::Utc::now().timestamp();
            let run = Pass { member: "kai".into(), what: cmd.into(), at, took: 1, code, ..Pass::default() };
            if code == 0 { check.remember(&run) } else { check.failed(&run, true) }.unwrap();
        }

        fn proofs(&self) -> Vec<Proof> {
            self.app.db().proofs(self.thread.id, Some(self.card)).unwrap()
        }

        fn last(&self, group: &Group) -> Message {
            self.app.db().messages(group.id, 0, None, 1).unwrap().pop().unwrap()
        }
    }

    fn has(lines: &[String], text: &str) -> bool {
        lines.iter().any(|l| l.contains(text))
    }

    #[test]
    fn facts_that_cannot_be_read_say_why() {
        let w = work();
        let slow = read_within(&w.app, &w.thread, w.card, None, None, Duration::ZERO).unwrap_err();
        assert!(slow.to_string().contains("took longer"), "{slow:#}");
        assert!(!no_repository(&slow));

        let elsewhere = tempfile::tempdir().unwrap();
        let group = Group { cwd: elsewhere.path().to_string_lossy().into(), ..w.thread.clone() };
        assert!(no_repository(&read_within(&w.app, &group, w.card, None, None, WAIT).unwrap_err()));
    }

    #[test]
    fn what_is_known_of_a_branch() {
        let w = work();
        let nothing = w.now();
        assert!(!nothing.unfinished(), "{nothing:?}");
        assert!(has(&nothing.lines(false), "no check known for these files"));

        w.ran("cargo test", 101);
        w.ran("cargo clippy", 1);
        std::fs::rename(w.tree.join("old.txt"), w.tree.join("new.txt")).unwrap();
        commit(&w.tree, &[("a.txt", "one\n2\n")], "links");
        let f = w.now();
        assert_eq!((f.commits, f.files, f.added, f.removed), (1, 2, 1, 1));
        let lines = f.lines(false);
        assert!(has(&lines, "1 commit, 2 files +1 -1, not merged into main"), "{lines:?}");
        assert!(has(&lines, "no check known for these files"), "{lines:?}");
        assert!(has(&lines, "failed on earlier files, not run since: "), "{lines:?}");

        // Files managed by Quattro are excluded from the hand-in.
        std::fs::create_dir_all(w.tree.join(".quattro")).unwrap();
        std::fs::write(w.tree.join(".quattro/local.txt"), "local").unwrap();
        // changed and new files count, each once and by its new name
        std::fs::write(w.tree.join("a.txt"), "x").unwrap();
        std::fs::write(w.tree.join("n.txt"), "x").unwrap();
        git(&w.tree, &["mv", "new.txt", "newer.txt"]).unwrap();
        w.ran("cargo test", 0);
        w.ran("cargo fmt --check", 1);
        let f = w.now();
        let mut files = f.uncommitted.clone();
        files.sort();
        assert_eq!(files, ["a.txt", "n.txt", "newer.txt"]);
        let lines = f.lines(false);
        assert!(has(&lines, "NOT COMMITTED: 3 files"), "{lines:?}");
        assert!(has(&lines, "passed on exactly these files: cargo test"), "{lines:?}");
        assert!(has(&lines, "FAILED on exactly these files: cargo fmt"), "{lines:?}");
        let before = lines.iter().find(|l| l.starts_with("failed on earlier files")).unwrap();
        assert!(before.contains("cargo clippy") && !before.contains("cargo test"), "passes now: {before}");
    }

    #[test]
    fn a_step_handed_in_takes_the_facts_along() {
        let w = work();
        commit(&w.tree, &[("a.txt", "one\n2\n")], "links");
        let said = Said { kind: SaidKind::Finished, card: None, answers: None };
        let extra = MessageExtra { step: Some(said), not_tried: Some(" Safari ".into()), ..Default::default() };
        let m = post(&w.app, &w.thread, "kai", "The links work.", &extra).unwrap();
        let read = crate::work::prompts::format_message(&m, true);
        assert!(read.contains("What Quattro knows:") && read.contains("not merged into main"), "{read}");
        assert!(read.contains("not tried: Safari"), "{read}");
        let kept = w.proofs();
        assert_eq!((kept.len(), kept[0].moment, kept[0].by.as_str()), (1, Moment::HandedIn, "kai"));
        assert_eq!((kept[0].facts.commits, kept[0].facts.not_tried.as_deref()), (1, Some("Safari")));

        // an ordinary message has none
        let m = post(&w.app, &w.thread, "kai", "Hello", &MessageExtra::default()).unwrap();
        assert_eq!(of_message(&m), "");
    }

    #[test]
    fn reassignment_while_collecting_facts_cannot_hand_in_a_different_card() {
        let w = work();
        let said = Said { kind: SaidKind::Finished, card: None, answers: None };
        let mut extra = MessageExtra { step: Some(said), ..Default::default() };
        assert_eq!(resolve_hand_in(&w.app, &w.thread, "kai", &mut extra).unwrap(), Some(w.card));
        let patch = CardPatch { assignee: Some("lead".into()), ..Default::default() };
        w.app.update_card(w.thread.id, "lead", w.card, patch).unwrap();
        let next = w.app.create_card(w.thread.id, "lead", "Next", "", Some("kai"), None, &[]).unwrap();
        assert!(w.app.post(w.thread.id, "kai", "Done", &extra).is_err());
        assert!(!w.app.db().card(w.thread.id, next.id).unwrap().handed_in());
    }

    #[test]
    fn a_card_handed_back_tells_the_lead() {
        let w = work();
        commit(&w.tree, &[("a.txt", "one\n2\n")], "links");
        let back = CardPatch { assignee: Some("lead".into()), ..Default::default() };
        change(&w.app, &w.thread, "kai", w.card, back).unwrap();
        let read = crate::work::prompts::format_message(&w.last(&w.thread), true);
        assert!(read.contains("1 commit, 1 file +1 -1"), "{read}");
        assert!(read.contains("not tried: nothing said"), "said, not refused: {read}");
        assert_eq!(w.proofs()[0].moment, Moment::HandedIn);
    }

    #[test]
    fn its_owner_closes_a_card_with_nothing_to_merge() {
        let w = work();
        let done = || CardPatch { status: Some(CardStatus::Done), ..Default::default() };
        let refused = |by: &str| {
            let e = change(&w.app, &w.thread, by, w.card, done()).unwrap_err();
            e.downcast_ref::<crate::coded::Coded>().unwrap().code
        };
        std::fs::write(w.tree.join("n.txt"), "x").unwrap();
        assert_eq!(refused("kai"), "card_done_unmerged", "not committed");
        commit(&w.tree, &[("a.txt", "one\n2\n")], "links");
        assert_eq!(refused("kai"), "card_done_unmerged", "not merged");
        merge(&w.app, &w.thread, w.card, "lead", None, None).unwrap();
        let again = CardPatch { status: Some(CardStatus::Doing), ..Default::default() };
        change(&w.app, &w.thread, "lead", w.card, again).unwrap();
        assert_eq!(change(&w.app, &w.thread, "kai", w.card, done()).unwrap().status, CardStatus::Done);
    }

    #[test]
    fn older_branch_work_remains_visible_and_an_explicit_merge_records_its_branch() {
        let w = work();
        let dir = Path::new(&w.thread.cwd);
        let branch = format!("q/{}-links", w.card);
        // At the same commit the alphabetically earlier branch sorts first.
        git(dir, &["branch", &format!("q/{}-first", w.card)]).unwrap();
        std::fs::write(w.tree.join("draft.txt"), "work").unwrap();
        let pending = left(&w.app, &w.thread, None).unwrap();
        assert!(pending.unfinished && has(&pending.lines, "draft.txt"), "{pending:?}");
        // A manually named branch is also selectable even though it has no card prefix.
        git(&w.tree, &["branch", "-m", &branch, "manual-review"]).unwrap();
        commit(&w.tree, &[("draft.txt", "ready")], "reviewed");
        merge(&w.app, &w.thread, w.card, "lead", Some("manual-review"), None).unwrap();
        let proof = &w.proofs()[0];
        assert_eq!(proof.moment, Moment::Merged);
        assert_eq!(proof.facts.branch.as_deref(), Some("manual-review"));
        assert_eq!(proof.facts.commits, 1);
    }

    #[test]
    fn a_refused_merge_stays_known_until_it_goes_in() {
        let w = work();
        let dir = PathBuf::from(&w.thread.cwd);
        commit(&w.tree, &[("a.txt", "one\n2\n")], "links");
        commit(&dir, &[("a.txt", "one\n3\n")], "elsewhere");
        assert!(merge(&w.app, &w.thread, w.card, "lead", None, None).is_err());
        let refused = w.proofs()[0].clone();
        assert_eq!(refused.moment, Moment::MergeRefused);
        assert!(!refused.facts.refused.unwrap().reason.is_empty());

        // who closes hears it, and so does the chat the work came from
        let left = left(&w.app, &w.thread, Some(w.card)).unwrap();
        assert!(left.unfinished && has(&left.lines, "not merged into main; main has 1 newer commit since"), "{left:?}");
        assert!(left.advice().contains("`quattro merge CARD`"), "{left:?}");
        assert!(has(&left.lines, "quattro merge was refused at"), "{left:?}");
        closed(&w.app, &w.thread, "lead", w.card);
        let kept = &w.proofs()[0];
        assert!(kept.moment == Moment::Closed && kept.facts.refused.is_some());
        assert!(kept.in_full().contains("not merged into main"), "{}", kept.in_full());

        // it goes in: the proof stays when the branch is gone
        git(&dir, &["reset", "-q", "--hard", "HEAD~1"]).unwrap();
        merge(&w.app, &w.thread, w.card, "lead", None, None).unwrap();
        let kept = &w.proofs()[0];
        assert_eq!((kept.moment, kept.facts.commits, &kept.facts.refused), (Moment::Merged, 1, &None));
        assert!(kept.in_full().contains(", merged into main"), "{}", kept.in_full());
        assert!(!super::left(&w.app, &w.thread, None).unwrap().unfinished);
    }

    #[test]
    fn a_thread_closed_over_work_that_is_not_merged_says_so() {
        let w = work();
        commit(&w.tree, &[("a.txt", "one\n2\n")], "links");
        std::fs::write(w.tree.join("n.txt"), "x").unwrap();
        close_thread(&w.app, &w.thread, "lead", "The links work", true).unwrap();
        let read = crate::work::prompts::format_message(&w.last(&w.main), true);
        assert!(read.contains("not merged into main") && read.contains("NOT COMMITTED: 1 file (n.txt)"), "{read}");
    }

    #[tokio::test]
    async fn the_app_reads_the_facts() {
        let w = work();
        commit(&w.tree, &[("a.txt", "one\n2\n")], "links");
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}/api/groups/{}", listener.local_addr().unwrap(), w.thread.id);
        let router = crate::api::router(w.app.clone());
        tokio::spawn(async move { axum::serve(listener, router).await });
        let client = reqwest::Client::new();
        let get = async |path: String| -> Value {
            let res = client.get(format!("{base}{path}")).bearer_auth("local").send().await.unwrap();
            assert_eq!(res.status().as_u16(), 200, "{path}");
            res.json().await.unwrap()
        };
        assert_eq!(get(format!("/cards/{}/facts", w.card)).await, json!([]));
        assert_eq!(get(format!("/left?card={}", w.card)).await["unfinished"], true);

        let step = json!({ "kind": "finished", "card": w.card });
        let done = json!({ "sender": "kai", "text": "Done.", "step": step, "not_tried": "Safari" });
        let res = client.post(format!("{base}/messages")).bearer_auth("local").json(&done).send().await.unwrap();
        let (status, m) = (res.status().as_u16(), res.json::<Value>().await.unwrap());
        assert_eq!(status, 200, "{m}");
        assert!(m["meta"]["facts"].as_array().is_some_and(|l| !l.is_empty()), "{m}");
        let kept = get(format!("/cards/{}/facts", w.card)).await;
        assert_eq!((&kept[0]["moment"], &kept[0]["not_tried"]), (&json!("handed_in"), &json!("Safari")));
        assert_eq!(kept[0]["since"]["files"], json!([{ "path": "a.txt", "added": 1, "removed": 1 }]));
        assert_eq!(get("/facts".into()).await, kept);
    }

    #[test]
    fn a_repository_that_cannot_be_read_is_said_and_not_taken_for_finished() {
        // a format that no Git library knows: it is there, but opening it is refused
        let refuse = |dir: &Path| git(dir, &["config", "core.repositoryformatversion", "99"]).unwrap();
        let w = work();
        commit(&w.tree, &[("a.txt", "one\n2\n")], "links");
        refuse(Path::new(&w.thread.cwd));
        for card in [Some(w.card), None] {
            let left = left(&w.app, &w.thread, card).unwrap();
            assert!(left.unfinished && left.lines.len() == 1, "{left:?}");
            // (a merge would fail there too)
            assert!(left.advice().starts_with("Repair the repository") && !left.advice().contains("merge"));
            assert!(has(&left.lines, "cannot read the repository") && has(&left.lines, "version"), "{left:?}");
        }
        // it informs: closing goes on, and the chat it came from hears it
        let done = CardPatch { status: Some(CardStatus::Done), ..Default::default() };
        assert_eq!(change(&w.app, &w.thread, "kai", w.card, done).unwrap().status, CardStatus::Done);
        close_thread(&w.app, &w.thread, "lead", "The links work", true).unwrap();
        let read = crate::work::prompts::format_message(&w.last(&w.main), true);
        assert!(read.contains("cannot read the repository"), "{read}");

        // one inside the project folder too; a folder without any, and what is left of a removed one, are silent
        let folder = tempfile::tempdir().unwrap();
        let group = Group { cwd: folder.path().to_string_lossy().into(), ..w.main.clone() };
        let inner = folder.path().join("inner");
        std::fs::create_dir_all(&inner).unwrap();
        std::fs::write(inner.join(".git"), "gitdir: ../gone").unwrap();
        assert_eq!(left(&w.app, &group, None).unwrap(), Left::default());
        std::fs::remove_file(inner.join(".git")).unwrap();
        git(&inner, &["init", "-q"]).unwrap();
        assert_eq!(left(&w.app, &group, None).unwrap(), Left::default());
        refuse(&inner);
        let left = left(&w.app, &group, None).unwrap();
        assert!(left.unfinished && has(&left.lines, "inner"), "{left:?}");
    }

    #[test]
    fn multi_repo_unmerged_check_and_merge_proof() {
        let home = tempfile::tempdir().unwrap();
        let workspace = home.path().join("workspace");
        let repo_a = workspace.join("repo-a");
        let repo_b = workspace.join("repo-b");
        for dir in [&repo_a, &repo_b] {
            std::fs::create_dir_all(dir).unwrap();
            git(dir, &["init", "-q", "-b", "main"]).unwrap();
            git(dir, &["config", "user.name", "t"]).unwrap();
            git(dir, &["config", "user.email", "t@t"]).unwrap();
            commit(dir, &[("a.txt", "one\n")], "init");
        }
        let cfg =
            Config { home: home.path().into(), port: 0, max_running: 4, bin: PathBuf::new(), token: "local".into() };
        let app = App::new(cfg, Store::memory());
        let group = {
            let db = app.db();
            let g = db.create_group("multi", &workspace.to_string_lossy()).unwrap();
            let claude = MemberConfig { engine: Some("claude".into()), ..Default::default() };
            db.create_member(g.id, "lead", true, &claude).unwrap();
            db.create_member(g.id, "kai", false, &claude).unwrap();
            g
        };
        let card = app.create_card(group.id, "lead", "Multi work", "", Some("kai"), None, &[]).unwrap().id;
        let made = crate::merge::make_worktree(&app, &group, card, "kai", None, Some("repo-a")).unwrap();
        let tree = PathBuf::from(made.lines().next().unwrap());
        commit(&tree, &[("a.txt", "two\n")], "change in repo-a");

        assert!(unmerged(&workspace, card).unwrap().is_some());
        let done = CardPatch { status: Some(CardStatus::Done), ..Default::default() };
        let err = change(&app, &group, "kai", card, done).unwrap_err();
        assert_eq!(err.downcast_ref::<crate::coded::Coded>().unwrap().code, "card_done_unmerged");

        merge(&app, &group, card, "lead", None, Some("repo-a")).unwrap();
        assert!(unmerged(&workspace, card).unwrap().is_none());
        let proofs = app.db().proofs(group.id, Some(card)).unwrap();
        assert_eq!((proofs.len(), proofs[0].moment, proofs[0].facts.commits), (1, Moment::Merged, 1));
    }
}
