//! Engines: how a member's turn runs on each CLI agent. The scheduler builds a [`TurnCtx`] and
//! calls [`run_turn`]; the engine drives its agent until the turn ends and reports an [`Outcome`].
//!
//! - Claude Code: one background session per member (`claude --bg`), messaged through its inbox,
//!   which takes messages mid-turn ([`claude`]).
//! - Codex: one thread per member on a Codex app-server the daemon keeps; messages that arrive
//!   mid-turn are added to the running turn ([`codex`]).
//! - Antigravity: one `agy acp` process and session per member; a message that arrives mid-turn
//!   is another prompt, which the running turn takes over ([`agy`]).
//!
//! A daemon handing over to a newer one leaves the turns of engines that run outside it
//! ([`adoptable`]) to its successor: each engine reports what following its turn needs
//! (`TurnCtx::handoff`), and the successor follows the turn on from there (`TurnCtx::adopt`).

use std::io::Write;
use std::path::Path;

use anyhow::Result;
use serde_json::Value;
use tokio::sync::{Notify, mpsc};

use crate::model::Member;

pub mod agy;
pub mod claude;
pub mod codex;

/// Everything an engine needs to run one turn of a member.
pub struct TurnCtx<'a> {
    pub member: &'a Member,
    pub group_name: &'a str,
    /// The group's directory: where the agent works.
    pub cwd: &'a Path,
    /// Quattro's home, for state an engine keeps per member.
    pub home: &'a Path,
    /// Standing instructions (playbook, role, custom prompt).
    pub system: &'a str,
    /// This turn's message (what woke the member).
    pub prompt: &'a str,
    /// The member's conversation so far; `None` starts a new one.
    pub session: Option<&'a str>,
    /// A per-run directory the engine may write files into.
    pub run_dir: &'a Path,
    /// The run's log (what the run-log view shows).
    pub log: &'a Path,
    /// Environment for the agent's tools: who it is (QUATTRO_*) and PATH with `quattro` first.
    pub env: &'a [(String, String)],
    /// Fired to stop the turn.
    pub stop: &'a Notify,
    /// Messages for the member that arrive while the turn runs (engines that take input
    /// mid-turn). The engine closes it when the turn is over: later messages wait for the next.
    pub live: Option<&'a mut mpsc::UnboundedReceiver<String>>,
    /// Events the engine reports about this turn as they happen (Claude Code hooks: the JSON each
    /// hook posts to the daemon), for engines that report them (`reports_turns`).
    pub hooks: Option<&'a mut mpsc::UnboundedReceiver<Value>>,
    /// Reports what the agent is doing now (one line).
    pub activity: &'a (dyn Fn(String) + Send + Sync),
    /// Reports a step the agent took (a tool call) with the files it changes (an edit; paths as
    /// the agent gives them, none for other tools).
    pub step: &'a (dyn Fn(Vec<String>) + Send + Sync),
    /// Reports tokens the model used since the last report (added to the run), and how full its
    /// context is now when the engine says. Only what the engine itself reports: no estimates.
    pub usage: &'a (dyn Fn(crate::model::Usage, Option<crate::model::ContextUse>) + Send + Sync),
    /// The engine reports what another daemon would need to follow this turn on (adoptable
    /// engines, once the turn runs outside the daemon; again when it changes).
    pub handoff: &'a (dyn Fn(Value) + Send + Sync),
    /// A reload of the member's engine setup was asked for (new MCP servers, skills): the engine
    /// makes its session take them before this turn (the conversation is kept).
    pub reload: bool,
    /// Set when this daemon takes over a turn a previous one left (what that one reported through
    /// `handoff`): the engine follows the running turn instead of starting one.
    pub adopt: Option<&'a Value>,
}

/// How a turn ended.
#[derive(Default, Debug)]
pub struct Outcome {
    pub ok: bool,
    pub stopped: bool,
    pub error: Option<String>,
    /// The member's conversation id, to continue next turn.
    pub session: Option<String>,
    /// The agent did something (a tool call or text), so a retry could repeat work.
    pub did_work: bool,
}

/// Whether the engine takes messages while a turn runs.
pub fn live_input(engine: &str) -> bool {
    matches!(engine, "claude" | "codex" | "agy")
}

/// Engines whose turns run outside the daemon and can be followed on by the next one (a daemon
/// handing over waits only for the others).
pub fn adoptable(engine: &str) -> bool {
    matches!(engine, "claude" | "codex")
}

