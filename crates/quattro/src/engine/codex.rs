//! Codex members run as threads on one Codex app-server (`codex app-server`, JSON-RPC over
//! stdio) that the daemon starts once and keeps: one thread per member while its setup is
//! unchanged. A turn is `turn/start` on the member's thread, followed through the server's
//! notifications until `turn/completed`; messages that arrive meanwhile are added to the running
//! turn with `turn/steer`.
//!
//! The protocol (codex-cli 0.170): requests `{id, method, params}`, answers `{id, result | error}`,
//! notifications `{method, params}` (no `jsonrpc` field). Thread and turn notifications name
//! their `threadId`, which is how they reach the turn that waits for them.

use std::collections::{HashMap, HashSet};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use anyhow::{Context, Result, anyhow, bail};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio::sync::{mpsc, oneshot};

use super::{Outcome, TurnCtx, describe_tool, log, one_line, parse_json, str_at};

/// A turn longer than this is stopped.
const MAX_TURN: Duration = Duration::from_secs(3 * 60 * 60);
/// How long the server may take to answer a request.
const ANSWER: Duration = Duration::from_secs(90);

/// The app-server process and what is waiting on it.
struct Server {
    out: mpsc::UnboundedSender<String>,
    next: AtomicI64,
    answers: Mutex<HashMap<i64, oneshot::Sender<Result<Value, String>>>>,
    /// thread id -> the turn following it
    threads: Mutex<HashMap<String, mpsc::UnboundedSender<Value>>>,
    /// threads started or resumed by this process (others must be resumed first)
    loaded: Mutex<HashSet<String>>,
    /// turns on this server (counted while the server slot is held, so parking cannot race one)
    turns: AtomicUsize,
    alive: AtomicBool,
}

fn slot() -> &'static tokio::sync::Mutex<Option<Arc<Server>>> {
    static SERVER: OnceLock<tokio::sync::Mutex<Option<Arc<Server>>>> = OnceLock::new();
    SERVER.get_or_init(|| tokio::sync::Mutex::new(None))
}

