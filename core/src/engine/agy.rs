//! Antigravity: `agy acp` (the Agent Client Protocol, JSON-RPC over stdio), one process for each session,
//! which `quattro hold` keeps running without a core. A run is a `session/prompt`, over when it is
//! answered; what comes meanwhile is another prompt, which takes the running one over: the first is
//! answered at once and the new one goes on with both (observed with 1.6.1). Quattro never touches
//! Antigravity's own sign-in.
//!
//! All that is known of a run comes from the holder's transcript, so a core that starts later knows as
//! much as the one before.

use std::collections::HashMap;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use anyhow::{Context, Result, anyhow, bail};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use super::fault::Fault;
use super::hold::{self, Held};
use super::transcript::{read_new, str_at};
use super::{Boxed, Engine, GIVEN, Inbox, Incoming, Job, Report, Sent, Start, never_given, path};
use crate::contract::{self, EngineInfo, Tokens};
use crate::model::{Again, plain_line};

/// Renew the holder between turns when its recovery log has grown past this size.
const REPLAY_LIMIT: u64 = 4 << 20;
/// How often the transcript is read while a run goes on, and while an answer is waited for.
const LOOK: Duration = Duration::from_millis(250);
const LOOK_SOON: Duration = Duration::from_millis(40);
/// How long opening a session may take.
const ANSWER: Duration = Duration::from_secs(90);
/// How long a stopped run may take to end before its process is ended.
const STOP: Duration = Duration::from_secs(10);
const NOT_GIVEN: &str = "Quattro stopped before it gave the message";
/// How long `agy models` may take.
const LIST: Duration = Duration::from_secs(30);
const NOT_INSTALLED: &str = "Antigravity is not installed (no `agy` on PATH)";

#[derive(Default)]
pub struct Agy {
    /// Instead of the installed `agy acp`, for tests.
    pub command: Option<Vec<OsString>>,
    pub patience: Patience,
}

/// How long a run that shows nothing is waited for. One at work may well be silent for long (a command, a
/// long thought), so neither counts once it did anything else.
#[derive(Clone, Copy)]
pub struct Patience {
    /// After Antigravity's own line that it broke off: its answer comes with that line, or never (seen
    /// when it started without the network and knew no model).
    pub broken: Duration,
    /// For the first sign that the model has the message: nothing was done yet that a new try could repeat.
    pub first: Duration,
}

impl Default for Patience {
    fn default() -> Self {
        Self { broken: Duration::from_secs(60), first: Duration::from_secs(10 * 60) }
    }
}

impl Engine for Agy {
    fn run<'a>(
        &'a self,
        job: &'a Job,
        inbox: &'a mut Inbox,
        report: &'a (dyn Fn(Report) + Send + Sync),
    ) -> Boxed<'a, Result<()>> {
        Box::pin(async move {
            let (held, talk) = match &job.start {
                Start::Follow { origin, sent, .. } => {
                    (Held::find(&job.dir).await, Talk::from(&job.dir, *origin, sent.clone()))
                }
                Start::Tell { engine_ref, news, whole } => {
                    let ready = self.ready(job, engine_ref.as_deref(), news, whole);
                    let Some(ready) = inbox.unless_stopped(ready).await else {
                        report(Report::Stopped);
                        self.park(&job.dir, "").await;
                        return Ok(());
                    };
                    let (mut held, mut talk, session, text) = ready?;
                    talk.catch_up();
                    talk.run = Run::default();
                    report(Report::HandedOver { engine_ref: session.clone(), origin: talk.offset });
                    talk.session = Some(session);
                    talk.prompt(&mut held, text).await?;
                    (Some(held), talk)
                }
            };
            let over = follow(job, held, talk, self.patience, inbox, report).await;
            // (one that started without the network does not get its models later)
            if over.as_ref().is_err_and(|e| e.downcast_ref::<Fault>().is_some_and(|f| f.again == Again::Away)) {
                self.park(&job.dir, "").await;
            }
            over
        })
    }

    fn park<'a>(&'a self, dir: &'a Path, _engine_ref: &'a str) -> Boxed<'a, ()> {
        Box::pin(async move {
            if let Some(held) = Held::find(dir).await {
                held.end(dir).await;
            }
        })
    }
}

