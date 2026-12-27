//! Follow a live turn, track message delivery and decide when the turn has ended.

use super::command::claude;
use crate::engine::{
    Activity, Mail, Outcome, Progress, TurnCtx, command_running, edited_files, log, parse_json, str_at,
};
use crate::model::{ContextUse, TokenReport, Usage};
use anyhow::Result;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use super::inbox::deliver;
use super::jobs::{job_state, wake};
use super::sessions::{Live, live, process_alive, short_id, transcript};

/// How often the session's status and transcript are read while a turn runs.
pub(super) const POLL: Duration = Duration::from_millis(600);

/// Idle this long (after working) ends the turn: a short idle between steps is not the end.
const SETTLE: Duration = Duration::from_millis(1500);

/// An idle session takes a message in its inbox at once; one it has not taken after this long does
/// not keep the turn open any more.
const TAKES: Duration = Duration::from_secs(10);

/// A session that is gone this long after the message, with no sign of having taken it, is woken.
const REWAKE: Duration = Duration::from_secs(15);

/// A session that shows no sign of taking the message within this long has failed the turn (a
/// resume can be slow: MCP servers starting, a long conversation loading). It is stopped first,
/// so it does not take the message later with nobody following it (and again on a retry).
const NO_START: Duration = Duration::from_secs(5 * 60);

/// How long a session started or woken by `claude --bg` may take to show up (a slow resume would
/// otherwise be stopped and started again, and fail the same way).
pub(super) const COME_UP: Duration = Duration::from_secs(2 * 60);

/// Claude Code brings a session whose process died back by itself, and it goes on where it was (seen
/// after 11 seconds, 80 on a busy computer); one that does not go on within this long is lost.
const COME_BACK: Duration = Duration::from_secs(3 * 60);

