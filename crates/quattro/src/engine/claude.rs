//! Claude Code members run as Claude Code background sessions (`claude --bg`): one live
//! conversation per member, kept while its setup (instructions, model, effort) stays the same.
//!
//! A turn is a message into the session — through its inbox while the session is live, else by
//! waking it with `claude --bg --resume` — followed through the session's status file and its
//! transcript until the session is idle again. Messages that arrive meanwhile go into the inbox
//! too, so the session takes them mid-turn.
//!
//! The session runs outside the daemon, so a daemon handing over leaves the turn to the next one:
//! what following it needs is the session id, how far the transcript was read, and whether the
//! session took the message yet (`TurnCtx::handoff`).
//!
//! What Claude Code keeps on disk (observed with 2.1.332):
//! - `<config>/sessions/<pid>.json`: a live session: `sessionId`, `status` (busy | idle | waiting
//!   | shell), `messagingSocketPath` (a Unix socket, a named pipe on Windows);
//! - `<config>/sessions/<pid>.<sha256 of the socket path>.key`: `{"peerToken"}` for the inbox
//!   (the path is lowercased first on Windows);
//! - `<config>/projects/<dir>/<sessionId>.jsonl`: the transcript.

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use anyhow::{Context, Result, bail};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio::io::AsyncWriteExt;

use super::{Activity, Mail, Outcome, Progress, TurnCtx, command_running, edited_files, log, parse_json, str_at};
use crate::model::{ContextUse, TokenReport, Usage};

/// How often the session's status and transcript are read while a turn runs.
const POLL: Duration = Duration::from_millis(600);
/// Idle this long (after working) ends the turn: a short idle between steps is not the end.
const SETTLE: Duration = Duration::from_millis(1500);
/// An idle session takes a message in its inbox at once; one it has not taken after this long does
/// not keep the turn open any more.
const TAKES: Duration = Duration::from_secs(10);
/// A session that is gone this long after the message, with no sign of having taken it, is woken.
const REWAKE: Duration = Duration::from_secs(15);
/// A session that shows no sign of taking the message within this long has failed the turn (a
/// resume can be slow: MCP servers starting, a long conversation loading). It is stopped first,
/// so it does not take the message later with nobody following it (and again on a retry).
const NO_START: Duration = Duration::from_secs(5 * 60);
/// How long a `claude` command may take (`--bg` returns once the session is started).
const COMMAND: Duration = Duration::from_secs(3 * 60);
/// How long a session started or woken by `claude --bg` may take to show up (a slow resume would
/// otherwise be stopped and started again, and fail the same way).
const COME_UP: Duration = Duration::from_secs(2 * 60);
/// Claude Code brings a session whose process died back by itself, and it goes on where it was (seen
/// after 11 seconds, 80 on a busy computer); one that does not go on within this long is lost.
const COME_BACK: Duration = Duration::from_secs(3 * 60);
/// Longer prompts go to a file (Windows limits a command line to 32 K characters).
const MAX_INLINE_PROMPT: usize = 12_000;

// ---------------------------------------------------------------- where Claude Code keeps things

#[cfg(test)]
thread_local! {
    /// The config folder of made-up sessions (tests).
    static MADE_UP: std::cell::RefCell<Option<PathBuf>> = const { std::cell::RefCell::new(None) };
    /// What sessions made up for a test are given, instead of their sockets.
    static INBOX: std::cell::RefCell<Option<Vec<String>>> = const { std::cell::RefCell::new(None) };
    /// What the `claude` command prints in a test, instead of being run.
    static PRINTS: std::cell::RefCell<Option<String>> = const { std::cell::RefCell::new(None) };
}

fn config_dir() -> PathBuf {
    #[cfg(test)]
    if let Some(dir) = MADE_UP.with_borrow(Clone::clone) {
        return dir;
    }
    config_dir_var().unwrap_or_else(|| dirs::home_dir().unwrap_or_default().join(".claude"))
}

/// `CLAUDE_CONFIG_DIR` as the sessions get it.
fn config_dir_var() -> Option<PathBuf> {
    session_var("CLAUDE_CONFIG_DIR").map(PathBuf::from)
}

/// The variables of the login shell a session is started through (the launch setting's `shell`),
/// read before each turn: Claude Code finds its config through them.
const SHELL_VARS: [&str; 2] = ["CLAUDE_CONFIG_DIR", "CLAUDE_CODE_CUSTOM_OAUTH_URL"];

fn shell_vars() -> &'static std::sync::Mutex<Vec<(String, String)>> {
    static VARS: std::sync::OnceLock<std::sync::Mutex<Vec<(String, String)>>> = std::sync::OnceLock::new();
    VARS.get_or_init(Default::default)
}

async fn read_shell_vars() {
    let vars =
        if super::launch::get("claude").shell { crate::user_path::shell_vars(&SHELL_VARS).await } else { vec![] };
    *shell_vars().lock().unwrap_or_else(|e| e.into_inner()) = vars;
}

/// A variable as the sessions get it: the launch setting's, else the login shell's (a session
/// started through it), else the daemon's. Empty counts as unset.
fn session_var(name: &str) -> Option<String> {
    let shell = || {
        shell_vars().lock().unwrap_or_else(|e| e.into_inner()).iter().find(|(k, _)| k == name).map(|(_, v)| v.clone())
    };
    super::launch::get("claude")
        .env
        .get(name)
        .cloned()
        .or_else(shell)
        .or_else(|| std::env::var(name).ok())
        .filter(|v| !v.is_empty())
}

/// The config files a session reads folder trust from: `.claude.json` in the config folder (else
/// the home folder; `.claude-custom-oauth.json` with a custom OAuth URL), and the legacy
/// `.config.json` of the config folder when there is one (Claude Code reads it first).
fn trust_files() -> Vec<PathBuf> {
    let home = dirs::home_dir().unwrap_or_default();
    let dir = config_dir_var();
    let suffix = if session_var("CLAUDE_CODE_CUSTOM_OAUTH_URL").is_some() { "-custom-oauth" } else { "" };
    let primary = dir.clone().unwrap_or_else(|| home.clone()).join(format!(".claude{suffix}.json"));
    let legacy = dir.unwrap_or_else(|| home.join(".claude")).join(".config.json");
    let mut files = vec![primary];
    if legacy.is_file() {
        files.push(legacy);
    }
    files
}

/// A live session, from its file in `sessions/`.
struct Live {
    pid: u64,
    status: String,
    socket: String,
}

fn live(session: &str) -> Option<Live> {
    let dir = config_dir().join("sessions");
    for entry in std::fs::read_dir(&dir).ok()?.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if !name.ends_with(".json") || !name.trim_end_matches(".json").chars().all(|c| c.is_ascii_digit()) {
            continue;
        }
        let Some(v) = std::fs::read_to_string(entry.path()).ok().and_then(|t| parse_json(&t)) else { continue };
        if str_at(&v, "/sessionId") != Some(session) {
            continue;
        }
        // a spare or parked process is not the session's live owner
        if v.get("spare").and_then(Value::as_bool) == Some(true)
            || str_at(&v, "/parkedJobId").is_some_and(|s| !s.is_empty())
        {
            continue;
        }
        // (a file can outlive a session that crashed: delivery then fails, and the turn checks)
        let pid = v.get("pid").and_then(Value::as_u64)?;
        return Some(Live {
            pid,
            status: str_at(&v, "/status").unwrap_or("").to_string(),
            socket: str_at(&v, "/messagingSocketPath").unwrap_or("").to_string(),
        });
    }
    None
}

fn process_alive(pid: u64) -> bool {
    // (not `tasklist`: 0.2 s each time, for every member at work every few seconds)
    #[cfg(windows)]
    {
        use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};
        let pid = Pid::from(pid as usize);
        let mut sys = System::new();
        sys.refresh_processes_specifics(ProcessesToUpdate::Some(&[pid]), true, ProcessRefreshKind::nothing());
        sys.process(pid).is_some()
    }
    #[cfg(not(windows))]
    {
        std::process::Command::new("kill").args(["-0", &pid.to_string()]).status().is_ok_and(|s| s.success())
    }
}

/// The session's conversation is still on disk (it can be resumed).
pub fn has_transcript(session: &str) -> bool {
    transcript(session).is_some()
}

/// Which of `sessions` still have a transcript on disk, in one pass over the projects folder.
pub fn existing_transcripts<'a>(sessions: impl IntoIterator<Item = &'a str>) -> std::collections::HashSet<String> {
    existing_transcripts_in(&config_dir().join("projects"), sessions)
}

fn existing_transcripts_in<'a>(
    root: &Path,
    sessions: impl IntoIterator<Item = &'a str>,
) -> std::collections::HashSet<String> {
    let mut pending: std::collections::HashSet<&str> = sessions.into_iter().collect();
    let mut found = std::collections::HashSet::new();
    if pending.is_empty() {
        return found;
    }
    let Ok(dirs) = std::fs::read_dir(root) else {
        return found;
    };
    for entry in dirs.flatten() {
        let dir = entry.path();
        pending.retain(|s| {
            if dir.join(format!("{s}.jsonl")).is_file() {
                found.insert((*s).to_string());
                false
            } else {
                true
            }
        });
        if pending.is_empty() {
            break;
        }
    }
    found
}

/// The session's transcript (it appears once the session has written something).
fn transcript(session: &str) -> Option<PathBuf> {
    let root = config_dir().join("projects");
    std::fs::read_dir(root)
        .ok()?
        .flatten()
        .map(|d| d.path().join(format!("{session}.jsonl")))
        .filter(|p| p.is_file())
        .max_by_key(|p| std::fs::metadata(p).and_then(|m| m.modified()).ok())
}

// ---------------------------------------------------------------- setup

/// `claude --bg` refuses a folder whose trust prompt was never accepted (and a session in such a
/// folder runs no hooks of its `--settings`, Quattro's included): accept it for the group's folder,
/// what running `claude` there once and answering yes records, in every config file the session
/// may read it from and under every spelling it may look it up by. Only that folder.
fn trust(cwd: &Path) -> Result<()> {
    let keys = trust_keys(cwd);
    let files = trust_files();
    for file in &files {
        trust_in(file, &keys).with_context(|| format!("recording folder trust in {}", file.display()))?;
    }
    Ok(())
}

/// The spellings Claude Code may look the folder up by: as given and as the file system has it
/// (symbolic links resolved: macOS `/tmp` is `/private/tmp`), Unicode in NFC, `/` on Windows.
fn trust_keys(cwd: &Path) -> Vec<String> {
    use unicode_normalization::UnicodeNormalization;
    let real = std::fs::canonicalize(cwd).ok().map(|p| crate::app::dunce(&p));
    let mut keys: Vec<String> = Vec::new();
    for spelling in std::iter::once(crate::app::dunce(cwd)).chain(real) {
        let mut key: String = spelling.nfc().collect();
        if cfg!(windows) {
            key = key.replace('\\', "/");
        }
        // as Node's path.normalize leaves it: no trailing separator but the root's
        while key.len() > 1 && key.ends_with('/') && !key.ends_with(":/") {
            key.pop();
        }
        if !keys.contains(&key) {
            keys.push(key);
        }
    }
    keys
}

/// Sets `hasTrustDialogAccepted` for the keys (and `bypassPermissionsModeAccepted`) in one config
/// file (created when missing), written
/// only when something changes, through a file beside it.
fn trust_in(file: &Path, keys: &[String]) -> Result<()> {
    let Some(first) = with_trust(read_config(file)?, keys)? else { return Ok(()) };
    let new = !file.exists() && !was_there(file);
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir)?;
    }
    // one writer at a time: turns starting together, also of another daemon, share this file
    let lock = std::fs::File::options().create(true).truncate(false).write(true).open(beside(file, LOCK))?;
    lock.lock()?;
    // as it is now: someone may have written it while this waited
    let cfg = if new && !file.exists() { Some(first) } else { with_trust(read_config(file)?, keys)? };
    let Some(cfg) = cfg else { return Ok(()) };
    let tmp = beside(file, ".quattro-tmp");
    crate::auth::write_private(&tmp, &serde_json::to_vec_pretty(&cfg)?)?;
    // (Windows refuses the rename while Claude Code has the file open)
    patiently(|| std::fs::rename(&tmp, file))?;
    Ok(())
}

