//! Which models (and reasoning efforts) each engine offers, asked from the engine's own
//! CLI the way it reports them — never from provider APIs, never touching credentials:
//!   claude — `claude -p --input-format stream-json` + a `list_models` control request
//!   codex  — `codex app-server`, JSON-RPC `initialize` then `model/list`
//!   agy    — `agy acp`, `session/new`; models come back in the session's options
//! Results are cached per engine (in memory and in `<home>/models.json`, so a restart answers
//! at once). The daemon probes every engine at start and again every TTL; a stale entry is
//! still served while a background probe replaces it. Only a never-seen engine waits.

use super::Engine;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Mutex;
use std::time::{Duration, SystemTime};

use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Child;

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct ModelInfo {
    pub id: String,
    pub label: String,
    pub description: Option<String>,
    pub default: bool,
    /// Reasoning efforts this model accepts (empty: the engine has no effort setting for it).
    pub efforts: Vec<String>,
    pub default_effort: Option<String>,
}

const TTL: Duration = Duration::from_secs(30 * 60);
const PROBE_TIMEOUT: Duration = Duration::from_secs(45);

#[derive(Serialize, Deserialize, Clone)]
struct Entry {
    at: SystemTime,
    models: Vec<ModelInfo>,
}

#[derive(Default)]
struct Cache {
    file: Option<PathBuf>,
    entries: HashMap<String, Entry>,
    probing: Vec<String>,
    /// The last failed probe per engine (when, why): not retried before TTL unless asked.
    failures: HashMap<String, (SystemTime, String)>,
}

/// Whether an engine can be used on this machine (for pickers: "未安装" instead of a failed turn).
#[derive(Serialize)]
pub struct EngineStatus {
    pub id: &'static str,
    pub available: bool,
    /// the engine's CLI is not on this machine
    pub missing: bool,
    pub error: Option<String>,
}

pub fn status() -> Vec<EngineStatus> {
    with(|c| {
        Engine::names()
            .map(|id| {
                let ok = c.entries.get(id).is_some_and(|e| !e.models.is_empty());
                let error = if ok { None } else { c.failures.get(id).map(|(_, why)| why.clone()) };
                let missing = error.as_deref().is_some_and(missing);
                EngineStatus { id, available: ok, missing, error }
            })
            .collect()
    })
}

/// Whether a probe failed because the engine's CLI was not found.
fn missing(why: &str) -> bool {
    why.contains("is it installed")
}

fn failed_recently(c: &Cache, engine: &str) -> Option<String> {
    c.failures.get(engine).filter(|(at, _)| at.elapsed().unwrap_or(TTL) < TTL).map(|(_, why)| why.clone())
}

static CACHE: Mutex<Option<Cache>> = Mutex::new(None);

fn with<T>(f: impl FnOnce(&mut Cache) -> T) -> T {
    f(crate::daemon::lock::lock(&CACHE).get_or_insert_with(Cache::default))
}

/// Loads the saved lists and keeps every engine's list fresh for the daemon's lifetime.
pub fn start(home: &Path) {
    let file = home.join("models.json");
    let saved: HashMap<String, Entry> =
        std::fs::read(&file).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
    with(|c| {
        c.file = Some(file);
        c.entries = saved;
    });
    tokio::spawn(async {
        loop {
            for engine in Engine::all() {
                let name = engine.name();
                let fresh = with(|c| {
                    c.entries.get(name).is_some_and(|e| e.at.elapsed().unwrap_or(TTL) < TTL)
                        || failed_recently(c, name).is_some()
                });
                if !fresh {
                    let _ = fetch(engine).await; // an engine that is not installed just stays empty
                }
            }
            tokio::time::sleep(Duration::from_secs(60)).await;
        }
    });
}

