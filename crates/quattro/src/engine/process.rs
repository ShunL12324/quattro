//! Engines that run one process per turn (Codex `exec`, Antigravity stream-json): each adapter
//! builds the command line and parses its JSON event stream; [`run_turn`] spawns and follows it.

use std::process::Stdio;

use anyhow::{Context, Result};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;

use super::{Outcome, TurnCtx, describe_tool, log, one_line, parse_json, str_at};

/// A turn longer than this is stopped.
const MAX_TURN: std::time::Duration = std::time::Duration::from_secs(3 * 60 * 60);

/// Everything an adapter needs to build one turn's command.
pub struct TurnInput<'a> {
    pub model: Option<&'a str>,
    pub effort: Option<&'a str>,
    /// Conversation to resume; `None` starts a new one.
    pub session_id: Option<&'a str>,
    pub system: &'a str,
    pub prompt: &'a str,
    /// Set on the process; engines that filter their tools' environment must pass these through.
    pub identity: &'a [(String, String)],
}

/// A process to start: program, arguments, and what to write to its stdin.
pub struct Invocation {
    pub program: String,
    pub args: Vec<String>,
    pub stdin: String,
}

/// What one line of an engine's output means, normalized across engines.
#[derive(Debug, PartialEq)]
pub enum EngineEvent {
    /// The engine's conversation id (to resume next turn).
    Session(String),
    /// A short description of what the agent is doing now.
    Activity(String),
    /// The turn ended.
    Finished { ok: bool, error: Option<String> },
}

pub trait Engine: Send + Sync {
    fn invocation(&self, input: &TurnInput) -> Result<Invocation>;
    fn parse_line(&self, line: &str) -> Vec<EngineEvent>;
}

fn get(name: &str) -> Option<&'static dyn Engine> {
    match name {
        "codex" => Some(&Codex),
        "agy" => Some(&Agy),
        _ => None,
    }
}

/// Runs one turn as one process; a resume that fails before doing anything starts a fresh
/// conversation once.
pub async fn run_turn(name: &str, ctx: TurnCtx<'_>) -> Result<Outcome> {
    let engine = get(name).with_context(|| format!("unknown engine {name}"))?;
    let mut out = attempt(engine, &ctx, ctx.session).await?;
    if !out.ok && !out.stopped && !out.did_work && ctx.session.is_some() {
        log(ctx.log, "--- resume failed; retrying with a new conversation ---");
        out = attempt(engine, &ctx, None).await?;
    }
    Ok(out)
}

async fn attempt(engine: &dyn Engine, ctx: &TurnCtx<'_>, session: Option<&str>) -> Result<Outcome> {
    let identity: Vec<(String, String)> = ctx.env.iter().filter(|(k, _)| k.starts_with("QUATTRO_")).cloned().collect();
    let inv = engine.invocation(&TurnInput {
        model: ctx.member.model.as_deref(),
        effort: ctx.member.effort.as_deref(),
        session_id: session,
        system: ctx.system,
        prompt: ctx.prompt,
        identity: &identity,
    })?;
    std::fs::write(ctx.run_dir.join("prompt.md"), ctx.prompt)?;
    log(ctx.log, &format!("--- {} {} ---", inv.program, inv.args.join(" ")));

    let mut cmd = Command::new(&inv.program);
    cmd.args(&inv.args)
        .current_dir(ctx.cwd)
        .envs(ctx.env.iter().map(|(k, v)| (k.as_str(), v.as_str())))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    let mut child = cmd.spawn().with_context(|| format!("starting {} (is it installed and on PATH?)", inv.program))?;
    let pid = child.id();

    let mut stdin = child.stdin.take().context("no stdin")?;
    stdin.write_all(inv.stdin.as_bytes()).await?;
    drop(stdin);

    let stderr = child.stderr.take().context("no stderr")?;
    let err_log = ctx.log.to_path_buf();
    let stderr_task = tokio::spawn(async move {
        let mut tail: Vec<String> = vec![];
        let mut lines = BufReader::new(stderr).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            log(&err_log, &format!("[stderr] {line}"));
            if !line.trim().is_empty() {
                tail.push(line);
                if tail.len() > 8 {
                    tail.remove(0);
                }
            }
        }
        tail.join("\n")
    });

    let stdout = child.stdout.take().context("no stdout")?;
    let mut lines = BufReader::new(stdout).lines();
    let mut out = Outcome::default();
    let mut finished: Option<(bool, Option<String>)> = None;
    let follow = async {
        while let Ok(Some(line)) = lines.next_line().await {
            log(ctx.log, &line);
            for ev in engine.parse_line(&line) {
                match ev {
                    EngineEvent::Session(id) => out.session = Some(id),
                    EngineEvent::Activity(a) => {
                        out.did_work = true;
                        (ctx.activity)(a);
                    }
                    EngineEvent::Finished { ok, error } => finished = Some((ok, error)),
                }
            }
        }
    };
    let stopped = tokio::select! {
        _ = follow => false,
        _ = ctx.stop.notified() => true,
        _ = tokio::time::sleep(MAX_TURN) => {
            out.error = Some(format!("the turn ran longer than {} minutes", MAX_TURN.as_secs() / 60));
            true
        }
    };
    if stopped {
        kill_tree(pid, &mut child).await;
        out.stopped = out.error.is_none();
    }
    let status = child.wait().await?;
    let stderr_tail = stderr_task.await.unwrap_or_default();
    if !out.stopped && out.error.is_none() {
        match finished {
            Some((ok, error)) => {
                out.ok = ok;
                out.error = error;
            }
            None => {
                out.ok = false;
                let tail = if stderr_tail.is_empty() { String::new() } else { format!(": {stderr_tail}") };
                out.error = Some(format!("{} exited with {status} before finishing the turn{tail}", inv.program));
            }
        }
    }
    log(ctx.log, &format!("--- exit {status} ---"));
    Ok(out)
}

