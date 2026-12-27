//! Build and execute Claude commands and describe their launch settings.

#[cfg(test)]
use super::PRINTS;
use super::monitor::COME_UP;
use super::settings::{config_dir, hex, provider_env, save_state, setup_of, write_settings};
use super::trust::trust_files;
use crate::engine::{TurnCtx, log, parse_json, str_at};
use anyhow::{Context, Result, bail};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

/// How long a `claude` command may take (`--bg` returns once the session is started).
const COMMAND: Duration = Duration::from_secs(3 * 60);

/// Longer prompts go to a file (Windows limits a command line to 32 K characters).
const MAX_INLINE_PROMPT: usize = 12_000;

pub(super) async fn claude(cwd: &Path, args: &[String]) -> Result<String> {
    #[cfg(test)]
    if let Some(printed) = PRINTS.with_borrow(Clone::clone) {
        if let [rm, job] = args
            && rm == "rm"
        {
            let _ = std::fs::remove_dir_all(config_dir().join("jobs").join(job));
        }
        return Ok(printed);
    }
    let mut cmd = crate::engine::launch::get("claude").command("claude", args.iter().cloned()).await;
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

pub(super) fn strip_ansi(s: &str) -> String {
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
pub(super) async fn inline(ctx: &TurnCtx<'_>, text: &str) -> Result<String> {
    let one_line = text.contains(['\n', '\r']) && crate::engine::launch::get("claude").batch("claude").await;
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
pub(super) fn session_flags(ctx: &TurnCtx<'_>) -> Result<Vec<String>> {
    let (settings, _) = write_settings(ctx)?;
    let system = system_file(ctx.home, ctx.member);
    std::fs::write(&system, ctx.system)?;
    Ok(flags(ctx.group_name, ctx.member, &settings, &system, crate::engine::launch::get("claude").engine_args()))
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
pub(in crate::engine) fn preview(
    launch: &crate::engine::launch::Launch,
    env: &[(String, String)],
) -> crate::engine::launch::Parts {
    let mut stand_in = crate::model::Member::stand_in("claude");
    stand_in.model = Some("<model>".into());
    stand_in.effort = Some("<effort>".into());
    let dir = Path::new("<member folder>");
    let mut before = vec![launch.program("claude"), "--bg".into()];
    before.extend(flags("<group>", &stand_in, &dir.join("claude-settings.json"), &dir.join("system.md"), &[]));
    crate::engine::launch::Parts {
        before,
        after: vec!["--".into(), "<message>".into()],
        env: crate::engine::launch::preview_env(env, &provider_env(), launch),
        notes: vec![
            crate::engine::launch::Note::new(
                "launch_note_claude_model",
                "--model and --effort are given when the member has them set.",
            ),
            crate::engine::launch::Note::new(
                "launch_note_claude_resume",
                "A session that is only woken (claude --bg --resume <session> -- <message>) keeps the flags it started with.",
            ),
            crate::engine::launch::Note::new(
                "launch_note_claude_env",
                "The variables reach the session through its settings file (--settings), where its tools see them.",
            ),
        ],
    }
}

pub(super) async fn launch(ctx: &TurnCtx<'_>, prompt: &str) -> Result<String> {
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
pub(super) fn backgrounded(out: &str) -> Option<String> {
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

#[cfg(test)]
mod tests {
    use super::*;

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
}
