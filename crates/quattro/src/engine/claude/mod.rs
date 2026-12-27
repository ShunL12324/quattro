//! Claude Code members run as Claude Code background sessions (`claude --bg`): one live
//! conversation per member, kept while its setup (instructions, model, effort) stays the same.
//!
//! A turn is a message into the session — through its inbox while the session is live, else by
//! waking it with `claude --bg --resume` — followed through the session's status file and its
//! transcript until the session is idle again. Messages that arrive meanwhile go into the inbox
//! too, so the session takes them mid-turn.
//!
//! The session runs outside the daemon, so a daemon handing over leaves the turn to the next one:
//! what following it needs is the session id, how far the transcript was read, and whether the
//! session took the message yet (`TurnCtx::handoff`).
//!
//! What Claude Code keeps on disk (observed with 2.1.332):
//! - `<config>/sessions/<pid>.json`: a live session: `sessionId`, `status` (busy | idle | waiting
//!   | shell), `messagingSocketPath` (a Unix socket, a named pipe on Windows);
//! - `<config>/sessions/<pid>.<sha256 of the socket path>.key`: `{"peerToken"}` for the inbox
//!   (the path is lowercased first on Windows);
//! - `<config>/projects/<dir>/<sessionId>.jsonl`: the transcript.

mod command;
mod fork;
mod inbox;
mod jobs;
mod monitor;
mod sessions;
mod settings;
mod trust;

pub(super) use command::preview;
pub(super) use fork::fork;
pub(super) use jobs::{forget, park, replace};
pub(super) use monitor::usage_of;
pub(crate) use sessions::running;
pub(super) use sessions::{existing_transcripts, has_transcript};

use self::command::{claude, launch};
use self::inbox::deliver;
use self::jobs::{aside, drop_job, give_back, left_files, wake};
use self::monitor::{at_work, follow};
use self::sessions::{live, process_alive, short_id, transcript};
use self::settings::{read_shell_vars, save_state, setup_of, state_file, write_settings};
use self::trust::trust;
use crate::engine::{Outcome, TurnCtx, log, parse_json, str_at};
use anyhow::{Context, Result};
use serde_json::{Value, json};
#[cfg(test)]
use std::path::PathBuf;
use std::time::{Duration, Instant};

#[cfg(test)]
thread_local! {
    /// The config folder of made-up sessions (tests).
    static MADE_UP: std::cell::RefCell<Option<PathBuf>> = const { std::cell::RefCell::new(None) };
    /// What sessions made up for a test are given, instead of their sockets.
    static INBOX: std::cell::RefCell<Option<Vec<String>>> = const { std::cell::RefCell::new(None) };
    /// What the `claude` command prints in a test, instead of being run.
    static PRINTS: std::cell::RefCell<Option<String>> = const { std::cell::RefCell::new(None) };
}

