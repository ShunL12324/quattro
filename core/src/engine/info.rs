//! Installed engines, their sign-in state and the models they actually offer.

use std::future::Future;
use std::path::Path;
use std::process::Stdio;
use std::time::{Duration, Instant};

use anyhow::{Context, Result, bail};
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines};
use tokio::process::{Child, ChildStdout, Command};

use super::{agy, codex, path};
use crate::contract::{Engine, EngineInfo};

pub(crate) async fn list() -> Vec<EngineInfo> {
    static CACHE: tokio::sync::Mutex<Option<(Instant, Vec<EngineInfo>)>> = tokio::sync::Mutex::const_new(None);
    let mut cache = CACHE.lock().await;
    if let Some((at, rows)) = &*cache
        && at.elapsed() < Duration::from_secs(10)
    {
        return rows.clone();
    }
    let (claude, codex, agy) =
        tokio::join!(info(Engine::Claude, claude()), info(Engine::Codex, codex_models()), agy::info());
    let rows = vec![claude, codex, agy];
    *cache = Some((Instant::now(), rows.clone()));
    rows
}

async fn info(engine: Engine, models: impl Future<Output = Result<Vec<String>>>) -> EngineInfo {
    let result = tokio::time::timeout(Duration::from_secs(20), models)
        .await
        .context("Timed out checking the engine")
        .and_then(|r| r)
        .and_then(|m| if m.is_empty() { anyhow::bail!("No models available") } else { Ok(m) });
    match result {
        Ok(models) => EngineInfo { engine, models, missing: None },
        Err(e) => EngineInfo { engine, models: vec![], missing: Some(e.to_string()) },
    }
}

async fn program(name: &str) -> Result<std::path::PathBuf> {
    path::find(name, path::user().await).with_context(|| format!("{name} is not installed"))
}

async fn command(program: &Path, args: &[&str]) -> Command {
    let mut cmd = Command::new(program);
    cmd.args(args)
        .env("PATH", path::user().await)
        .current_dir(std::env::temp_dir())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    for (k, _) in std::env::vars_os().filter(|(k, _)| k.to_string_lossy().starts_with("QUATTRO_")) {
        cmd.env_remove(k);
    }
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000);
    cmd
}

struct Probe {
    child: Child,
    lines: Lines<BufReader<ChildStdout>>,
}

impl Probe {
    async fn new(program: &Path, args: &[&str]) -> Result<Self> {
        let mut child = command(program, args).await.spawn()?;
        let lines = BufReader::new(child.stdout.take().context("no stdout")?).lines();
        Ok(Self { child, lines })
    }
    async fn send(&mut self, value: Value) -> Result<()> {
        let input = self.child.stdin.as_mut().context("no stdin")?;
        input.write_all(format!("{value}\n").as_bytes()).await?;
        input.flush().await?;
        Ok(())
    }
    async fn wait(&mut self, matches: impl Fn(&Value) -> bool) -> Result<Value> {
        while let Some(line) = self.lines.next_line().await? {
            if let Ok(v) = serde_json::from_str(&line)
                && matches(&v)
            {
                return Ok(v);
            }
        }
        bail!("Engine exited before reporting its models")
    }
    async fn rpc(&mut self, id: i64, method: &str, p: Value) -> Result<Value> {
        self.send(json!({"id":id,"method":method,"params":p})).await?;
        let reply = self.wait(|v| v["id"] == id).await?;
        if reply.get("error").is_some() {
            bail!("Codex could not complete {method}");
        }
        Ok(reply["result"].clone())
    }
}

async fn codex_models() -> Result<Vec<String>> {
    let mut server = Probe::new(&program("codex").await?, &["app-server"]).await?;
    server.rpc(1, "initialize", codex::hello()).await?;
    server.send(json!({"method":"initialized"})).await?;
    let account = server.rpc(2, "account/read", json!({"refreshToken":false})).await?;
    if account["account"].is_null() && account["requiresOpenaiAuth"] != false {
        bail!("Sign in with codex login");
    }
    let mut cursor = Value::Null;
    let mut models = Vec::new();
    let mut id = 3;
    loop {
        let page = server.rpc(id, "model/list", json!({"limit":100,"includeHidden":false,"cursor":cursor})).await?;
        let data = page["data"].as_array().context("Codex returned no model list")?;
        for m in data.iter().filter(|m| m["hidden"] != true) {
            if let Some(name) = m["model"].as_str().or(m["id"].as_str()) {
                models.push((m["isDefault"] == true, name.to_string()));
            }
        }
        cursor = page["nextCursor"].clone();
        if cursor.is_null() {
            break;
        }
        id += 1;
    }
    Ok(ordered(models))
}

fn ordered(mut models: Vec<(bool, String)>) -> Vec<String> {
    models.sort_by_key(|(default, _)| !default);
    let mut seen = std::collections::HashSet::new();
    models.into_iter().map(|(_, m)| m).filter(|m| !m.is_empty() && seen.insert(m.clone())).collect()
}

async fn claude() -> Result<Vec<String>> {
    let exe = program("claude").await?;
    let out = command(&exe, &["auth", "status", "--json"]).await.output().await?;
    let auth: Value = serde_json::from_slice(&out.stdout).context("Claude could not report its sign-in state")?;
    if auth["loggedIn"] != true {
        bail!("Sign in with claude auth login");
    }
    let mut probe =
        Probe::new(&exe, &["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose"])
            .await?;
    probe.send(json!({"type":"control_request","request_id":"models","request":{"subtype":"list_models"}})).await?;
    let reply = probe
        .wait(|v| v["type"] == "control_response" && v.pointer("/response/request_id").is_some_and(|id| id == "models"))
        .await?;
    let models = reply
        .pointer("/response/response/models")
        .and_then(Value::as_array)
        .context("Claude returned no model list")?;
    let default = models.iter().find(|m| m["value"] == "default").and_then(|m| m["resolvedModel"].as_str());
    Ok(ordered(
        models
            .iter()
            .filter(|m| m["value"] != "default" && m["disabled"] != true)
            .filter_map(|m| {
                let name = m["resolvedModel"].as_str().or(m["value"].as_str())?;
                Some((Some(name) == default, name.to_string()))
            })
            .collect(),
    ))
}