impl Agy {
    fn command(&self, path: &std::ffi::OsStr) -> Result<Vec<OsString>> {
        if let Some(c) = &self.command {
            return Ok(c.clone());
        }
        let agy = path::find("agy", path).context(NOT_INSTALLED)?;
        Ok(vec![agy.into(), "acp".into(), "--dangerously-skip-permissions".into()])
    }

    /// A process with the conversation open, or a new one; also its id and what to tell it.
    async fn ready<'a>(
        &self,
        job: &Job,
        engine_ref: Option<&str>,
        news: &'a str,
        whole: &'a str,
    ) -> Result<(Held, Talk, String, &'a str)> {
        let shell = path::user("agy").await;
        let mut dirs = vec![job.bin.clone()];
        dirs.extend(std::env::split_paths(&shell.path));
        let mut env = shell.vars;
        env.extend([
            ("PATH", std::env::join_paths(dirs)?),
            ("QUATTRO_FORUM_URL", job.url.clone().into()),
            ("QUATTRO_FORUM_SESSION", job.token.clone().into()),
            // not under a running member
            ("AGY_CLI_DISABLE_AUTO_UPDATE", "true".into()),
        ]);
        let command = self.command(&shell.path)?;
        let setup = setup(&job.cwd, &env, &command);
        std::fs::create_dir_all(&job.dir)?;

        let mut there = None;
        if let Some(held) = Held::find(&job.dir).await {
            // A fresh holder can load the same conversation. Keep the log intact throughout a turn
            // so that a replacement core can still follow it from its recorded offset.
            let small = [hold::transcript(&job.dir), job.dir.join("held.err")]
                .iter()
                .all(|file| file.metadata().is_ok_and(|m| m.len() <= REPLAY_LIMIT));
            if small
                && let Some(current) = engine_ref
                && let talk = Talk::from(&job.dir, 0, vec![])
                && talk.session.as_deref() == Some(current)
                && talk.setup == setup
                && !talk.working()
            {
                there = Some((held, talk));
            } else {
                held.end(&job.dir).await;
            }
        }
        let (mut held, mut talk, session, text) = match (there, engine_ref) {
            (Some((held, talk)), Some(session)) => (held, talk, session.to_string(), news),
            _ => {
                let held = Held::start(&job.bin, &job.dir, &job.cwd, &env, &setup, &command).await;
                let mut held = held.context("starting Antigravity")?;
                let mut talk = Talk::from(&job.dir, 0, vec![]);
                let (session, text) = open(&mut held, &mut talk, job, engine_ref, news, whole).await?;
                (held, talk, session, text)
            }
        };
        if let Some(model) = job.model.as_deref().filter(|m| talk.model.as_deref() != Some(*m)) {
            let choose = json!({ "sessionId": session, "modelId": model });
            let chosen = talk.call(&mut held, "session/set_model", choose).await?;
            let why = |e| format!("Antigravity does not take the model {model}: {e}");
            // (without the network it knows no model)
            chosen.map_err(|e| if talk.offers { anyhow!(why(e)) } else { Fault::away(why(e)).into() })?;
        }
        Ok((held, talk, session, text))
    }
}

/// Whether it can be used here, and the models it offers.
pub async fn info() -> EngineInfo {
    let found = models().await;
    let missing = found.as_ref().err().map(|e| format!("{e:#}"));
    EngineInfo { engine: contract::Engine::Agy, missing, models: found.unwrap_or_default() }
}

/// As `agy models` lists them: its own default first.
async fn models() -> Result<Vec<String>> {
    let shell = path::user("agy").await;
    let agy = path::find("agy", &shell.path).context(NOT_INSTALLED)?;
    let mut cmd = tokio::process::Command::new(agy);
    cmd.arg("models").env("PATH", shell.path).envs(shell.vars).stdin(std::process::Stdio::null()).kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    let out = tokio::time::timeout(LIST, cmd.output()).await;
    let out = out.map_err(|_| anyhow!("Antigravity did not list its models within {} seconds", LIST.as_secs()))??;
    let models = listed(&String::from_utf8_lossy(&out.stdout));
    if models.is_empty() {
        let why = String::from_utf8_lossy(&out.stderr);
        let why = why.lines().rev().map(str::trim).find(|l| !l.is_empty()).unwrap_or("is it signed in? (agy login)");
        bail!("Antigravity offers no models: {}", plain_line(why, 200));
    }
    Ok(models)
}