/// Reads the session until its turn ends; messages arriving meanwhile go into its inbox.
///
/// The session tells when the turn is over through its hooks (`Stop`, `StopFailure`; a
/// `SessionEnd` mid-turn means it went away), the moment it happens. The status file is the
/// fallback — hooks turned off by a policy, a process that died: idle for a moment, the turn is
/// over. It also covers a turn that leaves background tasks running, which the session goes on
/// with after its `Stop`.
///
/// A message that reached the inbox while the model said its last is taken only after the `Stop`: the
/// turn goes on with it, unless it is not taken within [`TAKES`].
///
/// A process that dies mid-turn is brought back by Claude Code, and the session goes on where it was:
/// that is waited for ([`ending`]), and messages that arrive meanwhile are held for it, with those
/// the process had not taken yet (its inbox is gone with it).
///
/// So are messages for a process that is only starting: its inbox opens before it takes the message it
/// was started with, and what lies there would go first.
#[expect(
    clippy::cognitive_complexity,
    clippy::too_many_lines,
    reason = "keep the ordering of transcript updates, cancellation and turn completion visible in one loop"
)]
pub(super) async fn follow(
    ctx: &mut TurnCtx<'_>,
    session: &str,
    mut offset: u64,
    working: bool,
    left: Option<&Value>,
) -> Outcome {
    let mut out = Outcome::default();
    let started = Instant::now();
    let mail = |key: &str| left.map(|a| crate::engine::mail_in(a, key)).unwrap_or_default();
    let left = |key: &str| left.and_then(|a| a.get(key));
    let mut seen = Seen {
        working,
        ended: left("ended").and_then(Value::as_bool) == Some(true),
        starting: left("starting").and_then(Value::as_bool) == Some(true),
        on_the_way: mail("on_the_way"),
        ..Seen::default()
    };
    // messages that found no process to take them
    let mut held = mail("held");
    // the session's process, and whether it went away during the turn
    let mut process = left("pid").and_then(Value::as_u64).or_else(|| live(session).map(|l| l.pid));
    let mut broke = left("broke").and_then(Value::as_bool) == Some(true);
    // one that died and left its status file behind
    let mut dead: Option<u64> = None;
    // what the next daemon needs to follow on, reported whenever it changes
    let handoff = ctx.handoff;
    let mut last_handoff = None;
    let mut report = |offset: u64, seen: &Seen, pid: Option<u64>, broke: bool, held: &[Mail]| {
        let state = json!({
            "session": session, "offset": offset, "working": seen.working, "ended": seen.ended,
            "pid": pid, "broke": broke, "held": held, "on_the_way": seen.on_the_way,
            "starting": seen.starting,
        });
        if last_handoff.as_ref() != Some(&state) {
            last_handoff = Some(state.clone());
            handoff(state);
        }
    };
    report(offset, &seen, process, broke, &held);
    let mut idle_since: Option<Instant> = None;
    let mut progress = Progress::new();
    let mut path = transcript(session);
    let mut tick = tokio::time::interval(POLL);
    let mut checked_alive = Instant::now();
    let mut rewoken = false;
    let mut live_rx = ctx.live.take();
    let mut hooks_rx = ctx.hooks.take();
    loop {
        let incoming = async {
            match live_rx.as_mut() {
                Some(rx) => rx.recv().await,
                None => std::future::pending().await,
            }
        };
        let reported = async {
            match hooks_rx.as_mut() {
                Some(rx) => rx.recv().await,
                None => std::future::pending().await,
            }
        };
        tokio::select! {
            () = ctx.stop.notified() => {
                let _ = claude(ctx.cwd, &["stop".into(), short_id(session)]).await;
                out.stopped = true;
                return out;
            }
            Some(mail) = incoming => {
                log(ctx.log, &format!("--- live input ---\n{}", mail.text));
                // the message belongs to this run now: the session gets it, once it is there again
                // (after those that wait already)
                if !seen.starting && held.is_empty() && hand_over(session, &mail.text).await {
                    seen.on_the_way.push(mail);
                } else {
                    log(ctx.log, "--- the session cannot take it yet: the message waits ---");
                    held.push(mail);
                }
                report(offset, &seen, process, broke, &held);
                idle_since = None;
                progress.saw();
            }
            Some(event) = reported => {
                if str_at(&event, "/session_id") != Some(session) {
                    continue;
                }
                let name = str_at(&event, "/hook_event_name").unwrap_or_default();
                log(ctx.log, &format!("--- {name} ---"));
                progress.saw();
                let failure = match name {
                    "UserPromptSubmit" => {
                        seen.working = true;
                        seen.starting = false;
                        idle_since = None;
                        // the model works on it now (until its first step shows)
                        (ctx.activity)(Activity::thinking());
                        continue;
                    }
                    // background tasks still running: the session goes on; the status file tells
                    "Stop" if nothing_running(event.get("background_tasks")) => None,
                    // all of it for the run (the chat shows its first line)
                    "StopFailure" => {
                        let why = str_at(&event, "/last_assistant_message")
                            .or_else(|| str_at(&event, "/error"))
                            .map(str::trim)
                            .filter(|e| !e.is_empty())
                            .unwrap_or("the turn failed");
                        log(ctx.log, why);
                        Some(why.to_string())
                    }
                    "SessionEnd" if seen.working => Some("the Claude Code session ended during the turn".into()),
                    _ => continue,
                };
                catch_up(ctx, &path, &mut offset, &mut out, &mut seen);
                if failure.is_none() && seen.starting {
                    log(ctx.log, "--- not the end of what it was started with ---");
                    continue;
                }
                if failure.is_none() && !seen.on_the_way.is_empty() {
                    log(ctx.log, "--- a message is still in its inbox: the turn goes on with it ---");
                    idle_since = None;
                    continue;
                }
                if failure.is_none() {
                    let more = take_late(ctx, session, &mut live_rx, &mut held, &mut seen).await;
                    match give_held(ctx, session, &mut held, &mut seen).await {
                        Ok(gave) if more || gave => {
                            idle_since = None;
                            continue;
                        }
                        Ok(_) => {}
                        Err(e) => {
                            out.error = Some(format!("{e:#}"));
                            return out;
                        }
                    }
                }
                out.error = failure.or(seen.error.take());
                out.ok = out.error.is_none();
                return out;
            }
            _ = tick.tick() => {
                // new transcript lines: the run log, and what the agent is doing
                if path.is_none() {
                    path = transcript(session);
                }
                if catch_up(ctx, &path, &mut offset, &mut out, &mut seen) {
                    progress.saw();
                }
                let mut now = live(session);
                // now and then, and before the turn counts as over: is the process behind the
                // status file still there?
                let settled = idle_since.is_some_and(|t| t.elapsed() >= SETTLE);
                if checked_alive.elapsed() > if settled { SETTLE } else { Duration::from_secs(5) } {
                    checked_alive = Instant::now();
                    dead = now.as_ref().map(|l| l.pid).filter(|pid| !process_alive(*pid));
                }
                now = now.filter(|l| dead != Some(l.pid));
                let pid = now.as_ref().map(|l| l.pid);
                // (its status file cannot be read for a moment while it is written: not a break)
                let unread = pid.is_none() && dead != process && process.is_some_and(process_alive);
                if pid != process && !unread {
                    // gone, or back: how long it has been quiet counts from here
                    if let Some(old) = process {
                        broke = true;
                        log(ctx.log, &format!("--- the session's process {old} is gone ---"));
                        // what it had not taken is given again (its last lines may just have come)
                        catch_up(ctx, &path, &mut offset, &mut out, &mut seen);
                        if !seen.on_the_way.is_empty() {
                            log(ctx.log, "--- it had not taken every message: they wait for the session ---");
                            held.splice(0..0, seen.on_the_way.drain(..));
                        }
                    }
                    (process, idle_since) = (pid, None);
                }
                let status = now.map(|l| l.status);
                // the session runs a shell command (also one started before a handover, whose call
                // this daemon did not see)
                let in_shell = status.as_deref() == Some("shell");
                match status.as_deref() {
                    Some("busy" | "shell") => {
                        seen.working = true;
                        idle_since = None;
                        // back at work: it takes what was held for it on the way
                        while let Some(mail) = held.first().filter(|_| !seen.starting) {
                            if !hand_over(session, &mail.text).await {
                                break;
                            }
                            seen.on_the_way.push(held.remove(0));
                        }
                    }
                    Some("idle") | None if seen.working => {
                        let quiet = idle_since.get_or_insert_with(Instant::now).elapsed();
                        if quiet >= SETTLE {
                            // (its last lines may just have come)
                            catch_up(ctx, &path, &mut offset, &mut out, &mut seen);
                        }
                        // (the job's state lags behind; only `stopped` says it is not coming back)
                        let there = || pid.is_some() || job_state(session).is_some_and(|s| s != "stopped");
                        match ending(&seen, quiet, broke, there) {
                            None => {}
                            Some(None) => {
                                // over, unless messages arrived just now: then it goes on with them
                                let more = take_late(ctx, session, &mut live_rx, &mut held, &mut seen).await;
                                match give_held(ctx, session, &mut held, &mut seen).await {
                                    Ok(gave) if more || gave => {
                                        idle_since = None;
                                        continue;
                                    }
                                    Ok(_) => out.ok = true,
                                    Err(e) => out.error = Some(format!("{e:#}")),
                                }
                                return out;
                            }
                            Some(error) => {
                                // not left to come back later, with nobody following it
                                if broke {
                                    let _ = claude(ctx.cwd, &["stop".into(), short_id(session)]).await;
                                }
                                out.error = error;
                                return out;
                            }
                        }
                    }
                    _ => {}
                }
                report(offset, &seen, process, broke, &held);
                // handed to a session that was going down (stopped just before): wake it with the message
                if !seen.working && !rewoken && started.elapsed() > REWAKE && process.is_none() {
                    rewoken = true;
                    held.retain(|mail| mail.text != ctx.prompt);
                    log(ctx.log, "--- the session went away before taking the message; waking it ---");
                    if let Err(e) = wake(ctx, session, ctx.prompt).await {
                        out.error = Some(format!("{e:#}"));
                        return out;
                    }
                }
                if !seen.working && started.elapsed() > NO_START {
                    let mins = NO_START.as_secs() / 60;
                    let pid = live(session).map(|l| l.pid);
                    let _ = claude(ctx.cwd, &["stop".into(), short_id(session)]).await;
                    let deadline = Instant::now() + Duration::from_secs(15);
                    while pid.is_some_and(process_alive) && Instant::now() < deadline {
                        tokio::time::sleep(Duration::from_millis(300)).await;
                    }
                    out.error = Some(if pid.is_some_and(process_alive) {
                        format!(
                            "the Claude Code session did not take the message within {mins} minutes and could not be \
                             stopped: it may still take it (see its log before retrying)"
                        )
                    } else {
                        format!("the Claude Code session did not take the message within {mins} minutes, so it was stopped")
                    });
                    return out;
                }
                if progress.stalled() && !still_going(ctx, session, &path, &seen, in_shell, &mut progress).await {
                    let _ = claude(ctx.cwd, &["stop".into(), short_id(session)]).await;
                    out.error = Some(Progress::error());
                    return out;
                }
            }
        }
    }
}

