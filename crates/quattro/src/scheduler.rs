//! Wakes members: picks idle members with pending routed messages, claims
//! those messages for a run, runs one headless turn of the member's engine
//! and settles the run (ack on success, release on failure or stop).

use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, Result};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio::sync::Notify;

use crate::app::{App, RunHandle};
use crate::engine::{self, EngineEvent, TurnInput};
use crate::model::{BOSS, Event, Group, Member, Message, Run};
use crate::prompts::{self, Vars, Wake};
use crate::snapshots;

/// Unrouted chat shown as context in a wake prompt.
const AMBIENT_LIMIT: i64 = 30;
/// A turn longer than this is stopped.
const MAX_TURN: Duration = Duration::from_secs(3 * 60 * 60);

pub async fn run(app: Arc<App>) {
    loop {
        if let Err(e) = tick(&app) {
            eprintln!("quattro: scheduler: {e:#}");
        }
        tokio::select! {
            _ = app.wake.notified() => {}
            _ = tokio::time::sleep(Duration::from_secs(5)) => {}
        }
    }
}

/// Starts a turn for every member that needs one, within the concurrency cap.
fn tick(app: &Arc<App>) -> Result<()> {
    let candidates = app.db().members_to_wake()?;
    for m in candidates {
        let busy = app.running.lock().unwrap_or_else(|e| e.into_inner()).len();
        if busy >= app.cfg.max_running {
            break;
        }
        if let Some(turn) = prepare(app, &m)? {
            let app = app.clone();
            tokio::spawn(async move { execute(app, turn).await });
        }
    }
    Ok(())
}

/// A claimed turn, ready to run.
struct Turn {
    member: Member,
    group: Group,
    run: Run,
    system: String,
    prompt: String,
    stop: Arc<Notify>,
}

/// Whether agents may start another agent-triggered run in a group.
enum Budget {
    Allow,
    Deny,
    /// Denied, and this call is the one that paused the group.
    JustPaused(Group),
}

/// Messages from the boss always wake; agent-triggered runs spend the
/// group's chain budget, which resets when the boss posts.
fn check_budget(db: &crate::store::Store, group: &Group, pending: &[Message]) -> Result<Budget> {
    if pending.iter().any(|x| x.sender == BOSS) {
        return Ok(Budget::Allow);
    }
    if group.paused {
        return Ok(Budget::Deny);
    }
    if group.chain_used >= group.chain_budget {
        return Ok(if db.pause_chain(group.id)? { Budget::JustPaused(db.group(group.id)?) } else { Budget::Deny });
    }
    db.charge_chain(group.id)?;
    Ok(Budget::Allow)
}

/// Claims the member's pending messages for a new run and builds its prompt.
/// Returns `None` when the group's chain budget does not allow the run.
fn prepare(app: &Arc<App>, m: &Member) -> Result<Option<Turn>> {
    let db = app.db();
    let group = db.group(m.group_id)?;
    let pending = db.pending(m.id)?;
    match check_budget(&db, &group, &pending)? {
        Budget::Allow => {}
        Budget::Deny => return Ok(None),
        Budget::JustPaused(g) => {
            drop(db);
            app.emit(Event::Group { group: g.clone() });
            app.system_message(
                g.id,
                &format!(
                    "老板上次发言后，成员之间已经连续互相叫醒 {} 次，团队先停下了；老板发言后会继续。",
                    g.chain_budget
                ),
            );
            return Ok(None);
        }
    }

    let run = db.create_run(m, "")?;
    db.claim(m.id, run.id)?;
    // everything posted so far is now read by this member (the "working" event carries it: 已读)
    let read_to = db.max_message_id(m.group_id)?;
    db.advance_cursor(m.id, read_to)?;
    let member = db.set_status(m.id, "working", "starting")?;

    // Routed messages always; recent unrouted chat as context, capped.
    let ambient: Vec<Message> =
        db.messages(m.group_id, m.cursor, None, AMBIENT_LIMIT)?.into_iter().filter(|x| x.sender != m.name).collect();
    let omitted = (db.count_unseen(m.group_id, m.cursor, &m.name)? - ambient.len() as i64).max(0);
    let mut messages: Vec<(Message, bool)> = pending.into_iter().map(|x| (x, true)).collect();
    for x in ambient {
        if !messages.iter().any(|(y, _)| y.id == x.id) {
            messages.push((x, false));
        }
    }
    messages.sort_by_key(|(x, _)| x.id);

    let team = db.members(m.group_id)?;
    let my_cards: Vec<_> = db
        .cards(m.group_id)?
        .into_iter()
        .filter(|c| c.assignee.as_deref() == Some(&m.name) && c.status != "done")
        .collect();
    drop(db);

    let bin = app.cfg.bin.to_string_lossy().replace('\\', "/");
    let vars = Vars { member: &member, group: &group, bin: &bin };
    let system = prompts::system(&vars);
    let prompt = prompts::wake(&Wake { group: &group, team: &team, messages: &messages, omitted, my_cards: &my_cards });
    let turn = Turn { member, group, run, system, prompt, stop: Arc::new(Notify::new()) };

    app.running
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(turn.member.id, RunHandle { pid: None, stop: turn.stop.clone() });
    app.emit_member(&turn.member);
    app.emit(Event::Run { group_id: turn.group.id, run: turn.run.clone() });
    Ok(Some(turn))
}

