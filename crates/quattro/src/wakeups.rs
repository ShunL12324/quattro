//! "Wake me later": a member sets a wake-up and ends its turn; the daemon keeps it and posts a
//! notice that wakes that member, at a time or when a command it runs now and then succeeds.
//!
//! - No model runs while waiting: only the check command, one at a time per wake-up, in a process of
//!   its own that outlives the daemon (crate::runtime::checks). A check may take as long as it needs
//!   (a build, days of watching): the next one starts once it has ended. Cancelling the wake-up stops
//!   it with everything it started.
//! - `--when` fires once; `--watch` goes on until it is stopped or its end date. What is told of the
//!   checks, and when: [`watch`].
//! - On Windows a check's bare `bash` / `sh` is Git Bash: the one on PATH is often WSL's launcher,
//!   where the `C:/…` paths a check names do not exist.
//! - Kept in the database: a restart or a handover goes on with them; a time missed while no
//!   daemon ran fires at start and says so.

mod repeat;
mod watch;
pub use repeat::Repeat;
pub use watch::{Cause, Gap, Say, State};

use std::collections::{BTreeMap, HashSet};
use std::path::Path;
use std::process::Stdio;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use anyhow::{Result, bail};
use chrono::{DateTime, Local};
use rusqlite::Row;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::app::App;
use crate::coded::Notice;
use crate::model::{BOSS, Group};
use crate::runtime::checks::{self, Look};

/// Checks run at most this often unless asked otherwise.
pub const EVERY: i64 = 60;
const SHORT_MINUTES: i64 = 5;
/// From this short timer in a row on, whoever sets one hears that `--when` costs no turns.
const STREAK: i64 = 3;
const STREAK_WINDOW_MINUTES: i64 = 30;

pub struct New {
    pub repeat: Option<Repeat>,
    pub group_id: i64,
    pub member_id: i64,
    pub member: String,
    pub note: String,
    pub due_at: Option<String>,
    pub cmd: Option<Vec<String>>,
    pub cwd: Option<String>,
    pub every: i64,
    pub card: Option<i64>,
    pub watch: bool,
    pub until: Option<String>,
}

#[derive(Serialize, Clone, Debug, Default)]
pub struct Wakeup {
    pub id: i64,
    pub group_id: i64,
    pub member_id: i64,
    pub member: String,
    pub note: String,
    /// a time wake-up: when (RFC 3339, local)
    pub due_at: Option<String>,
    /// a condition wake-up: the command, its folder, how often (seconds)
    pub cmd: Option<Vec<String>>,
    pub cwd: Option<String>,
    pub every: i64,
    pub card: Option<i64>,
    pub created_at: String,
    pub checks: i64,
    pub last_at: Option<String>,
    pub last_code: Option<i64>,
    pub last_out: Option<String>,
    pub repeat: Option<Repeat>,
    pub runs: i64,
    pub last_fired_at: Option<String>,
    pub last_run_status: Option<String>,
    pub last_run_error: Option<String>,
    pub last_run_at: Option<String>,
    pub last_msg_id: Option<i64>,
    pub last_skipped_at: Option<String>,
    /// a condition that goes on after it has fired (`--watch`), and its end, if it has one
    pub watch: bool,
    pub until: Option<String>,
    /// a condition: where its checks stand, and when it was last sure that they can run
    pub state: State,
    pub seen_at: Option<String>,
}

#[derive(Serialize)]
pub struct Schedule {
    pub project_id: i64,
    pub project_name: String,
    pub thread_title: Option<String>,
    #[serde(flatten)]
    pub wakeup: Wakeup,
}

pub fn row(r: &Row) -> rusqlite::Result<Wakeup> {
    let cmd: Option<String> = r.get("cmd")?;
    Ok(Wakeup {
        id: r.get("id")?,
        group_id: r.get("group_id")?,
        member_id: r.get("member_id")?,
        member: r.get("member")?,
        note: r.get("note")?,
        due_at: r.get("due_at")?,
        cmd: cmd.and_then(|c| serde_json::from_str(&c).ok()),
        cwd: r.get("cwd")?,
        every: r.get("every")?,
        card: r.get("card")?,
        created_at: r.get("created_at")?,
        checks: r.get("checks")?,
        last_at: r.get("last_at")?,
        last_code: r.get("last_code")?,
        last_out: r.get("last_out")?,
        repeat: r.get::<_, Option<String>>("repeat")?.map(|s| serde_json::from_str(&s)).transpose().map_err(|e| {
            rusqlite::Error::FromSqlConversionFailure(
                r.as_ref().column_index("repeat").unwrap_or_default(),
                rusqlite::types::Type::Text,
                Box::new(e),
            )
        })?,
        runs: r.get("runs")?,
        last_fired_at: r.get("last_fired_at")?,
        last_run_status: r.get("last_run_status")?,
        last_run_error: r.get("last_run_error")?,
        last_run_at: r.get("last_run_at")?,
        last_msg_id: r.get("last_msg_id")?,
        last_skipped_at: r.get("last_skipped_at")?,
        watch: r.get("watch")?,
        until: r.get("until")?,
        // (one it cannot read begins anew: the wake-up itself goes on)
        state: r.get::<_, Option<String>>("state")?.and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default(),
        seen_at: r.get("seen_at")?,
    })
}

/// What sort of wake-up one is. Worked out from what it was set with ([`Wakeup::kind`]), never kept.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    /// At a time, once.
    Once,
    /// At its times, until it is stopped (`--repeat`).
    Repeats,
    /// When a command succeeds, once (`--when`).
    When,
    /// Each time a command has something new, until it is stopped or its end date (`--watch`).
    Watch,
}

impl Kind {
    /// It runs a command now and then; the others wait for a time.
    pub fn checks(self) -> bool {
        match self {
            Self::When | Self::Watch => true,
            Self::Once | Self::Repeats => false,
        }
    }

    /// It goes on beside its member's work: nobody waits for the end of it, and it ends with its thread.
    pub fn goes_on(self) -> bool {
        match self {
            Self::Repeats | Self::Watch => true,
            Self::Once | Self::When => false,
        }
    }
}

impl Wakeup {
    pub fn kind(&self) -> Kind {
        if self.watch {
            Kind::Watch
        } else if self.repeat.is_some() {
            Kind::Repeats
        } else if self.cmd.is_some() {
            Kind::When
        } else {
            Kind::Once
        }
    }

    /// Whether it is over once its member is told this of its checks: at its end date, or when it is met
    /// and does not go on.
    pub fn over_after(&self, say: &Say) -> bool {
        say.ended || (say.met.is_some() && !self.kind().goes_on())
    }

