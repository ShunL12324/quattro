//! Antigravity members run on `agy acp` (the Agent Client Protocol, JSON-RPC over stdio), the
//! official binary's long-lived mode: one process per member (its environment says who the
//! member is) holding one session while the member's setup is unchanged. It is held by a small
//! process of its own (super::holder), so it lives through an update or a crash of the daemon, and
//! the next daemon follows its turn on. A turn is a
//! `session/prompt`, answered when the turn ends; a message that arrives meanwhile is another
//! prompt, which the running turn takes over (observed with agy 1.5.25: the first prompt ends at
//! once and the new one carries on with both). When agy summarises its memory as it takes a prompt,
//! that prompt is lost: the model sees the summary alone (observed with 1.6.4), so it is given again.
//! Quattro never touches agy's credentials.

use std::collections::{BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock, PoisonError};
use std::time::Duration;

use anyhow::{Context, Result, anyhow};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio::sync::{mpsc, oneshot};

use super::agy_tokens::Count;
use super::holder::{self, Out};
use super::{Activity, Outcome, Progress, TurnCtx, command_running, edited_files, log, one_line, parse_json, str_at};
use crate::model::ContextUse;

/// How long setup requests (initialize, session/new, …) may take.
const ANSWER: Duration = Duration::from_secs(90);
/// The text the agent is writing is reported at most this often.
const TEXT_EVERY: Duration = Duration::from_secs(2);

/// One member's `agy acp` process.
struct Agent {
    out: mpsc::UnboundedSender<Out>,
    /// where its holder is
    holder: PathBuf,
    next: AtomicI64,
    /// the last of its lines taken in
    read: AtomicI64,
    answers: Mutex<HashMap<i64, oneshot::Sender<Answer>>>,
    /// session id -> the turn following it (each update with its line's number)
    sessions: Mutex<HashMap<String, mpsc::UnboundedSender<Update>>>,
    /// the session this process has open
    open: Mutex<Option<Open>>,
    /// what the process was started with (folder, environment): a change needs a new process
    started_with: String,
    /// turns on this process (counted while the member slot is held, so parking cannot race one)
    turns: AtomicUsize,
    alive: AtomicBool,
}

#[derive(Clone)]
struct Open {
    session: String,
    /// the setup it was opened with
    setup: String,
    /// the model it is on
    model: Option<String>,
}

type Answer = Result<Value, String>;
type Update = (i64, Value);

/// What the next daemon needs to follow a turn on.
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct Left {
    holder: PathBuf,
    started_with: String,
    session: String,
    /// The newest prompt: the turn is over when it is answered.
    prompt: i64,
    /// Its text, until the agent takes its first step on it: agy may lose it until then.
    given: Option<String>,
    /// The messages in it that came on the way (without their text): taken with that step.
    on_the_way: Vec<super::Mail>,
    /// What came up to this line is done with: shown, counted and said.
    after: i64,
    /// Tool calls that had started and not finished by then.
    tools: BTreeSet<String>,
    worked: bool,
    /// What it used so far (`None` from a daemon that did not count it).
    count: Option<Count>,
}

type Slot = tokio::sync::Mutex<Option<Arc<Agent>>>;

/// Init and cleanup serialize for the same member while other members can start independently.
fn agent_slot(member: i64) -> Arc<Slot> {
    static SLOTS: OnceLock<Mutex<HashMap<i64, Arc<Slot>>>> = OnceLock::new();
    let mut slots = SLOTS.get_or_init(Default::default).lock().unwrap_or_else(PoisonError::into_inner);
    if let Some(slot) = slots.get(&member) {
        return slot.clone();
    }
    // Drop parked slots only when no caller holds or awaits their lock.
    slots.retain(|_, s| Arc::strong_count(s) > 1 || s.try_lock().is_ok_and(|a| a.is_some()));
    slots.entry(member).or_default().clone()
}

fn hash(parts: &[&str]) -> String {
    let mut h = Sha256::new();
    for p in parts {
        h.update(p.as_bytes());
        h.update([0]);
    }
    crate::text::hex(&h.finalize())
}

/// The agent's arguments: Quattro's, then the launch setting's extra ones.
fn agent_args(extra: &[String]) -> Vec<String> {
    let mut args: Vec<String> = vec!["acp".into(), "--dangerously-skip-permissions".into()];
    args.extend(extra.iter().cloned());
    args
}

/// When Antigravity makes a summary of a conversation (tokens). Its ACP mode follows it since 1.5.32.
const COMPACT: &str = "AGY_CLI_AUTO_COMPACT_OVERRIDE";

/// The member's environment, when its memory becomes a summary, and Antigravity kept from updating
/// itself under a running member.
fn quattro_env(env: &[(String, String)], memory: Option<u64>) -> Vec<(String, String)> {
    let mut env = env.to_vec();
    env.extend(memory.map(|tokens| (COMPACT.into(), tokens.to_string())));
    env.extend(super::env::engines_own(super::Engine::Agy).iter().map(|(k, v)| (k.to_string(), v.to_string())));
    env
}

/// The command a member's agent process starts with.
pub fn preview(launch: &super::launch::Launch, env: &[(String, String)]) -> super::launch::Parts {
    let mut before = vec![launch.program("agy")];
    before.extend(agent_args(&[]));
    super::launch::Parts {
        before,
        after: vec![],
        env: super::launch::preview_env(&quattro_env(env, None), &[], launch),
        notes: vec![
            super::launch::Note::new(
                "launch_note_agy_model",
                "The model (its effort in the id) is chosen once the session opens (session/set_model).",
            ),
            super::launch::Note::new(
                "launch_note_agy_restart",
                "A running agent process keeps its command until it starts again.",
            ),
        ],
    }
}

/// The member's agent process, started on first use (again if it went down or its folder or
/// environment changed).
async fn agent(ctx: &TurnCtx<'_>) -> Result<Arc<Agent>> {
    let launch = super::launch::get("agy");
    // (the user's own, set for the engine, goes first)
    let memory = ctx.memory().filter(|_| !launch.env.iter().any(|(k, _)| k == COMPACT));
    let env = quattro_env(ctx.env, memory);
    let env_key: Vec<String> = env.iter().map(|(k, v)| format!("{k}={v}")).collect();
    let started_with = hash(&[&ctx.cwd.to_string_lossy(), &env_key.join("\n")]);
    let slot = agent_slot(ctx.member.id);
    let mut current = slot.lock().await;
    if let Some(a) =
        // (a reload starts a new process: one that runs reads its MCP servers only now and then)
        current
            .as_ref()
            .filter(|a| a.alive.load(Ordering::SeqCst) && a.started_with == started_with && !ctx.reload)
    {
        a.turns.fetch_add(1, Ordering::SeqCst);
        return Ok(a.clone());
    }
    if let Some(old) = current.take() {
        old.end();
    }
    let mut cmd = launch.command("agy", agent_args(launch.engine_args())).await;
    cmd.current_dir(ctx.cwd).envs(env);
    let file = holder::start(ctx.home, &member_dir(ctx), &cmd)
        .await
        .context("starting agy acp (is Antigravity installed and on PATH?)")?;
    let link = holder::connect(&file, 0).await?;
    let (a, out) = Agent::new(file, started_with, &link);
    a.follow(link, out);
    let ready = a.call("initialize", json!({ "protocolVersion": 1, "clientCapabilities": {} }), ANSWER).await;
    if let Err(e) = ready {
        a.end();
        return Err(e.context("agy acp did not initialize"));
    }
    a.turns.fetch_add(1, Ordering::SeqCst);
    *current = Some(a.clone());
    Ok(a)
}