/// One line for each: its id, a tab, its name.
fn listed(out: &str) -> Vec<String> {
    out.lines().filter_map(|l| l.split_once('\t')).map(|(id, _)| id.trim().to_string()).collect()
}

/// Opens the conversation in a new process, or a new one when there is none or it is lost. Returns its id
/// and what to tell it.
async fn open<'a>(
    held: &mut Held,
    talk: &mut Talk,
    job: &Job,
    engine_ref: Option<&str>,
    news: &'a str,
    whole: &'a str,
) -> Result<(String, &'a str)> {
    let hello = json!({ "protocolVersion": 1, "clientCapabilities": {} });
    talk.call(held, "initialize", hello).await?.map_err(|e| Fault::agy(&e))?;
    let meta = json!({ "antigravity": { "systemPrompt": { "append": job.rules } } });
    let mut session = json!({ "cwd": job.cwd, "mcpServers": [], "_meta": meta });
    if let Some(id) = engine_ref {
        session["sessionId"] = id.into();
        match talk.call(held, "session/load", session.clone()).await? {
            Ok(_) => return Ok((id.to_string(), news)),
            Err(e) if e.to_lowercase().contains("not found") => {
                crate::log(&format!("Antigravity session {id} is lost: {e}"));
            }
            // (it may be there the next time: a new one would know nothing of what it did)
            Err(e) => return Err(Fault::agy(&format!("opening the conversation: {e}")).into()),
        }
        session.as_object_mut().map(|s| s.remove("sessionId"));
    }
    let new = talk.call(held, "session/new", session).await?.map_err(|e| Fault::agy(&e))?;
    Ok((str_at(&new, "/sessionId").context("Antigravity started no session")?.to_string(), whole))
}

/// Until the run is over.
async fn follow(
    job: &Job,
    mut held: Option<Held>,
    mut talk: Talk,
    patience: Patience,
    inbox: &mut Inbox,
    report: &(dyn Fn(Report) + Send + Sync),
) -> Result<()> {
    let started = Instant::now();
    let mut stopped: Option<Instant> = None;
    // when the transcript last grew
    let mut moved = (talk.offset, started);
    let mut told = Told::default();
    // the run's first prompt, until the holder has it
    let mut first = Some(talk.run.prompt);
    let mut tick = tokio::time::interval(LOOK);
    loop {
        // (first, so that all it said is read once it is gone)
        let there = held.is_some();
        talk.catch_up();
        told.tell(&talk.run, report);
        if let Some(prompt) = first
            && let Some(id) = prompt.or(talk.run.prompt)
        {
            first = (id > talk.held).then_some(Some(id));
            if first.is_none() {
                report(Report::Heard);
            }
        }
        while talk.on_the_way.first().is_some_and(|(id, _)| *id <= talk.held) {
            report(Report::Took(talk.on_the_way.remove(0).1));
        }
        if let Some(end) = &talk.run.end {
            return if stopped.is_some() { Ok(()) } else { ended(end, &talk.run.says) };
        }
        let Some(h) = held.as_mut().filter(|_| there) else {
            if stopped.is_some() {
                return Ok(());
            }
            if talk.run.prompt.is_none() {
                return Err(never_given(&job.start, NOT_GIVEN));
            }
            match hold::complaint(&job.dir) {
                Some(why) => bail!("Antigravity ended before it was done: {}", plain_line(&why, 200)),
                None => bail!("Antigravity ended before it was done"),
            }
        };
        if talk.run.prompt.is_none() && started.elapsed() > GIVEN {
            if stopped.is_some() {
                report(Report::Stopped);
                return Ok(());
            }
            return Err(never_given(&job.start, NOT_GIVEN));
        }
        if stopped.is_some_and(|t| t.elapsed() > STOP) {
            if let Some(h) = held.take() {
                h.end(&job.dir).await;
            }
            return Ok(());
        }
        if moved.0 != talk.offset {
            moved = (talk.offset, Instant::now());
        }
        if stopped.is_none() {
            // (its process goes with it: it would not come back to life)
            if let Some(why) = broke_off(&talk.run.says).filter(|_| talk.run.saying)
                && moved.1.elapsed() > patience.broken
            {
                return Err(Fault::agy(why).into());
            }
            if !talk.run.begun && started.elapsed() > patience.first {
                let why = format!("Antigravity showed no sign of work for {} minutes", patience.first.as_secs() / 60);
                return Err(Fault::away(why).into());
            }
        }
        talk.answer(h).await?;
        if stopped.is_none() && started.elapsed() > GIVEN {
            for sent in std::mem::take(&mut talk.unsure) {
                let Sent { wakes, text } = sent.again();
                let id = talk.prompt(h, &text).await?;
                talk.on_the_way.push((id, wakes));
            }
        }
        // (what came later waits until it is known what came before)
        let sure = talk.unsure.is_empty() && talk.run.prompt.is_some();
        tokio::select! {
            Some(incoming) = async {
                if sure {
                    return inbox.recv().await;
                }
                inbox.stopped().await;
                Some(Incoming::Stop)
            } => match incoming {
                Incoming::More { wakes, text } if stopped.is_none() => {
                    let id = talk.prompt(h, &text).await?;
                    talk.on_the_way.push((id, wakes));
                }
                Incoming::Stop if stopped.is_none() => {
                    stopped = Some(Instant::now());
                    let which = json!({ "sessionId": talk.session });
                    // (one that is gone shows below)
                    let _ = h.give(&message(None, "session/cancel", which)).await;
                }
                _ => {}
            },
            () = h.gone() => held = None,
            _ = tick.tick() => {}
        }
    }
}

