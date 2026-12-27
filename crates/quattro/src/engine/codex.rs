//! Codex members run as threads on one Codex app-server (`codex app-server`, JSON-RPC over a
//! local WebSocket) that the daemon starts once and keeps: one thread per member while its setup
//! is unchanged. A turn is `turn/start` on the member's thread, followed through the server's
//! notifications until `turn/completed`; messages that arrive meanwhile are added to the running
//! turn with `turn/steer`.
//!
//! The server runs on its own, not as the daemon's child: a turn goes on while no client is
//! connected, so a daemon handing over leaves it running, and the next daemon connects to the same
//! server (`<home>/codex-server.json`), rejoins the thread with `thread/resume` and follows the
//! turn on — or reads how it ended with `thread/turns/list` (observed with codex-cli 0.170). The
//! server listens on 127.0.0.1 only and takes a connection only with its token (a file in
//! `<home>`, `--ws-auth capability-token`).
//!
//! The protocol (codex-cli 0.170): requests `{id, method, params}`, answers `{id, result | error}`,
//! notifications `{method, params}` (no `jsonrpc` field), one per WebSocket text frame. Thread and
//! turn notifications name their `threadId`, which is how they reach the turn that waits for them.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use anyhow::{Context, Result, anyhow, bail};
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio::process::Command;
use tokio::sync::{mpsc, oneshot};
use tokio_tungstenite::tungstenite::{Message, client::IntoClientRequest, http::HeaderValue};

use super::{Activity, Mail, Outcome, Progress, TurnCtx, command_running, log, one_line, parse_json, str_at};
use crate::model::{ContextUse, TokenReport, Usage};

/// How long the server may take to answer a request.
const ANSWER: Duration = Duration::from_secs(90);
/// How long a new server may take to listen.
const START: Duration = Duration::from_secs(20);

/// The app-server and the daemon's connection to it.
struct Server {
    /// frames to send; an empty one closes the connection
    out: mpsc::UnboundedSender<String>,
    /// the server process (ended when the server is put away)
    process: ServerProcess,
    home: PathBuf,
    next: AtomicI64,
    answers: Mutex<HashMap<i64, oneshot::Sender<Result<Value, String>>>>,
    /// thread id -> the turn following it
    threads: Mutex<HashMap<String, mpsc::UnboundedSender<Value>>>,
    /// Threads started or resumed on this connection and the model the server
    /// returned, including for later turns that skip thread/resume.
    loaded: Mutex<HashMap<String, Option<String>>>,
    /// turns on this server (counted while the server slot is held, so parking cannot race one)
    turns: AtomicUsize,
    alive: AtomicBool,
}

fn slot() -> &'static tokio::sync::Mutex<Option<Arc<Server>>> {
    static SERVER: OnceLock<tokio::sync::Mutex<Option<Arc<Server>>>> = OnceLock::new();
    SERVER.get_or_init(|| tokio::sync::Mutex::new(None))
}

/// Where the running server listens: `{pid, started, port}` (its token is in [`token_file`]).
fn server_file(home: &Path) -> PathBuf {
    home.join("codex-server.json")
}

fn token_file(home: &Path) -> PathBuf {
    home.join("codex-server.token")
}

/// The running app-server, with a turn counted on it: the one this daemon is connected to, else
/// the one a previous daemon left running, else a new one.
async fn server(home: &Path, path: &str) -> Result<Arc<Server>> {
    let mut slot = slot().lock().await;
    if let Some(s) = slot.as_ref().filter(|s| s.alive.load(Ordering::SeqCst)) {
        s.turns.fetch_add(1, Ordering::SeqCst);
        return Ok(s.clone());
    }
    let srv = match running(home).await {
        Some(s) => s,
        None => start(home, path).await?,
    };
    srv.turns.fetch_add(1, Ordering::SeqCst);
    *slot = Some(srv.clone());
    Ok(srv)
}

/// The server a previous daemon (or this one, before it lost the connection) left running.
async fn running(home: &Path) -> Option<Arc<Server>> {
    let v = std::fs::read_to_string(server_file(home)).ok().and_then(|t| parse_json(&t))?;
    let pid = u32::try_from(v.get("pid")?.as_u64()?).ok()?;
    let port = u16::try_from(v.get("port")?.as_u64()?).ok()?;
    let token = std::fs::read_to_string(token_file(home)).ok()?;
    // Old daemons did not save a start time. We can still reconnect, but a wrapper's PID
    // alone cannot prove that the process on the other end still belongs to this server.
    let process = ServerProcess { pid, started: v.get("started").and_then(Value::as_u64) };
    connect(home, process, port, token.trim()).await.ok()
}

/// Starts a server on a free local port, on its own (it outlives this daemon), with a new token.
async fn start(home: &Path, path: &str) -> Result<Arc<Server>> {
    let port = std::net::TcpListener::bind(("127.0.0.1", 0))?.local_addr()?.port();
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|e| anyhow!("no randomness for the codex token: {e}"))?;
    let token: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    crate::auth::write_private(&token_file(home), token.as_bytes())?;
    let log = std::fs::File::create(home.join("codex-server.log"))?;
    let launch = super::launch::get("codex");
    let mut cmd = launch
        .command("codex", server_args(&format!("ws://127.0.0.1:{port}"), &token_file(home), launch.engine_args()))
        .await;
    cmd.env("PATH", path).stdin(Stdio::null()).stdout(log.try_clone()?).stderr(log);
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000 | 0x0000_0200); // CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP
    #[cfg(unix)]
    cmd.process_group(0);
    let mut child = cmd.spawn().context("starting codex app-server (is Codex installed and on PATH?)")?;
    let pid = child.id().context("codex app-server exited at once")?;
    let process = ServerProcess { pid, started: process_start(pid) };
    // reaped when it ends (it is not ended with this daemon)
    tokio::spawn(async move {
        let _ = child.wait().await;
    });
    let deadline = Instant::now() + START;
    let srv = loop {
        match connect(home, process, port, &token).await {
            Ok(s) => break s,
            Err(e) if Instant::now() > deadline => {
                end_process(process).await;
                return Err(e.context("codex app-server did not start listening"));
            }
            Err(_) => tokio::time::sleep(Duration::from_millis(200)).await,
        }
    };
    std::fs::write(server_file(home), json!({ "pid": pid, "started": process.started, "port": port }).to_string())?;
    Ok(srv)
}

/// The server's arguments: Quattro's, then the launch setting's extra ones.
fn server_args(listen: &str, token: &Path, extra: &[String]) -> Vec<String> {
    let mut args: Vec<String> =
        ["app-server", "--listen", listen, "--ws-auth", "capability-token", "--ws-token-file"].map(String::from).into();
    args.push(token.to_string_lossy().into_owned());
    args.extend(extra.iter().cloned());
    args
}

/// The command the app-server starts with (one for every Codex member).
pub fn preview(launch: &super::launch::Launch, home: &Path, env: &[(String, String)]) -> super::launch::Parts {
    let mut before = vec![launch.program("codex")];
    before.extend(server_args("ws://127.0.0.1:<free port>", &token_file(home), &[]));
    let path: Vec<(String, String)> = env.iter().filter(|(k, _)| k == "PATH").cloned().collect();
    super::launch::Parts {
        before,
        after: vec![],
        env: super::launch::preview_env(&path, &[], launch),
        notes: vec![
            super::launch::Note::new(
                "launch_note_codex_shared",
                "One app-server serves every Codex member: a member's folder, model and effort go with its thread and turns (thread/start, turn/start).",
            ),
            super::launch::Note::new(
                "launch_note_codex_restart",
                "A running app-server keeps its command until it starts again (it stops when no Codex member works).",
            ),
        ],
    }
}

