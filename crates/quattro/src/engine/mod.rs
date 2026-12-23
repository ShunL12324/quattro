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
use sha2::{Digest, Sha256};
use tokio::sync::{Notify, mpsc};

use crate::model::Member;

pub mod agy;
pub mod claude;
pub mod codex;
pub mod launch;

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
    /// In forum mode, the conversation's latest messages this prompt leaves out: given to one
    /// started anew in place of an earlier one. There a conversation is also kept when only
    /// Quattro's own rules changed (the new ones come with the prompt); without forum mode a
    /// change of either starts a new one. Engines: claude.
    pub recap: Option<&'a str>,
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
    /// Reports what the agent is doing now (one line, and as an action).
    pub activity: &'a (dyn Fn(Activity) + Send + Sync),
    /// Reports a step the agent took (a tool call) with the files it changes (an edit; paths as
    /// the agent gives them, none for other tools).
    pub step: &'a (dyn Fn(Vec<String>) + Send + Sync),
    /// Reports tokens the model used since the last report (added to the run), and how full its
    /// context is now when the engine says. Only what the engine itself reports: no estimates.
    pub usage: &'a (dyn Fn(crate::model::Usage, Option<crate::model::ContextUse>) + Send + Sync),
    /// Reports the engine account's usage allowance as the engine pushed it during the turn: only
    /// the limits it names (crate::quota).
    pub quota: &'a (dyn Fn(crate::quota::Quota) + Send + Sync),
    /// Reports an API error the engine retries by itself (crate::alerts).
    pub retried: &'a (dyn Fn(&str) + Send + Sync),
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

/// How long a member stays idle before its engine process is put away: memory held against the
/// seconds a restart adds to the next turn (about half of the next turns come within 2–3 minutes).
pub fn park_after(engine: &str) -> std::time::Duration {
    let minutes = match engine {
        // a new process loads the session in ~2 s; ~200 MB a member
        "agy" => 2,
        // a resume takes ~3 s and keeps the server-side prompt cache; the heaviest (~600 MB private)
        "claude" => 3,
        // codex: one app-server for every member, ~6 s to restart with its MCP servers
        _ => 10,
    };
    std::time::Duration::from_secs(minutes * 60)
}

/// Engines whose one process serves all their members (the Codex app-server): it is put away only
/// once every one of them has been idle for [`park_after`].
pub fn shared_process(engine: &str) -> bool {
    engine == "codex"
}

/// The member is idle: put its engine process away to free memory. Its conversation is kept, and
/// the next turn brings it back (a stopped Claude Code session is resumed, the Codex app-server
/// restarted and the thread resumed, an Antigravity session loaded in a new process).
pub async fn park(member: &Member) {
    match (member.engine.as_str(), member.session_id.as_deref()) {
        ("claude", Some(s)) => claude::park(s).await,
        ("codex", _) => codex::park().await,
        ("agy", _) => agy::park(member.seat()).await,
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
        ("agy", _) => agy::forget(member.seat()).await,
        _ => {}
    }
}

