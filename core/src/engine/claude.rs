//! Claude Code: each session is a background session of its own (`claude --bg`) that lives outside the
//! core. A run is a message into it, through its inbox while it is live, else by waking it with
//! `claude --bg --resume`; messages that come meanwhile go into the inbox too, so it takes them on the
//! way. The session tells through hooks when the run is over.
//!
//! What Claude Code keeps on disk (observed with 2.1.332):
//! - `<config>/sessions/<pid>.json`: a live session: `sessionId`, `status` (busy | idle | waiting
//!   | shell), `messagingSocketPath` (a Unix socket, a named pipe on Windows);
//! - `<config>/sessions/<pid>.<sha256 of the socket path>.key`: `{"peerToken"}` for the inbox
//!   (the path is lowercased first on Windows);
//! - `<config>/projects/<dir>/<sessionId>.jsonl`: the transcript;
//! - `<config>/jobs/<short id>/state.json`: a background session, live or stopped: `sessionId`, `createdAt`, and in
//!   `respawnFlags` the flags it was started with. It is there before `claude --bg` returns (2.1.355; that takes no
//!   id of ours: it ignores `--session-id`).

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use anyhow::{Context, Result, bail};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio::io::AsyncWriteExt;

use super::claude_config::{self as config, read_json};
use super::fault::Fault;
use super::transcript::{self, Seen, read_new, str_at};
use super::{Boxed, Engine, GIVEN, Inbox, Incoming, Job, Report, Sent, Start, never_given, path};
use crate::contract::{Ms, Tokens};
use crate::log;
use crate::model::Again;
use crate::prompt::MAYBE_SEEN;

/// What `claude --bg` says of a folder it has no trust for.
const NOT_TRUSTED: &str = "Workspace not trusted";
/// How often the transcript and the session's status are read while a run goes on. (Claude Code tells
/// through hooks when a run is over, not what it says on the way or that its process died.)
const LOOK: Duration = Duration::from_millis(600);
/// Idle this long after working ends the run: a short idle between steps is not the end.
const SETTLE: Duration = Duration::from_millis(1500);
/// A session that shows no sign of taking the message within this long has failed the run (a resume
/// can be slow: MCP servers starting, a long conversation loading).
const NO_START: Duration = Duration::from_secs(5 * 60);
const NOT_GIVEN: &str = "Quattro stopped before Claude Code had the message";
/// How long a `claude` command may take (`--bg` returns once the session is started).
const COMMAND: Duration = Duration::from_secs(3 * 60);
/// How long a session may take to show up after that.
const COME_UP: Duration = Duration::from_secs(2 * 60);
const LOOK_UP: Duration = Duration::from_millis(300);
/// A resumed session without a process for this long is not coming. Claude Code takes a moment to see that a
/// process is gone, too: a resume before that makes a copy.
const GONE: Duration = Duration::from_secs(2);
/// Claude Code brings a session whose process died back by itself, and it goes on where it was (seen
/// after 11 seconds); one not back within this long is lost.
const COME_BACK: Duration = Duration::from_secs(45);
/// Longer messages go to a file (Windows limits a command line to 32 K characters).
const MAX_INLINE: usize = 12_000;

#[derive(Default)]
pub struct Claude {
    /// Instead of the `claude` on PATH.
    pub command: Option<Vec<OsString>>,
}

impl Engine for Claude {
    fn run<'a>(
        &'a self,
        job: &'a Job,
        inbox: &'a mut Inbox,
        report: &'a (dyn Fn(Report) + Send + Sync),
    ) -> Boxed<'a, Result<()>> {
        Box::pin(async move {
            let (session, origin) = match &job.start {
                Start::Follow { engine_ref, origin, .. } => (engine_ref.clone(), *origin),
                Start::Tell { engine_ref, news, whole } => {
                    let unwanted = AtomicBool::new(false);
                    let mut tell =
                        std::pin::pin!(self.tell(job, engine_ref.as_deref(), news, whole, report, &unwanted));
                    match inbox.unless_stopped(&mut tell).await {
                        Some(told) => told?,
                        None => {
                            report(Report::Stopped);
                            unwanted.store(true, Ordering::SeqCst);
                            // (left alone halfway, it would come up later and work with nobody following)
                            match tell.await {
                                Ok((session, _)) => self.undo(job, &session, engine_ref.as_deref()).await,
                                Err(e) => log(&format!("stopped while it started: {e:#}")),
                            }
                            return Ok(());
                        }
                    }
                }
            };
            self.follow(job, &session, origin, inbox, report).await
        })
    }

    fn park<'a>(&'a self, _dir: &'a Path, engine_ref: &'a str) -> Boxed<'a, ()> {
        Box::pin(async move {
            if let Some(l) = live(engine_ref).filter(|l| l.status == "idle") {
                let home = dirs::home_dir().unwrap_or_default();
                self.stop(&home, engine_ref, l.pid).await;
            }
        })
    }

    fn begun<'a>(&'a self, dir: &'a Path, since: Ms) -> Boxed<'a, Option<String>> {
        Box::pin(async move {
            // only this member's sessions start with this file
            let settings = dir.join("claude-settings.json");
            let until = Instant::now() + COMMAND;
            let session = loop {
                // (in this order: a command that is gone by now has left its job)
                let starting = starting(settings.as_os_str(), Instant::now() > until);
                if let Some(session) = job_since(&settings, since) {
                    break session;
                }
                if !starting {
                    return None;
                }
                tokio::time::sleep(LOOK_UP).await;
            };
            let until = Instant::now() + COME_UP;
            while live(&session).is_none() && transcript(&session).is_none() {
                if there(None, job_state(&session).as_deref()) == There::Gone || Instant::now() > until {
                    // it did nothing yet, and is not to come up beside the one that starts instead
                    log(&format!("session {} never came up: it is removed", short_id(&session)));
                    let home = dirs::home_dir().unwrap_or_default();
                    for what in ["stop", "rm"] {
                        let _ = self.claude(&home, &[what.into(), short_id(&session)]).await;
                    }
                    return None;
                }
                tokio::time::sleep(LOOK_UP).await;
            }
            Some(session)
        })
    }
}

impl Claude {
    /// The program, and what comes before its arguments.
    async fn program(&self, path: &std::ffi::OsStr) -> Result<(PathBuf, &[OsString])> {
        if let Some((program, args)) = self.command.as_deref().and_then(<[_]>::split_first) {
            return Ok((program.into(), args));
        }
        let program = path::working("claude", path).await;
        Ok((program.context("Claude Code is not installed (no `claude` on PATH)")?, &[]))
    }