/// The engine's models: cached when possible (stale entries refresh in the background).
pub async fn list(engine: &str, refresh: bool) -> Result<Vec<ModelInfo>> {
    let kind = Engine::parse(engine).with_context(|| format!("unknown engine {engine:?}"))?;
    // an engine that just failed (usually: not installed) answers from memory instead of probing again
    if !refresh
        && let Some(why) = with(|c| (!c.entries.contains_key(engine)).then(|| failed_recently(c, engine)).flatten())
    {
        bail!("{why}");
    }
    if !refresh && let Some(e) = with(|c| c.entries.get(engine).cloned()) {
        if e.at.elapsed().unwrap_or(TTL) >= TTL {
            tokio::spawn(async move {
                let _ = fetch(kind).await;
            });
        }
        return Ok(e.models);
    }
    fetch(kind).await
}

/// Forgets what was learned of the engine (its launch setting changed: what the old command
/// listed says nothing of the new one) and probes it again.
pub async fn reprobe(kind: Engine) -> Result<Vec<ModelInfo>> {
    let engine = kind.name();
    with(|c| {
        c.entries.remove(engine);
        c.failures.remove(engine);
    });
    fetch(kind).await
}

/// Probes every engine again, now (Settings → 重新检查): a failure is not left for the TTL.
pub async fn reprobe_all() {
    futures_util::future::join_all(Engine::all().map(fetch)).await;
}

/// Probes the engine and stores the result (one probe per engine at a time).
async fn fetch(engine: Engine) -> Result<Vec<ModelInfo>> {
    fetch_with(engine.name(), async {
        match timed_probe(engine).await {
            // Not found: it may have been installed since the PATH was worked out.
            Err(e) if missing(&format!("{e:#}")) && crate::runtime::user_path::renew().await => {
                timed_probe(engine).await
            }
            r => r,
        }
    })
    .await
}

async fn fetch_with(engine: &str, probe: impl Future<Output = Result<Vec<ModelInfo>>>) -> Result<Vec<ModelInfo>> {
    // A disconnected HTTP client can drop the future at any await.
    struct Probing<'a>(&'a str);
    impl Drop for Probing<'_> {
        fn drop(&mut self) {
            with(|c| c.probing.retain(|e| e != self.0));
        }
    }

    let busy = with(|c| {
        let busy = c.probing.iter().any(|e| e == engine);
        if !busy {
            c.probing.push(engine.to_string());
        }
        busy
    });
    if busy {
        // another probe is running: wait for it instead of starting a second CLI
        for _ in 0..(PROBE_TIMEOUT.as_millis() / 250) {
            tokio::time::sleep(Duration::from_millis(250)).await;
            if !with(|c| c.probing.iter().any(|e| e == engine)) {
                break;
            }
        }
        return with(|c| c.entries.get(engine).map(|e| e.models.clone())).context("model probe failed");
    }
    let _probing = Probing(engine);
    let result = probe.await;
    with(|c| {
        match &result {
            Ok(_) => {
                c.failures.remove(engine);
            }
            Err(e) => {
                c.failures.insert(engine.to_string(), (SystemTime::now(), format!("{e:#}")));
            }
        }
        if let Ok(models) = &result {
            c.entries.insert(engine.to_string(), Entry { at: SystemTime::now(), models: models.clone() });
            if let (Some(file), Ok(json)) = (&c.file, serde_json::to_vec(&c.entries)) {
                let _ = std::fs::write(file, json);
            }
        }
    });
    result
}

async fn timed_probe(engine: Engine) -> Result<Vec<ModelInfo>> {
    tokio::time::timeout(PROBE_TIMEOUT, probe(engine))
        .await
        .with_context(|| format!("{} did not list its models within {}s", engine.name(), PROBE_TIMEOUT.as_secs()))
        .and_then(|r| r)
}

async fn probe(engine: Engine) -> Result<Vec<ModelInfo>> {
    match engine {
        Engine::Claude => claude().await,
        Engine::Codex => codex().await,
        Engine::Agy => agy().await,
    }
}

// ---------------------------------------------------------------- process plumbing

/// A line-oriented JSON conversation with a child process over stdin/stdout.
pub(crate) struct Session {
    #[cfg(windows)]
    _job: Option<win32job::Job>,
    #[cfg(unix)]
    group: bool,
    child: Child,
    lines: tokio::io::Lines<BufReader<tokio::process::ChildStdout>>,
}