/// Connects to the server and introduces this daemon (`initialize`).
async fn connect(home: &Path, process: ServerProcess, port: u16, token: &str) -> Result<Arc<Server>> {
    let mut req = format!("ws://127.0.0.1:{port}").into_client_request()?;
    req.headers_mut().insert("Authorization", HeaderValue::from_str(&format!("Bearer {token}"))?);
    let (ws, _) = tokio::time::timeout(Duration::from_secs(5), tokio_tungstenite::connect_async(req))
        .await
        .context("connecting to codex app-server timed out")??;
    let (mut sink, mut stream) = ws.split();
    let (tx, mut rx) = mpsc::unbounded_channel::<String>();
    let srv = Arc::new(Server {
        out: tx,
        process,
        home: home.to_path_buf(),
        next: AtomicI64::new(1),
        answers: Mutex::new(HashMap::new()),
        threads: Mutex::new(HashMap::new()),
        loaded: Mutex::default(),
        turns: AtomicUsize::new(0),
        alive: AtomicBool::new(true),
    });
    tokio::spawn(async move {
        // an empty frame asks the writer to end: the connection closes (the server goes on)
        while let Some(frame) = rx.recv().await {
            if frame.is_empty() || sink.send(Message::text(frame)).await.is_err() {
                break;
            }
        }
        let _ = sink.close().await;
    });
    let reader = srv.clone();
    tokio::spawn(async move {
        while let Some(Ok(msg)) = stream.next().await {
            match msg {
                Message::Text(t) => {
                    if let Some(v) = parse_json(&t) {
                        reader.dispatch(v);
                    }
                }
                Message::Close(_) => break,
                _ => {}
            }
        }
        // the connection is gone: everyone waiting learns it
        reader.alive.store(false, Ordering::SeqCst);
        reader.answers.lock().unwrap_or_else(|e| e.into_inner()).clear();
        reader.threads.lock().unwrap_or_else(|e| e.into_inner()).clear();
    });
    srv.call(
        "initialize",
        json!({
            "clientInfo": { "name": "quattro", "title": "Quattro", "version": env!("CARGO_PKG_VERSION") },
            "capabilities": { "experimentalApi": true },
        }),
    )
    .await
    .context("codex app-server did not initialize")?;
    srv.notify("initialized", json!({}));
    Ok(srv)
}

#[derive(Clone, Copy, Default)]
struct ServerProcess {
    pid: u32,
    started: Option<u64>,
}

fn process_start(pid: u32) -> Option<u64> {
    use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};

    let pid = Pid::from_u32(pid);
    let mut sys = System::new();
    sys.refresh_processes_specifics(ProcessesToUpdate::Some(&[pid]), true, ProcessRefreshKind::nothing());
    Some(sys.process(pid)?.start_time()).filter(|time| *time != 0)
}

impl ServerProcess {
    fn still_running(self) -> bool {
        self.started.is_some() && process_start(self.pid) == self.started
    }
}

/// Ends the server process (and what it runs).
async fn end_process(process: ServerProcess) {
    if !process.still_running() {
        return;
    }
    let pid = process.pid;
    #[cfg(windows)]
    let mut cmd = {
        let mut c = Command::new("taskkill");
        c.args(["/PID", &pid.to_string(), "/T", "/F"]).creation_flags(0x0800_0000);
        c
    };
    #[cfg(not(windows))]
    let mut cmd = {
        let mut c = Command::new("kill");
        c.arg(pid.to_string());
        c
    };
    let _ = cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status().await;
}

impl Server {
    fn dispatch(&self, v: Value) {
        let id = v.get("id").and_then(Value::as_i64);
        match (id, v.get("method").and_then(Value::as_str)) {
            // an answer to one of our requests
            (Some(id), None) => {
                if let Some(tx) = self.answers.lock().unwrap_or_else(|e| e.into_inner()).remove(&id) {
                    let r = match v.get("error") {
                        Some(e) => Err(str_at(e, "/message").unwrap_or("error").to_string()),
                        None => Ok(v.get("result").cloned().unwrap_or(Value::Null)),
                    };
                    let _ = tx.send(r);
                }
            }
            // a request of the server (approvals, questions): members run with full access and
            // without approvals, so none is expected; decline rather than leave it hanging
            (Some(id), Some(method)) => {
                let answer = json!({ "id": id, "error": { "code": -32601, "message": format!("quattro does not answer {method}") } });
                let _ = self.out.send(answer.to_string());
            }
            // the account's usage allowance (pushed after each model response, with no thread):
            // to every turn followed, which reports it (crate::quota)
            (None, Some("account/rateLimits/updated")) => {
                for tx in self.threads.lock().unwrap_or_else(|e| e.into_inner()).values() {
                    let _ = tx.send(v.clone());
                }
            }
            // a notification: to the turn that follows its thread
            (None, Some(_)) => {
                let thread = v.pointer("/params/threadId").and_then(Value::as_str).map(String::from);
                if let Some(t) = thread
                    && let Some(tx) = self.threads.lock().unwrap_or_else(|e| e.into_inner()).get(&t)
                {
                    let _ = tx.send(v);
                }
            }
            (None, None) => {}
        }
    }

    async fn call(&self, method: &str, params: Value) -> Result<Value> {
        let id = self.next.fetch_add(1, Ordering::SeqCst);
        let (tx, rx) = oneshot::channel();
        self.answers.lock().unwrap_or_else(|e| e.into_inner()).insert(id, tx);
        self.out
            .send(json!({ "id": id, "method": method, "params": params }).to_string())
            .map_err(|_| anyhow!("codex app-server is not running"))?;
        match tokio::time::timeout(ANSWER, rx).await {
            Ok(Ok(Ok(v))) => Ok(v),
            Ok(Ok(Err(e))) => Err(anyhow!("codex {method}: {e}")),
            Ok(Err(_)) => Err(anyhow!("codex app-server stopped while answering {method}")),
            Err(_) => {
                self.answers.lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
                Err(anyhow!("codex app-server did not answer {method}"))
            }
        }
    }

    fn loaded_thread(&self, thread: &str, response: &Value) {
        let model = str_at(response, "/model").map(String::from);
        self.loaded.lock().unwrap_or_else(|e| e.into_inner()).insert(thread.to_string(), model);
    }

    fn notify(&self, method: &str, params: Value) {
        let _ = self.out.send(json!({ "method": method, "params": params }).to_string());
    }
}

fn text_input(text: &str) -> Value {
    json!([{ "type": "text", "text": text, "text_elements": [] }])
}

