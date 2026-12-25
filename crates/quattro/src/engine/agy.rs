//! Antigravity members run on `agy acp` (the Agent Client Protocol, JSON-RPC over stdio), the
//! official binary's long-lived mode: one process per member (its environment says who the
//! member is) holding one session while the member's setup is unchanged. A turn is a
//! `session/prompt`, answered when the turn ends; a message that arrives meanwhile is another
//! prompt, which the running turn takes over (observed with agy 1.5.25: the first prompt ends at
//! once and the new one carries on with both). Quattro never touches agy's credentials.

use std::collections::HashMap;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use anyhow::{Context, Result, anyhow};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::sync::{mpsc, oneshot};

use super::{Activity, Outcome, Progress, TurnCtx, command_running, edited_files, log, one_line, parse_json, str_at};
use crate::model::{ContextUse, Usage};

/// How long setup requests (initialize, session/new, …) may take.
const ANSWER: Duration = Duration::from_secs(90);
/// The text the agent is writing is reported at most this often.
const TEXT_EVERY: Duration = Duration::from_secs(2);

/// One member's `agy acp` process.
struct Agent {
    out: mpsc::UnboundedSender<String>,
    next: AtomicI64,
    answers: Mutex<HashMap<i64, oneshot::Sender<Result<Value, String>>>>,
    /// session id -> the turn following it
    sessions: Mutex<HashMap<String, mpsc::UnboundedSender<Value>>>,
    /// the session this process has open, and the setup it was opened with
    open: Mutex<Option<(String, String)>>,
    /// what the process was started with (folder, environment): a change needs a new process
    started_with: String,
    /// turns on this process (counted while the process map is held, so parking cannot race one)
    turns: AtomicUsize,
    alive: AtomicBool,
}

fn agents() -> &'static tokio::sync::Mutex<HashMap<i64, Arc<Agent>>> {
    static AGENTS: OnceLock<tokio::sync::Mutex<HashMap<i64, Arc<Agent>>>> = OnceLock::new();
    AGENTS.get_or_init(|| tokio::sync::Mutex::new(HashMap::new()))
}

fn hash(parts: &[&str]) -> String {
    let mut h = Sha256::new();
    for p in parts {
        h.update(p.as_bytes());
        h.update([0]);
    }
    h.finalize().iter().map(|b| format!("{b:02x}")).collect()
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
    env.push(("AGY_CLI_DISABLE_AUTO_UPDATE".into(), "true".into()));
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
    let mut all = agents().lock().await;
    if let Some(a) =
        // (a reload starts a new process: one that runs reads its MCP servers only now and then)
        all
            .get(&ctx.member.id)
            .filter(|a| a.alive.load(Ordering::SeqCst) && a.started_with == started_with && !ctx.reload)
    {
        a.turns.fetch_add(1, Ordering::SeqCst);
        return Ok(a.clone());
    }
    if let Some(old) = all.remove(&ctx.member.id) {
        old.alive.store(false, Ordering::SeqCst);
        let _ = old.out.send(String::new()); // its writer ends; the process exits on EOF
    }
    let mut cmd = launch.command("agy", agent_args(launch.engine_args())).await;
    cmd.current_dir(ctx.cwd)
        .envs(env)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    let mut child = cmd.spawn().context("starting agy acp (is Antigravity installed and on PATH?)")?;
    let mut stdin = child.stdin.take().context("no stdin")?;
    let stdout = child.stdout.take().context("no stdout")?;
    let (tx, mut rx) = mpsc::unbounded_channel::<String>();
    let a = Arc::new(Agent {
        out: tx,
        next: AtomicI64::new(1),
        answers: Mutex::new(HashMap::new()),
        sessions: Mutex::new(HashMap::new()),
        open: Mutex::new(None),
        started_with,
        turns: AtomicUsize::new(0),
        alive: AtomicBool::new(true),
    });
    tokio::spawn(async move {
        // an empty line asks the writer to end (stdin closes, the process exits)
        while let Some(line) = rx.recv().await {
            if line.is_empty()
                || stdin.write_all(line.as_bytes()).await.is_err()
                || stdin.write_all(b"\n").await.is_err()
            {
                break;
            }
        }
    });
    let reader = a.clone();
    tokio::spawn(async move {
        let mut lines = BufReader::new(stdout).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            if let Some(v) = parse_json(&line) {
                reader.dispatch(v);
            }
        }
        reader.alive.store(false, Ordering::SeqCst);
        reader.answers.lock().unwrap_or_else(|e| e.into_inner()).clear();
        reader.sessions.lock().unwrap_or_else(|e| e.into_inner()).clear();
        let _ = child.wait().await;
    });
    a.call("initialize", json!({ "protocolVersion": 1, "clientCapabilities": {} }), ANSWER)
        .await
        .context("agy acp did not initialize")?;
    a.turns.fetch_add(1, Ordering::SeqCst);
    all.insert(ctx.member.id, a.clone());
    Ok(a)
}