/// What following a turn has seen in the session.
#[derive(Default)]
struct Seen {
    /// The session took the message (it worked, or said it took a prompt).
    working: bool,
    /// Its process is starting with the message of this turn and has not taken it yet.
    starting: bool,
    /// It said its last: nothing after it is left to do.
    ended: bool,
    /// Messages written to its inbox that its conversation does not show yet.
    on_the_way: Vec<Mail>,
    /// The last API error the transcript showed.
    error: Option<String>,
    /// Tool calls started and not answered yet (by id).
    open_tools: std::collections::HashSet<String>,
}

/// Whether a session quiet for this long is done with its turn, and how (`Some(None)`: well). One
/// whose process never went away is, once it settled. After a break it is only when it had said its
/// last; else it may still go on (`there`: it runs, or is coming back) and is given time for that.
/// So is one with a message in its inbox ([`TAKES`]).
fn ending(seen: &Seen, quiet: Duration, broke: bool, there: impl Fn() -> bool) -> Option<Option<String>> {
    if quiet < SETTLE || (quiet < TAKES && (seen.starting || !seen.on_the_way.is_empty())) {
        return None;
    }
    if !broke || seen.ended {
        return Some(seen.error.clone());
    }
    let cut = || seen.error.clone().or(Some("the Claude Code session ended before the turn was done".into()));
    (quiet >= COME_BACK || !there()).then(cut)
}

/// Whether the model is at work in a session. (Its status alone does not tell: with a command left
/// running in the background, a server for instance, it is not `idle` either, for as long as that runs.)
pub(super) fn at_work(l: &Live, session: &str) -> bool {
    let done = || {
        let said = transcript(session).map(|p| read_new(&p, &mut 0)).unwrap_or_default();
        said.iter().filter_map(|line| parse_json(line)).fold(false, |so_far, v| ends(&v, so_far))
    };
    l.status != "idle" && process_alive(l.pid) && !done()
}