/// The rules a thread was given last: different ones are told in it ([`tell_rules`]). (Model and effort go
/// with each turn.)
fn setup_of(ctx: &TurnCtx) -> String {
    Sha256::digest(ctx.system.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

/// Thread settings: full access without approvals (as members have everywhere), the member's
/// instructions, and its tools' environment (who it is, and `quattro` on PATH).
fn thread_params(ctx: &TurnCtx) -> Value {
    let env: serde_json::Map<String, Value> = ctx.env.iter().map(|(k, v)| (k.clone(), v.clone().into())).collect();
    let mut p = json!({
        "cwd": ctx.cwd.to_string_lossy(),
        "approvalPolicy": "never",
        "sandbox": "danger-full-access",
        "developerInstructions": ctx.system,
        "config": { "shell_environment_policy": { "set": env } },
    });
    if let Some(tokens) = ctx.memory() {
        p["config"]["model_auto_compact_token_limit"] = tokens.into();
    }
    if let Some(m) = &ctx.member.model {
        p["model"] = m.clone().into();
    }
    p
}

/// The member's thread on this server: its own (resumed if this server has not loaded it), else a
/// new one.
async fn thread(srv: &Server, ctx: &TurnCtx<'_>) -> Result<String> {
    let setup = setup_of(ctx);
    let saved = std::fs::read_to_string(state_file(ctx)).ok().and_then(|t| parse_json(&t));
    let mine = ctx.session.filter(|s| saved.as_ref().is_some_and(|v| str_at(v, "/thread") == Some(*s)));
    let changed = mine.is_some() && saved.as_ref().and_then(|v| str_at(v, "/setup")) != Some(&setup);
    // (a thread the server has loaded keeps its limit too)
    let memory_changed = saved.as_ref().is_some_and(|v| v["memory"] != json!(ctx.memory()));
    if let Some(id) = mine.filter(|_| changed || memory_changed) {
        unload(srv, id).await;
    }
    let id = match mine {
        Some(id) if srv.loaded.lock().unwrap_or_else(|e| e.into_inner()).contains_key(id) => id.to_string(),
        Some(id) => {
            let mut p = thread_params(ctx);
            p["threadId"] = id.into();
            p["excludeTurns"] = true.into();
            // a member brought back after being dismissed: its thread was archived
            let mut resumed = srv.call("thread/resume", p.clone()).await;
            if resumed.is_err() && srv.call("thread/unarchive", json!({ "threadId": id })).await.is_ok() {
                resumed = srv.call("thread/resume", p).await;
            }
            match resumed {
                Ok(response) => {
                    srv.loaded_thread(id, &response);
                    log(ctx.log, "--- codex: resumed the member's thread ---");
                    if changed {
                        tell_rules(srv, ctx, id).await?;
                    }
                    id.to_string()
                }
                Err(e) => {
                    log(ctx.log, &format!("--- codex: could not resume the thread ({e:#}); a new one ---"));
                    start_thread(srv, ctx).await?
                }
            }
        }
        None => start_thread(srv, ctx).await?,
    };
    let cleared = |key: &str, now: &Option<String>| now.is_none() && saved.as_ref().is_some_and(|v| v[key].is_string());
    if mine == Some(id.as_str()) && (cleared("model", &ctx.member.model) || cleared("effort", &ctx.member.effort)) {
        back_to_default(srv, ctx, &id).await?;
    }
    save_state(ctx, &id)?;
    Ok(id)
}

/// Puts a thread on the model and effort one without a choice of its own begins with: it keeps those
/// of its last turn until others are given.
async fn back_to_default(srv: &Server, ctx: &TurnCtx<'_>, id: &str) -> Result<()> {
    let config = srv.call("config/read", json!({ "cwd": ctx.cwd.to_string_lossy() })).await?;
    let all = srv.call("model/list", json!({ "limit": 100 })).await?;
    let models = all["data"].as_array().context("model/list returned no models")?;
    let name = |m: &Value| str_at(m, "/model").or(str_at(m, "/id")).map(String::from);
    let model = (ctx.member.model.clone())
        .or_else(|| str_at(&config, "/config/model").map(String::from))
        .or_else(|| models.iter().find(|m| m["isDefault"] == true).and_then(name));
    let effort = (ctx.member.effort.clone())
        .or_else(|| str_at(&config, "/config/model_reasoning_effort").map(String::from))
        .or_else(|| {
            let m = models.iter().find(|m| name(m) == model)?;
            str_at(m, "/defaultReasoningEffort").map(String::from)
        });
    let reply = srv.call("thread/settings/update", json!({ "threadId": id, "model": model, "effort": effort })).await?;
    let accepted = str_at(&reply, "/model").map(String::from).or(model);
    srv.loaded.lock().unwrap_or_else(|e| e.into_inner()).insert(id.to_string(), accepted);
    Ok(())
}

/// Has the server let go of a thread: one it has loaded keeps the instructions it was loaded with,
/// whatever `thread/resume` gives, and goes back to them at the next compaction.
async fn unload(srv: &Server, id: &str) {
    if srv.call("thread/archive", json!({ "threadId": id })).await.is_ok() {
        let _ = srv.call("thread/unarchive", json!({ "threadId": id })).await;
    }
    srv.loaded.lock().unwrap_or_else(|e| e.into_inner()).remove(id);
}

/// Tells the member its rules, in a thread that began with others: those stay in its history, and only
/// a compaction puts the thread's present ones in their place. (As a developer message: the same words
/// in the prompt are not always followed.)
async fn tell_rules(srv: &Server, ctx: &TurnCtx<'_>, id: &str) -> Result<()> {
    let text = format!(
        "Your standing instructions have changed since this conversation began. From now on only these hold; the \
         earlier ones no longer do:\n\n<instructions>\n{}\n</instructions>",
        ctx.system
    );
    let item = json!({ "type": "message", "role": "developer", "content": [{ "type": "input_text", "text": text }] });
    srv.call("thread/inject_items", json!({ "threadId": id, "items": [item] })).await?;
    log(ctx.log, "--- codex: told the member its new rules ---");
    Ok(())
}

/// A copy of a thread for the member, up to its last turn begun by then and ended (the server copies
/// whole turns).
pub async fn fork(ctx: &TurnCtx<'_>, from: &crate::fork::Source) -> Result<String> {
    let path = ctx.env.iter().find(|(k, _)| k == "PATH").map(|(_, v)| v.clone()).unwrap_or_default();
    let srv = server(ctx.home, &path).await?;
    let id = copy_thread(&srv, ctx, from).await;
    srv.turns.fetch_sub(1, Ordering::SeqCst);
    id
}

async fn copy_thread(srv: &Server, ctx: &TurnCtx<'_>, from: &crate::fork::Source) -> Result<String> {
    let mut cursor = Value::Null;
    let last = loop {
        // newest first
        let page =
            srv.call("thread/turns/list", json!({ "threadId": from.session, "limit": 50, "cursor": cursor })).await?;
        let turns = page["data"].as_array().context("thread/turns/list returned no turns")?;
        if let Some(t) = turns.iter().find(|t| ended_by(t, from.at.timestamp())) {
            break str_at(t, "/id").context("a turn without an id")?.to_string();
        }
        cursor = page["nextCursor"].clone();
        anyhow::ensure!(!cursor.is_null(), "no turn of it had ended by then");
    };
    let mut p = thread_params(ctx);
    p["threadId"] = from.session.clone().into();
    p["lastTurnId"] = last.into();
    p["excludeTurns"] = true.into();
    let r = srv.call("thread/fork", p).await?;
    let id = str_at(&r, "/thread/id").context("thread/fork returned no thread id")?.to_string();
    srv.loaded_thread(&id, &r);
    name_thread(srv, ctx, &id).await;
    tell_rules(srv, ctx, &id).await?;
    save_state(ctx, &id)?;
    Ok(id)
}

/// Whether a turn began by then (epoch seconds) and is over.
fn ended_by(turn: &Value, at: i64) -> bool {
    turn["startedAt"].as_i64().is_some_and(|t| t <= at) && str_at(turn, "/status") != Some("inProgress")
}

async fn name_thread(srv: &Server, ctx: &TurnCtx<'_>, id: &str) {
    let name = format!("quattro · {} · {}", ctx.group_name, ctx.member.name);
    let _ = srv.call("thread/name/set", json!({ "threadId": id, "name": name })).await;
}

fn state_file(ctx: &TurnCtx) -> PathBuf {
    ctx.home.join("members").join(ctx.member.id.to_string()).join("codex.json")
}

fn state_of(ctx: &TurnCtx, thread: &str) -> Value {
    json!({
        "thread": thread,
        "setup": setup_of(ctx),
        "model": ctx.member.model,
        "effort": ctx.member.effort,
        "memory": ctx.memory(),
    })
}

fn save_state(ctx: &TurnCtx, thread: &str) -> Result<()> {
    let state = state_file(ctx);
    std::fs::create_dir_all(state.parent().unwrap_or(ctx.home))?;
    std::fs::write(&state, state_of(ctx, thread).to_string())?;
    Ok(())
}

async fn start_thread(srv: &Server, ctx: &TurnCtx<'_>) -> Result<String> {
    if let Some(old) = ctx.session {
        let _ = srv.call("thread/archive", json!({ "threadId": old })).await;
    }
    let r = srv.call("thread/start", thread_params(ctx)).await?;
    let id = str_at(&r, "/thread/id").context("thread/start returned no thread id")?.to_string();
    srv.loaded_thread(&id, &r);
    name_thread(srv, ctx, &id).await;
    log(ctx.log, "--- codex: a new thread ---");
    Ok(id)
}

/// How the next daemon follows the turn on (the server outlives this one), and the messages the server
/// has not answered for: it may have them or not.
fn leave(ctx: &TurnCtx, thread: &str, turn: &str, on_the_way: &[Mail]) {
    (ctx.handoff)(json!({ "thread": thread, "turn": turn, "on_the_way": on_the_way }));
}

/// The item is this message, as the agent got it.
fn shows(item: &Value, mail: &Mail) -> bool {
    let content = item["content"].as_array().map(Vec::as_slice).unwrap_or_default();
    str_at(item, "/type") == Some("userMessage") && content.iter().any(|c| str_at(c, "/text") == Some(&mail.text))
}

async fn start_turn(srv: &Server, ctx: &TurnCtx<'_>, thread: &str, text: &str) -> Result<String> {
    let mut p = json!({ "threadId": thread, "input": text_input(text) });
    if let Some(m) = &ctx.member.model {
        p["model"] = m.clone().into();
    }
    if let Some(e) = &ctx.member.effort {
        p["effort"] = e.clone().into();
    }
    let r = srv.call("turn/start", p).await?;
    let turn = str_at(&r, "/turn/id").context("turn/start returned no turn id")?.to_string();
    // A loaded thread may change models on an accepted turn/start without another resume.
    if let Some(m) = str_at(&r, "/turn/model").or(ctx.member.model.as_deref()) {
        srv.loaded.lock().unwrap_or_else(|e| e.into_inner()).insert(thread.to_string(), Some(m.to_string()));
    }
    leave(ctx, thread, &turn, &[]);
    Ok(turn)
}

/// Runs the member's turn on its thread, or follows on the one a previous daemon left.
pub async fn run_turn(mut ctx: TurnCtx<'_>) -> Result<Outcome> {
    let path = ctx.env.iter().find(|(k, _)| k == "PATH").map(|(_, v)| v.clone()).unwrap_or_default();
    let srv = server(ctx.home, &path).await?;
    let out = match ctx.adopt {
        Some(left) => adopted(&srv, &mut ctx, left).await,
        None => turn(&srv, &mut ctx).await,
    };
    srv.turns.fetch_sub(1, Ordering::SeqCst);
    out
}

async fn turn(srv: &Server, ctx: &mut TurnCtx<'_>) -> Result<Outcome> {
    if ctx.reload {
        // the server reads its MCP servers again, for every thread it has (skills are read anew
        // each turn anyway)
        srv.call("config/mcpServer/reload", Value::Null).await?;
        log(ctx.log, "--- codex: reloaded the MCP servers ---");
    }
    let thread = thread(srv, ctx).await?;
    std::fs::write(ctx.run_dir.join("prompt.md"), ctx.prompt)?;
    let (tx, mut events) = mpsc::unbounded_channel();
    srv.threads.lock().unwrap_or_else(|e| e.into_inner()).insert(thread.clone(), tx);
    let out = follow(srv, ctx, &thread, &mut events, None, vec![]).await;
    srv.threads.lock().unwrap_or_else(|e| e.into_inner()).remove(&thread);
    let mut out = out?;
    out.session = Some(thread);
    Ok(out)
}

/// Follows on a turn a previous daemon left running on the server: rejoins its thread, then
/// follows the turn to its end, or reads how it ended if that happened in between.
async fn adopted(srv: &Server, ctx: &mut TurnCtx<'_>, left: &Value) -> Result<Outcome> {
    let thread = str_at(left, "/thread").context("the turn the previous daemon left names no thread")?.to_string();
    log(ctx.log, "--- followed on by a new daemon ---");
    // listening before rejoining: nothing the turn does from then on is missed
    let (tx, mut events) = mpsc::unbounded_channel();
    srv.threads.lock().unwrap_or_else(|e| e.into_inner()).insert(thread.clone(), tx);
    let out = rejoin(srv, ctx, &thread, &mut events, super::mail_in(left, "on_the_way")).await;
    srv.threads.lock().unwrap_or_else(|e| e.into_inner()).remove(&thread);
    let mut out = out?;
    out.session = Some(thread);
    Ok(out)
}

async fn rejoin(
    srv: &Server,
    ctx: &mut TurnCtx<'_>,
    thread: &str,
    events: &mut mpsc::UnboundedReceiver<Value>,
    mut on_the_way: Vec<Mail>,
) -> Result<Outcome> {
    let response = srv.call("thread/resume", json!({ "threadId": thread, "excludeTurns": true })).await?;
    srv.loaded_thread(thread, &response);
    // the thread's latest turn: the one left running (or the one late messages started)
    let mut p = json!({ "threadId": thread, "limit": 1 });
    if !on_the_way.is_empty() {
        p["itemsView"] = "full".into();
    }
    let r = srv.call("thread/turns/list", p).await?;
    let last = r.pointer("/data/0").context("the thread the previous daemon left has no turn")?;
    let turn = str_at(last, "/id").context("a turn without an id")?.to_string();
    let items = last["items"].as_array().map(Vec::as_slice).unwrap_or_default();
    on_the_way.extract_if(.., |m| items.iter().any(|i| shows(i, m))).for_each(|m| (ctx.taken)(&m));
    if str_at(last, "/status") == Some("inProgress") {
        leave(ctx, thread, &turn, &on_the_way);
        return follow(srv, ctx, thread, events, Some(turn), on_the_way).await;
    }
    log(ctx.log, &format!("--- the turn ended in between: {last} ---"));
    Ok(ended(last, false, None))
}

/// How a turn ended, from the turn `turn/completed` or `thread/turns/list` gives.
fn ended(turn: &Value, stopping: bool, last_error: Option<String>) -> Outcome {
    let mut out = Outcome::default();
    match str_at(turn, "/status") {
        Some("completed") => {
            out.ok = last_error.is_none();
            out.error = last_error;
        }
        Some("interrupted") if stopping => out.stopped = true,
        other => {
            out.error = Some(
                str_at(turn, "/error/message")
                    .map(|m| one_line(m, 300))
                    .or(last_error)
                    .unwrap_or_else(|| format!("the turn ended {}", other.unwrap_or("unexpectedly"))),
            );
        }
    }
    out
}

/// Recognize a failed posting command only when the shell or CLI reports that it failed.
fn failed_post(item: &Value) -> bool {
    if str_at(item, "/type") != Some("commandExecution")
        || !(str_at(item, "/status") == Some("failed") || item["exitCode"].as_i64().is_some_and(|n| n != 0))
    {
        return false;
    }
    let cmd = str_at(item, "/command").unwrap_or("").to_ascii_lowercase();
    let output = str_at(item, "/aggregatedOutput").unwrap_or("").to_ascii_lowercase();
    let cmd = cmd.replace("quattro.exe", "quattro");
    ["quattro say", "quattro ask"].iter().any(|s| cmd.contains(s))
        && (output.contains("nothing was posted")
            || (cmd.contains("<<") && (output.contains("parsererror") || output.contains("redirection operator"))))
}

/// Follows a turn on the thread to its end: `turn` when it runs already, else one started with
/// the prompt.
async fn follow(
    srv: &Server,
    ctx: &mut TurnCtx<'_>,
    thread: &str,
    events: &mut mpsc::UnboundedReceiver<Value>,
    turn: Option<String>,
    // messages the server has not answered for: the turn shows them if it has them
    mut on_the_way: Vec<Mail>,
) -> Result<Outcome> {
    let mut out = Outcome::default();
    // a turn followed on from another daemon may be inside a step this one did not see start
    let mut unseen_step = turn.is_some();
    let mut turn = match turn {
        Some(t) => t,
        None => {
            let turn = start_turn(srv, ctx, thread, ctx.prompt).await?;
            (ctx.started)(thread);
            turn
        }
    };
    let mut progress = Progress::new();
    // steps started and not completed yet (by item id): a command may run quietly for long
    let mut open_steps: HashSet<String> = HashSet::new();
    let mut stopping = false;
    let mut posting_failed = false;
    let mut reminded = false;
    let mut last_error: Option<String> = None;
    let mut rerouted = None;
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
                if srv.call("turn/interrupt", json!({ "threadId": thread, "turnId": turn })).await.is_err() {
                    out.stopped = true;
                    return Ok(out);
                }
            }
            // (once it is being stopped, what comes waits for the next turn)
            Some(mail) = incoming, if !stopping => {
                log(ctx.log, &format!("--- live input ---\n{}", mail.text));
                progress.saw();
                let steer = json!({ "threadId": thread, "expectedTurnId": turn, "input": text_input(&mail.text) });
                on_the_way.push(mail.clone());
                leave(ctx, thread, &turn, &on_the_way);
                if srv.call("turn/steer", steer).await.is_err() {
                    // the turn ended just now: the message starts the next one, which this run follows
                    turn = start_turn(srv, ctx, thread, &mail.text).await?;
                }
                on_the_way.pop();
                leave(ctx, thread, &turn, &on_the_way);
                (ctx.taken)(&mail);
            }
            ev = events.recv() => {
                let Some(v) = ev else {
                    if stopping || super::stop_asked(ctx.stop) {
                        return Ok(Outcome { stopped: true, session: Some(thread.to_string()), ..Default::default() });
                    }
                    bail!("codex app-server stopped during the turn")
                };
                log(ctx.log, &v.to_string());
                progress.saw();
                let method = str_at(&v, "/method").unwrap_or("");
                let p = &v["params"];
                match method {
                    "item/started" | "item/completed" => {
                        let came: Vec<Mail> = on_the_way.extract_if(.., |m| shows(&p["item"], m)).collect();
                        if !came.is_empty() {
                            leave(ctx, thread, &turn, &on_the_way);
                            came.iter().for_each(ctx.taken);
                        }
                        // its memory was shortened: what the member kept goes on with the turn
                        if method == "item/completed"
                            && str_at(&p["item"], "/type") == Some("contextCompaction")
                            && !stopping
                            && let Some(note) = (ctx.kept)()
                        {
                            log(ctx.log, &format!("--- kept note ---\n{note}"));
                            let input = text_input(&note);
                            let steer = json!({ "threadId": thread, "expectedTurnId": turn, "input": input });
                            // (refused: the turn is over, and nothing needs it now)
                            let _ = srv.call("turn/steer", steer).await;
                        }
                        if method == "item/completed" && failed_post(&p["item"]) {
                            posting_failed = true;
                        }
                        if let Some(id) = str_at(&p["item"], "/id") {
                            if method == "item/completed" {
                                unseen_step = false;
                                open_steps.remove(id);
                            } else if step(&p["item"]).is_some() {
                                open_steps.insert(id.to_string());
                            }
                        }
                        if method == "item/started"
                            && let Some(files) = step(&p["item"])
                        {
                            (ctx.step)(files);
                        }
                        if let Some(text) = said(&p["item"], method == "item/completed") {
                            (ctx.said)(text);
                        }
                        if let Some(a) = activity(&p["item"], method == "item/completed") {
                            out.did_work = true;
                            (ctx.activity)(a);
                        }
                    }
                    "model/rerouted" if str_at(p, "/turnId").is_none_or(|t| t == turn) => {
                        rerouted = str_at(p, "/toModel").map(|model| (turn.clone(), model.to_owned()));
                    }
                    "thread/tokenUsage/updated" if str_at(p, "/threadId").is_none_or(|t| t == thread)
                        && str_at(p, "/turnId").is_none_or(|t| t == turn) => {
                        if let Some((total, last, context)) = token_usage(&p["tokenUsage"]) {
                            let model = rerouted.as_ref().filter(|(id, _)| *id == turn).map(|(_, m)| m.clone())
                                .or_else(|| srv.loaded.lock().unwrap_or_else(|e| e.into_inner()).get(thread).cloned().flatten());
                            let report = TokenReport { counter: thread, total, first: last, model: model.as_deref() };
                            (ctx.usage)(Some(report), context);
                        }
                    }
                    "account/rateLimits/updated" => (ctx.quota)(crate::quota::codex(&[&p["rateLimits"]], None)),
                    "error" if p.get("willRetry").and_then(Value::as_bool) == Some(true) => {
                        (ctx.retried)(&one_line(str_at(p, "/error/message").unwrap_or("API error"), 200));
                    }
                    "error" => {
                        last_error = str_at(p, "/error/message").map(|m| one_line(m, 300));
                    }
                    "turn/completed" if str_at(p, "/turn/id") == Some(turn.as_str()) => {
                        if posting_failed && !stopping && last_error.is_none() && str_at(&p["turn"], "/status") == Some("completed") && !(ctx.posted)()? {
                            if !reminded {
                                reminded = true;
                                let note = "Your posting command failed. Quattro received no message from this run. Send just the missing message using the UTF-8 file and --file PATH from your instructions.";
                                log(ctx.log, note);
                                turn = start_turn(srv, ctx, thread, note).await?;
                                continue;
                            }
                            last_error = Some("The posting command failed and no message reached the chat.".into());
                        }
                        // over, unless messages arrived just now: then a turn goes on with them
                        if let Some(rx) = ctx.live.as_mut() {
                            rx.close();
                            let queued: Vec<Mail> = std::iter::from_fn(|| rx.try_recv().ok()).collect();
                            if !queued.is_empty() && !stopping {
                                let mail = Mail {
                                    text: queued.iter().map(|m| m.text.as_str()).collect::<Vec<_>>().join("\n\n"),
                                    ids: queued.iter().flat_map(|m| m.ids.clone()).collect(),
                                    upto: queued.iter().map(|m| m.upto).max().unwrap_or(0),
                                };
                                log(ctx.log, &format!("--- live input ---\n{}", mail.text));
                                on_the_way.push(mail.clone());
                                leave(ctx, thread, &turn, &on_the_way);
                                turn = start_turn(srv, ctx, thread, &mail.text).await?;
                                on_the_way.pop();
                                leave(ctx, thread, &turn, &on_the_way);
                                (ctx.taken)(&mail);
                                continue;
                            }
                        }
                        let end = ended(&p["turn"], stopping, last_error);
                        return Ok(Outcome { did_work: out.did_work, ..end });
                    }
                    _ => {}
                }
            }
            _ = tokio::time::sleep_until(progress.deadline()) => {
                // quiet, but a step still runs a command of the member: it goes on
                if (unseen_step || !open_steps.is_empty()) && command_running(ctx.home, ctx.member).await {
                    progress.saw();
                    continue;
                }
                let _ = srv.call("turn/interrupt", json!({ "threadId": thread, "turnId": turn })).await;
                out.error = Some(Progress::error());
                return Ok(out);
            }
        }
    }
}