/// The agent whose turn a previous daemon left, with the turn's answer and updates from where that
/// one had come to.
async fn rejoin(
    ctx: &TurnCtx<'_>,
    left: &Left,
) -> Result<(Arc<Agent>, oneshot::Receiver<Answer>, mpsc::UnboundedReceiver<Update>)> {
    let link = holder::connect(&left.holder, left.after).await.context("the turn's engine is gone")?;
    let (a, out) = Agent::new(left.holder.clone(), left.started_with.clone(), &link);
    let saved = std::fs::read_to_string(state_file(ctx)).ok().and_then(|t| parse_json(&t)).unwrap_or_default();
    let setup = str_at(&saved, "/setup").unwrap_or_default().to_string();
    *a.open.lock().unwrap_or_else(PoisonError::into_inner) =
        Some(Open { session: left.session.clone(), setup, model: left.count.as_ref().and_then(|c| c.model.clone()) });
    let (answer_tx, answer) = oneshot::channel();
    a.answers.lock().unwrap_or_else(PoisonError::into_inner).insert(left.prompt, answer_tx);
    let updates = a.updates(&left.session);
    a.read.store(left.after, Ordering::SeqCst);
    a.turns.fetch_add(1, Ordering::SeqCst);
    // (all is in place for what waits there)
    a.follow(link, out);
    Ok((a, answer, updates))
}

/// Whether the turn a daemon left can be followed on: its agent is there and was given its prompt.
pub async fn goes_on(left: &Value) -> bool {
    let Ok(left) = Left::deserialize(left) else { return false };
    holder::asked(&left.holder).await.is_some_and(|asked| asked >= left.prompt)
}

/// Ends the agents a previous daemon left with no turn to follow on.
pub fn end_left(home: &Path, followed: &[(String, Value)]) {
    let followed: Vec<Left> = followed.iter().filter_map(|(_, state)| Left::deserialize(state).ok()).collect();
    for file in holder::all(home).into_iter().filter(|f| !followed.iter().any(|l| l.holder == *f)) {
        tokio::spawn(async move { holder::end(&file).await });
    }
}

impl Agent {
    fn new(holder: PathBuf, started_with: String, link: &holder::Link) -> (Arc<Self>, mpsc::UnboundedReceiver<Out>) {
        let (out, rx) = mpsc::unbounded_channel();
        let a = Arc::new(Self {
            out,
            holder,
            next: AtomicI64::new(link.asked + 1),
            read: AtomicI64::new(0),
            answers: Mutex::default(),
            sessions: Mutex::default(),
            open: Mutex::default(),
            started_with,
            turns: AtomicUsize::new(0),
            alive: AtomicBool::new(true),
        });
        (a, rx)
    }

    fn follow(self: &Arc<Self>, link: holder::Link, out: mpsc::UnboundedReceiver<Out>) {
        let a = self.clone();
        tokio::spawn(async move {
            link.follow(out, |n, line| {
                if let Some(v) = parse_json(line) {
                    a.dispatch(n, v);
                }
                a.read.fetch_max(n, Ordering::SeqCst);
            })
            .await;
            a.alive.store(false, Ordering::SeqCst);
            a.answers.lock().unwrap_or_else(PoisonError::into_inner).clear();
            a.sessions.lock().unwrap_or_else(PoisonError::into_inner).clear();
        });
    }

    fn end(&self) {
        self.alive.store(false, Ordering::SeqCst);
        let _ = self.out.send(Out::End);
    }

    /// What comes about a session from now on.
    fn updates(&self, session: &str) -> mpsc::UnboundedReceiver<Update> {
        let (tx, rx) = mpsc::unbounded_channel();
        self.sessions.lock().unwrap_or_else(PoisonError::into_inner).insert(session.to_string(), tx);
        rx
    }

    fn dispatch(&self, n: i64, v: Value) {
        let id = v.get("id").and_then(Value::as_i64);
        match (id, v.get("method").and_then(Value::as_str)) {
            (Some(id), None) => {
                if let Some(tx) = self.answers.lock().unwrap_or_else(PoisonError::into_inner).remove(&id) {
                    let r = match v.get("error") {
                        Some(e) => Err(str_at(e, "/message").unwrap_or("error").to_string()),
                        None => Ok(v.get("result").cloned().unwrap_or(Value::Null)),
                    };
                    let _ = tx.send(r);
                }
            }
            // the agent asks something: allow tool calls (members have full access everywhere);
            // nothing else is offered to it (no client file system or terminal)
            (Some(id), Some(method)) => {
                let answer = if method == "session/request_permission" {
                    let option = v
                        .pointer("/params/options")
                        .and_then(Value::as_array)
                        .and_then(|o| {
                            o.iter()
                                .find(|x| str_at(x, "/kind").is_some_and(|k| k.starts_with("allow")))
                                .or_else(|| o.first())
                        })
                        .and_then(|x| str_at(x, "/optionId"))
                        .unwrap_or("allow")
                        .to_string();
                    json!({ "jsonrpc": "2.0", "id": id, "result": { "outcome": { "outcome": "selected", "optionId": option } } })
                } else {
                    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32601, "message": format!("quattro does not answer {method}") } })
                };
                let _ = self.out.send(Out::Line(answer.to_string()));
            }
            (None, Some(_)) => {
                if let Some(s) = v.pointer("/params/sessionId").and_then(Value::as_str)
                    && let Some(tx) = self.sessions.lock().unwrap_or_else(PoisonError::into_inner).get(s)
                {
                    let _ = tx.send((n, v));
                }
            }
            (None, None) => {}
        }
    }

    /// Sends a request; the answer arrives on the returned receiver.
    fn request(&self, method: &str, params: Value) -> Result<oneshot::Receiver<Answer>> {
        self.request_as(self.next.fetch_add(1, Ordering::SeqCst), method, params)
    }

    fn request_as(&self, id: i64, method: &str, params: Value) -> Result<oneshot::Receiver<Answer>> {
        let (tx, rx) = oneshot::channel();
        self.answers.lock().unwrap_or_else(PoisonError::into_inner).insert(id, tx);
        self.out
            .send(Out::Line(json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }).to_string()))
            .map_err(|_| anyhow!("agy acp is not running"))?;
        Ok(rx)
    }

    async fn call(&self, method: &str, params: Value, wait: Duration) -> Result<Value> {
        let rx = self.request(method, params)?;
        match tokio::time::timeout(wait, rx).await {
            Ok(Ok(Ok(v))) => Ok(v),
            Ok(Ok(Err(e))) => Err(anyhow!("agy {method}: {e}")),
            Ok(Err(_)) => Err(anyhow!("agy acp stopped while answering {method}")),
            Err(_) => Err(anyhow!("agy acp did not answer {method}")),
        }
    }

    fn cancel(&self, session: &str) {
        let cancel = json!({ "jsonrpc": "2.0", "method": "session/cancel", "params": { "sessionId": session } });
        let _ = self.out.send(Out::Line(cancel.to_string()));
    }
}