    /// Ends a session that came up though its run was stopped by then. A new one is removed: it knows nothing.
    async fn undo(&self, job: &Job, session: &str, engine_ref: Option<&str>) {
        if let Some(l) = live(session) {
            self.stop(&job.cwd, session, l.pid).await;
        }
        if engine_ref != Some(session) {
            let _ = self.claude(&job.cwd, &["rm".into(), short_id(session)]).await;
        }
    }

    /// Gives the message to the conversation, or starts one with everything. Returns its id and where
    /// this run starts in its transcript. Once it is `unwanted`, nothing more is started.
    async fn tell(
        &self,
        job: &Job,
        engine_ref: Option<&str>,
        news: &str,
        whole: &str,
        report: &(dyn Fn(Report) + Send + Sync),
        unwanted: &AtomicBool,
    ) -> Result<(String, u64)> {
        // (off the runtime: it may wait for the file)
        let cwd = job.cwd.clone();
        tokio::task::spawn_blocking(move || config::trust(&cwd)).await??;
        let shell = path::user("claude").await;
        let mut path = vec![job.bin.clone()];
        path.extend(std::env::split_paths(&shell.path));
        let (settings, changed) = config::write_settings(job, &std::env::join_paths(path)?.to_string_lossy(), &shell)?;
        let rules = job.dir.join("rules.md");
        std::fs::write(&rules, &job.rules)?;
        let flags = flags(job, &settings, &rules);

        let Some((session, file)) = engine_ref.and_then(|s| Some((s, transcript(s)?))) else {
            let session = self.launch(job, flags, whole, unwanted).await?;
            report(Report::HandedOver { engine_ref: session.clone(), origin: 0 });
            return Ok((session, 0));
        };
        let origin = std::fs::metadata(file)?.len();
        report(Report::HandedOver { engine_ref: session.to_string(), origin });
        // (one that is being stopped would take the message with it)
        let mut there =
            live(session).filter(|l| !l.socket.is_empty() && job_state(session).as_deref() != Some("stopped"));
        if changed && let Some(l) = there.take() {
            // it reads its settings (the core's address, PATH) only when its process starts
            self.stop(&job.cwd, session, l.pid).await;
            tokio::time::sleep(GONE).await;
        }
        wanted(unwanted)?;
        match there {
            Some(l) if deliver(&l, session, news).await.is_ok() => {}
            _ => self.wake(job, flags, session, news, unwanted).await?,
        }
        Ok((session.to_string(), origin))
    }

    async fn claude(&self, cwd: &Path, args: &[String]) -> Result<String> {
        let mut tries = 0;
        loop {
            match self.claude_once(cwd, args).await {
                // it started nothing: whoever wrote its config last did not have the folder's trust yet
                Err(e) if tries < 3 && e.to_string().contains(NOT_TRUSTED) => {
                    tries += 1;
                    tokio::time::sleep(Duration::from_secs(1)).await;
                    let cwd = cwd.to_path_buf();
                    tokio::task::spawn_blocking(move || config::trust(&cwd)).await??;
                }
                over => return over,
            }
        }
    }