#[cfg(unix)]
impl Drop for Session {
    fn drop(&mut self) {
        if self.group
            && let Some(pid) = self.child.id().and_then(|id| i32::try_from(id).ok()).filter(|id| *id > 0)
        {
            // SAFETY: the unreaped child leads a private process group created below.
            #[expect(unsafe_code, reason = "killing the probe process group requires a Unix signal")]
            unsafe {
                libc::killpg(pid, libc::SIGKILL);
            }
        }
    }
}

impl Session {
    /// Starts an engine's CLI (`engine`: its usual name) as its launch setting says (the
    /// executable, a wrapper's arguments and the variables; the arguments that follow Quattro's are
    /// for the engine's sessions only).
    pub(crate) async fn start(engine: &str, args: &[&str]) -> Result<Self> {
        let launch = crate::engine::launch::get(engine);
        let program = launch.program(engine);
        let cmd = launch.command(engine, args.iter().copied()).await;
        // agy usage never exits. Its wrapper and children must end even when the caller times out.
        Self::spawn(cmd, engine == "agy" && args.first() == Some(&"usage"))
            .with_context(|| format!("starting {program} (is it installed and on PATH?)"))
    }

    fn spawn(mut cmd: tokio::process::Command, tree: bool) -> Result<Self> {
        cmd.current_dir(std::env::temp_dir())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        #[cfg(unix)]
        if tree {
            cmd.process_group(0);
        }
        let mut child = cmd.spawn()?;
        #[cfg(windows)]
        let job =
            tree.then(|| crate::wakeups::job_of(&child).context("cannot manage the usage process tree")).transpose()?;
        let lines = BufReader::new(child.stdout.take().context("no stdout")?).lines();
        Ok(Self {
            child,
            lines,
            #[cfg(windows)]
            _job: job,
            #[cfg(unix)]
            group: tree,
        })
    }

    pub(crate) async fn send(&mut self, v: &Value) -> Result<()> {
        let stdin = self.child.stdin.as_mut().context("no stdin")?;
        stdin.write_all(format!("{v}\n").as_bytes()).await?;
        stdin.flush().await?;
        Ok(())
    }

    /// Reads lines until one satisfies `pick`.
    pub(crate) async fn until<T>(&mut self, mut pick: impl FnMut(&Value) -> Option<T>) -> Result<T> {
        while let Some(line) = self.lines.next_line().await? {
            if let Ok(v) = serde_json::from_str::<Value>(&line)
                && let Some(t) = pick(&v)
            {
                return Ok(t);
            }
        }
        bail!("the process exited before answering")
    }
}

fn strs(v: &Value) -> Vec<String> {
    v.as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default()
}
fn str_at<'a>(v: &'a Value, p: &str) -> Option<&'a str> {
    v.pointer(p).and_then(Value::as_str)
}

// ---------------------------------------------------------------- claude

async fn claude() -> Result<Vec<ModelInfo>> {
    let mut s = Session::start(
        "claude",
        &["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose"],
    )
    .await?;
    s.send(
        &json!({ "type": "control_request", "request_id": "quattro-models", "request": { "subtype": "list_models" } }),
    )
    .await?;
    let resp = s
        .until(|v| {
            (v["type"] == "control_response" && str_at(v, "/response/request_id") == Some("quattro-models"))
                .then(|| v["response"].clone())
        })
        .await?;
    if resp["subtype"] != "success" {
        bail!("claude: {}", str_at(&resp, "/error").unwrap_or("list_models failed"));
    }
    let list = resp.pointer("/response/models").and_then(Value::as_array).cloned().unwrap_or_default();
    // "default" is not a model of its own: it marks which real model is the default.
    let default_model =
        list.iter().find(|m| m["value"] == "default").and_then(|m| str_at(m, "/resolvedModel")).map(String::from);
    Ok(list
        .iter()
        .filter(|m| m["value"] != "default" && m["disabled"] != true)
        .map(|m| {
            // Key rows by the versioned model id (claude-opus-5-5), not the alias (opus).
            let id = str_at(m, "/resolvedModel").or(str_at(m, "/value")).unwrap_or_default().to_string();
            ModelInfo {
                default: default_model.is_some() && str_at(m, "/resolvedModel").map(String::from) == default_model,
                label: str_at(m, "/displayName").unwrap_or(&id).to_string(),
                description: str_at(m, "/description").map(String::from),
                efforts: if m["supportsEffort"] == true { strs(&m["supportedEffortLevels"]) } else { vec![] },
                default_effort: None,
                id,
            }
        })
        .collect())
}

