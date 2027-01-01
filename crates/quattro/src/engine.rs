//! Engines: how a member's turn runs on each CLI agent. The scheduler builds a [`TurnCtx`] and
//! calls [`run_turn`]; the engine drives its agent until the turn ends and reports an [`Outcome`].
//!
//! - Claude Code: one background session per member (`claude --bg`), messaged through its inbox,
//!   which takes messages mid-turn ([`claude`]).
//! - Codex: one thread per member on a Codex app-server the daemon keeps; messages that arrive
//!   mid-turn are added to the running turn ([`codex`]).
//! - Antigravity: one `agy acp` process and session per member, held by a small process of its own
//!   ([`holder`]); a message that arrives mid-turn is another prompt, which the running turn takes
//!   over ([`agy`]).
//!
//! They all run outside the daemon. One handing over to a newer one leaves its turns to it: each
//! engine reports what following its turn needs (`TurnCtx::handoff`), and the successor follows the
//! turn on from there (`TurnCtx::adopt`).

use std::io::Write;
use std::path::Path;

use anyhow::Result;
use serde_json::Value;
use tokio::sync::{Notify, mpsc};

use crate::model::{Member, Usage};

pub mod agy;
pub mod agy_tokens;
pub(crate) mod asides;
pub mod catalog;
pub(crate) mod circles;
pub mod claude;
pub mod codex;
pub(crate) mod env;
pub mod holder;
mod kind;
pub mod launch;
pub mod passing;
pub(crate) mod quota;
pub(crate) mod usage;

pub(crate) use kind::Engine;

/// Messages on their way to a turn at work, as its engine gives them to the agent. The engine reports
/// each it knows to be taken (`TurnCtx::taken`): only those are settled with the turn.
#[derive(Debug, Clone, Default, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(default)]
pub struct Mail {
    pub text: String,
    /// The messages in it (none for a turn's own prompt).
    pub ids: Vec<i64>,
    /// The newest message in the chat as it was sent: the member has read up to there once it is taken.
    pub upto: i64,
}

impl From<&str> for Mail {
    fn from(text: &str) -> Self {
        Self { text: text.into(), ..Self::default() }
    }
}

/// The mail a handoff holds under `key` (one of an older version: the texts alone).
fn mail_in(state: &Value, key: &str) -> Vec<Mail> {
    let all = state[key].as_array().map(Vec::as_slice).unwrap_or_default();
    all.iter().filter_map(|m| m.as_str().map(Mail::from).or_else(|| serde::Deserialize::deserialize(m).ok())).collect()
}

/// The messages the next daemon's engine goes on with, by what this one's left it (`handoff`): given to
/// the agent, or held for it. Any other on its way to the turn has not reached the engine.
pub fn carries(state: &Value) -> Vec<i64> {
    ["held", "on_the_way"].iter().flat_map(|key| mail_in(state, key)).flat_map(|m| m.ids).collect()
}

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
    pub live: Option<&'a mut mpsc::UnboundedReceiver<Mail>>,
    /// The engine reports what came through `live` once the agent has really taken it. The rest goes
    /// to the member's next turn.
    pub taken: &'a (dyn Fn(&Mail) + Send + Sync),
    /// Events the engine reports about this turn as they happen (Claude Code hooks: the JSON each
    /// hook posts to the daemon), for engines that report them (`reports_turns`).
    pub hooks: Option<&'a mut mpsc::UnboundedReceiver<Value>>,
    /// Reports what the agent is doing now (one line, and as an action).
    pub activity: &'a (dyn Fn(Activity) + Send + Sync),
    /// Reports what the model wrote, each piece whole and once, before the step that follows it
    /// (crate::engine::asides). Not its thinking.
    pub said: &'a (dyn Fn(&str) + Send + Sync),
    /// Whether the daemon received a chat message or decision from this run.
    pub posted: &'a (dyn Fn() -> Result<bool> + Send + Sync),
    /// Reports a step the agent took (a tool call) with the files it changes (an edit; paths as
    /// the agent gives them, none for other tools).
    pub step: &'a (dyn Fn(Vec<String>) + Send + Sync),
    /// Reports the model’s token counter, if available, and how full its
    /// context is now when the engine says. Only what the engine itself reports: no estimates.
    pub usage: &'a (dyn Fn(Option<crate::model::TokenReport<'_>>, Option<crate::model::ContextUse>) + Send + Sync),
    /// Reports the engine account's usage allowance as the engine pushed it during the turn: only
    /// the limits it names (crate::engine::quota).
    pub quota: &'a (dyn Fn(quota::Quota) + Send + Sync),
    /// What the member kept for itself on its task (crate::work::kept): given back once the engine has
    /// shortened its memory. (Claude Code asks for it itself: the hook in its settings.)
    pub kept: &'a (dyn Fn() -> Option<String> + Send + Sync),
    /// Reports an API error the engine retries by itself (crate::work::alerts).
    pub retried: &'a (dyn Fn(&str) + Send + Sync),
    /// The engine reports the member's session as soon as that has the turn's message, with its own
    /// state of it written: a turn cut short from then on (the daemon, the PC) is gone on with there,
    /// not begun again in another.
    pub started: &'a (dyn Fn(&str) + Send + Sync),
    /// The engine reports what another daemon would need to follow this turn on, once
    /// the turn runs; again when it changes.
    pub handoff: &'a (dyn Fn(Value) + Send + Sync),
    /// A reload of the member's engine setup was asked for (new MCP servers, skills): the engine
    /// makes its session take them before this turn (the conversation is kept).
    pub reload: bool,
    /// Set when this daemon takes over a turn a previous one left (what that one reported through
    /// `handoff`): the engine follows the running turn instead of starting one.
    pub adopt: Option<&'a Value>,
    /// Begin in a copy of this session (`session` is `None` then).
    pub fork: Option<Fork<'a>>,
}