/// Stops the engine and everything it started.
async fn kill_tree(pid: Option<u32>, child: &mut tokio::process::Child) {
    #[cfg(windows)]
    if let Some(pid) = pid {
        let _ = Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(0x0800_0000)
            .status()
            .await;
    }
    #[cfg(not(windows))]
    let _ = pid;
    let _ = child.start_kill();
}

// ---------------------------------------------------------------- Codex

pub struct Codex;

impl Engine for Codex {
    fn invocation(&self, t: &TurnInput) -> Result<Invocation> {
        let mut args: Vec<String> = vec!["exec".into()];
        if let Some(id) = t.session_id {
            args.extend(["resume".into(), id.into()]);
        }
        // A JSON string literal is also a valid TOML basic string.
        let instructions = serde_json::to_string(t.system)?;
        args.extend(
            ["--json", "--dangerously-bypass-approvals-and-sandbox", "--skip-git-repo-check", "-c"].map(String::from),
        );
        args.push(format!("developer_instructions={instructions}"));
        if let Some(m) = t.model {
            args.extend(["-m".into(), m.into()]);
        }
        if let Some(e) = t.effort {
            args.extend(["-c".into(), format!("model_reasoning_effort={e}")]);
        }
        // Codex filters the environment its shell commands see; without these, `quattro say`
        // would not know who is speaking. (JSON strings are valid TOML strings.)
        for (k, v) in t.identity {
            args.extend(["-c".into(), format!("shell_environment_policy.set.{k}={}", serde_json::to_string(v)?)]);
        }
        // `-` reads the prompt from stdin.
        args.push("-".into());
        Ok(Invocation { program: "codex".into(), args, stdin: t.prompt.to_string() })
    }

    fn parse_line(&self, line: &str) -> Vec<EngineEvent> {
        let Some(v) = parse_json(line) else { return vec![] };
        let mut out = vec![];
        match str_at(&v, "/type") {
            Some("thread.started") => {
                if let Some(id) = str_at(&v, "/thread_id") {
                    out.push(EngineEvent::Session(id.into()));
                }
            }
            Some("item.started") | Some("item.completed") => {
                let item = &v["item"];
                let activity = match str_at(item, "/type") {
                    Some("command_execution") => Some(describe_tool("shell", Some(item))),
                    Some("agent_message") => str_at(item, "/text").map(|t| one_line(t, 120)),
                    Some("reasoning") => Some("thinking".into()),
                    Some("file_change") => Some("editing files".into()),
                    Some("web_search") => Some(describe_tool("web search", Some(item))),
                    Some("mcp_tool_call") => Some(format!("mcp: {}", str_at(item, "/tool").unwrap_or("tool"))),
                    _ => None,
                };
                out.extend(activity.filter(|a| !a.is_empty()).map(EngineEvent::Activity));
            }
            Some("turn.completed") => out.push(EngineEvent::Finished { ok: true, error: None }),
            Some("turn.failed") => out.push(EngineEvent::Finished {
                ok: false,
                error: Some(str_at(&v, "/error/message").unwrap_or("turn failed").into()),
            }),
            Some("error") => out.push(EngineEvent::Finished {
                ok: false,
                error: Some(str_at(&v, "/message").unwrap_or("error").into()),
            }),
            _ => {}
        }
        out
    }
}