/// A `thread/tokenUsage/updated` report: the thread's total, its last model call, and how full
/// the context is. Codex counts cached input inside `inputTokens`; here it is apart.
pub(super) fn token_usage(u: &Value) -> Option<(Usage, Usage, Option<ContextUse>)> {
    let read = |b: &Value| -> Option<Usage> {
        let n = |k: &str| b.get(k).and_then(Value::as_i64).unwrap_or(0);
        let (cache_read, cache_write) = (n("cachedInputTokens"), n("cacheWriteInputTokens"));
        b.is_object().then(|| Usage {
            input: (n("inputTokens") - cache_read - cache_write).max(0),
            cache_read,
            cache_write,
            output: n("outputTokens"),
        })
    };
    let (total, last) = (read(&u["total"])?, read(&u["last"])?);
    let used = u["last"]["totalTokens"].as_i64();
    let context = used.map(|used| ContextUse { used, size: u["modelContextWindow"].as_i64() });
    Some((total, last, context))
}

/// A thread item that is a step of the agent (a command, an edit, a tool call), with the files it
/// changes.
fn step(item: &Value) -> Option<Vec<String>> {
    match str_at(item, "/type")? {
        "fileChange" => Some(
            item.get("changes")
                .and_then(Value::as_array)
                .map(|c| c.iter().filter_map(|x| str_at(x, "/path")).map(String::from).collect())
                .unwrap_or_default(),
        ),
        "commandExecution" | "mcpToolCall" | "webSearch" => Some(vec![]),
        _ => None,
    }
}