/// A member's first turn in a thread split off from another (crate::work::fork): it begins in a copy of
/// the session it has there. That session is left as it is, and may be at work meanwhile.
pub struct Fork<'a> {
    pub from: &'a crate::work::fork::Source,
    /// The turn's message when the session could not be copied, which `failed` is told.
    pub without: &'a str,
    pub failed: &'a (dyn Fn() + Send + Sync),
}

/// Engines that copy a session up to any point; the others only as it is now.
pub fn cuts_sessions(engine: &str) -> bool {
    match Engine::parse(engine) {
        Some(Engine::Claude | Engine::Codex) => true,
        Some(Engine::Agy) | None => false,
    }
}

impl TurnCtx<'_> {
    /// At how many tokens the engine makes a summary of the member's conversation (crate::checks::project);
    /// `None` leaves it to the engine. It does so between two steps, in a long turn too: none of them
    /// offers it only between turns.
    fn memory(&self) -> Option<u64> {
        crate::checks::project::Project::of(self.cwd).memory()
    }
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
    /// What failed passes by itself, or does not, when the engine says so beside its message
    /// (crate::engine::passing).
    pub passing: Option<bool>,
}

/// Whether the engine takes messages while a turn runs.
pub fn live_input(engine: &str) -> bool {
    match Engine::parse(engine) {
        Some(Engine::Claude | Engine::Codex | Engine::Agy) => true,
        None => false,
    }
}

/// Engines whose turns a daemon follows on that finds them left by one that crashed: what they need
/// for it is kept in the store while they run.
pub fn outlives_a_crash(engine: &str) -> bool {
    match Engine::parse(engine) {
        Some(Engine::Agy) => true,
        Some(Engine::Claude | Engine::Codex) | None => false,
    }
}

/// Whether the turn a previous daemon left (what it kept for it) can still be followed on.
pub async fn goes_on(engine: &str, handoff: &Value) -> bool {
    match Engine::parse(engine) {
        Some(Engine::Agy) => agy::goes_on(&handoff["engine"]).await,
        Some(Engine::Claude | Engine::Codex) | None => true,
    }
}

/// Engines whose sessions report their turns to the daemon (`POST /api/hooks/claude`): when the
/// member takes a message, when its turn ends or fails. Others report through their own protocol.
pub fn reports_turns(engine: &str) -> bool {
    match Engine::parse(engine) {
        Some(Engine::Claude) => true,
        Some(Engine::Agy | Engine::Codex) | None => false,
    }
}

pub async fn run_turn(engine: &str, mut ctx: TurnCtx<'_>) -> Result<Outcome> {
    let kind = Engine::parse(engine).ok_or_else(|| anyhow::anyhow!("unknown engine {engine}"))?;
    // (a turn followed on runs already)
    if ctx.adopt.is_none() {
        folder_there(ctx.cwd).await?;
    }
    let copy;
    if let Some(f) = ctx.fork.take() {
        let made = match kind {
            Engine::Claude => claude::fork(&ctx, f.from).await,
            Engine::Codex => codex::fork(&ctx, f.from).await,
            Engine::Agy => agy::fork(&ctx, f.from).await,
        };
        match made {
            Ok(id) => {
                log(ctx.log, &format!("--- {engine}: a copy of the session {} ---", f.from.session));
                copy = id;
                ctx.session = Some(&copy);
            }
            Err(e) => {
                log(ctx.log, &format!("--- {engine}: could not copy the session {}: {e:#} ---", f.from.session));
                ctx.prompt = f.without;
                (f.failed)();
            }
        }
    }
    match kind {
        Engine::Claude => claude::run_turn(ctx).await,
        Engine::Codex => codex::run_turn(ctx).await,
        Engine::Agy => agy::run_turn(ctx).await,
    }
}