/// How the run's last prompt was answered. `says`: its last text. A run that broke off is answered like one
/// that is done, but for a line of Antigravity's own at the end of that.
fn ended(end: &Result<Value, String>, says: &str) -> Result<()> {
    match end {
        Ok(v) => match str_at(v, "/stopReason") {
            Some("end_turn") => match broke_off(says) {
                Some(why) => Err(Fault::agy(why).into()),
                None => Ok(()),
            },
            Some("max_tokens") => bail!("Antigravity's answer was longer than it may be"),
            Some("refusal") => bail!("Antigravity refused to go on"),
            other => bail!("Antigravity stopped: {}", other.unwrap_or("it did not say why")),
        },
        Err(e) => Err(Fault::agy(e).into()),
    }
}

/// Antigravity's own line at the end of a text, that the run broke off.
fn broke_off(says: &str) -> Option<&str> {
    says.rsplit_once("\n⚠ ").map(|(_, why)| why.trim())
}

/// What the report has already.
#[derive(Default)]
struct Told {
    says: String,
    used: Tokens,
}

impl Told {
    fn tell(&mut self, run: &Run, report: &(dyn Fn(Report) + Send + Sync)) {
        let line = plain_line(&run.says, 200);
        // (only what comes next tells that a text was not its last)
        if !run.saying && !line.is_empty() && line != self.says {
            report(Report::Says(line.clone()));
            self.says = line;
        }
        let used = run.used();
        if used != self.used {
            self.used = used;
            report(Report::Used(used));
        }
    }
}