// ---------------------------------------------------------------- codex

async fn codex() -> Result<Vec<ModelInfo>> {
    let mut s = Session::start("codex", &["app-server"]).await?;
    s.send(&json!({ "id": 1, "method": "initialize", "params": { "clientInfo": { "name": "quattro", "version": env!("CARGO_PKG_VERSION") } } })).await?;
    s.until(|v| (v["id"] == 1).then_some(())).await?;
    s.send(&json!({ "method": "initialized" })).await?;
    s.send(&json!({ "id": 2, "method": "model/list", "params": { "limit": 100, "includeHidden": false } })).await?;
    let resp = s.until(|v| (v["id"] == 2).then(|| v.clone())).await?;
    if let Some(e) = resp.get("error") {
        bail!("codex: {}", str_at(e, "/message").unwrap_or("model/list failed"));
    }
    let data = resp.pointer("/result/data").and_then(Value::as_array).cloned().unwrap_or_default();
    Ok(data
        .iter()
        .filter(|m| m["hidden"] != true)
        .map(|m| {
            let id = str_at(m, "/model").or(str_at(m, "/id")).unwrap_or_default().to_string();
            let efforts = m["supportedReasoningEfforts"]
                .as_array()
                .map(|a| a.iter().filter_map(|e| str_at(e, "/reasoningEffort").map(String::from)).collect())
                .unwrap_or_default();
            ModelInfo {
                label: str_at(m, "/displayName").unwrap_or(&id).to_string(),
                description: str_at(m, "/description").map(String::from),
                default: m["isDefault"] == true,
                efforts,
                default_effort: str_at(m, "/defaultReasoningEffort").map(String::from),
                id,
            }
        })
        .collect())
}

// ---------------------------------------------------------------- agy (Antigravity, ACP)

const LEVELS: &[&str] = &["none", "minimal", "low", "medium", "high", "xhigh", "max"];

/// `gemini-4-neon-high` → (`gemini-4-neon`, `high`).
fn split_level(id: &str) -> (&str, Option<&str>) {
    for l in LEVELS {
        if let Some(base) = id.strip_suffix(&format!("-{l}")) {
            return (base, Some(l));
        }
    }
    (id, None)
}

