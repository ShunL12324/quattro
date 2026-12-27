//! Build and persist thread settings and apply changed rules and model defaults.

use super::server::Server;
use crate::engine::{TurnCtx, log, str_at};
use anyhow::{Context, Result};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::path::PathBuf;
use std::sync::PoisonError;

/// The rules a thread was given last: different ones are told in it ([`tell_rules`]). (Model and effort go
/// with each turn.)
pub(super) fn setup_of(ctx: &TurnCtx) -> String {
    Sha256::digest(ctx.system.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

/// Thread settings: full access without approvals (as members have everywhere), the member's
/// instructions, and its tools' environment (who it is, and `quattro` on PATH).
pub(super) fn thread_params(ctx: &TurnCtx) -> Value {
    let env: serde_json::Map<String, Value> = ctx.env.iter().map(|(k, v)| (k.clone(), v.clone().into())).collect();
    let mut p = json!({
        "cwd": ctx.cwd.to_string_lossy(),
        "approvalPolicy": "never",
        "sandbox": "danger-full-access",
        "developerInstructions": ctx.system,
        "config": { "shell_environment_policy": { "set": env } },
    });
    if let Some(tokens) = ctx.memory() {
        p["config"]["model_auto_compact_token_limit"] = tokens.into();
    }
    if let Some(m) = &ctx.member.model {
        p["model"] = m.clone().into();
    }
    p
}

/// Puts a thread on the model and effort one without a choice of its own begins with: it keeps those
/// of its last turn until others are given.
pub(super) async fn back_to_default(srv: &Server, ctx: &TurnCtx<'_>, id: &str) -> Result<()> {
    let config = srv.call("config/read", json!({ "cwd": ctx.cwd.to_string_lossy() })).await?;
    let all = srv.call("model/list", json!({ "limit": 100 })).await?;
    let models = all["data"].as_array().context("model/list returned no models")?;
    let name = |m: &Value| str_at(m, "/model").or(str_at(m, "/id")).map(String::from);
    let model = (ctx.member.model.clone())
        .or_else(|| str_at(&config, "/config/model").map(String::from))
        .or_else(|| models.iter().find(|m| m["isDefault"] == true).and_then(name));
    let effort = (ctx.member.effort.clone())
        .or_else(|| str_at(&config, "/config/model_reasoning_effort").map(String::from))
        .or_else(|| {
            let m = models.iter().find(|m| name(m) == model)?;
            str_at(m, "/defaultReasoningEffort").map(String::from)
        });
    let reply = srv.call("thread/settings/update", json!({ "threadId": id, "model": model, "effort": effort })).await?;
    let accepted = str_at(&reply, "/model").map(String::from).or(model);
    srv.loaded.lock().unwrap_or_else(PoisonError::into_inner).insert(id.to_string(), accepted);
    Ok(())
}

/// Tells the member its rules, in a thread that began with others: those stay in its history, and only
/// a compaction puts the thread's present ones in their place. (As a developer message: the same words
/// in the prompt are not always followed.)
pub(super) async fn tell_rules(srv: &Server, ctx: &TurnCtx<'_>, id: &str) -> Result<()> {
    let text = format!(
        "Your standing instructions have changed since this conversation began. From now on only these hold; the \
         earlier ones no longer do:\n\n<instructions>\n{}\n</instructions>",
        ctx.system
    );
    let item = json!({ "type": "message", "role": "developer", "content": [{ "type": "input_text", "text": text }] });
    srv.call("thread/inject_items", json!({ "threadId": id, "items": [item] })).await?;
    log(ctx.log, "--- codex: told the member its new rules ---");
    Ok(())
}

pub(super) fn state_file(ctx: &TurnCtx) -> PathBuf {
    ctx.home.join("members").join(ctx.member.id.to_string()).join("codex.json")
}

fn state_of(ctx: &TurnCtx, thread: &str) -> Value {
    json!({
        "thread": thread,
        "setup": setup_of(ctx),
        "model": ctx.member.model,
        "effort": ctx.member.effort,
        "memory": ctx.memory(),
    })
}

pub(super) fn save_state(ctx: &TurnCtx, thread: &str) -> Result<()> {
    let state = state_file(ctx);
    std::fs::create_dir_all(state.parent().unwrap_or(ctx.home))?;
    std::fs::write(&state, state_of(ctx, thread).to_string())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The summary comes at the project's number of tokens, or when Codex itself makes one.
    #[tokio::test]
    async fn a_thread_is_told_when_to_summarise() {
        crate::asides::tests::replay("codex", async |ctx| {
            let limit = || thread_params(&ctx)["config"]["model_auto_compact_token_limit"].as_u64();
            assert_eq!((limit(), state_of(&ctx, "t")["memory"].as_u64()), (Some(150_000), Some(150_000)));
            std::fs::create_dir(ctx.cwd.join(".quattro")).unwrap();
            std::fs::write(ctx.cwd.join(".quattro/settings.json"), r#"{ "memory": 0 }"#).unwrap();
            assert_eq!((limit(), state_of(&ctx, "t")["memory"].as_u64()), (None, None));
        })
        .await;
    }
}