impl Agent {
    fn dispatch(&self, v: Value) {
        let id = v.get("id").and_then(Value::as_i64);
        match (id, v.get("method").and_then(Value::as_str)) {
            (Some(id), None) => {
                if let Some(tx) = self.answers.lock().unwrap_or_else(|e| e.into_inner()).remove(&id) {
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
                let _ = self.out.send(answer.to_string());
            }
            (None, Some(_)) => {
                if let Some(s) = v.pointer("/params/sessionId").and_then(Value::as_str)
                    && let Some(tx) = self.sessions.lock().unwrap_or_else(|e| e.into_inner()).get(s)
                {
                    let _ = tx.send(v);
                }
            }
            (None, None) => {}
        }
    }

    /// Sends a request; the answer arrives on the returned receiver.
    fn request(&self, method: &str, params: Value) -> Result<oneshot::Receiver<Result<Value, String>>> {
        let id = self.next.fetch_add(1, Ordering::SeqCst);
        let (tx, rx) = oneshot::channel();
        self.answers.lock().unwrap_or_else(|e| e.into_inner()).insert(id, tx);
        self.out
            .send(json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }).to_string())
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

    fn notify(&self, method: &str, params: Value) {
        let _ = self.out.send(json!({ "jsonrpc": "2.0", "method": method, "params": params }).to_string());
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

fn state_file(ctx: &TurnCtx) -> PathBuf {
    ctx.home.join("members").join(ctx.member.id.to_string()).join("agy.json")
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
pub async fn fork(ctx: &TurnCtx<'_>, from: &crate::fork::Source) -> Result<String> {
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
async fn session(a: &Agent, ctx: &TurnCtx<'_>) -> Result<String> {
    let setup = setup_of(ctx);
    let saved = std::fs::read_to_string(state_file(ctx)).ok().and_then(|t| parse_json(&t));
    let mine = ctx.session.filter(|s| saved.as_ref().is_some_and(|v| str_at(v, "/session") == Some(*s)));
    let open = a.open.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let cwd = ctx.cwd.to_string_lossy().into_owned();
    let meta = json!({ "antigravity": { "systemPrompt": { "append": ctx.system } } });
    let id = match (mine, open) {
        (Some(s), Some((o, with))) if o == s && with == setup => s.to_string(),
        (Some(s), _) => {
            match a
                .call("session/load", json!({ "sessionId": s, "cwd": cwd, "mcpServers": [], "_meta": meta }), ANSWER)
                .await
            {
                Ok(r) => {
                    log(ctx.log, "--- agy: loaded the member's session ---");
                    // (loaded, it is on the default model again)
                    choose_model(a, ctx, s, &r).await?;
                    s.to_string()
                }
                Err(e) => {
                    log(ctx.log, &format!("--- agy: could not load the session ({e:#}); a new one ---"));
                    new_session(a, ctx, &cwd, &meta).await?
                }
            }
        }
        (None, _) => new_session(a, ctx, &cwd, &meta).await?,
    };
    *a.open.lock().unwrap_or_else(|e| e.into_inner()) = Some((id.clone(), setup.clone()));
    save_state(ctx, &id)?;
    Ok(id)
}

async fn new_session(a: &Agent, ctx: &TurnCtx<'_>, cwd: &str, meta: &Value) -> Result<String> {
    let r = a.call("session/new", json!({ "cwd": cwd, "mcpServers": [], "_meta": meta }), ANSWER).await?;
    let id = str_at(&r, "/sessionId").context("session/new returned no session id")?.to_string();
    choose_model(a, ctx, &id, &r).await?;
    log(ctx.log, "--- agy: a new session ---");
    Ok(id)
}

/// Sets the member's model in a session just opened (`opened`: what `session/new` or `session/load` gave).
async fn choose_model(a: &Agent, ctx: &TurnCtx<'_>, id: &str, opened: &Value) -> Result<()> {
    let current = str_at(opened, "/models/currentModelId");
    if let Some(m) = model_id(ctx.member.model.as_deref(), ctx.member.effort.as_deref(), current) {
        a.call("session/set_model", json!({ "sessionId": id, "modelId": m }), ANSWER)
            .await
            .with_context(|| format!("choosing the model {m}"))?;
        log(ctx.log, &format!("--- agy: on {m} ---"));
    }
    Ok(())
}

fn prompt(a: &Agent, session: &str, text: &str) -> Result<oneshot::Receiver<Result<Value, String>>> {
    a.request("session/prompt", json!({ "sessionId": session, "prompt": [{ "type": "text", "text": text }] }))
}

/// Runs the member's turn in its session.
pub async fn run_turn(mut ctx: TurnCtx<'_>) -> Result<Outcome> {
    let a = agent(&ctx).await?;
    let out = turn(&a, &mut ctx).await;
    a.turns.fetch_sub(1, Ordering::SeqCst);
    out
}

async fn turn(a: &Agent, ctx: &mut TurnCtx<'_>) -> Result<Outcome> {
    let session = session(a, ctx).await?;
    std::fs::write(ctx.run_dir.join("prompt.md"), ctx.prompt)?;
    let (tx, mut updates) = mpsc::unbounded_channel();
    a.sessions.lock().unwrap_or_else(|e| e.into_inner()).insert(session.clone(), tx);
    let out = follow(a, ctx, &session, &mut updates).await;
    a.sessions.lock().unwrap_or_else(|e| e.into_inner()).remove(&session);
    let mut out = out?;
    out.session = Some(session);
    Ok(out)
}

async fn follow(
    a: &Agent,
    ctx: &mut TurnCtx<'_>,
    session: &str,
    updates: &mut mpsc::UnboundedReceiver<Value>,
) -> Result<Outcome> {
    let mut out = Outcome::default();
    // the newest prompt: the turn is over when it is answered (an earlier one ends when a newer
    // one takes over)
    let mut answer = prompt(a, session, ctx.prompt)?;
    (ctx.started)(session);
    let mut stopping = false;
    // what the agent shows now: the text it is writing (since its last step), or thinking
    let mut text = String::new();
    let mut message: Option<String> = None;
    let mut text_shown: Option<(tokio::time::Instant, String)> = None;
    // the agent has the prompt: it works on it until its first step shows
    let mut thinking = true;
    (ctx.activity)(Activity::thinking());
    let mut progress = Progress::new();
    // tool calls started and not finished yet (by id): a command may run quietly for long
    let mut open_tools: std::collections::HashSet<String> = std::collections::HashSet::new();
    loop {
        let incoming = async {
            match ctx.live.as_mut() {
                Some(rx) => rx.recv().await,
                None => std::future::pending().await,
            }
        };
        tokio::select! {
            _ = ctx.stop.notified(), if !stopping => {
                stopping = true;
                a.notify("session/cancel", json!({ "sessionId": session }));
            }
            Some(msg) = incoming => {
                log(ctx.log, &format!("--- live input ---\n{msg}"));
                progress.saw();
                answer = prompt(a, session, &msg)?;
            }
            Some(v) = updates.recv() => {
                log(ctx.log, &v.to_string());
                progress.saw();
                let u = &v["params"]["update"];
                if let Some(id) = str_at(u, "/toolCallId") {
                    match str_at(u, "/status") {
                        Some("completed" | "failed") => {
                            open_tools.remove(id);
                        }
                        _ if str_at(u, "/sessionUpdate") == Some("tool_call") => {
                            open_tools.insert(id.to_string());
                        }
                        _ => {}
                    }
                }
                match str_at(u, "/sessionUpdate") {
                    Some("tool_call") => {
                        out.did_work = true;
                        let name = str_at(u, "/name").or(str_at(u, "/title")).unwrap_or("tool");
                        let input = u.get("args").or(u.get("rawInput"));
                        (ctx.said)(&text);
                        (ctx.step)(edited_files(name, input));
                        (ctx.activity)(Activity::tool(name, input));
                        (thinking, text_shown) = (false, None);
                        text.clear();
                    }
                    // how full the context is (agy reports no token counts)
                    Some("usage_update") => {
                        if let Some(used) = u["used"].as_i64() {
                            (ctx.usage)(Usage::default(), Some(ContextUse { used, size: u["size"].as_i64() }));
                        }
                    }
                    Some("agent_thought_chunk") if !thinking => {
                        thinking = true;
                        (ctx.activity)(Activity::thinking());
                    }
                    Some("agent_message_chunk") => {
                        let id = str_at(u, "/messageId").map(String::from);
                        if thinking || id != message {
                            (thinking, message) = (false, id);
                            // (what it wrote before is whole)
                            (ctx.said)(&text);
                            text.clear();
                        }
                        text.push_str(str_at(u, "/content/text").unwrap_or(""));
                        let line = one_line(&text, 120);
                        let due = text_shown.as_ref().is_none_or(|(at, shown)| at.elapsed() >= TEXT_EVERY && *shown != line);
                        if !line.is_empty() && due {
                            out.did_work = true;
                            (ctx.activity)(Activity::text(&text));
                            text_shown = Some((tokio::time::Instant::now(), line));
                        }
                    }
                    _ => {}
                }
            }
            r = &mut answer => {
                // a newer prompt may have arrived just now: it carries the turn on
                if let Some(rx) = ctx.live.as_mut() {
                    rx.close();
                    let queued: Vec<String> = std::iter::from_fn(|| rx.try_recv().ok()).collect();
                    if !queued.is_empty() && !stopping {
                        let msg = queued.join("\n\n");
                        log(ctx.log, &format!("--- live input ---\n{msg}"));
                        answer = prompt(a, session, &msg)?;
                        continue;
                    }
                }
                if !text.trim().is_empty() {
                    out.did_work = true;
                    (ctx.activity)(Activity::text(&text));
                }
                if let Ok(Ok(v)) = &r {
                    log(ctx.log, &format!("--- answer --- {v}"));
                }
                match r {
                    Ok(Ok(v)) => match str_at(&v, "/stopReason") {
                        Some("end_turn") => out.ok = true,
                        Some("cancelled") => out.stopped = true,
                        other => out.error = Some(format!("the turn ended: {}", other.unwrap_or("unknown"))),
                    },
                    Ok(Err(_)) | Err(_) if stopping || super::stop_asked(ctx.stop) => out.stopped = true,
                    Ok(Err(e)) => out.error = Some(one_line(&e, 300)),
                    Err(_) => out.error = Some("agy acp stopped during the turn".into()),
                }
                return Ok(out);
            }
            _ = tokio::time::sleep_until(progress.deadline()) => {
                // quiet, but a tool call still runs a command of the member: it goes on
                if !open_tools.is_empty() && command_running(ctx.member).await {
                    progress.saw();
                    continue;
                }
                a.notify("session/cancel", json!({ "sessionId": session }));
                out.error = Some(Progress::error());
                return Ok(out);
            }
        }
    }
}

/// The member is idle: end its process (its session is loaded again next turn).
pub async fn park(member_id: i64) {
    let mut all = agents().lock().await;
    if all.get(&member_id).is_some_and(|a| a.turns.load(Ordering::SeqCst) == 0)
        && let Some(a) = all.remove(&member_id)
    {
        a.alive.store(false, Ordering::SeqCst);
        let _ = a.out.send(String::new());
    }
}

/// The member's conversation is over: end its process (a new session starts next time).
pub async fn forget(member_id: i64) {
    if let Some(a) = agents().lock().await.remove(&member_id) {
        a.alive.store(false, Ordering::SeqCst);
        let _ = a.out.send(String::new());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Updates as `agy acp` sent them (the words changed): text comes in pieces, a message of its own
    /// after a thought and for a prompt that took the turn over.
    #[tokio::test]
    async fn what_it_says_between_its_steps_is_kept() {
        let kept = crate::asides::tests::replay("agy", async |mut ctx| {
            let (out, _requests) = mpsc::unbounded_channel();
            let a = Agent {
                out,
                next: AtomicI64::new(1),
                answers: Mutex::default(),
                sessions: Mutex::default(),
                open: Mutex::default(),
                started_with: String::new(),
                turns: AtomicUsize::new(1),
                alive: AtomicBool::new(true),
            };
            let chunk = |kind: &str, id: &str, text: &str| {
                json!({ "sessionUpdate": kind, "messageId": id, "content": { "type": "text", "text": text } })
            };
            let tool = |id: &str| {
                json!({ "sessionUpdate": "tool_call", "toolCallId": id, "status": "pending", "name": "run_command",
                    "title": "git status", "rawInput": { "CommandLine": "git status" } })
            };
            let done = |id: &str| {
                json!({ "sessionUpdate": "tool_call_update", "toolCallId": id, "status": "completed",
                    "content": [{ "type": "content", "content": { "type": "text", "text": "On branch main" } }] })
            };
            let (tx, mut rx) = mpsc::unbounded_channel();
            for u in [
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
            ] {
                tx.send(json!({ "method": "session/update", "params": { "sessionId": "s", "update": u } })).unwrap();
            }
            let answer = async {
                tokio::time::sleep(Duration::from_millis(100)).await;
                let answers: Vec<_> = a.answers.lock().unwrap().drain().collect();
                answers.into_iter().for_each(|(_, tx)| tx.send(Ok(json!({ "stopReason": "end_turn" }))).unwrap());
            };
            let (out, ()) = tokio::join!(follow(&a, &mut ctx, "s", &mut rx), answer);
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

    /// A new session is the member's once it has the message, while the turn still runs.
    #[tokio::test]
    async fn a_new_session_is_reported_with_its_first_prompt() {
        crate::asides::tests::replay("agy", async |ctx| {
            let (out, mut requests) = mpsc::unbounded_channel::<String>();
            let a = Agent {
                out,
                next: AtomicI64::new(1),
                answers: Mutex::default(),
                sessions: Mutex::default(),
                open: Mutex::default(),
                started_with: String::new(),
                turns: AtomicUsize::new(1),
                alive: AtomicBool::new(true),
            };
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
                    let r = parse_json(&requests.recv().await.unwrap()).unwrap();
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
            let (out, ()) = tokio::join!(turn(&a, &mut turn_ctx), agent);
            assert_eq!(out.unwrap().session.as_deref(), Some("s"));
        })
        .await;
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