/// What the model wrote, once it is whole.
fn said(item: &Value, completed: bool) -> Option<&str> {
    str_at(item, "/text").filter(|_| completed && str_at(item, "/type") == Some("agentMessage"))
}

/// What a thread item shows the agent doing.
fn activity(item: &Value, completed: bool) -> Option<Activity> {
    match str_at(item, "/type")? {
        "commandExecution" if !completed => Some(Activity::tool("shell", Some(item))),
        "fileChange" if !completed => {
            let path = item.pointer("/changes/0/path").and_then(Value::as_str);
            Some(path.map_or_else(
                || Activity { line: "editing files".into(), action: crate::model::Action::new("edit", "") },
                Activity::edit,
            ))
        }
        "mcpToolCall" if !completed => {
            Some(Activity::tool(&format!("mcp: {}", str_at(item, "/tool").unwrap_or("tool")), None))
        }
        "webSearch" if !completed => Some(Activity::tool("web search", Some(item))),
        "reasoning" if !completed => Some(Activity::thinking()),
        "agentMessage" if completed => str_at(item, "/text").filter(|t| !t.trim().is_empty()).map(Activity::text),
        _ => None,
    }
}

/// No Codex member is working: put the app-server away (threads are resumed when it restarts).
pub async fn park() {
    let mut slot = slot().lock().await;
    if slot.as_ref().is_some_and(|s| s.turns.load(Ordering::SeqCst) == 0)
        && let Some(s) = slot.take()
    {
        put_away(&s).await;
    }
}

