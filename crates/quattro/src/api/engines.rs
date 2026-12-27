//! HTTP routes for engine discovery, model catalogs, launch settings, quota, and usage scripts.

use axum::Json;
use axum::extract::{Path, Query, State};
use serde::Deserialize;
use serde_json::json;

use super::{ApiResult, AppState, ok, yes};
use crate::work::prompts;

#[derive(Deserialize)]
pub(super) struct EnginesQuery {
    refresh: Option<String>,
}

/// Which engines this machine can run (an engine not installed is marked, not probed again);
/// `refresh` probes them all first (Settings → 重新检查).
pub(super) async fn engines(Query(q): Query<EnginesQuery>) -> ApiResult {
    if yes(&q.refresh) {
        crate::engine::catalog::reprobe_all().await;
    }
    ok(crate::engine::catalog::status())
}

#[derive(Deserialize)]
pub(super) struct QuotaQuery {
    refresh: Option<String>,
}

/// The engines' usage allowances as last reported; `refresh` asks the engines first (crate::engine::quota).
pub(super) async fn quota(State(app): AppState, Query(q): Query<QuotaQuery>) -> ApiResult {
    if yes(&q.refresh) {
        crate::engine::quota::refresh(&app).await;
    }
    ok(app.quota.list())
}

/// The settings file as it stands, and how to write a usage script (crate::engine::usage). Nothing here
/// changes the file or names a script to run.
pub(super) async fn usage(State(app): AppState) -> ApiResult {
    crate::engine::usage::reread(&app);
    let mut v = crate::engine::usage::show(&app);
    v["guide"] = json!(prompts::usage_guide(&crate::engine::usage::file(&app.cfg.home)));
    ok(v)
}

/// Runs the engine's script now: its usage, with what went wrong if it did.
pub(super) async fn usage_check(State(app): AppState, Path(engine): Path<String>) -> ApiResult {
    known_engine(&engine)?;
    ok(crate::engine::usage::check(&app, &engine).await?)
}

#[derive(Deserialize)]
pub(super) struct ModelsQuery {
    #[serde(default)]
    refresh: bool,
}

/// Models and reasoning efforts an engine offers, as its own CLI reports them (cached).
pub(super) async fn engine_models(Path(engine): Path<String>, Query(q): Query<ModelsQuery>) -> ApiResult {
    ok(crate::engine::catalog::list(&engine, q.refresh).await?)
}

/// An engine's launch setting (a secret's value left out) and the command it gives now
/// (crate::engine::launch).
pub(super) async fn engine_launch(State(app): AppState, Path(engine): Path<String>) -> ApiResult {
    let engine = known_engine(&engine)?;
    ok(crate::engine::launch::show(&app, engine).await)
}

/// Changes an engine's launch setting once `<executable> --version` answers with it.
pub(super) async fn engine_launch_change(
    State(app): AppState,
    Path(engine): Path<String>,
    Json(change): Json<crate::engine::launch::Change>,
) -> ApiResult {
    let engine = known_engine(&engine)?;
    ok(crate::engine::launch::change(&app, engine, change).await?)
}

/// The command an unsaved setting would give (the app follows the fields as they are typed).
pub(super) async fn engine_launch_preview(
    State(app): AppState,
    Path(engine): Path<String>,
    Json(change): Json<crate::engine::launch::Change>,
) -> ApiResult {
    let engine = known_engine(&engine)?;
    ok(crate::engine::launch::try_change(&app, engine, change).await?)
}

fn known_engine(engine: &str) -> anyhow::Result<crate::engine::Engine> {
    crate::engine::Engine::parse(engine).ok_or_else(|| anyhow::anyhow!("unknown engine {engine}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unknown_engine_in_a_launch_request_keeps_its_error() {
        assert_eq!(known_engine("other").unwrap_err().to_string(), "unknown engine other");
    }
}
