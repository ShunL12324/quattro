//! "Wake me later": a member sets a wake-up and ends its turn; the daemon keeps it and posts a
//! notice that wakes that member, at a time or when a command it runs now and then succeeds.
//!
//! - No model runs while waiting: only the check command, one at a time per wake-up. A check may
//!   take a while (a build, a deploy): the next one starts once it has ended. One that runs past
//!   [`CHECK_FOR`] is stopped with its children, and whatever a check left running is ended with it
//!   on Windows (a hung `ssh` would otherwise stay on the boss's machine for good). Stopped
//!   [`MAX_STOPPED`] times in a row, the wake-up ends and wakes its member with why: it would
//!   otherwise never fire. One that fails the same way [`FAILING_TELL`] times in a row with
//!   something to say (or exit 126/127: a program not found) is told to its member once, and stays.
//! - On Windows a check's bare `bash` / `sh` is Git Bash: the one on PATH is often WSL's launcher,
//!   where the `C:/…` paths a check names do not exist.
//! - Kept in the database: a restart or a handover goes on with them; a time missed while no
//!   daemon ran fires at start and says so.

mod repeat;
pub use repeat::Repeat;

use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::process::Stdio;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use anyhow::{Result, bail};
use chrono::{DateTime, Local};
use rusqlite::Row;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::io::AsyncReadExt;

use crate::app::App;
use crate::coded::Notice;
use crate::model::{BOSS, Group};

/// Checks run at most this often unless asked otherwise.
pub const EVERY: i64 = 60;
const SHORT_MINUTES: i64 = 5;
/// From this short timer in a row on, whoever sets one hears that `--when` costs no turns.
const STREAK: i64 = 3;
const STREAK_WINDOW_MINUTES: i64 = 30;
/// How long one check may run (apart from how often checks run: a build takes minutes).
const CHECK_FOR: Duration = Duration::from_secs(10 * 60);
/// Checks stopped this many times in a row end the wake-up.
const MAX_STOPPED: u32 = 3;
/// Checks failing the same way this many times in a row are told to the member (once).
const FAILING_TELL: u32 = 3;
/// Lines of a check's output kept (shown when it fires).
const TAIL_LINES: usize = 20;
/// Bytes of a check's output read back (the tail is cut from these).
const TAIL_BYTES: usize = 64 * 1024;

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
    })
}

/// Wake-ups whose check runs now.
static RUNNING: Mutex<Option<HashSet<i64>>> = Mutex::new(None);

fn running(f: impl FnOnce(&mut HashSet<i64>) -> bool) -> bool {
    let mut r = RUNNING.lock().unwrap_or_else(PoisonError::into_inner);
    f(r.get_or_insert_with(HashSet::new))
}

/// Checks stopped in a row, per wake-up (a restart counts from 0 again).
static STOPPED: Mutex<Option<HashMap<i64, u32>>> = Mutex::new(None);

/// Counts a stopped check (`true`) or clears the count (`false`); returns the checks stopped in a row.
fn stopped_in_a_row(id: i64, stopped: bool) -> u32 {
    let mut s = STOPPED.lock().unwrap_or_else(PoisonError::into_inner);
    let s = s.get_or_insert_with(HashMap::new);
    if !stopped {
        s.remove(&id);
        return 0;
    }
    let n = s.entry(id).or_default();
    *n += 1;
    *n
}

/// A wake-up's last failure: exit code, output, in a row.
type Failure = (i32, String, u32);

/// The last failure per wake-up.
static FAILING: Mutex<Option<HashMap<i64, Failure>>> = Mutex::new(None);

/// Counts a failed check that says why (or could not find its program); clears the count for any
/// other outcome (`None`). Returns how many in a row failed the same way.
fn failing_in_a_row(id: i64, failed: Option<(i32, &str)>) -> u32 {
    let mut f = FAILING.lock().unwrap_or_else(PoisonError::into_inner);
    let f = f.get_or_insert_with(HashMap::new);
    let Some((code, out)) = failed.filter(|(code, out)| matches!(code, 126 | 127) || !out.is_empty()) else {
        f.remove(&id);
        return 0;
    };
    let entry = f.entry(id).or_insert((code, out.to_string(), 0));
    if entry.0 != code || entry.1 != out {
        *entry = (code, out.to_string(), 0);
    }
    entry.2 += 1;
    entry.2
}

