//! HTTP API of the daemon: shared route table, middleware, event stream, and subject modules.

mod chat;
mod engines;
mod files;
mod groups;
mod im;
mod leftovers;
mod library;
mod remote;
mod runs;
mod tasks;
mod team;
mod wakeups;

use std::convert::Infallible;
use std::sync::Arc;
use std::time::Duration;

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::sse::{Event as SseEvent, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use futures_util::Stream;
use serde::Deserialize;
use serde_json::{Value, json};
use tokio_stream::StreamExt;
use tokio_stream::wrappers::BroadcastStream;

use crate::app::App;
use crate::model::{Event, Group};
use crate::work::prompts::{self, Vars};

pub(super) type AppState = State<Arc<App>>;
pub(crate) type ApiResult<T = Json<Value>> = Result<T, ApiError>;

pub struct ApiError(anyhow::Error);

impl<E: Into<anyhow::Error>> From<E> for ApiError {
    fn from(e: E) -> Self {
        Self(e.into())
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        // a coded error carries what the app needs to say it in its own language
        let coded = self.0.chain().find_map(|e| e.downcast_ref::<crate::coded::Coded>());
        let body = match coded {
            Some(c) => json!({ "error": format!("{:#}", self.0), "code": c.code, "params": c.params }),
            None => json!({ "error": format!("{:#}", self.0) }),
        };
        let status = match coded.map(|c| c.code) {
            Some("library_too_large") => StatusCode::PAYLOAD_TOO_LARGE,
            Some("thread_unfinished") => StatusCode::CONFLICT,
            _ => StatusCode::BAD_REQUEST,
        };
        (status, Json(body)).into_response()
    }
}

/// Hands this daemon over to a newer version (the desktop app asks when it finds an older daemon
/// running after an update): the running turns are left to the new daemon, which follows them on
/// (Claude Code and Codex run outside the daemon; an Antigravity turn has to end here first:
/// crate::daemon::handover), then this daemon exits and the app starts the new one. Sessions are kept by
/// id, so conversations carry on there; what arrives meanwhile waits in the database for it.
async fn handover(State(app): AppState) -> ApiResult {
    let running = app.hand_over();
    ok(json!({ "ok": true, "running": running }))
}

#[derive(Deserialize)]
struct HookQuery {
    member: i64,
}

/// A member's Claude Code session reporting its turn (the hooks in its settings): the JSON the hook
/// posts, passed to the member's running turn.
async fn claude_hook(State(app): AppState, Query(q): Query<HookQuery>, body: axum::body::Bytes) -> Json<Value> {
    if let Ok(event) = serde_json::from_slice::<Value>(&body) {
        app.claude_hook(q.member, event);
    }
    // an empty answer: the session goes on as it would without the hook
    Json(json!({}))
}

/// The daemon's version, its home, and whether it is handing over to a newer one.
async fn health(State(app): AppState) -> Json<Value> {
    Json(json!({
        "ok": true,
        "version": env!("CARGO_PKG_VERSION"),
        "home": crate::runtime::leftovers::owner(&app.cfg.home),
        "draining": app.draining(),
        "waits_for": app.handover.waits_for(),
    }))
}

async fn token_statistics(
    State(app): AppState,
    Query(query): Query<crate::store::tokens::Query>,
) -> ApiResult<Json<crate::store::tokens::Statistics>> {
    let path = app.cfg.home.join("quattro.db");
    let stats = tokio::task::spawn_blocking(move || crate::store::tokens::read(&path, query.range)).await??;
    Ok(Json(stats))
}

pub(super) fn ok<T: serde::Serialize>(v: T) -> ApiResult {
    Ok(Json(serde_json::to_value(v)?))
}

pub const MESSAGE_LIMIT: usize = 2 << 20;

pub(crate) fn message_too_large() -> Response {
    crate::daemon::auth::refuse(
        StatusCode::PAYLOAD_TOO_LARGE,
        "message_too_large",
        "Message exceeds 2 MiB. Send the content as an attachment.",
    )
}

async fn message_limit_response(res: Response) -> Response {
    if res.status() == StatusCode::PAYLOAD_TOO_LARGE { message_too_large() } else { res }
}

/// The daemon's API on 127.0.0.1: the app, the CLI, members (the local token).
pub fn router(app: Arc<App>) -> Router {
    routes(&app)
        // the token check runs inside CORS: a preflight is answered without it
        .layer(axum::middleware::from_fn_with_state(app.clone(), crate::daemon::auth::require))
        .layer(crate::daemon::auth::cors())
        .with_state(app)
}

/// Every route, before access control: the local router and the one paired computers reach
/// (crate::remote::host) put their own checks around it.
pub fn routes(app: &Arc<App>) -> Router<Arc<App>> {
    use self::{
        chat::*, engines::*, files::*, groups::*, im::*, leftovers::*, library::*, remote::*, runs::*, tasks::*,
        team::*, wakeups::*,
    };
    let g = "/api/groups/{g}";
    Router::new()
        .route("/api/health", get(health))
        .route("/api/events", get(events))
        .route("/api/handover", post(handover))
        .route("/api/handover/now", post(crate::daemon::handover::now))
        .route(
            "/api/pause",
            get(crate::daemon::pause::show).post(crate::daemon::pause::begin).delete(crate::daemon::pause::end),
        )
        .route("/api/hooks/claude", post(claude_hook))
        .route("/api/im", get(im_status))
        .route("/api/im/{id}", axum::routing::patch(im_patch))
        .route("/api/im/{id}/login", post(im_login))
        .route("/api/im/{id}/code", post(im_code))
        .route("/api/im/{id}/cancel", post(im_cancel))
        .route("/api/im/{id}/logout", post(im_logout))
        .route("/api/groups", get(list_groups).post(create_group))
        .route(g, get(show_group).patch(update_group).delete(delete_group))
        .route(&format!("{g}/threads"), get(list_threads).post(begin_thread))
        .route(&format!("{g}/beside"), get(opened_with))
        .route(&format!("{g}/work"), axum::routing::patch(update_work))
        .route(&format!("{g}/messages/{{id}}/move"), post(move_message).delete(undo_move))
        .route(&format!("{g}/messages/{{id}}/where"), post(ask_where).delete(stay_here))
        .route(&format!("{g}/office"), get(office))
        .route(&format!("{g}/closed"), post(close_thread))
        .route(
            &format!("{g}/messages"),
            get(list_messages).post(post_message).layer(axum::middleware::map_response(message_limit_response)),
        )
        .route(&format!("{g}/attachments"), post(upload_attachment).get(attachment))
        .route("/api/engines", get(engines))
        .route("/api/quota", get(quota))
        .route("/api/usage", get(usage))
        .route("/api/stats/tokens", get(token_statistics))
        .route("/api/usage/{engine}/check", post(usage_check))
        .route("/api/engines/{engine}/models", get(engine_models))
        .route("/api/engines/{engine}/launch", get(engine_launch).put(engine_launch_change))
        .route("/api/engines/{engine}/launch/preview", post(engine_launch_preview))
        .route(&format!("{g}/read"), post(read_unseen))
        .route(&format!("{g}/asks"), get(list_asks))
        .route(&format!("{g}/changes"), get(group_changes))
        .route(&format!("{g}/diff"), get(group_diff))
        .route(&format!("{g}/graph"), get(group_graph))
        .route(&format!("{g}/tree"), get(group_tree))
        .route(&format!("{g}/file"), get(group_file))
        .route(&format!("{g}/leftovers"), get(list_leftovers).post(add_leftover))
        .route(&format!("{g}/leftovers/{{id}}/{{action}}"), post(leftover_action))
        .route(&format!("{g}/library"), get(library_index))
        .route(&format!("{g}/library/doc"), get(library_doc).post(library_write).delete(library_remove))
        .route(&format!("{g}/library/batch"), post(library_batch))
        .route(&format!("{g}/library/versions"), get(library_versions))
        .route(&format!("{g}/library/restore"), post(library_restore))
        .route(&format!("{g}/library/search"), get(library_search))
        .route(&format!("{g}/members"), get(list_members).post(recruit))
        .route(&format!("{g}/former"), get(list_former))
        .route(&format!("{g}/names"), get(names))
        .route(&format!("{g}/former/{{id}}/rejoin"), post(rejoin))
        .route(&format!("{g}/members/{{name}}"), get(show_member).patch(configure).delete(dismiss))
        .route(&format!("{g}/members/{{name}}/{{action}}"), post(member_action))
        .route(&format!("{g}/reload"), post(reload))
        .route(&format!("{g}/now"), get(right_now))
        .route(&format!("{g}/plan"), get(show_plan).post(write_plan))
        .route(&format!("{g}/cards"), get(list_cards).post(create_card))
        .route(&format!("{g}/cards/{{id}}"), get(show_card).patch(update_card))
        .route(&format!("{g}/tick"), post(tick))
        .route(&format!("{g}/kept"), get(kept_notes).post(keep_note))
        .route(&format!("{g}/cards/{{id}}/kept"), get(card_note))
        .route(&format!("{g}/cards/{{id}}/facts"), get(card_facts))
        .route(&format!("{g}/facts"), get(all_facts))
        .route(&format!("{g}/left"), get(left))
        .route(&format!("{g}/cards/{{id}}/merge"), post(merge_card))
        .route(&format!("{g}/cards/{{id}}/worktree"), post(card_worktree))
        .route(&format!("{g}/runs"), get(list_runs))
        .route(&format!("{g}/guide/{{topic}}"), get(guide))
        .route("/api/runs/{id}", get(show_run))
        .route("/api/runs/{id}/log", get(run_log))
        .route("/api/remote/host", get(remote_host).patch(remote_host_patch))
        .route("/api/remote/host/invite", post(remote_invite))
        .route("/api/remote/host/requests/{id}/{action}", post(remote_request))
        .route("/api/remote/host/devices/{id}", axum::routing::delete(remote_revoke))
        .route("/api/remote/hosts", get(remote_hosts).post(remote_add))
        .route("/api/remote/hosts/{id}", axum::routing::delete(remote_forget))
        .route("/api/remote/nearby", get(remote_nearby))
        .route("/api/r/{host}/{*rest}", axum::routing::any(crate::remote::guest::proxy))
        .route("/api/reach", get(relay_reach))
        .route("/api/wakeups", get(all_wakeups))
        .route(&format!("{g}/wakeups"), get(list_wakeups).post(create_wakeup))
        .route(&format!("{g}/wakeups/{{id}}"), axum::routing::delete(cancel_wakeup))
        .route(&format!("{g}/relay-out"), post(relay_out))
        .route(&format!("{g}/relay"), post(crate::remote::relay::from_device))
        .route("/api/relay/{id}", get(crate::remote::relay::payload))
        .route("/api/relay/{id}/ack", post(crate::remote::relay::ack))
        .route_layer(axum::middleware::from_fn_with_state(app.clone(), thread_open))
}

/// What may still change in a closed thread: what belongs to its whole project, what its members
/// left behind, and the thread itself (opened again, deleted).
const IN_CLOSED: &[&str] = &["closed", "library", "members", "former", "leftovers", "read"];

/// Refuses every change to a closed thread (Store::check_open), whoever asks: an older window or a
/// paired computer may not know that it is closed.
async fn thread_open(
    State(app): AppState,
    route: axum::extract::MatchedPath,
    params: axum::extract::RawPathParams,
    req: axum::extract::Request,
    next: axum::middleware::Next,
) -> Response {
    let key = params.iter().find(|(name, _)| *name == "g").map(|(_, value)| value.to_string());
    if req.method() != axum::http::Method::GET
        && let Some(key) = key
    {
        // (`/api/groups/{g}/closed` → `closed`)
        let part = route.as_str().split('/').nth(4).unwrap_or_default();
        let kept = IN_CLOSED.contains(&part) || (part.is_empty() && req.method() == axum::http::Method::DELETE);
        let refused = {
            let db = app.db();
            // (no such group: the route says so)
            db.find_group(&key).ok().filter(|_| !kept).and_then(|g| db.check_open(g.id).err())
        };
        if let Some(e) = refused {
            return ApiError(e).into_response();
        }
    }
    next.run(req).await
}

pub(super) fn group(app: &App, key: &str) -> anyhow::Result<Group> {
    app.db().find_group(key)
}

#[derive(Deserialize, Default)]
struct EventsQuery {
    relay_refs: Option<String>,
    /// Send the events of threads too, each with its `project`. An older window or a paired
    /// computer that does not ask for them sees the project's main chat as its only one.
    threads: Option<String>,
}

async fn events(
    State(app): AppState,
    Query(query): Query<EventsQuery>,
    remote: Option<axum::Extension<crate::remote::host::Conn>>,
    device: Option<axum::Extension<crate::remote::host::FromDevice>>,
) -> Sse<impl Stream<Item = Result<SseEvent, Infallible>>> {
    let remote = remote.is_some();
    let watching = (!remote).then(|| app.usage.watching());
    let device = device.map(|axum::Extension(d)| d.id);
    // subscribed first: a message held meanwhile comes twice at worst (the guest takes it once)
    let live = live(app.subscribe());
    let held = device.map(|d| crate::remote::relay::held(&app, d)).unwrap_or_default();
    let stream = tokio_stream::iter(held).chain(live).filter_map(move |e| {
        let _ = &watching;
        // a message for a paired guest computer goes out on that computer's stream only
        if let Event::Relay { device: to, .. } = &e
            && device != Some(*to)
        {
            return None;
        }
        // a paired computer sees the groups, not this computer's IM and remote-control settings
        if remote
            && matches!(
                e,
                Event::Im { .. } | Event::RemoteHost { .. } | Event::RemoteHosts { .. } | Event::Relayed { .. } | Event::UsageSettings { .. }
            )
        {
            return None;
        }
        let project_id = match &e {
            Event::Relayed { event, .. } => event["project"].as_i64(),
            _ => e.group_id().and_then(|g| app.parent_project_id(g)),
        };
        if let Some(project_id) = project_id {
            let mut event = serde_json::to_value(&e).ok().filter(|_| yes(&query.threads))?;
            if e.group_id().is_some() {
                event["project"] = json!(project_id);
            }
            return Some(Ok(SseEvent::default().json_data(event).unwrap_or_default()));
        }
        if yes(&query.relay_refs) && let Event::Relay { id, item, .. } = &e {
            let data = serde_json::to_string(&e).ok()?;
            if data.len() + 8 > crate::remote::guest::EVENT_LINE_LIMIT {
                let reference = json!({ "kind": "relay", "id": id, "ref": true, "item": { "to_group": item["to_group"], "from_group": item["from_group"] } });
                return Some(Ok(SseEvent::default().json_data(reference).unwrap_or_default()));
            }
            return Some(Ok(SseEvent::default().data(data)));
        }
        Some(Ok(SseEvent::default().json_data(e).unwrap_or_default()))
    });
    Sse::new(stream).keep_alive(KeepAlive::new().interval(Duration::from_secs(15)))
}

/// The events as they happen. A reader that fell so far behind that events were dropped for it is
/// ended instead of going on without them: the app reconnects and loads everything again.
fn live(rx: tokio::sync::broadcast::Receiver<Event>) -> impl Stream<Item = Event> {
    BroadcastStream::new(rx).map_while(Result::ok)
}

pub(super) fn yes(v: &Option<String>) -> bool {
    matches!(v.as_deref(), Some("1" | "true"))
}

#[derive(Deserialize)]
pub(super) struct ByQuery {
    pub(super) by: Option<String>,
}

#[derive(Deserialize)]
struct GuideQuery {
    member: Option<String>,
}

async fn guide(
    State(app): AppState,
    Path((key, topic)): Path<(String, String)>,
    Query(q): Query<GuideQuery>,
) -> ApiResult<String> {
    let g = group(&app, &key)?;
    let member = match q.member {
        Some(name) => app.member(g.id, &name)?,
        None => app.db().lead(g.id)?,
    };
    let topics: Vec<&str> = prompts::GUIDES.iter().map(|(t, _)| *t).collect();
    if topic == "usage" {
        return Ok(prompts::usage_guide(&crate::engine::usage::file(&app.cfg.home)));
    }
    let scratch = app.scratch_dir(member.id).to_string_lossy().replace('\\', "/");
    prompts::guide(&Vars { member: &member, group: &g, scratch: &scratch }, &topic)
        .ok_or_else(|| anyhow::anyhow!("no guide {topic:?}; topics: {}", topics.join(", ")).into())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A reader that fell behind is ended (the app then reconnects and loads again), not left
    /// going on with events missing.
    #[tokio::test]
    async fn a_reader_that_fell_behind_is_ended() {
        let (tx, rx) = tokio::sync::broadcast::channel(2);
        let mut behind = live(rx);
        for g in 0..5 {
            tx.send(Event::Library { group_id: g }).unwrap();
        }
        assert!(behind.next().await.is_none(), "ended at once, with the sender still there");
        let (tx, rx) = tokio::sync::broadcast::channel(4);
        let mut fine = live(rx);
        tx.send(Event::Library { group_id: 1 }).unwrap();
        assert!(matches!(fine.next().await, Some(Event::Library { group_id: 1 })));
    }
}