    async fn claude_once(&self, cwd: &Path, args: &[String]) -> Result<String> {
        let shell = path::user("claude").await;
        let (program, first) = self.program(&shell.path).await?;
        let mut cmd = tokio::process::Command::new(program);
        let (lock, nothing) = crate::git::READS_LOCK_NOTHING;
        cmd.args(first).args(args).current_dir(cwd).env("PATH", shell.path).envs(shell.vars).env(lock, nothing);
        for k in shell.without {
            cmd.env_remove(k);
        }
        // Claude Code's own background process may start with this: nothing of a Quattro may stick to it
        for (k, _) in std::env::vars_os().filter(|(k, _)| k.to_string_lossy().starts_with("QUATTRO_")) {
            cmd.env_remove(k);
        }
        cmd.stdin(std::process::Stdio::null()).kill_on_drop(true);
        #[cfg(windows)]
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        let out = tokio::time::timeout(COMMAND, cmd.output())
            .await
            .map_err(|_| Fault::away(format!("claude did not answer within {} minutes", COMMAND.as_secs() / 60)))?
            .context("starting claude")?;
        // stderr last: a failure's telling line is looked for from the end
        let (stdout, stderr) = (String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
        let text = strip_ansi(&format!("{stdout}\n{stderr}"));
        if !out.status.success() {
            log(&format!("claude {}: {}", args.first().map_or("", |a| a), text.trim()));
            bail!("{}", telling_line(&text));
        }
        Ok(text)
    }

    /// The message as given on the command line; a long one, or one with line breaks for a batch file
    /// (cmd.exe takes none in an argument), is read from a file instead.
    async fn inline(&self, job: &Job, text: &str) -> Result<String> {
        let batch = self.program(&path::user("claude").await.path).await?.0.extension().is_some_and(|e| {
            let e = e.to_ascii_lowercase();
            e == "cmd" || e == "bat"
        });
        if text.len() <= MAX_INLINE && !(batch && text.contains(['\n', '\r'])) {
            return Ok(text.to_string());
        }
        let file = job.dir.join(file_of(text));
        std::fs::write(&file, text)?;
        Ok(format!("[quattro] The message is in a file: read all of {} first, then act on it.", file.display()))
    }

    /// A new session with the message.
    async fn launch(&self, job: &Job, flags: Vec<String>, text: &str, unwanted: &AtomicBool) -> Result<String> {
        let mut args = vec!["--bg".to_string()];
        args.extend(flags);
        args.extend(["--".into(), self.inline(job, text).await?]);
        wanted(unwanted)?;
        let out = self.claude(&job.cwd, &args).await?;
        let short = backgrounded(&out).with_context(|| format!("claude started no session: {}", telling_line(&out)))?;
        let deadline = Instant::now() + COME_UP;
        while Instant::now() < deadline {
            if let Some(id) = full_id(&short) {
                return Ok(id);
            }
            tokio::time::sleep(Duration::from_millis(300)).await;
        }
        let why =
            format!("the new Claude Code session {short} did not appear within {} minutes", COME_UP.as_secs() / 60);
        Err(Fault::away(why).into())
    }

    /// Wakes a session that is not live with a message.
    async fn wake(
        &self,
        job: &Job,
        flags: Vec<String>,
        session: &str,
        text: &str,
        unwanted: &AtomicBool,
    ) -> Result<()> {
        let message = self.inline(job, text).await?;
        bring_up(&Resumed { claude: self, job, flags, session, text, message, unwanted }).await
    }

    /// Ends the session's process and waits until it is gone (a wake while it goes down goes down with it).
    async fn stop(&self, cwd: &Path, session: &str, pid: u32) {
        let home = dirs::home_dir().unwrap_or_default();
        let cwd = if cwd.is_dir() { cwd } else { &home };
        let _ = self.claude(cwd, &["stop".into(), short_id(session)]).await;
        let deadline = Instant::now() + Duration::from_secs(15);
        while alive(pid) && Instant::now() < deadline {
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
    }

    /// Gives the run's session more, on the way if it is working.
    async fn pass_on(
        &self,
        job: &Job,
        run: &mut Followed<'_>,
        more: Vec<Sent>,
        report: &(dyn Fn(Report) + Send + Sync),
    ) -> Result<()> {
        for Sent { wakes, text } in more {
            let there = live(run.session).filter(|l| !l.socket.is_empty());
            let done = match &there {
                Some(l) => deliver(l, run.session, &text).await.is_ok(),
                None => false,
            };
            if done {
                run.on_the_way.push((wakes, text));
            } else {
                let flags = flags(job, &job.dir.join("claude-settings.json"), &job.dir.join("rules.md"));
                self.wake(job, flags, run.session, &text, &AtomicBool::new(false)).await?;
                report(Report::Took(wakes));
            }
        }
        Ok(())
    }

    /// Until the run is over. The hooks tell that at once; the status file is there for a run that
    /// leaves background tasks running, hooks turned off by a policy, and a process that died.
    async fn follow(
        &self,
        job: &Job,
        session: &str,
        origin: u64,
        inbox: &mut Inbox,
        report: &(dyn Fn(Report) + Send + Sync),
    ) -> Result<()> {
        let mut run = Followed { session, offset: origin, ..Followed::default() };
        if let Start::Follow { sent, .. } = &job.start {
            run.unsure.clone_from(sent);
        }
        // what came while it was not known whether what an earlier core gave had come
        let mut later: Vec<Sent> = vec![];
        // (what an earlier core was handing over may never have come: nothing is given before that is known)
        let followed = matches!(job.start, Start::Follow { .. });
        let mut silent: Option<tokio::time::Instant> = None;
        let started = Instant::now();
        let mut idle_since: Option<Instant> = None;
        let mut delivered: Option<Instant> = None;
        let mut checked = Instant::now();
        // a process that died and left its status file behind
        let mut dead: Option<u32> = None;
        let mut process = live(session).map(|l| l.pid);
        // whether the process went away during the run (nobody looked while there was no core)
        let mut broke = process.is_none() || followed;
        let mut tick = tokio::time::interval(LOOK);
        loop {
            tokio::select! {
                Some(incoming) = inbox.recv() => match incoming {
                    Incoming::More { wakes, text } => {
                        later.push(Sent { wakes, text });
                        if run.unsure.is_empty() && (run.heard || !followed) {
                            self.pass_on(job, &mut run, std::mem::take(&mut later), report).await?;
                            (idle_since, delivered) = (None, Some(Instant::now()));
                        }
                    }
                    Incoming::Hook(event) if str_at(&event, "/session_id") == Some(session) => {
                        let failure = match str_at(&event, "/hook_event_name").unwrap_or_default() {
                            "UserPromptSubmit" => {
                                (run.seen.working, idle_since) = (true, None);
                                continue;
                            }
                            // it goes on with a message it just got, or with what still runs in the
                            // background: the status file tells
                            "Stop"
                                if delivered.is_none_or(|t| t.elapsed() > 2 * SETTLE)
                                    && run.on_the_way.is_empty()
                                    && nothing_running(event.get("background_tasks")) =>
                            {
                                None
                            }
                            "StopFailure" => {
                                let kind = str_at(&event, "/error").unwrap_or_default();
                                let why = str_at(&event, "/last_assistant_message").unwrap_or(kind);
                                Some(Fault::claude(kind, None, why.trim()))
                            }
                            "SessionEnd" if run.seen.working => {
                                run.catch_up(report);
                                return over(cut_short(&run.seen));
                            }
                            _ => continue,
                        };
                        // (its last lines reach the transcript a moment later)
                        tokio::time::sleep(Duration::from_millis(300)).await;
                        run.catch_up(report);
                        // (the transcript has the status too)
                        return over(run.seen.error.or(failure));
                    }
                    Incoming::Hook(_) => {}
                    Incoming::Stop => {
                        if let Some(l) = live(session) {
                            self.stop(&job.cwd, session, l.pid).await;
                        }
                        run.catch_up(report);
                        if followed && !run.heard {
                            report(Report::Stopped);
                        }
                        return Ok(());
                    }
                },
                _ = tick.tick() => {
                    run.catch_up(report);
                    if (run.unsure.is_empty() || started.elapsed() > GIVEN) && (run.heard || !followed) {
                        let mut give: Vec<Sent> = std::mem::take(&mut run.unsure).into_iter().map(Sent::again).collect();
                        give.append(&mut later);
                        if !give.is_empty() {
                            self.pass_on(job, &mut run, give, report).await?;
                            (idle_since, delivered) = (None, Some(Instant::now()));
                        }
                    }
                    let mut now = live(session).filter(|l| dead != Some(l.pid));
                    let settled = idle_since.is_some_and(|t| t.elapsed() >= SETTLE);
                    // now and then, and before it counts as over: is the process still there?
                    if let Some(l) = &now
                        && (settled || checked.elapsed() > Duration::from_secs(5))
                    {
                        checked = Instant::now();
                        if !l.alive() {
                            dead = Some(l.pid);
                            now = None;
                        }
                    }
                    let pid = now.as_ref().map(|l| l.pid);
                    if pid != process {
                        // gone, or back: how long it has been quiet counts from here
                        broke |= process.is_some();
                        (process, idle_since) = (pid, None);
                    }
                    match now.as_ref().map(|l| l.status.as_str()) {
                        Some("busy" | "shell") => (run.seen.working, idle_since) = (true, None),
                        Some("idle") | None if run.seen.working => {
                            let quiet = idle_since.get_or_insert_with(Instant::now).elapsed();
                            if quiet >= SETTLE {
                                run.catch_up(report);
                            }
                            // (its job's state lags behind; only `stopped` says that it is not coming back)
                            let coming = || job_state(session).is_some_and(|s| s != "stopped");
                            if let Some(end) = ending(&run.seen, quiet, broke, now.is_some() || coming()) {
                                return over(end);
                            }
                        }
                        _ => {}
                    }
                    let state = now.as_ref().map(|l| l.status.as_str());
                    let quiet = match state {
                        Some(status) => status == "idle",
                        None => there(None, job_state(session).as_deref()) == There::Gone,
                    };
                    if run.seen.working || !quiet {
                        silent = None;
                    }
                    let never = followed && quiet && !run.seen.working
                        && silent.get_or_insert_with(tokio::time::Instant::now).elapsed() > COME_BACK;
                    let late = !run.seen.working && started.elapsed() > NO_START;
                    // (the command that hands it over outlives its core)
                    let coming = followed && (never || late) && starting(session.as_ref(), late);
                    if coming && !late {
                        silent = None;
                        continue;
                    }
                    if never || late {
                        // stopped first, so it does not take the message later with nobody following
                        if let Some(l) = now {
                            self.stop(&job.cwd, session, l.pid).await;
                        }
                        let why = format!("Claude Code did not take the message within {} minutes", NO_START.as_secs() / 60);
                        return Err(never_given(&job.start, if never { NOT_GIVEN } else { &why }));
                    }
                }
            }
        }
    }
}

fn wanted(unwanted: &AtomicBool) -> Result<()> {
    anyhow::ensure!(!unwanted.load(Ordering::SeqCst), "it is not wanted any more");
    Ok(())
}

// ---------------------------------------------------------------- waking

/// Where a session is between two processes.
#[derive(Clone, Copy, Debug, PartialEq)]
enum There {
    Up,
    /// Started, or about to be.
    Coming,
    /// Stopped, with its process still there.
    Leaving,
    Gone,
}

/// `process`: it has one that is alive, and whether that can take messages. `state`: its job's.
fn there(process: Option<bool>, state: Option<&str>) -> There {
    match (process, state) {
        (Some(_), Some("stopped")) => There::Leaving,
        (Some(true), _) => There::Up,
        (Some(false), _) => There::Coming,
        (None, None | Some("stopped" | "done" | "failed")) => There::Gone,
        (None, Some(_)) => There::Coming,
    }
}

/// A session that is woken with a message, and what can be done to it.
trait Wakes {
    fn look(&self) -> There;
    /// Resumes it with the message. False: that made a copy of it, which is ended.
    async fn resume(&self) -> Result<bool>;
    /// Writes the message to its inbox.
    async fn give(&self) -> bool;
    async fn stop(&self);
}

/// Resumes the session until it is up. One that is slow to start is left to it: stopped then, it takes the
/// next resume down with it. One that is gone again is resumed at once.
async fn bring_up(session: &impl Wakes) -> Result<()> {
    use tokio::time::{Instant, sleep};
    let until = Instant::now() + COME_UP;
    loop {
        if session.look() == There::Leaving {
            while session.look() == There::Leaving && Instant::now() < until {
                sleep(LOOK_UP).await;
            }
            sleep(GONE).await;
        }
        let has_it = session.resume().await?;
        let mut gone: Option<Instant> = None;
        while gone.is_none_or(|t| t.elapsed() < GONE) {
            if Instant::now() >= until {
                // so it does not take the message later with nobody following
                session.stop().await;
                let why = format!("the Claude Code session did not come up within {} minutes", COME_UP.as_secs() / 60);
                return Err(Fault::away(why).into());
            }
            match session.look() {
                There::Up if has_it || session.give().await => return Ok(()),
                There::Gone => _ = gone.get_or_insert_with(Instant::now),
                _ => gone = None,
            }
            sleep(LOOK_UP).await;
        }
    }
}

struct Resumed<'a> {
    claude: &'a Claude,
    job: &'a Job,
    flags: Vec<String>,
    session: &'a str,
    text: &'a str,
    /// The text as the command line takes it.
    message: String,
    unwanted: &'a AtomicBool,
}

impl Wakes for Resumed<'_> {
    fn look(&self) -> There {
        let process = live(self.session).filter(Live::alive).map(|l| !l.socket.is_empty());
        there(process, job_state(self.session).as_deref())
    }

