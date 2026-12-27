//! HTTP routes for listing, registering, and acting on member leftover processes and files.

use axum::Json;
use axum::extract::{Path, Query, State};
use serde::Deserialize;
use serde_json::json;

use super::{ApiResult, AppState, group, ok};
use crate::model::BOSS;

#[derive(Deserialize)]
pub(super) struct LeftoverQuery {
    member: Option<String>,
}

/// What the members (or one) left behind: processes running here, registered items, temp files.
pub(super) async fn list_leftovers(
    State(app): AppState,
    Path(key): Path<String>,
    Query(q): Query<LeftoverQuery>,
) -> ApiResult {
    let g = group(&app, &key)?;
    ok(tokio::task::spawn_blocking(move || app.leftovers(g.id, q.member.as_deref())).await??)
}

#[derive(Deserialize)]
pub(super) struct NewLeftover {
    by: Option<String>,
    what: String,
    #[serde(default, rename = "where")]
    place: String,
    #[serde(default)]
    undo: String,
    card: Option<i64>,
}

pub(super) async fn add_leftover(
    State(app): AppState,
    Path(key): Path<String>,
    Json(b): Json<NewLeftover>,
) -> ApiResult {
    let g = group(&app, &key)?;
    let by = b.by.unwrap_or_else(|| BOSS.into());
    ok(app.add_leftover(g.id, &by, &b.what, &b.place, &b.undo, b.card)?)
}

#[derive(Deserialize, Default)]
pub(super) struct LeftoverAct {
    by: Option<String>,
    #[serde(default)]
    why: String,
}

/// `keep`, `clear` or `stop` a leftover (`ID`, or `pPID` for a process).
pub(super) async fn leftover_action(
    State(app): AppState,
    Path((key, id, action)): Path<(String, String, String)>,
    body: Option<Json<LeftoverAct>>,
) -> ApiResult {
    let g = group(&app, &key)?;
    let b = body.map(|Json(b)| b).unwrap_or_default();
    let by = b.by.unwrap_or_else(|| BOSS.into());
    let done = tokio::task::spawn_blocking(move || app.leftover_action(g.id, &by, &id, &action, &b.why)).await??;
    ok(json!({ "done": done }))
}
