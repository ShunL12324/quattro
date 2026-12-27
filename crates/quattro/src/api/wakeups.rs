//! HTTP routes for listing, scheduling, and cancelling member wake-ups.

use axum::Json;
use axum::extract::{Path, Query, State};
use serde_json::json;

use super::{ApiResult, AppState, ByQuery, group, ok};
use crate::model::BOSS;

pub(super) async fn list_wakeups(State(app): AppState, Path(key): Path<String>) -> ApiResult {
    let g = group(&app, &key)?;
    ok(app.db().wakeups(g.id)?)
}

pub(super) async fn create_wakeup(
    State(app): AppState,
    Path(key): Path<String>,
    Json(b): Json<crate::wakeups::Create>,
) -> ApiResult {
    let g = group(&app, &key)?;
    ok(crate::wakeups::create(&app, &g, b).await?)
}

pub(super) async fn cancel_wakeup(
    State(app): AppState,
    Path((key, id)): Path<(String, i64)>,
    Query(q): Query<ByQuery>,
) -> ApiResult {
    let g = group(&app, &key)?;
    crate::wakeups::cancel(&app, &g, id, q.by.as_deref().unwrap_or(BOSS))?;
    ok(json!({ "ok": true }))
}
