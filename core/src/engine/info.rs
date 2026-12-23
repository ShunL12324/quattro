//! Installed engines, their sign-in state and the models they actually offer.

use std::future::Future;
use std::process::Stdio;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use anyhow::{Context, Result, bail};
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines};
use tokio::process::{Child, ChildStdout, Command};

use super::{agy, codex, path};
use crate::contract::{Engine, EngineInfo};

/// An answer this old is still given without another look.
const FRESH: Duration = Duration::from_secs(10);

/// All engines. Asked when the core starts too: looking takes seconds.
pub(crate) async fn list() -> Vec<EngineInfo> {
    static CLAUDE: Kept = Kept::new();
    static CODEX: Kept = Kept::new();
    static AGY: Kept = Kept::new();
    let (claude, codex, agy) = tokio::join!(
        CLAUDE.get(|| info(Engine::Claude, claude())),
        CODEX.get(|| info(Engine::Codex, codex_models())),
        AGY.get(agy::info)
    );
    vec![claude, codex, agy]
}

/// What was found out about an engine, and when.
struct Kept {
    found: Mutex<Option<(Instant, EngineInfo)>>,
    looking: tokio::sync::Mutex<()>,
}

impl Kept {
    const fn new() -> Self {
        Self { found: Mutex::new(None), looking: tokio::sync::Mutex::const_new(()) }
    }

    fn found(&self) -> Option<(Instant, EngineInfo)> {
        self.found.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    /// An engine that could be used is answered at once, and looked at again for the next time. One that could
    /// not is looked at now: who asks may just have signed in.
    async fn get<F>(&'static self, look: impl FnOnce() -> F + Send + 'static) -> EngineInfo
    where
        F: Future<Output = EngineInfo> + Send + 'static,
    {
        match self.found() {
            Some((at, info)) if at.elapsed() < FRESH => info,
            Some((_, info)) if info.missing.is_none() => {
                tokio::spawn(self.look(look));
                info
            }
            _ => self.look(look).await,
        }
    }

    /// One look at a time serves all who asked before it was over.
    async fn look<F: Future<Output = EngineInfo>>(&self, look: impl FnOnce() -> F) -> EngineInfo {
        let asked = Instant::now();
        let _one = self.looking.lock().await;
        if let Some((_, info)) = self.found().filter(|(at, _)| *at >= asked) {
            return info;
        }
        let info = look().await;
        *self.found.lock().unwrap_or_else(|e| e.into_inner()) = Some((Instant::now(), info.clone()));
        info
    }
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

async fn command(name: &str, args: &[&str]) -> Result<Command> {
    let shell = path::user(name).await;
    let program = path::working(name, &shell.path).await.with_context(|| format!("{name} is not installed"))?;
    let mut cmd = Command::new(program);
    cmd.args(args)
        .args(shell.args)
        .env("PATH", shell.path)
        .envs(shell.vars)
        .current_dir(std::env::temp_dir())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    for k in shell.without {
        cmd.env_remove(k);
    }
    for (k, _) in std::env::vars_os().filter(|(k, _)| k.to_string_lossy().starts_with("QUATTRO_")) {
        cmd.env_remove(k);
    }
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000);
    Ok(cmd)
}

struct Probe {
    child: Child,
    lines: Lines<BufReader<ChildStdout>>,
}

impl Probe {
    async fn new(name: &str, args: &[&str]) -> Result<Self> {
        let mut child = command(name, args).await?.spawn()?;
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
    let mut server = Probe::new("codex", &["app-server"]).await?;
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
    let out = command("claude", &["auth", "status", "--json"]).await?.output().await?;
    let auth: Value = serde_json::from_slice(&out.stdout).context("Claude could not report its sign-in state")?;
    if auth["loggedIn"] != true {
        bail!("Sign in with claude auth login");
    }
    let mut probe =
        Probe::new("claude", &["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose"])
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

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};

    use super::*;

    #[tokio::test]
    async fn an_engine_that_works_is_answered_at_once_and_a_missing_one_is_looked_at() {
        static KEPT: Kept = Kept::new();
        static LOOKS: AtomicUsize = AtomicUsize::new(0);
        let look = |missing: Option<&'static str>| {
            move || async move {
                tokio::time::sleep(Duration::from_millis(50)).await;
                let looks = LOOKS.fetch_add(1, Ordering::SeqCst) + 1;
                EngineInfo { engine: Engine::Claude, models: vec![looks.to_string()], missing: missing.map(Into::into) }
            }
        };
        let age = || {
            let mut found = KEPT.found.lock().unwrap();
            found.as_mut().unwrap().0 -= FRESH;
        };
        // two at a time, as when the settings are opened while the core still looks: one look
        let (a, b) = tokio::join!(KEPT.get(look(None)), KEPT.get(look(None)));
        assert_eq!((&a.models[0], &b.models[0]), (&"1".into(), &"1".into()));
        assert_eq!(KEPT.get(look(None)).await.models, ["1"]);
        assert_eq!(LOOKS.load(Ordering::SeqCst), 1);
        age();
        assert_eq!(KEPT.get(look(Some("Sign in"))).await.models, ["1"], "the old answer, without a wait");
        while LOOKS.load(Ordering::SeqCst) < 2 || KEPT.found().unwrap().1.missing.is_none() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        age();
        let now = KEPT.get(look(None)).await;
        assert_eq!((now.models[0].as_str(), now.missing), ("3", None), "signed in since");
    }
}