/// Fails when the project folder is missing. Checked before any engine starts: the system's own error
/// for it reads as if the engine's program were not found, and Codex's server starts elsewhere.
async fn folder_there(cwd: &Path) -> Result<()> {
    match tokio::fs::metadata(cwd).await {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            anyhow::bail!("the project folder {} does not exist", cwd.display())
        }
        _ => Ok(()),
    }
}

/// How long a member stays idle before its engine process is put away: memory held against the
/// seconds a restart adds to the next turn (about half of the next turns come within 2–3 minutes).
pub fn park_after(engine: &str) -> std::time::Duration {
    let minutes = match Engine::parse(engine) {
        // a new process loads the session in ~2 s; ~200 MB a member
        Some(Engine::Agy) => 2,
        // a resume takes ~3 s and keeps the server-side prompt cache; the heaviest (~600 MB private)
        Some(Engine::Claude) => 3,
        // codex: one app-server for every member, ~6 s to restart with its MCP servers
        Some(Engine::Codex) | None => 10,
    };
    std::time::Duration::from_secs(minutes * 60)
}

/// Engines whose one process serves all their members (the Codex app-server): it is put away only
/// once every one of them has been idle for [`park_after`].
pub fn shared_process(engine: &str) -> bool {
    match Engine::parse(engine) {
        Some(Engine::Codex) => true,
        Some(Engine::Agy | Engine::Claude) | None => false,
    }
}

/// The member is idle: put its engine process away to free memory. Its conversation is kept, and
/// the next turn brings it back (a stopped Claude Code session is resumed, the Codex app-server
/// restarted and the thread resumed, an Antigravity session loaded in a new process). False when its
/// session is at work, with no turn of ours, and stays.
pub async fn park(member: &Member) -> bool {
    match (Engine::parse(&member.engine), member.session_id.as_deref()) {
        (Some(Engine::Claude), Some(s)) => return claude::park(s).await,
        (Some(Engine::Codex), _) => codex::park().await,
        (Some(Engine::Agy), _) => agy::park(member.id).await,
        (Some(Engine::Claude), None) | (None, _) => {}
    }
    true
}

/// Whether the member's conversation can still be resumed (a member brought back after a while):
/// Claude Code keeps transcripts for a limited time; Codex threads and Antigravity sessions stay.
pub fn has_conversation(member: &Member) -> bool {
    match (Engine::parse(&member.engine), member.session_id.as_deref()) {
        (_, None) => false,
        (Some(Engine::Claude), Some(s)) => claude::has_transcript(s),
        (Some(Engine::Agy | Engine::Codex) | None, Some(_)) => true,
    }
}

/// Which of `members`' conversations can no longer be resumed (`(member_id, session_id)`), checking
/// Claude transcripts in a single pass over disk.
pub fn missing_conversations(members: &[Member]) -> Vec<(i64, String)> {
    let claude_sessions: Vec<(i64, &str)> = members
        .iter()
        .filter(|m| match Engine::parse(&m.engine) {
            Some(Engine::Claude) => true,
            Some(Engine::Codex | Engine::Agy) | None => false,
        })
        .filter_map(|m| m.session_id.as_deref().map(|s| (m.id, s)))
        .collect();
    if claude_sessions.is_empty() {
        return Vec::new();
    }
    let present = claude::existing_transcripts(claude_sessions.iter().map(|(_, s)| *s));
    claude_sessions.into_iter().filter(|(_, s)| !present.contains(*s)).map(|(id, s)| (id, s.to_string())).collect()
}

/// The member goes on without this conversation: free what the engine keeps, but not the files the
/// member made.
pub async fn replace(home: &Path, member: &Member) {
    match (Engine::parse(&member.engine), member.session_id.as_deref()) {
        (Some(Engine::Claude), Some(s)) => claude::replace(home, member.id, s).await,
        (Some(Engine::Agy | Engine::Codex) | None, _) | (Some(Engine::Claude), None) => forget(member).await,
    }
}