/// Whether an entry leaves the turn at its end: the model's last word, with nothing after it.
fn ends(v: &Value, so_far: bool) -> bool {
    match str_at(v, "/type") {
        Some("assistant") => matches!(str_at(v, "/message/stop_reason"), Some("end_turn" | "stop_sequence")),
        Some("user") => false,
        _ => so_far,
    }
}

/// A turn quiet for [`crate::engine::STALL`] that still goes on: a sub-agent writes its own transcript
/// (next to the session's), or a tool call waits on a command of the member that still runs (a
/// build, a test, a download).
async fn still_going(
    ctx: &TurnCtx<'_>,
    session: &str,
    path: &Option<PathBuf>,
    seen: &Seen,
    in_shell: bool,
    progress: &mut Progress,
) -> bool {
    let since = progress.last_seen();
    let going = path.as_deref().is_some_and(|p| written_since(&p.with_extension("").join("subagents"), since))
        || ((in_shell || !seen.open_tools.is_empty()) && command_running(ctx.home, ctx.member, Some(session)).await);
    if going {
        progress.saw();
    }
    going
}

/// A file in the folder was written after `since`.
fn written_since(dir: &Path, since: std::time::SystemTime) -> bool {
    let Ok(entries) = std::fs::read_dir(dir) else { return false };
    entries.flatten().any(|e| e.metadata().and_then(|m| m.modified()).is_ok_and(|t| t > since))
}

/// Keeps track of the tool calls that have started and not been answered yet.
fn track_tools(open: &mut std::collections::HashSet<String>, v: &Value) {
    let blocks = v.pointer("/message/content").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default();
    for b in blocks {
        match (str_at(v, "/type"), str_at(b, "/type")) {
            (Some("assistant"), Some("tool_use")) => {
                if let Some(id) = str_at(b, "/id") {
                    open.insert(id.to_string());
                }
            }
            (Some("user"), Some("tool_result")) => {
                if let Some(id) = str_at(b, "/tool_use_id") {
                    open.remove(id);
                }
            }
            _ => {}
        }
    }
}

/// No background task left running (the `background_tasks` a `Stop` hook reports).
fn nothing_running(tasks: Option<&Value>) -> bool {
    match tasks {
        None | Some(Value::Null) => true,
        Some(Value::Array(a)) => a.is_empty(),
        Some(Value::Object(o)) => o.is_empty(),
        Some(_) => false,
    }
}

/// Reads what the transcript gained: into the run log, and what the agent is doing. True when it
/// gained anything.
fn catch_up(ctx: &TurnCtx<'_>, path: &Option<PathBuf>, offset: &mut u64, out: &mut Outcome, seen: &mut Seen) -> bool {
    let Some(p) = path else { return false };
    let lines = read_new(p, offset);
    for line in &lines {
        log(ctx.log, line);
        if let Some(v) = parse_json(line) {
            track_tools(&mut seen.open_tools, &v);
            seen.ended = ends(&v, seen.ended);
            if let Some(message) = message_of(&v) {
                seen.starting = false;
                seen.on_the_way.extract_if(.., |mail| holds(&message, &mail.text)).for_each(|mail| (ctx.taken)(&mail));
            }
            for (name, input) in tool_calls(&v) {
                (ctx.step)(edited_files(name, input));
            }
            said(&v).for_each(ctx.said);
            if let Some(a) = activity(&v) {
                out.did_work = true;
                (seen.working, seen.starting) = (true, false);
                (ctx.activity)(a);
            } else if thinks(&v) {
                seen.working = true;
                (ctx.activity)(Activity::thinking());
            }
            if let Some((report, context)) = usage_of(&v) {
                (ctx.usage)(Some(report), Some(context));
            }
            if v.get("isApiErrorMessage").and_then(Value::as_bool) == Some(true) {
                seen.error = text_of(&v).map(|t| t.trim().to_string());
            } else if str_at(&v, "/type") == Some("assistant") && str_at(&v, "/message/model") != Some("<synthetic>") {
                // the model goes on: the error is behind it
                seen.error = None;
            }
        }
    }
    !lines.is_empty()
}

/// Gives a message to the session if its process is there.
async fn hand_over(session: &str, text: &str) -> bool {
    match live(session) {
        Some(l) if !l.socket.is_empty() => deliver(&l, session, text).await.is_ok(),
        _ => false,
    }
}

/// The turn is ending with messages held for a process that was gone: the session goes on with them
/// (true), woken when it is not there.
async fn give_held(ctx: &TurnCtx<'_>, session: &str, held: &mut Vec<Mail>, seen: &mut Seen) -> Result<bool> {
    if held.is_empty() {
        return Ok(false);
    }
    let text = held.iter().map(|m| m.text.as_str()).collect::<Vec<_>>().join("\n\n");
    if hand_over(session, &text).await {
        seen.on_the_way.append(held);
    } else {
        // (it starts with them: they may be in a file its conversation only names)
        wake(ctx, session, &text).await?;
        held.drain(..).for_each(|mail| (ctx.taken)(&mail));
    }
    seen.ended = false;
    Ok(true)
}