/// A daemon starting with no Codex turn to follow on: a server a previous one left running (it
/// answers with the token, so it is ours) is put away.
pub async fn end_left(home: &Path) {
    let slot = slot().lock().await;
    if slot.is_none()
        && let Some(s) = running(home).await
    {
        put_away(&s).await;
    }
}

async fn put_away(s: &Server) {
    let alive = s.alive.swap(false, Ordering::SeqCst);
    let _ = s.out.send(String::new());
    if alive {
        if s.process.started.is_none() {
            return; // keep the connection details for the next turn
        }
        end_process(s.process).await;
    }
    let _ = std::fs::remove_file(server_file(&s.home));
}

/// The member's thread is no longer needed (reset, dismissed): archive it if the server runs.
pub async fn forget(thread: &str) {
    let srv = slot().lock().await.clone();
    if let Some(srv) = srv.filter(|s| s.alive.load(Ordering::SeqCst)) {
        let _ = srv.call("thread/archive", json!({ "threadId": thread })).await;
        srv.loaded.lock().unwrap_or_else(|e| e.into_inner()).remove(thread);
    }
}

#[cfg(test)]
mod tests {

    #[test]
    fn a_pid_alone_cannot_identify_a_server_after_timeout_or_disconnect() {
        let pid = std::process::id();
        let started = process_start(pid).unwrap();
        assert!(ServerProcess { pid, started: Some(started) }.still_running());
        assert!(!ServerProcess { pid, started: Some(started - 1) }.still_running());
        assert!(!ServerProcess { pid, started: None }.still_running());
    }

    #[test]
    fn only_a_failed_post_with_a_delivery_error_needs_a_reminder() {
        let item = |cmd: &str, status: &str, output: &str| json!({"type":"commandExecution", "command":cmd, "status":status, "aggregatedOutput":output});
        assert!(failed_post(&item("pwsh -c \"quattro say - <<'EOF'\"", "failed", "ParserError")));
        assert!(failed_post(&item("quattro.exe ask -", "failed", "nothing was posted: no input arrived")));
        assert!(!failed_post(&item("quattro say -", "completed", "posted #17")));
        assert!(!failed_post(&item("git diff", "failed", "ParserError")));
    }

    /// A real report (codex app-server 0.x, a run of this team): cached input apart, the last call
    /// as the first count of a run, the growth of the thread total after that.
    /// Notifications as the app-server sent them (the words changed).
    #[tokio::test]
    async fn what_it_says_between_its_steps_is_kept() {
        let kept = crate::asides::tests::replay("codex", async |mut ctx| {
            let (out, _requests) = mpsc::unbounded_channel();
            let srv = Server {
                out,
                process: ServerProcess::default(),
                home: PathBuf::new(),
                next: AtomicI64::new(1),
                answers: Mutex::default(),
                threads: Mutex::default(),
                loaded: Mutex::default(),
                turns: AtomicUsize::new(1),
                alive: AtomicBool::new(true),
            };
            let (tx, mut rx) = mpsc::unbounded_channel();
            let item = |method: &str, item: Value| {
                let params = json!({ "threadId": "th", "turnId": "t", "item": item });
                tx.send(json!({ "method": method, "params": params })).unwrap();
            };
            let message = |id: &str, phase: &str, text: &str| {
                item("item/started", json!({ "type": "agentMessage", "id": id, "text": "", "phase": phase }));
                item("item/completed", json!({ "type": "agentMessage", "id": id, "text": text, "phase": phase }));
            };
            let command = |id: &str| {
                let it = |status: &str, out: Value| {
                    json!({ "type": "commandExecution", "id": id, "command": "pwsh -Command 'git status'",
                        "status": status, "aggregatedOutput": out })
                };
                item("item/started", it("inProgress", Value::Null));
                item("item/completed", it("completed", json!("On branch main")));
            };
            item(
                "item/started",
                json!({ "type": "userMessage", "id": "u", "content": [{ "type": "text", "text": "go" }] }),
            );
            message("m1", "commentary", "I read the card first.\nThen the parser.");
            command("c1");
            item("item/started", json!({ "type": "reasoning", "id": "r1", "summary": [], "content": [] }));
            message("m2", "commentary", "The last line is dropped.");
            item("item/started", json!({ "type": "reasoning", "id": "r2", "summary": [], "content": [] }));
            command("c2");
            message("m3", "final_answer", "Fixed and reported.");
            let turn = json!({ "id": "t", "status": "completed", "error": null });
            tx.send(json!({ "method": "turn/completed", "params": { "threadId": "th", "turn": turn } })).unwrap();
            let out = follow(&srv, &mut ctx, "th", &mut rx, Some("t".into()), vec![]).await.unwrap();
            assert!(out.ok);
        })
        .await;
        assert_eq!(kept, ["I read the card first.\nThen the parser.", "The last line is dropped."]);
    }

    #[tokio::test]
    async fn a_failed_post_gets_one_chance_and_only_without_a_receipt() {
        for (posted_before, posted_after) in [(true, true), (false, true), (false, false)] {
            crate::asides::tests::replay("codex", async |ctx| {
                let (out, mut requests) = mpsc::unbounded_channel::<String>();
                let srv = Server {
                    out, process: ServerProcess::default(), home: PathBuf::new(), next: AtomicI64::new(1), answers: Mutex::default(),
                    threads: Mutex::default(), loaded: Mutex::default(), turns: AtomicUsize::new(1), alive: AtomicBool::new(true),
                };
                let posted = AtomicBool::new(posted_before);
                let mut ctx = TurnCtx { posted: &|| Ok(posted.load(Ordering::SeqCst)), ..ctx };
                let (tx, mut events) = mpsc::unbounded_channel();
                let complete = |id: &str| json!({"method":"turn/completed","params":{"turn":{"id":id,"status":"completed"}}});
                tx.send(json!({"method":"item/completed","params":{"item":{
                    "type":"commandExecution","command":"quattro say -","status":"failed","aggregatedOutput":"nothing was posted"
                }}})).unwrap();
                tx.send(complete("t")).unwrap();
                let reply = async {
                    if posted_before { return; }
                    let r = parse_json(&requests.recv().await.unwrap()).unwrap();
                    assert_eq!(r["method"], "turn/start");
                    assert!(r["params"]["input"][0]["text"].as_str().unwrap().contains("no message"));
                    posted.store(posted_after, Ordering::SeqCst);
                    srv.answers.lock().unwrap().remove(&r["id"].as_i64().unwrap()).unwrap().send(Ok(json!({"turn":{"id":"retry"}}))).unwrap();
                    tx.send(complete("retry")).unwrap();
                };
                let (result, ()) = tokio::time::timeout(Duration::from_secs(5), async {
                    tokio::join!(follow(&srv, &mut ctx, "th", &mut events, Some("t".into()), vec![]), reply)
                }).await.unwrap();
                assert_eq!(result.unwrap().ok, posted_after);
                assert!(requests.try_recv().is_err());
            }).await;
        }
    }

