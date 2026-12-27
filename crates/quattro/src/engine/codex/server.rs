//! Start, connect to and park the shared Codex app-server.

use anyhow::{Context, Result, anyhow};

use crate::engine::{parse_json, str_at};
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tokio::process::Command;
use tokio::sync::{mpsc, oneshot};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;

/// How long the server may take to answer a request.
const ANSWER: Duration = Duration::from_secs(90);

/// How long a new server may take to listen.
const START: Duration = Duration::from_secs(20);

/// The app-server and the daemon's connection to it.
pub(super) struct Server {
    /// frames to send; an empty one closes the connection
    out: mpsc::UnboundedSender<String>,
    /// the server process (ended when the server is put away)
    process: ServerProcess,
    home: PathBuf,
    next: AtomicI64,
    answers: Mutex<HashMap<i64, oneshot::Sender<Result<Value, String>>>>,
    /// thread id -> the turn following it
    pub(super) threads: Mutex<HashMap<String, mpsc::UnboundedSender<Value>>>,
    /// Threads started or resumed on this connection and the model the server
    /// returned, including for later turns that skip thread/resume.
    pub(super) loaded: Mutex<HashMap<String, Option<String>>>,
    /// turns on this server (counted while the server slot is held, so parking cannot race one)
    pub(super) turns: AtomicUsize,
    pub(super) alive: AtomicBool,
}

pub(super) fn slot() -> &'static tokio::sync::Mutex<Option<Arc<Server>>> {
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
pub(super) async fn server(home: &Path, path: &str) -> Result<Arc<Server>> {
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
    let launch = crate::engine::launch::get("codex");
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
pub(in crate::engine) fn preview(
    launch: &crate::engine::launch::Launch,
    home: &Path,
    env: &[(String, String)],
) -> crate::engine::launch::Parts {
    let mut before = vec![launch.program("codex")];
    before.extend(server_args("ws://127.0.0.1:<free port>", &token_file(home), &[]));
    let path: Vec<(String, String)> = env.iter().filter(|(k, _)| k == "PATH").cloned().collect();
    crate::engine::launch::Parts {
        before,
        after: vec![],
        env: crate::engine::launch::preview_env(&path, &[], launch),
        notes: vec![
            crate::engine::launch::Note::new(
                "launch_note_codex_shared",
                "One app-server serves every Codex member: a member's folder, model and effort go with its thread and turns (thread/start, turn/start).",
            ),
            crate::engine::launch::Note::new(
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
    pub(super) fn dispatch(&self, v: Value) {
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

    pub(super) async fn call(&self, method: &str, params: Value) -> Result<Value> {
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

    pub(super) fn loaded_thread(&self, thread: &str, response: &Value) {
        let model = str_at(response, "/model").map(String::from);
        self.loaded.lock().unwrap_or_else(|e| e.into_inner()).insert(thread.to_string(), model);
    }

    pub(super) fn notify(&self, method: &str, params: Value) {
        let _ = self.out.send(json!({ "method": method, "params": params }).to_string());
    }
}

/// No Codex member is working: put the app-server away (threads are resumed when it restarts).
pub(in crate::engine) async fn park() {
    let mut slot = slot().lock().await;
    if slot.as_ref().is_some_and(|s| s.turns.load(Ordering::SeqCst) == 0)
        && let Some(s) = slot.take()
    {
        put_away(&s).await;
    }
}

/// A daemon starting with no Codex turn to follow on: a server a previous one left running (it
/// answers with the token, so it is ours) is put away.
pub(crate) async fn end_left(home: &Path) {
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

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use crate::engine::parse_json;
    use serde_json::Value;
    use std::path::{Path, PathBuf};
    use std::sync::Mutex;
    use std::sync::atomic::{AtomicBool, AtomicI64, AtomicUsize};
    use tokio::sync::mpsc;

    #[test]
    fn a_pid_alone_cannot_identify_a_server_after_timeout_or_disconnect() {
        let pid = std::process::id();
        let started = process_start(pid).unwrap();
        assert!(ServerProcess { pid, started: Some(started) }.still_running());
        assert!(!ServerProcess { pid, started: Some(started - 1) }.still_running());
        assert!(!ServerProcess { pid, started: None }.still_running());
    }

    pub(in crate::engine::codex) fn by_hand() -> (Server, mpsc::UnboundedReceiver<String>) {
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

    pub(in crate::engine::codex) fn answer_request(srv: &Server, request: &Value, result: Result<Value, String>) {
        let id = request["id"].as_i64().unwrap();
        srv.answers.lock().unwrap().remove(&id).unwrap().send(result).unwrap();
    }

    /// The next request the server gets, and its answer.
    pub(in crate::engine::codex) async fn asked(
        srv: &Server,
        requests: &mut mpsc::UnboundedReceiver<String>,
        answer: Value,
    ) -> Value {
        let r = parse_json(&requests.recv().await.unwrap()).unwrap();
        answer_request(srv, &r, Ok(answer));
        r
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
}
