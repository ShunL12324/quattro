//! HTTP routes for phone and messaging channel status, sign-in, logout, and language settings.

use axum::Json;
use axum::extract::{Path, State};
use serde::Deserialize;
use serde_json::json;

use super::{ApiResult, AppState, ok};

pub(super) async fn im_status(State(app): AppState) -> ApiResult {
    ok(crate::im::status(&app)?)
}

/// Begins logging in to a channel: the QR code and the steps arrive as `Event::Im`.
pub(super) async fn im_login(State(app): AppState, Path(id): Path<String>) -> ApiResult {
    crate::im::begin_login(&app, &id)?;
    ok(json!({ "ok": true }))
}

#[derive(Deserialize)]
pub(super) struct ImCode {
    code: String,
}

pub(super) async fn im_code(State(app): AppState, Path(id): Path<String>, Json(b): Json<ImCode>) -> ApiResult {
    crate::im::submit_code(&app, &id, &b.code)?;
    ok(json!({ "ok": true }))
}

pub(super) async fn im_cancel(State(app): AppState, Path(id): Path<String>) -> ApiResult {
    crate::im::cancel_login(&app, &id);
    ok(json!({ "ok": true }))
}

pub(super) async fn im_logout(State(app): AppState, Path(id): Path<String>) -> ApiResult {
    crate::im::logout(&app, &id)?;
    ok(json!({ "ok": true }))
}

#[derive(Deserialize)]
pub(super) struct ImPatch {
    /// The language the channel speaks in (the app's).
    lang: Option<String>,
}

pub(super) async fn im_patch(State(app): AppState, Path(id): Path<String>, Json(b): Json<ImPatch>) -> ApiResult {
    if let Some(l) = b.lang {
        crate::im::set_lang(&app, &id, &l)?;
    }
    ok(json!({ "ok": true }))
}