    pub fn command(&self) -> String {
        self.cmd.as_deref().unwrap_or_default().join(" ")
    }

    /// One that has ended, for whoever may set it again.
    pub fn brief(&self) -> String {
        let folder = self.cwd.as_deref().unwrap_or_default();
        format!(
            "#{} of {}: {} (`{}`, every {}s, in {folder})",
            self.id,
            self.member,
            self.note,
            self.command(),
            self.every
        )
    }
}

fn parse(t: &str) -> Option<DateTime<Local>> {
    DateTime::parse_from_rfc3339(t).ok().map(|d| d.with_timezone(&Local))
}

fn short_timer(set: DateTime<Local>, due: DateTime<Local>) -> bool {
    // The stored creation time has millisecond precision.
    due.timestamp_millis() - set.timestamp_millis() <= SHORT_MINUTES * 60_000
}

/// `14:30` today, `2027-01-05 14:30` on another day.
pub(crate) fn clock(t: &str) -> String {
    parse(t).map_or_else(
        || t.to_string(),
        |at| {
            at.format(if at.date_naive() == Local::now().date_naive() { "%H:%M" } else { "%Y-%m-%d %H:%M" }).to_string()
        },
    )
}

fn hm(t: &str) -> String {
    parse(t).map_or_else(|| t.to_string(), |d| d.format("%H:%M").to_string())
}

// ---------------------------------------------------------------- the loop

/// The loop's own time between two rounds is far below this: the computer was asleep.
const ASLEEP_SECONDS: i64 = 60;

pub async fn run(app: Arc<App>) {
    // (the first round comes after a time without Quattro)
    let (mut last, mut cause) = (None, Some(Cause::Stopped));
    loop {
        // about to leave: the next daemon goes on with them
        if !app.leaving() {
            let now = Local::now();
            if last.is_some_and(|t: DateTime<Local>| (now - t).num_seconds() > ASLEEP_SECONDS) {
                cause = cause.or(Some(Cause::Asleep));
            }
            last = Some(now);
            match tick(&app, cause) {
                Ok(()) => cause = None,
                Err(e) => eprintln!("quattro: wake-ups: {e:#}"),
            }
        }
        tokio::time::sleep(Duration::from_secs(2)).await;
    }
}

/// One round. `cause`: why there was none for a while.
fn tick(app: &Arc<App>, cause: Option<Cause>) -> Result<()> {
    let now = Local::now();
    // (before the database: a folder is there only for a wake-up that was)
    let kept = checks::ids(&app.cfg.home);
    // the list first: the database is locked again for each one that fires
    let all = app.db().live_wakeups()?;
    for w in all.iter().filter(|w| !w.kind().checks()) {
        if let Err(e) = timed(app, w, now, false) {
            eprintln!("quattro: wake-up #{}: {e:#}", w.id);
        }
    }
    let changed = gaps(app, &all, now, cause)?;
    for w in all.iter().filter(|w| w.kind().checks() && !changed.contains(&w.id)) {
        if let Err(e) = step(app, w, now) {
            eprintln!("quattro: wake-up #{}: {e:#}", w.id);
        }
    }
    app.db().wakeups_seen(now)?;
    // cancelled, dismissed, or its thread closed: its check ends with it
    let there = app.db().wakeup_ids()?;
    for id in kept.into_iter().filter(|id| !there.contains(id)) {
        if busy(|b| b.insert(id)) {
            let app = app.clone();
            tokio::spawn(async move {
                checks::stop(&app.cfg.home, id).await;
                busy(|b| b.remove(&id));
            });
        }
    }
    Ok(())
}

/// Wake-ups whose check is being started or stopped at this moment.
static BUSY: Mutex<Option<HashSet<i64>>> = Mutex::new(None);

fn busy(f: impl FnOnce(&mut HashSet<i64>) -> bool) -> bool {
    f(BUSY.lock().unwrap_or_else(PoisonError::into_inner).get_or_insert_with(HashSet::new))
}

/// One wake-up with a command: its check is begun, looked at, or settled.
fn step(app: &Arc<App>, w: &Wakeup, now: DateTime<Local>) -> Result<()> {
    if busy(|b| b.contains(&w.id)) {
        return Ok(());
    }
    let ends = w.until.as_deref().and_then(parse).is_some_and(|t| t <= now);
    if w.state.open {
        let look = checks::look(&app.cfg.home, w.id, w.state.reports);
        // (the daemon went between writing down the number of a check and starting it)
        if look.run() != Some(w.state.run) && !ends {
            launch(app, w);
            return Ok(());
        }
        let (next, say) = watch::judge(w, &look, now);
        return commit(app, w, next, Say { ended: ends, ..say });
    }
    if ends {
        return commit(app, w, w.clone(), Say { ended: true, ..Say::default() });
    }
    if let Some((next, say)) = watch::remind(w, now) {
        return commit(app, w, next, say);
    }
    let last = w.last_at.as_deref().and_then(parse);
    if w.state.soon || last.is_none_or(|last| (now - last).num_seconds() >= w.every) {
        let mut next = w.clone();
        next.state.begin();
        if app.db().keep_wakeup(w, &next)? {
            launch(app, &next);
        }
    }
    Ok(())
}

/// Starts the check `w.state.run` in the background; it runs on when the daemon ends (crate::runtime::checks).
fn launch(app: &Arc<App>, w: &Wakeup) {
    let (Some(cmd), Some(cwd)) = (w.cmd.clone(), w.cwd.clone()) else { return };
    if !busy(|b| b.insert(w.id)) {
        return;
    }
    let (app, w) = (app.clone(), w.clone());
    tokio::spawn(async move {
        if let Err(e) = checks::start(&app.cfg.home, w.id, w.state.run, &cmd, &cwd).await {
            let now = Local::now();
            let look = Look::CannotStart { run: w.state.run, at: now.to_rfc3339(), why: format!("{e:#}") };
            let (next, say) = watch::judge(&w, &look, now);
            if let Err(e) = commit(&app, &w, next, say) {
                eprintln!("quattro: wake-up #{}: {e:#}", w.id);
            }
        }
        busy(|b| b.remove(&w.id));
    });
}

/// Writes down where a wake-up stands now, together with what its member is told of it. A `--when`
/// that has fired and a watch at its end date are over.
fn commit(app: &App, w: &Wakeup, next: Wakeup, say: Say) -> Result<()> {
    if say.is_empty() {
        if next.state == w.state && next.checks == w.checks {
            return Ok(());
        }
        app.db().keep_wakeup(w, &next)?;
    } else {
        let over = w.over_after(&say);
        let notice = Notice::wake_said(&next, &say);
        let then = if over { Then::Over } else { Then::Goes(Box::new(next)) };
        post(app, w, notice, vec![Claim { was: w.clone(), then }])?;
        if over {
            app.waiting_changed(w.group_id);
        }
    }
    app.emit(crate::model::Event::WakeupsChanged { group_id: w.group_id });
    Ok(())
}