/// The part of the setup that is the member's own (its name, role, instructions, model, effort):
/// what is left of an engine's whole setup is Quattro's rules.
pub(crate) fn own_setup(m: &Member) -> String {
    let lead = if m.is_lead { "lead" } else { "" };
    let (model, effort) = (m.model.as_deref().unwrap_or(""), m.effort.as_deref().unwrap_or(""));
    let mut h = Sha256::new();
    for part in [m.name.as_str(), &m.role, &m.instructions, lead, model, effort] {
        h.update(part.as_bytes());
        h.update([0]);
    }
    h.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

/// How a turn goes on from the member's saved state.
#[derive(Debug, PartialEq)]
pub(crate) enum Resume<'a> {
    /// The session as it is.
    Same(&'a str),
    /// The session, told Quattro's rules again: they changed since it was told.
    NewRules(&'a str),
    /// A new session; the old one, if any, is over.
    New(Option<&'a str>),
}

/// `key`: where `saved` names the conversation. `kept`: forum mode, where a conversation outlives a change of Quattro's rules, and one whose
/// transcript is gone starts anew instead of failing at each turn.
pub(crate) fn resume<'a>(
    session: Option<&'a str>,
    (saved, key): (Option<&Value>, &str),
    (setup, own): (&str, &str),
    kept: bool,
    has_transcript: impl Fn(&str) -> bool,
) -> Resume<'a> {
    let Some(s) = session else { return Resume::New(None) };
    let Some(saved) = saved.filter(|v| str_at(v, key) == Some(s)) else { return Resume::New(Some(s)) };
    if kept && !has_transcript(s) {
        return Resume::New(Some(s));
    }
    if str_at(saved, "/setup") == Some(setup) {
        return Resume::Same(s);
    }
    if kept && str_at(saved, "/own") == Some(own) { Resume::NewRules(s) } else { Resume::New(Some(s)) }
}

/// Continues the conversation as [`resume`] says, for the engines that load it by id: the id when it
/// goes on, and the prompt to give it (with Quattro's new rules, or what went before in a lost one).
pub(crate) fn go_on<'a>(ctx: &TurnCtx<'a>, saved: Option<&Value>, key: &str, setup: &str) -> (Option<&'a str>, String) {
    let own = own_setup(ctx.member);
    match resume(ctx.session, (saved, key), (setup, &own), ctx.recap.is_some(), |_| true) {
        Resume::Same(s) => (Some(s), ctx.prompt.to_string()),
        Resume::NewRules(s) => {
            log(ctx.log, "--- Quattro's rules changed: told with this message ---");
            (Some(s), format!("{}\n{}", crate::prompts::new_rules(ctx.system), ctx.prompt))
        }
        Resume::New(Some(_)) => (None, with_recap(ctx)),
        Resume::New(None) => (None, ctx.prompt.to_string()),
    }
}

/// The prompt for a conversation started anew in place of an earlier one.
pub(crate) fn with_recap(ctx: &TurnCtx<'_>) -> String {
    match ctx.recap.filter(|r| !r.is_empty()) {
        Some(recap) => format!("{recap}\n{}", ctx.prompt),
        None => ctx.prompt.to_string(),
    }
}