/// The model id to use: agy names a model's effort in its id (`gemini-4-neon-high`).
fn model_id(model: Option<&str>, effort: Option<&str>, current: Option<&str>) -> Option<String> {
    const LEVELS: [&str; 5] = ["-low", "-medium", "-high", "-xhigh", "-max"];
    let base = |m: &str| LEVELS.iter().find_map(|l| m.strip_suffix(l)).unwrap_or(m).to_string();
    match (model, effort) {
        (Some(m), Some(e)) => Some(format!("{}-{e}", base(m))),
        (Some(m), None) => Some(m.to_string()),
        (None, Some(e)) => current.map(|c| format!("{}-{e}", base(c))),
        (None, None) => None,
    }
}

fn member_dir(ctx: &TurnCtx) -> PathBuf {
    ctx.home.join("members").join(ctx.member.id.to_string())
}

fn state_file(ctx: &TurnCtx) -> PathBuf {
    member_dir(ctx).join("agy.json")
}

fn setup_of(ctx: &TurnCtx) -> String {
    hash(&[ctx.system, ctx.member.model.as_deref().unwrap_or(""), ctx.member.effort.as_deref().unwrap_or("")])
}

fn save_state(ctx: &TurnCtx, session: &str) -> Result<()> {
    let file = state_file(ctx);
    std::fs::create_dir_all(file.parent().unwrap_or(ctx.home))?;
    std::fs::write(file, json!({ "session": session, "setup": setup_of(ctx) }).to_string())?;
    Ok(())
}

/// A copy of a session as it is now, for the member. (Its process then loads it like any session of
/// its own, with the member's rules.)
pub async fn fork(ctx: &TurnCtx<'_>, from: &crate::work::fork::Source) -> Result<String> {
    let a = agent(ctx).await?;
    let cwd = ctx.cwd.to_string_lossy().into_owned();
    let copied =
        a.call("session/fork", json!({ "sessionId": from.session, "cwd": cwd, "mcpServers": [] }), ANSWER).await;
    a.turns.fetch_sub(1, Ordering::SeqCst);
    let id = str_at(&copied?, "/sessionId").context("session/fork returned no session id")?.to_string();
    save_state(ctx, &id)?;
    Ok(id)
}

/// The member's session in its process: its own, loaded if the process has not opened it with the
/// member's present setup (a session takes new rules as it is loaded), else a new one.
async fn session(a: &Agent, ctx: &TurnCtx<'_>) -> Result<Open> {
    let setup = setup_of(ctx);
    let saved = std::fs::read_to_string(state_file(ctx)).ok().and_then(|t| parse_json(&t));
    let mine = ctx.session.filter(|s| saved.as_ref().is_some_and(|v| str_at(v, "/session") == Some(*s)));
    let open = a.open.lock().unwrap_or_else(PoisonError::into_inner).clone();
    let cwd = ctx.cwd.to_string_lossy().into_owned();
    let meta = json!({ "antigravity": { "systemPrompt": { "append": ctx.system } } });
    let (id, model) = match (mine, open) {
        (Some(s), Some(o)) if o.session == s && o.setup == setup => (o.session, o.model),
        (Some(s), _) => {
            match a
                .call("session/load", json!({ "sessionId": s, "cwd": cwd, "mcpServers": [], "_meta": meta }), ANSWER)
                .await
            {
                Ok(r) => {
                    log(ctx.log, "--- agy: loaded the member's session ---");
                    // (loaded, it is on the default model again)
                    (s.to_string(), choose_model(a, ctx, s, &r).await?)
                }
                Err(e) => {
                    log(ctx.log, &format!("--- agy: could not load the session ({e:#}); a new one ---"));
                    new_session(a, ctx, &cwd, &meta).await?
                }
            }
        }
        (None, _) => new_session(a, ctx, &cwd, &meta).await?,
    };
    let open = Open { session: id, setup, model };
    *a.open.lock().unwrap_or_else(PoisonError::into_inner) = Some(open.clone());
    save_state(ctx, &open.session)?;
    Ok(open)
}

async fn new_session(a: &Agent, ctx: &TurnCtx<'_>, cwd: &str, meta: &Value) -> Result<(String, Option<String>)> {
    let r = a.call("session/new", json!({ "cwd": cwd, "mcpServers": [], "_meta": meta }), ANSWER).await?;
    let id = str_at(&r, "/sessionId").context("session/new returned no session id")?.to_string();
    let model = choose_model(a, ctx, &id, &r).await?;
    log(ctx.log, "--- agy: a new session ---");
    Ok((id, model))
}

/// Sets the member's model in a session just opened (`opened`: what `session/new` or `session/load` gave).
/// The model it is on then.
async fn choose_model(a: &Agent, ctx: &TurnCtx<'_>, id: &str, opened: &Value) -> Result<Option<String>> {
    let current = str_at(opened, "/models/currentModelId");
    if let Some(m) = model_id(ctx.member.model.as_deref(), ctx.member.effort.as_deref(), current) {
        a.call("session/set_model", json!({ "sessionId": id, "modelId": m }), ANSWER)
            .await
            .with_context(|| format!("choosing the model {m}"))?;
        log(ctx.log, &format!("--- agy: on {m} ---"));
        return Ok(Some(m));
    }
    Ok(current.map(String::from))
}