/// The turn is ending: from now on messages wait for the next one. Any that arrived just before
/// go to the session, which then goes on with them (true).
async fn take_late(
    ctx: &TurnCtx<'_>,
    session: &str,
    live_rx: &mut Option<&mut tokio::sync::mpsc::UnboundedReceiver<Mail>>,
    held: &mut Vec<Mail>,
    seen: &mut Seen,
) -> bool {
    let Some(rx) = live_rx.as_mut() else { return false };
    rx.close();
    let mut more = false;
    while let Ok(mail) = rx.try_recv() {
        log(ctx.log, &format!("--- live input ---\n{}", mail.text));
        if held.is_empty() && hand_over(session, &mail.text).await {
            seen.on_the_way.push(mail);
            more = true;
        } else {
            held.push(mail);
        }
    }
    more
}

/// Complete lines appended to the transcript since `offset` (which moves past them).
fn read_new(path: &Path, offset: &mut u64) -> Vec<String> {
    use std::io::{Read, Seek, SeekFrom};
    let Ok(mut f) = std::fs::File::open(path) else { return vec![] };
    if f.seek(SeekFrom::Start(*offset)).is_err() {
        return vec![];
    }
    let mut buf = String::new();
    if f.read_to_string(&mut buf).is_err() {
        return vec![];
    }
    let Some((complete, _)) = buf.rsplit_once('\n') else { return vec![] };
    *offset += complete.len() as u64 + 1;
    complete.lines().filter(|l| !l.trim().is_empty()).map(String::from).collect()
}

/// What an assistant transcript entry shows the agent doing.
fn activity(v: &Value) -> Option<Activity> {
    if str_at(v, "/type") != Some("assistant") {
        return None;
    }
    let content = v.pointer("/message/content")?.as_array()?;
    content.iter().rev().find_map(|b| match str_at(b, "/type") {
        Some("tool_use") => Some(Activity::tool(str_at(b, "/name").unwrap_or("tool"), b.get("input"))),
        Some("text") => str_at(b, "/text").filter(|t| !t.trim().is_empty()).map(Activity::text),
        _ => None,
    })
}

/// What the model wrote in an assistant transcript entry (an API error is written as one, too).
fn said(v: &Value) -> impl Iterator<Item = &str> {
    let wrote =
        str_at(v, "/type") == Some("assistant") && v.get("isApiErrorMessage").and_then(Value::as_bool) != Some(true);
    let blocks = v.pointer("/message/content").and_then(Value::as_array).filter(|_| wrote);
    blocks.into_iter().flatten().filter(|b| str_at(b, "/type") == Some("text")).filter_map(|b| str_at(b, "/text"))
}

/// The tokens an assistant transcript entry reports: its model response's id, the response's
/// usage, and how full the context was for it (everything the model read).
pub(in crate::engine) fn usage_of(v: &Value) -> Option<(TokenReport<'_>, ContextUse)> {
    if str_at(v, "/type") != Some("assistant") {
        return None;
    }
    let id = str_at(v, "/message/id")?;
    let u = v.pointer("/message/usage")?;
    let n = |k: &str| u.get(k).and_then(Value::as_i64).unwrap_or(0);
    let used = Usage {
        input: n("input_tokens"),
        cache_read: n("cache_read_input_tokens"),
        cache_write: n("cache_creation_input_tokens"),
        output: n("output_tokens"),
    };
    let context = ContextUse { used: used.input + used.cache_read + used.cache_write, size: None };
    let model = str_at(v, "/message/model").filter(|m| *m != "<synthetic>");
    Some((TokenReport { counter: id, total: used, first: used, model }, context))
}

/// The tool calls in an assistant transcript entry: name and input.
fn tool_calls(v: &Value) -> Vec<(&str, Option<&Value>)> {
    if str_at(v, "/type") != Some("assistant") {
        return vec![];
    }
    let blocks = v.pointer("/message/content").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default();
    blocks
        .iter()
        .filter(|b| str_at(b, "/type") == Some("tool_use"))
        .map(|b| (str_at(b, "/name").unwrap_or("tool"), b.get("input")))
        .collect()
}

/// The model is thinking: it took a prompt, or wrote a thinking block (the transcript holds
/// blocks once they are complete, so the step after it is not shown yet).
fn thinks(v: &Value) -> bool {
    match str_at(v, "/type") {
        Some("user") => v.pointer("/message/content").is_some_and(Value::is_string),
        Some("assistant") => v
            .pointer("/message/content")
            .and_then(Value::as_array)
            .and_then(|c| c.last())
            .is_some_and(|b| str_at(b, "/type") == Some("thinking")),
        _ => false,
    }
}

/// The message an entry gives the model: a turn's prompt, or one it took on the way. (One waiting in
/// the session's queue is an entry of its own, `queue-operation`: not taken yet.)
fn message_of(v: &Value) -> Option<String> {
    match str_at(v, "/type")? {
        "user" => text_of(v),
        "attachment" if str_at(v, "/attachment/type") == Some("queued_command") => {
            str_at(v, "/attachment/prompt").map(String::from)
        }
        _ => None,
    }
}

