//! HTTP routes for listing, scheduling, and cancelling member wake-ups.

use axum::Json;
use axum::extract::{Path, Query, State};
use serde_json::json;

use super::{ApiResult, AppState, ByQuery, group, ok};
use crate::model::BOSS;

pub(super) async fn all_wakeups(State(app): AppState) -> ApiResult {
    let rows = app.db().schedules()?;
    ok(rows)
}

pub(super) async fn list_wakeups(State(app): AppState, Path(key): Path<String>, Query(q): Query<ByQuery>) -> ApiResult {
    let g = group(&app, &key)?;
    let mut rows = app.db().wakeups(g.id)?;
    if let Some(by) = q.by
        && !crate::wakeups::can_manage(&app, &g, &by)?
    {
        rows.retain(|w| w.member == by);
    }
    let seen: Vec<_> = rows.iter().map(|w| crate::wakeups::seen(&app, w)).collect();
    ok(seen)
}

pub(super) async fn create_wakeup(
    State(app): AppState,
    Path(key): Path<String>,
    Json(b): Json<crate::wakeups::Create>,
) -> ApiResult {
    let g = group(&app, &key)?;
    ok(crate::wakeups::create(&app, &g, b)?)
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