    fn by_hand() -> (Server, mpsc::UnboundedReceiver<String>) {
        let (out, requests) = mpsc::unbounded_channel::<String>();
        let srv = Server {
            out,
            process: ServerProcess::default(),
            home: PathBuf::new(),
            next: AtomicI64::new(1),
            answers: Mutex::default(),
            threads: Mutex::default(),
            loaded: Mutex::default(),
            turns: AtomicUsize::new(1),
            alive: AtomicBool::new(true),
        };
        (srv, requests)
    }

    /// The next request the server gets, and its answer.
    async fn asked(srv: &Server, requests: &mut mpsc::UnboundedReceiver<String>, answer: Value) -> Value {
        let r = parse_json(&requests.recv().await.unwrap()).unwrap();
        let tx = srv.answers.lock().unwrap().remove(&r["id"].as_i64().unwrap()).unwrap();
        tx.send(Ok(answer)).unwrap();
        r
    }

    /// A message that comes while the turn is being stopped starts nothing: it waits.
    #[tokio::test]
    async fn a_turn_being_stopped_takes_no_message() {
        crate::asides::tests::replay("codex", async |ctx| {
            let (srv, mut requests) = by_hand();
            let (say, mut live) = mpsc::unbounded_channel();
            let (tx, mut events) = mpsc::unbounded_channel();
            let stop = tokio::sync::Notify::new();
            let mut ctx = TurnCtx { live: Some(&mut live), stop: &stop, ..ctx };
            stop.notify_one();
            let server = async {
                let r = asked(&srv, &mut requests, json!({})).await;
                assert_eq!(r["method"], "turn/interrupt");
                say.send("one more".into()).unwrap();
                tokio::time::sleep(Duration::from_millis(100)).await;
                assert!(requests.try_recv().is_err(), "given to a turn being stopped");
                let over = json!({ "id": "t", "status": "interrupted" });
                tx.send(json!({ "method": "turn/completed", "params": { "turn": over } })).unwrap();
            };
            let turn = follow(&srv, &mut ctx, "th", &mut events, Some("t".into()), vec![]);
            let both = async { tokio::join!(turn, server) };
            let (out, ()) = tokio::time::timeout(Duration::from_secs(5), both).await.unwrap();
            assert!(out.unwrap().stopped);
            assert!(requests.try_recv().is_err());
        })
        .await;
    }

    /// The daemon went before the server answered for a message. The next one takes it as the member's
    /// when the turn shows it, and never sends it again; not shown, it is not taken.
    #[tokio::test]
    async fn a_message_unanswered_at_a_switch_is_taken_when_the_turn_shows_it() {
        let mail = |id: i64| Mail { text: format!("message {id}"), ids: vec![id], upto: id };
        let item =
            |id: i64| json!({ "type": "userMessage", "id": id.to_string(), "content": text_input(&mail(id).text) });
        for status in ["inProgress", "completed"] {
            crate::asides::tests::replay("codex", async |ctx| {
                let (srv, mut requests) = by_hand();
                let (tx, mut events) = mpsc::unbounded_channel();
                let (taken, left) = (Mutex::new(vec![]), Mutex::new(Value::Null));
                let took = |m: &Mail| taken.lock().unwrap().extend(m.ids.clone());
                let keep = |state: Value| *left.lock().unwrap() = state;
                let mut ctx = TurnCtx { taken: &took, handoff: &keep, ..ctx };
                let server = async {
                    assert_eq!(asked(&srv, &mut requests, json!({})).await["method"], "thread/resume");
                    let last = json!({ "id": "t", "status": status, "items": [item(1)] });
                    let r = asked(&srv, &mut requests, json!({ "data": [last] })).await;
                    assert_eq!(r["params"]["itemsView"], "full");
                    if status == "inProgress" {
                        tokio::time::sleep(Duration::from_millis(50)).await;
                        assert_eq!(*taken.lock().unwrap(), [1]);
                        assert_eq!(super::super::carries(&left.lock().unwrap()), [2, 3]);
                        for method in ["item/started", "item/completed"] {
                            tx.send(json!({ "method": method, "params": { "item": item(2) } })).unwrap();
                        }
                        let over = json!({ "id": "t", "status": "completed" });
                        tx.send(json!({ "method": "turn/completed", "params": { "turn": over } })).unwrap();
                    }
                };
                let turn = rejoin(&srv, &mut ctx, "th", &mut events, vec![mail(1), mail(2), mail(3)]);
                let both = async { tokio::join!(turn, server) };
                let (out, ()) = tokio::time::timeout(Duration::from_secs(5), both).await.unwrap();
                assert!(out.unwrap().ok);
                let shown: &[i64] = if status == "inProgress" { &[1, 2] } else { &[1] };
                assert_eq!(*taken.lock().unwrap(), shown);
                assert!(requests.try_recv().is_err(), "sent again");
            })
            .await;
        }
    }

    /// A message is taken once the server has answered for it, not when it was sent: added to the turn,
    /// or as the start of the next when the turn ended just then.
    #[tokio::test]
    async fn a_message_is_taken_when_the_server_answers() {
        crate::asides::tests::replay("codex", async |ctx| {
            let (srv, mut requests) = by_hand();
            let (say, mut live) = mpsc::unbounded_channel();
            let (tx, mut events) = mpsc::unbounded_channel();
            let taken = Mutex::new(vec![]);
            let took = |m: &Mail| taken.lock().unwrap().extend(m.ids.clone());
            let mail = |id: i64| Mail { text: format!("message {id}"), ids: vec![id], upto: id };
            let mut ctx = TurnCtx { live: Some(&mut live), taken: &took, ..ctx };
            let complete = |id: &str| {
                let over = json!({ "id": id, "status": "completed" });
                tx.send(json!({ "method": "turn/completed", "params": { "turn": over } })).unwrap();
            };
            let server = async {
                say.send(mail(1)).unwrap();
                let r = parse_json(&requests.recv().await.unwrap()).unwrap();
                assert_eq!(r["method"], "turn/steer");
                tokio::time::sleep(Duration::from_millis(50)).await;
                assert!(taken.lock().unwrap().is_empty(), "sent, not taken");
                let answer = srv.answers.lock().unwrap().remove(&r["id"].as_i64().unwrap()).unwrap();
                answer.send(Err("the turn is over".into())).unwrap();
                let r = asked(&srv, &mut requests, json!({ "turn": { "id": "next" } })).await;
                assert_eq!((r["method"].as_str(), taken.lock().unwrap().len()), (Some("turn/start"), 0));
                say.send(mail(2)).unwrap();
                assert_eq!(asked(&srv, &mut requests, json!({})).await["method"], "turn/steer");
                tokio::time::sleep(Duration::from_millis(50)).await;
                assert_eq!(*taken.lock().unwrap(), [1, 2]);
                complete("next");
            };
            let turn = follow(&srv, &mut ctx, "th", &mut events, Some("t".into()), vec![]);
            let both = async { tokio::join!(turn, server) };
            let (out, ()) = tokio::time::timeout(Duration::from_secs(5), both).await.unwrap();
            assert!(out.unwrap().ok);
            assert_eq!(*taken.lock().unwrap(), [1, 2], "each once");
            assert!(requests.try_recv().is_err());
        })
        .await;
    }

    /// Its memory shortened in the middle of a turn, the member gets what it kept, in the same turn.
    #[tokio::test]
    async fn a_kept_note_follows_a_shortening() {
        crate::asides::tests::replay("codex", async |ctx| {
            let (srv, mut requests) = by_hand();
            let (tx, mut events) = mpsc::unbounded_channel();
            let mut ctx = TurnCtx { kept: &|| Some("next: the list".into()), ..ctx };
            let server = async {
                for method in ["item/started", "item/completed"] {
                    let item = json!({ "type": "contextCompaction", "id": "c1" });
                    tx.send(json!({ "method": method, "params": { "item": item } })).unwrap();
                }
                let r = asked(&srv, &mut requests, json!({})).await;
                assert_eq!((&r["method"], &r["params"]["expectedTurnId"]), (&json!("turn/steer"), &json!("t")));
                assert_eq!(r["params"]["input"], text_input("next: the list"));
                let over = json!({ "id": "t", "status": "completed" });
                tx.send(json!({ "method": "turn/completed", "params": { "turn": over } })).unwrap();
            };
            let turn = follow(&srv, &mut ctx, "th", &mut events, Some("t".into()), vec![]);
            let both = async { tokio::join!(turn, server) };
            let (out, ()) = tokio::time::timeout(Duration::from_secs(5), both).await.unwrap();
            assert!(out.unwrap().ok);
            assert!(requests.try_recv().is_err(), "once");
        })
        .await;
    }