/// The time no check could run: a watch tells its member, in one message for all of its watches; any
/// other says it when it fires. Returns whose state changed.
fn gaps(app: &App, all: &[Wakeup], now: DateTime<Local>, cause: Option<Cause>) -> Result<HashSet<i64>> {
    let mut changed = HashSet::new();
    let mut told: BTreeMap<(i64, i64), Vec<(Claim, Gap)>> = BTreeMap::new();
    for w in all.iter().filter(|w| w.kind().checks()) {
        let look = if w.state.open { checks::look(&app.cfg.home, w.id, w.state.reports) } else { Look::None };
        let Some(gap) = watch::gap(w, &look, now, cause) else { continue };
        changed.insert(w.id);
        let mut next = Wakeup { seen_at: Some(now.to_rfc3339()), ..w.clone() };
        next.state.cut = gap.cut;
        let ends = w.until.as_deref().and_then(parse).is_some_and(|t| t <= now);
        if w.kind() == Kind::Watch && !ends {
            let claim = Claim { was: w.clone(), then: Then::Goes(Box::new(next)) };
            told.entry((w.group_id, w.member_id)).or_default().push((claim, gap));
        } else {
            next.state.gaps.push(gap);
            app.db().keep_wakeup(w, &next)?;
        }
    }
    for of_one in told.into_values() {
        let said: Vec<(&Wakeup, &Gap)> = of_one.iter().map(|(c, g)| (&c.was, g)).collect();
        let notice = Notice::wake_gap(&said);
        let w = said[0].0.clone();
        post(app, &w, notice, of_one.into_iter().map(|(c, _)| c).collect())?;
    }
    Ok(changed)
}

/// A pending notice and a turn already working on it are both one active occurrence.
/// Advance from now, never from the first missed slot.
fn timed(app: &App, w: &Wakeup, now: DateTime<Local>, paused: bool) -> Result<()> {
    let Some(stored) = &w.due_at else { return Ok(()) };
    let due = if let Some(rule) = &w.repeat {
        let due = rule.due(stored)?;
        // A turn can finish between the due minute and the next scheduler tick.
        let finished_late = w.last_fired_at.as_deref().and_then(parse).is_some_and(|start| start <= due)
            && w.last_run_at.as_deref().and_then(parse).is_some_and(|end| end >= due);
        let overlap = due <= now && (w.last_run_status.as_deref() == Some("running") || finished_late);
        if overlap || (due > now && due.to_rfc3339() != *stored) {
            let next = if overlap { rule.next(now)? } else { due };
            if app.db().retime(w, &next.to_rfc3339(), overlap)? {
                app.emit(crate::model::Event::WakeupsChanged { group_id: w.group_id });
            }
            return Ok(());
        }
        due
    } else {
        let Some(due) = parse(stored) else { return Ok(()) };
        due
    };
    if due <= now {
        fire_time(app, w, due, now, paused);
    }
    Ok(())
}

/// A wake-up whose time has come; `paused`: that was while the boss had paused.
fn fire_time(app: &App, w: &Wakeup, due: DateTime<Local>, now: DateTime<Local>, paused: bool) {
    // more than a minute late: no daemon ran when it was due, or nobody was woken
    let late = (now - due).num_seconds() > 60;
    let mut notice = Notice::wake_time(
        &w.member,
        w.id,
        &w.note,
        &hm(&w.created_at),
        &due.format("%H:%M").to_string(),
        late.then(|| now.format("%H:%M").to_string()),
        w.kind() == Kind::Once && parse(&w.created_at).is_some_and(|set| short_timer(set, due)),
    );
    if w.kind() == Kind::Repeats {
        notice.text.push_str(" (repeating schedule, already set for the next occurrence)");
    }
    if paused && late {
        notice = notice.of_pause();
    }
    fire(app, w, notice);
}

/// The boss goes on in these chats: wake-ups that came due while they were paused fire now,
/// and what was not watched meanwhile is said.
pub fn after_pause(app: &App, groups: &[i64]) -> Result<()> {
    let now = Local::now();
    let all = app.db().live_wakeups()?;
    let all: Vec<Wakeup> = all.into_iter().filter(|w| groups.contains(&w.group_id)).collect();
    for w in &all {
        timed(app, w, now, true)?;
    }
    match gaps(app, &all, now, Some(Cause::Paused)) {
        Ok(_) => app.db().wakeups_seen(now)?,
        // (the loop's next round tells it)
        Err(e) => eprintln!("quattro: wake-ups: {e:#}"),
    }
    Ok(())
}

/// Post the notice and advance or consume the wake-up in a single transaction.
fn fire(app: &App, w: &Wakeup, notice: Notice) {
    match post(app, w, notice, vec![Claim { was: w.clone(), then: Then::Over }]) {
        Ok(()) => {
            if w.kind() != Kind::Repeats {
                app.waiting_changed(w.group_id);
            }
            app.emit(crate::model::Event::WakeupsChanged { group_id: w.group_id });
        }
        Err(e) => eprintln!("quattro: wake-up #{}: {e:#}", w.id),
    }
}

/// Wakes the member of `w` with a notice, and changes these wake-ups in the same transaction.
fn post(app: &App, w: &Wakeup, notice: Notice, wakeups: Vec<Claim>) -> Result<()> {
    let extra = crate::store::MessageExtra { meta: Some(notice.meta()), wakeups, ..Default::default() };
    app.post_waking(w.group_id, crate::model::SYSTEM, &notice.text, &extra, &[&w.member], None)?;
    Ok(())
}

/// A wake-up as it was read, and what becomes of it with a message.
#[derive(Clone, Debug)]
pub struct Claim {
    pub was: Wakeup,
    pub then: Then,
}

#[derive(Clone, Debug)]
pub enum Then {
    /// It has fired: gone, or set for its next time when it repeats.
    Over,
    Goes(Box<Wakeup>),
}

// ---------------------------------------------------------------- programs

/// The program a check names: on Windows a bare `bash` or `sh` is Git Bash's (crate::runtime::user_path::git_bash).
pub(crate) fn program_for(name: &str, path: &std::ffi::OsStr) -> std::path::PathBuf {
    #[cfg(windows)]
    if matches!(name.to_ascii_lowercase().as_str(), "bash" | "bash.exe" | "sh" | "sh.exe")
        && let Some(bash) = crate::runtime::user_path::git_bash(path)
    {
        return bash;
    }
    #[cfg(not(windows))]
    let _ = path;
    std::path::PathBuf::from(name)
}

