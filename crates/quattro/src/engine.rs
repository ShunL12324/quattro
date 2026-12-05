//! Engine adapters: how to run one headless turn of each CLI agent and how
//! to read its JSON event stream. Each adapter only builds a command line and
//! parses lines; spawning and supervising the process is the scheduler's job.

use std::path::{Path, PathBuf};

use anyhow::Result;
use serde_json::Value;

/// Everything an adapter needs to start one turn.
pub struct TurnInput<'a> {
    pub model: Option<&'a str>,
    pub effort: Option<&'a str>,
    /// Conversation to resume; `None` starts a new one.
    pub session_id: Option<&'a str>,
    /// Standing instructions (playbook, role, custom prompt).
    pub system: &'a str,
    /// This turn's message (what woke the member).
    pub prompt: &'a str,
    /// A per-run directory the adapter may write files into.
    pub run_dir: &'a Path,
    /// Who the turn runs as (QUATTRO_URL / QUATTRO_GROUP / QUATTRO_MEMBER). Set on the
    /// process; engines that filter their tools' environment must pass these through.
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

pub fn get(name: &str) -> Option<&'static dyn Engine> {
    match name {
        "claude" => Some(&Claude),
        "codex" => Some(&Codex),
        "agy" => Some(&Agy),
        _ => None,
    }
}

fn parse_json(line: &str) -> Option<Value> {
    serde_json::from_str(line.trim()).ok()
}

fn str_at<'a>(v: &'a Value, pointer: &str) -> Option<&'a str> {
    v.pointer(pointer).and_then(Value::as_str)
}

/// First line of `s`, cut to `max` characters.
pub fn one_line(s: &str, max: usize) -> String {
    let line = s.trim().lines().next().unwrap_or("").trim();
    if line.chars().count() > max {
        let cut: String = line.chars().take(max).collect();
        format!("{cut}…")
    } else {
        line.to_string()
    }
}

/// Describes a tool call from its name and input, e.g. "Bash: cargo test".
fn describe_tool(name: &str, input: Option<&Value>) -> String {
    // engines name the same argument differently (file_path, Path, AbsolutePath, CommandLine, …)
    const KEYS: [&str; 12] = [
        "command",
        "commandline",
        "cmd",
        "file_path",
        "filepath",
        "absolutepath",
        "targetfile",
        "path",
        "pattern",
        "url",
        "query",
        "description",
    ];
    let detail = input.and_then(Value::as_object).and_then(|o| {
        KEYS.iter().find_map(|k| {
            o.iter()
                .find(|(key, _)| key.replace(['_', '-'], "").eq_ignore_ascii_case(&k.replace('_', "")))
                .and_then(|(_, v)| v.as_str())
        })
    });
    match detail {
        Some(d) => format!("{name}: {}", one_line(d, 100)),
        None => name.to_string(),
    }
}

// ---------------------------------------------------------------- Claude Code

pub struct Claude;

impl Engine for Claude {
    fn invocation(&self, t: &TurnInput) -> Result<Invocation> {
        let system_file: PathBuf = t.run_dir.join("system.md");
        std::fs::write(&system_file, t.system)?;
        let mut args: Vec<String> = [
            "-p",
            "--output-format",
            "stream-json",
            "--verbose",
            "--dangerously-skip-permissions",
            // Render the system prompt fresh each turn so edits to a member's
            // instructions apply to a resumed conversation.
            "--system-prompt-snapshot",
            "off",
        ]
        .map(String::from)
        .to_vec();
        args.push("--append-system-prompt-file".into());
        args.push(system_file.to_string_lossy().into_owned());
        if let Some(id) = t.session_id {
            args.extend(["--resume".into(), id.into()]);
        }
        if let Some(m) = t.model {
            args.extend(["--model".into(), m.into()]);
        }
        if let Some(e) = t.effort {
            args.extend(["--effort".into(), e.into()]);
        }
        Ok(Invocation { program: "claude".into(), args, stdin: t.prompt.to_string() })
    }

    fn parse_line(&self, line: &str) -> Vec<EngineEvent> {
        let Some(v) = parse_json(line) else { return vec![] };
        let mut out = vec![];
        match str_at(&v, "/type") {
            Some("system") => {
                if let Some(id) = str_at(&v, "/session_id") {
                    out.push(EngineEvent::Session(id.into()));
                }
            }
            Some("assistant") => {
                let blocks = v.pointer("/message/content").and_then(Value::as_array);
                for b in blocks.into_iter().flatten() {
                    match str_at(b, "/type") {
                        Some("tool_use") => out.push(EngineEvent::Activity(describe_tool(
                            str_at(b, "/name").unwrap_or("tool"),
                            b.get("input"),
                        ))),
                        Some("text") => {
                            let text = str_at(b, "/text").unwrap_or("");
                            if !text.trim().is_empty() {
                                out.push(EngineEvent::Activity(one_line(text, 120)));
                            }
                        }
                        _ => {}
                    }
                }
            }
            Some("result") => {
                if let Some(id) = str_at(&v, "/session_id") {
                    out.push(EngineEvent::Session(id.into()));
                }
                let ok = !v.get("is_error").and_then(Value::as_bool).unwrap_or(false);
                let error =
                    (!ok).then(|| str_at(&v, "/result").or(str_at(&v, "/subtype")).unwrap_or("error").to_string());
                out.push(EngineEvent::Finished { ok, error });
            }
            _ => {}
        }
        out
    }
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
    fn tool_arguments_whatever_their_name() {
        let cmd = serde_json::json!({ "CommandLine": "git status", "Cwd": "x" });
        assert_eq!(describe_tool("run_command", Some(&cmd)), "run_command: git status");
        let file = serde_json::json!({ "AbsolutePath": "/p/app.js" });
        assert_eq!(describe_tool("view_file", Some(&file)), "view_file: /p/app.js");
        let claude = serde_json::json!({ "file_path": "a.rs" });
        assert_eq!(describe_tool("Read", Some(&claude)), "Read: a.rs");
        assert_eq!(describe_tool("thing", None), "thing");
    }

    #[test]
    fn claude_events() {
        let e = Claude.parse_line(r#"{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Bash","input":{"command":"cargo test\nmore"}}]}}"#);
        assert_eq!(e, vec![EngineEvent::Activity("Bash: cargo test".into())]);
        let e = Claude.parse_line(r#"{"type":"result","is_error":false,"session_id":"s1"}"#);
        assert_eq!(e[1], EngineEvent::Finished { ok: true, error: None });
    }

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