/// How one attempt of a turn ended.
#[derive(Default)]
struct Outcome {
    ok: bool,
    stopped: bool,
    error: Option<String>,
    session: Option<String>,
    /// The agent did something (a tool call or text), so a retry could repeat work.
    did_work: bool,
}

async fn execute(app: Arc<App>, t: Turn) {
    let run_dir = app.runs_dir().join(t.run.id.to_string());
    let log_path = run_dir.join("output.log");
    // what the directory looked like before the turn (best effort: a failure only loses the record)
    let (home, group_id, cwd) = (app.cfg.home.clone(), t.group.id, PathBuf::from(&t.group.cwd));
    let before = {
        let (home, cwd) = (home.clone(), cwd.clone());
        tokio::task::spawn_blocking(move || snapshots::Store::new(&home, group_id).snapshot(&cwd))
            .await
            .ok()
            .and_then(Result::ok)
            .flatten()
    };
    let result = async {
        std::fs::create_dir_all(&run_dir)?;
        app.db().set_run_log(t.run.id, &log_path.to_string_lossy())?;
        let mut out = attempt(&app, &t, t.member.session_id.as_deref(), &run_dir, &log_path).await?;
        // A resume that failed before doing anything: start a fresh conversation once.
        if !out.ok && !out.stopped && !out.did_work && t.member.session_id.is_some() {
            log(&log_path, "--- resume failed; retrying with a new conversation ---");
            out = attempt(&app, &t, None, &run_dir, &log_path).await?;
        }
        anyhow::Ok(out)
    }
    .await;
    let out = result.unwrap_or_else(|e| Outcome { error: Some(format!("{e:#}")), ..Default::default() });
    if let Some(before) = before {
        let dir = run_dir.clone();
        let _ = tokio::task::spawn_blocking(move || -> Result<()> {
            if let Some(after) = snapshots::Store::new(&home, group_id).snapshot(&cwd)? {
                let changes = snapshots::compare(&before, &after);
                if !changes.is_empty() {
                    snapshots::save(&dir, &changes)?;
                }
            }
            Ok(())
        })
        .await;
    }
    settle(&app, &t, out);
}

/// Records the run's end and returns the member to the right state.
fn settle(app: &Arc<App>, t: &Turn, out: Outcome) {
    app.running.lock().unwrap_or_else(|e| e.into_inner()).remove(&t.member.id);
    let settled = (|| -> Result<(Run, Option<Member>)> {
        let db = app.db();
        if out.session.is_some() {
            db.set_session(t.member.id, out.session.as_deref())?;
        }
        let (run_status, member_status) = match (out.ok, out.stopped) {
            (true, _) => ("ok", "idle"),
            (false, true) => ("stopped", "stopped"),
            (false, false) => ("failed", "error"),
        };
        if out.ok {
            db.ack_run(t.run.id)?;
        } else {
            db.release_run(t.run.id)?;
        }
        let run = db.finish_run(t.run.id, run_status, out.error.as_deref())?;
        // The member may have been dismissed meanwhile.
        let member = db.member(t.member.id).ok();
        let member = match member {
            Some(_) => {
                let activity = if out.ok { String::new() } else { out.error.clone().unwrap_or_default() };
                Some(db.set_status(t.member.id, member_status, &engine::one_line(&activity, 200))?)
            }
            None => None,
        };
        Ok((run, member))
    })();
    match settled {
        Ok((run, member)) => {
            app.emit(Event::Run { group_id: t.group.id, run });
            if let Some(m) = member {
                app.emit_member(&m);
            }
            if !out.ok && !out.stopped {
                let why = out.error.as_deref().map(|e| engine::one_line(e, 300)).unwrap_or_default();
                app.system_message(
                    t.group.id,
                    &format!(
                        "{} 这一轮失败了：{why}。发给它的消息还在，给它发消息或在成员页重试即可继续。",
                        t.member.name
                    ),
                );
            }
        }
        Err(e) => eprintln!("quattro: settling run {}: {e:#}", t.run.id),
    }
    app.wake.notify_one();
}