    /// A new thread is the member's once it has the message, while the turn still runs.
    #[tokio::test]
    async fn a_new_thread_is_reported_with_its_first_turn() {
        crate::asides::tests::replay("codex", async |ctx| {
            let (out, mut requests) = mpsc::unbounded_channel::<String>();
            let srv = Server {
                out,
                process: ServerProcess::default(),
                home: PathBuf::new(),
                next: AtomicI64::new(1),
                answers: Mutex::default(),
                threads: Mutex::default(),
                loaded: Mutex::default(),
                turns: AtomicUsize::new(1),
                alive: AtomicBool::new(true),
            };
            let reported = Mutex::new(vec![]);
            let started = |id: &str| {
                let state = std::fs::read_to_string(ctx.home.join("members/1/codex.json")).unwrap();
                assert_eq!(str_at(&parse_json(&state).unwrap(), "/thread"), Some(id), "else a retry would not take it");
                reported.lock().unwrap().push(id.to_string());
            };
            assert_eq!(ctx.member.id, 1);
            let reports = Mutex::new(vec![]);
            let usage = |r: Option<TokenReport<'_>>, _: Option<ContextUse>| {
                let r = r.unwrap();
                reports.lock().unwrap().push((r.model.map(String::from), r.first.input, r.total.input));
            };
            let mut turn_ctx = TurnCtx { started: &started, usage: &usage, ..ctx };
            let server = async {
                while let Some(r) = requests.recv().await {
                    let r = parse_json(&r).unwrap();
                    let method = str_at(&r, "/method").unwrap();
                    let answer = match method {
                        "thread/start" => json!({ "thread": { "id": "th" }, "model": "server-model" }),
                        "turn/start" => json!({ "turn": { "id": "t" } }),
                        _ => json!({}),
                    };
                    assert!(reported.lock().unwrap().is_empty(), "before it has the message");
                    let tx = srv.answers.lock().unwrap().remove(&r["id"].as_i64().unwrap()).unwrap();
                    tx.send(Ok(answer)).unwrap();
                    if method == "turn/start" {
                        break;
                    }
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
                assert_eq!(*reported.lock().unwrap(), ["th"], "at once, not at the turn's end");
                let report = |turn: &str| json!({"method":"thread/tokenUsage/updated","params":{
                    "threadId":"th","turnId":turn,"tokenUsage":{"last":{"inputTokens":3},"total":{"inputTokens":103}}
                }});
                srv.dispatch(json!({"method":"model/rerouted","params":{"threadId":"th","turnId":"previous","toModel":"old"}}));
                srv.dispatch(report("previous"));
                srv.dispatch(report("t"));
                srv.dispatch(json!({"method":"model/rerouted","params":{"threadId":"th","turnId":"t","toModel":"other"}}));
                srv.dispatch(report("t"));
                let done = json!({ "id": "t", "status": "completed", "error": null });
                let done = json!({ "method": "turn/completed", "params": { "threadId": "th", "turn": done } });
                srv.threads.lock().unwrap()["th"].send(done).unwrap();
            };
            let (out, ()) = tokio::join!(turn(&srv, &mut turn_ctx), server);
            assert_eq!(out.unwrap().session.as_deref(), Some("th"));
            assert_eq!(*reports.lock().unwrap(), [(Some("server-model".into()), 3, 103), (Some("other".into()), 3, 103)]);
        })
        .await;
    }

    #[test]
    fn token_reports() {
        let report = |input: i64, cached: i64, output: i64| {
            json!({"last":{"cacheWriteInputTokens":0,"cachedInputTokens":81280,"inputTokens":81402,"outputTokens":194,
                "reasoningOutputTokens":38,"totalTokens":81596},"modelContextWindow":258400,
                "total":{"cacheWriteInputTokens":0,"cachedInputTokens":cached,"inputTokens":input,"outputTokens":output,
                "reasoningOutputTokens":212,"totalTokens":input + output}})
        };
        let (total, last, context) = token_usage(&report(1502370, 1395456, 4851)).unwrap();
        assert_eq!(last, Usage { input: 122, cache_read: 81280, cache_write: 0, output: 194 });
        assert_eq!(total, Usage { input: 106914, cache_read: 1395456, cache_write: 0, output: 4851 });
        assert_eq!(context, Some(ContextUse { used: 81596, size: Some(258400) }));
        let (later, _, _) = token_usage(&report(1590000, 1480000, 5000)).unwrap();
        assert_eq!(later.since(&total), Usage { input: 3086, cache_read: 84544, cache_write: 0, output: 149 });
        assert!(token_usage(&json!({})).is_none());
    }

    use super::*;

    /// The summary comes at the project's number of tokens, or when Codex itself makes one.
    #[tokio::test]
    async fn a_thread_is_told_when_to_summarise() {
        crate::asides::tests::replay("codex", async |ctx| {
            let limit = || thread_params(&ctx)["config"]["model_auto_compact_token_limit"].as_u64();
            assert_eq!((limit(), state_of(&ctx, "t")["memory"].as_u64()), (Some(150_000), Some(150_000)));
            std::fs::create_dir(ctx.cwd.join(".quattro")).unwrap();
            std::fs::write(ctx.cwd.join(".quattro/settings.json"), r#"{ "memory": 0 }"#).unwrap();
            assert_eq!((limit(), state_of(&ctx, "t")["memory"].as_u64()), (None, None));
        })
        .await;
    }

    #[test]
    fn extra_arguments_follow_quattros() {
        let args = server_args("ws://127.0.0.1:1", Path::new("t"), &["-c".into(), "x=1".into()]);
        assert_eq!(
            args,
            [
                "app-server",
                "--listen",
                "ws://127.0.0.1:1",
                "--ws-auth",
                "capability-token",
                "--ws-token-file",
                "t",
                "-c",
                "x=1"
            ]
        );
    }

    #[test]
    fn what_items_show() {
        let cmd = json!({"type":"commandExecution","command":"cargo test --all\nmore"});
        assert_eq!(activity(&cmd, false).map(|a| a.line).as_deref(), Some("shell: cargo test --all"));
        assert_eq!(activity(&cmd, false).unwrap().action, crate::model::Action::new("run", "cargo test --all"));
        assert_eq!(activity(&cmd, true), None);
        let msg = json!({"type":"agentMessage","text":"done.\nmore"});
        assert_eq!(activity(&msg, true).map(|a| a.line).as_deref(), Some("done."));
        let edit = json!({"type":"fileChange","changes":[{"path":"src/a.rs"}]});
        assert_eq!(activity(&edit, false).map(|a| a.line).as_deref(), Some("edit: src/a.rs"));
    }

    #[test]
    fn how_turns_ended() {
        // as turn/completed and thread/turns/list give them
        let done = json!({"id":"t1","status":"completed"});
        assert!(ended(&done, false, None).ok);
        assert_eq!(ended(&done, false, Some("rate limited".into())).error.as_deref(), Some("rate limited"));
        let cut = json!({"id":"t1","status":"interrupted"});
        assert!(ended(&cut, true, None).stopped);
        assert_eq!(ended(&cut, false, None).error.as_deref(), Some("the turn ended interrupted"));
        let failed = json!({"id":"t1","status":"failed","error":{"message":"model overloaded\nretry later"}});
        assert_eq!(ended(&failed, false, None).error.as_deref(), Some("model overloaded"));
    }
}
