//! Create, resume, fork and archive member threads.

use anyhow::{Context, Result};
use std::sync::PoisonError;

use super::server::{Server, server, slot};
use super::settings::{back_to_default, save_state, setup_of, state_file, tell_rules, thread_params};
use crate::engine::{TurnCtx, log, parse_json, str_at};
use serde_json::{Value, json};
use std::sync::atomic::Ordering;

pub(super) fn text_input(text: &str) -> Value {
    json!([{ "type": "text", "text": text, "text_elements": [] }])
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
        Some(id) if srv.loaded.lock().unwrap_or_else(PoisonError::into_inner).contains_key(id) => id.to_string(),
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

/// Has the server let go of a thread: one it has loaded keeps the instructions it was loaded with,
/// whatever `thread/resume` gives, and goes back to them at the next compaction.
async fn unload(srv: &Server, id: &str) {
    if srv.call("thread/archive", json!({ "threadId": id })).await.is_ok() {
        let _ = srv.call("thread/unarchive", json!({ "threadId": id })).await;
    }
    srv.loaded.lock().unwrap_or_else(PoisonError::into_inner).remove(id);
}

/// A copy of a thread for the member, up to its last turn begun by then and ended (the server copies
/// whole turns).
pub(in crate::engine) async fn fork(ctx: &TurnCtx<'_>, from: &crate::work::fork::Source) -> Result<String> {
    let path = ctx.env.iter().find(|(k, _)| k == "PATH").map(|(_, v)| v.clone()).unwrap_or_default();
    let srv = server(ctx.home, &path).await?;
    let id = copy_thread(&srv, ctx, from).await;
    srv.turns.fetch_sub(1, Ordering::SeqCst);
    id
}

async fn copy_thread(srv: &Server, ctx: &TurnCtx<'_>, from: &crate::work::fork::Source) -> Result<String> {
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
        srv.loaded.lock().unwrap_or_else(PoisonError::into_inner).remove(thread);
    }
}