    /// One that still has its job is resumed as it is: flags given then start a copy of it under a new
    /// id. So does any resume while it has a process, or while Claude Code is bringing it back itself. The
    /// copy knows neither its member nor its rules.
    async fn resume(&self) -> Result<bool> {
        wanted(self.unwanted)?;
        let cwd = &self.job.cwd;
        let mut args = vec!["--bg".to_string(), "--resume".into(), self.session.to_string()];
        // asked each time: an attempt that did not come up may have made the job
        if job_state(self.session).is_none() {
            args.extend(self.flags.iter().cloned());
        }
        args.extend(["--".into(), self.message.clone()]);
        let (started, short) = (backgrounded(&self.claude.claude(cwd, &args).await?), short_id(self.session));
        let Some(copy) = started.filter(|id| *id != short) else { return Ok(true) };
        log(&format!("session {short}: resuming it made the copy {copy}, which is ended"));
        self.claude.claude(cwd, &["stop".into(), copy.clone()]).await?;
        let _ = self.claude.claude(cwd, &["rm".into(), copy]).await;
        Ok(false)
    }

    async fn give(&self) -> bool {
        match live(self.session) {
            Some(l) => deliver(&l, self.session, self.text).await.is_ok(),
            None => false,
        }
    }

    async fn stop(&self) {
        let _ = self.claude.claude(&self.job.cwd, &["stop".into(), short_id(self.session)]).await;
    }
}

// ---------------------------------------------------------------- the end of a run

/// Whether a session quiet for this long is done with its run, and how. One whose process never went away
/// is, once it settled. After a break it is only when it had said its last; else it may still go on
/// (`there`: it runs, or is coming back) and is given time for that.
fn ending(seen: &Seen, quiet: Duration, broke: bool, there: bool) -> Option<Option<Fault>> {
    if quiet < SETTLE {
        return None;
    }
    if !broke {
        return Some(seen.error.clone());
    }
    let end = cut_short(seen);
    (end.is_none() || quiet >= COME_BACK || !there).then_some(end)
}

/// How a run ended whose process is gone: well only if it had said its last.
fn cut_short(seen: &Seen) -> Option<Fault> {
    let cut = || Fault { why: "the Claude Code session ended before it was done".into(), again: Again::Once };
    seen.error.clone().or_else(|| (!seen.ended).then(cut))
}