/// A job that ends the process, and everything it starts, when it is dropped.
#[cfg(windows)]
pub(crate) fn job_of(child: &tokio::process::Child) -> Option<win32job::Job> {
    let mut info = win32job::ExtendedLimitInfo::new();
    info.limit_kill_on_job_close();
    let job = win32job::Job::create_with_limit_info(&info).ok()?;
    job.assign_process(child.raw_handle()? as isize).ok()?;
    Some(job)
}

/// A program for this process's own PATH, as [`program_for`]; an npm shim (`.cmd`) is found too.
pub(crate) fn program_on_path(name: &str) -> std::path::PathBuf {
    let path = std::env::var_os("PATH").unwrap_or_default();
    let named = program_for(name, &path);
    if named.components().count() > 1 {
        return named;
    }
    crate::engine::launch::resolve(name, &path).unwrap_or(named)
}

/// Stops a check and everything it started.
pub(crate) async fn kill_tree(pid: u32) {
    #[cfg(windows)]
    let mut c = {
        let mut c = crate::daemon::start::program("taskkill");
        c.args(["/PID", &pid.to_string(), "/T", "/F"]);
        c
    };
    #[cfg(unix)]
    let mut c = {
        let mut c = crate::daemon::start::program("kill");
        c.args(["-KILL", &format!("-{pid}")]);
        c
    };
    let _ = c.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status().await;
}

// ---------------------------------------------------------------- the API

#[derive(Deserialize)]
pub struct Create {
    /// Older clients set their own wake-ups and send only the member.
    pub by: Option<String>,
    pub repeat: Option<Repeat>,
    pub member: String,
    pub note: String,
    /// a time (RFC 3339)
    pub due_at: Option<String>,
    /// … or a command and the folder it runs in
    #[serde(default)]
    pub cmd: Vec<String>,
    pub cwd: Option<String>,
    pub every: Option<i64>,
    pub card: Option<i64>,
    /// a condition that goes on after it has fired, until this time (RFC 3339) if one is given
    #[serde(default)]
    pub watch: bool,
    pub until: Option<String>,
}

/// A wake-up for the list, with the check that runs now: since when, and what it printed last.
pub fn seen(app: &App, w: &Wakeup) -> Value {
    let mut v = json!(w);
    if w.state.open
        && let Look::Running { since, out, .. } = checks::look(&app.cfg.home, w.id, w.state.reports)
    {
        v["running"] = json!({ "since": since, "out": out });
    }
    v
}

/// `POST /api/groups/{g}/wakeups`: a member or its lead sets a wake-up. A condition is checked
/// within seconds: one already true wakes the member at once, and so does a program that does not
/// start (with why).
pub fn create(app: &Arc<App>, group: &Group, b: Create) -> Result<Value> {
    let m = app.member(group.id, &b.member)?;
    let by = b.by.as_deref().unwrap_or(&b.member);
    if by != b.member && !can_manage(app, group, by)? {
        bail!("only the thread owner, project lead or boss may schedule another member");
    }
    if b.every.is_some() && b.cmd.is_empty() {
        bail!("--every is the check interval for --when and --watch, use --repeat for a schedule");
    }
    if b.watch && b.cmd.is_empty() {
        bail!("--watch needs the command that is run now and then");
    }
    if b.until.is_some() && !b.watch {
        bail!("--until is the end of a --watch");
    }
    if let Some(until) = &b.until
        && parse(until).is_none_or(|t| t <= Local::now())
    {
        bail!("--until {until} is not a time to come");
    }
    if b.note.trim().is_empty() {
        bail!("a note is needed: it is what you read when woken");
    }
    let every = b.every.unwrap_or(EVERY).max(1);
    let new = |due_at: Option<String>, cmd: Option<Vec<String>>, cwd: Option<String>| New {
        repeat: None,
        group_id: group.id,
        member_id: m.id,
        member: m.name.clone(),
        note: b.note.trim().to_string(),
        due_at,
        cmd,
        cwd,
        every,
        card: b.card,
        watch: b.watch,
        until: b.until.clone(),
    };
    if let Some(rule) = b.repeat {
        if b.due_at.is_some() || !b.cmd.is_empty() || b.cwd.is_some() {
            bail!("a repeating schedule provides its own time and cannot run a command");
        }
        let due = rule.next(Local::now())?;
        let w = app.db().add_wakeup(&New { repeat: Some(rule), ..new(Some(due.to_rfc3339()), None, None) })?;
        app.emit(crate::model::Event::WakeupsChanged { group_id: group.id });
        return Ok(json!({ "wakeup": w }));
    }
    match (b.due_at.as_deref(), b.cmd.is_empty()) {
        (Some(due), true) => {
            let Some(at) = parse(due) else { bail!("not a time: {due}") };
            let now = Local::now();
            let db = app.db();
            let since = (now - chrono::Duration::minutes(STREAK_WINDOW_MINUTES)).to_rfc3339();
            let hint = (short_timer(now, at) && db.recent_short_wakes(&m, &since, STREAK - 1)? == STREAK - 1)
                .then(|| {
                    format!(
                        "this is at least the {STREAK}rd short timer in a row, and each costs you a turn; \
                         `quattro wake --when \"note\" -- COMMAND` checks by itself and costs none until COMMAND exits 0"
                    )
                });
            let w = db.add_wakeup(&new(Some(at.to_rfc3339()), None, None))?;
            drop(db);
            app.waiting_changed(group.id);
            app.emit(crate::model::Event::WakeupsChanged { group_id: group.id });
            Ok(json!({ "wakeup": w, "hint": hint }))
        }
        (None, false) => {
            let Some(cwd) = b.cwd.clone() else { bail!("the folder to run the check in is missing") };
            if !Path::new(&cwd).is_dir() {
                bail!("the folder {cwd} does not exist");
            }
            let w = app.db().add_wakeup(&new(None, Some(b.cmd), Some(cwd)))?;
            app.waiting_changed(group.id);
            app.emit(crate::model::Event::WakeupsChanged { group_id: group.id });
            // (the next round of the loop, within seconds, begins the first check)
            Ok(json!({ "wakeup": w }))
        }
        _ => bail!("a time (--in / --at) or a condition (--when or --watch -- COMMAND), one of them"),
    }
}

pub(crate) fn can_manage(app: &App, group: &Group, by: &str) -> Result<bool> {
    let db = app.db();
    if by == BOSS || db.lead(group.id)?.name == by {
        return Ok(true);
    }
    let Some(project) = group.project_id else { return Ok(false) };
    Ok(db.lead(project)?.name == by)
}