/// A member is gone, and its conversation with it: free what the engine keeps.
/// (A dismissed member's conversation stays resumable: Claude Code keeps the transcript, a Codex
/// thread is only archived.)
pub async fn forget(member: &Member) {
    match (Engine::parse(&member.engine), member.session_id.as_deref()) {
        (Some(Engine::Claude), Some(s)) => claude::forget(s).await,
        (Some(Engine::Codex), Some(s)) => codex::forget(s).await,
        (Some(Engine::Agy), _) => agy::forget(member.id).await,
        (Some(Engine::Claude | Engine::Codex), None) | (None, _) => {}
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

/// Every process, with whose it is. `sessions`: the Claude sessions of members, for what macOS
/// hides ([`crate::runtime::leftovers::adopt`]).
pub(crate) fn processes(home: &Path, sessions: &[(String, (i64, String))]) -> Vec<crate::runtime::leftovers::Proc> {
    let mut procs = crate::runtime::leftovers::processes(home);
    if cfg!(target_os = "macos") {
        let ids: Vec<String> = sessions.iter().map(|(id, _)| id.clone()).collect();
        let running: Vec<_> = claude::running(&ids)
            .into_iter()
            .filter_map(|(id, pid, start)| {
                let tag = sessions.iter().find(|s| s.0 == id)?.1.clone();
                Some(crate::runtime::leftovers::Session { pid, start, tag })
            })
            .collect();
        crate::runtime::leftovers::adopt(&mut procs, &running);
    }
    procs
}

/// A tool command of the member still runs on this computer (a build, a test, a download, with
/// everything it started): a quiet turn waiting on it is not stalled. Reads every process, so it is
/// asked only once a turn has gone quiet.
/// (`session`: a Claude member's, whose process its commands run under.)
pub(crate) async fn command_running(home: &Path, member: &Member, session: Option<&str>) -> bool {
    let (home, group_id, name) = (home.to_path_buf(), member.group_id, member.name.clone());
    let sessions: Vec<_> = session.map(|s| (s.to_string(), (group_id, name.clone()))).into_iter().collect();
    tokio::task::spawn_blocking(move || {
        let procs = processes(&home, &sessions);
        crate::runtime::leftovers::found_older(&procs, group_id, u64::MAX).contains_key(&name)
    })
    .await
    .unwrap_or(false)
}

/// Only for turns already running at the first upgrade. Recover the old
/// daemon's last counters from this run's log. Never infer a model or
/// change the recorded total. Ignore incomplete or inconsistent logs.
pub fn old_counters(path: &Path, engine: &str, expected: Usage) -> Option<std::collections::HashMap<String, Usage>> {
    use std::io::{BufRead, BufReader};
    let mut counters = std::collections::HashMap::<String, Usage>::new();
    let mut sum = Usage::default();
    let kind = Engine::parse(engine);
    for line in BufReader::new(std::fs::File::open(path).ok()?).lines() {
        let line = line.ok()?;
        if !line.contains("usage") && !line.contains("thread/tokenUsage/updated") {
            continue;
        }
        let Some(v) = parse_json(&line) else { continue };
        let (id, total, first) = match kind {
            Some(Engine::Claude) => {
                let Some((r, _)) = claude::usage_of(&v) else { continue };
                (r.counter, r.total, r.first)
            }
            Some(Engine::Codex) if str_at(&v, "/method") == Some("thread/tokenUsage/updated") => {
                let (total, last, _) = codex::token_usage(&v["params"]["tokenUsage"])?;
                (str_at(&v, "/params/threadId")?, total, last)
            }
            Some(Engine::Agy | Engine::Codex) | None => continue,
        };
        let delta = counters.get(id).map_or(first, |before| total.since(before));
        sum.add(&delta);
        counters.insert(id.to_string(), total);
    }
    (sum == expected).then_some(counters)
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

    #[tokio::test]
    async fn a_missing_project_folder_is_named() {
        for engine in ["claude", "codex", "agy"] {
            asides::tests::replay(engine, async |ctx| {
                let gone = ctx.cwd.join("gone");
                let e = run_turn(engine, TurnCtx { cwd: &gone, ..ctx }).await.expect_err("no folder to work in");
                assert_eq!(format!("{e:#}"), format!("the project folder {} does not exist", gone.display()));
            })
            .await;
        }
    }

    /// The engines' tools as actions: one kind for the same thing however an engine names it, the
    /// target whole; an unknown tool keeps its name.
    #[test]
    fn tools_are_actions_whatever_the_engine_calls_them() {
        let a = |name: &str, input: Value| action_of(name, Some(&input));
        let long = format!("cargo test {}", "x".repeat(200));
        assert_eq!(a("Bash", serde_json::json!({ "command": long })), Action::new("run", long));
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