fn over(error: Option<Fault>) -> Result<()> {
    error.map_or(Ok(()), |e| Err(e.into()))
}

/// A run as its transcript shows it.
#[derive(Default)]
struct Followed<'a> {
    session: &'a str,
    /// (it appears once the session has written something)
    file: Option<PathBuf>,
    offset: u64,
    seen: Seen,
    used: Tokens,
    /// Written to the inbox, not in the conversation yet. (A process that ends takes its inbox with it.)
    on_the_way: Vec<(Vec<i64>, String)>,
    /// What an earlier core gave, until the transcript shows that it came.
    unsure: Vec<Sent>,
    /// The conversation has what the run started with. (A session can also be busy with something else.)
    heard: bool,
}

/// Whether an entry's text has what was given, itself or as the file it was put in.
fn has(entry: &str, given: &str) -> bool {
    entry.contains(given.trim()) || entry.contains(&file_of(given))
}

/// The file for a message that is not given on the command line; the same when it is given once more.
fn file_of(text: &str) -> String {
    let text = text.strip_prefix(MAYBE_SEEN).unwrap_or(text).trim();
    let hash: String = Sha256::digest(text.as_bytes()).iter().take(8).map(|b| format!("{b:02x}")).collect();
    format!("message-{hash}.md")
}

impl Followed<'_> {
    fn catch_up(&mut self, report: &(dyn Fn(Report) + Send + Sync)) {
        if self.file.is_none() {
            self.file = transcript(self.session);
        }
        let Some(file) = &self.file else { return };
        for line in read_new(file, &mut self.offset) {
            if let Ok(entry) = serde_json::from_str::<Value>(&line) {
                self.seen.entry(&entry);
                let message = transcript::message(&entry).unwrap_or_default();
                if !self.heard && (!message.is_empty() || str_at(&entry, "/type") == Some("assistant")) {
                    self.heard = true;
                    report(Report::Heard);
                }
                if let Some(queued) = transcript::queued(&entry) {
                    let (came, unsure) =
                        std::mem::take(&mut self.unsure).into_iter().partition(|s| has(queued, &s.text));
                    self.unsure = unsure;
                    let came: Vec<Sent> = came;
                    self.on_the_way.extend(came.into_iter().map(|s| (s.wakes, s.text)));
                }
                while let Some(i) = self.unsure.iter().position(|s| has(message, &s.text)) {
                    report(Report::Took(self.unsure.remove(i).wakes));
                }
                while let Some(i) = self.on_the_way.iter().position(|(_, text)| has(message, text)) {
                    report(Report::Took(self.on_the_way.remove(i).0));
                }
            }
        }
        if let Some(says) = self.seen.says.take() {
            report(Report::Says(says));
        }
        for ran in self.seen.ran.drain(..) {
            report(Report::Ran(ran));
        }
        let used = self.seen.used();
        if used != self.used {
            self.used = used;
            report(Report::Used(used));
        }
    }
}

/// What a session starts with, and again one whose job was removed: `--resume` alone then starts it
/// with Claude Code's defaults.
fn flags(job: &Job, settings: &Path, rules: &Path) -> Vec<String> {
    let mut args: Vec<String> =
        ["--name", &job.name, "--permission-mode", "bypassPermissions"].map(String::from).to_vec();
    if let Some(m) = &job.model {
        args.extend(["--model".into(), m.clone()]);
    }
    args.extend(["--settings".into(), settings.to_string_lossy().into_owned()]);
    args.extend(["--append-system-prompt-file".into(), rules.to_string_lossy().into_owned()]);
    args
}

// ---------------------------------------------------------------- sessions on disk

/// A live session, from its file in `sessions/`.
struct Live {
    pid: u32,
    /// When its process started, by its own clock; milliseconds.
    started: Option<u64>,
    status: String,
    socket: String,
}

impl Live {
    fn alive(&self) -> bool {
        started_at(self.pid).is_some_and(|at| same_process(at, self.started))
    }
}

/// Whether a process that started at `at` (seconds) is the one that wrote `started`. The file outlives
/// its process, and after a restart of the computer another one may have its number.
fn same_process(at: u64, started: Option<u64>) -> bool {
    started.is_none_or(|ms| at <= ms / 1000 + 2)
}

/// The files of all live sessions, `<pid>.json`.
fn session_files() -> impl Iterator<Item = Value> {
    let entries = std::fs::read_dir(config::dir().join("sessions")).into_iter().flatten().flatten();
    entries.filter(|e| e.path().extension().is_some_and(|x| x == "json")).filter_map(|e| read_json(&e.path()))
}

fn live(session: &str) -> Option<Live> {
    let owner = session_files().find(|v| {
        str_at(v, "/sessionId") == Some(session)
            // a spare or parked process is not the session's live owner
            && v.get("spare").and_then(Value::as_bool) != Some(true)
            && str_at(v, "/parkedJobId").is_none_or(str::is_empty)
    })?;
    // (a file can outlive a session that crashed: delivery then fails, and the run checks)
    Some(Live {
        pid: u32::try_from(owner.get("pid")?.as_u64()?).ok()?,
        started: owner.get("startedAt").and_then(Value::as_u64),
        status: str_at(&owner, "/status").unwrap_or("").to_string(),
        socket: str_at(&owner, "/messagingSocketPath").unwrap_or("").to_string(),
    })
}

/// The full id of a session from the short one `claude --bg` prints.
fn full_id(short: &str) -> Option<String> {
    session_files().find_map(|v| str_at(&v, "/sessionId").filter(|id| id.starts_with(short)).map(String::from))
}

fn alive(pid: u32) -> bool {
    started_at(pid).is_some()
}

/// When the process started, in seconds; `None`: there is none.
fn started_at(pid: u32) -> Option<u64> {
    let pid = sysinfo::Pid::from_u32(pid);
    let mut system = sysinfo::System::new();
    system.refresh_processes(sysinfo::ProcessesToUpdate::Some(&[pid]), true);
    system.process(pid).map(sysinfo::Process::start_time)
}

fn transcript(session: &str) -> Option<PathBuf> {
    let projects = std::fs::read_dir(config::dir().join("projects")).ok()?.flatten();
    let files = projects.map(|d| d.path().join(format!("{session}.jsonl"))).filter(|p| p.is_file());
    files.max_by_key(|p| std::fs::metadata(p).and_then(|m| m.modified()).ok())
}