fn parse(t: &str) -> Option<DateTime<Local>> {
    DateTime::parse_from_rfc3339(t).ok().map(|d| d.with_timezone(&Local))
}

fn short_timer(set: DateTime<Local>, due: DateTime<Local>) -> bool {
    // The stored creation time has millisecond precision.
    due.timestamp_millis() - set.timestamp_millis() <= SHORT_MINUTES * 60_000
}

fn hm(t: &str) -> String {
    parse(t).map_or_else(|| t.to_string(), |d| d.format("%H:%M").to_string())
}

// ---------------------------------------------------------------- the loop

pub async fn run(app: Arc<App>) {
    loop {
        // about to leave: the next daemon goes on with them
        if !app.leaving()
            && let Err(e) = tick(&app)
        {
            eprintln!("quattro: wake-ups: {e:#}");
        }
        tokio::time::sleep(Duration::from_secs(2)).await;
    }
}

fn tick(app: &Arc<App>) -> Result<()> {
    let now = Local::now();
    // the list first: the database is locked again for each one that fires
    let all = app.db().live_wakeups()?;
    for w in all {
        if w.due_at.is_some() {
            if let Err(e) = timed(app, &w, now, false) {
                eprintln!("quattro: wake-up #{}: {e:#}", w.id);
            }
            continue;
        }
        let (Some(cmd), Some(cwd)) = (w.cmd.clone(), w.cwd.clone()) else { continue };
        let due = w.last_at.as_deref().and_then(parse).is_none_or(|last| (now - last).num_seconds() >= w.every);
        if !due || !running(|r| r.insert(w.id)) {
            continue;
        }
        start_check(app, w, cmd, cwd);
    }
    Ok(())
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
        w.repeat.is_none() && parse(&w.created_at).is_some_and(|set| short_timer(set, due)),
    );
    if w.repeat.is_some() {
        notice.text.push_str(" (repeating schedule, already set for the next occurrence)");
    }
    if paused && late {
        notice = notice.of_pause();
    }
    fire(app, w, notice);
}

/// The boss goes on in these chats: wake-ups that came due while they were paused fire now.
pub fn after_pause(app: &App, groups: &[i64]) -> Result<()> {
    let now = Local::now();
    let all = app.db().live_wakeups()?;
    for w in all.iter().filter(|w| groups.contains(&w.group_id)) {
        timed(app, w, now, true)?;
    }
    Ok(())
}

/// Runs a check in the background (marked running already), then settles it.
fn start_check(app: &Arc<App>, w: Wakeup, cmd: Vec<String>, cwd: String) {
    let app = app.clone();
    tokio::spawn(async move {
        let result = check(&cmd, &cwd, CHECK_FOR).await;
        running(|r| r.remove(&w.id));
        settle(&app, &w, &cmd, result);
    });
}

/// What a check in the loop came to: fired (met, or it can no longer run, or stopped once too
/// often), or recorded for the next one.
fn settle(app: &App, w: &Wakeup, cmd: &[String], result: Result<(Option<i32>, String)>) {
    // cancelled meanwhile
    if app.db().wakeup(w.id).is_err() {
        stopped_in_a_row(w.id, false);
        return;
    }
    let (code, out) = match result {
        Ok(r) => r,
        // the folder is gone, or the program: waiting would be forever
        Err(e) => {
            let text = format!("the check could not start: {e:#}");
            fire(app, w, Notice::wake_failed(&w.member, w.id, &w.note, &text));
            return;
        }
    };
    if code == Some(0) {
        stopped_in_a_row(w.id, false);
        let at = Local::now().format("%H:%M").to_string();
        fire(app, w, Notice::wake_condition(&w.member, w.id, &w.note, &at, w.checks + 1, &cmd.join(" "), &out));
        return;
    }
    let failing = failing_in_a_row(w.id, code.map(|c| (c, out.as_str())));
    if failing == FAILING_TELL
        && let Some(code) = code
    {
        let notice = Notice::wake_check_failing(&w.member, w.id, &w.note, &cmd.join(" "), code, failing, &out);
        app.notify(w.group_id, notice, &[&w.member]);
    }
    let stopped = stopped_in_a_row(w.id, code.is_none());
    if stopped >= MAX_STOPPED {
        stopped_in_a_row(w.id, false);
        let mut why = format!(
            "the check `{}` was stopped {stopped} times in a row: each ran longer than {} minutes, so it would never \
             fire. The wake-up is removed; set one with a check that ends sooner",
            cmd.join(" "),
            CHECK_FOR.as_secs() / 60
        );
        if !out.is_empty() {
            why.push_str(&format!("\n```\n{out}\n```"));
        }
        fire(app, w, Notice::wake_failed(&w.member, w.id, &w.note, &why));
        return;
    }
    if let Err(e) = app.db().checked(w.id, code, &out) {
        eprintln!("quattro: wake-up #{}: {e:#}", w.id);
    } else {
        app.emit(crate::model::Event::WakeupsChanged { group_id: w.group_id });
    }
}