/// Whether a message the conversation shows holds this text (it may be wrapped, or several in one).
fn holds(message: &str, text: &str) -> bool {
    message.replace('\r', "").contains(text.replace('\r', "").trim())
}

fn text_of(v: &Value) -> Option<String> {
    let content = v.pointer("/message/content")?;
    match content {
        Value::String(s) => Some(s.clone()),
        Value::Array(a) => a.iter().find_map(|b| str_at(b, "/text").map(String::from)),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::super::MADE_UP;
    use super::super::command::strip_ansi;
    use super::*;

    /// Transcript entries as Claude Code wrote them (the words changed): one block each.
    #[tokio::test]
    async fn what_it_says_between_its_steps_is_kept() {
        let kept = crate::asides::tests::replay("claude", async |ctx| {
            let entry = |stop: &str, block: Value| {
                json!({ "type": "assistant", "isSidechain": false, "message": { "id": "msg_1", "role": "assistant",
                    "content": [block], "stop_reason": stop } })
            };
            let text = |stop: &str, t: &str| entry(stop, json!({ "type": "text", "text": t }));
            let tool = |id: &str| {
                entry(
                    "tool_use",
                    json!({ "type": "tool_use", "id": id, "name": "Bash", "input": { "command": "git status" } }),
                )
            };
            let result = |id: &str| {
                json!({ "type": "user", "message": { "role": "user",
                    "content": [{ "type": "tool_result", "tool_use_id": id, "content": "On branch main" }] } })
            };
            let mut error = text("stop_sequence", "API Error: 529 overloaded");
            error["isApiErrorMessage"] = true.into();
            let lines = [
                json!({ "type": "user", "message": { "role": "user", "content": "go" } }),
                entry("tool_use", json!({ "type": "thinking", "thinking": "Where is the parser?", "signature": "x" })),
                text("tool_use", "I look at the parser first.\nThen its tests."),
                tool("t1"),
                result("t1"),
                error,
                text("tool_use", "The last line is dropped."),
                tool("t2"),
                result("t2"),
                text("end_turn", "Fixed and reported."),
            ];
            let path = ctx.run_dir.join("transcript.jsonl");
            let (mut offset, mut out, mut seen) = (0, Outcome::default(), Seen::default());
            // written bit by bit, read as it grows
            for n in [3, 6, lines.len()] {
                let all: Vec<String> = lines[..n].iter().map(Value::to_string).collect();
                std::fs::write(&path, all.join("\n") + "\n").unwrap();
                assert!(catch_up(&ctx, &Some(path.clone()), &mut offset, &mut out, &mut seen));
                // the error counts until the model goes on
                assert_eq!(seen.error.is_some(), n == 6);
            }
            assert_eq!(ending(&seen, SETTLE, false, || true), Some(None), "it ended well");
        })
        .await;
        assert_eq!(kept, ["I look at the parser first.\nThen its tests.", "The last line is dropped."]);
    }

    /// A tool call is open from its `tool_use` until the `tool_result` that answers it: a quiet
    /// turn waiting on one may still be going.
    #[test]
    fn open_tool_calls() {
        let mut open = std::collections::HashSet::new();
        let call = |id: &str| json!({"type":"assistant","message":{"content":[{"type":"tool_use","id":id,"name":"Bash","input":{"command":"cargo build"}}]}});
        let result = |id: &str| json!({"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":id,"content":"ok"}]}});
        track_tools(&mut open, &call("a"));
        track_tools(&mut open, &call("b"));
        track_tools(&mut open, &result("a"));
        assert_eq!(open.iter().collect::<Vec<_>>(), ["b"]);
        track_tools(&mut open, &result("b"));
        assert!(open.is_empty());
    }

    /// A process that dies mid-turn is not the turn's end, nor is the session idle after coming back.
    #[test]
    fn a_turn_whose_process_died_is_done_only_after_its_last_word() {
        let said = |reason: &str| json!({"type":"assistant","message":{"content":[],"stop_reason":reason}});
        let answer = json!({"type":"user","message":{"content":[{"type":"tool_result","content":"ok"}]}});
        let after = |entries: &[Value]| Seen {
            ended: entries.iter().fold(false, |so_far, v| ends(v, so_far)),
            ..Seen::default()
        };
        let (there, gone) = (|| true, || false);
        let cut = |end: Option<Option<String>>| matches!(end, Some(Some(_)));

        let working = after(&[said("tool_use"), answer]);
        assert_eq!(ending(&working, SETTLE, false, there), Some(None), "it never went away: idle is done");
        assert_eq!(ending(&working, SETTLE, true, there), None, "back or coming back: it may go on");
        assert!(cut(ending(&working, COME_BACK, true, there)), "it did not go on");
        assert!(cut(ending(&working, SETTLE, true, gone)), "it is not coming back");

        let done = after(&[said("tool_use"), said("end_turn"), json!({"type":"system"})]);
        assert_eq!(ending(&done, SETTLE, true, gone), Some(None));
        assert_eq!(ending(&done, Duration::ZERO, true, gone), None);
        let more = after(&[said("end_turn"), json!({"type":"user","message":{"content":"and?"}})]);
        assert!(cut(ending(&more, SETTLE, true, gone)), "told more after its last word");

        let late = Seen { on_the_way: vec!["one more".into()], ..Seen::default() };
        assert_eq!(ending(&late, SETTLE, false, there), None, "it is about to take a message");
        assert_eq!(ending(&late, TAKES, false, there), Some(None), "it never took it: not at work for ever");
    }

    /// New settings restart a session, but not one in the middle of its work.
    #[test]
    fn a_session_is_at_work_until_its_last_word() {
        let dir = tempfile::tempdir().unwrap();
        let project = dir.path().join("projects").join("p");
        std::fs::create_dir_all(&project).unwrap();
        MADE_UP.set(Some(dir.path().into()));
        let live = |status: &str| Live { pid: std::process::id().into(), status: status.into(), socket: "x".into() };
        let said = |reason: &str| json!({"type":"assistant","message":{"content":[],"stop_reason":reason}}).to_string();
        let write = |lines: &[String]| std::fs::write(project.join("s-2.jsonl"), lines.join("\n") + "\n").unwrap();
        write(&[said("end_turn"), json!({"type":"user","message":{"content":"go"}}).to_string(), said("tool_use")]);
        assert!(at_work(&live("busy"), "s-2") && at_work(&live("shell"), "s-2"), "a command it waits for");
        assert!(!at_work(&live("idle"), "s-2"));
        assert!(!at_work(&Live { pid: u32::MAX.into(), ..live("busy") }, "s-2"), "it died and left its file");
        write(&[said("tool_use"), said("end_turn"), json!({"type":"system"}).to_string()]);
        assert!(!at_work(&live("shell"), "s-2"), "only a command in the background runs on");
        MADE_UP.set(None);
    }

    /// A message in the inbox when the session says its last is taken just after, as a prompt of its
    /// own: the turn goes on until that is done. Told by the hooks, and by the status file alone.
    #[tokio::test]
    async fn a_message_taken_just_after_the_end_belongs_to_the_turn() {
        for hooks in [true, false] {
            let dir = tempfile::tempdir().unwrap();
            let (sessions, projects) = (dir.path().join("sessions"), dir.path().join("projects").join("p"));
            std::fs::create_dir_all(&sessions).unwrap();
            std::fs::create_dir_all(&projects).unwrap();
            MADE_UP.set(Some(dir.path().into()));
            let status = |status: &str| {
                let v = json!({"sessionId":"s-1","pid":std::process::id(),"status":status,"messagingSocketPath":"x"});
                std::fs::write(sessions.join("7.json"), v.to_string()).unwrap();
            };
            let line = |v: Value| {
                use std::io::Write;
                let path = projects.join("s-1.jsonl");
                let mut f = std::fs::File::options().create(true).append(true).open(path).unwrap();
                writeln!(f, "{v}").unwrap();
            };
            status("idle");
            line(json!({"type":"system"}));
            let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
            let stop = || {
                if hooks {
                    let _ = tx.send(json!({"session_id":"s-1","hook_event_name":"Stop"}));
                }
            };
            let session = async {
                stop();
                // (by the status file the end shows after SETTLE)
                tokio::time::sleep(if hooks { Duration::from_millis(100) } else { SETTLE + 3 * POLL }).await;
                status("busy");
                line(json!({"type":"user","message":{"content":"and one more"}}));
                tokio::time::sleep(2 * POLL).await;
                let said = json!([{"type":"text","text":"Did that one too."}]);
                line(json!({"type":"assistant","message":{"content":said,"stop_reason":"end_turn"}}));
                status("idle");
                stop();
            };
            let left = json!({ "on_the_way": ["and one more"] });
            let said = crate::asides::tests::replay("claude", async |mut ctx| {
                ctx.hooks = Some(&mut rx);
                let turn = follow(&mut ctx, "s-1", 0, true, Some(&left));
                let (out, ()) = tokio::time::timeout(Duration::from_secs(20), async { tokio::join!(turn, session) })
                    .await
                    .expect("the turn ends");
                assert!(out.ok && out.did_work, "hooks: {hooks}: the turn ended before the message was done");
            })
            .await;
            drop(said);
            MADE_UP.set(None);
        }
    }

    /// One the session never takes keeps the turn from ending only so long, and is not reported taken:
    /// it goes to the next turn. One it took is, once.
    #[tokio::test]
    async fn only_what_the_conversation_shows_is_taken() {
        let dir = tempfile::tempdir().unwrap();
        let (sessions, projects) = (dir.path().join("sessions"), dir.path().join("projects").join("p"));
        std::fs::create_dir_all(&sessions).unwrap();
        std::fs::create_dir_all(&projects).unwrap();
        MADE_UP.set(Some(dir.path().into()));
        let status = json!({"sessionId":"s-1","pid":std::process::id(),"status":"idle","messagingSocketPath":"x"});
        std::fs::write(sessions.join("7.json"), status.to_string()).unwrap();
        let shown = json!({"type":"user","message":{"content":"this one"}});
        let said = json!({"type":"assistant","message":{"content":[],"stop_reason":"end_turn"}});
        std::fs::write(projects.join("s-1.jsonl"), format!("{shown}\n{said}\n")).unwrap();
        let mail = |text: &str, id: i64| Mail { text: text.into(), ids: vec![id], upto: id };
        let left = json!({ "on_the_way": [mail("this one", 1), mail("never shown", 2)] });
        let taken = std::sync::Mutex::new(vec![]);
        crate::asides::tests::replay("claude", async |ctx| {
            let took = |m: &Mail| taken.lock().unwrap().extend(m.ids.clone());
            let mut ctx = TurnCtx { taken: &took, ..ctx };
            let turn = follow(&mut ctx, "s-1", 0, true, Some(&left));
            let out = tokio::time::timeout(TAKES + Duration::from_secs(10), turn).await.expect("the turn ends");
            assert!(out.ok);
        })
        .await;
        assert_eq!(*taken.lock().unwrap(), [1]);
        MADE_UP.set(None);
    }

    /// A message in the inbox of a process that dies is lost with it: it counts as taken only once the
    /// conversation shows it.
    #[test]
    fn a_message_is_taken_once_the_conversation_has_it() {
        let text = "[quattro] New messages\r\n#3 boss: \"one\"\n";
        let taken = |v: Value| message_of(&v).is_some_and(|m| holds(&m, text));
        let shown = "[quattro] New messages\n#3 boss: \"one\"";
        assert!(!taken(json!({"type":"queue-operation","operation":"enqueue","content":shown})));
        assert!(!taken(json!({"type":"user","message":{"content":"another"}})));
        assert!(!taken(json!({"type":"assistant","message":{"content":[{"type":"text","text":shown}]}})));
        let wrapped = format!("Another session sent a message:\n{shown}\n\nand more");
        assert!(taken(json!({"type":"user","message":{"content":wrapped}})));
        assert!(taken(json!({"type":"attachment","attachment":{"type":"queued_command","prompt":wrapped}})));
    }

    #[test]
    fn tokens_are_reported_per_model_response() {
        let entry = json!({"type":"assistant","message":{"id":"m1","model":"example","usage":{
            "input_tokens":2,"cache_creation_input_tokens":100,"cache_read_input_tokens":1000,"output_tokens":10}}});
        let (report, ctx) = usage_of(&entry).unwrap();
        assert_eq!((report.counter, report.model), ("m1", Some("example")));
        assert_eq!(report.total, Usage { input: 2, cache_read: 1000, cache_write: 100, output: 10 });
        assert_eq!(report.first, report.total);
        assert_eq!(ctx, ContextUse { used: 1102, size: None });
        assert!(usage_of(&json!({"type":"user","message":{"content":"hi"}})).is_none());
    }

    #[test]
    fn what_the_transcript_shows() {
        let tool = json!({"type":"assistant","message":{"content":[{"type":"tool_use","name":"Bash","input":{"command":"cargo test\nmore"}}]}});
        assert_eq!(activity(&tool).map(|a| a.line).as_deref(), Some("Bash: cargo test"));
        assert_eq!(activity(&tool).unwrap().action, crate::model::Action::new("run", "cargo test"));
        let text = json!({"type":"assistant","message":{"content":[{"type":"text","text":"done.\nmore"}]}});
        assert_eq!(activity(&text).map(|a| a.line).as_deref(), Some("done."));
        assert_eq!(activity(&json!({"type":"user","message":{"content":"hi"}})), None);
        // a prompt taken, a thinking block: thinking; a tool result is not
        assert!(thinks(&json!({"type":"user","message":{"content":"hi"}})));
        assert!(thinks(&json!({"type":"assistant","message":{"content":[{"type":"thinking","thinking":""}]}})));
        assert!(!thinks(&json!({"type":"user","message":{"content":[{"type":"tool_result","content":"ok"}]}})));
        assert!(!thinks(&tool));
        assert_eq!(strip_ansi("\u{1b}[2mbackgrounded\u{1b}[0m · ab12cd34"), "backgrounded · ab12cd34");
    }

    #[test]
    fn transcript_lines_are_read_once_and_whole() {
        let dir = std::env::temp_dir().join(format!("quattro-claude-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("t.jsonl");
        std::fs::write(&f, "{\"a\":1}\n{\"b\":2}\n{\"c\":").unwrap();
        let mut off = 0;
        assert_eq!(read_new(&f, &mut off), ["{\"a\":1}", "{\"b\":2}"]);
        assert!(read_new(&f, &mut off).is_empty());
        std::fs::write(&f, "{\"a\":1}\n{\"b\":2}\n{\"c\":3}\n").unwrap();
        assert_eq!(read_new(&f, &mut off), ["{\"c\":3}"]);
        let _ = std::fs::remove_dir_all(dir);
    }
}
