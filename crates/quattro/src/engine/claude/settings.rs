//! Claude configuration, environment and member-specific session settings.

#[cfg(test)]
use super::MADE_UP;
use crate::engine::{TurnCtx, parse_json};
use anyhow::Result;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::path::PathBuf;
use std::sync::PoisonError;

pub(super) fn config_dir() -> PathBuf {
    #[cfg(test)]
    if let Some(dir) = MADE_UP.with_borrow(Clone::clone) {
        return dir;
    }
    config_dir_var().unwrap_or_else(|| dirs::home_dir().unwrap_or_default().join(".claude"))
}

/// `CLAUDE_CONFIG_DIR` as the sessions get it.
pub(super) fn config_dir_var() -> Option<PathBuf> {
    session_var("CLAUDE_CONFIG_DIR").map(PathBuf::from)
}

/// The variables of the login shell a session is started through (the launch setting's `shell`),
/// read before each turn: Claude Code finds its config through them.
const SHELL_VARS: [&str; 2] = ["CLAUDE_CONFIG_DIR", "CLAUDE_CODE_CUSTOM_OAUTH_URL"];

fn shell_vars() -> &'static std::sync::Mutex<Vec<(String, String)>> {
    static VARS: std::sync::OnceLock<std::sync::Mutex<Vec<(String, String)>>> = std::sync::OnceLock::new();
    VARS.get_or_init(Default::default)
}

pub(super) async fn read_shell_vars() {
    let vars = if crate::engine::launch::get("claude").shell {
        crate::user_path::shell_vars(&SHELL_VARS).await
    } else {
        vec![]
    };
    *shell_vars().lock().unwrap_or_else(PoisonError::into_inner) = vars;
}

/// A variable as the sessions get it: the launch setting's, else the login shell's (a session
/// started through it), else the daemon's. Empty counts as unset.
pub(super) fn session_var(name: &str) -> Option<String> {
    let shell = || {
        shell_vars()
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .iter()
            .find(|(k, _)| k == name)
            .map(|(_, v)| v.clone())
    };
    crate::engine::launch::get("claude")
        .env
        .get(name)
        .cloned()
        .or_else(shell)
        .or_else(|| std::env::var(name).ok())
        .filter(|v| !v.is_empty())
}

/// The provider variables of the daemon's environment, unless the user's settings choose a
/// provider themselves (then forwarding would mix one provider's token with another's URL).
/// Background sessions do not see the environment of whoever started them.
pub(super) fn provider_env() -> Vec<(String, String)> {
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
pub(super) fn state_file(ctx: &TurnCtx) -> PathBuf {
    ctx.home.join("members").join(ctx.member.id.to_string()).join("claude.json")
}

pub(super) fn save_state(ctx: &TurnCtx, session: &str, setup: &str) -> Result<()> {
    let file = state_file(ctx);
    std::fs::create_dir_all(file.parent().unwrap_or(ctx.home))?;
    std::fs::write(file, json!({ "session": session, "setup": setup }).to_string())?;
    Ok(())
}

/// What a session was started with: a different one restarts it, its conversation kept.
pub(super) fn setup_of(ctx: &TurnCtx) -> String {
    let mut h = Sha256::new();
    for part in [ctx.system, ctx.member.model.as_deref().unwrap_or(""), ctx.member.effort.as_deref().unwrap_or("")] {
        h.update(part.as_bytes());
        h.update([0]);
    }
    hex(&h.finalize())
}

pub(super) fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Claude Code makes its summary this much below the window it is given (its documentation: at 367,000
/// of 400,000, at 967,000 of a million).
const RESERVE: u64 = 33_000;

/// Settings for the member's session: messages from Quattro are accepted without approval, edits
/// happen in the group's folder (not a worktree), and its tools know who they are. Returns the
/// file, and whether it changed (a session reads it when its process starts).
pub(super) fn write_settings(ctx: &TurnCtx) -> Result<(PathBuf, bool)> {
    let dir = ctx.home.join("members").join(ctx.member.id.to_string());
    std::fs::create_dir_all(&dir)?;
    // passed on from the daemon, then the launch setting's, then Quattro's (each may override the one before)
    let mut env = serde_json::Map::new();
    for (k, v) in
        provider_env().into_iter().chain(crate::engine::launch::get("claude").env).chain(ctx.env.iter().cloned())
    {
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

#[cfg(test)]
mod tests {
    use super::*;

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
}