/// Runs the member's turn in its session.
pub async fn run_turn(mut ctx: TurnCtx<'_>) -> Result<Outcome> {
    if let Some(left) = ctx.adopt {
        let mut left = Left::deserialize(left).context("what the previous daemon left of the turn")?;
        if left.count.is_none() {
            left.count = Count::logged(ctx.log).ok();
        }
        let slot = agent_slot(ctx.member.id);
        let mut current = slot.lock().await;
        let (a, answer, updates) = rejoin(&ctx, &left).await?;
        *current = Some(a.clone());
        drop(current);
        log(ctx.log, "--- agy: followed on by another daemon ---");
        return finish(&a, &mut ctx, Turn::new(left), answer, updates).await;
    }
    let a = agent(&ctx).await?;
    let begun = begin(&a, &mut ctx).await;
    match begun {
        Ok((turn, answer, updates)) => finish(&a, &mut ctx, turn, answer, updates).await,
        Err(e) => {
            a.turns.fetch_sub(1, Ordering::SeqCst);
            Err(e)
        }
    }
}

type Begun = (Turn, oneshot::Receiver<Answer>, mpsc::UnboundedReceiver<Update>);

/// Gives the member's session the turn's message.
async fn begin(a: &Agent, ctx: &mut TurnCtx<'_>) -> Result<Begun> {
    let Open { session, model, .. } = session(a, ctx).await?;
    std::fs::write(ctx.run_dir.join("prompt.md"), ctx.prompt)?;
    let updates = a.updates(&session);
    let mut turn = Turn::new(Left {
        holder: a.holder.clone(),
        started_with: a.started_with.clone(),
        session,
        // (the turn before is settled: nobody asks for it again)
        after: a.read.load(Ordering::SeqCst),
        count: Some(Count::on(model)),
        ..Default::default()
    });
    let answer = turn.prompt(a, ctx, ctx.prompt)?;
    (ctx.started)(&turn.left.session);
    Ok((turn, answer, updates))
}

async fn finish(
    a: &Agent,
    ctx: &mut TurnCtx<'_>,
    mut turn: Turn,
    answer: oneshot::Receiver<Answer>,
    mut updates: mpsc::UnboundedReceiver<Update>,
) -> Result<Outcome> {
    let out = turn.follow(a, ctx, answer, &mut updates).await;
    a.sessions.lock().unwrap_or_else(PoisonError::into_inner).remove(&turn.left.session);
    a.turns.fetch_sub(1, Ordering::SeqCst);
    let mut out = out?;
    out.session = Some(turn.left.session);
    Ok(out)
}

/// A turn as far as it has come, and what the agent shows now: the text it is writing (since its
/// last step), or thinking.
struct Turn {
    left: Left,
    text: String,
    /// The line its text began with.
    began: i64,
    message: Option<String>,
    text_shown: Option<(tokio::time::Instant, String)>,
    thinking: bool,
    /// The fullest the context was since the newest prompt, or since the summary after it.
    peak: i64,
    /// It summarised in the middle of its work: what the member kept is due (crate::work::kept).
    shortened: bool,
}

impl Turn {
    fn new(left: Left) -> Self {
        // the agent has the prompt: it works on it until its first step shows
        Self {
            left,
            text: String::new(),
            began: 0,
            message: None,
            text_shown: None,
            thinking: true,
            peak: 0,
            shortened: false,
        }
    }

    /// Gives the agent a message: the turn is over when the newest one is answered (one before it
    /// ends when a newer one takes over). Told to the next daemon first, which sees whether it arrived.
    fn prompt(&mut self, a: &Agent, ctx: &TurnCtx<'_>, text: &str) -> Result<oneshot::Receiver<Answer>> {
        // (one just before it, with no step taken yet, may be lost with it)
        let before = self.left.given.take().map_or(String::new(), |t| t + "\n\n");
        self.left.given = Some(before + text);
        self.send(a, ctx, text)
    }

    /// The same with messages that came on the way.
    fn hand_over(&mut self, a: &Agent, ctx: &TurnCtx<'_>, mail: Vec<super::Mail>) -> Result<oneshot::Receiver<Answer>> {
        let text = mail.iter().map(|m| m.text.as_str()).collect::<Vec<_>>().join("\n\n");
        log(ctx.log, &format!("--- live input ---\n{text}"));
        self.left.on_the_way.extend(mail.into_iter().map(|m| super::Mail { text: String::new(), ..m }));
        self.prompt(a, ctx, &text)
    }

    /// The agent works on what it was given, or is done with it.
    fn taken(&mut self, ctx: &TurnCtx<'_>) {
        self.left.on_the_way.drain(..).for_each(|m| (ctx.taken)(&m));
    }

    /// Gives the agent the message it lost to a summary, once.
    fn again(&mut self, a: &Agent, ctx: &TurnCtx<'_>, text: &str) -> Result<oneshot::Receiver<Answer>> {
        log(ctx.log, "--- agy: it summarised as it took the message; given again ---");
        // (what it wrote without the message is no answer)
        self.text.clear();
        (self.thinking, self.text_shown) = (true, None);
        (ctx.activity)(Activity::thinking());
        self.send(a, ctx, text)
    }

    /// What the member kept on its task, once after each summary in the middle of its work. (It is no
    /// message that can be lost: the next summary brings it again.)
    fn kept(&mut self, a: &Agent, ctx: &TurnCtx<'_>) -> Result<Option<oneshot::Receiver<Answer>>> {
        if !std::mem::take(&mut self.shortened) {
            return Ok(None);
        }
        let Some(note) = (ctx.kept)() else { return Ok(None) };
        log(ctx.log, &format!("--- kept note ---\n{note}"));
        self.send(a, ctx, &note).map(Some)
    }

    fn send(&mut self, a: &Agent, ctx: &TurnCtx<'_>, text: &str) -> Result<oneshot::Receiver<Answer>> {
        self.peak = 0;
        self.left.prompt = a.next.fetch_add(1, Ordering::SeqCst);
        self.report(a, ctx);
        let params = json!({ "sessionId": self.left.session, "prompt": [{ "type": "text", "text": text }] });
        a.request_as(self.left.prompt, "session/prompt", params)
    }

    fn report(&self, a: &Agent, ctx: &TurnCtx<'_>) {
        (ctx.handoff)(serde_json::to_value(&self.left).unwrap_or_default());
        let _ = a.out.send(Out::Seen(self.left.after));
    }

