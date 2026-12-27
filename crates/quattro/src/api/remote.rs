//! HTTP routes for remote pairing, host and guest device management, and cross-project relay.

use axum::Json;
use axum::extract::{Path, State};
use serde::Deserialize;
use serde_json::{Value, json};

use super::{ApiResult, AppState, group, ok};

pub(super) async fn remote_host(State(app): AppState) -> ApiResult {
    crate::remote::ready(&app)?;
    ok(crate::remote::host::status(&app))
}

#[derive(Deserialize)]
pub(super) struct RemoteHostPatch {
    enabled: bool,
}

pub(super) async fn remote_host_patch(State(app): AppState, Json(b): Json<RemoteHostPatch>) -> ApiResult {
    if b.enabled {
        crate::remote::host::start(&app).await?;
    } else {
        crate::remote::host::stop(&app).await?;
    }
    ok(crate::remote::host::status(&app))
}

pub(super) async fn remote_invite(State(app): AppState) -> ApiResult {
    ok(crate::remote::host::invite(&app)?)
}

pub(super) async fn remote_request(State(app): AppState, Path((id, action)): Path<(i64, String)>) -> ApiResult {
    let allow = match action.as_str() {
        "allow" => true,
        "deny" => false,
        other => return Err(anyhow::anyhow!("unknown action {other:?} (allow, deny)").into()),
    };
    crate::remote::host::decide(&app, id, allow)?;
    ok(json!({ "ok": true }))
}

pub(super) async fn remote_revoke(State(app): AppState, Path(id): Path<i64>) -> ApiResult {
    crate::remote::host::revoke(&app, id)?;
    ok(json!({ "ok": true }))
}

pub(super) async fn remote_hosts(State(app): AppState) -> ApiResult {
    crate::remote::ready(&app)?;
    ok(crate::remote::guest::list(&app))
}

#[derive(Deserialize)]
pub(super) struct NewHost {
    code: String,
    address: Option<String>,
}

pub(super) async fn remote_add(State(app): AppState, Json(b): Json<NewHost>) -> ApiResult {
    crate::remote::ready(&app)?;
    let address = b.address.as_deref().map(str::trim).filter(|a| !a.is_empty());
    ok(crate::remote::guest::add(&app, &b.code, address))
}

pub(super) async fn remote_forget(State(app): AppState, Path(id): Path<i64>) -> ApiResult {
    crate::remote::guest::forget(&app, id)?;
    ok(json!({ "ok": true }))
}

pub(super) async fn remote_nearby(State(app): AppState) -> Json<Value> {
    Json(json!(crate::remote::guest::nearby(&app).await))
}

// ---------------------------------------------------------------- leads across groups (crate::remote::relay)

pub(super) async fn relay_reach(State(app): AppState) -> ApiResult {
    ok(crate::remote::relay::reach(&app).await?)
}

pub(super) async fn relay_out(
    State(app): AppState,
    Path(key): Path<String>,
    Json(b): Json<crate::remote::relay::Out>,
) -> ApiResult {
    let g = group(&app, &key)?;
    ok(crate::remote::relay::send(&app, g, b).await?)
}