/// What Claude Code thinks of the session's background job (working, done, stopped, ...); `None`: it
/// has none.
fn job_state(session: &str) -> Option<String> {
    let job = read_json(&config::dir().join("jobs").join(short_id(session)).join("state.json"))?;
    (str_at(&job, "/sessionId") == Some(session)).then(|| str_at(&job, "/state").unwrap_or("").to_string())
}

/// The newest session started with these settings since then.
fn job_since(settings: &Path, since: Ms) -> Option<String> {
    let jobs = std::fs::read_dir(config::dir().join("jobs")).ok()?.flatten();
    let ours = jobs.filter_map(|j| read_json(&j.path().join("state.json"))).filter_map(|job| {
        let flags = job.get("respawnFlags")?.as_array()?;
        let made = str_at(&job, "/createdAt").and_then(transcript::ms).filter(|at| *at >= since)?;
        let ours = flags.iter().any(|f| f.as_str().is_some_and(|f| Path::new(f) == settings));
        ours.then(|| Some((made, str_at(&job, "/sessionId")?.to_string())))?
    });
    ours.max().map(|(_, session)| session)
}

/// Whether a `claude --bg` with this argument (a session's settings, or its id) runs right now; `end`: no longer.
fn starting(with_it: &std::ffi::OsStr, end: bool) -> bool {
    use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};
    let mut system = System::new();
    let with = ProcessRefreshKind::nothing().with_cmd(UpdateKind::Always);
    system.refresh_processes_specifics(ProcessesToUpdate::All, true, with);
    let ours = system.processes().values().filter(|p| {
        let has = |what: &std::ffi::OsStr| p.cmd().iter().any(|a| a == what);
        has("--bg".as_ref()) && has(with_it)
    });
    ours.filter(|p| !end || !p.kill()).count() > 0
}

/// The id `claude stop | rm | attach` take.
fn short_id(session: &str) -> String {
    session.split('-').next().unwrap_or(session).to_string()
}

// ---------------------------------------------------------------- the inbox

/// Writes a message into a live session's inbox: it takes it now, on the way if it is working.
async fn deliver(live: &Live, session: &str, text: &str) -> Result<()> {
    let mut frames = String::new();
    if let Some(token) = peer_token(live) {
        frames = format!("{}\n", json!({ "type": "auth", "token": token }));
    }
    let message = json!({ "role": "user", "content": text });
    let frame = json!({ "type": "user", "message": message, "priority": "next", "session_id": session });
    frames.push_str(&format!("{frame}\n"));
    write_socket(&live.socket, frames.as_bytes()).await.with_context(|| format!("writing to the inbox of {session}"))
}

fn peer_token(live: &Live) -> Option<String> {
    let path = if cfg!(windows) { live.socket.to_lowercase() } else { live.socket.clone() };
    let hash: String = Sha256::digest(path.as_bytes()).iter().map(|b| format!("{b:02x}")).collect();
    let key = read_json(&config::dir().join("sessions").join(format!("{}.{hash}.key", live.pid)))?;
    str_at(&key, "/peerToken").map(String::from)
}