// ---------------------------------------------------------------- Antigravity

/// Antigravity CLI. Runs the official `agy` binary in headless stream-json
/// mode, which its terms allow; quattro never touches its credentials.
pub struct Agy;

impl Engine for Agy {
    fn invocation(&self, t: &TurnInput) -> Result<Invocation> {
        let mut args: Vec<String> =
            ["--input-format", "stream-json", "--output-format", "stream-json", "--dangerously-skip-permissions"]
                .map(String::from)
                .to_vec();
        if let Some(id) = t.session_id {
            args.extend(["--conversation".into(), id.into()]);
        }
        // agy names a model's effort in its id (`gemini-4-neon-high`): a chosen model and
        // effort combine into one leveled id; an effort alone uses `--effort`.
        match (t.model, t.effort) {
            (Some(m), Some(e)) => args.extend(["--model".into(), format!("{m}-{e}")]),
            (Some(m), None) => args.extend(["--model".into(), m.into()]),
            (None, Some(e)) => args.extend(["--effort".into(), e.into()]),
            (None, None) => {}
        }
        // agy has no per-invocation system prompt flag: the rules travel with
        // every prompt so edits apply to resumed conversations too.
        let content = format!("<quattro-system>\n{}\n</quattro-system>\n\n{}", t.system, t.prompt);
        let line = serde_json::json!({ "event": "user", "message": { "content": content } });
        Ok(Invocation { program: "agy".into(), args, stdin: format!("{line}\n") })
    }

    fn parse_line(&self, line: &str) -> Vec<EngineEvent> {
        let Some(v) = parse_json(line) else { return vec![] };
        let mut out = vec![];
        if let Some(id) = str_at(&v, "/conversation_id")
            .or(str_at(&v, "/step_update/conversation_id"))
            .or(str_at(&v, "/result/conversation_id"))
        {
            out.push(EngineEvent::Session(id.into()));
        }
        match str_at(&v, "/event") {
            Some("step_update") => {
                let s = &v["step_update"];
                if str_at(s, "/state") == Some("ACTIVE") {
                    let activity = match str_at(s, "/step_type") {
                        Some("agent_response") => None, // text deltas: too chatty
                        Some("tool") => Some(describe_tool(
                            str_at(s, "/tool_name").or(str_at(s, "/name")).unwrap_or("tool"),
                            s.get("input").or(s.get("args")),
                        )),
                        Some(other) if other != "user_input" => Some(other.replace('_', " ")),
                        _ => None,
                    };
                    out.extend(activity.map(EngineEvent::Activity));
                }
            }
            Some("result") => {
                let status = str_at(&v, "/result/status").unwrap_or("");
                let ok = status == "SUCCESS";
                out.push(EngineEvent::Finished {
                    ok,
                    error: (!ok).then(|| format!("agy finished with status {status}")),
                });
            }
            _ => {}
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codex_events() {
        let e = Codex.parse_line(r#"{"type":"thread.started","thread_id":"t1"}"#);
        assert_eq!(e, vec![EngineEvent::Session("t1".into())]);
        let e = Codex.parse_line(r#"{"type":"turn.completed","usage":{}}"#);
        assert_eq!(e, vec![EngineEvent::Finished { ok: true, error: None }]);
    }

    #[test]
    fn agy_events() {
        let e = Agy.parse_line(r#"{"event":"result","result":{"conversation_id":"c1","status":"SUCCESS"}}"#);
        assert_eq!(e, vec![EngineEvent::Session("c1".into()), EngineEvent::Finished { ok: true, error: None }]);
    }
}