/// `DELETE /api/groups/{g}/wakeups/{id}`: by its member, the lead or the boss.
pub fn cancel(app: &App, group: &Group, id: i64, by: &str) -> Result<()> {
    let w = app.db().wakeup(id).map_err(|_| anyhow::anyhow!("no wake-up #{id}"))?;
    if w.group_id != group.id || (w.member != by && !can_manage(app, group, by)?) {
        bail!("wake-up #{id} is not yours to cancel");
    }
    if !app.db().cancel_wakeup(id)? {
        bail!("wake-up #{id} already fired or cancelled");
    }
    if w.kind() != Kind::Repeats {
        app.waiting_changed(group.id);
    }
    app.emit(crate::model::Event::WakeupsChanged { group_id: group.id });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_kind_says_when_it_is_over_and_whether_it_goes_on() {
        let repeat = Some(Repeat::Daily { at: "09:00".into() });
        let cmd = Some(vec!["check".to_string()]);
        let once = Wakeup::default();
        let repeats = Wakeup { repeat, ..Wakeup::default() };
        let when = Wakeup { cmd: cmd.clone(), ..Wakeup::default() };
        let watch = Wakeup { cmd, watch: true, ..Wakeup::default() };
        let met = Say { met: Some(String::new()), ..Say::default() };
        let ended = Say { ended: true, ..Say::default() };
        let of = |w: &Wakeup| (w.kind(), w.kind().goes_on(), w.over_after(&met));
        assert_eq!(of(&once), (Kind::Once, false, true));
        assert_eq!(of(&repeats), (Kind::Repeats, true, false));
        assert_eq!(of(&when), (Kind::When, false, true));
        assert_eq!(of(&watch), (Kind::Watch, true, false));
        assert!(watch.over_after(&ended) && !when.over_after(&Say::default()));
    }

    /// A project with a lead and otto, whose wake-ups run real checks: `sh -c SCRIPT` in its folder.
    struct Checks {
        app: Arc<App>,
        g: Group,
        otto: crate::model::Member,
        home: tempfile::TempDir,
    }

    impl Checks {
        fn new() -> Self {
            let home = tempfile::tempdir().unwrap();
            let app = Self::daemon(home.path());
            let g = app.db().create_group("g", home.path().to_str().unwrap()).unwrap();
            let config = crate::store::MemberConfig { engine: Some("claude".into()), ..Default::default() };
            app.db().create_member(g.id, "lead", true, &config).unwrap();
            let otto = app.db().create_member(g.id, "otto", false, &config).unwrap();
            Self { app, g, otto, home }
        }

        fn daemon(home: &Path) -> Arc<App> {
            let cfg = crate::app::Config {
                home: home.into(),
                port: 0,
                max_running: 1,
                bin: Default::default(),
                token: String::new(),
            };
            App::new(cfg, crate::store::Store::open(&home.join("wake.db")).unwrap())
        }

        fn set(&self, group: &Group, watch: bool, script: &str) -> i64 {
            let request = json!({
                "member": "otto", "note": "the tunnel", "watch": watch, "every": 1,
                "cmd": ["sh", "-c", script], "cwd": self.home.path(),
            });
            let v = create(&self.app, group, serde_json::from_value(request).unwrap()).unwrap();
            v["wakeup"]["id"].as_i64().unwrap()
        }

        fn write(&self, file: &str, text: &str) {
            std::fs::write(self.home.path().join(file), text).unwrap();
        }

        fn get(&self, id: i64) -> Wakeup {
            self.app.db().wakeup(id).unwrap()
        }

        fn told(&self) -> Vec<String> {
            self.app.db().pending(self.otto.id).unwrap().into_iter().map(|m| m.text).collect()
        }

        async fn until(&self, what: &str, done: impl Fn(&Self) -> bool) {
            let from = std::time::Instant::now();
            while !done(self) {
                assert!(from.elapsed() < Duration::from_secs(40), "{what}: {:?}", self.told());
                tick(&self.app, None).unwrap();
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        }

        async fn checks(&self, id: i64, more: i64) {
            let n = self.get(id).checks + more;
            self.until("checks", |c| c.get(id).checks >= n).await;
        }

        /// As if nothing could be checked for this long.
        fn unseen(&self, minutes: i64) {
            let at = (Local::now() - chrono::Duration::minutes(minutes)).to_rfc3339();
            self.app.db().sql(&format!("UPDATE wakeups SET seen_at = '{at}'"));
        }

        /// Ends every check, and so their hosts, before the folder goes.
        async fn end(self) {
            self.app.db().sql("DELETE FROM wakeups");
            let left = |c: &Self| !checks::ids(&c.app.cfg.home).is_empty();
            self.until("the checks end", |c| !left(c)).await;
        }
    }

    #[tokio::test]
    async fn a_watch_goes_on_through_a_restart_and_tells_each_thing_once() {
        let mut c = Checks::new();
        c.write("out", "up");
        c.write("code", "0");
        let id = c.set(&c.g, true, "cat out; exit $(cat code)");
        c.until("it tells the first exit 0", |c| c.told().len() == 1).await;
        assert!(c.told()[0].contains("the watch goes on") && c.told()[0].contains("up"), "{:?}", c.told());
        c.checks(id, 2).await;
        c.app = Checks::daemon(c.home.path());
        c.checks(id, 2).await;
        assert_eq!(c.told().len(), 1, "the same output is not told again, nor after a restart");
        c.write("out", "down");
        c.until("another output", |c| c.told().len() == 2).await;
        c.write("code", "3");
        c.until("a fault", |c| c.told().len() == 3).await;
        assert!(c.told()[2].contains("exit 3") && c.get(id).state.fault.unwrap().count >= 3, "{:?}", c.told());
        c.checks(id, 2).await;
        assert_eq!(c.told().len(), 3, "told again only after an hour");
        c.write("code", "1");
        c.until("it works again", |c| c.told().len() == 4).await;
        assert!(c.told()[3].contains("works again"), "{:?}", c.told());
        c.end().await;
    }

    #[tokio::test]
    async fn a_line_wakes_while_the_check_runs_and_a_when_fires_once() {
        let c = Checks::new();
        c.write("code", "1");
        let id = c.set(&c.g, false, "echo 'wake: half way'; while [ ! -f go ]; do sleep 0.1; done");
        c.until("the line", |c| c.told().len() == 1).await;
        assert!(c.told()[0].contains("- half way"), "{:?}", c.told());
        assert!(c.get(id).state.open && c.get(id).checks == 0, "the check still runs");
        assert!(seen(&c.app, &c.get(id))["running"]["since"].is_string());
        // a new daemon goes on with the same check
        let c = Checks { app: Checks::daemon(c.home.path()), ..c };
        tick(&c.app, Some(Cause::Stopped)).unwrap();
        c.unseen(20);
        tick(&c.app, Some(Cause::Stopped)).unwrap();
        assert_eq!(c.told().len(), 1, "it ran on: there was no gap");
        c.write("go", "");
        c.until("it fires", |c| c.app.db().wakeup(id).is_err()).await;
        assert_eq!(c.told().len(), 2);
        assert!(c.told()[1].contains("condition met"), "{:?}", c.told());
        c.end().await;
    }

    #[tokio::test]
    async fn a_gap_is_told_in_one_message_and_a_when_says_it_as_it_fires() {
        let c = Checks::new();
        c.write("code", "1");
        let watches = [true, true, false].map(|w| c.set(&c.g, w, "exit $(cat code)"));
        c.until("each was checked", |c| watches.iter().all(|w| c.get(*w).checks > 0 && !c.get(*w).state.open)).await;
        c.unseen(4);
        tick(&c.app, Some(Cause::Asleep)).unwrap();
        assert!(c.told().is_empty(), "less than five minutes");
        c.app.db().sql("UPDATE wakeups SET state = json_set(state, '$.open', json('false'))");
        c.unseen(60);
        tick(&c.app, Some(Cause::Asleep)).unwrap();
        tick(&c.app, None).unwrap();
        let told = c.told();
        assert!(told.len() == 1 && told[0].matches("the computer was asleep").count() == 2, "{told:?}");
        c.write("code", "0");
        c.until("the --when fires", |c| c.app.db().wakeup(watches[2]).is_err()).await;
        let fired: Vec<_> = c.told().into_iter().filter(|t| t.contains("condition met")).collect();
        assert!(fired.len() == 1 && fired[0].contains("no check could run from"), "{fired:?}");
        c.end().await;
    }

    #[tokio::test]
    async fn no_watch_ends_without_a_word() {
        let c = Checks::new();
        let id = c.set(&c.g, true, "exit 1");
        let past = (Local::now() - chrono::Duration::seconds(5)).to_rfc3339();
        c.app.db().sql(&format!("UPDATE wakeups SET until = '{past}'"));
        c.until("its end date", |c| c.app.db().wakeup(id).is_err()).await;
        assert!(c.told().len() == 1 && c.told()[0].contains("the watch has ended"), "{:?}", c.told());

        let texts =
            |g: i64| c.app.db().messages(g, 0, None, 50).unwrap().into_iter().map(|m| m.text).collect::<Vec<_>>();
        let config = crate::store::MemberConfig { engine: Some("claude".into()), ..Default::default() };
        let thread = c.app.db().begin_thread(c.g.id, "days", true, None).unwrap();
        if c.app.member(thread.id, "otto").is_err() {
            c.app.db().create_member(thread.id, "otto", false, &config).unwrap();
        }
        c.set(&thread, true, "exit 1");
        c.app.close_thread(thread.id, BOSS, "", true).unwrap();
        assert!(c.app.db().wakeups(thread.id).unwrap().is_empty());
        assert!(texts(c.g.id).iter().any(|t| t.contains("the tunnel (`sh -c exit 1`")), "{:?}", texts(c.g.id));

        c.set(&c.g, true, "exit 7");
        c.app.dismiss(c.g.id, "lead", "otto").unwrap();
        let lead = c.app.db().lead(c.g.id).unwrap();
        let told = c.app.db().pending(lead.id).unwrap();
        assert!(told.iter().any(|m| m.text.contains("the watches of otto") && m.text.contains("exit 7")), "{told:?}");
        c.end().await;
    }

    #[tokio::test]
    async fn the_third_short_timer_in_a_row_is_set_and_says_what_costs_less() {
        use crate::app::Config;
        use crate::store::{MemberConfig, Store};

        let home = tempfile::tempdir().unwrap();
        let cfg =
            Config { home: home.path().into(), port: 0, max_running: 1, bin: Default::default(), token: String::new() };
        let app = App::new(cfg, Store::memory());
        let group = app.db().create_group("g", home.path().to_str().unwrap()).unwrap();
        let config = MemberConfig { engine: Some("claude".into()), ..Default::default() };
        let member = app.db().create_member(group.id, "otto", true, &config).unwrap();
        app.db().create_member(group.id, "kai", false, &config).unwrap();
        let timer = |member: &str, minutes| Create {
            member: member.into(),
            note: "check the build".into(),
            due_at: Some((Local::now() + chrono::Duration::minutes(minutes)).to_rfc3339()),
            cmd: vec![],
            cwd: None,
            every: None,
            card: None,
            repeat: None,
            by: None,
            watch: false,
            until: None,
        };

        let hinted = |set: Value| set["hint"].as_str().is_some_and(|h| h.contains("quattro wake --when"));
        for reset_by in [member.name.as_str(), BOSS] {
            for _ in 0..STREAK - 1 {
                assert!(!hinted(create(&app, &group, timer("otto", 0)).unwrap()));
                tick(&app, None).unwrap();
            }
            app.post(group.id, "kai", "my build finished", &Default::default()).unwrap();
            for (req, hint) in [
                (timer("otto", SHORT_MINUTES), true),
                (timer("kai", 1), false),
                (timer("otto", SHORT_MINUTES + 1), false),
                // Pending or cancelled reminders do not change the streak.
                (timer("otto", 1), true),
            ] {
                let set = create(&app, &group, req).unwrap();
                cancel(&app, &group, set["wakeup"]["id"].as_i64().unwrap(), BOSS).unwrap();
                assert_eq!(hinted(set), hint);
            }
            let later = Local::now() + chrono::Duration::seconds(1);
            assert_eq!(app.db().recent_short_wakes(&member, &later.to_rfc3339(), STREAK).unwrap(), 0);
            app.post(group.id, reset_by, "the build status changed", &Default::default()).unwrap();
        }
        for _ in 0..STREAK - 1 {
            create(&app, &group, timer("otto", 0)).unwrap();
            tick(&app, None).unwrap();
        }
        let cond = Create {
            due_at: None,
            cmd: vec!["quattro".into(), "--version".into()],
            cwd: Some(home.path().to_string_lossy().into_owned()),
            ..timer("otto", 0)
        };
        let added = create(&app, &group, cond).unwrap();
        let w = app.db().wakeup(added["wakeup"]["id"].as_i64().unwrap()).unwrap();
        commit(&app, &w, w.clone(), Say { met: Some(String::new()), ..Say::default() }).unwrap();
        assert!(app.db().wakeup(w.id).is_err(), "it has fired");
        assert!(!hinted(create(&app, &group, timer("otto", 1)).unwrap()));
    }

    #[tokio::test]
    async fn owners_schedule_for_the_team_and_the_boss_sees_and_stops_it() {
        use crate::app::Config;
        use crate::store::{MemberConfig, Store};
        let home = tempfile::tempdir().unwrap();
        let cfg =
            Config { home: home.path().into(), port: 0, max_running: 1, bin: Default::default(), token: String::new() };
        let app = App::new(cfg, Store::memory());
        let g = app.db().create_group("g", home.path().to_str().unwrap()).unwrap();
        let config = MemberConfig { engine: Some("codex".into()), ..Default::default() };
        for name in ["lead", "otto", "kai"] {
            app.db().create_member(g.id, name, name == "lead", &config).unwrap();
        }
        let thread = app.db().begin_thread(g.id, "checks", true, None).unwrap();
        let data =
            json!({"member":"otto","note":"check the build","repeat":{"kind":"weekly","days":[1,3,5],"at":"09:00"}});
        let schedule = |by| {
            let mut request = data.clone();
            request["by"] = json!(by);
            create(&app, &thread, serde_json::from_value(request).unwrap())
        };
        assert!(schedule("kai").is_err());
        let mut events = app.subscribe();
        let v = schedule("lead").unwrap();
        let id = v["wakeup"]["id"].as_i64().unwrap();
        assert_eq!(v["wakeup"]["repeat"], data["repeat"]);
        assert!(
            matches!(events.try_recv().unwrap(),crate::model::Event::WakeupsChanged {group_id} if group_id == thread.id)
        );
        app.db().pause(g.id).unwrap();
        let list = json!(app.db().schedules().unwrap());
        assert_eq!(list[0]["thread_title"], "checks");
        assert_eq!(list[0]["project_name"], "g");
        assert_eq!(list[0]["project_id"], g.id);
        assert_eq!(list[0]["id"], id);
        assert_eq!(list[0]["member"], "otto");
        assert!(cancel(&app, &g, id, BOSS).is_err());
        assert!(cancel(&app, &thread, id, "kai").is_err());
        cancel(&app, &thread, id, BOSS).unwrap();
        assert!(app.db().schedules().unwrap().is_empty());
        assert!(
            matches!(events.try_recv().unwrap(),crate::model::Event::WakeupsChanged {group_id} if group_id == thread.id)
        );
        assert!(crate::remote::host::allowed(&axum::http::Method::GET, "/api/wakeups"));
        assert!(!crate::remote::host::allowed(&axum::http::Method::POST, "/api/groups/{g}/wakeups"));
    }

    #[tokio::test]
    async fn repeats_catch_up_once_and_track_only_the_turn_that_received_the_notice() {
        use crate::app::Config;
        use crate::store::{MemberConfig, Store};
        let home = tempfile::tempdir().unwrap();
        let path = home.path().join("wake.db");
        let cfg =
            Config { home: home.path().into(), port: 0, max_running: 1, bin: Default::default(), token: String::new() };
        let db = Store::open(&path).unwrap();
        let g = db.create_group("g", home.path().to_str().unwrap()).unwrap();
        let config = MemberConfig { engine: Some("codex".into()), ..Default::default() };
        db.create_member(g.id, "lead", true, &config).unwrap();
        let thread = db.begin_thread(g.id, "checks", true, None).unwrap();
        let m = db.lead(thread.id).unwrap();
        let past = (Local::now() - chrono::Duration::days(12)).to_rfc3339();
        let w = db
            .add_wakeup(&New {
                group_id: thread.id,
                member_id: m.id,
                member: m.name.clone(),
                note: "check the build".into(),
                due_at: Some(past.clone()),
                repeat: Some(Repeat::Daily { at: "09:00".into() }),
                cmd: None,
                cwd: None,
                every: 60,
                card: None,
                watch: false,
                until: None,
            })
            .unwrap();
        db.pause(g.id).unwrap();
        drop(db);
        let app = App::new(cfg, Store::open(&path).unwrap());
        let current = || app.db().wakeup(w.id).unwrap();
        let pending = || app.db().pending(m.id).unwrap();
        tick(&app, None).unwrap();
        assert!(pending().is_empty());
        app.db().unpause(g.id).unwrap();
        app.db().sql("CREATE TRIGGER broken BEFORE INSERT ON inbox BEGIN SELECT RAISE(ABORT, 'broken'); END;");
        tick(&app, None).unwrap();
        assert_eq!(current().runs, 0);
        app.db().sql("DROP TRIGGER broken");
        after_pause(&app, &[thread.id]).unwrap();
        timed(&app, &w, Local::now(), false).unwrap();
        tick(&app, None).unwrap();
        let first = current();
        assert_eq!(first.runs, 1);
        assert_eq!(first.last_run_status.as_deref(), Some("running"));
        assert!(parse(first.due_at.as_deref().unwrap()).unwrap() > Local::now());
        assert_eq!(pending().len(), 1);
        assert_eq!(first.last_msg_id, Some(pending()[0].id));
        app.db().read_upto(m.id, first.last_msg_id.unwrap(), &[]).unwrap();
        assert_eq!(pending().len(), 1, "a read without a turn cannot complete recurring work");
        let again = || {
            app.db().sql(&format!("UPDATE wakeups SET due_at = '{past}'"));
            tick(&app, None).unwrap();
        };
        again();
        assert!(current().last_skipped_at.is_some());
        assert_eq!(pending().len(), 1);
        let run = app.db().create_run(&m, "").unwrap();
        let notice = pending()[0].id;
        app.db().claim_ids(m.id, run.id, &[notice]).unwrap();
        assert!(!app.db().settle_run(run.id, "ok", None, false).unwrap().1, "engine did not accept the message");
        assert_eq!(pending().len(), 1);
        let claim = || {
            let db = app.db();
            let run = db.create_run(&m, "").unwrap();
            db.claim(m.id, run.id).unwrap();
            run.id
        };
        let id = claim();
        again();
        assert_eq!(current().runs, 1);
        assert!(!app.db().settle_run(id, "stopped", None, true).unwrap().1);
        assert_eq!(pending().len(), 1);
        let id = claim();
        assert!(app.db().settle_run(id, "ok", None, false).unwrap().1);
        assert_eq!(current().last_run_status.as_deref(), Some("ok"));
        assert!(current().last_run_at.is_some());
        app.db().sql("UPDATE wakeups SET due_at = last_run_at, last_skipped_at = NULL");
        tick(&app, None).unwrap();
        assert!(current().last_skipped_at.is_some(), "the turn finished between due time and tick");
        assert!(pending().is_empty());
        again();
        let id = claim();
        assert!(app.db().settle_run(id, "failed", Some("no engine"), false).unwrap().1);
        assert_eq!(current().last_run_status.as_deref(), Some("failed"));
        assert_eq!(current().last_run_error.as_deref(), Some("no engine"));
        assert!(pending().is_empty());
        again();
        assert_eq!(current().runs, 3);
        app.db().close_thread(thread.id, None).unwrap();
        app.db().reopen_thread(thread.id).unwrap();
        assert!(pending().is_empty());
        assert!(app.db().wakeups(thread.id).unwrap().is_empty());
    }

    /// One that comes due while the boss has paused waits, fires on "Go on", and says why it is late.
    #[tokio::test]
    async fn one_due_in_a_pause_fires_after_it() {
        use crate::app::Config;
        use crate::store::{MemberConfig, Store};
        let home = tempfile::tempdir().unwrap();
        let cfg =
            Config { home: home.path().into(), port: 0, max_running: 1, bin: Default::default(), token: String::new() };
        let app = App::new(cfg, Store::memory());
        let g = app.db().create_group("g", home.path().to_str().unwrap()).unwrap();
        let claude = MemberConfig { engine: Some("claude".into()), ..Default::default() };
        let otto = app.db().create_member(g.id, "otto", true, &claude).unwrap();
        crate::daemon::pause::pause(&app, None).unwrap();
        let due = (Local::now() - chrono::Duration::minutes(5)).to_rfc3339();
        let new = Create {
            member: "otto".into(),
            note: "check the CI".into(),
            due_at: Some(due),
            cmd: vec![],
            cwd: None,
            every: None,
            card: None,
            repeat: None,
            by: None,
            watch: false,
            until: None,
        };
        create(&app, &g, new).unwrap();
        tick(&app, None).unwrap();
        assert!(app.db().pending(otto.id).unwrap().is_empty());
        crate::daemon::pause::go_on(&app, None).unwrap();
        tick(&app, None).unwrap();
        let told = app.db().pending(otto.id).unwrap();
        assert!(told.len() == 1 && told[0].text.contains("the boss had paused"), "{told:?}");
    }

    /// A time that has passed fires once, as a notice that wakes only that member; a dismissed
    /// member's wake-ups go with it.
    #[tokio::test]
    async fn a_time_fires_once_and_wakes_only_its_member() {
        use crate::app::Config;
        use crate::store::{MemberConfig, Store};
        let home = std::env::temp_dir().join(format!("quattro-wake-{}", std::process::id()));
        std::fs::create_dir_all(&home).unwrap();
        let cfg = Config { home: home.clone(), port: 0, max_running: 1, bin: Default::default(), token: String::new() };
        let temp = tempfile::tempdir().unwrap();
        let database = temp.path().join("wake.db");
        let app = App::new(cfg, Store::open(&database).unwrap());
        let (g, otto, kai) = {
            let db = app.db();
            let claude = MemberConfig { engine: Some("claude".into()), ..Default::default() };
            let g = db.create_group("g", &home.to_string_lossy()).unwrap();
            db.create_member(g.id, "lead", true, &claude).unwrap();
            let otto = db.create_member(g.id, "otto", false, &claude).unwrap();
            let kai = db.create_member(g.id, "kai", false, &claude).unwrap();
            (g, otto, kai)
        };
        let at = |secs: i64| (Local::now() + chrono::Duration::seconds(secs)).to_rfc3339();
        let new = |member: &str, due: String| Create {
            member: member.into(),
            note: "check the CI".into(),
            due_at: Some(due),
            cmd: vec![],
            cwd: None,
            every: None,
            card: None,
            repeat: None,
            by: None,
            watch: false,
            until: None,
        };
        create(&app, &g, new("otto", at(-5))).unwrap();
        create(&app, &g, new("otto", at(3600))).unwrap();
        create(&app, &g, new("kai", at(3600))).unwrap();
        assert!(create(&app, &g, new("boss", at(10))).is_err());
        // A notice already inserted into chat must roll back if its inbox delivery fails.
        let connection = rusqlite::Connection::open(database).unwrap();
        connection
            .execute_batch(
                "CREATE TRIGGER fail_delivery BEFORE INSERT ON inbox
            BEGIN SELECT RAISE(ABORT, 'inbox unavailable'); END;",
            )
            .unwrap();
        let before = app.db().max_message_id(g.id).unwrap();
        tick(&app, None).unwrap();
        assert_eq!(app.db().max_message_id(g.id).unwrap(), before);
        assert_eq!(app.db().wakeups(g.id).unwrap().len(), 3);
        connection.execute_batch("DROP TRIGGER fail_delivery").unwrap();
        tick(&app, None).unwrap();
        tick(&app, None).unwrap();
        let got = app.db().pending(otto.id).unwrap();
        assert_eq!(got.len(), 1, "fired once");
        assert!(got[0].text.starts_with("@otto wake-up #1: check the CI"), "{}", got[0].text);
        assert_eq!(got[0].meta.as_ref().unwrap()["code"], "wake_time");
        assert!(app.db().pending(kai.id).unwrap().is_empty());
        assert_eq!(app.db().wakeups(g.id).unwrap().len(), 2);
        // cancel: not someone else's, unless the lead
        assert!(cancel(&app, &g, 3, "otto").is_err());
        cancel(&app, &g, 3, "lead").unwrap();
        // a condition is set at once; its first check runs in the background (a slow one does
        // not keep the caller waiting)
        #[cfg(windows)]
        let slow = vec!["ping".to_string(), "-n".into(), "30".into(), "127.0.0.1".into()];
        #[cfg(unix)]
        let slow = vec!["sleep".to_string(), "30".into()];
        let started = std::time::Instant::now();
        let cond =
            Create { due_at: None, cmd: slow, cwd: Some(home.to_string_lossy().into_owned()), ..new("otto", at(0)) };
        let v = create(&app, &g, cond).unwrap();
        assert!(started.elapsed() < Duration::from_secs(5));
        assert!(v["wakeup"]["cmd"].is_array());
        let gone = Create { cwd: Some("/no/such/folder/quattro".into()), ..new("otto", at(0)) };
        assert!(create(&app, &g, Create { due_at: None, cmd: vec!["x".into()], ..gone }).is_err());
        app.dismiss(g.id, "lead", "otto").unwrap();
        assert!(app.db().wakeups(g.id).unwrap().is_empty());
        let _ = std::fs::remove_dir_all(&home);
    }
}