#[cfg(windows)]
async fn write_socket(path: &str, bytes: &[u8]) -> Result<()> {
    use tokio::net::windows::named_pipe::ClientOptions;
    const PIPE_BUSY: i32 = 231;
    let mut tries = 0;
    let mut pipe = loop {
        match ClientOptions::new().open(path) {
            Ok(p) => break p,
            Err(e) if e.raw_os_error() == Some(PIPE_BUSY) && tries < 20 => {
                tries += 1;
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
            Err(e) => return Err(e.into()),
        }
    };
    pipe.write_all(bytes).await?;
    pipe.flush().await?;
    Ok(())
}

#[cfg(not(windows))]
async fn write_socket(path: &str, bytes: &[u8]) -> Result<()> {
    let mut s = tokio::net::UnixStream::connect(path).await?;
    s.write_all(bytes).await?;
    s.shutdown().await?;
    Ok(())
}

// ---------------------------------------------------------------- what claude prints

/// The job `claude --bg` started: "backgrounded · 2a5a5728 · name" (the start of the session's id).
fn backgrounded(out: &str) -> Option<String> {
    let rest = out.split("backgrounded").nth(1)?;
    rest.split(|c: char| !c.is_ascii_hexdigit()).find(|w| w.len() >= 6).map(String::from)
}

/// The line that says why a command failed (Claude Code may print warnings and banners around it).
fn telling_line(text: &str) -> String {
    let lines: Vec<&str> = text.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    let tells = |l: &&&str| {
        let l = l.to_lowercase();
        l.contains("error") || l.contains("fail") || l.contains("not trusted")
    };
    lines.iter().rev().find(tells).or(lines.last()).map_or("claude failed without saying why".into(), |l| l.to_string())
}

fn strip_ansi(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' && chars.peek() == Some(&'[') {
            chars.next();
            for c in chars.by_ref() {
                if c.is_ascii_alphabetic() || c == '~' {
                    break;
                }
            }
        } else {
            out.push(c);
        }
    }
    out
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

#[cfg(test)]
mod tests {
    use super::*;

    /// A crash or a restart of the computer in the middle of a run is not its end.
    #[test]
    fn a_process_that_is_gone_ended_well_only_after_its_last_word() {
        let said = |kind: &str, reason: &str| json!({"type":"assistant","message":{"id":"m","content":[{"type":kind}],"stop_reason":reason}});
        let answer = json!({"type":"user","message":{"content":[{"type":"tool_result","content":"ok"}]}});
        let ends = |entries: &[Value]| {
            let mut seen = Seen::default();
            entries.iter().for_each(|e| seen.entry(e));
            over(cut_short(&seen))
        };
        assert!(ends(&[said("tool_use", "tool_use")]).is_err());
        assert!(ends(&[said("tool_use", "tool_use"), answer.clone()]).is_err());
        assert!(ends(&[said("tool_use", "tool_use"), answer, said("text", "end_turn")]).is_ok());
        // told more after its last word
        assert!(ends(&[said("text", "end_turn"), json!({"type":"user","message":{"content":"and?"}})]).is_err());
    }

    #[test]
    fn a_message_is_taken_once_the_conversation_has_it() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("t.jsonl");
        let on_the_way = [(1, "New in post #1:\n\none\n"), (2, "New in post #1:\n\n\"two\"\n"), (3, "three\n")];
        let on_the_way = on_the_way.map(|(wake, text)| (vec![wake], text.to_string())).to_vec();
        let mut run = Followed { file: Some(file.clone()), on_the_way, heard: true, ..Followed::default() };
        let mut took = |entries: &[Value]| {
            use std::io::Write;
            let mut f = std::fs::File::options().create(true).append(true).open(&file).unwrap();
            entries.iter().for_each(|e| writeln!(f, "{e}").unwrap());
            let reports = std::sync::Mutex::new(vec![]);
            run.catch_up(&|r| reports.lock().unwrap().push(r));
            reports.into_inner().unwrap()
        };
        // (waiting in its queue is not having it)
        let queued = json!({"type":"queue-operation","operation":"enqueue","content":"New in post #1:\n\none\n"});
        assert_eq!(took(&[queued, json!({"type":"user","message":{"content":"another"}})]), []);
        let meanwhile = json!({"type":"attachment","attachment":{"type":"queued_command","prompt":"New in post #1:\n\n\"two\"\n\nthree\n"}});
        assert_eq!(took(&[meanwhile]), [Report::Took(vec![2]), Report::Took(vec![3])], "two in one");
        let turn = "Another Claude session sent a message:\nNew in post #1:\n\none\n\n\nThis came from another";
        assert_eq!(took(&[json!({"type":"user","message":{"content":turn}})]), [Report::Took(vec![1])]);
    }

    /// Follows a session that never shows up, in this folder.
    fn followed(dir: &Path, session: &str) -> (Job, Claude) {
        let at = || dir.to_path_buf();
        let start = Start::Follow { engine_ref: session.into(), origin: 9, sent: vec![] };
        let none = String::new;
        let job = Job {
            dir: at(),
            cwd: at(),
            place: at(),
            work: at(),
            name: none(),
            model: None,
            rules: none(),
            url: none(),
            token: none(),
            bin: at(),
            start,
        };
        (job, Claude { command: Some(vec![dir.join("nothing").into()]) })
    }

    /// Else Claude Code takes the shell back to the project's folder after each command that ends there.
    #[test]
    fn a_session_may_stay_in_the_folder_of_its_piece() {
        let dir = tempfile::tempdir().unwrap();
        let (mut job, _) = followed(dir.path(), "x");
        job.work = dir.path().join("work");
        let (file, _) = config::write_settings(&job, "", &path::UserEnv::default()).unwrap();
        let settings: Value = serde_json::from_str(&std::fs::read_to_string(file).unwrap()).unwrap();
        assert_eq!(settings["permissions"]["additionalDirectories"], json!([job.work]));
        assert!(job.work.is_dir(), "it leaves out one that is not there");
    }

    /// Not a test: a `claude --bg --resume` that is slow.
    #[test]
    #[ignore = "started by the test below"]
    fn slow_resume() {
        let since = Instant::now();
        while !Path::new("go").exists() && since.elapsed() < Duration::from_secs(60) {
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    #[tokio::test(start_paused = true)]
    async fn a_message_is_not_given_up_while_the_command_that_brings_it_is_there() {
        let dir = tempfile::tempdir().unwrap();
        let session = format!("slow-{}", std::process::id());
        let mut old = std::process::Command::new(std::env::current_exe().unwrap())
            .current_dir(dir.path())
            .args(["--ignored", "--exact", "engine::claude::tests::slow_resume", "--", "--bg", "--resume", &session])
            .stdout(std::process::Stdio::null())
            .spawn()
            .unwrap();
        let (job, claude) = followed(dir.path(), &session);
        let (_tx, inbox) = tokio::sync::mpsc::unbounded_channel();
        let mut inbox = Inbox::from(inbox);
        let mut over = claude.run(&job, &mut inbox, &|_| {});
        let still = tokio::time::timeout(Duration::from_secs(80), &mut over).await;
        std::fs::write(dir.path().join("go"), "").unwrap();
        old.wait().unwrap();
        assert!(still.is_err(), "{still:?}");
        assert_eq!(over.await.unwrap_err().downcast::<Fault>().unwrap().again, Again::Unstarted);
    }

    /// Longer than the command line takes.
    #[tokio::test]
    async fn a_message_in_a_file_is_found_in_the_transcript_too() {
        let dir = tempfile::tempdir().unwrap();
        let (job, claude) = followed(dir.path(), "s");
        let sent = Sent { wakes: vec![7], text: "Do the export. ".repeat(MAX_INLINE / 10) };
        for given in [sent.clone(), sent.clone().again()] {
            let message = claude.inline(&job, &given.text).await.unwrap();
            assert!(message.len() < MAX_INLINE);
            let file = dir.path().join("t.jsonl");
            std::fs::write(&file, format!("{}\n", json!({"type":"user","message":{"content":message}}))).unwrap();
            let mut run = Followed { file: Some(file), unsure: vec![sent.clone()], ..Followed::default() };
            let reports = std::sync::Mutex::new(vec![]);
            run.catch_up(&|r| reports.lock().unwrap().push(r));
            assert_eq!(reports.into_inner().unwrap(), [Report::Heard, Report::Took(vec![7])]);
        }
    }

    /// A core that ended between writing down that it hands the message over and doing so.
    #[tokio::test(start_paused = true)]
    async fn what_came_later_is_not_given_without_the_first_message() {
        let dir = tempfile::tempdir().unwrap();
        let (job, claude) = followed(dir.path(), "of-no-session");
        let (tx, inbox) = tokio::sync::mpsc::unbounded_channel();
        tx.send(Incoming::More { wakes: vec![2], text: "second".into() }).unwrap();
        let over = claude.run(&job, &mut Inbox::from(inbox), &|r| panic!("{r:?}")).await;
        assert_eq!(over.unwrap_err().downcast::<Fault>().unwrap().again, Again::Unstarted, "both are told again");
    }

    /// What the last core gave is looked for before anything is given again.
    #[test]
    fn what_an_earlier_core_gave_is_found_in_the_transcript() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("t.jsonl");
        let entries = [
            json!({"type":"queue-operation","operation":"enqueue","content":"New in post #1:\n\none\n"}),
            json!({"type":"attachment","attachment":{"type":"queued_command","prompt":"New in post #1:\n\none\n"}}),
            json!({"type":"queue-operation","operation":"enqueue","content":"New in post #1:\n\ntwo\n"}),
        ];
        std::fs::write(&file, entries.map(|e| format!("{e}\n")).concat()).unwrap();
        let sent = |wake, text: &str| Sent { wakes: vec![wake], text: format!("New in post #1:\n\n{text}\n") };
        let unsure = vec![sent(1, "one"), sent(2, "two"), sent(3, "three")];
        let mut run = Followed { file: Some(file), unsure, heard: true, ..Followed::default() };
        let reports = std::sync::Mutex::new(vec![]);
        run.catch_up(&|r| reports.lock().unwrap().push(r));
        assert_eq!(reports.into_inner().unwrap(), [Report::Took(vec![1])], "it has read this one");
        assert_eq!(run.on_the_way, [(vec![2], "New in post #1:\n\ntwo\n".into())], "it will read this one");
        assert_eq!(run.unsure, [sent(3, "three")], "this one never came");
        let again = run.unsure.remove(0).again();
        assert!(again.text.starts_with("You may have seen this already") && again.text.contains("three"));
        assert_eq!(again.clone().again(), again, "said once");
    }

    #[test]
    fn a_session_that_came_back_is_not_done_because_it_is_idle() {
        let mut seen = Seen::default();
        seen.entry(&json!({"type":"assistant","message":{"id":"m","content":[],"stop_reason":"tool_use"}}));
        let cut = |end: Option<Option<Fault>>| matches!(end, Some(Some(_)));
        assert_eq!(ending(&seen, SETTLE, false, true), Some(None), "it never went away: idle is done");
        assert_eq!(ending(&seen, SETTLE, true, true), None, "back or coming back: it may go on");
        assert!(cut(ending(&seen, COME_BACK, true, true)), "it did not go on");
        assert!(cut(ending(&seen, SETTLE, true, false)), "it is not coming back");
        seen.entry(&json!({"type":"assistant","message":{"id":"n","content":[],"stop_reason":"end_turn"}}));
        assert_eq!(ending(&seen, SETTLE, true, true), Some(None));
        assert_eq!(ending(&seen, Duration::ZERO, true, true), None);
    }

    /// A Claude Code whose session is at the given places, each from a second after the last resume on.
    struct Scripted {
        /// Per resume: whether the session itself took it, and where it is from then on.
        resumes: Vec<(bool, Vec<(u64, There)>)>,
        before: Vec<(u64, There)>,
        did: std::cell::RefCell<Vec<(&'static str, u64)>>,
        since: std::cell::Cell<tokio::time::Instant>,
        start: tokio::time::Instant,
    }

    impl Scripted {
        fn new(before: &[(u64, There)], resumes: &[(bool, &[(u64, There)])]) -> Self {
            let start = tokio::time::Instant::now();
            let resumes = resumes.iter().map(|(took, at)| (*took, at.to_vec())).collect();
            Self { resumes, before: before.to_vec(), did: Default::default(), since: start.into(), start }
        }

        fn note(&self, what: &'static str) {
            self.did.borrow_mut().push((what, self.start.elapsed().as_secs()));
        }

        fn resumed(&self) -> usize {
            self.did.borrow().iter().filter(|(what, _)| *what == "resume").count()
        }
    }

    impl Wakes for Scripted {
        fn look(&self) -> There {
            let places = self.resumed().checked_sub(1).map_or(&self.before, |n| &self.resumes[n].1);
            let now = self.since.get().elapsed().as_secs();
            places.iter().rev().find(|(from, _)| *from <= now).map_or(There::Gone, |p| p.1)
        }

        async fn resume(&self) -> Result<bool> {
            self.note("resume");
            self.since.set(tokio::time::Instant::now());
            Ok(self.resumes[self.resumed() - 1].0)
        }

        async fn give(&self) -> bool {
            self.note("give");
            true
        }

        async fn stop(&self) {
            self.note("stop");
        }
    }

    #[tokio::test(start_paused = true)]
    async fn a_session_is_brought_up_without_getting_in_its_way() {
        use There::{Coming, Gone, Leaving, Up};
        let did = async |before: &[(u64, There)], resumes: &[(bool, &[(u64, There)])]| {
            let s = Scripted::new(before, resumes);
            let up = bring_up(&s).await.is_ok();
            (up, s.did.into_inner())
        };
        let slow = did(&[], &[(true, &[(0, Coming), (50, Up)])]).await;
        assert_eq!(slow, (true, vec![("resume", 0)]), "a slow start is not stopped");
        let leaving = did(&[(0, Leaving), (5, Gone)], &[(true, &[(0, Coming), (3, Up)])]).await;
        assert_eq!(leaving, (true, vec![("resume", 7)]), "not before the old process is gone, and seen to be");
        let copy = did(&[], &[(false, &[(0, Coming), (4, Up)])]).await;
        assert_eq!(copy, (true, vec![("resume", 0), ("give", 4)]), "the copy had the message");
        let went = did(&[], &[(false, &[(0, Leaving), (1, Gone)]), (true, &[(0, Coming), (3, Up)])]).await;
        let (up, steps) = went;
        assert!(up && steps.len() == 2 && steps[1].0 == "resume" && steps[1].1 <= 4, "gone: again at once: {steps:?}");
        let never = did(&[], &[(true, &[(0, Coming)])]).await;
        assert_eq!(never, (false, vec![("resume", 0), ("stop", COME_UP.as_secs())]));
    }

    #[test]
    fn where_a_session_is() {
        assert_eq!(there(Some(true), Some("stopped")), There::Leaving, "its inbox goes with it");
        assert_eq!(there(Some(true), Some("done")), There::Up);
        assert_eq!(there(Some(true), None), There::Up);
        assert_eq!(there(Some(false), Some("starting")), There::Coming);
        assert_eq!(there(None, Some("starting")), There::Coming);
        assert_eq!(there(None, Some("stopped")), There::Gone);
        assert_eq!(there(None, None), There::Gone);
    }

    #[test]
    fn a_process_that_got_the_number_later_is_another_one() {
        assert!(same_process(100, Some(100_300)) && same_process(100, None));
        assert!(!same_process(500, Some(100_300)));
        let me = |started| Live { pid: std::process::id(), started, status: String::new(), socket: String::new() };
        assert!(me(None).alive() && !me(Some(1000)).alive());
    }

    #[test]
    fn what_claude_prints() {
        let out = strip_ansi("\u{1b}[2mbackgrounded\u{1b}[0m · 2a5a5728 · quattro");
        assert_eq!(backgrounded(&out).as_deref(), Some("2a5a5728"));
        assert_eq!(backgrounded("no such thing"), None);
        assert_eq!(telling_line("Warning: x\nError: session is locked\nbye\n"), "Error: session is locked");
        assert_eq!(telling_line("\n"), "claude failed without saying why");
        assert!(nothing_running(Some(&json!([]))) && !nothing_running(Some(&json!([{ "id": 1 }]))));
    }
}