/// Tries for up to two seconds: Claude Code replaces its config file while others use it.
fn patiently<T, E>(mut f: impl FnMut() -> Result<T, E>) -> Result<T, E> {
    for _ in 0..40 {
        if let Ok(v) = f() {
            return Ok(v);
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    f()
}

/// Claude Code's config. Missing or cut short for a moment (it is being replaced) is waited out. One
/// that stays unreadable is an error, and so is one that is gone though it was there before: the
/// turn fails and says so. An empty one is made only where there never was any; anything else would
/// throw away the user's settings.
fn read_config(file: &Path) -> Result<Value> {
    patiently(|| {
        let text = std::fs::read_to_string(file)?;
        let cfg: Value = serde_json::from_str(text.trim_start_matches('\u{feff}'))?;
        anyhow::ensure!(cfg.is_object(), "it is not a JSON object");
        Ok(cfg)
    })
    .or_else(|e: anyhow::Error| match e.downcast_ref::<std::io::Error>() {
        Some(io) if io.kind() == std::io::ErrorKind::NotFound && !was_there(file) => Ok(json!({})),
        _ => Err(e),
    })
}

/// Whether the config was there before: Quattro has written it (its lock is beside it), or Claude
/// Code has kept backups of it.
fn was_there(file: &Path) -> bool {
    let dir = file.parent().unwrap_or(Path::new(""));
    let backups = |d: PathBuf| std::fs::read_dir(d).is_ok_and(|mut all| all.next().is_some());
    beside(file, LOCK).exists() || backups(dir.join("backups")) || backups(dir.join(".claude").join("backups"))
}

/// Taken by whoever writes the config; it stays, empty, beside it.
const LOCK: &str = ".quattro-lock";

fn beside(file: &Path, what: &str) -> PathBuf {
    let mut name = file.file_name().unwrap_or_default().to_os_string();
    name.push(what);
    file.with_file_name(name)
}

/// The config with these folders trusted; `None` when they are already.
fn with_trust(mut cfg: Value, keys: &[String]) -> Result<Option<Value>> {
    let projects = cfg.as_object_mut().context("it is not a JSON object")?.entry("projects").or_insert(json!({}));
    let projects = projects.as_object_mut().context("its projects are not an object")?;
    let mut changed = false;
    for key in keys {
        let entry = projects.entry(key.clone()).or_insert(json!({}));
        let entry = entry.as_object_mut().context("a project entry is not an object")?;
        if entry.get("hasTrustDialogAccepted") != Some(&Value::Bool(true)) {
            entry.insert("hasTrustDialogAccepted".into(), true.into());
            changed = true;
        }
    }
    // members run with bypassPermissions (--permission-mode, as Quattro starts them everywhere):
    // `claude --bg` refuses that until its one-time warning was accepted, which a session in the
    // background cannot answer (a config folder where Claude Code never ran that way, a wrapper's)
    let root = cfg.as_object_mut().context("it is not a JSON object")?;
    if root.get("bypassPermissionsModeAccepted") != Some(&Value::Bool(true)) {
        root.insert("bypassPermissionsModeAccepted".into(), true.into());
        changed = true;
    }
    Ok(changed.then_some(cfg))
}

/// The provider variables of the daemon's environment, unless the user's settings choose a
/// provider themselves (then forwarding would mix one provider's token with another's URL).
/// Background sessions do not see the environment of whoever started them.
fn provider_env() -> Vec<(String, String)> {
    let chooses = |k: &str| {
        matches!(k, "ANTHROPIC_BASE_URL" | "ANTHROPIC_AUTH_TOKEN" | "ANTHROPIC_API_KEY" | "CLAUDE_CODE_OAUTH_TOKEN")
            || k.starts_with("CLAUDE_CODE_USE_")
    };
    let user = std::fs::read_to_string(config_dir().join("settings.json")).ok().and_then(|t| parse_json(&t));
    let user_chooses = user.as_ref().is_some_and(|u| {
        u.get("apiKeyHelper").and_then(Value::as_str).is_some_and(|s| !s.is_empty())
            || u.get("env").and_then(Value::as_object).is_some_and(|e| e.keys().any(|k| chooses(k)))
    });
    if user_chooses {
        return vec![];
    }
    std::env::vars()
        .filter(|(k, v)| {
            !v.is_empty() && (k.starts_with("ANTHROPIC_") || chooses(k) || k == "CLAUDE_CODE_SUBAGENT_MODEL")
        })
        .collect()
}

/// The member's state kept between turns: its session and the setup it was started with.
fn state_file(ctx: &TurnCtx) -> PathBuf {
    ctx.home.join("members").join(ctx.member.id.to_string()).join("claude.json")
}

fn save_state(ctx: &TurnCtx, session: &str, setup: &str) -> Result<()> {
    let file = state_file(ctx);
    std::fs::create_dir_all(file.parent().unwrap_or(ctx.home))?;
    std::fs::write(file, json!({ "session": session, "setup": setup }).to_string())?;
    Ok(())
}

/// What a session was started with: a different one restarts it, its conversation kept.
fn setup_of(ctx: &TurnCtx) -> String {
    let mut h = Sha256::new();
    for part in [ctx.system, ctx.member.model.as_deref().unwrap_or(""), ctx.member.effort.as_deref().unwrap_or("")] {
        h.update(part.as_bytes());
        h.update([0]);
    }
    hex(&h.finalize())
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Claude Code makes its summary this much below the window it is given (its documentation: at 367,000
/// of 400,000, at 967,000 of a million).
const RESERVE: u64 = 33_000;

/// Settings for the member's session: messages from Quattro are accepted without approval, edits
/// happen in the group's folder (not a worktree), and its tools know who they are. Returns the
/// file, and whether it changed (a session reads it when its process starts).
fn write_settings(ctx: &TurnCtx) -> Result<(PathBuf, bool)> {
    let dir = ctx.home.join("members").join(ctx.member.id.to_string());
    std::fs::create_dir_all(&dir)?;
    // passed on from the daemon, then the launch setting's, then Quattro's (each may override the one before)
    let mut env = serde_json::Map::new();
    for (k, v) in provider_env().into_iter().chain(super::launch::get("claude").env).chain(ctx.env.iter().cloned()) {
        env.insert(k, v.into());
    }
    // the session reports its turns to the daemon as they happen (Claude Code http hooks)
    let base = ctx.env.iter().find(|(k, _)| k == "QUATTRO_URL").map_or("", |(_, v)| v.as_str());
    let url = format!("{base}/api/hooks/claude?member={}", ctx.member.id);
    let token = ctx.env.iter().find(|(k, _)| k == crate::auth::ENV).map_or("", |(_, v)| v.as_str());
    let auth = json!({ "Authorization": format!("Bearer {token}") });
    let hook = json!([{ "hooks": [{ "type": "http", "url": url, "headers": auth, "timeout": 5 }] }]);
    let mut hooks: serde_json::Map<String, Value> =
        // (SessionStart is not sent to http hooks; UserPromptSubmit tells when a message is taken)
        ["UserPromptSubmit", "Stop", "StopFailure", "SessionEnd"]
            .iter()
            .map(|e| (e.to_string(), hook.clone()))
            .collect();
    // after a summary, what this prints goes into the conversation at once (crate::kept)
    let kept = json!({ "type": "command", "command": "quattro note --kept", "timeout": 10 });
    hooks.insert("SessionStart".into(), json!([{ "matcher": "compact", "hooks": [kept] }]));
    let mut settings = json!({
        "crossSessionInbound": "accept",
        // a project's own MCP servers (.mcp.json) start without asking: a session started in the
        // background cannot answer that question and waits on it for good
        "enableAllProjectMcpServers": true,
        "worktree": { "bgIsolation": "none" },
        "env": env,
        "hooks": hooks,
        // the boss reaches members through Quattro's IM channels, not a WeChat plugin of their own
        "enabledPlugins": { "cc-wechat@cc-wechat": false },
        // nobody sees a member's screen: the user's own status line, a command run every few seconds,
        // would only start processes (and read as something the member waits on). An empty command
        // switches it off; `null`, or leaving it out, keeps the user's
        "statusLine": { "type": "command", "command": "" },
    });
    if let Some(tokens) = ctx.memory() {
        settings["autoCompactWindow"] = (tokens + RESERVE).into();
    }
    let file = dir.join("claude-settings.json");
    let text = serde_json::to_string_pretty(&settings)?;
    let changed = std::fs::read_to_string(&file).ok().as_deref() != Some(text.as_str());
    if changed {
        crate::auth::write_private(&file, text.as_bytes())?;
    }
    Ok((file, changed))
}

// ---------------------------------------------------------------- the claude command

async fn claude(cwd: &Path, args: &[String]) -> Result<String> {
    #[cfg(test)]
    if let Some(printed) = PRINTS.with_borrow(Clone::clone) {
        if let [rm, job] = args
            && rm == "rm"
        {
            let _ = std::fs::remove_dir_all(config_dir().join("jobs").join(job));
        }
        return Ok(printed);
    }
    let mut cmd = super::launch::get("claude").command("claude", args.iter().cloned()).await;
    cmd.current_dir(cwd).stdin(std::process::Stdio::null()).kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    let out = tokio::time::timeout(COMMAND, cmd.output())
        .await
        .with_context(|| format!("claude did not answer within {} minutes", COMMAND.as_secs() / 60))?
        .context("starting claude (is Claude Code installed and on PATH?)")?;
    // stderr last: a failure's telling line is looked for from the end
    let text = strip_ansi(&format!("{}\n{}", crate::console::text(&out.stdout), crate::console::text(&out.stderr)));
    if !out.status.success() {
        if text.contains("Workspace not trusted") {
            bail!("{}", untrusted(cwd));
        }
        bail!("{}", failure(&text));
    }
    Ok(text)
}

/// Claude Code refused the folder although its trust was recorded ([`trust`]): the launch command
/// reads its config from somewhere Quattro cannot see (a wrapper that sets its own config folder).
fn untrusted(cwd: &Path) -> String {
    let files: Vec<String> = trust_files().iter().map(|f| f.display().to_string()).collect();
    format!(
        "Claude Code says the folder {} is not trusted, although Quattro recorded it as trusted in {}.          The launch command must read its config from another folder: set CLAUDE_CONFIG_DIR to that folder          in the engine's variables (Settings → Engines), or run claude in {} once and accept the trust prompt.",
        cwd.display(),
        files.join(", "),
        cwd.display()
    )
}

/// What a failed `claude` command printed, its telling line first (that line is what the chat and
/// the member's status show; Claude Code may print warnings and banners before it): the last line
/// that says something failed, else the last line. The whole output follows for the run.
fn failure(text: &str) -> String {
    let lines: Vec<&str> = text.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    let telling = |l: &&&str| {
        let l = l.to_lowercase();
        l.contains("error") || l.contains("fail")
    };
    let Some(key) = lines.iter().rev().find(telling).or(lines.last()) else {
        return "claude failed without saying why".into();
    };
    if lines.len() == 1 { key.to_string() } else { format!("{key}\n{}", text.trim()) }
}

fn strip_ansi(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' && chars.peek() == Some(&'[') {
            chars.next();
            for c in chars.by_ref() {
                if c.is_ascii_alphabetic() || c == '~' {
                    break;
                }
            }
        } else {
            out.push(c);
        }
    }
    out
}

/// Text as given on the command line; read from a file instead when it is long, or holds a line
/// break the program cannot take (a Windows batch wrapper: cmd.exe arguments are one line).
async fn inline(ctx: &TurnCtx<'_>, text: &str) -> Result<String> {
    let one_line = text.contains(['\n', '\r']) && super::launch::get("claude").batch("claude").await;
    if text.len() <= MAX_INLINE_PROMPT && !one_line {
        return Ok(text.to_string());
    }
    let file = ctx.run_dir.join(format!("message-{}.md", &hex(&Sha256::digest(text.as_bytes()))[..12]));
    std::fs::write(&file, text)?;
    Ok(format!(
        "[quattro] This turn's message is in a file. Read all of {} first (in parts if needed), then act on it.",
        file.display()
    ))
}

/// Starts the member's session with the prompt; returns the full session id.
/// What a member's session runs with: its name, permission mode, model, settings (the member's
/// environment, hooks) and rules. Given when it starts, and again when a session whose Claude
/// Code job was removed (a member dismissed, then brought back) is woken: `--resume` alone then
/// starts it with Claude Code's defaults (no member environment, no rules, permission prompts on).
fn session_flags(ctx: &TurnCtx<'_>) -> Result<Vec<String>> {
    let (settings, _) = write_settings(ctx)?;
    let system = system_file(ctx.home, ctx.member);
    std::fs::write(&system, ctx.system)?;
    Ok(flags(ctx.group_name, ctx.member, &settings, &system, super::launch::get("claude").engine_args()))
}

fn system_file(home: &Path, member: &crate::model::Member) -> PathBuf {
    home.join("members").join(member.id.to_string()).join("system.md")
}

/// The flags of [`session_flags`], with the launch setting's extra arguments after Quattro's.
fn flags(
    group_name: &str,
    member: &crate::model::Member,
    settings: &Path,
    system: &Path,
    extra: &[String],
) -> Vec<String> {
    let mut args: Vec<String> = vec![
        "--name".into(),
        format!("quattro · {group_name} · {}", member.name),
        "--permission-mode".into(),
        "bypassPermissions".into(),
    ];
    if let Some(m) = &member.model {
        args.extend(["--model".into(), m.clone()]);
    }
    if let Some(e) = &member.effort {
        args.extend(["--effort".into(), e.clone()]);
    }
    args.extend(["--settings".into(), settings.to_string_lossy().into_owned()]);
    args.extend(["--append-system-prompt-file".into(), system.to_string_lossy().into_owned()]);
    args.extend(extra.iter().cloned());
    args
}

/// The command a new session starts with (`claude --bg`), a member's values as placeholders, and
/// what the session's agent finds in its environment (the session's settings file).
pub fn preview(launch: &super::launch::Launch, env: &[(String, String)]) -> super::launch::Parts {
    let mut stand_in = crate::model::Member::stand_in("claude");
    stand_in.model = Some("<model>".into());
    stand_in.effort = Some("<effort>".into());
    let dir = Path::new("<member folder>");
    let mut before = vec![launch.program("claude"), "--bg".into()];
    before.extend(flags("<group>", &stand_in, &dir.join("claude-settings.json"), &dir.join("system.md"), &[]));
    super::launch::Parts {
        before,
        after: vec!["--".into(), "<message>".into()],
        env: super::launch::preview_env(env, &provider_env(), launch),
        notes: vec![
            super::launch::Note::new(
                "launch_note_claude_model",
                "--model and --effort are given when the member has them set.",
            ),
            super::launch::Note::new(
                "launch_note_claude_resume",
                "A session that is only woken (claude --bg --resume <session> -- <message>) keeps the flags it started with.",
            ),
            super::launch::Note::new(
                "launch_note_claude_env",
                "The variables reach the session through its settings file (--settings), where its tools see them.",
            ),
        ],
    }
}

async fn launch(ctx: &TurnCtx<'_>, prompt: &str) -> Result<String> {
    let mut args: Vec<String> = vec!["--bg".into()];
    args.extend(session_flags(ctx)?);
    args.extend(["--".into(), inline(ctx, prompt).await?]);
    log(ctx.log, "--- claude --bg (a new session) ---");
    let out = claude(ctx.cwd, &args).await.inspect_err(|e| log(ctx.log, &format!("{e:#}")))?;
    let Some(short) = backgrounded(&out) else {
        log(ctx.log, &out);
        bail!("claude --bg did not start a session: {}", failure(&out));
    };
    let deadline = Instant::now() + COME_UP;
    while Instant::now() < deadline {
        if let Some(id) = full_id(&short) {
            save_state(ctx, &id, &setup_of(ctx))?;
            (ctx.started)(&id);
            return Ok(id);
        }
        tokio::time::sleep(Duration::from_millis(300)).await;
    }
    bail!("the new Claude Code session {short} did not appear within {} minutes", COME_UP.as_secs() / 60)
}

/// The job `claude --bg` started: "backgrounded · 2a5a5728 · name" (the short id starts the full
/// session id).
fn backgrounded(out: &str) -> Option<String> {
    out.split("backgrounded")
        .nth(1)
        .and_then(|rest| rest.split(|c: char| !c.is_ascii_hexdigit()).find(|w| w.len() >= 6))
        .map(String::from)
}

/// The full id of a session from the short id `claude --bg` prints.
fn full_id(short: &str) -> Option<String> {
    let dir = config_dir().join("sessions");
    std::fs::read_dir(dir).ok()?.flatten().find_map(|e| {
        let v = std::fs::read_to_string(e.path()).ok().and_then(|t| parse_json(&t))?;
        str_at(&v, "/sessionId").filter(|id| id.starts_with(short)).map(String::from)
    })
}

/// A copy of a session up to a moment, for the member: its transcript so far under a new id, which
/// `wake` then starts like any session without a job. (`--resume-session-at` cuts only with `-p`;
/// `--bg` ignores it and copies everything: Claude Code 2.1.355.)
pub async fn fork(ctx: &TurnCtx<'_>, from: &crate::fork::Source) -> Result<String> {
    read_shell_vars().await;
    let source = transcript(&from.session).context("its transcript is gone")?;
    let text = tokio::fs::read_to_string(&source).await?;
    let id = new_session_id()?;
    let copy = cut(&text, from.at, &id).context("nothing was said in it by then")?;
    tokio::fs::write(source.with_file_name(format!("{id}.jsonl")), copy).await?;
    save_state(ctx, &id, &setup_of(ctx))?;
    Ok(id)
}

fn new_session_id() -> Result<String> {
    let mut b = [0u8; 16];
    getrandom::fill(&mut b).map_err(|e| anyhow::anyhow!("no randomness for a session id: {e}"))?;
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let h = hex(&b);
    Ok(format!("{}-{}-{}-{}-{}", &h[..8], &h[8..12], &h[12..16], &h[16..20], &h[20..]))
}

/// A transcript up to the first line after `at`, under another session id. A step running then
/// is kept with its result, or left out whole when it has none yet: a session cannot go on from a
/// call without one. A compaction is kept whole or not at all: its mark drops everything before it,
/// and the summary that stands for that comes a few lines later. `None`: no answer in it yet.
fn cut(text: &str, at: chrono::DateTime<chrono::FixedOffset>, id: &str) -> Option<String> {
    let mut lines = vec![];
    let mut calls = std::collections::HashSet::new();
    // where it can end while a call is open: before the message that made it
    let (mut end, mut answered) = (None, false);
    // (the file is written to meanwhile: a last line cut short is not taken)
    for line in text.lines() {
        let Some(mut v) = parse_json(line) else { continue };
        let kind = str_at(&v, "/type").unwrap_or("").to_string();
        let compacted = str_at(&v, "/subtype") == Some("compact_boundary");
        let late =
            str_at(&v, "/timestamp").and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok()).is_some_and(|t| t > at);
        if late && (calls.is_empty() || compacted) {
            break;
        }
        if compacted {
            calls.clear();
            end = None;
        }
        if matches!(kind.as_str(), "user" | "assistant") && v["isSidechain"] != true {
            if calls.is_empty() {
                end = Some((lines.len(), answered));
            }
            for part in v.pointer("/message/content").and_then(Value::as_array).into_iter().flatten() {
                match str_at(part, "/type") {
                    Some("tool_use") => calls.extend(str_at(part, "/id").map(String::from)),
                    Some("tool_result") => {
                        calls.remove(str_at(part, "/tool_use_id").unwrap_or(""));
                    }
                    _ => {}
                }
            }
            answered |= kind == "assistant";
            if calls.is_empty() {
                end = None;
            }
        }
        if v.get("sessionId").is_some() {
            v["sessionId"] = id.into();
        }
        lines.push(v.to_string());
    }
    let (n, answered) = end.unwrap_or((lines.len(), answered));
    answered.then(|| lines[..n].iter().map(|l| format!("{l}\n")).collect())
}

// ---------------------------------------------------------------- the inbox

/// Writes a message into a live session's inbox: it takes it now, mid-turn if it is working.
async fn deliver(live: &Live, session: &str, text: &str) -> Result<()> {
    #[cfg(test)]
    if INBOX.with_borrow_mut(|inbox| inbox.as_mut().map(|all| all.push(text.to_string())).is_some()) {
        return Ok(());
    }
    let mut frames = String::new();
    if let Some(token) = peer_token(live) {
        frames.push_str(&json!({ "type": "auth", "token": token }).to_string());
        frames.push('\n');
    }
    frames.push_str(
        &json!({
            "type": "user",
            "message": { "role": "user", "content": text },
            "priority": "next",
            "session_id": session,
        })
        .to_string(),
    );
    frames.push('\n');
    write_socket(&live.socket, frames.as_bytes()).await.with_context(|| format!("writing to the inbox of {session}"))
}

fn peer_token(live: &Live) -> Option<String> {
    let path = if cfg!(windows) { live.socket.to_lowercase() } else { live.socket.clone() };
    let hash = hex(&Sha256::digest(path.as_bytes()));
    let file = config_dir().join("sessions").join(format!("{}.{hash}.key", live.pid));
    let v = std::fs::read_to_string(file).ok().and_then(|t| parse_json(&t))?;
    str_at(&v, "/peerToken").map(String::from)
}

#[cfg(windows)]
async fn write_socket(path: &str, bytes: &[u8]) -> Result<()> {
    use tokio::net::windows::named_pipe::ClientOptions;
    const PIPE_BUSY: i32 = 231;
    let mut tries = 0;
    let mut pipe = loop {
        match ClientOptions::new().open(path) {
            Ok(p) => break p,
            Err(e) if e.raw_os_error() == Some(PIPE_BUSY) && tries < 20 => {
                tries += 1;
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
            Err(e) => return Err(e.into()),
        }
    };
    pipe.write_all(bytes).await?;
    pipe.flush().await?;
    Ok(())
}

#[cfg(not(windows))]
async fn write_socket(path: &str, bytes: &[u8]) -> Result<()> {
    let mut s = tokio::net::UnixStream::connect(path).await?;
    s.write_all(bytes).await?;
    s.shutdown().await?;
    Ok(())
}

// ---------------------------------------------------------------- a turn

/// Gives the prompt to the member's session (starting or waking it) and follows the turn.
pub async fn run_turn(mut ctx: TurnCtx<'_>) -> Result<Outcome> {
    if let Some(a) = ctx.adopt {
        let session = str_at(a, "/session").context("the turn left by the previous daemon names no session")?;
        let session = session.to_string();
        let offset = a.get("offset").and_then(Value::as_u64).unwrap_or(0);
        let working = a.get("working").and_then(Value::as_bool).unwrap_or(false);
        log(ctx.log, "--- followed on by a new daemon ---");
        let mut out = follow(&mut ctx, &session, offset, working, Some(a)).await;
        out.session = Some(session);
        return Ok(out);
    }
    read_shell_vars().await;
    // (off the runtime: it may wait for the file)
    let cwd = ctx.cwd.to_path_buf();
    tokio::task::spawn_blocking(move || trust(&cwd)).await??;
    let setup = setup_of(&ctx);
    let saved = std::fs::read_to_string(state_file(&ctx)).ok().and_then(|t| parse_json(&t));
    // continue the session only if it was started here
    let session = ctx.session.filter(|s| saved.as_ref().is_some_and(|v| str_at(v, "/session") == Some(*s)));
    if let (Some(old), None) = (ctx.session, session) {
        log(ctx.log, "--- the member's session was not started here: a new session ---");
        replace(ctx.home, ctx.member.id, old).await;
    }
    let had = saved.as_ref().and_then(|v| str_at(v, "/setup")).unwrap_or("").to_string();
    let mut setup = setup;
    // the message went to a session at work on something else, whose end is not this turn's; or a
    // process is only starting with it
    let before;

    let (session, offset) = match session {
        Some(s) => {
            // what the transcript held before this message: the turn is what follows
            let offset = transcript(s).and_then(|p| std::fs::metadata(p).ok()).map_or(0, |m| m.len());
            // the env may have changed (a new daemon version: its PATH, port): a live session
            // started with the old one is restarted, keeping its conversation
            // so does a reload asked for (a live session does not take new MCP servers
            // or skills; one that starts reads them)
            let (settings, changed) = write_settings(&ctx)?;
            // and new rules, another model or effort: they are the session's flags
            let mut flags_changed = had != setup;
            let mut renewed = changed || ctx.reload || flags_changed;
            let running = live(s).filter(|l| !l.socket.is_empty());
            if renewed && running.as_ref().is_some_and(|l| at_work(l, s)) {
                // at work on something no turn follows: not cut off, it takes this message after that
                log(ctx.log, "--- the session is at work: it is restarted with its new setup next time ---");
                (renewed, flags_changed) = (false, false);
                setup = had.clone();
                // (a line more: the settings count as changed again then)
                use std::io::Write;
                writeln!(std::fs::File::options().append(true).open(settings)?)?;
            }
            if renewed && let Some(l) = &running {
                let why = match (flags_changed, changed) {
                    (true, _) => "the member's setup changed",
                    (_, true) => "the session's settings changed",
                    _ => "reload",
                };
                log(ctx.log, &format!("--- {why}: restarted the session ---"));
                let _ = claude(ctx.cwd, &["stop".into(), short_id(s)]).await;
                // its process gone before it is woken (a wake while it goes down goes down with it)
                let deadline = Instant::now() + Duration::from_secs(15);
                while process_alive(l.pid) && Instant::now() < deadline {
                    tokio::time::sleep(Duration::from_millis(300)).await;
                }
            }
            let mut prompt = ctx.prompt.to_string();
            if flags_changed {
                // its job keeps the flags it was started with; without one it gets the new (`wake`)
                if let Err(e) = drop_job(ctx.cwd, s, &aside(s)).await {
                    log(ctx.log, &format!("--- the new setup comes with the next turn: {e:#} ---"));
                    prompt = format!(
                        "[quattro] Your new rules, model or effort could not be set up yet: {e:#}. When a program \
                         you started holds a file there, end it; the next turn tries again.\n\n{prompt}"
                    );
                    setup = had;
                }
            }
            match running {
                Some(l) if !renewed && deliver(&l, s, ctx.prompt).await.is_ok() => {
                    log(ctx.log, "--- into the session's inbox ---");
                    before = (l.status != "idle").then(|| json!({ "on_the_way": [ctx.prompt] }));
                }
                _ => {
                    wake(&ctx, s, &prompt).await?;
                    before = Some(json!({ "starting": true }));
                }
            }
            // (once it runs: what Claude Code does to the folder of a job it makes is its own. Also
            // what a daemon that ended in between left aside)
            if let Err(e) = give_back(s) {
                log(ctx.log, &format!("--- its temporary files are still in {}: {e:#} ---", aside(s).display()));
            }
            (s.to_string(), offset)
        }
        None => {
            before = Some(json!({ "starting": true }));
            let old = ctx.session.or(saved.as_ref().and_then(|v| str_at(v, "/session")));
            let left = old.and_then(|old| left_files(ctx.home, ctx.member.id, old));
            let prompt = left.map_or(ctx.prompt.to_string(), |left| format!("{left}\n\n{}", ctx.prompt));
            (launch(&ctx, &prompt).await?, 0)
        }
    };
    save_state(&ctx, &session, &setup)?;
    std::fs::write(ctx.run_dir.join("prompt.md"), ctx.prompt)?;

    let mut out = follow(&mut ctx, &session, offset, false, before.as_ref()).await;
    out.session = Some(session);
    Ok(out)
}

fn job_dir(session: &str) -> PathBuf {
    config_dir().join("jobs").join(short_id(session))
}

/// Where a session finds room for temporary files (`$CLAUDE_JOB_DIR/tmp`). `claude rm` deletes it
/// with the job, so what a member keeps there is moved away first ([`drop_job`]).
fn job_tmp(session: &str) -> PathBuf {
    job_dir(session).join("tmp")
}

/// Where these files are while the session's job is made anew: next to the jobs, so on the same disk.
fn aside(session: &str) -> PathBuf {
    config_dir().join("quattro-aside").join(short_id(session))
}

fn has_files(dir: &Path) -> bool {
    std::fs::read_dir(dir).is_ok_and(|mut entries| entries.next().is_some())
}

/// Moves what is in a folder into another. A name taken there gets a number.
fn move_files(from: &Path, to: &Path) -> Result<()> {
    if !has_files(from) {
        return Ok(());
    }
    std::fs::create_dir_all(to)?;
    for entry in std::fs::read_dir(from)? {
        let entry = entry?;
        let name = entry.file_name();
        let mut target = to.join(&name);
        for n in 2.. {
            if target.symlink_metadata().is_err() {
                break;
            }
            target = to.join(format!("{n}-{}", name.to_string_lossy()));
        }
        std::fs::rename(entry.path(), &target).with_context(|| format!("moving {}", entry.path().display()))?;
    }
    Ok(())
}

/// Removes the session's job (its conversation stays), its temporary files moved to `to` first. When
/// they cannot be moved the job stays, with all of them.
async fn drop_job(cwd: &Path, session: &str, to: &Path) -> Result<()> {
    let tmp = job_tmp(session);
    if let Err(e) = move_files(&tmp, to) {
        let _ = move_files(to, &tmp);
        return Err(e.context(format!("its temporary files stay in {}", tmp.display())));
    }
    let _ = claude(cwd, &["rm".into(), short_id(session)]).await;
    if job_state(session).is_some() {
        let _ = move_files(to, &tmp);
        bail!("its job is still there");
    }
    Ok(())
}

/// The session's temporary files, moved aside by [`drop_job`], are where it knows them again.
fn give_back(session: &str) -> Result<()> {
    let aside = aside(session);
    move_files(&aside, &job_tmp(session))?;
    let _ = std::fs::remove_dir(aside);
    Ok(())
}

/// Where the temporary files of a session go that the member does not go on with.
fn left_dir(home: &Path, member: i64, session: &str) -> PathBuf {
    crate::leftovers::temp_dir(home, member).join(format!("session-{}", short_id(session)))
}

/// What a member's new session is told of the files its last one left.
fn left_files(home: &Path, member: i64, session: &str) -> Option<String> {
    let to = left_dir(home, member, session);
    // (the old session may still be at work: its files move when it ends)
    let from: Vec<_> = [job_tmp(session), aside(session)].into_iter().filter(|dir| has_files(dir)).collect();
    (has_files(&to) || !from.is_empty()).then(|| {
        let mut s =
            format!("[quattro] Your session before this one left temporary files. They are in {}", to.display());
        for dir in from {
            s += &format!(", or still in {}", dir.display());
        }
        s + "."
    })
}

/// The state of the session's background job (`<config>/jobs/<short id>/`: working, done, stopped
/// ...); `None` when Claude Code keeps none. A stopped one (a parked member) restarts with the flags
/// it was started with.
fn job_state(session: &str) -> Option<String> {
    let file = job_dir(session).join("state.json");
    let job = std::fs::read_to_string(file).ok().and_then(|t| parse_json(&t))?;
    (str_at(&job, "/sessionId") == Some(session)).then(|| str_at(&job, "/state").unwrap_or("").to_string())
}

/// Whether a session's rules are kept in its transcript and used from there.
const SNAPSHOT: &str = "--system-prompt-snapshot";

/// Wakes a session that is not live with a message. Right after the session was stopped (the
/// boss stopped the member, then wrote to it), the new process can go down with the old one:
/// when the session does not come up soon, it is woken once more, and then has [`COME_UP`] (a
/// resume can be slow).
///
/// A session that still has its job is resumed as it is: flags given then start a copy of it
/// under a new id instead. One without (`claude rm`: a member dismissed, then brought back, or whose
/// setup changed) gets the member's flags again.
///
/// One whose process died is stopped first: Claude Code is about to bring it back itself, and
/// resuming it meanwhile starts a second session with the same conversation.
async fn wake(ctx: &TurnCtx<'_>, session: &str, text: &str) -> Result<()> {
    wake_within(ctx, session, text, [Duration::from_secs(20), COME_UP]).await
}

/// `waits`: how long each attempt has to come up.
async fn wake_within(ctx: &TurnCtx<'_>, session: &str, text: &str, waits: [Duration; 2]) -> Result<()> {
    let prompt = inline(ctx, text).await?;
    let short = short_id(session);
    for (attempt, wait) in (1..).zip(waits) {
        if job_state(session).is_some_and(|s| s != "stopped") {
            stop_and_wait(ctx.cwd, session).await;
        }
        // asked each time: a first attempt that did not come up may have made the job
        let mut args: Vec<String> = vec!["--bg".into(), "--resume".into(), session.to_string()];
        if job_state(session).is_none() {
            // its transcript holds the rules it began with (a copy's: those of the member it was
            // copied from), and Claude Code goes on with them unless told not to
            args.extend([SNAPSHOT.into(), "off".into()]);
            if ctx.member.model.is_none() {
                // (else it stays on the model it ran on last)
                args.extend(["--model".into(), "default".into()]);
            }
            args.extend(session_flags(ctx)?);
        }
        args.extend(["--".into(), prompt.clone()]);
        log(ctx.log, "--- claude --bg --resume ---");
        let mut out = claude(ctx.cwd, &args).await;
        if out.as_ref().is_err_and(|e| e.to_string().contains(SNAPSHOT)) {
            // a Claude Code from before it kept them
            args.drain(3..5);
            out = claude(ctx.cwd, &args).await;
        }
        let out = out.inspect_err(|e| log(ctx.log, &format!("{e:#}")))?;
        let job = backgrounded(&out);
        // (a copy of the session never becomes it: not waited for)
        let copy = job.as_ref().is_some_and(|j| *j != short);
        let deadline = Instant::now() + wait;
        while !copy && Instant::now() < deadline {
            if live(session).is_some_and(|l| process_alive(l.pid)) {
                // (new to the member when it was made for this turn: `fork`. One that never comes up
                // is not its session: the next turn makes another, told all a new one is)
                (ctx.started)(session);
                return Ok(());
            }
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
        // the job it started did not become the session (it waits on a startup question, or
        // runs as a copy of the session): ended, not left behind
        if let Some(job) = job {
            let _ = claude(ctx.cwd, &["stop".into(), job.clone()]).await;
            if copy {
                let _ = claude(ctx.cwd, &["rm".into(), job]).await;
            }
        }
        if attempt == 1 {
            log(ctx.log, "--- the session did not come up; waking it again ---");
            tokio::time::sleep(Duration::from_secs(3)).await;
        }
    }
    bail!("the Claude Code session {} did not come up within {} minutes", short, waits[1].as_secs() / 60)
}

/// Reads the session until its turn ends; messages arriving meanwhile go into its inbox.
///
/// The session tells when the turn is over through its hooks (`Stop`, `StopFailure`; a
/// `SessionEnd` mid-turn means it went away), the moment it happens. The status file is the
/// fallback — hooks turned off by a policy, a process that died: idle for a moment, the turn is
/// over. It also covers a turn that leaves background tasks running, which the session goes on
/// with after its `Stop`.
///
/// A message that reached the inbox while the model said its last is taken only after the `Stop`: the
/// turn goes on with it, unless it is not taken within [`TAKES`].
///
/// A process that dies mid-turn is brought back by Claude Code, and the session goes on where it was:
/// that is waited for ([`ending`]), and messages that arrive meanwhile are held for it, with those
/// the process had not taken yet (its inbox is gone with it).
///
/// So are messages for a process that is only starting: its inbox opens before it takes the message it
/// was started with, and what lies there would go first.
async fn follow(ctx: &mut TurnCtx<'_>, session: &str, mut offset: u64, working: bool, left: Option<&Value>) -> Outcome {
    let mut out = Outcome::default();
    let started = Instant::now();
    let mail = |key: &str| left.map(|a| super::mail_in(a, key)).unwrap_or_default();
    let left = |key: &str| left.and_then(|a| a.get(key));
    let mut seen = Seen {
        working,
        ended: left("ended").and_then(Value::as_bool) == Some(true),
        starting: left("starting").and_then(Value::as_bool) == Some(true),
        on_the_way: mail("on_the_way"),
        ..Seen::default()
    };
    // messages that found no process to take them
    let mut held = mail("held");
    // the session's process, and whether it went away during the turn
    let mut process = left("pid").and_then(Value::as_u64).or_else(|| live(session).map(|l| l.pid));
    let mut broke = left("broke").and_then(Value::as_bool) == Some(true);
    // one that died and left its status file behind
    let mut dead: Option<u64> = None;
    // what the next daemon needs to follow on, reported whenever it changes
    let handoff = ctx.handoff;
    let mut last_handoff = None;
    let mut report = |offset: u64, seen: &Seen, pid: Option<u64>, broke: bool, held: &[Mail]| {
        let state = json!({
            "session": session, "offset": offset, "working": seen.working, "ended": seen.ended,
            "pid": pid, "broke": broke, "held": held, "on_the_way": seen.on_the_way,
            "starting": seen.starting,
        });
        if last_handoff.as_ref() != Some(&state) {
            last_handoff = Some(state.clone());
            handoff(state);
        }
    };
    report(offset, &seen, process, broke, &held);
    let mut idle_since: Option<Instant> = None;
    let mut progress = Progress::new();
    let mut path = transcript(session);
    let mut tick = tokio::time::interval(POLL);
    let mut checked_alive = Instant::now();
    let mut rewoken = false;
    let mut live_rx = ctx.live.take();
    let mut hooks_rx = ctx.hooks.take();
    loop {
        let incoming = async {
            match live_rx.as_mut() {
                Some(rx) => rx.recv().await,
                None => std::future::pending().await,
            }
        };
        let reported = async {
            match hooks_rx.as_mut() {
                Some(rx) => rx.recv().await,
                None => std::future::pending().await,
            }
        };
        tokio::select! {
            _ = ctx.stop.notified() => {
                let _ = claude(ctx.cwd, &["stop".into(), short_id(session)]).await;
                out.stopped = true;
                return out;
            }
            Some(mail) = incoming => {
                log(ctx.log, &format!("--- live input ---\n{}", mail.text));
                // the message belongs to this run now: the session gets it, once it is there again
                // (after those that wait already)
                if !seen.starting && held.is_empty() && hand_over(session, &mail.text).await {
                    seen.on_the_way.push(mail);
                } else {
                    log(ctx.log, "--- the session cannot take it yet: the message waits ---");
                    held.push(mail);
                }
                report(offset, &seen, process, broke, &held);
                idle_since = None;
                progress.saw();
            }
            Some(event) = reported => {
                if str_at(&event, "/session_id") != Some(session) {
                    continue;
                }
                let name = str_at(&event, "/hook_event_name").unwrap_or_default();
                log(ctx.log, &format!("--- {name} ---"));
                progress.saw();
                let failure = match name {
                    "UserPromptSubmit" => {
                        seen.working = true;
                        seen.starting = false;
                        idle_since = None;
                        // the model works on it now (until its first step shows)
                        (ctx.activity)(Activity::thinking());
                        continue;
                    }
                    // background tasks still running: the session goes on; the status file tells
                    "Stop" if nothing_running(event.get("background_tasks")) => None,
                    // all of it for the run (the chat shows its first line)
                    "StopFailure" => {
                        let why = str_at(&event, "/last_assistant_message")
                            .or_else(|| str_at(&event, "/error"))
                            .map(str::trim)
                            .filter(|e| !e.is_empty())
                            .unwrap_or("the turn failed");
                        log(ctx.log, why);
                        Some(why.to_string())
                    }
                    "SessionEnd" if seen.working => Some("the Claude Code session ended during the turn".into()),
                    _ => continue,
                };
                catch_up(ctx, &path, &mut offset, &mut out, &mut seen);
                if failure.is_none() && seen.starting {
                    log(ctx.log, "--- not the end of what it was started with ---");
                    continue;
                }
                if failure.is_none() && !seen.on_the_way.is_empty() {
                    log(ctx.log, "--- a message is still in its inbox: the turn goes on with it ---");
                    idle_since = None;
                    continue;
                }
                if failure.is_none() {
                    let more = take_late(ctx, session, &mut live_rx, &mut held, &mut seen).await;
                    match give_held(ctx, session, &mut held, &mut seen).await {
                        Ok(gave) if more || gave => {
                            idle_since = None;
                            continue;
                        }
                        Ok(_) => {}
                        Err(e) => {
                            out.error = Some(format!("{e:#}"));
                            return out;
                        }
                    }
                }
                out.error = failure.or(seen.error.take());
                out.ok = out.error.is_none();
                return out;
            }
            _ = tick.tick() => {
                // new transcript lines: the run log, and what the agent is doing
                if path.is_none() {
                    path = transcript(session);
                }
                if catch_up(ctx, &path, &mut offset, &mut out, &mut seen) {
                    progress.saw();
                }
                let mut now = live(session);
                // now and then, and before the turn counts as over: is the process behind the
                // status file still there?
                let settled = idle_since.is_some_and(|t| t.elapsed() >= SETTLE);
                if checked_alive.elapsed() > if settled { SETTLE } else { Duration::from_secs(5) } {
                    checked_alive = Instant::now();
                    dead = now.as_ref().map(|l| l.pid).filter(|pid| !process_alive(*pid));
                }
                now = now.filter(|l| dead != Some(l.pid));
                let pid = now.as_ref().map(|l| l.pid);
                // (its status file cannot be read for a moment while it is written: not a break)
                let unread = pid.is_none() && dead != process && process.is_some_and(process_alive);
                if pid != process && !unread {
                    // gone, or back: how long it has been quiet counts from here
                    if let Some(old) = process {
                        broke = true;
                        log(ctx.log, &format!("--- the session's process {old} is gone ---"));
                        // what it had not taken is given again (its last lines may just have come)
                        catch_up(ctx, &path, &mut offset, &mut out, &mut seen);
                        if !seen.on_the_way.is_empty() {
                            log(ctx.log, "--- it had not taken every message: they wait for the session ---");
                            held.splice(0..0, seen.on_the_way.drain(..));
                        }
                    }
                    (process, idle_since) = (pid, None);
                }
                let status = now.map(|l| l.status);
                // the session runs a shell command (also one started before a handover, whose call
                // this daemon did not see)
                let in_shell = status.as_deref() == Some("shell");
                match status.as_deref() {
                    Some("busy" | "shell") => {
                        seen.working = true;
                        idle_since = None;
                        // back at work: it takes what was held for it on the way
                        while let Some(mail) = held.first().filter(|_| !seen.starting) {
                            if !hand_over(session, &mail.text).await {
                                break;
                            }
                            seen.on_the_way.push(held.remove(0));
                        }
                    }
                    Some("idle") | None if seen.working => {
                        let quiet = idle_since.get_or_insert_with(Instant::now).elapsed();
                        if quiet >= SETTLE {
                            // (its last lines may just have come)
                            catch_up(ctx, &path, &mut offset, &mut out, &mut seen);
                        }
                        // (the job's state lags behind; only `stopped` says it is not coming back)
                        let there = || pid.is_some() || job_state(session).is_some_and(|s| s != "stopped");
                        match ending(&seen, quiet, broke, there) {
                            None => {}
                            Some(None) => {
                                // over, unless messages arrived just now: then it goes on with them
                                let more = take_late(ctx, session, &mut live_rx, &mut held, &mut seen).await;
                                match give_held(ctx, session, &mut held, &mut seen).await {
                                    Ok(gave) if more || gave => {
                                        idle_since = None;
                                        continue;
                                    }
                                    Ok(_) => out.ok = true,
                                    Err(e) => out.error = Some(format!("{e:#}")),
                                }
                                return out;
                            }
                            Some(error) => {
                                // not left to come back later, with nobody following it
                                if broke {
                                    let _ = claude(ctx.cwd, &["stop".into(), short_id(session)]).await;
                                }
                                out.error = error;
                                return out;
                            }
                        }
                    }
                    _ => {}
                }
                report(offset, &seen, process, broke, &held);
                // handed to a session that was going down (stopped just before): wake it with the message
                if !seen.working && !rewoken && started.elapsed() > REWAKE && process.is_none() {
                    rewoken = true;
                    held.retain(|mail| mail.text != ctx.prompt);
                    log(ctx.log, "--- the session went away before taking the message; waking it ---");
                    if let Err(e) = wake(ctx, session, ctx.prompt).await {
                        out.error = Some(format!("{e:#}"));
                        return out;
                    }
                }
                if !seen.working && started.elapsed() > NO_START {
                    let mins = NO_START.as_secs() / 60;
                    let pid = live(session).map(|l| l.pid);
                    let _ = claude(ctx.cwd, &["stop".into(), short_id(session)]).await;
                    let deadline = Instant::now() + Duration::from_secs(15);
                    while pid.is_some_and(process_alive) && Instant::now() < deadline {
                        tokio::time::sleep(Duration::from_millis(300)).await;
                    }
                    out.error = Some(if pid.is_some_and(process_alive) {
                        format!(
                            "the Claude Code session did not take the message within {mins} minutes and could not be \
                             stopped: it may still take it (see its log before retrying)"
                        )
                    } else {
                        format!("the Claude Code session did not take the message within {mins} minutes, so it was stopped")
                    });
                    return out;
                }
                if progress.stalled() && !still_going(ctx, &path, &seen, in_shell, &mut progress).await {
                    let _ = claude(ctx.cwd, &["stop".into(), short_id(session)]).await;
                    out.error = Some(Progress::error());
                    return out;
                }
            }
        }
    }
}

/// What following a turn has seen in the session.
#[derive(Default)]
struct Seen {
    /// The session took the message (it worked, or said it took a prompt).
    working: bool,
    /// Its process is starting with the message of this turn and has not taken it yet.
    starting: bool,
    /// It said its last: nothing after it is left to do.
    ended: bool,
    /// Messages written to its inbox that its conversation does not show yet.
    on_the_way: Vec<Mail>,
    /// The last API error the transcript showed.
    error: Option<String>,
    /// Tool calls started and not answered yet (by id).
    open_tools: std::collections::HashSet<String>,
}

/// Whether a session quiet for this long is done with its turn, and how (`Some(None)`: well). One
/// whose process never went away is, once it settled. After a break it is only when it had said its
/// last; else it may still go on (`there`: it runs, or is coming back) and is given time for that.
/// So is one with a message in its inbox ([`TAKES`]).
fn ending(seen: &Seen, quiet: Duration, broke: bool, there: impl Fn() -> bool) -> Option<Option<String>> {
    if quiet < SETTLE || (quiet < TAKES && (seen.starting || !seen.on_the_way.is_empty())) {
        return None;
    }
    if !broke || seen.ended {
        return Some(seen.error.clone());
    }
    let cut = || seen.error.clone().or(Some("the Claude Code session ended before the turn was done".into()));
    (quiet >= COME_BACK || !there()).then(cut)
}

/// Whether the model is at work in a session. (Its status alone does not tell: with a command left
/// running in the background, a server for instance, it is not `idle` either, for as long as that runs.)
fn at_work(l: &Live, session: &str) -> bool {
    let done = || {
        let said = transcript(session).map(|p| read_new(&p, &mut 0)).unwrap_or_default();
        said.iter().filter_map(|line| parse_json(line)).fold(false, |so_far, v| ends(&v, so_far))
    };
    l.status != "idle" && process_alive(l.pid) && !done()
}

/// Whether an entry leaves the turn at its end: the model's last word, with nothing after it.
fn ends(v: &Value, so_far: bool) -> bool {
    match str_at(v, "/type") {
        Some("assistant") => matches!(str_at(v, "/message/stop_reason"), Some("end_turn" | "stop_sequence")),
        Some("user") => false,
        _ => so_far,
    }
}

/// A turn quiet for [`super::STALL`] that still goes on: a sub-agent writes its own transcript
/// (next to the session's), or a tool call waits on a command of the member that still runs (a
/// build, a test, a download).
async fn still_going(
    ctx: &TurnCtx<'_>,
    path: &Option<PathBuf>,
    seen: &Seen,
    in_shell: bool,
    progress: &mut Progress,
) -> bool {
    let since = progress.last_seen();
    let going = path.as_deref().is_some_and(|p| written_since(&p.with_extension("").join("subagents"), since))
        || ((in_shell || !seen.open_tools.is_empty()) && command_running(ctx.home, ctx.member).await);
    if going {
        progress.saw();
    }
    going
}

/// A file in the folder was written after `since`.
fn written_since(dir: &Path, since: std::time::SystemTime) -> bool {
    let Ok(entries) = std::fs::read_dir(dir) else { return false };
    entries.flatten().any(|e| e.metadata().and_then(|m| m.modified()).is_ok_and(|t| t > since))
}

/// Keeps track of the tool calls that have started and not been answered yet.
fn track_tools(open: &mut std::collections::HashSet<String>, v: &Value) {
    let blocks = v.pointer("/message/content").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default();
    for b in blocks {
        match (str_at(v, "/type"), str_at(b, "/type")) {
            (Some("assistant"), Some("tool_use")) => {
                if let Some(id) = str_at(b, "/id") {
                    open.insert(id.to_string());
                }
            }
            (Some("user"), Some("tool_result")) => {
                if let Some(id) = str_at(b, "/tool_use_id") {
                    open.remove(id);
                }
            }
            _ => {}
        }
    }
}

/// No background task left running (the `background_tasks` a `Stop` hook reports).
fn nothing_running(tasks: Option<&Value>) -> bool {
    match tasks {
        None | Some(Value::Null) => true,
        Some(Value::Array(a)) => a.is_empty(),
        Some(Value::Object(o)) => o.is_empty(),
        Some(_) => false,
    }
}

/// Reads what the transcript gained: into the run log, and what the agent is doing. True when it
/// gained anything.
fn catch_up(ctx: &TurnCtx<'_>, path: &Option<PathBuf>, offset: &mut u64, out: &mut Outcome, seen: &mut Seen) -> bool {
    let Some(p) = path else { return false };
    let lines = read_new(p, offset);
    for line in &lines {
        log(ctx.log, line);
        if let Some(v) = parse_json(line) {
            track_tools(&mut seen.open_tools, &v);
            seen.ended = ends(&v, seen.ended);
            if let Some(message) = message_of(&v) {
                seen.starting = false;
                seen.on_the_way.extract_if(.., |mail| holds(&message, &mail.text)).for_each(|mail| (ctx.taken)(&mail));
            }
            for (name, input) in tool_calls(&v) {
                (ctx.step)(edited_files(name, input));
            }
            said(&v).for_each(ctx.said);
            if let Some(a) = activity(&v) {
                out.did_work = true;
                (seen.working, seen.starting) = (true, false);
                (ctx.activity)(a);
            } else if thinks(&v) {
                seen.working = true;
                (ctx.activity)(Activity::thinking());
            }
            if let Some((report, context)) = usage_of(&v) {
                (ctx.usage)(Some(report), Some(context));
            }
            if v.get("isApiErrorMessage").and_then(Value::as_bool) == Some(true) {
                seen.error = text_of(&v).map(|t| t.trim().to_string());
            } else if str_at(&v, "/type") == Some("assistant") && str_at(&v, "/message/model") != Some("<synthetic>") {
                // the model goes on: the error is behind it
                seen.error = None;
            }
        }
    }
    !lines.is_empty()
}

/// Gives a message to the session if its process is there.
async fn hand_over(session: &str, text: &str) -> bool {
    match live(session) {
        Some(l) if !l.socket.is_empty() => deliver(&l, session, text).await.is_ok(),
        _ => false,
    }
}

/// The turn is ending with messages held for a process that was gone: the session goes on with them
/// (true), woken when it is not there.
async fn give_held(ctx: &TurnCtx<'_>, session: &str, held: &mut Vec<Mail>, seen: &mut Seen) -> Result<bool> {
    if held.is_empty() {
        return Ok(false);
    }
    let text = held.iter().map(|m| m.text.as_str()).collect::<Vec<_>>().join("\n\n");
    if hand_over(session, &text).await {
        seen.on_the_way.append(held);
    } else {
        // (it starts with them: they may be in a file its conversation only names)
        wake(ctx, session, &text).await?;
        held.drain(..).for_each(|mail| (ctx.taken)(&mail));
    }
    seen.ended = false;
    Ok(true)
}

/// The turn is ending: from now on messages wait for the next one. Any that arrived just before
/// go to the session, which then goes on with them (true).
async fn take_late(
    ctx: &TurnCtx<'_>,
    session: &str,
    live_rx: &mut Option<&mut tokio::sync::mpsc::UnboundedReceiver<Mail>>,
    held: &mut Vec<Mail>,
    seen: &mut Seen,
) -> bool {
    let Some(rx) = live_rx.as_mut() else { return false };
    rx.close();
    let mut more = false;
    while let Ok(mail) = rx.try_recv() {
        log(ctx.log, &format!("--- live input ---\n{}", mail.text));
        if held.is_empty() && hand_over(session, &mail.text).await {
            seen.on_the_way.push(mail);
            more = true;
        } else {
            held.push(mail);
        }
    }
    more
}

/// Complete lines appended to the transcript since `offset` (which moves past them).
fn read_new(path: &Path, offset: &mut u64) -> Vec<String> {
    use std::io::{Read, Seek, SeekFrom};
    let Ok(mut f) = std::fs::File::open(path) else { return vec![] };
    if f.seek(SeekFrom::Start(*offset)).is_err() {
        return vec![];
    }
    let mut buf = String::new();
    if f.read_to_string(&mut buf).is_err() {
        return vec![];
    }
    let Some(end) = buf.rfind('\n') else { return vec![] };
    *offset += end as u64 + 1;
    buf[..end].lines().filter(|l| !l.trim().is_empty()).map(String::from).collect()
}

/// What an assistant transcript entry shows the agent doing.
fn activity(v: &Value) -> Option<Activity> {
    if str_at(v, "/type") != Some("assistant") {
        return None;
    }
    let content = v.pointer("/message/content")?.as_array()?;
    content.iter().rev().find_map(|b| match str_at(b, "/type") {
        Some("tool_use") => Some(Activity::tool(str_at(b, "/name").unwrap_or("tool"), b.get("input"))),
        Some("text") => str_at(b, "/text").filter(|t| !t.trim().is_empty()).map(Activity::text),
        _ => None,
    })
}

/// What the model wrote in an assistant transcript entry (an API error is written as one, too).
fn said(v: &Value) -> impl Iterator<Item = &str> {
    let wrote =
        str_at(v, "/type") == Some("assistant") && v.get("isApiErrorMessage").and_then(Value::as_bool) != Some(true);
    let blocks = v.pointer("/message/content").and_then(Value::as_array).filter(|_| wrote);
    blocks.into_iter().flatten().filter(|b| str_at(b, "/type") == Some("text")).filter_map(|b| str_at(b, "/text"))
}

/// The tokens an assistant transcript entry reports: its model response's id, the response's
/// usage, and how full the context was for it (everything the model read).
pub(super) fn usage_of(v: &Value) -> Option<(TokenReport<'_>, ContextUse)> {
    if str_at(v, "/type") != Some("assistant") {
        return None;
    }
    let id = str_at(v, "/message/id")?;
    let u = v.pointer("/message/usage")?;
    let n = |k: &str| u.get(k).and_then(Value::as_i64).unwrap_or(0);
    let used = Usage {
        input: n("input_tokens"),
        cache_read: n("cache_read_input_tokens"),
        cache_write: n("cache_creation_input_tokens"),
        output: n("output_tokens"),
    };
    let context = ContextUse { used: used.input + used.cache_read + used.cache_write, size: None };
    let model = str_at(v, "/message/model").filter(|m| *m != "<synthetic>");
    Some((TokenReport { counter: id, total: used, first: used, model }, context))
}

/// The tool calls in an assistant transcript entry: name and input.
fn tool_calls(v: &Value) -> Vec<(&str, Option<&Value>)> {
    if str_at(v, "/type") != Some("assistant") {
        return vec![];
    }
    let blocks = v.pointer("/message/content").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default();
    blocks
        .iter()
        .filter(|b| str_at(b, "/type") == Some("tool_use"))
        .map(|b| (str_at(b, "/name").unwrap_or("tool"), b.get("input")))
        .collect()
}

/// The model is thinking: it took a prompt, or wrote a thinking block (the transcript holds
/// blocks once they are complete, so the step after it is not shown yet).
fn thinks(v: &Value) -> bool {
    match str_at(v, "/type") {
        Some("user") => v.pointer("/message/content").is_some_and(Value::is_string),
        Some("assistant") => v
            .pointer("/message/content")
            .and_then(Value::as_array)
            .and_then(|c| c.last())
            .is_some_and(|b| str_at(b, "/type") == Some("thinking")),
        _ => false,
    }
}

/// The message an entry gives the model: a turn's prompt, or one it took on the way. (One waiting in
/// the session's queue is an entry of its own, `queue-operation`: not taken yet.)
fn message_of(v: &Value) -> Option<String> {
    match str_at(v, "/type")? {
        "user" => text_of(v),
        "attachment" if str_at(v, "/attachment/type") == Some("queued_command") => {
            str_at(v, "/attachment/prompt").map(String::from)
        }
        _ => None,
    }
}

/// Whether a message the conversation shows holds this text (it may be wrapped, or several in one).
fn holds(message: &str, text: &str) -> bool {
    message.replace('\r', "").contains(text.replace('\r', "").trim())
}

fn text_of(v: &Value) -> Option<String> {
    let content = v.pointer("/message/content")?;
    match content {
        Value::String(s) => Some(s.clone()),
        Value::Array(a) => a.iter().find_map(|b| str_at(b, "/text").map(String::from)),
        _ => None,
    }
}

/// The id `claude stop | rm | attach` take: the short one `claude --bg` prints (they do not
/// match a full session id).
fn short_id(session: &str) -> String {
    session.split('-').next().unwrap_or(session).to_string()
}

/// Stops the member's session while it is idle (`claude stop` keeps the conversation; the next
/// turn wakes it with `--resume`). False when it is not idle: it stays.
pub async fn park(session: &str) -> bool {
    let Some(l) = live(session) else { return true };
    if l.status != "idle" {
        // (a process that died leaves its file)
        return !process_alive(l.pid);
    }
    let home = dirs::home_dir().unwrap_or_default();
    let _ = claude(&home, &["stop".into(), short_id(session)]).await;
    true
}

/// Stops a session and gives its process a while to be gone.
async fn stop_and_wait(cwd: &Path, session: &str) {
    let pid = live(session).map(|l| l.pid);
    let _ = claude(cwd, &["stop".into(), short_id(session)]).await;
    let deadline = Instant::now() + Duration::from_secs(15);
    while pid.is_some_and(process_alive) && Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(300)).await;
    }
}

/// Ends a session whose member goes on with a new one: its temporary files go to the member's own.
pub async fn replace(home: &Path, member: i64, session: &str) {
    let cwd = dirs::home_dir().unwrap_or_default();
    stop_and_wait(&cwd, session).await;
    let to = left_dir(home, member, session);
    // (a restart that did not come up may have left them aside)
    let aside = aside(session);
    let ended = match move_files(&aside, &to) {
        Ok(()) => drop_job(&cwd, session, &to).await,
        e => e,
    };
    let _ = std::fs::remove_dir(aside);
    if let Err(e) = ended {
        eprintln!("quattro: ending the session {session}: {e:#}");
    }
}

/// Ends a member's session for good (its conversation is dropped from Claude Code's list).
pub async fn forget(session: &str) {
    let home = dirs::home_dir().unwrap_or_default();
    let _ = claude(&home, &["stop".into(), short_id(session)]).await;
    let _ = claude(&home, &["rm".into(), short_id(session)]).await;
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_transcript_is_cut_between_steps() {
        let line = |kind: &str, s: u32, content: Value| {
            json!({ "type": kind, "sessionId": "old", "timestamp": format!("2026-01-01T00:00:{s:02}.000Z"),
                    "message": { "content": content } })
            .to_string()
        };
        let call = |id: &str| json!([{ "type": "tool_use", "id": id }]);
        let result = |id: &str| json!([{ "type": "tool_result", "tool_use_id": id }]);
        let text = [
            json!({ "type": "mode", "sessionId": "old" }).to_string(),
            line("user", 1, "one".into()),
            line("assistant", 10, call("a")),
            line("user", 20, result("a")),
            line("assistant", 30, call("b")),
        ]
        .join("\n");
        let kept = |s: u32| {
            let at = chrono::DateTime::parse_from_rfc3339(&format!("2026-01-01T08:00:{s:02}+08:00")).unwrap();
            cut(&text, at, "new").map(|t| {
                assert!(!t.contains("old") && t.ends_with('\n'));
                t.lines().count()
            })
        };
        assert_eq!(kept(5), None, "nothing answered yet");
        assert_eq!(kept(15), Some(4), "the step running then, with its result");
        assert_eq!(kept(25), Some(4));
        assert_eq!(kept(40), Some(4), "a call without its result is left out");

        // a compaction: its mark, lines older than that, and the summary
        let text = [
            line("user", 1, "one".into()),
            line("assistant", 10, "two".into()),
            json!({ "type": "system", "subtype": "compact_boundary", "sessionId": "old",
                    "timestamp": "2026-01-01T00:00:20.000Z" })
            .to_string(),
            line("attachment", 18, Value::Null),
            line("user", 17, "the summary".into()),
            line("assistant", 30, "three".into()),
        ]
        .join("\n");
        let kept = |s: u32| {
            let at = chrono::DateTime::parse_from_rfc3339(&format!("2026-01-01T00:00:{s:02}Z")).unwrap();
            cut(&text, at, "new").map(|t| t.lines().count())
        };
        assert_eq!(kept(15), Some(2), "nothing of a compaction after it");
        assert_eq!(kept(19), Some(2), "never its mark without its summary");
        assert_eq!(kept(25), Some(5), "nor less than all of one before it");
    }

    use super::*;

    /// Transcript entries as Claude Code wrote them (the words changed): one block each.
    #[tokio::test]
    async fn what_it_says_between_its_steps_is_kept() {
        let kept = crate::asides::tests::replay("claude", async |ctx| {
            let entry = |stop: &str, block: Value| {
                json!({ "type": "assistant", "isSidechain": false, "message": { "id": "msg_1", "role": "assistant",
                    "content": [block], "stop_reason": stop } })
            };
            let text = |stop: &str, t: &str| entry(stop, json!({ "type": "text", "text": t }));
            let tool = |id: &str| {
                entry(
                    "tool_use",
                    json!({ "type": "tool_use", "id": id, "name": "Bash", "input": { "command": "git status" } }),
                )
            };
            let result = |id: &str| {
                json!({ "type": "user", "message": { "role": "user",
                    "content": [{ "type": "tool_result", "tool_use_id": id, "content": "On branch main" }] } })
            };
            let mut error = text("stop_sequence", "API Error: 529 overloaded");
            error["isApiErrorMessage"] = true.into();
            let lines = [
                json!({ "type": "user", "message": { "role": "user", "content": "go" } }),
                entry("tool_use", json!({ "type": "thinking", "thinking": "Where is the parser?", "signature": "x" })),
                text("tool_use", "I look at the parser first.\nThen its tests."),
                tool("t1"),
                result("t1"),
                error,
                text("tool_use", "The last line is dropped."),
                tool("t2"),
                result("t2"),
                text("end_turn", "Fixed and reported."),
            ];
            let path = ctx.run_dir.join("transcript.jsonl");
            let (mut offset, mut out, mut seen) = (0, Outcome::default(), Seen::default());
            // written bit by bit, read as it grows
            for n in [3, 6, lines.len()] {
                let all: Vec<String> = lines[..n].iter().map(Value::to_string).collect();
                std::fs::write(&path, all.join("\n") + "\n").unwrap();
                assert!(catch_up(&ctx, &Some(path.clone()), &mut offset, &mut out, &mut seen));
                // the error counts until the model goes on
                assert_eq!(seen.error.is_some(), n == 6);
            }
            assert_eq!(ending(&seen, SETTLE, false, || true), Some(None), "it ended well");
        })
        .await;
        assert_eq!(kept, ["I look at the parser first.\nThen its tests.", "The last line is dropped."]);
    }

    #[test]
    fn trust_is_recorded_for_the_folder_under_each_spelling() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("re\u{301}sume\u{301}"); // decomposed (NFD), as some macOS dialogs give names
        std::fs::create_dir_all(&folder).unwrap();
        let keys = trust_keys(&folder);
        assert!(keys.iter().all(|k| !k.contains('\u{301}')), "{keys:?}");
        assert!(keys.iter().any(|k| k.ends_with("résumé")));
        if cfg!(windows) {
            assert!(keys.iter().all(|k| !k.contains('\\') && !k.starts_with("//?/")), "{keys:?}");
        }
        // a trailing separator is not part of the key
        let with_slash = PathBuf::from(format!("{}{}", folder.display(), std::path::MAIN_SEPARATOR));
        assert_eq!(trust_keys(&with_slash)[0], keys[0]);

        let file = dir.path().join("cfg").join(".claude.json");
        trust_in(&file, &keys).unwrap();
        // another folder's entry and other settings stay as they were
        let mut cfg: Value = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
        cfg["projects"]["/elsewhere"] = json!({ "allowedTools": ["x"] });
        cfg["theme"] = json!("dark");
        std::fs::write(&file, cfg.to_string()).unwrap();
        trust_in(&file, &keys).unwrap();
        let cfg: Value = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
        for k in &keys {
            assert_eq!(cfg["projects"][k]["hasTrustDialogAccepted"], true);
        }
        assert_eq!(cfg["projects"]["/elsewhere"], json!({ "allowedTools": ["x"] }));
        assert_eq!(cfg["theme"], "dark");
        assert_eq!(cfg["bypassPermissionsModeAccepted"], true);
        assert_eq!(cfg["projects"].as_object().unwrap().len(), keys.len() + 1);
    }

    /// A config that is gone, empty or cut short is never replaced by an empty one: the turn fails
    /// instead, and what is there stays as it is. Only where there never was one is one made.
    #[test]
    fn a_config_that_cannot_be_read_is_never_overwritten() {
        let dir = tempfile::tempdir().unwrap();
        let keys = ["/work".to_string()];
        let file = |name: &str| {
            let d = dir.path().join(name);
            std::fs::create_dir_all(&d).unwrap();
            d.join(".claude.json")
        };
        // never was one: made
        let new = file("new");
        trust_in(&new, &keys).unwrap();
        assert!(std::fs::read_to_string(&new).unwrap().contains("/work"));
        // written by Quattro before, now gone
        std::fs::remove_file(&new).unwrap();
        assert!(trust_in(&new, &["/other".into()]).is_err());
        assert!(!new.exists());
        // never written by Quattro, but Claude Code has backups of it
        let gone = file("gone");
        std::fs::create_dir_all(gone.with_file_name(".claude").join("backups")).unwrap();
        std::fs::write(gone.with_file_name(".claude").join("backups/.claude.json.backup.1"), "{}").unwrap();
        assert!(trust_in(&gone, &keys).is_err());
        assert!(!gone.exists());
        // empty, cut short, not an object
        for bad in ["", r#"{"mcpServers":{"a":"#, "[]"] {
            let f = file("bad");
            std::fs::write(&f, bad).unwrap();
            assert!(trust_in(&f, &keys).is_err(), "{bad:?}");
            assert_eq!(std::fs::read_to_string(&f).unwrap(), bad, "left as it was");
        }
    }

    /// The summary comes at the project's number of tokens, or when Claude Code itself makes one.
    #[tokio::test]
    async fn a_session_is_told_when_to_summarise() {
        crate::asides::tests::replay("claude", async |ctx| {
            let window = || {
                let (file, changed) = write_settings(&ctx).unwrap();
                (parse_json(&std::fs::read_to_string(file).unwrap()).unwrap()["autoCompactWindow"].as_u64(), changed)
            };
            assert_eq!((window(), window()), ((Some(183_000), true), (Some(183_000), false)));
            std::fs::create_dir(ctx.cwd.join(".quattro")).unwrap();
            std::fs::write(ctx.cwd.join(".quattro/settings.json"), r#"{ "memory": 0 }"#).unwrap();
            assert_eq!(window(), (None, true));
            let file = write_settings(&ctx).unwrap().0;
            let hook = &parse_json(&std::fs::read_to_string(file).unwrap()).unwrap()["hooks"]["SessionStart"][0];
            assert_eq!((&hook["matcher"], &hook["hooks"][0]["type"]), (&json!("compact"), &json!("command")));
        })
        .await;
    }

    /// Turns of several members starting together trust their folders
    /// in the same file: each is recorded, and nothing else in it is lost, also while Claude Code
    /// replaces the file.
    #[test]
    fn folders_trusted_at_the_same_time_all_count() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join(".claude.json");
        std::fs::write(&file, r#"{"mcpServers":{"a":{}},"projects":{}}"#).unwrap();
        std::thread::scope(|s| {
            for i in 0..8 {
                let file = &file;
                s.spawn(move || trust_in(file, &[format!("/work/{i}")]).unwrap());
            }
        });
        let read = || parse_json(&std::fs::read_to_string(&file).unwrap()).unwrap();
        assert_eq!(read()["projects"].as_object().unwrap().len(), 8);
        // missing for a moment
        let away = dir.path().join("away");
        std::fs::rename(&file, &away).unwrap();
        std::thread::scope(|s| {
            s.spawn(|| trust_in(&file, &["/work/late".into()]).unwrap());
            std::thread::sleep(Duration::from_millis(120));
            std::fs::rename(&away, &file).unwrap();
        });
        let v = read();
        assert!(v["mcpServers"]["a"].is_object(), "the rest is kept: {v}");
        assert_eq!(v["projects"].as_object().unwrap().len(), 9);
    }

    #[test]
    fn trust_goes_where_the_session_reads_it() {
        // default: ~/.claude.json, plus ~/.claude/.config.json only when it exists
        let files = trust_files();
        let home = dirs::home_dir().unwrap();
        if std::env::var_os("CLAUDE_CONFIG_DIR").is_none() && std::env::var_os("CLAUDE_CODE_CUSTOM_OAUTH_URL").is_none()
        {
            assert_eq!(files[0], home.join(".claude.json"));
            assert_eq!(files.len() == 2, home.join(".claude").join(".config.json").is_file());
        }
    }

    /// A tool call is open from its `tool_use` until the `tool_result` that answers it: a quiet
    /// turn waiting on one may still be going.
    #[test]
    fn open_tool_calls() {
        let mut open = std::collections::HashSet::new();
        let call = |id: &str| json!({"type":"assistant","message":{"content":[{"type":"tool_use","id":id,"name":"Bash","input":{"command":"cargo build"}}]}});
        let result = |id: &str| json!({"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":id,"content":"ok"}]}});
        track_tools(&mut open, &call("a"));
        track_tools(&mut open, &call("b"));
        track_tools(&mut open, &result("a"));
        assert_eq!(open.iter().collect::<Vec<_>>(), ["b"]);
        track_tools(&mut open, &result("b"));
        assert!(open.is_empty());
    }

    /// A process that dies mid-turn is not the turn's end, nor is the session idle after coming back.
    #[test]
    fn a_turn_whose_process_died_is_done_only_after_its_last_word() {
        let said = |reason: &str| json!({"type":"assistant","message":{"content":[],"stop_reason":reason}});
        let answer = json!({"type":"user","message":{"content":[{"type":"tool_result","content":"ok"}]}});
        let after = |entries: &[Value]| Seen {
            ended: entries.iter().fold(false, |so_far, v| ends(v, so_far)),
            ..Seen::default()
        };
        let (there, gone) = (|| true, || false);
        let cut = |end: Option<Option<String>>| matches!(end, Some(Some(_)));

        let working = after(&[said("tool_use"), answer]);
        assert_eq!(ending(&working, SETTLE, false, there), Some(None), "it never went away: idle is done");
        assert_eq!(ending(&working, SETTLE, true, there), None, "back or coming back: it may go on");
        assert!(cut(ending(&working, COME_BACK, true, there)), "it did not go on");
        assert!(cut(ending(&working, SETTLE, true, gone)), "it is not coming back");

        let done = after(&[said("tool_use"), said("end_turn"), json!({"type":"system"})]);
        assert_eq!(ending(&done, SETTLE, true, gone), Some(None));
        assert_eq!(ending(&done, Duration::ZERO, true, gone), None);
        let more = after(&[said("end_turn"), json!({"type":"user","message":{"content":"and?"}})]);
        assert!(cut(ending(&more, SETTLE, true, gone)), "told more after its last word");

        let late = Seen { on_the_way: vec!["one more".into()], ..Seen::default() };
        assert_eq!(ending(&late, SETTLE, false, there), None, "it is about to take a message");
        assert_eq!(ending(&late, TAKES, false, there), Some(None), "it never took it: not at work for ever");
    }

    /// A session at work with no turn of ours is not put away, and that is said.
    #[tokio::test]
    async fn a_session_at_work_is_not_put_away() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("sessions")).unwrap();
        MADE_UP.set(Some(dir.path().into()));
        let session = |status: &str, pid: u32| {
            let v = json!({"sessionId":"s-3","pid":pid,"status":status,"messagingSocketPath":"x"});
            std::fs::write(dir.path().join("sessions").join("8.json"), v.to_string()).unwrap();
        };
        assert!(park("s-3").await, "nothing runs");
        session("busy", std::process::id());
        assert!(!park("s-3").await);
        session("busy", u32::MAX);
        assert!(park("s-3").await, "it died at work");
        MADE_UP.set(None);
    }

    /// A session is the member's once it has the message, whether new or a copy woken with it.
    #[tokio::test]
    async fn a_new_session_is_reported_as_it_starts() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("sessions")).unwrap();
        MADE_UP.set(Some(dir.path().into()));
        PRINTS.set(Some("backgrounded · 2a5a5728 · kai".into()));
        let id = "2a5a5728-0000-4000-8000-000000000000";
        let v = json!({"sessionId":id,"pid":std::process::id(),"status":"busy","messagingSocketPath":"x"});
        std::fs::write(dir.path().join("sessions").join("9.json"), v.to_string()).unwrap();
        crate::asides::tests::replay("claude", async |ctx| {
            let reported = std::sync::Mutex::new(vec![]);
            let started = |id: &str| {
                let state = std::fs::read_to_string(ctx.home.join("members/1/claude.json")).unwrap();
                assert_eq!(
                    str_at(&parse_json(&state).unwrap(), "/session"),
                    Some(id),
                    "else a retry would not take it"
                );
                reported.lock().unwrap().push(id.to_string());
            };
            assert_eq!(ctx.member.id, 1);
            let ctx = TurnCtx { started: &started, ..ctx };
            assert_eq!(launch(&ctx, "go").await.unwrap(), id);
            assert_eq!(*reported.lock().unwrap(), [id]);

            // a copy is woken, and reported once it is there
            reported.lock().unwrap().clear();
            let file = dir.path().join("sessions").join("9.json");
            std::fs::remove_file(&file).unwrap();
            let comes_up = async {
                tokio::time::sleep(Duration::from_millis(700)).await;
                assert!(reported.lock().unwrap().is_empty(), "it has not come up");
                std::fs::write(&file, v.to_string()).unwrap();
            };
            let (woken, ()) = tokio::join!(wake(&ctx, id, "go"), comes_up);
            woken.unwrap();
            assert_eq!(*reported.lock().unwrap(), [id]);

            // one that never comes up is not: the next turn begins anew
            reported.lock().unwrap().clear();
            std::fs::remove_file(&file).unwrap();
            assert!(wake_within(&ctx, id, "go", [Duration::from_millis(100); 2]).await.is_err());
            assert!(reported.lock().unwrap().is_empty());
        })
        .await;
        PRINTS.set(None);
        MADE_UP.set(None);
    }

    /// `claude rm` deletes a session's temporary files: a member that goes on keeps them.
    #[tokio::test]
    async fn a_member_keeps_its_temporary_files_when_the_job_goes() {
        let dir = tempfile::tempdir().unwrap();
        MADE_UP.set(Some(dir.path().join("config")));
        PRINTS.set(Some(String::new()));
        let s = "2a5a5728-0000-4000-8000-000000000000";
        let tmp = job_tmp(s);
        let make = || {
            std::fs::create_dir_all(tmp.join("cmp")).unwrap();
            std::fs::write(tmp.join("cmp").join("score.sh"), "mine").unwrap();
            std::fs::write(job_dir(s).join("state.json"), json!({"sessionId": s, "state": "stopped"}).to_string())
                .unwrap();
        };
        let kept = |dir: &Path| std::fs::read_to_string(dir.join("cmp").join("score.sh")).is_ok_and(|t| t == "mine");

        // a restart with a new setup: back where they were, next to what the session made meanwhile
        make();
        drop_job(dir.path(), s, &aside(s)).await.unwrap();
        assert!(!job_dir(s).exists() && kept(&aside(s)));
        std::fs::create_dir_all(tmp.join("cmp")).unwrap();
        give_back(s).unwrap();
        assert_eq!(std::fs::read_to_string(tmp.join("2-cmp").join("score.sh")).unwrap(), "mine");
        assert!(!aside(s).exists());
        std::fs::remove_dir_all(&tmp).unwrap();

        // they cannot be moved: the job stays, and its files
        make();
        std::fs::remove_dir(config_dir().join("quattro-aside")).unwrap();
        std::fs::write(config_dir().join("quattro-aside"), "in the way").unwrap();
        let e = drop_job(dir.path(), s, &aside(s)).await.unwrap_err();
        assert!(format!("{e:#}").contains(&tmp.display().to_string()));
        assert!(kept(&tmp) && job_state(s).is_some());

        // another session: they are the member's, and it is told where
        let home = dir.path().join("home");
        assert!(left_files(&home, 1, s).is_some());
        replace(&home, 1, s).await;
        assert!(!job_dir(s).exists() && kept(&left_dir(&home, 1, s)));
        assert!(left_files(&home, 1, s).unwrap().contains(&left_dir(&home, 1, s).display().to_string()));
        assert!(left_files(&home, 2, s).is_none(), "nothing left, nothing said");

        // also when a restart that did not come up left them aside
        std::fs::remove_file(config_dir().join("quattro-aside")).unwrap();
        make();
        drop_job(dir.path(), s, &aside(s)).await.unwrap();
        assert!(left_files(&home, 2, s).unwrap().contains(&aside(s).display().to_string()));
        replace(&home, 2, s).await;
        assert!(!aside(s).exists() && kept(&left_dir(&home, 2, s)));
        PRINTS.set(None);
        MADE_UP.set(None);
    }

    /// New settings restart a session, but not one in the middle of its work.
    #[test]
    fn a_session_is_at_work_until_its_last_word() {
        let dir = tempfile::tempdir().unwrap();
        let project = dir.path().join("projects").join("p");
        std::fs::create_dir_all(&project).unwrap();
        MADE_UP.set(Some(dir.path().into()));
        let live = |status: &str| Live { pid: std::process::id().into(), status: status.into(), socket: "x".into() };
        let said = |reason: &str| json!({"type":"assistant","message":{"content":[],"stop_reason":reason}}).to_string();
        let write = |lines: &[String]| std::fs::write(project.join("s-2.jsonl"), lines.join("\n") + "\n").unwrap();
        write(&[said("end_turn"), json!({"type":"user","message":{"content":"go"}}).to_string(), said("tool_use")]);
        assert!(at_work(&live("busy"), "s-2") && at_work(&live("shell"), "s-2"), "a command it waits for");
        assert!(!at_work(&live("idle"), "s-2"));
        assert!(!at_work(&Live { pid: u32::MAX.into(), ..live("busy") }, "s-2"), "it died and left its file");
        write(&[said("tool_use"), said("end_turn"), json!({"type":"system"}).to_string()]);
        assert!(!at_work(&live("shell"), "s-2"), "only a command in the background runs on");
        MADE_UP.set(None);
    }

    /// A message in the inbox when the session says its last is taken just after, as a prompt of its
    /// own: the turn goes on until that is done. Told by the hooks, and by the status file alone.
    #[tokio::test]
    async fn a_message_taken_just_after_the_end_belongs_to_the_turn() {
        for hooks in [true, false] {
            let dir = tempfile::tempdir().unwrap();
            let (sessions, projects) = (dir.path().join("sessions"), dir.path().join("projects").join("p"));
            std::fs::create_dir_all(&sessions).unwrap();
            std::fs::create_dir_all(&projects).unwrap();
            MADE_UP.set(Some(dir.path().into()));
            let status = |status: &str| {
                let v = json!({"sessionId":"s-1","pid":std::process::id(),"status":status,"messagingSocketPath":"x"});
                std::fs::write(sessions.join("7.json"), v.to_string()).unwrap();
            };
            let line = |v: Value| {
                use std::io::Write;
                let path = projects.join("s-1.jsonl");
                let mut f = std::fs::File::options().create(true).append(true).open(path).unwrap();
                writeln!(f, "{v}").unwrap();
            };
            status("idle");
            line(json!({"type":"system"}));
            let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
            let stop = || {
                if hooks {
                    let _ = tx.send(json!({"session_id":"s-1","hook_event_name":"Stop"}));
                }
            };
            let session = async {
                stop();
                // (by the status file the end shows after SETTLE)
                tokio::time::sleep(if hooks { Duration::from_millis(100) } else { SETTLE + 3 * POLL }).await;
                status("busy");
                line(json!({"type":"user","message":{"content":"and one more"}}));
                tokio::time::sleep(2 * POLL).await;
                let said = json!([{"type":"text","text":"Did that one too."}]);
                line(json!({"type":"assistant","message":{"content":said,"stop_reason":"end_turn"}}));
                status("idle");
                stop();
            };
            let left = json!({ "on_the_way": ["and one more"] });
            let said = crate::asides::tests::replay("claude", async |mut ctx| {
                ctx.hooks = Some(&mut rx);
                let turn = follow(&mut ctx, "s-1", 0, true, Some(&left));
                let (out, ()) = tokio::time::timeout(Duration::from_secs(20), async { tokio::join!(turn, session) })
                    .await
                    .expect("the turn ends");
                assert!(out.ok && out.did_work, "hooks: {hooks}: the turn ended before the message was done");
            })
            .await;
            drop(said);
            MADE_UP.set(None);
        }
    }

    /// One the session never takes keeps the turn from ending only so long, and is not reported taken:
    /// it goes to the next turn. One it took is, once.
    #[tokio::test]
    async fn only_what_the_conversation_shows_is_taken() {
        let dir = tempfile::tempdir().unwrap();
        let (sessions, projects) = (dir.path().join("sessions"), dir.path().join("projects").join("p"));
        std::fs::create_dir_all(&sessions).unwrap();
        std::fs::create_dir_all(&projects).unwrap();
        MADE_UP.set(Some(dir.path().into()));
        let status = json!({"sessionId":"s-1","pid":std::process::id(),"status":"idle","messagingSocketPath":"x"});
        std::fs::write(sessions.join("7.json"), status.to_string()).unwrap();
        let shown = json!({"type":"user","message":{"content":"this one"}});
        let said = json!({"type":"assistant","message":{"content":[],"stop_reason":"end_turn"}});
        std::fs::write(projects.join("s-1.jsonl"), format!("{shown}\n{said}\n")).unwrap();
        let mail = |text: &str, id: i64| Mail { text: text.into(), ids: vec![id], upto: id };
        let left = json!({ "on_the_way": [mail("this one", 1), mail("never shown", 2)] });
        let taken = std::sync::Mutex::new(vec![]);
        crate::asides::tests::replay("claude", async |ctx| {
            let took = |m: &Mail| taken.lock().unwrap().extend(m.ids.clone());
            let mut ctx = TurnCtx { taken: &took, ..ctx };
            let turn = follow(&mut ctx, "s-1", 0, true, Some(&left));
            let out = tokio::time::timeout(TAKES + Duration::from_secs(10), turn).await.expect("the turn ends");
            assert!(out.ok);
        })
        .await;
        assert_eq!(*taken.lock().unwrap(), [1]);
        MADE_UP.set(None);
    }

    /// What comes while the session is starting waits until it has taken what it was started with, and
    /// the turn is over only when both are done. Told by the hooks, and by the transcript alone.
    #[tokio::test]
    async fn a_session_takes_first_what_it_was_started_with() {
        for hooks in [true, false] {
            let dir = tempfile::tempdir().unwrap();
            let (sessions, projects) = (dir.path().join("sessions"), dir.path().join("projects").join("p"));
            std::fs::create_dir_all(&sessions).unwrap();
            std::fs::create_dir_all(&projects).unwrap();
            MADE_UP.set(Some(dir.path().into()));
            INBOX.set(Some(vec![]));
            let status = |status: &str| {
                let v = json!({"sessionId":"s-1","pid":std::process::id(),"status":status,"messagingSocketPath":"x"});
                std::fs::write(sessions.join("7.json"), v.to_string()).unwrap();
            };
            let line = |v: Value| {
                use std::io::Write;
                let path = projects.join("s-1.jsonl");
                let mut f = std::fs::File::options().create(true).append(true).open(path).unwrap();
                writeln!(f, "{v}").unwrap();
            };
            let given = || INBOX.with_borrow(|i| i.clone().unwrap());
            let (hook, mut hooks_rx) = tokio::sync::mpsc::unbounded_channel();
            let (say, mut live_rx) = tokio::sync::mpsc::unbounded_channel();
            let report = |name: &str| {
                if hooks {
                    let _ = hook.send(json!({"session_id":"s-1","hook_event_name":name}));
                }
            };
            let answer = |text: &str| {
                let said = json!([{"type":"text","text":text}]);
                line(json!({"type":"assistant","message":{"content":said,"stop_reason":"end_turn"}}));
            };
            let all_done = std::cell::Cell::new(false);
            let session = async {
                // its inbox is open, and it already looks busy
                status("busy");
                say.send("the second".into()).unwrap();
                say.send("the third".into()).unwrap();
                tokio::time::sleep(4 * POLL).await;
                assert_eq!(given(), Vec::<String>::new(), "hooks: {hooks}: before what it was started with");
                report("UserPromptSubmit");
                line(json!({"type":"user","message":{"content":"the first"}}));
                tokio::time::sleep(4 * POLL).await;
                assert_eq!(given(), ["the second", "the third"], "hooks: {hooks}");
                answer("The first is done.");
                report("Stop");
                tokio::time::sleep(2 * POLL).await;
                line(json!({"type":"user","message":{"content":"the second"}}));
                line(json!({"type":"user","message":{"content":"the third"}}));
                answer("All done.");
                all_done.set(true);
                status("idle");
                report("Stop");
            };
            let before = json!({ "starting": true });
            crate::asides::tests::replay("claude", async |mut ctx| {
                (ctx.hooks, ctx.live) = (Some(&mut hooks_rx), Some(&mut live_rx));
                let turn = async {
                    let out = follow(&mut ctx, "s-1", 0, false, Some(&before)).await;
                    assert!(all_done.get(), "hooks: {hooks}: over before all of it was done");
                    out
                };
                let (out, ()) = tokio::time::timeout(Duration::from_secs(20), async { tokio::join!(turn, session) })
                    .await
                    .expect("the turn ends");
                assert!(out.ok && out.did_work, "hooks: {hooks}");
            })
            .await;
            MADE_UP.set(None);
            INBOX.set(None);
        }
    }

    /// A message in the inbox of a process that dies is lost with it: it counts as taken only once the
    /// conversation shows it.
    #[test]
    fn a_message_is_taken_once_the_conversation_has_it() {
        let text = "[quattro] New messages\r\n#3 boss: \"one\"\n";
        let taken = |v: Value| message_of(&v).is_some_and(|m| holds(&m, text));
        let shown = "[quattro] New messages\n#3 boss: \"one\"";
        assert!(!taken(json!({"type":"queue-operation","operation":"enqueue","content":shown})));
        assert!(!taken(json!({"type":"user","message":{"content":"another"}})));
        assert!(!taken(json!({"type":"assistant","message":{"content":[{"type":"text","text":shown}]}})));
        let wrapped = format!("Another session sent a message:\n{shown}\n\nand more");
        assert!(taken(json!({"type":"user","message":{"content":wrapped}})));
        assert!(taken(json!({"type":"attachment","attachment":{"type":"queued_command","prompt":wrapped}})));
    }

    /// A failed command's telling line comes first (shown in the chat), the whole output after it.
    #[test]
    fn a_failure_leads_with_the_line_that_says_why() {
        let out = "Warning: a newer version is available\nResuming session…\nError: session 2a5a5728 is locked\n\n";
        let f = failure(out);
        assert_eq!(f.lines().next(), Some("Error: session 2a5a5728 is locked"));
        assert!(f.contains("Warning: a newer version is available"), "the whole output follows: {f}");
        assert_eq!(failure("Warning: x\nno such session\n"), "no such session\nWarning: x\nno such session");
        assert_eq!(failure("  only line  "), "only line");
        assert_eq!(failure("\n"), "claude failed without saying why");
    }

    #[test]
    fn tokens_are_reported_per_model_response() {
        let entry = json!({"type":"assistant","message":{"id":"m1","model":"example","usage":{
            "input_tokens":2,"cache_creation_input_tokens":100,"cache_read_input_tokens":1000,"output_tokens":10}}});
        let (report, ctx) = usage_of(&entry).unwrap();
        assert_eq!((report.counter, report.model), ("m1", Some("example")));
        assert_eq!(report.total, Usage { input: 2, cache_read: 1000, cache_write: 100, output: 10 });
        assert_eq!(report.first, report.total);
        assert_eq!(ctx, ContextUse { used: 1102, size: None });
        assert!(usage_of(&json!({"type":"user","message":{"content":"hi"}})).is_none());
    }

    #[test]
    fn what_the_transcript_shows() {
        let tool = json!({"type":"assistant","message":{"content":[{"type":"tool_use","name":"Bash","input":{"command":"cargo test\nmore"}}]}});
        assert_eq!(activity(&tool).map(|a| a.line).as_deref(), Some("Bash: cargo test"));
        assert_eq!(activity(&tool).unwrap().action, crate::model::Action::new("run", "cargo test"));
        let text = json!({"type":"assistant","message":{"content":[{"type":"text","text":"done.\nmore"}]}});
        assert_eq!(activity(&text).map(|a| a.line).as_deref(), Some("done."));
        assert_eq!(activity(&json!({"type":"user","message":{"content":"hi"}})), None);
        // a prompt taken, a thinking block: thinking; a tool result is not
        assert!(thinks(&json!({"type":"user","message":{"content":"hi"}})));
        assert!(thinks(&json!({"type":"assistant","message":{"content":[{"type":"thinking","thinking":""}]}})));
        assert!(!thinks(&json!({"type":"user","message":{"content":[{"type":"tool_result","content":"ok"}]}})));
        assert!(!thinks(&tool));
        assert_eq!(strip_ansi("\u{1b}[2mbackgrounded\u{1b}[0m · ab12cd34"), "backgrounded · ab12cd34");
    }

    #[test]
    fn transcript_lines_are_read_once_and_whole() {
        let dir = std::env::temp_dir().join(format!("quattro-claude-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("t.jsonl");
        std::fs::write(&f, "{\"a\":1}\n{\"b\":2}\n{\"c\":").unwrap();
        let mut off = 0;
        assert_eq!(read_new(&f, &mut off), ["{\"a\":1}", "{\"b\":2}"]);
        assert!(read_new(&f, &mut off).is_empty());
        std::fs::write(&f, "{\"a\":1}\n{\"b\":2}\n{\"c\":3}\n").unwrap();
        assert_eq!(read_new(&f, &mut off), ["{\"c\":3}"]);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn existing_transcripts_finds_sessions_across_project_dirs() {
        let root = tempfile::tempdir().unwrap();
        let a = root.path().join("proj-a");
        let b = root.path().join("proj-b");
        std::fs::create_dir_all(&a).unwrap();
        std::fs::create_dir_all(&b).unwrap();
        std::fs::write(a.join("s1.jsonl"), "{}\n").unwrap();
        std::fs::write(b.join("s2.jsonl"), "{}\n").unwrap();

        let found = existing_transcripts_in(root.path(), ["s1", "s2", "gone"]);
        assert!(found.contains("s1"));
        assert!(found.contains("s2"));
        assert!(!found.contains("gone"));
        assert!(existing_transcripts_in(root.path(), std::iter::empty()).is_empty());
    }
}
