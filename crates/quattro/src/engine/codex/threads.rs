//! Create, configure, resume, fork and archive member threads.

use anyhow::{Context, Result};

use super::server::{Server, server, slot};
use crate::engine::{TurnCtx, log, parse_json, str_at};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::path::PathBuf;
use std::sync::atomic::Ordering;

pub(super) fn text_input(text: &str) -> Value {
    json!([{ "type": "text", "text": text, "text_elements": [] }])
}

/// The rules a thread was given last: different ones are told in it ([`tell_rules`]). (Model and effort go
/// with each turn.)
fn setup_of(ctx: &TurnCtx) -> String {
    Sha256::digest(ctx.system.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

/// Thread settings: full access without approvals (as members have everywhere), the member's
/// instructions, and its tools' environment (who it is, and `quattro` on PATH).
fn thread_params(ctx: &TurnCtx) -> Value {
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

/// The member's thread on this server: its own (resumed if this server has not loaded it), else a
/// new one.
pub(super) async fn thread(srv: &Server, ctx: &TurnCtx<'_>) -> Result<String> {
    let setup = setup_of(ctx);
    let saved = std::fs::read_to_string(state_file(ctx)).ok().and_then(|t| parse_json(&t));
    let mine = ctx.session.filter(|s| saved.as_ref().is_some_and(|v| str_at(v, "/thread") == Some(*s)));
    let changed = mine.is_some() && saved.as_ref().and_then(|v| str_at(v, "/setup")) != Some(&setup);
    // (a thread the server has loaded keeps its limit too)
    let memory_changed = saved.as_ref().is_some_and(|v| v["memory"] != json!(ctx.memory()));
    if let Some(id) = mine.filter(|_| changed || memory_changed) {
        unload(srv, id).await;
    }
    let id = match mine {
        Some(id) if srv.loaded.lock().unwrap_or_else(|e| e.into_inner()).contains_key(id) => id.to_string(),
        Some(id) => {
            let mut p = thread_params(ctx);
            p["threadId"] = id.into();
            p["excludeTurns"] = true.into();
            // a member brought back after being dismissed: its thread was archived
            let mut resumed = srv.call("thread/resume", p.clone()).await;
            if resumed.is_err() && srv.call("thread/unarchive", json!({ "threadId": id })).await.is_ok() {
                resumed = srv.call("thread/resume", p).await;
            }
            match resumed {
                Ok(response) => {
                    srv.loaded_thread(id, &response);
                    log(ctx.log, "--- codex: resumed the member's thread ---");
                    if changed {
                        tell_rules(srv, ctx, id).await?;
                    }
                    id.to_string()
                }
                Err(e) => {
                    log(ctx.log, &format!("--- codex: could not resume the thread ({e:#}); a new one ---"));
                    start_thread(srv, ctx).await?
                }
            }
        }
        None => start_thread(srv, ctx).await?,
    };
    let cleared = |key: &str, now: &Option<String>| now.is_none() && saved.as_ref().is_some_and(|v| v[key].is_string());
    if mine == Some(id.as_str()) && (cleared("model", &ctx.member.model) || cleared("effort", &ctx.member.effort)) {
        back_to_default(srv, ctx, &id).await?;
    }
    save_state(ctx, &id)?;
    Ok(id)
}

/// Puts a thread on the model and effort one without a choice of its own begins with: it keeps those
/// of its last turn until others are given.
async fn back_to_default(srv: &Server, ctx: &TurnCtx<'_>, id: &str) -> Result<()> {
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
    srv.loaded.lock().unwrap_or_else(|e| e.into_inner()).insert(id.to_string(), accepted);
    Ok(())
}

/// Has the server let go of a thread: one it has loaded keeps the instructions it was loaded with,
/// whatever `thread/resume` gives, and goes back to them at the next compaction.
async fn unload(srv: &Server, id: &str) {
    if srv.call("thread/archive", json!({ "threadId": id })).await.is_ok() {
        let _ = srv.call("thread/unarchive", json!({ "threadId": id })).await;
    }
    srv.loaded.lock().unwrap_or_else(|e| e.into_inner()).remove(id);
}

/// Tells the member its rules, in a thread that began with others: those stay in its history, and only
/// a compaction puts the thread's present ones in their place. (As a developer message: the same words
/// in the prompt are not always followed.)
async fn tell_rules(srv: &Server, ctx: &TurnCtx<'_>, id: &str) -> Result<()> {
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

/// A copy of a thread for the member, up to its last turn begun by then and ended (the server copies
/// whole turns).
pub(in crate::engine) async fn fork(ctx: &TurnCtx<'_>, from: &crate::fork::Source) -> Result<String> {
    let path = ctx.env.iter().find(|(k, _)| k == "PATH").map(|(_, v)| v.clone()).unwrap_or_default();
    let srv = server(ctx.home, &path).await?;
    let id = copy_thread(&srv, ctx, from).await;
    srv.turns.fetch_sub(1, Ordering::SeqCst);
    id
}

async fn copy_thread(srv: &Server, ctx: &TurnCtx<'_>, from: &crate::fork::Source) -> Result<String> {
    let mut cursor = Value::Null;
    let last = loop {
        // newest first
        let page =
            srv.call("thread/turns/list", json!({ "threadId": from.session, "limit": 50, "cursor": cursor })).await?;
        let turns = page["data"].as_array().context("thread/turns/list returned no turns")?;
        if let Some(t) = turns.iter().find(|t| ended_by(t, from.at.timestamp())) {
            break str_at(t, "/id").context("a turn without an id")?.to_string();
        }
        cursor = page["nextCursor"].clone();
        anyhow::ensure!(!cursor.is_null(), "no turn of it had ended by then");
    };
    let mut p = thread_params(ctx);
    p["threadId"] = from.session.clone().into();
    p["lastTurnId"] = last.into();
    p["excludeTurns"] = true.into();
    let r = srv.call("thread/fork", p).await?;
    let id = str_at(&r, "/thread/id").context("thread/fork returned no thread id")?.to_string();
    srv.loaded_thread(&id, &r);
    name_thread(srv, ctx, &id).await;
    tell_rules(srv, ctx, &id).await?;
    save_state(ctx, &id)?;
    Ok(id)
}

/// Whether a turn began by then (epoch seconds) and is over.
fn ended_by(turn: &Value, at: i64) -> bool {
    turn["startedAt"].as_i64().is_some_and(|t| t <= at) && str_at(turn, "/status") != Some("inProgress")
}

async fn name_thread(srv: &Server, ctx: &TurnCtx<'_>, id: &str) {
    let name = format!("quattro · {} · {}", ctx.group_name, ctx.member.name);
    let _ = srv.call("thread/name/set", json!({ "threadId": id, "name": name })).await;
}

fn state_file(ctx: &TurnCtx) -> PathBuf {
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

fn save_state(ctx: &TurnCtx, thread: &str) -> Result<()> {
    let state = state_file(ctx);
    std::fs::create_dir_all(state.parent().unwrap_or(ctx.home))?;
    std::fs::write(&state, state_of(ctx, thread).to_string())?;
    Ok(())
}

async fn start_thread(srv: &Server, ctx: &TurnCtx<'_>) -> Result<String> {
    if let Some(old) = ctx.session {
        let _ = srv.call("thread/archive", json!({ "threadId": old })).await;
    }
    let r = srv.call("thread/start", thread_params(ctx)).await?;
    let id = str_at(&r, "/thread/id").context("thread/start returned no thread id")?.to_string();
    srv.loaded_thread(&id, &r);
    name_thread(srv, ctx, &id).await;
    log(ctx.log, "--- codex: a new thread ---");
    Ok(id)
}

/// The member's thread is no longer needed (reset, dismissed): archive it if the server runs.
pub(in crate::engine) async fn forget(thread: &str) {
    let srv = slot().lock().await.clone();
    if let Some(srv) = srv.filter(|s| s.alive.load(Ordering::SeqCst)) {
        let _ = srv.call("thread/archive", json!({ "threadId": thread })).await;
        srv.loaded.lock().unwrap_or_else(|e| e.into_inner()).remove(thread);
    }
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