async fn agy() -> Result<Vec<ModelInfo>> {
    let mut s = Session::start("agy", &["acp"]).await?;
    s.send(&json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": { "protocolVersion": 1, "clientCapabilities": {} } })).await?;
    s.until(|v| (v["id"] == 1).then_some(())).await?;
    let cwd = std::env::temp_dir().to_string_lossy().replace('\\', "/");
    s.send(&json!({ "jsonrpc": "2.0", "id": 2, "method": "session/new", "params": { "cwd": cwd, "mcpServers": [] } }))
        .await?;
    let resp = s.until(|v| (v["id"] == 2).then(|| v.clone())).await?;
    if let Some(e) = resp.get("error") {
        bail!("agy: {}", str_at(e, "/message").unwrap_or("session/new failed"));
    }
    let r = &resp["result"];
    // Be a polite client: close the throwaway session before the process goes away.
    if let Some(id) = str_at(r, "/sessionId") {
        let _ = s
            .send(&json!({ "jsonrpc": "2.0", "id": 3, "method": "session/close", "params": { "sessionId": id } }))
            .await;
    }
    // Efforts per family, from the leveled ids in availableModels.
    let mut efforts: HashMap<String, Vec<String>> = HashMap::new();
    for m in r.pointer("/models/availableModels").and_then(Value::as_array).into_iter().flatten() {
        if let (base, Some(level)) = split_level(str_at(m, "/modelId").unwrap_or_default()) {
            let e = efforts.entry(base.to_string()).or_default();
            if !e.iter().any(|x| x == level) {
                e.push(level.to_string());
            }
        }
    }
    for e in efforts.values_mut() {
        e.sort_by_key(|l| LEVELS.iter().position(|x| x == l));
    }
    let opts = r["configOptions"].as_array().cloned().unwrap_or_default();
    let model_opt =
        opts.iter().find(|o| o["category"] == "model" || o["id"] == "model").context("agy reported no model option")?;
    let effort_default =
        opts.iter().find(|o| o["id"] == "thought_level").and_then(|o| str_at(o, "/currentValue")).map(String::from);
    let current = str_at(model_opt, "/currentValue").unwrap_or_default().to_string();
    Ok(model_opt["options"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|o| {
            let id = str_at(o, "/value").unwrap_or_default().to_string();
            ModelInfo {
                label: str_at(o, "/name").unwrap_or(&id).to_string(),
                description: str_at(o, "/description").map(String::from),
                default: id == current,
                efforts: efforts.get(&id).cloned().unwrap_or_default(),
                default_effort: effort_default.clone(),
                id,
            }
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::{fetch_with, split_level};

    #[tokio::test]
    async fn unknown_model_engine_keeps_its_error() {
        let result = super::list("CODEX", false).await.unwrap_err();
        assert_eq!(result.to_string(), "unknown engine \"CODEX\"");
    }

    #[tokio::test]
    async fn cancelled_model_probe_releases_only_its_own_slot() {
        let engine = "test-cancelled-models";
        let mut first = Box::pin(fetch_with(engine, std::future::pending()));
        assert!(futures_util::poll!(&mut first).is_pending());
        for _ in 0..2 {
            let mut waiting = Box::pin(fetch_with(engine, async { panic!("another probe is running") }));
            assert!(futures_util::poll!(&mut waiting).is_pending());
        }
        drop(first);
        let mut retry = Box::pin(fetch_with(engine, async { anyhow::bail!("retry ran") }));
        let std::task::Poll::Ready(result) = futures_util::poll!(&mut retry) else {
            panic!("retry waited for a cancelled probe");
        };
        assert_eq!(result.unwrap_err().to_string(), "retry ran");
    }

    #[tokio::test]
    async fn timing_out_usage_stops_the_wrapped_child() {
        use crate::daemon::start;
        use std::time::Duration;
        use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};
        use tokio::time::{sleep, timeout};

        #[cfg(windows)]
        let mut cmd = start::program("powershell.exe");
        #[cfg(windows)]
        cmd.args(["-NoProfile", "-NonInteractive", "-Command",
            "$p = Start-Process ping.exe -ArgumentList '-n 20 127.0.0.1' -WindowStyle Hidden -PassThru; $p.Id; $p.WaitForExit()"]);
        #[cfg(unix)]
        let mut cmd = start::program("sh");
        #[cfg(unix)]
        cmd.args(["-c", "sleep 20 & echo $!; wait"]);
        let mut session = super::Session::spawn(cmd, true).unwrap();
        let id = timeout(Duration::from_secs(10), session.until(serde_json::Value::as_u64)).await.unwrap().unwrap();
        let pid = Pid::from_u32(u32::try_from(id).unwrap());
        let alive = || {
            let mut system = System::new();
            system.refresh_processes_specifics(ProcessesToUpdate::Some(&[pid]), true, ProcessRefreshKind::nothing());
            system.process(pid).is_some()
        };
        assert!(alive());
        let waiting = async move { session.until::<()>(|_| None).await };
        assert!(timeout(Duration::from_millis(20), waiting).await.is_err());
        timeout(Duration::from_secs(5), async {
            while alive() {
                sleep(Duration::from_millis(50)).await;
            }
        })
        .await
        .expect("the wrapped child outlived the timed-out probe");
    }

    #[test]
    fn levels() {
        assert_eq!(split_level("gemini-4-neon-high"), ("gemini-4-neon", Some("high")));
        assert_eq!(split_level("gemini-4-neon-xhigh"), ("gemini-4-neon", Some("xhigh")));
        assert_eq!(split_level("gemini-pro-orchestrator"), ("gemini-pro-orchestrator", None));
    }
}