/// Runs the engine process once and follows its event stream.
async fn attempt(app: &Arc<App>, t: &Turn, session: Option<&str>, run_dir: &Path, log_path: &Path) -> Result<Outcome> {
    let engine = engine::get(&t.member.engine).with_context(|| format!("unknown engine {}", t.member.engine))?;
    let cwd = PathBuf::from(&t.group.cwd);
    let identity = vec![
        ("QUATTRO_URL".to_string(), format!("http://127.0.0.1:{}", app.cfg.port)),
        ("QUATTRO_GROUP".to_string(), t.group.id.to_string()),
        ("QUATTRO_MEMBER".to_string(), t.member.name.clone()),
    ];
    let inv = engine.invocation(&TurnInput {
        model: t.member.model.as_deref(),
        effort: t.member.effort.as_deref(),
        session_id: session,
        system: &t.system,
        prompt: &t.prompt,
        run_dir,
        identity: &identity,
    })?;
    std::fs::write(run_dir.join("prompt.md"), &t.prompt)?;
    log(log_path, &format!("--- {} {} ---", inv.program, inv.args.join(" ")));

    let mut cmd = Command::new(&inv.program);
    cmd.args(&inv.args)
        .current_dir(&cwd)
        .envs(identity.iter().map(|(k, v)| (k.as_str(), v.as_str())))
        .env("PATH", path_with_bin(&app.cfg.bin))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    let mut child = cmd.spawn().with_context(|| format!("starting {} (is it installed and on PATH?)", inv.program))?;
    let pid = child.id();
    if let Some(h) = app.running.lock().unwrap_or_else(|e| e.into_inner()).get_mut(&t.member.id) {
        h.pid = pid;
    }

    let mut stdin = child.stdin.take().context("no stdin")?;
    stdin.write_all(inv.stdin.as_bytes()).await?;
    drop(stdin);

    let stderr = child.stderr.take().context("no stderr")?;
    let err_log = log_path.to_path_buf();
    let stderr_task = tokio::spawn(async move {
        let mut tail: Vec<String> = vec![];
        let mut lines = BufReader::new(stderr).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            log(&err_log, &format!("[stderr] {line}"));
            if !line.trim().is_empty() {
                tail.push(line);
                if tail.len() > 8 {
                    tail.remove(0);
                }
            }
        }
        tail.join("\n")
    });

    let stdout = child.stdout.take().context("no stdout")?;
    let mut lines = BufReader::new(stdout).lines();
    let mut out = Outcome::default();
    let mut finished: Option<(bool, Option<String>)> = None;
    let follow = async {
        while let Ok(Some(line)) = lines.next_line().await {
            log(log_path, &line);
            for ev in engine.parse_line(&line) {
                match ev {
                    EngineEvent::Session(id) => out.session = Some(id),
                    EngineEvent::Activity(a) => {
                        out.did_work = true;
                        if let Ok(m) = app.db().set_activity(t.member.id, &a) {
                            app.emit_member(&m);
                        }
                    }
                    EngineEvent::Finished { ok, error } => finished = Some((ok, error)),
                }
            }
        }
    };
    let stopped = tokio::select! {
        _ = follow => false,
        _ = t.stop.notified() => true,
        _ = tokio::time::sleep(MAX_TURN) => {
            out.error = Some(format!("the turn ran longer than {} minutes", MAX_TURN.as_secs() / 60));
            true
        }
    };
    if stopped {
        kill_tree(pid, &mut child).await;
        out.stopped = out.error.is_none();
    }
    let status = child.wait().await?;
    let stderr_tail = stderr_task.await.unwrap_or_default();
    if !out.stopped && out.error.is_none() {
        match finished {
            Some((ok, error)) => {
                out.ok = ok;
                out.error = error;
            }
            None => {
                out.ok = false;
                let tail = if stderr_tail.is_empty() { String::new() } else { format!(": {stderr_tail}") };
                out.error = Some(format!("{} exited with {status} before finishing the turn{tail}", inv.program));
            }
        }
    }
    log(log_path, &format!("--- exit {status} ---"));
    Ok(out)
}

/// Stops the engine and everything it started.
async fn kill_tree(pid: Option<u32>, child: &mut tokio::process::Child) {
    #[cfg(windows)]
    if let Some(pid) = pid {
        let _ = Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(0x0800_0000)
            .status()
            .await;
    }
    #[cfg(not(windows))]
    let _ = pid;
    let _ = child.start_kill();
}

/// PATH with the directory of this executable first, so agents find `quattro`.
fn path_with_bin(bin: &Path) -> std::ffi::OsString {
    let mut dirs: Vec<PathBuf> = bin.parent().map(|d| vec![d.to_path_buf()]).unwrap_or_default();
    if let Some(path) = std::env::var_os("PATH") {
        dirs.extend(std::env::split_paths(&path));
    }
    std::env::join_paths(dirs).unwrap_or_default()
}

fn log(path: &Path, line: &str) {
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
        let _ = writeln!(f, "{line}");
    }
}