/// Engines whose sessions report their turns to the daemon (`POST /api/hooks/claude`): when the
/// member takes a message, when its turn ends or fails. Others report through their own protocol.
pub fn reports_turns(engine: &str) -> bool {
    engine == "claude"
}

pub async fn run_turn(engine: &str, ctx: TurnCtx<'_>) -> Result<Outcome> {
    match engine {
        "claude" => claude::run_turn(ctx).await,
        "codex" => codex::run_turn(ctx).await,
        "agy" => agy::run_turn(ctx).await,
        other => anyhow::bail!("unknown engine {other}"),
    }
}

/// The member is idle: put its engine process away to free memory. Its conversation is kept, and
/// the next turn brings it back (a stopped Claude Code session is resumed, the Codex app-server
/// restarted and the thread resumed, an Antigravity session loaded in a new process).
pub async fn park(member: &Member) {
    match (member.engine.as_str(), member.session_id.as_deref()) {
        ("claude", Some(s)) => claude::park(s).await,
        ("codex", _) => codex::park().await,
        ("agy", _) => agy::park(member.id).await,
        _ => {}
    }
}

/// Whether the member's conversation can still be resumed (a member brought back after a while):
/// Claude Code keeps transcripts for a limited time; Codex threads and Antigravity sessions stay.
pub fn has_conversation(member: &Member) -> bool {
    match (member.engine.as_str(), member.session_id.as_deref()) {
        (_, None) => false,
        ("claude", Some(s)) => claude::has_transcript(s),
        _ => true,
    }
}

/// A member's conversation is over (session reset, member dismissed): free what the engine keeps.
/// (A dismissed member's conversation stays resumable: Claude Code keeps the transcript, a Codex
/// thread is only archived.)
pub async fn forget(member: &Member) {
    match (member.engine.as_str(), member.session_id.as_deref()) {
        ("claude", Some(s)) => claude::forget(s).await,
        ("codex", Some(s)) => codex::forget(s).await,
        ("agy", _) => agy::forget(member.id).await,
        _ => {}
    }
}

pub(crate) fn parse_json(line: &str) -> Option<Value> {
    serde_json::from_str(line.trim()).ok()
}

pub(crate) fn str_at<'a>(v: &'a Value, pointer: &str) -> Option<&'a str> {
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
pub(crate) fn describe_tool(name: &str, input: Option<&Value>) -> String {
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

/// The files an edit tool call changes, from its name and input (each engine names its edit tools
/// and their path argument differently); none for other tools.
pub(crate) fn edited_files(name: &str, input: Option<&Value>) -> Vec<String> {
    const EDITS: [&str; 9] = [
        "edit",
        "write",
        "multiedit",
        "notebookedit",
        "edit_file",
        "write_file",
        "write_to_file",
        "replace_file_content",
        "multi_replace_file_content",
    ];
    const KEYS: [&str; 6] = ["filepath", "notebookpath", "absolutepath", "targetfile", "path", "file"];
    if !EDITS.contains(&name.to_ascii_lowercase().as_str()) {
        return vec![];
    }
    let Some(o) = input.and_then(Value::as_object) else { return vec![] };
    KEYS.iter()
        .find_map(|k| {
            o.iter().find(|(key, _)| key.replace(['_', '-'], "").eq_ignore_ascii_case(k)).and_then(|(_, v)| v.as_str())
        })
        .filter(|p| !p.trim().is_empty())
        .map(|p| vec![p.to_string()])
        .unwrap_or_default()
}

/// Appends a line to a run's log.
pub(crate) fn log(path: &Path, line: &str) {
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
        let _ = writeln!(f, "{line}");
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
    fn files_an_edit_changes() {
        let claude = serde_json::json!({ "file_path": "C:/p/a.rs", "old_string": "x" });
        assert_eq!(edited_files("Edit", Some(&claude)), ["C:/p/a.rs"]);
        let agy = serde_json::json!({ "TargetFile": "/p/b.ts", "CodeContent": "y" });
        assert_eq!(edited_files("write_to_file", Some(&agy)), ["/p/b.ts"]);
        let read = serde_json::json!({ "file_path": "C:/p/a.rs" });
        assert!(edited_files("Read", Some(&read)).is_empty());
        assert!(edited_files("Bash", Some(&serde_json::json!({ "command": "rm a" }))).is_empty());
    }
}