/// Gives the prompt to the member's session (starting or waking it) and follows the turn.
pub(super) async fn run_turn(mut ctx: TurnCtx<'_>) -> Result<Outcome> {
    if let Some(a) = ctx.adopt {
        let session = str_at(a, "/session").context("the turn left by the previous daemon names no session")?;
        let session = session.to_string();
        let offset = a.get("offset").and_then(Value::as_u64).unwrap_or(0);
        let working = a.get("working").and_then(Value::as_bool).unwrap_or(false);
        log(ctx.log, "--- followed on by a new daemon ---");
        let mut out = follow(&mut ctx, &session, offset, working, Some(a)).await;
        out.session = Some(session);
        return Ok(out);
    }
    read_shell_vars().await;
    // (off the runtime: it may wait for the file)
    let cwd = ctx.cwd.to_path_buf();
    tokio::task::spawn_blocking(move || trust(&cwd)).await??;
    let setup = setup_of(&ctx);
    let saved = std::fs::read_to_string(state_file(&ctx)).ok().and_then(|t| parse_json(&t));
    // continue the session only if it was started here
    let session = ctx.session.filter(|s| saved.as_ref().is_some_and(|v| str_at(v, "/session") == Some(*s)));
    if let (Some(old), None) = (ctx.session, session) {
        log(ctx.log, "--- the member's session was not started here: a new session ---");
        replace(ctx.home, ctx.member.id, old).await;
    }
    let had = saved.as_ref().and_then(|v| str_at(v, "/setup")).unwrap_or("").to_string();
    let mut setup = setup;
    // the message went to a session at work on something else, whose end is not this turn's; or a
    // process is only starting with it
    let before;

    let (session, offset) = match session {
        Some(s) => {
            // what the transcript held before this message: the turn is what follows
            let offset = transcript(s).and_then(|p| std::fs::metadata(p).ok()).map_or(0, |m| m.len());
            // the env may have changed (a new daemon version: its PATH, port): a live session
            // started with the old one is restarted, keeping its conversation
            // so does a reload asked for (a live session does not take new MCP servers
            // or skills; one that starts reads them)
            let (settings, changed) = write_settings(&ctx)?;
            // and new rules, another model or effort: they are the session's flags
            let mut flags_changed = had != setup;
            let mut renewed = changed || ctx.reload || flags_changed;
            let running = live(s).filter(|l| !l.socket.is_empty());
            if renewed && running.as_ref().is_some_and(|l| at_work(l, s)) {
                // at work on something no turn follows: not cut off, it takes this message after that
                log(ctx.log, "--- the session is at work: it is restarted with its new setup next time ---");
                (renewed, flags_changed) = (false, false);
                setup = had.clone();
                // (a line more: the settings count as changed again then)
                use std::io::Write;
                writeln!(std::fs::File::options().append(true).open(settings)?)?;
            }
            if renewed && let Some(l) = &running {
                let why = match (flags_changed, changed) {
                    (true, _) => "the member's setup changed",
                    (_, true) => "the session's settings changed",
                    _ => "reload",
                };
                log(ctx.log, &format!("--- {why}: restarted the session ---"));
                let _ = claude(ctx.cwd, &["stop".into(), short_id(s)]).await;
                // its process gone before it is woken (a wake while it goes down goes down with it)
                let deadline = Instant::now() + Duration::from_secs(15);
                while process_alive(l.pid) && Instant::now() < deadline {
                    tokio::time::sleep(Duration::from_millis(300)).await;
                }
            }
            let mut prompt = ctx.prompt.to_string();
            if flags_changed {
                // its job keeps the flags it was started with; without one it gets the new (`wake`)
                if let Err(e) = drop_job(ctx.cwd, s, &aside(s)).await {
                    log(ctx.log, &format!("--- the new setup comes with the next turn: {e:#} ---"));
                    prompt = format!(
                        "[quattro] Your new rules, model or effort could not be set up yet: {e:#}. When a program \
                         you started holds a file there, end it; the next turn tries again.\n\n{prompt}"
                    );
                    setup = had;
                }
            }
            match running {
                Some(l) if !renewed && deliver(&l, s, ctx.prompt).await.is_ok() => {
                    log(ctx.log, "--- into the session's inbox ---");
                    before = (l.status != "idle").then(|| json!({ "on_the_way": [ctx.prompt] }));
                }
                _ => {
                    wake(&ctx, s, &prompt).await?;
                    before = Some(json!({ "starting": true }));
                }
            }
            // (once it runs: what Claude Code does to the folder of a job it makes is its own. Also
            // what a daemon that ended in between left aside)
            if let Err(e) = give_back(s) {
                log(ctx.log, &format!("--- its temporary files are still in {}: {e:#} ---", aside(s).display()));
            }
            (s.to_string(), offset)
        }
        None => {
            before = Some(json!({ "starting": true }));
            let old = ctx.session.or(saved.as_ref().and_then(|v| str_at(v, "/session")));
            let left = old.and_then(|old| left_files(ctx.home, ctx.member.id, old));
            let prompt = left.map_or(ctx.prompt.to_string(), |left| format!("{left}\n\n{}", ctx.prompt));
            (launch(&ctx, &prompt).await?, 0)
        }
    };
    save_state(&ctx, &session, &setup)?;
    std::fs::write(ctx.run_dir.join("prompt.md"), ctx.prompt)?;

    let mut out = follow(&mut ctx, &session, offset, false, before.as_ref()).await;
    out.session = Some(session);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::command::launch;
    use super::jobs::{wake, wake_within};
    use super::monitor::{POLL, follow};
    use super::*;

    /// A session is the member's once it has the message, whether new or a copy woken with it.
    #[tokio::test]
    async fn a_new_session_is_reported_as_it_starts() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("sessions")).unwrap();
        MADE_UP.set(Some(dir.path().into()));
        PRINTS.set(Some("backgrounded · 2a5a5728 · kai".into()));
        let id = "2a5a5728-0000-4000-8000-000000000000";
        let v = json!({"sessionId":id,"pid":std::process::id(),"status":"busy","messagingSocketPath":"x"});
        std::fs::write(dir.path().join("sessions").join("9.json"), v.to_string()).unwrap();
        crate::asides::tests::replay("claude", async |ctx| {
            let reported = std::sync::Mutex::new(vec![]);
            let started = |id: &str| {
                let state = std::fs::read_to_string(ctx.home.join("members/1/claude.json")).unwrap();
                assert_eq!(
                    str_at(&parse_json(&state).unwrap(), "/session"),
                    Some(id),
                    "else a retry would not take it"
                );
                reported.lock().unwrap().push(id.to_string());
            };
            assert_eq!(ctx.member.id, 1);
            let ctx = TurnCtx { started: &started, ..ctx };
            assert_eq!(launch(&ctx, "go").await.unwrap(), id);
            assert_eq!(*reported.lock().unwrap(), [id]);

            // a copy is woken, and reported once it is there
            reported.lock().unwrap().clear();
            let file = dir.path().join("sessions").join("9.json");
            std::fs::remove_file(&file).unwrap();
            let comes_up = async {
                tokio::time::sleep(Duration::from_millis(700)).await;
                assert!(reported.lock().unwrap().is_empty(), "it has not come up");
                std::fs::write(&file, v.to_string()).unwrap();
            };
            let (woken, ()) = tokio::join!(wake(&ctx, id, "go"), comes_up);
            woken.unwrap();
            assert_eq!(*reported.lock().unwrap(), [id]);

            // one that never comes up is not: the next turn begins anew
            reported.lock().unwrap().clear();
            std::fs::remove_file(&file).unwrap();
            assert!(wake_within(&ctx, id, "go", [Duration::from_millis(100); 2]).await.is_err());
            assert!(reported.lock().unwrap().is_empty());
        })
        .await;
        PRINTS.set(None);
        MADE_UP.set(None);
    }

    /// What comes while the session is starting waits until it has taken what it was started with, and
    /// the turn is over only when both are done. Told by the hooks, and by the transcript alone.
    #[tokio::test]
    async fn a_session_takes_first_what_it_was_started_with() {
        for hooks in [true, false] {
            let dir = tempfile::tempdir().unwrap();
            let (sessions, projects) = (dir.path().join("sessions"), dir.path().join("projects").join("p"));
            std::fs::create_dir_all(&sessions).unwrap();
            std::fs::create_dir_all(&projects).unwrap();
            MADE_UP.set(Some(dir.path().into()));
            INBOX.set(Some(vec![]));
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
            let given = || INBOX.with_borrow(|i| i.clone().unwrap());
            let (hook, mut hooks_rx) = tokio::sync::mpsc::unbounded_channel();
            let (say, mut live_rx) = tokio::sync::mpsc::unbounded_channel();
            let report = |name: &str| {
                if hooks {
                    let _ = hook.send(json!({"session_id":"s-1","hook_event_name":name}));
                }
            };
            let answer = |text: &str| {
                let said = json!([{"type":"text","text":text}]);
                line(json!({"type":"assistant","message":{"content":said,"stop_reason":"end_turn"}}));
            };
            let all_done = std::cell::Cell::new(false);
            let session = async {
                // its inbox is open, and it already looks busy
                status("busy");
                say.send("the second".into()).unwrap();
                say.send("the third".into()).unwrap();
                tokio::time::sleep(4 * POLL).await;
                assert_eq!(given(), Vec::<String>::new(), "hooks: {hooks}: before what it was started with");
                report("UserPromptSubmit");
                line(json!({"type":"user","message":{"content":"the first"}}));
                tokio::time::sleep(4 * POLL).await;
                assert_eq!(given(), ["the second", "the third"], "hooks: {hooks}");
                answer("The first is done.");
                report("Stop");
                tokio::time::sleep(2 * POLL).await;
                line(json!({"type":"user","message":{"content":"the second"}}));
                line(json!({"type":"user","message":{"content":"the third"}}));
                answer("All done.");
                all_done.set(true);
                status("idle");
                report("Stop");
            };
            let before = json!({ "starting": true });
            crate::asides::tests::replay("claude", async |mut ctx| {
                (ctx.hooks, ctx.live) = (Some(&mut hooks_rx), Some(&mut live_rx));
                let turn = async {
                    let out = follow(&mut ctx, "s-1", 0, false, Some(&before)).await;
                    assert!(all_done.get(), "hooks: {hooks}: over before all of it was done");
                    out
                };
                let (out, ()) = tokio::time::timeout(Duration::from_secs(20), async { tokio::join!(turn, session) })
                    .await
                    .expect("the turn ends");
                assert!(out.ok && out.did_work, "hooks: {hooks}");
            })
            .await;
            MADE_UP.set(None);
            INBOX.set(None);
        }
    }
}