/// Post the notice and advance or consume the wake-up in a single transaction.
fn fire(app: &App, w: &Wakeup, notice: Notice) {
    failing_in_a_row(w.id, None);
    let extra = crate::store::MessageExtra {
        meta: Some(notice.meta()),
        wakeup: Some(Box::new(w.clone())),
        ..Default::default()
    };
    match app.post_waking(w.group_id, crate::model::SYSTEM, &notice.text, &extra, &[&w.member], None) {
        Ok(_) => {
            if w.repeat.is_none() {
                app.waiting_changed(w.group_id);
            }
            app.emit(crate::model::Event::WakeupsChanged { group_id: w.group_id });
        }
        Err(e) => eprintln!("quattro: wake-up #{}: {e:#}", w.id),
    }
}

// ---------------------------------------------------------------- one check

/// Runs `cmd` in `cwd` (no shell in between), stopped with its children after `limit`. Returns
/// its exit code (`None`: stopped) and the tail of its output; an error when it could not start.
pub async fn check(cmd: &[String], cwd: &str, limit: Duration) -> Result<(Option<i32>, String)> {
    let Some((program, args)) = cmd.split_first() else { bail!("no command") };
    if !Path::new(cwd).is_dir() {
        bail!("its folder {cwd} is gone");
    }
    let path = crate::runtime::user_path::get().await;
    let mut c = crate::daemon::start::program(program_for(program, &path));
    c.args(args)
        .current_dir(cwd)
        .env("PATH", &*path)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(unix)]
    c.process_group(0); // its children can be stopped with it
    let mut child = c.spawn().map_err(|e| anyhow::anyhow!("{program}: {e}"))?;
    let pid = child.id();
    // Windows: everything the check starts is in one job, ended with it (Git Bash's own programs
    // do not show up as its children, so stopping the tree would miss them)
    #[cfg(windows)]
    let _job = job_of(&child);
    // what it printed, kept as it comes (a process it left behind may hold the pipe open: the
    // reading is not waited on for long once the check itself has ended)
    let kept: Arc<Mutex<Vec<u8>>> = Arc::default();
    let read = |s: Option<Box<dyn tokio::io::AsyncRead + Unpin + Send>>, kept: Arc<Mutex<Vec<u8>>>| async move {
        let Some(mut s) = s else { return };
        let mut buf = [0u8; 8192];
        while let Ok(n) = s.read(&mut buf).await {
            if n == 0 {
                break;
            }
            let mut k = kept.lock().unwrap_or_else(PoisonError::into_inner);
            k.extend_from_slice(&buf[..n]);
            if k.len() > TAIL_BYTES {
                let cut = k.len() - TAIL_BYTES;
                k.drain(..cut);
            }
        }
    };
    let out = tokio::spawn(read(child.stdout.take().map(|s| Box::new(s) as _), kept.clone()));
    let err = tokio::spawn(read(child.stderr.take().map(|s| Box::new(s) as _), kept.clone()));
    let (code, stopped) = match tokio::time::timeout(limit, child.wait()).await {
        Ok(status) => (status?.code(), false),
        Err(_) => {
            if let Some(pid) = pid {
                kill_tree(pid).await;
            }
            let _ = child.kill().await;
            (None, true)
        }
    };
    for reader in [out, err] {
        let abort = reader.abort_handle();
        if tokio::time::timeout(Duration::from_secs(2), reader).await.is_err() {
            abort.abort();
        }
    }
    let bytes = kept.lock().unwrap_or_else(PoisonError::into_inner).clone();
    let text = crate::runtime::console::text(&bytes);
    let lines: Vec<&str> = text.lines().collect();
    let mut tail = lines[lines.len().saturating_sub(TAIL_LINES)..].join("\n");
    if stopped {
        tail.push_str(&format!("\n(stopped: still running after {}s)", limit.as_secs()));
    }
    Ok((code, tail.trim().to_string()))
}