    /// Line `n`, an update of the agent. Gives the message back that it shows to be lost.
    fn update(&mut self, a: &Agent, ctx: &TurnCtx<'_>, n: i64, v: &Value) -> Option<String> {
        log(ctx.log, &v.to_string());
        let u = &v["params"]["update"];
        // something was counted or said: another daemon goes on after it
        let mut done = false;
        let mut lost = None;
        if let Some(id) = str_at(u, "/toolCallId") {
            match str_at(u, "/status") {
                Some("completed" | "failed") => done = self.left.tools.remove(id),
                _ if str_at(u, "/sessionUpdate") == Some("tool_call") => {
                    self.left.tools.insert(id.to_string());
                }
                _ => {}
            }
        }
        match str_at(u, "/sessionUpdate") {
            Some("tool_call") => {
                let name = str_at(u, "/name").or(str_at(u, "/title")).unwrap_or("tool");
                let input = u.get("args").or(u.get("rawInput"));
                (ctx.said)(&self.text);
                (ctx.step)(edited_files(name, input));
                (ctx.activity)(Activity::tool(name, input));
                (self.thinking, self.text_shown) = (false, None);
                self.text.clear();
                (self.left.worked, done) = (true, true);
                self.left.given = None;
                self.taken(ctx);
            }
            // how full the context is, and what the turn used
            Some("usage_update") => {
                if let Some(used) = u["used"].as_i64() {
                    let count = self.left.count.get_or_insert_default();
                    count.call(n, u);
                    (ctx.usage)(count.report(), Some(ContextUse { used, size: u["size"].as_i64() }));
                    // it only grows, but for a summary
                    if used < self.peak / 10 * 9 {
                        lost = self.left.given.take();
                        self.shortened = lost.is_none();
                        self.peak = used;
                    }
                    self.peak = self.peak.max(used);
                    if lost.is_some() {
                        self.left.after = n;
                    }
                }
            }
            Some("agent_thought_chunk") if !self.thinking => {
                self.thinking = true;
                (ctx.activity)(Activity::thinking());
            }
            Some("agent_message_chunk") => {
                let id = str_at(u, "/messageId").map(String::from);
                if self.thinking || id != self.message {
                    (self.thinking, self.message) = (false, id);
                    // (what it wrote before is whole)
                    (ctx.said)(&self.text);
                    done = !self.text.is_empty();
                    self.text.clear();
                }
                if self.text.is_empty() {
                    self.began = n;
                }
                self.text.push_str(str_at(u, "/content/text").unwrap_or(""));
                let line = one_line(&self.text, 120);
                let due =
                    self.text_shown.as_ref().is_none_or(|(at, shown)| at.elapsed() >= TEXT_EVERY && *shown != line);
                if !line.is_empty() && due {
                    self.left.worked = true;
                    (ctx.activity)(Activity::text(&self.text));
                    self.text_shown = Some((tokio::time::Instant::now(), line));
                }
            }
            _ => {}
        }
        if done {
            // (text not said yet is read again from its beginning)
            self.left.after = if self.text.is_empty() { n } else { self.began - 1 };
            self.report(a, ctx);
        }
        lost
    }

    async fn follow(
        &mut self,
        a: &Agent,
        ctx: &mut TurnCtx<'_>,
        mut answer: oneshot::Receiver<Answer>,
        updates: &mut mpsc::UnboundedReceiver<Update>,
    ) -> Result<Outcome> {
        let mut out = Outcome::default();
        let mut stopping = false;
        self.report(a, ctx);
        if self.left.tools.is_empty() {
            (ctx.activity)(Activity::thinking());
        }
        let mut progress = Progress::new();
        loop {
            let incoming = async {
                match ctx.live.as_mut() {
                    Some(rx) => rx.recv().await,
                    None => std::future::pending().await,
                }
            };
            tokio::select! {
                () = ctx.stop.notified(), if !stopping => {
                    stopping = true;
                    a.cancel(&self.left.session);
                }
                // (once it is being stopped, what comes waits for the next turn)
                Some(mail) = incoming, if !stopping => {
                    progress.saw();
                    answer = self.hand_over(a, ctx, vec![mail])?;
                }
                Some((n, v)) = updates.recv() => {
                    progress.saw();
                    if let Some(text) = self.update(a, ctx, n, &v).filter(|_| !stopping) {
                        answer = self.again(a, ctx, &text)?;
                    } else if !stopping && let Some(newer) = self.kept(a, ctx)? {
                        answer = newer;
                    }
                }
                r = &mut answer => {
                    // (what came before it, all at once from a holder)
                    let mut lost = None;
                    while let Ok((n, v)) = updates.try_recv() {
                        lost = self.update(a, ctx, n, &v).or(lost);
                    }
                    if let Some(text) = lost.filter(|_| !stopping) {
                        answer = self.again(a, ctx, &text)?;
                        continue;
                    }
                    // a newer prompt may have arrived just now: it carries the turn on
                    if let Some(rx) = ctx.live.as_mut() {
                        rx.close();
                        let queued: Vec<super::Mail> = std::iter::from_fn(|| rx.try_recv().ok()).collect();
                        if !queued.is_empty() && !stopping {
                            answer = self.hand_over(a, ctx, queued)?;
                            continue;
                        }
                    }
                    if !self.text.trim().is_empty() {
                        self.left.worked = true;
                        (ctx.activity)(Activity::text(&self.text));
                    }
                    out.did_work = self.left.worked;
                    if let Ok(Ok(v)) = &r {
                        log(ctx.log, &format!("--- answer --- {v}"));
                        let count = self.left.count.get_or_insert_default();
                        count.answer(v);
                        if let Some(report) = count.report() {
                            (ctx.usage)(Some(report), None);
                        }
                    }
                    match r {
                        Ok(Ok(v)) => match str_at(&v, "/stopReason") {
                            Some("end_turn") => {
                                out.ok = true;
                                self.taken(ctx);
                            }
                            Some("cancelled") => out.stopped = true,
                            other => out.error = Some(format!("the turn ended: {}", other.unwrap_or("unknown"))),
                        },
                        Ok(Err(_)) | Err(_) if stopping || super::stop_asked(ctx.stop) => out.stopped = true,
                        Ok(Err(e)) => out.error = Some(one_line(&e, 300)),
                        Err(_) => out.error = Some("agy acp stopped during the turn".into()),
                    }
                    return Ok(out);
                }
                () = tokio::time::sleep_until(progress.deadline()) => {
                    // quiet, but a tool call still runs a command of the member: it goes on
                    if !self.left.tools.is_empty() && command_running(ctx.home, ctx.member, None).await {
                        progress.saw();
                        continue;
                    }
                    a.cancel(&self.left.session);
                    out.did_work = self.left.worked;
                    out.error = Some(Progress::error());
                    return Ok(out);
                }
            }
        }
    }
}

/// The member is idle: end its process (its session is loaded again next turn).
pub async fn park(member_id: i64) {
    let slot = agent_slot(member_id);
    let mut current = slot.lock().await;
    if current.as_ref().is_some_and(|a| a.turns.load(Ordering::SeqCst) == 0)
        && let Some(a) = current.take()
    {
        a.end();
    }
}