/// What the process was started with, as far as it matters: with another one it starts again.
fn setup(cwd: &Path, env: &[(&str, OsString)], command: &[OsString]) -> String {
    let mut hash = Sha256::new();
    let env = env.iter().map(|(_, v)| v);
    for part in std::iter::once(&cwd.as_os_str().to_owned()).chain(env).chain(command) {
        hash.update(part.as_encoded_bytes());
        hash.update([0]);
    }
    hash.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

fn message(id: Option<i64>, method: &str, params: Value) -> String {
    let mut m = json!({ "jsonrpc": "2.0", "method": method, "params": params });
    if let Some(id) = id {
        m["id"] = id.into();
    }
    m.to_string()
}

/// What a process and its cores said to each other, from the transcript.
#[derive(Default)]
struct Talk {
    file: PathBuf,
    offset: u64,
    setup: String,
    /// The highest number a request had.
    last: i64,
    /// Requests to open a session that are not answered yet, with the session if it was named.
    opening: HashMap<i64, Option<String>>,
    /// What opened the last one listed its models: it reached the service.
    offers: bool,
    /// The session that is open.
    session: Option<String>,
    /// The model it was given.
    model: Option<String>,
    answers: HashMap<i64, Result<Value, String>>,
    /// What Antigravity asks and nobody answered.
    asks: Vec<Value>,
    /// The newest prompt the holder has: it gives it to Antigravity, with or without a core.
    held: i64,
    /// Prompts given during the run that it may not have yet, with their wake-ups.
    on_the_way: Vec<(i64, Vec<i64>)>,
    /// What an earlier core gave during the run, until it shows here.
    unsure: Vec<Sent>,
    run: Run,
}

/// The part of it a run is.
#[derive(Default)]
struct Run {
    /// The newest prompt: the run is over when it is answered.
    prompt: Option<i64>,
    end: Option<Result<Value, String>>,
    /// The last text, and whether more of it may come.
    says: String,
    saying: bool,
    /// The model did something with it.
    begun: bool,
    /// Used by prompts that were answered, and by the one that is not.
    done: Tokens,
    now: Tokens,
}

impl Run {
    fn used(&self) -> Tokens {
        sum(self.done, self.now)
    }
}

fn sum(a: Tokens, b: Tokens) -> Tokens {
    Tokens { input: a.input + b.input, cached: a.cached + b.cached, output: a.output + b.output }
}

fn tokens(v: &Value) -> Tokens {
    let n = |k: &str| v.get(k).and_then(Value::as_i64).unwrap_or(0);
    let input = n("inputTokens") + n("cachedWriteTokens");
    Tokens { input, cached: n("cachedReadTokens"), output: n("outputTokens") }
}

impl Talk {
    /// Everything so far; the run is what comes after `origin`, with what it was `sent` on the way.
    fn from(dir: &Path, origin: u64, sent: Vec<Sent>) -> Self {
        let mut talk = Self { file: hold::transcript(dir), offset: origin, ..Self::default() };
        if origin > 0 {
            use std::io::Read;
            let mut before = Vec::new();
            if let Ok(file) = std::fs::File::open(&talk.file)
                && file.take(origin).read_to_end(&mut before).is_ok()
            {
                String::from_utf8_lossy(&before).lines().for_each(|l| talk.line(l));
            }
            talk.run = Run::default();
        }
        talk.unsure = sent;
        talk.catch_up();
        talk
    }

    fn catch_up(&mut self) {
        for line in read_new(&self.file, &mut self.offset) {
            self.line(&line);
        }
    }

    /// A prompt is not answered yet.
    fn working(&self) -> bool {
        self.run.prompt.is_some() && self.run.end.is_none()
    }

    fn line(&mut self, line: &str) {
        let Some((mark, rest)) = line.split_once(' ') else { return };
        if mark == "#" {
            self.setup = rest.to_string();
            return;
        }
        let Ok(v) = serde_json::from_str::<Value>(rest) else { return };
        let (id, method) = (v.get("id").and_then(Value::as_i64), str_at(&v, "/method"));
        match (mark, id, method) {
            (">", Some(id), Some(method)) => {
                self.last = self.last.max(id);
                match method {
                    "session/prompt" => {
                        (self.held, self.run.prompt, self.run.end) = (id, Some(id), None);
                        (self.run.says, self.run.saying) = (String::new(), false);
                        let text = str_at(&v, "/params/prompt/0/text").unwrap_or_default();
                        if let Some(i) = self.unsure.iter().position(|s| text.contains(&s.text)) {
                            self.on_the_way.push((id, self.unsure.remove(i).wakes));
                        }
                    }
                    "session/new" | "session/load" => {
                        self.opening.insert(id, str_at(&v, "/params/sessionId").map(String::from));
                    }
                    "session/set_model" => self.model = str_at(&v, "/params/modelId").map(String::from),
                    _ => {}
                }
            }
            (">", _, None) => self.asks.retain(|a| a.get("id") != v.get("id")),
            ("<", _, Some(_)) if v.get("id").is_some() => self.asks.push(v),
            ("<", Some(id), None) => {
                let answer = match v.get("error") {
                    Some(e) => Err(str_at(e, "/message").unwrap_or("it failed without saying why").to_string()),
                    None => Ok(v.get("result").cloned().unwrap_or(Value::Null)),
                };
                if let (Some(named), Ok(v)) = (self.opening.remove(&id), &answer) {
                    self.offers = v.get("models").is_some();
                    self.session = named.or_else(|| str_at(v, "/sessionId").map(String::from));
                }
                if self.run.prompt.is_some_and(|p| id <= p) {
                    // (one that another took over is answered too, with what it used)
                    let used = answer.as_ref().ok().and_then(|v| v.get("usage")).map_or(self.run.now, tokens);
                    (self.run.done, self.run.now) = (sum(self.run.done, used), Tokens::default());
                }
                if self.run.prompt == Some(id) {
                    self.run.end = Some(answer);
                } else {
                    self.answers.insert(id, answer);
                }
            }
            ("<", None, Some("session/update")) => self.update(&v["params"]["update"]),
            _ => {}
        }
    }

    fn update(&mut self, u: &Value) {
        let run = &mut self.run;
        let kind = str_at(u, "/sessionUpdate");
        // (these come of themselves; one not known here counts as work)
        run.begun |= !matches!(
            kind,
            Some("user_message_chunk" | "available_commands_update" | "session_info_update" | "current_mode_update")
        );
        match kind {
            Some("agent_message_chunk") => {
                if !run.saying {
                    run.says.clear();
                    run.saying = true;
                }
                run.says.push_str(str_at(u, "/content/text").unwrap_or_default());
            }
            // what comes after it is another text
            Some("tool_call" | "agent_thought_chunk") => run.saying = false,
            Some("usage_update") => {
                if let Some(used) = u.pointer("/_meta/antigravity/turnUsage") {
                    run.now = tokens(used);
                }
            }
            _ => {}
        }
    }

    async fn request(&mut self, held: &mut Held, method: &str, params: Value) -> Result<i64> {
        self.last += 1;
        held.give(&message(Some(self.last), method, params)).await.context("Antigravity is gone")?;
        Ok(self.last)
    }

    async fn prompt(&mut self, held: &mut Held, text: &str) -> Result<i64> {
        let prompt = json!({ "sessionId": self.session, "prompt": [{ "type": "text", "text": text }] });
        let id = self.request(held, "session/prompt", prompt).await?;
        // (the transcript says so a moment later)
        (self.run.prompt, self.run.end) = (Some(id), None);
        Ok(id)
    }

    /// Asks and waits for the answer; the inner error is Antigravity's own.
    async fn call(&mut self, held: &mut Held, method: &str, params: Value) -> Result<Result<Value, String>> {
        let id = self.request(held, method, params).await?;
        let deadline = Instant::now() + ANSWER;
        let mut there = true;
        loop {
            self.catch_up();
            if let Some(answer) = self.answers.remove(&id) {
                return Ok(answer);
            }
            if !there {
                let why = self.file.parent().and_then(hold::complaint);
                bail!("Antigravity ended at once: {}", why.unwrap_or_else(|| "it did not say why".into()));
            }
            if Instant::now() > deadline {
                let why = format!("Antigravity did not answer within {} seconds ({method})", ANSWER.as_secs());
                return Err(Fault::away(why).into());
            }
            tokio::select! {
                () = held.gone() => there = false,
                () = tokio::time::sleep(LOOK_SOON) => {}
            }
        }
    }

    /// Lets it use its tools: members may do everything. Nothing else is offered to it.
    async fn answer(&mut self, held: &mut Held) -> Result<()> {
        for ask in std::mem::take(&mut self.asks) {
            let answer = if str_at(&ask, "/method") == Some("session/request_permission") {
                let options = ask.pointer("/params/options").and_then(Value::as_array);
                let allows = |o: &&Value| str_at(o, "/kind").is_some_and(|k| k.starts_with("allow"));
                let option = options.and_then(|o| o.iter().find(allows)).and_then(|o| str_at(o, "/optionId"));
                let outcome = match option {
                    Some(o) => json!({ "outcome": "selected", "optionId": o }),
                    None => json!({ "outcome": "cancelled" }),
                };
                json!({ "jsonrpc": "2.0", "id": ask["id"], "result": { "outcome": outcome } })
            } else {
                let error = json!({ "code": -32601, "message": "Quattro does not do this" });
                json!({ "jsonrpc": "2.0", "id": ask["id"], "error": error })
            };
            held.give(&answer.to_string()).await.context("Antigravity is gone")?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn models_are_listed_by_their_ids() {
        let out = "Fetching available models...\r\ngemini-4-neon-high\tGemini Neon (High)\r\ngemini-4-neon-low\tLow\n";
        assert_eq!(listed(out), ["gemini-4-neon-high", "gemini-4-neon-low"]);
        assert!(listed("Fetching available models...\n").is_empty());
    }
}