/// The program a check names: on Windows a bare `bash` or `sh` is Git Bash's (crate::runtime::user_path::git_bash).
fn program_for(name: &str, path: &std::ffi::OsStr) -> std::path::PathBuf {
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
}

/// `POST /api/groups/{g}/wakeups`: a member or its lead sets a wake-up. A condition is checked
/// right away, in the background: one already true wakes the member at once, and so does a
/// program that does not start (with why).
pub fn create(app: &Arc<App>, group: &Group, b: Create) -> Result<Value> {
    let m = app.member(group.id, &b.member)?;
    let by = b.by.as_deref().unwrap_or(&b.member);
    if by != b.member && !can_manage(app, group, by)? {
        bail!("only the thread owner, project lead or boss may schedule another member");
    }
    if b.every.is_some() && b.cmd.is_empty() {
        bail!("--every is the check interval for --when, use --repeat for a schedule");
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
            let w = app.db().add_wakeup(&new(None, Some(b.cmd.clone()), Some(cwd.clone())))?;
            app.waiting_changed(group.id);
            app.emit(crate::model::Event::WakeupsChanged { group_id: group.id });
            // the first check right away, in the background: the caller does not wait on a slow
            // one (met: the member is woken; a program that does not start: woken with why)
            if running(|r| r.insert(w.id)) {
                start_check(app, w.clone(), b.cmd, cwd);
            }
            Ok(json!({ "wakeup": w }))
        }
        _ => bail!("a time (--in / --at) or a condition (--when -- COMMAND), one of them"),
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
    if w.repeat.is_none() {
        app.waiting_changed(group.id);
    }
    app.emit(crate::model::Event::WakeupsChanged { group_id: group.id });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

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
        };

        let hinted = |set: Value| set["hint"].as_str().is_some_and(|h| h.contains("quattro wake --when"));
        for reset_by in [member.name.as_str(), BOSS] {
            for _ in 0..STREAK - 1 {
                assert!(!hinted(create(&app, &group, timer("otto", 0)).unwrap()));
                tick(&app).unwrap();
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
            tick(&app).unwrap();
        }
        let cond = Create {
            due_at: None,
            cmd: vec!["quattro".into(), "--version".into()],
            cwd: Some(home.path().to_string_lossy().into_owned()),
            ..timer("otto", 0)
        };
        let added = create(&app, &group, cond).unwrap();
        let w = app.db().wakeup(added["wakeup"]["id"].as_i64().unwrap()).unwrap();
        settle(&app, &w, w.cmd.as_ref().unwrap(), Ok((Some(0), String::new())));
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
            })
            .unwrap();
        db.pause(g.id).unwrap();
        drop(db);
        let app = App::new(cfg, Store::open(&path).unwrap());
        let current = || app.db().wakeup(w.id).unwrap();
        let pending = || app.db().pending(m.id).unwrap();
        tick(&app).unwrap();
        assert!(pending().is_empty());
        app.db().unpause(g.id).unwrap();
        app.db().sql("CREATE TRIGGER broken BEFORE INSERT ON inbox BEGIN SELECT RAISE(ABORT, 'broken'); END;");
        tick(&app).unwrap();
        assert_eq!(current().runs, 0);
        app.db().sql("DROP TRIGGER broken");
        after_pause(&app, &[thread.id]).unwrap();
        timed(&app, &w, Local::now(), false).unwrap();
        tick(&app).unwrap();
        let first = current();
        assert_eq!(first.runs, 1);
        assert_eq!(first.last_run_status.as_deref(), Some("running"));
        assert!(parse(first.due_at.as_deref().unwrap()).unwrap() > Local::now());
        assert_eq!(pending().len(), 1);
        assert_eq!(first.last_msg_id, Some(pending()[0].id));
        app.db().read_upto(m.id, first.last_msg_id.unwrap()).unwrap();
        assert_eq!(pending().len(), 1, "a read without a turn cannot complete recurring work");
        let again = || {
            app.db().sql(&format!("UPDATE wakeups SET due_at = '{past}'"));
            tick(&app).unwrap();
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
        tick(&app).unwrap();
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
        };
        create(&app, &g, new).unwrap();
        tick(&app).unwrap();
        assert!(app.db().pending(otto.id).unwrap().is_empty());
        crate::daemon::pause::go_on(&app, None).unwrap();
        tick(&app).unwrap();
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
        tick(&app).unwrap();
        assert_eq!(app.db().max_message_id(g.id).unwrap(), before);
        assert_eq!(app.db().wakeups(g.id).unwrap().len(), 3);
        connection.execute_batch("DROP TRIGGER fail_delivery").unwrap();
        tick(&app).unwrap();
        tick(&app).unwrap();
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

    /// A check that keeps running past its time is stopped; stopped a few times in a row, the
    /// wake-up ends and wakes its member with why (it would never fire otherwise). A check that
    /// ends in between starts the count again.
    #[test]
    fn checks_stopped_again_and_again_wake_the_member() {
        use crate::app::Config;
        use crate::store::{MemberConfig, Store};
        let home = std::env::temp_dir().join(format!("quattro-wake-stopped-{}", std::process::id()));
        std::fs::create_dir_all(&home).unwrap();
        let cfg = Config { home: home.clone(), port: 0, max_running: 1, bin: Default::default(), token: String::new() };
        let app = App::new(cfg, Store::memory());
        let (g, otto) = {
            let db = app.db();
            let claude = MemberConfig { engine: Some("claude".into()), ..Default::default() };
            let g = db.create_group("g", &home.to_string_lossy()).unwrap();
            db.create_member(g.id, "lead", true, &claude).unwrap();
            (g.clone(), db.create_member(g.id, "otto", false, &claude).unwrap())
        };
        let cmd = vec!["cargo".to_string(), "build".into()];
        let w = app
            .db()
            .add_wakeup(&New {
                repeat: None,
                group_id: g.id,
                member_id: otto.id,
                member: "otto".into(),
                note: "the build".into(),
                due_at: None,
                cmd: Some(cmd.clone()),
                cwd: Some(home.to_string_lossy().into_owned()),
                every: 60,
                card: None,
            })
            .unwrap();
        let stopped = || Ok((None, "Compiling…\n(stopped: still running after 600s)".to_string()));
        settle(&app, &w, &cmd, stopped());
        settle(&app, &w, &cmd, Ok((Some(101), "error".into())));
        for _ in 1..MAX_STOPPED {
            settle(&app, &w, &cmd, stopped());
        }
        assert!(app.db().pending(otto.id).unwrap().is_empty(), "the count started again after a check that ended");
        assert_eq!(app.db().wakeup(w.id).unwrap().checks, i64::from(MAX_STOPPED) + 1);
        settle(&app, &w, &cmd, stopped());
        let got = app.db().pending(otto.id).unwrap();
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].meta.as_ref().unwrap()["code"], "wake_failed");
        assert!(got[0].text.contains("stopped 3 times in a row"), "{}", got[0].text);
        assert!(got[0].text.contains("still running after 600s"), "{}", got[0].text);
        assert!(app.db().wakeup(w.id).is_err(), "removed");
        let _ = std::fs::remove_dir_all(&home);
    }

    /// A check that fails the same way, saying why, is told to its member once; the wake-up stays.
    #[test]
    fn a_check_failing_the_same_way_is_told_once() {
        use crate::app::Config;
        use crate::store::{MemberConfig, Store};
        let home = std::env::temp_dir().join(format!("quattro-wake-failing-{}", std::process::id()));
        std::fs::create_dir_all(&home).unwrap();
        let cfg = Config { home: home.clone(), port: 0, max_running: 1, bin: Default::default(), token: String::new() };
        let app = App::new(cfg, Store::memory());
        let (g, otto) = {
            let db = app.db();
            let claude = MemberConfig { engine: Some("claude".into()), ..Default::default() };
            let g = db.create_group("g", &home.to_string_lossy()).unwrap();
            db.create_member(g.id, "lead", true, &claude).unwrap();
            (g.clone(), db.create_member(g.id, "otto", false, &claude).unwrap())
        };
        let cmd = vec!["bash".to_string(), "-c".into(), "cd C:/x && make".into()];
        let w = app
            .db()
            .add_wakeup(&New {
                repeat: None,
                group_id: g.id,
                member_id: otto.id,
                member: "otto".into(),
                note: "the build".into(),
                due_at: None,
                cmd: Some(cmd.clone()),
                cwd: Some(home.to_string_lossy().into_owned()),
                every: 60,
                card: None,
            })
            .unwrap();
        let broken = || Ok((Some(1), "cd: C:/x: No such file or directory".to_string()));
        // a quiet "not yet" is never told
        for _ in 0..FAILING_TELL + 2 {
            settle(&app, &w, &cmd, Ok((Some(1), String::new())));
        }
        // the same failure, broken once by another: counted from there
        settle(&app, &w, &cmd, broken());
        settle(&app, &w, &cmd, Ok((Some(2), "other".into())));
        for _ in 1..FAILING_TELL {
            settle(&app, &w, &cmd, broken());
        }
        assert!(app.db().pending(otto.id).unwrap().is_empty());
        for _ in 0..FAILING_TELL + 2 {
            settle(&app, &w, &cmd, broken());
        }
        let got = app.db().pending(otto.id).unwrap();
        assert_eq!(got.len(), 1, "told once");
        assert_eq!(got[0].meta.as_ref().unwrap()["code"], "wake_check_failing");
        assert!(got[0].text.contains("No such file or directory"), "{}", got[0].text);
        assert!(app.db().wakeup(w.id).is_ok(), "the wake-up stays");
        let _ = std::fs::remove_dir_all(&home);
    }

    /// On Windows a check's `bash` is Git Bash: Windows paths work in it (WSL's has no C:/).
    #[cfg(windows)]
    #[tokio::test]
    async fn bash_in_a_check_is_git_bash() {
        let dir = std::env::temp_dir().to_string_lossy().into_owned();
        let cmd = ["bash".to_string(), "-c".into(), "cd C:/Users && exit 0".into()];
        let (code, out) = check(&cmd, &dir, Duration::from_secs(30)).await.unwrap();
        assert_eq!(code, Some(0), "{out}");
    }

    #[tokio::test]
    async fn a_check_reports_and_is_stopped_when_hung() {
        let dir = std::env::temp_dir().to_string_lossy().into_owned();
        #[cfg(windows)]
        let (ok, fail, hang) = (
            vec!["cmd".to_string(), "/C".into(), "echo ready".into()],
            vec!["cmd".to_string(), "/C".into(), "exit 3".into()],
            vec!["ping".to_string(), "-n".into(), "30".into(), "127.0.0.1".into()],
        );
        #[cfg(unix)]
        let (ok, fail, hang) = (
            vec!["sh".to_string(), "-c".into(), "echo ready".into()],
            vec!["sh".to_string(), "-c".into(), "exit 3".into()],
            vec!["sleep".to_string(), "30".into()],
        );
        let (code, out) = check(&ok, &dir, Duration::from_secs(10)).await.unwrap();
        assert_eq!((code, out.as_str()), (Some(0), "ready"));
        assert_eq!(check(&fail, &dir, Duration::from_secs(10)).await.unwrap().0, Some(3));
        let started = std::time::Instant::now();
        let (code, out) = check(&hang, &dir, Duration::from_secs(1)).await.unwrap();
        assert_eq!(code, None);
        assert!(out.contains("stopped"), "{out}");
        assert!(started.elapsed() < Duration::from_secs(10));
        assert!(check(&["no-such-program-quattro".to_string()], &dir, Duration::from_secs(1)).await.is_err());
        assert!(check(&ok, "/no/such/folder/quattro", Duration::from_secs(1)).await.is_err());
    }
}