/// Whether a stop was asked for that the turn has not taken yet (the engine's process may go away
/// before the turn sees the stop: a dismissed member's session is ended at once).
pub(crate) fn stop_asked(stop: &Notify) -> bool {
    let asked = stop.notified();
    tokio::pin!(asked);
    asked.as_mut().enable()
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

/// What the agent is doing now: the member's one line (`activity`, as older apps show it) and the
/// same as an action and its target.
#[derive(Clone, Debug, PartialEq)]
pub struct Activity {
    pub line: String,
    pub action: crate::model::Action,
}

impl Activity {
    /// A tool call, from its name and input.
    pub fn tool(name: &str, input: Option<&Value>) -> Self {
        Self { line: describe_tool(name, input), action: action_of(name, input) }
    }

    pub fn thinking() -> Self {
        Self { line: "thinking".into(), action: crate::model::Action::new("think", "") }
    }

    /// Text the agent is writing (its answer).
    pub fn text(text: &str) -> Self {
        Self { line: one_line(text, 120), action: crate::model::Action::new("write", one_line(text, usize::MAX)) }
    }

    /// An edit of a file the engine names apart from a tool call (Codex's file changes).
    pub fn edit(path: &str) -> Self {
        Self { line: format!("edit: {path}"), action: crate::model::Action::new("edit", path) }
    }
}

/// A tool call as an action: what kind of tool, and its main argument whole. Tools the engines
/// name differently for the same thing (Bash, shell, run_command …) are one kind; any other is
/// `tool`, with its name.
pub(crate) fn action_of(name: &str, input: Option<&Value>) -> crate::model::Action {
    let n = name.to_ascii_lowercase().replace(['_', '-', ' '], "");
    let kind = match n.as_str() {
        "bash" | "shell" | "powershell" | "runcommand" | "runterminalcommand" | "commandexecution" | "terminal"
        | "exec" => "run",
        "read" | "readfile" | "view" | "viewfile" | "notebookread" | "cat" | "ls" | "listdir" | "listdirectory" => {
            "read"
        }
        "edit"
        | "write"
        | "multiedit"
        | "notebookedit"
        | "editfile"
        | "writefile"
        | "writetofile"
        | "replacefilecontent"
        | "multireplacefilecontent"
        | "applypatch"
        | "create"
        | "strreplace" => "edit",
        "grep" | "glob" | "search" | "find" | "findbyname" | "grepsearch" | "codebasesearch" | "filesearch" => "search",
        "webfetch" | "websearch" | "fetch" | "readurl" | "readurlcontent" | "searchweb" | "browser" => "web",
        _ => "tool",
    };
    let detail = tool_detail(input).map(|d| one_line(d, usize::MAX));
    let target = match (kind, detail) {
        ("tool", Some(d)) => format!("{name}: {d}"),
        ("tool", None) => name.to_string(),
        (_, d) => d.unwrap_or_default(),
    };
    crate::model::Action::new(kind, target)
}

/// A tool call's main argument (engines name it differently: file_path, Path, CommandLine …).
fn tool_detail(input: Option<&Value>) -> Option<&str> {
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
    input.and_then(Value::as_object).and_then(|o| {
        KEYS.iter().find_map(|k| {
            o.iter()
                .find(|(key, _)| key.replace(['_', '-'], "").eq_ignore_ascii_case(&k.replace('_', "")))
                .and_then(|(_, v)| v.as_str())
        })
    })
}

/// Describes a tool call from its name and input, e.g. "Bash: cargo test".
pub(crate) fn describe_tool(name: &str, input: Option<&Value>) -> String {
    match tool_detail(input) {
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

/// A turn may run as long as it moves on (some agent modes work for a day). One that shows no sign
/// of progress for this long is stopped: the agent or its connection hangs.
pub(crate) const STALL: std::time::Duration = std::time::Duration::from_secs(60 * 60);

/// When a turn last showed progress (output, a step, tokens, a message for it), and so when it
/// counts as stalled ([`STALL`]).
pub(crate) struct Progress {
    last: tokio::time::Instant,
}

impl Progress {
    pub(crate) fn new() -> Self {
        Self::at(tokio::time::Instant::now())
    }

    fn at(now: tokio::time::Instant) -> Self {
        Self { last: now }
    }

    /// The turn moved on just now.
    pub(crate) fn saw(&mut self) {
        self.saw_at(tokio::time::Instant::now());
    }

    fn saw_at(&mut self, now: tokio::time::Instant) {
        self.last = self.last.max(now);
    }

    /// When the turn counts as stalled if nothing shows before.
    pub(crate) fn deadline(&self) -> tokio::time::Instant {
        self.last + STALL
    }

    pub(crate) fn stalled(&self) -> bool {
        self.stalled_at(tokio::time::Instant::now())
    }

    fn stalled_at(&self, now: tokio::time::Instant) -> bool {
        now >= self.deadline()
    }

    /// The wall-clock time of the last progress (to compare with file times).
    pub(crate) fn last_seen(&self) -> std::time::SystemTime {
        std::time::SystemTime::now() - self.last.elapsed()
    }

    /// Why a stalled turn was stopped.
    pub(crate) fn error() -> String {
        format!("no activity for {} minutes, so the turn was stopped", STALL.as_secs() / 60)
    }
}

/// A tool command of this conversation of the member still runs on this computer (a build, a test, a download, with
/// everything it started): a quiet turn waiting on it is not stalled. Reads every process, so it is
/// asked only once a turn has gone quiet.
pub(crate) async fn command_running(member: &Member) -> bool {
    let (group_id, name, topic) = (member.group_id, member.name.clone(), member.topic);
    tokio::task::spawn_blocking(move || {
        let procs = crate::leftovers::processes();
        // (another topic's build says nothing about this one)
        let found = crate::leftovers::found_older(&procs, group_id, u64::MAX);
        found.get(&name).is_some_and(|all| all.iter().any(|p| p.topic == topic))
    })
    .await
    .unwrap_or(false)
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

    #[tokio::test]
    async fn a_stop_not_taken_yet_is_seen() {
        let stop = Notify::new();
        assert!(!stop_asked(&stop));
        stop.notify_one();
        assert!(stop_asked(&stop));
    }
    use crate::model::Action;

    /// The engines' tools as actions: one kind for the same thing however an engine names it, the
    /// target whole; an unknown tool keeps its name.
    #[test]
    fn tools_are_actions_whatever_the_engine_calls_them() {
        let a = |name: &str, input: Value| action_of(name, Some(&input));
        let long = format!("cargo test {}", "x".repeat(200));
        assert_eq!(a("Bash", serde_json::json!({ "command": long })), Action::new("run", long.clone()));
        assert_eq!(a("run_command", serde_json::json!({ "CommandLine": "git status" })).kind, "run");
        assert_eq!(a("shell", serde_json::json!({ "command": "ls" })).kind, "run");
        assert_eq!(a("Read", serde_json::json!({ "file_path": "a.rs" })), Action::new("read", "a.rs"));
        assert_eq!(a("view_file", serde_json::json!({ "AbsolutePath": "/p/a.js" })), Action::new("read", "/p/a.js"));
        assert_eq!(a("Edit", serde_json::json!({ "file_path": "a.rs" })), Action::new("edit", "a.rs"));
        assert_eq!(a("write_to_file", serde_json::json!({ "TargetFile": "b.ts" })), Action::new("edit", "b.ts"));
        assert_eq!(a("Grep", serde_json::json!({ "pattern": "fn main" })), Action::new("search", "fn main"));
        assert_eq!(a("WebFetch", serde_json::json!({ "url": "https://x.dev" })), Action::new("web", "https://x.dev"));
        assert_eq!(a("web search", serde_json::json!({ "query": "rust" })), Action::new("web", "rust"));
        assert_eq!(a("mcp__phone__tap", serde_json::json!({})), Action::new("tool", "mcp__phone__tap"));
        assert_eq!(a("Task", serde_json::json!({ "description": "audit" })), Action::new("tool", "Task: audit"));
        assert!(!Activity::thinking().action.is_step() && !Activity::text("done.").action.is_step());
        assert_eq!(Activity::text("line one\nline two").action, Action::new("write", "line one"));
    }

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

    /// A turn is stopped for going quiet, not for running long: steady progress for longer than
    /// the old three-hour cap (a day here) never stalls it; silence past the limit does.
    #[test]
    fn a_turn_stalls_only_when_it_goes_quiet() {
        use std::time::Duration;
        let t0 = tokio::time::Instant::now();
        let mut p = Progress::at(t0);
        let step = Duration::from_secs(10 * 60);
        let mut now = t0;
        // a day of work with something every ten minutes
        while now < t0 + Duration::from_secs(24 * 60 * 60) {
            now += step;
            assert!(!p.stalled_at(now), "stalled after {:?} of steady work", now - t0);
            p.saw_at(now);
        }
        // a long quiet stretch (a build without output) that ends in time
        assert!(!p.stalled_at(now + STALL - Duration::from_secs(1)));
        // silence past the limit
        assert!(p.stalled_at(now + STALL));
        assert!(p.stalled_at(now + STALL + step));
        // progress reported late (an earlier time) does not move the clock back
        p.saw_at(now - step);
        assert!(p.stalled_at(now + STALL));
        assert_eq!(Progress::error(), "no activity for 60 minutes, so the turn was stopped");
    }
}