/// The running app-server, started on first use (and again if it went down or was put away),
/// with a turn counted on it.
async fn server(path: &str) -> Result<Arc<Server>> {
    let mut slot = slot().lock().await;
    if let Some(s) = slot.as_ref().filter(|s| s.alive.load(Ordering::SeqCst)) {
        s.turns.fetch_add(1, Ordering::SeqCst);
        return Ok(s.clone());
    }
    let mut cmd = Command::new("codex");
    cmd.arg("app-server")
        .env("PATH", path)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    let mut child = cmd.spawn().context("starting codex app-server (is Codex installed and on PATH?)")?;
    let mut stdin = child.stdin.take().context("no stdin")?;
    let stdout = child.stdout.take().context("no stdout")?;
    let (tx, mut rx) = mpsc::unbounded_channel::<String>();
    let srv = Arc::new(Server {
        out: tx,
        next: AtomicI64::new(1),
        answers: Mutex::new(HashMap::new()),
        threads: Mutex::new(HashMap::new()),
        loaded: Mutex::new(HashSet::new()),
        turns: AtomicUsize::new(0),
        alive: AtomicBool::new(true),
    });
    tokio::spawn(async move {
        // an empty line asks the writer to end: stdin closes and the app-server exits
        while let Some(line) = rx.recv().await {
            if line.is_empty()
                || stdin.write_all(line.as_bytes()).await.is_err()
                || stdin.write_all(b"\n").await.is_err()
            {
                break;
            }
        }
    });
    let reader = srv.clone();
    tokio::spawn(async move {
        let mut lines = BufReader::new(stdout).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            if let Some(v) = parse_json(&line) {
                reader.dispatch(v);
            }
        }
        // the process is gone: everyone waiting learns it
        reader.alive.store(false, Ordering::SeqCst);
        reader.answers.lock().unwrap_or_else(|e| e.into_inner()).clear();
        reader.threads.lock().unwrap_or_else(|e| e.into_inner()).clear();
        let _ = child.wait().await;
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
    srv.turns.fetch_add(1, Ordering::SeqCst);
    *slot = Some(srv.clone());
    Ok(srv)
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

    fn notify(&self, method: &str, params: Value) {
        let _ = self.out.send(json!({ "method": method, "params": params }).to_string());
    }
}

fn text_input(text: &str) -> Value {
    json!([{ "type": "text", "text": text, "text_elements": [] }])
}

/// What a thread was started with: a different one needs a new thread.
fn setup_of(ctx: &TurnCtx) -> String {
    let mut h = Sha256::new();
    for part in [ctx.system, ctx.member.model.as_deref().unwrap_or("")] {
        h.update(part.as_bytes());
        h.update([0]);
    }
    h.finalize().iter().map(|b| format!("{b:02x}")).collect()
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
    if let Some(m) = &ctx.member.model {
        p["model"] = m.clone().into();
    }
    p
}

/// The member's thread on this server: its own (resumed if this server has not loaded it) when
/// the setup is unchanged, else a new one.
async fn thread(srv: &Server, ctx: &TurnCtx<'_>) -> Result<String> {
    let state = ctx.home.join("members").join(ctx.member.id.to_string()).join("codex.json");
    let setup = setup_of(ctx);
    let saved = std::fs::read_to_string(&state).ok().and_then(|t| parse_json(&t));
    let same = ctx.session.filter(|s| {
        saved.as_ref().is_some_and(|v| str_at(v, "/thread") == Some(*s) && str_at(v, "/setup") == Some(&setup))
    });
    let id = match same {
        Some(id) if srv.loaded.lock().unwrap_or_else(|e| e.into_inner()).contains(id) => id.to_string(),
        Some(id) => {
            let mut p = thread_params(ctx);
            p["threadId"] = id.into();
            p["excludeTurns"] = true.into();
            match srv.call("thread/resume", p).await {
                Ok(_) => {
                    log(ctx.log, "--- codex: resumed the member's thread ---");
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
    srv.loaded.lock().unwrap_or_else(|e| e.into_inner()).insert(id.clone());
    std::fs::create_dir_all(state.parent().unwrap_or(ctx.home))?;
    std::fs::write(&state, json!({ "thread": id, "setup": setup }).to_string())?;
    Ok(id)
}

async fn start_thread(srv: &Server, ctx: &TurnCtx<'_>) -> Result<String> {
    if let Some(old) = ctx.session {
        let _ = srv.call("thread/archive", json!({ "threadId": old })).await;
    }
    let r = srv.call("thread/start", thread_params(ctx)).await?;
    let id = str_at(&r, "/thread/id").context("thread/start returned no thread id")?.to_string();
    let _ = srv
        .call(
            "thread/name/set",
            json!({ "threadId": id, "name": format!("quattro · {} · {}", ctx.group_name, ctx.member.name) }),
        )
        .await;
    log(ctx.log, "--- codex: a new thread ---");
    Ok(id)
}

async fn start_turn(srv: &Server, ctx: &TurnCtx<'_>, thread: &str, text: &str) -> Result<String> {
    let mut p = json!({ "threadId": thread, "input": text_input(text) });
    if let Some(e) = &ctx.member.effort {
        p["effort"] = e.clone().into();
    }
    let r = srv.call("turn/start", p).await?;
    Ok(str_at(&r, "/turn/id").context("turn/start returned no turn id")?.to_string())
}

/// Runs the member's turn on its thread.
pub async fn run_turn(mut ctx: TurnCtx<'_>) -> Result<Outcome> {
    let path = ctx.env.iter().find(|(k, _)| k == "PATH").map(|(_, v)| v.clone()).unwrap_or_default();
    let srv = server(&path).await?;
    let out = turn(&srv, &mut ctx).await;
    srv.turns.fetch_sub(1, Ordering::SeqCst);
    out
}

async fn turn(srv: &Server, ctx: &mut TurnCtx<'_>) -> Result<Outcome> {
    let thread = thread(srv, ctx).await?;
    std::fs::write(ctx.run_dir.join("prompt.md"), ctx.prompt)?;
    let (tx, mut events) = mpsc::unbounded_channel();
    srv.threads.lock().unwrap_or_else(|e| e.into_inner()).insert(thread.clone(), tx);
    let out = follow(srv, ctx, &thread, &mut events).await;
    srv.threads.lock().unwrap_or_else(|e| e.into_inner()).remove(&thread);
    let mut out = out?;
    out.session = Some(thread);
    Ok(out)
}

async fn follow(
    srv: &Server,
    ctx: &mut TurnCtx<'_>,
    thread: &str,
    events: &mut mpsc::UnboundedReceiver<Value>,
) -> Result<Outcome> {
    let mut out = Outcome::default();
    let mut turn = start_turn(srv, ctx, thread, ctx.prompt).await?;
    let started = Instant::now();
    let mut stopping = false;
    let mut last_error: Option<String> = None;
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
            Some(text) = incoming => {
                log(ctx.log, &format!("--- live input ---\n{text}"));
                let steer = json!({ "threadId": thread, "expectedTurnId": turn, "input": text_input(&text) });
                if srv.call("turn/steer", steer).await.is_err() {
                    // the turn ended just now: the message starts the next one, which this run follows
                    turn = start_turn(srv, ctx, thread, &text).await?;
                }
            }
            ev = events.recv() => {
                let Some(v) = ev else { bail!("codex app-server stopped during the turn") };
                log(ctx.log, &v.to_string());
                let method = str_at(&v, "/method").unwrap_or("");
                let p = &v["params"];
                match method {
                    "item/started" | "item/completed" => {
                        if let Some(a) = activity(&p["item"], method == "item/completed") {
                            out.did_work = true;
                            (ctx.activity)(a);
                        }
                    }
                    "error" if p.get("willRetry").and_then(Value::as_bool) != Some(true) => {
                        last_error = str_at(p, "/error/message").map(|m| one_line(m, 300));
                    }
                    "turn/completed" if str_at(p, "/turn/id") == Some(turn.as_str()) => {
                        // over, unless messages arrived just now: then a turn goes on with them
                        if let Some(rx) = ctx.live.as_mut() {
                            rx.close();
                            let queued: Vec<String> = std::iter::from_fn(|| rx.try_recv().ok()).collect();
                            if !queued.is_empty() && !stopping {
                                let text = queued.join("\n\n");
                                log(ctx.log, &format!("--- live input ---\n{text}"));
                                turn = start_turn(srv, ctx, thread, &text).await?;
                                continue;
                            }
                        }
                        match str_at(p, "/turn/status") {
                            Some("completed") => {
                                out.ok = last_error.is_none();
                                out.error = last_error;
                            }
                            Some("interrupted") if stopping => out.stopped = true,
                            other => {
                                out.error = Some(
                                    str_at(p, "/turn/error/message")
                                        .map(|m| one_line(m, 300))
                                        .or(last_error)
                                        .unwrap_or_else(|| format!("the turn ended {}", other.unwrap_or("unexpectedly"))),
                                );
                            }
                        }
                        return Ok(out);
                    }
                    _ => {}
                }
            }
            _ = tokio::time::sleep(MAX_TURN.saturating_sub(started.elapsed())) => {
                let _ = srv.call("turn/interrupt", json!({ "threadId": thread, "turnId": turn })).await;
                out.error = Some(format!("the turn ran longer than {} minutes", MAX_TURN.as_secs() / 60));
                return Ok(out);
            }
        }
    }
}

/// What a thread item shows the agent doing.
fn activity(item: &Value, completed: bool) -> Option<String> {
    match str_at(item, "/type")? {
        "commandExecution" if !completed => Some(describe_tool("shell", Some(item))),
        "fileChange" if !completed => {
            let path = item.pointer("/changes/0/path").and_then(Value::as_str);
            Some(path.map_or_else(|| "editing files".into(), |p| format!("edit: {p}")))
        }
        "mcpToolCall" if !completed => Some(format!("mcp: {}", str_at(item, "/tool").unwrap_or("tool"))),
        "webSearch" if !completed => Some(describe_tool("web search", Some(item))),
        "reasoning" if !completed => Some("thinking".into()),
        "agentMessage" if completed => str_at(item, "/text").filter(|t| !t.trim().is_empty()).map(|t| one_line(t, 120)),
        _ => None,
    }
}

/// No Codex member is working: put the app-server away (threads are resumed when it restarts).
pub async fn park() {
    let mut slot = slot().lock().await;
    if slot.as_ref().is_some_and(|s| s.turns.load(Ordering::SeqCst) == 0)
        && let Some(s) = slot.take()
    {
        s.alive.store(false, Ordering::SeqCst);
        let _ = s.out.send(String::new());
    }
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
    use super::*;

    #[test]
    fn what_items_show() {
        let cmd = json!({"type":"commandExecution","command":"cargo test --all\nmore"});
        assert_eq!(activity(&cmd, false).as_deref(), Some("shell: cargo test --all"));
        assert_eq!(activity(&cmd, true), None);
        let msg = json!({"type":"agentMessage","text":"done.\nmore"});
        assert_eq!(activity(&msg, true).as_deref(), Some("done."));
        let edit = json!({"type":"fileChange","changes":[{"path":"src/a.rs"}]});
        assert_eq!(activity(&edit, false).as_deref(), Some("edit: src/a.rs"));
    }
}