/// The member's conversation is over: end its process (a new session starts next time).
pub async fn forget(member_id: i64) {
    if let Some(a) = agent_slot(member_id).lock().await.take() {
        a.end();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_starting_member_does_not_block_another_members_cleanup() {
        let slot = agent_slot(-101);
        let starting = slot.lock().await;
        assert!(agent_slot(-101).try_lock().is_err());
        let other = agent_slot(-102);
        let (out, _messages) = mpsc::unbounded_channel();
        *other.lock().await = Some(Arc::new(by_hand(out)));
        tokio::time::timeout(Duration::from_secs(2), forget(-102)).await.unwrap();
        assert!(other.lock().await.is_none());
        drop(starting);
    }

    fn by_hand(out: mpsc::UnboundedSender<Out>) -> Agent {
        Agent {
            out,
            holder: PathBuf::new(),
            next: AtomicI64::new(1),
            read: AtomicI64::new(0),
            answers: Mutex::default(),
            sessions: Mutex::default(),
            open: Mutex::default(),
            started_with: String::new(),
            turns: AtomicUsize::new(1),
            alive: AtomicBool::new(true),
        }
    }

    fn chunk(kind: &str, id: &str, text: &str) -> Value {
        json!({ "sessionUpdate": kind, "messageId": id, "content": { "type": "text", "text": text } })
    }

    fn tool(id: &str) -> Value {
        json!({ "sessionUpdate": "tool_call", "toolCallId": id, "status": "pending", "name": "run_command",
            "title": "git status", "rawInput": { "CommandLine": "git status" } })
    }

    fn done(id: &str) -> Value {
        json!({ "sessionUpdate": "tool_call_update", "toolCallId": id, "status": "completed",
            "content": [{ "type": "content", "content": { "type": "text", "text": "On branch main" } }] })
    }

    fn update(u: &Value) -> Value {
        json!({ "method": "session/update", "params": { "sessionId": "s", "update": u } })
    }

    /// Updates as `agy acp` sent them (the words changed): text comes in pieces, a message of its own
    /// after a thought and for a prompt that took the turn over.
    #[tokio::test]
    async fn what_it_says_between_its_steps_is_kept() {
        let kept = crate::engine::asides::tests::replay("agy", async |mut ctx| {
            let (out, _requests) = mpsc::unbounded_channel();
            let a = by_hand(out);
            let (tx, mut rx) = mpsc::unbounded_channel();
            for (n, u) in (1..).zip([
                chunk("agent_thought_chunk", "step-1", "Where is the parser?"),
                chunk("agent_message_chunk", "step-1", "I look at the par"),
                chunk("agent_message_chunk", "step-1", "ser first.\nThen its tests."),
                json!({ "sessionUpdate": "usage_update", "used": 100, "size": 1000 }),
                tool("t1"),
                done("t1"),
                chunk("agent_message_chunk", "step-3", "Found it."),
                chunk("agent_thought_chunk", "step-4", "It drops a line."),
                chunk("agent_message_chunk", "step-4", "The last line is dropped; "),
                chunk("agent_message_chunk", "step-4", "I fix that."),
                tool("t2"),
                done("t2"),
                chunk("agent_message_chunk", "step-6", "Fixed and reported."),
                chunk("agent_message_chunk", "step-7", "One more check."),
                tool("t3"),
                done("t3"),
                chunk("agent_message_chunk", "step-9", "All is well now."),
            ]) {
                tx.send((n, update(&u))).unwrap();
            }
            let answer = async {
                tokio::time::sleep(Duration::from_millis(100)).await;
                let answers: Vec<_> = a.answers.lock().unwrap().drain().collect();
                for (_, tx) in answers {
                    tx.send(Ok(json!({ "stopReason": "end_turn" }))).unwrap();
                }
            };
            let mut turn = Turn::new(Left { session: "s".into(), ..Default::default() });
            let asked = turn.prompt(&a, &ctx, "go").unwrap();
            let (out, ()) = tokio::join!(turn.follow(&a, &mut ctx, asked, &mut rx), answer);
            assert!(out.unwrap().ok);
        })
        .await;
        assert_eq!(
            kept,
            [
                "I look at the parser first.\nThen its tests.",
                "Found it.",
                "The last line is dropped; I fix that.",
                "Fixed and reported.",
                "One more check.",
            ]
        );
    }

    /// As agy 1.6.4 sent it: it summarises as it takes a message, and the model, which sees the summary
    /// alone, asks what is wanted.
    #[tokio::test]
    async fn a_message_lost_to_a_summary_is_given_again_once() {
        let size = |used: i64| update(&json!({ "sessionUpdate": "usage_update", "used": used, "size": 1_000_000 }));
        let kept = crate::engine::asides::tests::replay("agy", async |mut ctx| {
            let (out, mut requests) = mpsc::unbounded_channel();
            let a = by_hand(out);
            let (tx, mut rx) = mpsc::unbounded_channel();
            let agent = async {
                let mut given = vec![];
                let mut lines = 1..;
                let mut say = |v: Value| tx.send((lines.next().unwrap(), v)).unwrap();
                while given.len() < 2 {
                    let Out::Line(l) = requests.recv().await.unwrap() else { continue };
                    let r = parse_json(&l).unwrap();
                    given.push(str_at(&r, "/params/prompt/0/text").unwrap().to_string());
                    say(size(if given.len() == 1 { 59_747 } else { 35_920 }));
                    if given.len() == 1 {
                        say(update(&chunk("agent_message_chunk", "step-1", "What do you want me to do?")));
                        say(size(27_144));
                    } else {
                        say(update(&chunk("agent_message_chunk", "step-2", "I look.")));
                        say(update(&tool("t1")));
                        say(update(&done("t1")));
                        // a summary in the middle of its work: that has the message in it
                        say(size(60_000));
                        say(size(27_000));
                    }
                    let answer = a.answers.lock().unwrap().remove(&r["id"].as_i64().unwrap()).unwrap();
                    answer.send(Ok(json!({ "stopReason": "end_turn" }))).unwrap();
                }
                given
            };
            let mut turn = Turn::new(Left { session: "s".into(), ..Default::default() });
            let asked = turn.prompt(&a, &ctx, "go").unwrap();
            let (out, given) = tokio::join!(turn.follow(&a, &mut ctx, asked, &mut rx), agent);
            assert!(out.unwrap().ok);
            assert_eq!(given, ["go", "go"]);
            while let Ok(o) = requests.try_recv() {
                assert!(!matches!(o, Out::Line(_)), "given a third time");
            }
        })
        .await;
        assert_eq!(kept, ["I look."]);
    }

    /// A summary in the middle of its work: the member gets what it kept, once for each.
    #[tokio::test]
    async fn a_kept_note_follows_a_summary() {
        let size = |used: i64| update(&json!({ "sessionUpdate": "usage_update", "used": used, "size": 1_000_000 }));
        crate::engine::asides::tests::replay("agy", async |ctx| {
            let (out, mut requests) = mpsc::unbounded_channel();
            let a = by_hand(out);
            let (tx, mut rx) = mpsc::unbounded_channel();
            let mut ctx = TurnCtx { kept: &|| Some("next: the list".into()), ..ctx };
            let agent = async {
                let mut given = vec![];
                let mut lines = 1..;
                let mut say = |v: Value| tx.send((lines.next().unwrap(), v)).unwrap();
                while given.len() < 3 {
                    let Out::Line(l) = requests.recv().await.unwrap() else { continue };
                    let r = parse_json(&l).unwrap();
                    given.push(str_at(&r, "/params/prompt/0/text").unwrap().to_string());
                    if given.len() < 3 {
                        let t = format!("t{}", given.len());
                        say(update(&tool(&t)));
                        say(update(&done(&t)));
                        [150_000, 36_000, 37_000].map(size).into_iter().for_each(&mut say);
                    } else {
                        say(size(40_000));
                        let answer = a.answers.lock().unwrap().remove(&r["id"].as_i64().unwrap()).unwrap();
                        answer.send(Ok(json!({ "stopReason": "end_turn" }))).unwrap();
                    }
                }
                given
            };
            let mut turn = Turn::new(Left { session: "s".into(), ..Default::default() });
            let asked = turn.prompt(&a, &ctx, "go").unwrap();
            let both = async { tokio::join!(turn.follow(&a, &mut ctx, asked, &mut rx), agent) };
            let (out, given) = tokio::time::timeout(Duration::from_secs(5), both).await.unwrap();
            assert!(out.unwrap().ok);
            assert_eq!(given, ["go", "next: the list", "next: the list"]);
            while let Ok(o) = requests.try_recv() {
                assert!(!matches!(o, Out::Line(_)), "given without a summary");
            }
        })
        .await;
    }

    /// A new session is the member's once it has the message, while the turn still runs.
    #[tokio::test]
    async fn a_new_session_is_reported_with_its_first_prompt() {
        crate::engine::asides::tests::replay("agy", async |ctx| {
            let (out, mut requests) = mpsc::unbounded_channel();
            let a = by_hand(out);
            let reported = Mutex::new(vec![]);
            let started = |id: &str| {
                let state = std::fs::read_to_string(ctx.home.join("members/1/agy.json")).unwrap();
                assert_eq!(
                    str_at(&parse_json(&state).unwrap(), "/session"),
                    Some(id),
                    "else a retry would not take it"
                );
                reported.lock().unwrap().push(id.to_string());
            };
            assert_eq!(ctx.member.id, 1);
            let mut turn_ctx = TurnCtx { started: &started, ..ctx };
            let agent = async {
                let mut next = async || {
                    let r = loop {
                        if let Out::Line(l) = requests.recv().await.unwrap() {
                            break parse_json(&l).unwrap();
                        }
                    };
                    let tx = a.answers.lock().unwrap().remove(&r["id"].as_i64().unwrap()).unwrap();
                    (str_at(&r, "/method").unwrap().to_string(), tx)
                };
                let (method, tx) = next().await;
                assert_eq!((method.as_str(), reported.lock().unwrap().len()), ("session/new", 0));
                tx.send(Ok(json!({ "sessionId": "s" }))).unwrap();
                let (method, tx) = next().await;
                assert_eq!(method, "session/prompt");
                tokio::time::sleep(Duration::from_millis(100)).await;
                assert_eq!(*reported.lock().unwrap(), ["s"], "at once, not at the turn's end");
                tx.send(Ok(json!({ "stopReason": "end_turn" }))).unwrap();
            };
            let turn = async {
                let (turn, answer, updates) = begin(&a, &mut turn_ctx).await.unwrap();
                finish(&a, &mut turn_ctx, turn, answer, updates).await
            };
            let (out, ()) = tokio::join!(turn, agent);
            assert_eq!(out.unwrap().session.as_deref(), Some("s"));
        })
        .await;
    }

    /// A message that comes while the turn is being stopped is no new prompt: it waits.
    #[tokio::test]
    async fn a_turn_being_stopped_takes_no_message() {
        crate::engine::asides::tests::replay("agy", async |ctx| {
            let (out, mut requests) = mpsc::unbounded_channel();
            let a = by_hand(out);
            let (say, mut live) = mpsc::unbounded_channel();
            let (_updates, mut updates) = mpsc::unbounded_channel();
            let stop = tokio::sync::Notify::new();
            let mut ctx = TurnCtx { live: Some(&mut live), stop: &stop, ..ctx };
            let mut turn = Turn::new(Left { session: "s".into(), ..Default::default() });
            let asked = turn.prompt(&a, &ctx, "go").unwrap();
            stop.notify_one();
            let agent = async {
                tokio::time::sleep(Duration::from_millis(50)).await;
                say.send("one more".into()).unwrap();
                tokio::time::sleep(Duration::from_millis(50)).await;
                let answers: Vec<_> = a.answers.lock().unwrap().drain().collect();
                assert_eq!(answers.len(), 1, "prompted while being stopped");
                for (_, tx) in answers {
                    tx.send(Ok(json!({ "stopReason": "cancelled" }))).unwrap();
                }
            };
            let both = async { tokio::join!(turn.follow(&a, &mut ctx, asked, &mut updates), agent) };
            let (out, ()) = tokio::time::timeout(Duration::from_secs(5), both).await.unwrap();
            assert!(out.unwrap().stopped);
            let lines = std::iter::from_fn(|| requests.try_recv().ok());
            let prompts = lines.filter(|o| matches!(o, Out::Line(l) if l.contains("session/prompt"))).count();
            assert_eq!(prompts, 1);
        })
        .await;
    }

    /// A message is taken with the agent's first step on it, or with the turn's good end; what the
    /// next daemon must still know of until then is in the handoff.
    #[tokio::test]
    async fn a_message_is_taken_when_the_agent_works_on_it() {
        crate::engine::asides::tests::replay("agy", async |ctx| {
            let (out, _requests) = mpsc::unbounded_channel();
            let a = by_hand(out);
            let (say, mut live) = mpsc::unbounded_channel();
            let (tx, mut updates) = mpsc::unbounded_channel();
            let (taken, left) = (Mutex::new(vec![]), Mutex::new(Value::Null));
            let took = |m: &super::super::Mail| taken.lock().unwrap().extend(m.ids.clone());
            let keep = |state: Value| *left.lock().unwrap() = state;
            let mail = |id: i64| super::super::Mail { text: format!("message {id}"), ids: vec![id], upto: id };
            let mut ctx = TurnCtx { live: Some(&mut live), taken: &took, handoff: &keep, ..ctx };
            let mut turn = Turn::new(Left { session: "s".into(), ..Default::default() });
            let asked = turn.prompt(&a, &ctx, "go").unwrap();
            let pause = || tokio::time::sleep(Duration::from_millis(50));
            let agent = async {
                say.send(mail(1)).unwrap();
                pause().await;
                assert!(taken.lock().unwrap().is_empty());
                assert_eq!(super::super::carries(&left.lock().unwrap()), [1]);
                tx.send((1, update(&tool("t1")))).unwrap();
                tx.send((2, update(&done("t1")))).unwrap();
                pause().await;
                assert_eq!(*taken.lock().unwrap(), [1]);
                assert!(super::super::carries(&left.lock().unwrap()).is_empty());
                say.send(mail(2)).unwrap();
                pause().await;
                assert_eq!(*taken.lock().unwrap(), [1]);
                let last = a.answers.lock().unwrap().drain().max_by_key(|(id, _)| *id).unwrap().1;
                last.send(Ok(json!({ "stopReason": "end_turn" }))).unwrap();
            };
            let both = async { tokio::join!(turn.follow(&a, &mut ctx, asked, &mut updates), agent) };
            let (out, ()) = tokio::time::timeout(Duration::from_secs(5), both).await.unwrap();
            assert!(out.unwrap().ok);
            assert_eq!(*taken.lock().unwrap(), [1, 2], "each once");
        })
        .await;
    }

    /// A daemon goes in the middle of a turn, the engine works on, and the next daemon follows it from
    /// there: every step counted once, every word whole and said once, and what it asked meanwhile
    /// is answered.
    #[tokio::test]
    async fn another_daemon_follows_the_turn_on() {
        let dir = tempfile::tempdir().unwrap();
        let (mut engine, file, _holder) = holder::tests::held(dir.path()).await;
        let (left, steps) = (Mutex::new(Value::Null), AtomicUsize::new(0));
        let keep = |state: Value| *left.lock().unwrap() = state;
        let step = |_| {
            steps.fetch_add(1, Ordering::SeqCst);
        };
        let used = Mutex::new(0);
        let usage = |r: Option<crate::model::TokenReport<'_>>, _| *used.lock().unwrap() = r.unwrap().total.total();
        let call = |used: i64, total: i64| {
            json!({ "sessionUpdate": "usage_update", "used": used, "size": 1000,
                "_meta": { "antigravity": { "turnUsage": { "inputTokens": total } } } })
        };

        let said = crate::engine::asides::tests::replay("agy", async |ctx| {
            let mut ctx = TurnCtx { handoff: &keep, step: &step, usage: &usage, ..ctx };
            let link = holder::connect(&file, 0).await.unwrap();
            let (a, out) = Agent::new(file.clone(), "as before".into(), &link);
            a.follow(link, out);
            let turn = async {
                let (turn, answer, updates) = begin(&a, &mut ctx).await.unwrap();
                finish(&a, &mut ctx, turn, answer, updates).await
            };
            let works = async {
                assert_eq!(engine.hears().await["method"], "session/new");
                engine.say(json!({ "id": 1, "result": { "sessionId": "s" } })).await;
                assert_eq!(engine.hears().await["method"], "session/prompt");
                for u in [
                    chunk("agent_message_chunk", "step-1", "I look."),
                    call(100, 100),
                    tool("t1"),
                    done("t1"),
                    chunk("agent_message_chunk", "step-2", "Found "),
                    call(120, 220),
                ] {
                    engine.say(update(&u)).await;
                }
                while a.read.load(Ordering::SeqCst) < 7 {
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            };
            tokio::select! { _ = turn => panic!("it is not over"), () = works => {} }
        })
        .await;
        assert_eq!((said.as_slice(), steps.load(Ordering::SeqCst)), (["I look.".to_string()].as_slice(), 1));
        assert_eq!(*used.lock().unwrap(), 220);

        engine.say(update(&chunk("agent_message_chunk", "step-2", "it."))).await;
        engine.say(update(&tool("t2"))).await;
        let options = json!([{ "optionId": "yes", "kind": "allow_once" }]);
        engine.say(json!({ "id": 0, "method": "session/request_permission", "params": { "options": options } })).await;

        let left = left.lock().unwrap().clone();
        assert!(goes_on(&left).await);
        let said = crate::engine::asides::tests::replay("agy", async |ctx| {
            let mut ctx = TurnCtx { step: &step, usage: &usage, adopt: Some(&left), ..ctx };
            let from = Left::deserialize(&left).unwrap();
            let (a, answer, updates) = rejoin(&ctx, &from).await.unwrap();
            let works = async {
                assert_eq!(engine.hears().await["result"]["outcome"]["optionId"], "yes");
                engine.say(update(&done("t2"))).await;
                engine.say(update(&chunk("agent_message_chunk", "step-3", "All is well."))).await;
                engine.say(update(&call(130, 350))).await;
                let usage = json!({ "inputTokens": 350 });
                engine.say(json!({ "id": 2, "result": { "stopReason": "end_turn", "usage": usage } })).await;
            };
            let (out, ()) = tokio::join!(finish(&a, &mut ctx, Turn::new(from), answer, updates), works);
            let out = out.unwrap();
            assert_eq!((out.ok, out.did_work, out.session.as_deref()), (true, true, Some("s")));
            assert!(a.next.load(Ordering::SeqCst) > 2, "its next request is a new one");
        })
        .await;
        assert_eq!((said.as_slice(), steps.load(Ordering::SeqCst)), (["Found it.".to_string()].as_slice(), 2));
        assert_eq!(*used.lock().unwrap(), 350, "every call once");
        assert!(!goes_on(&json!({ "holder": dir.path().join("gone.json"), "prompt": 2 })).await);
    }

    #[test]
    fn a_process_is_told_when_to_summarise() {
        let told = |memory| quattro_env(&[], memory).into_iter().find(|(k, _)| k == COMPACT).map(|(_, v)| v);
        assert_eq!((told(Some(150_000)).as_deref(), told(None)), (Some("150000"), None));
    }

    #[test]
    fn model_ids_carry_the_effort() {
        assert_eq!(model_id(Some("gemini-4-neon"), Some("low"), None).as_deref(), Some("gemini-4-neon-low"));
        assert_eq!(model_id(Some("gemini-4-neon-high"), Some("low"), None).as_deref(), Some("gemini-4-neon-low"));
        assert_eq!(model_id(Some("gemini-4-carbon-medium"), None, None).as_deref(), Some("gemini-4-carbon-medium"));
        assert_eq!(model_id(None, Some("xhigh"), Some("gemini-4-neon-high")).as_deref(), Some("gemini-4-neon-xhigh"));
        assert_eq!(model_id(None, None, Some("gemini-4-neon-high")), None);
    }
}
