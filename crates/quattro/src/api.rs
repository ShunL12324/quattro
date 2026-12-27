//! HTTP API of the daemon. Handlers parse input, call `App`, return JSON.

use std::convert::Infallible;
use std::sync::Arc;
use std::time::Duration;

use anyhow::Context;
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
use crate::model::{BOSS, Event, Group, Member};
use crate::prompts::{self, Vars};
use crate::store::{CardPatch, MemberConfig, MessageExtra};

type AppState = State<Arc<App>>;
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
/// crate::handover), then this daemon exits and the app starts the new one. Sessions are kept by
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
        "home": crate::leftovers::owner(&app.cfg.home),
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

fn ok<T: serde::Serialize>(v: T) -> ApiResult {
    Ok(Json(serde_json::to_value(v)?))
}

pub const MESSAGE_LIMIT: usize = 2 << 20;

pub(crate) fn message_too_large() -> Response {
    crate::auth::refuse(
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
        .layer(axum::middleware::from_fn_with_state(app.clone(), crate::auth::require))
        .layer(crate::auth::cors())
        .with_state(app)
}

/// Every route, before access control: the local router and the one paired computers reach
/// (crate::remote::host) put their own checks around it.
pub fn routes(app: &Arc<App>) -> Router<Arc<App>> {
    let g = "/api/groups/{g}";
    Router::new()
        .route("/api/health", get(health))
        .route("/api/events", get(events))
        .route("/api/handover", post(handover))
        .route("/api/handover/now", post(crate::handover::now))
        .route("/api/pause", get(crate::pause::show).post(crate::pause::begin).delete(crate::pause::end))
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
        .route(&format!("{g}/kept"), get(crate::kept::again).post(crate::kept::write))
        .route(&format!("{g}/cards/{{id}}/kept"), get(crate::kept::of_card))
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

pub(crate) fn group(app: &App, key: &str) -> anyhow::Result<Group> {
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
        let project = match &e {
            Event::Relayed { event, .. } => event["project"].as_i64(),
            _ => e.group_id().and_then(|g| app.project_of(g)),
        };
        if let Some(project) = project {
            let mut event = serde_json::to_value(&e).ok().filter(|_| yes(&query.threads))?;
            if e.group_id().is_some() {
                event["project"] = json!(project);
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

// ---------------------------------------------------------------- groups

#[derive(Default, Deserialize)]
struct GroupListQuery {
    #[serde(default)]
    unread_limit: i64,
    /// The threads too (EventsQuery::threads).
    threads: Option<String>,
}

/// Groups plus what the rail needs: the newest message id (for unread) and how many
/// messages wait on the boss.
async fn list_groups(State(app): AppState, Query(q): Query<GroupListQuery>) -> ApiResult {
    let db = app.db();
    let mut groups = db.groups()?;
    groups.retain(|g| g.project.is_none() || yes(&q.threads));
    ok(groups.iter().map(|g| in_list(&app, &db, g, q.unread_limit)).collect::<anyhow::Result<Vec<_>>>()?)
}

/// A group or a thread as the lists show it.
fn in_list(app: &App, db: &crate::store::Store, g: &Group, unread_limit: i64) -> anyhow::Result<Value> {
    let mut v = serde_json::to_value(g)?;
    v["last_message_id"] = json!(db.last_shown_message_id(g.id)?);
    if unread_limit > 0 {
        v["unread_ids"] = json!(db.unread_ids(g.id, unread_limit.min(100))?);
    }
    v["conversation_snapshot"] = json!(true);
    with_work(app, db, g, &mut v)?;
    v["waiting"] = json!(db.boss_waiting(g.id)?);
    let members = db.members(g.id)?;
    let named = |status: &str| -> Vec<&str> {
        members.iter().filter(|m| m.status == status).map(|m| m.name.as_str()).collect()
    };
    let at_work = named("working");
    v["working"] = json!(at_work.len());
    v["last_mention_id"] = json!(db.last_boss_mention(g.id)?);
    v["at_work"] = json!(at_work);
    v["failed"] = json!(named("error"));
    v["stopped"] = json!(named("stopped"));
    v["waited_for"] = json!(db.waited_for(g.id)?);
    let last = db.last_said(g.id)?;
    v["last_at"] = json!(last.as_ref().map_or(&g.created_at, |m| &m.created_at));
    let line = db.last_aside(g.id)?.into_iter().chain(last).max_by_key(|m| m.id);
    v["last_line"] =
        json!(line.map(|m| json!({ "who": m.sender, "text": m.text.chars().take(LINE).collect::<String>() })));
    Ok(v)
}

/// How a thread stands (`work`), and on a project which of its chats change the same files (`shares`).
fn with_work(app: &App, db: &crate::store::Store, g: &Group, v: &mut Value) -> anyhow::Result<()> {
    if let Some(w) = db.work(g)? {
        v["work"] = serde_json::to_value(w)?;
    }
    if g.project.is_none() {
        v["shares"] = serde_json::to_value(app.shares(db, g.id)?)?;
    }
    Ok(())
}

/// How much of the last thing said the lists carry.
const LINE: usize = 200;

#[derive(Deserialize)]
struct NewGroup {
    name: String,
    cwd: String,
    #[serde(default)]
    lead: MemberConfig,
}

async fn create_group(State(app): AppState, Json(b): Json<NewGroup>) -> ApiResult {
    ok(app.create_group(&b.name, &b.cwd, b.lead)?)
}

#[derive(Default, Deserialize)]
struct GroupQuery {
    #[serde(default)]
    conversation: bool,
    /// With the asides, as in `Page`.
    #[serde(default)]
    asides: bool,
    /// Done cards without their bodies (`Card::body_left_out`).
    #[serde(default)]
    light: bool,
}

#[derive(serde::Serialize)]
struct GroupDetail {
    group: Value,
    members: Vec<Member>,
    cards: Vec<crate::model::Card>,
    #[serde(skip_serializing_if = "Option::is_none")]
    messages: Option<Vec<crate::model::Message>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    asks: Option<Vec<crate::model::Message>>,
}

/// A conversation opens from one coherent read. Serialize its owned rows after releasing the database.
async fn show_group(
    State(app): AppState,
    Path(key): Path<String>,
    Query(q): Query<GroupQuery>,
) -> ApiResult<Json<GroupDetail>> {
    let db = app.db();
    let group = db.find_group(&key)?;
    let id = group.id;
    // each with the tokens of its finished turns and its last turn (App::with_tokens), from this same read
    let mut members = db.members(id)?;
    for m in &mut members {
        m.tokens_total = db.member_tokens_done(m.id)?;
        m.last_turn_at = db.member_last_turn(m.id)?;
    }
    let mut shown = serde_json::to_value(&group)?;
    with_work(&app, &db, &group, &mut shown)?;
    Ok(Json(GroupDetail {
        group: shown,
        members,
        cards: if q.light { db.cards_light(id)? } else { db.cards(id)? },
        messages: match (q.conversation, q.asides) {
            (true, true) => Some(db.messages_and_asides(id, 0, None, 200)?),
            (true, false) => Some(db.messages(id, 0, None, 200)?),
            _ => None,
        },
        asks: if q.conversation { Some(db.open_asks(id)?) } else { None },
    }))
}

#[derive(Deserialize)]
struct GroupPatch {
    name: Option<String>,
    cwd: Option<String>,
    chain_budget: Option<i64>,
    /// The IM channel to put the group on (`null`: none); absent: unchanged.
    #[serde(default, deserialize_with = "present")]
    im_channel: Option<Option<String>>,
    /// A thread's title, given by the boss or its lead.
    title: Option<String>,
    by: Option<String>,
}

/// A field that is there, even as `null` (`Some(None)`), apart from one that is absent (`None`).
fn present<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<Option<String>>, D::Error> {
    Option::<String>::deserialize(d).map(Some)
}

async fn update_group(State(app): AppState, Path(key): Path<String>, Json(b): Json<GroupPatch>) -> ApiResult {
    let g = group(&app, &key)?;
    if let Some(title) = b.title {
        return ok(app.title_thread(g.id, b.by.as_deref().unwrap_or(BOSS), &title)?);
    }
    let mut g = app.update_group(g.id, b.name.as_deref(), b.cwd.as_deref(), b.chain_budget)?;
    if let Some(channel) = b.im_channel {
        g = crate::im::bind(&app, g.id, channel.as_deref().filter(|c| !c.is_empty()))?;
    }
    ok(g)
}

/// A project's threads, without main (the project itself); asked in a thread: the same.
async fn list_threads(State(app): AppState, Path(key): Path<String>, Query(q): Query<GroupListQuery>) -> ApiResult {
    let db = app.db();
    let g = db.find_group(&key)?;
    let threads = db.threads(g.project.unwrap_or(g.id))?;
    ok(threads.iter().map(|g| in_list(&app, &db, g, q.unread_limit)).collect::<anyhow::Result<Vec<_>>>()?)
}

/// Who is where in a project: the members of main and of each open thread, with what they do and when
/// they last worked there; asked in a thread: the same.
async fn office(State(app): AppState, Path(key): Path<String>) -> ApiResult {
    let db = app.db();
    let g = db.find_group(&key)?;
    ok(db.office(g.project.unwrap_or(g.id))?)
}

#[derive(Deserialize)]
struct NewThread {
    /// The lead opens it in its own words (App::open_thread): `goal`, `owner`, `after`, `cards`.
    by: Option<String>,
    #[serde(flatten)]
    to: crate::work::To,
    from: Option<ForkFrom>,
    /// The boss's first message in it.
    #[serde(flatten)]
    first: NewMessage,
}

/// Splits the thread off from another chat of the project (App::begin_thread).
#[derive(Deserialize)]
struct ForkFrom {
    thread: i64,
    message: Option<i64>,
}

async fn begin_thread(
    State(app): AppState,
    Path(key): Path<String>,
    device: Option<axum::Extension<crate::remote::host::FromDevice>>,
    Json(mut b): Json<NewThread>,
) -> ApiResult {
    let g = group(&app, &key)?;
    if let Some(by) = b.by.as_deref().filter(|by| *by != BOSS) {
        return ok(json!({ "group": app.open_thread(g.id, by, &b.to)?, "message": null }));
    }
    b.first.sent_from(&app, device);
    let from = b.from.as_ref().map(|f| (f.thread, f.message));
    let (group, message) = app.begin_thread(g.id, &b.to.title, from, &b.first.text, &b.first.extra)?;
    ok(json!({ "group": group, "message": message }))
}

/// The threads opened in the same turn as this one, as its owner is told of them.
async fn opened_with(State(app): AppState, Path(key): Path<String>) -> ApiResult {
    let g = group(&app, &key)?;
    ok(app.db().opened_with(&g)?)
}

#[derive(Deserialize)]
struct WorkPatch {
    by: Option<String>,
    goal: Option<String>,
    owner: Option<String>,
    after: Option<Vec<i64>>,
}

/// What a thread is for, who answers for it, what it waits on (App::update_work).
async fn update_work(State(app): AppState, Path(key): Path<String>, Json(b): Json<WorkPatch>) -> ApiResult {
    let g = group(&app, &key)?;
    let by = b.by.as_deref().unwrap_or(BOSS);
    ok(app.update_work(g.id, by, b.goal.as_deref(), b.owner.as_deref(), b.after.as_deref())?)
}

#[derive(Deserialize)]
struct Move {
    by: Option<String>,
    #[serde(flatten)]
    to: crate::work::To,
}

/// Moves a message of the boss's to another thread, or into a new one (App::move_message).
async fn move_message(State(app): AppState, Path((key, id)): Path<(String, i64)>, Json(b): Json<Move>) -> ApiResult {
    let g = group(&app, &key)?;
    let by = b.by.as_deref().unwrap_or(BOSS);
    let (group, message) = app.move_message(g.id, id, by, &b.to)?;
    // (it is moved, whatever becomes of the line to the boss)
    let told = by != BOSS && crate::im::passed_on(&app, &group, &message, b.to.thread.is_none()).await.unwrap_or(false);
    ok(json!({ "group": group, "message": message, "told": told }))
}

#[derive(Deserialize)]
struct Where {
    by: String,
    threads: Vec<i64>,
    #[serde(flatten)]
    new: crate::work::To,
}

/// The lead cannot tell where a message belongs (App::ask_where); the boss: here.
async fn ask_where(State(app): AppState, Path((key, id)): Path<(String, i64)>, Json(b): Json<Where>) -> ApiResult {
    let g = group(&app, &key)?;
    ok(app.ask_where(g.id, id, &b.by, &b.threads, &b.new)?)
}

async fn stay_here(State(app): AppState, Path((key, id)): Path<(String, i64)>) -> ApiResult {
    let g = group(&app, &key)?;
    ok(app.stay_here(g.id, id)?)
}

async fn undo_move(State(app): AppState, Path((key, id)): Path<(String, i64)>) -> ApiResult {
    let g = group(&app, &key)?;
    ok(app.undo_move(g.id, id)?)
}

#[derive(Deserialize)]
struct Closed {
    by: Option<String>,
    closed: bool,
    #[serde(default)]
    result: String,
    #[serde(default)]
    force: bool,
}

/// Closes a thread or opens it again (App::close_thread).
async fn close_thread(State(app): AppState, Path(key): Path<String>, Json(b): Json<Closed>) -> ApiResult {
    let g = group(&app, &key)?;
    let by = b.by.unwrap_or(BOSS.into());
    if !b.closed {
        return ok(app.reopen_thread(g.id, &by)?);
    }
    let close = move || crate::facts::close_thread(&app, &g, &by, &b.result, b.force);
    ok(tokio::task::spawn_blocking(close).await??)
}

async fn delete_group(State(app): AppState, Path(key): Path<String>) -> ApiResult {
    let g = group(&app, &key)?;
    app.delete_group(g.id)?;
    ok(json!({ "ok": true }))
}

// ---------------------------------------------------------------- messages

#[derive(Deserialize)]
struct Page {
    #[serde(default)]
    after: i64,
    before: Option<i64>,
    limit: Option<i64>,
    /// With what members said while they worked, between the messages (`limit` counts messages only).
    #[serde(default)]
    asides: bool,
    /// Only messages that may name this card (`#card-N` or `#N`; the app checks the exact form).
    card: Option<i64>,
    /// A search: only chat messages whose text or sender has these words (newest `limit`).
    q: Option<String>,
    /// A search: only chat messages sent by exactly this name (with `q`, both must hold).
    sender: Option<String>,
}

async fn list_messages(State(app): AppState, Path(key): Path<String>, Query(q): Query<Page>) -> ApiResult {
    let g = group(&app, &key)?;
    let limit = q.limit.unwrap_or(200).clamp(1, 1000);
    let words = q.q.as_deref().map(str::trim).filter(|w| !w.is_empty());
    let sender = q.sender.as_deref().map(str::trim).filter(|s| !s.is_empty());
    if words.is_some() || sender.is_some() {
        return ok(app.db().messages_matching(g.id, words, sender, q.before, limit)?);
    }
    match q.card {
        Some(card) => ok(app.db().messages_naming(g.id, card, q.before, limit)?),
        None if q.asides => ok(app.db().messages_and_asides(g.id, q.after, q.before, limit)?),
        None => ok(app.db().messages(g.id, q.after, q.before, limit)?),
    }
}

#[derive(Deserialize)]
struct EnginesQuery {
    refresh: Option<String>,
}

/// Which engines this machine can run (an engine not installed is marked, not probed again);
/// `refresh` probes them all first (Settings → 重新检查).
async fn engines(Query(q): Query<EnginesQuery>) -> ApiResult {
    if yes(&q.refresh) {
        crate::engine::catalog::reprobe_all().await;
    }
    ok(crate::engine::catalog::status())
}

#[derive(Deserialize)]
struct QuotaQuery {
    refresh: Option<String>,
}

/// The engines' usage allowances as last reported; `refresh` asks the engines first (crate::quota).
async fn quota(State(app): AppState, Query(q): Query<QuotaQuery>) -> ApiResult {
    if yes(&q.refresh) {
        crate::quota::refresh(&app).await;
    }
    ok(app.quota.list())
}

/// The settings file as it stands, and how to write a usage script (crate::usage). Nothing here
/// changes the file or names a script to run.
async fn usage(State(app): AppState) -> ApiResult {
    crate::usage::reread(&app);
    let mut v = crate::usage::show(&app);
    v["guide"] = json!(prompts::usage_guide(&crate::usage::file(&app.cfg.home)));
    ok(v)
}

/// Runs the engine's script now: its usage, with what went wrong if it did.
async fn usage_check(State(app): AppState, Path(engine): Path<String>) -> ApiResult {
    known_engine(&engine)?;
    ok(crate::usage::check(&app, &engine).await?)
}

/// Decisions still waiting on the boss (independent of how much chat the client has loaded).
async fn list_asks(State(app): AppState, Path(key): Path<String>) -> ApiResult {
    let g = group(&app, &key)?;
    ok(app.db().open_asks(g.id)?)
}

#[derive(Deserialize)]
struct ChangesQuery {
    #[serde(default)]
    fresh: bool,
}

/// Every repository under the group's directory with its uncommitted files, unmerged worktree
/// commits and recent commits (read-only; git runs off the async runtime).
async fn group_changes(State(app): AppState, Path(key): Path<String>, Query(q): Query<ChangesQuery>) -> ApiResult {
    let g = group(&app, &key)?;
    let dir = std::path::PathBuf::from(&g.cwd);
    let main = app.main_of(g.id);
    let crate::changes::Snapshot { changes, stale, partial } = app.changes.get(main, dir, q.fresh).await?;
    let (roots, hidden) = app.placed(main, g.id, &changes)?;
    // (`placed`: the roots say whose they are; an older daemon does not)
    Ok(Json(json!({
        "roots": roots, "roots_hidden": hidden, "placed": true, "stale": stale, "partial": partial,
    })))
}

#[derive(Deserialize)]
struct DiffQuery {
    root: String,
    /// working · ahead · a commit sha
    what: String,
    file: Option<String>,
}

async fn group_diff(State(app): AppState, Path(key): Path<String>, Query(q): Query<DiffQuery>) -> ApiResult {
    let g = group(&app, &key)?;
    let dir = std::path::PathBuf::from(&g.cwd);
    let diff =
        tokio::task::spawn_blocking(move || crate::changes::diff(&dir, &q.root, &q.what, q.file.as_deref())).await??;
    ok(json!(diff))
}

#[derive(Deserialize)]
struct GraphQuery {
    root: Option<String>,
    limit: Option<usize>,
    before: Option<String>,
}

async fn group_graph(State(app): AppState, Path(key): Path<String>, Query(q): Query<GraphQuery>) -> ApiResult {
    let g = group(&app, &key)?;
    let dir = std::path::PathBuf::from(&g.cwd);
    let (card_owners, members) = {
        // (the repository is the project's: its branches come from the cards of all its threads)
        let main = app.main_of(g.id);
        let db = app.db();
        let mut card_owners = std::collections::HashMap::new();
        for chat in std::iter::once(main).chain(db.threads(main)?.into_iter().map(|t| t.id)) {
            card_owners.extend(db.cards_light(chat)?.into_iter().filter_map(|c| c.assignee.map(|who| (c.id, who))));
        }
        let members: std::collections::HashSet<String> = db.members(g.id)?.into_iter().map(|m| m.name).collect();
        (card_owners, members)
    };
    let out = tokio::task::spawn_blocking(move || {
        crate::changes::graph(&dir, q.root.as_deref(), q.limit, q.before.as_deref(), &card_owners, &members)
    })
    .await??;
    ok(out)
}

#[derive(Deserialize)]
struct PathQuery {
    #[serde(default)]
    path: String,
    /// `/file`: `raw=1` sends the file's bytes, as they are (to download or open), instead of a
    /// text preview
    #[serde(default)]
    raw: Option<String>,
}

/// One folder of the group's directory (the side panel's file tree opens one level at a time).
async fn group_tree(State(app): AppState, Path(key): Path<String>, Query(q): Query<PathQuery>) -> ApiResult {
    let g = group(&app, &key)?;
    let dir = std::path::PathBuf::from(&g.cwd);
    ok(tokio::task::spawn_blocking(move || crate::files::list(&dir, &q.path)).await??)
}

/// A file of the group's directory: for preview (`text: null` when it is too large or not text),
/// or with `raw=1` its bytes (crate::served).
async fn group_file(
    State(app): AppState,
    Path(key): Path<String>,
    Query(q): Query<PathQuery>,
    headers: axum::http::HeaderMap,
) -> Result<Response, ApiError> {
    let g = group(&app, &key)?;
    let dir = std::path::PathBuf::from(&g.cwd);
    if matches!(q.raw.as_deref(), Some("1" | "true")) {
        let path = tokio::task::spawn_blocking(move || crate::files::inside(&dir, &q.path)).await??;
        return Ok(crate::served::file(&path, &headers).await?);
    }
    Ok(ok(tokio::task::spawn_blocking(move || crate::files::read(&dir, &q.path)).await??)?.into_response())
}

// ---------------------------------------------------------------- library

#[derive(Deserialize)]
struct LibraryQuery {
    #[serde(default)]
    name: String,
    /// Who asks or changes it (a member, or the boss when left out)
    by: Option<String>,
    /// `/library/doc`: `raw=1` sends the file's bytes as stored
    raw: Option<String>,
    /// A write: `add` (new name only), `update` (existing only) or `put` (either; the default)
    #[serde(default)]
    mode: String,
    /// A write: the Markdown document's one-line summary (kept when left out)
    summary: Option<String>,
    /// A write: `keep=1` keeps the body (a new summary only); the request body is ignored
    keep: Option<String>,
    /// A restore: the version's id (`/library/versions`)
    #[serde(default)]
    version: String,
    /// A search: the words
    #[serde(default)]
    q: String,
}

fn yes(v: &Option<String>) -> bool {
    matches!(v.as_deref(), Some("1" | "true"))
}

/// The library's documents, one entry each. A member listing it has looked (its next wake-up lists
/// what changed after this).
async fn library_index(State(app): AppState, Path(key): Path<String>, Query(q): Query<LibraryQuery>) -> ApiResult {
    let g = group(&app, &key)?;
    let app_for_index = Arc::clone(&app);
    let (before, docs) = tokio::task::spawn_blocking(move || app_for_index.library_index_snapshot(g.id)).await??;
    // (the lookup's lock ends before library_looked_at takes it again)
    let member = q.by.as_deref().filter(|b| *b != BOSS).and_then(|by| app.db().member_by_name(g.id, by).ok());
    if let Some(m) = member {
        app.library_looked_at(m.id, crate::app::library_cursor(&docs, before));
    }
    ok(docs)
}

/// A document with its body (`text: null` when not text or too large), or with `raw=1` its bytes.
async fn library_doc(
    State(app): AppState,
    Path(key): Path<String>,
    Query(q): Query<LibraryQuery>,
    headers: axum::http::HeaderMap,
) -> Result<Response, ApiError> {
    let g = group(&app, &key)?;
    let root = app.library_dir(g.id);
    if yes(&q.raw) {
        let path = crate::library::path(&root, &q.name)?;
        return Ok(crate::served::file(&path, &headers).await?);
    }
    Ok(ok(tokio::task::spawn_blocking(move || crate::library::read(&root, &q.name)).await??)?.into_response())
}

/// Writes a document: the request body is the file (for Markdown, the text below its header).
async fn library_write(
    State(app): AppState,
    Path(key): Path<String>,
    Query(q): Query<LibraryQuery>,
    body: axum::body::Body,
) -> ApiResult {
    let g = group(&app, &key)?;
    use axum::body::HttpBody;
    if body.size_hint().lower() > crate::library::MAX_WRITE {
        discard_rejected_body(body.into_data_stream()).await;
        return Err(crate::library::too_large().into());
    }
    let mode = crate::library::Mode::parse(&q.mode)?;
    let by = q.by.unwrap_or_else(|| BOSS.into());
    app.check_writer(g.id, &by)?;
    crate::library::normalize(&q.name)?;
    let body = if yes(&q.keep) {
        None
    } else {
        Some(stage_body(&app.library_dir(g.id), body, Some(crate::library::MAX_WRITE)).await?.0)
    };
    let doc =
        tokio::task::spawn_blocking(move || app.library_write(g.id, &q.name, body, q.summary.as_deref(), &by, mode))
            .await??;
    ok(doc)
}

async fn library_remove(State(app): AppState, Path(key): Path<String>, Query(q): Query<LibraryQuery>) -> ApiResult {
    let g = group(&app, &key)?;
    let by = q.by.unwrap_or_else(|| BOSS.into());
    ok(tokio::task::spawn_blocking(move || app.library_remove(g.id, &q.name, &by)).await??)
}

async fn library_batch(
    State(app): AppState,
    Path(key): Path<String>,
    Query(q): Query<ByQuery>,
    Json(batch): Json<crate::library::batch::Batch>,
) -> ApiResult {
    let g = group(&app, &key)?;
    let by = q.by.unwrap_or_else(|| BOSS.into());
    let undo = tokio::task::spawn_blocking(move || app.library_batch(g.id, &by, batch)).await??;
    ok(json!({ "undo": undo }))
}

async fn library_versions(State(app): AppState, Path(key): Path<String>, Query(q): Query<LibraryQuery>) -> ApiResult {
    let g = group(&app, &key)?;
    let root = app.library_dir(g.id);
    ok(tokio::task::spawn_blocking(move || crate::library::versions(&root, &q.name)).await??)
}

async fn library_restore(State(app): AppState, Path(key): Path<String>, Query(q): Query<LibraryQuery>) -> ApiResult {
    let g = group(&app, &key)?;
    let by = q.by.unwrap_or_else(|| BOSS.into());
    ok(tokio::task::spawn_blocking(move || app.library_restore(g.id, &q.name, &q.version, &by)).await??)
}

async fn library_search(State(app): AppState, Path(key): Path<String>, Query(q): Query<LibraryQuery>) -> ApiResult {
    let g = group(&app, &key)?;
    let root = app.library_dir(g.id);
    ok(tokio::task::spawn_blocking(move || crate::library::search(&root, &q.q)).await??)
}

// ---------------------------------------------------------------- leftovers

#[derive(Deserialize)]
struct LeftoverQuery {
    member: Option<String>,
}

/// What the members (or one) left behind: processes running here, registered items, temp files.
async fn list_leftovers(State(app): AppState, Path(key): Path<String>, Query(q): Query<LeftoverQuery>) -> ApiResult {
    let g = group(&app, &key)?;
    ok(tokio::task::spawn_blocking(move || app.leftovers(g.id, q.member.as_deref())).await??)
}

#[derive(Deserialize)]
struct NewLeftover {
    by: Option<String>,
    what: String,
    #[serde(default, rename = "where")]
    place: String,
    #[serde(default)]
    undo: String,
    card: Option<i64>,
}

async fn add_leftover(State(app): AppState, Path(key): Path<String>, Json(b): Json<NewLeftover>) -> ApiResult {
    let g = group(&app, &key)?;
    let by = b.by.unwrap_or_else(|| BOSS.into());
    ok(app.add_leftover(g.id, &by, &b.what, &b.place, &b.undo, b.card)?)
}

#[derive(Deserialize, Default)]
struct LeftoverAct {
    by: Option<String>,
    #[serde(default)]
    why: String,
}

/// `keep`, `clear` or `stop` a leftover (`ID`, or `pPID` for a process).
async fn leftover_action(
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

#[derive(Deserialize)]
struct NewMessage {
    sender: Option<String>,
    #[serde(default)]
    text: String,
    #[serde(flatten)]
    extra: MessageExtra,
    /// From a paired computer: the boss wrote it on that computer's IM channel (crate::im::remote) …
    #[serde(default)]
    via: Option<String>,
    /// … as a voice message.
    #[serde(default)]
    voice: bool,
    /// … and what its lead has to know to place it (crate::im::threads::facts).
    #[serde(default)]
    about: Option<Value>,
}

impl NewMessage {
    /// The boss on a paired computer: members are told (prompts::format_message, the wake-up).
    fn sent_from(&mut self, app: &Arc<App>, device: Option<axum::Extension<crate::remote::host::FromDevice>>) {
        let Some(axum::Extension(d)) = device else { return };
        self.extra.remote = true;
        // written on that computer's IM channel: its lead pushes back there (crate::im::remote)
        let mut meta = json!({ "device": d.name });
        if let Some(via) = self.via.as_deref().filter(|v| crate::im::known(app, v)) {
            meta["via"] = json!(via);
            meta["device_id"] = json!(d.id);
            if self.voice {
                meta["voice"] = json!(true);
            }
            if let Some(about) = self.about.take().filter(Value::is_object) {
                meta["im_facts"] = about;
            }
        }
        self.extra.meta = Some(meta);
    }
}

async fn post_message(
    State(app): AppState,
    Path(key): Path<String>,
    device: Option<axum::Extension<crate::remote::host::FromDevice>>,
    Json(mut b): Json<NewMessage>,
) -> ApiResult {
    let g = group(&app, &key)?;
    b.sent_from(&app, device);
    let m = {
        // (a step handed in: git is asked about it)
        let (app, g, extra) = (app.clone(), g.clone(), b.extra.clone());
        let (sender, text) = (b.sender.clone().unwrap_or(BOSS.into()), std::mem::take(&mut b.text));
        match extra.step {
            None => app.post(g.id, &sender, &text, &extra)?,
            Some(_) => {
                tokio::task::spawn_blocking(move || crate::facts::post(&app, &g, &sender, &text, &extra)).await??
            }
        }
    };
    let mut out = serde_json::to_value(&m)?;
    let (now, later) = app.db().wakes_whom(m.id)?;
    out["wakes"] = json!(now);
    out["later"] = json!(later);
    out["could_ask"] = json!(app.could_ask(&g, &m)?);
    // (a task handed in: what of it is not ticked, for who sent it)
    let step = m.meta.as_ref().map(|v| &v["step"]).filter(|s| s["kind"] == "finished");
    if let Some(id) = step.and_then(|s| s["card"].as_i64()) {
        let points = app.db().card(g.id, id)?.checkpoints;
        let numbered = crate::outcome::numbered(&points).into_iter().zip(&points);
        out["not_ticked"] = json!(numbered.filter(|(_, p)| !p.done).map(|(line, _)| line).collect::<Vec<_>>());
    }
    // the lead's --im: pushed to the boss now (or held until the boss writes on the channel again)
    if b.extra.im {
        out["pushed"] = serde_json::to_value(crate::im::push(&app, g.id, &m).await?)?;
    } else if m.sender != BOSS
        && m.mentions.iter().all(|n| n == BOSS)
        && app.db().members(g.id)?.iter().any(|x| x.name == m.sender && x.is_lead)
        && crate::im::boss_away(&app, &g)
    {
        // the lead spoke to no member while the boss is away on IM: most likely meant for the boss
        out["im_hint"] = json!(true);
    }
    Ok(Json(out))
}

// ---------------------------------------------------------------- IM channels

async fn im_status(State(app): AppState) -> ApiResult {
    ok(crate::im::status(&app)?)
}

/// Begins logging in to a channel: the QR code and the steps arrive as `Event::Im`.
async fn im_login(State(app): AppState, Path(id): Path<String>) -> ApiResult {
    crate::im::begin_login(&app, &id)?;
    ok(json!({ "ok": true }))
}

#[derive(Deserialize)]
struct ImCode {
    code: String,
}

async fn im_code(State(app): AppState, Path(id): Path<String>, Json(b): Json<ImCode>) -> ApiResult {
    crate::im::submit_code(&app, &id, &b.code)?;
    ok(json!({ "ok": true }))
}

async fn im_cancel(State(app): AppState, Path(id): Path<String>) -> ApiResult {
    crate::im::cancel_login(&app, &id);
    ok(json!({ "ok": true }))
}

async fn im_logout(State(app): AppState, Path(id): Path<String>) -> ApiResult {
    crate::im::logout(&app, &id)?;
    ok(json!({ "ok": true }))
}

#[derive(Deserialize)]
struct ImPatch {
    /// The language the channel speaks in (the app's).
    lang: Option<String>,
}

async fn im_patch(State(app): AppState, Path(id): Path<String>, Json(b): Json<ImPatch>) -> ApiResult {
    if let Some(l) = b.lang {
        crate::im::set_lang(&app, &id, &l)?;
    }
    ok(json!({ "ok": true }))
}

#[derive(Deserialize)]
struct Upload {
    name: String,
}

/// Saves an attachment under `<cwd>/.quattro/attachments/` and returns its absolute path;
/// members read it from there like any other file.
async fn upload_attachment(
    State(app): AppState,
    Path(key): Path<String>,
    Query(q): Query<Upload>,
    body: axum::body::Body,
) -> ApiResult {
    let g = group(&app, &key)?;
    let dir = crate::attachments::dir(std::path::Path::new(&g.cwd));
    let (path, size) = save_upload(&dir, &q.name, body).await?;
    ok(json!({ "path": path.to_string_lossy().replace('\\', "/"), "size": size }))
}

pub(crate) async fn save_upload(
    dir: &std::path::Path,
    name: &str,
    body: axum::body::Body,
) -> anyhow::Result<(std::path::PathBuf, u64)> {
    let (mut temp, size) = stage_body(dir, body, None).await?;
    loop {
        let path = dir.join(crate::attachments::stored_name(name));
        match temp.persist_noclobber(&path) {
            Ok(()) => return Ok((path, size)),
            Err(e) if e.error.kind() == std::io::ErrorKind::AlreadyExists => {
                temp = e.path;
                tokio::time::sleep(Duration::from_millis(1)).await;
            }
            Err(e) => return Err(e.error).context("publishing attachment"),
        }
    }
}

// Finish a rejected HTTP/1 upload so closing a connection with unread bytes does not
// reset it before the client receives the error. Bound the wait for an unfinished sender.
pub(crate) async fn discard_rejected_body(mut stream: axum::body::BodyDataStream) {
    let _ =
        tokio::time::timeout(Duration::from_secs(5), async { while let Some(Ok(_)) = stream.next().await {} }).await;
}

async fn stage_body(
    dir: &std::path::Path,
    body: axum::body::Body,
    limit: Option<u64>,
) -> anyhow::Result<(tempfile::TempPath, u64)> {
    use tokio::io::{AsyncWriteExt, BufWriter};

    tokio::fs::create_dir_all(dir).await?;
    // The temporary path removes an unfinished upload on error or cancellation.
    let (file, temp) = tempfile::NamedTempFile::new_in(dir)?.into_parts();
    let mut file = BufWriter::with_capacity(256 * 1024, tokio::fs::File::from_std(file));
    let mut stream = body.into_data_stream();
    let mut size = 0;
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.context("receiving file")?;
        size += chunk.len() as u64;
        if limit.is_some_and(|n| size > n) {
            drop(file);
            drop(temp);
            discard_rejected_body(stream).await;
            return Err(crate::library::too_large());
        }
        file.write_all(&chunk).await.context("saving file")?;
    }
    file.flush().await.context("saving file")?;
    drop(file);
    Ok((temp, size))
}

#[derive(Deserialize)]
struct AttachmentQuery {
    /// A stored name (`attachment:<name>` in a message) …
    name: Option<String>,
    /// … or the absolute path of an uploaded file (a message's attachment list).
    path: Option<String>,
}

/// An attachment's bytes, for previews and for opening it (only files in the group's attachments
/// folder, where uploads from the boss and the members are kept).
async fn attachment(
    State(app): AppState,
    Path(key): Path<String>,
    Query(q): Query<AttachmentQuery>,
    headers: axum::http::HeaderMap,
) -> Result<Response, ApiError> {
    let g = group(&app, &key)?;
    let cwd = std::path::Path::new(&g.cwd);
    let path = match (q.name, q.path) {
        (Some(name), _) => crate::attachments::named(cwd, &name)?,
        (None, Some(path)) => {
            crate::attachments::not_network(&path)?;
            let dir = crate::attachments::dir(cwd).canonicalize()?;
            let path = std::path::Path::new(&path).canonicalize().context("no such attachment")?;
            if !path.starts_with(&dir) {
                return Err(anyhow::anyhow!("not an attachment of this project").into());
            }
            path
        }
        (None, None) => return Err(anyhow::anyhow!("name or path").into()),
    };
    Ok(crate::served::file(&path, &headers).await?)
}

#[derive(Deserialize)]
struct ModelsQuery {
    #[serde(default)]
    refresh: bool,
}

/// Models and reasoning efforts an engine offers, as its own CLI reports them (cached).
async fn engine_models(Path(engine): Path<String>, Query(q): Query<ModelsQuery>) -> ApiResult {
    ok(crate::engine::catalog::list(&engine, q.refresh).await?)
}

/// An engine's launch setting (a secret's value left out) and the command it gives now
/// (crate::engine::launch).
async fn engine_launch(State(app): AppState, Path(engine): Path<String>) -> ApiResult {
    let engine = known_engine(&engine)?;
    ok(crate::engine::launch::show(&app, engine).await)
}

/// Changes an engine's launch setting once `<executable> --version` answers with it.
async fn engine_launch_change(
    State(app): AppState,
    Path(engine): Path<String>,
    Json(change): Json<crate::engine::launch::Change>,
) -> ApiResult {
    let engine = known_engine(&engine)?;
    ok(crate::engine::launch::change(&app, engine, change).await?)
}

/// The command an unsaved setting would give (the app follows the fields as they are typed).
async fn engine_launch_preview(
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

#[derive(Deserialize)]
struct ReadReq {
    member: String,
    limit: Option<i64>,
}

async fn read_unseen(State(app): AppState, Path(key): Path<String>, Json(b): Json<ReadReq>) -> ApiResult {
    let g = group(&app, &key)?;
    let m = app.member(g.id, &b.member)?;
    let (messages, omitted) = app.read_unseen(m.id, b.limit.unwrap_or(50).clamp(1, 500))?;
    ok(json!({ "messages": messages, "omitted": omitted }))
}

// ---------------------------------------------------------------- members

async fn list_members(State(app): AppState, Path(key): Path<String>) -> ApiResult {
    let g = group(&app, &key)?;
    let members = app.db().members(g.id)?;
    ok(app.members_with_usage(members)?)
}

async fn show_member(State(app): AppState, Path((key, name)): Path<(String, String)>) -> ApiResult {
    let g = group(&app, &key)?;
    let m = app.member(g.id, &name)?;
    ok(app.members_with_usage(vec![m])?.pop())
}

#[derive(Deserialize)]
struct Recruit {
    by: Option<String>,
    /// None: a free one is picked.
    #[serde(default)]
    name: String,
    #[serde(flatten)]
    cfg: MemberConfig,
}

#[derive(Deserialize)]
struct NamesQuery {
    #[serde(default)]
    like: String,
    except: Option<String>,
}

/// Free names for a member, and what speaks against the one being typed (crate::names).
async fn names(State(app): AppState, Path(key): Path<String>, Query(q): Query<NamesQuery>) -> ApiResult {
    let g = group(&app, &key)?;
    ok(app.names(g.id, &q.like, q.except.as_deref())?)
}

async fn recruit(State(app): AppState, Path(key): Path<String>, Json(b): Json<Recruit>) -> ApiResult {
    let g = group(&app, &key)?;
    ok(app.recruit(g.id, b.by.as_deref().unwrap_or(BOSS), &b.name, b.cfg)?)
}

async fn configure(
    State(app): AppState,
    Path((key, name)): Path<(String, String)>,
    Json(b): Json<Configure>,
) -> ApiResult {
    let g = group(&app, &key)?;
    ok(app.edit_member(g.id, b.by.as_deref().unwrap_or(BOSS), &name, b.name.as_deref(), b.cfg)?)
}

#[derive(Deserialize)]
struct Configure {
    by: Option<String>,
    /// Another name for the member.
    name: Option<String>,
    #[serde(flatten)]
    cfg: MemberConfig,
}

#[derive(Deserialize)]
struct By {
    by: Option<String>,
}

/// Dismissed members, the most recently dismissed first.
async fn list_former(State(app): AppState, Path(key): Path<String>) -> ApiResult {
    let g = group(&app, &key)?;
    ok(app.former(g.id)?)
}

/// Brings a dismissed member back (lead or boss).
async fn rejoin(State(app): AppState, Path((key, id)): Path<(String, i64)>, Json(b): Json<By>) -> ApiResult {
    let g = group(&app, &key)?;
    ok(app.rejoin(g.id, b.by.as_deref().unwrap_or(BOSS), id).await?)
}

async fn dismiss(State(app): AppState, Path((key, name)): Path<(String, String)>, Query(q): Query<By>) -> ApiResult {
    let g = group(&app, &key)?;
    app.dismiss(g.id, q.by.as_deref().unwrap_or(BOSS), &name)?;
    ok(json!({ "ok": true }))
}

async fn member_action(State(app): AppState, Path((key, name, action)): Path<(String, String, String)>) -> ApiResult {
    let g = group(&app, &key)?;
    let m: Member = match action.as_str() {
        "stop" => {
            let m = app.member(g.id, &name)?;
            app.stop(m.id);
            m
        }
        "retry" => app.retry(g.id, &name)?,
        "reset" => app.reset_session(g.id, &name)?,
        other => return Err(anyhow::anyhow!("unknown action {other:?} (stop, retry, reset)").into()),
    };
    ok(m)
}

#[derive(Deserialize)]
struct Reload {
    by: String,
    /// The member to reload (the lead's call); none: `by` itself.
    member: Option<String>,
}

/// A member's engine reloads its setup (MCP servers, skills) when its next turn starts (App::reload).
async fn reload(State(app): AppState, Path(key): Path<String>, Json(b): Json<Reload>) -> ApiResult {
    let g = group(&app, &key)?;
    ok(app.reload(g.id, &b.by, b.member.as_deref())?)
}

// ---------------------------------------------------------------- cards

async fn list_cards(State(app): AppState, Path(key): Path<String>, Query(q): Query<GroupQuery>) -> ApiResult {
    let g = group(&app, &key)?;
    let cards = { if q.light { app.db().cards_light(g.id)? } else { app.db().cards(g.id)? } };
    ok(cards)
}

#[derive(Deserialize)]
struct MergeCard {
    by: String,
    branch: Option<String>,
}

async fn merge_card(State(app): AppState, Path((key, id)): Path<(String, i64)>, Json(b): Json<MergeCard>) -> ApiResult {
    let g = group(&app, &key)?;
    let report =
        tokio::task::spawn_blocking(move || crate::facts::merge(&app, &g, id, &b.by, b.branch.as_deref())).await??;
    ok(report)
}

#[derive(Deserialize)]
struct NowFor {
    member: String,
}

/// How the work stands, for a member (`quattro now`).
async fn right_now(State(app): AppState, Path(key): Path<String>, Query(q): Query<NowFor>) -> ApiResult {
    let g = group(&app, &key)?;
    let me = app.member(g.id, &q.member)?;
    let text = crate::right_now::text(&app.db(), &g, &me, true)?;
    ok(json!({ "text": text }))
}

/// The steps of a thread as `quattro plan` prints them (crate::plan).
async fn show_plan(State(app): AppState, Path(key): Path<String>) -> ApiResult {
    let g = group(&app, &key)?;
    let cards = app.db().cards_light(g.id)?;
    ok(json!({ "text": crate::plan::show(&cards, g.project.is_some()) }))
}

#[derive(Deserialize)]
struct PlanText {
    by: Option<String>,
    text: String,
}

/// Writes, changes and drops steps, all that the text says or nothing. Says what became of each line.
async fn write_plan(State(app): AppState, Path(key): Path<String>, Json(b): Json<PlanText>) -> ApiResult {
    let g = group(&app, &key)?;
    let by = b.by.as_deref().unwrap_or(BOSS);
    ok(json!({ "text": crate::plan::write(&app, &g, by, &b.text)? }))
}

async fn show_card(State(app): AppState, Path((key, id)): Path<(String, i64)>) -> ApiResult {
    let g = group(&app, &key)?;
    ok(app.db().card(g.id, id)?)
}

#[derive(Deserialize)]
struct NewCard {
    by: Option<String>,
    title: String,
    #[serde(default)]
    body: String,
    assignee: Option<String>,
    /// A subtask of this card.
    parent: Option<i64>,
    /// Cards it waits on.
    #[serde(default)]
    after: Vec<i64>,
}

async fn create_card(State(app): AppState, Path(key): Path<String>, Json(b): Json<NewCard>) -> ApiResult {
    let g = group(&app, &key)?;
    let by = b.by.as_deref().unwrap_or(BOSS);
    ok(app.create_card(g.id, by, &b.title, &b.body, b.assignee.as_deref(), b.parent, &b.after)?)
}

#[derive(Deserialize)]
struct CardChange {
    /// Who changes it (default: the boss, as the app does).
    by: Option<String>,
    #[serde(flatten)]
    patch: CardPatch,
}

async fn update_card(
    State(app): AppState,
    Path((key, id)): Path<(String, i64)>,
    Json(b): Json<CardChange>,
) -> ApiResult {
    let g = group(&app, &key)?;
    let by = b.by.unwrap_or(BOSS.into());
    ok(tokio::task::spawn_blocking(move || crate::facts::change(&app, &g, &by, id, b.patch)).await??)
}

#[derive(Deserialize)]
struct Ticked {
    by: Option<String>,
    /// Default: the one `by` has at hand.
    card: Option<i64>,
    #[serde(flatten)]
    tick: crate::outcome::Tick,
}

async fn tick(State(app): AppState, Path(key): Path<String>, Json(b): Json<Ticked>) -> ApiResult {
    let g = group(&app, &key)?;
    ok(app.tick(g.id, b.by.as_deref().unwrap_or(BOSS), b.card, &b.tick)?)
}

/// What Quattro knew each time the card was handed in, merged or closed, the newest first
/// (crate::facts::Proof). It stays as it was: afterwards the branch may be gone.
async fn card_facts(State(app): AppState, Path((key, id)): Path<(String, i64)>) -> ApiResult {
    let g = group(&app, &key)?;
    app.db().card(g.id, id)?;
    ok(app.db().proofs(g.id, Some(id))?)
}

/// The newest of these for every card of the chat.
async fn all_facts(State(app): AppState, Path(key): Path<String>) -> ApiResult {
    let g = group(&app, &key)?;
    ok(app.db().proofs(g.id, None)?)
}

#[derive(Deserialize)]
struct LeftQuery {
    card: Option<i64>,
}

/// What of a card (or of all of the chat) is not merged or not committed now, before it is closed.
async fn left(State(app): AppState, Path(key): Path<String>, Query(q): Query<LeftQuery>) -> ApiResult {
    let g = group(&app, &key)?;
    ok(tokio::task::spawn_blocking(move || crate::facts::left(&app, &g, q.card)).await??)
}

#[derive(Deserialize)]
struct CardWorktree {
    by: String,
    /// The branch and folder name after `<card>-` (default: from the title).
    slug: Option<String>,
}

/// The card's worktree and branch, made when missing (crate::merge::make_worktree).
async fn card_worktree(
    State(app): AppState,
    Path((key, id)): Path<(String, i64)>,
    Json(b): Json<CardWorktree>,
) -> ApiResult {
    let g = group(&app, &key)?;
    let made = tokio::task::spawn_blocking(move || crate::merge::make_worktree(&app, &g, id, &b.by, b.slug.as_deref()))
        .await??;
    ok(made)
}

// ---------------------------------------------------------------- runs and guides

#[derive(Deserialize)]
struct RunQuery {
    member: Option<String>,
    limit: Option<i64>,
    /// Older runs than this one (the member page's "more").
    before: Option<i64>,
}

async fn list_runs(State(app): AppState, Path(key): Path<String>, Query(q): Query<RunQuery>) -> ApiResult {
    let g = group(&app, &key)?;
    ok(app.db().runs(g.id, q.member.as_deref(), q.before, q.limit.unwrap_or(50))?)
}

#[derive(Deserialize)]
struct Tail {
    lines: Option<usize>,
    before: Option<u64>,
    after: Option<u64>,
    page: Option<String>,
}

/// One turn: its summary (what a message's `run_id` points at).
async fn show_run(State(app): AppState, Path(id): Path<i64>) -> ApiResult {
    ok(app.db().run(id)?)
}

async fn run_log(State(app): AppState, Path(id): Path<i64>, Query(q): Query<Tail>) -> ApiResult<Response> {
    let run = app.db().run(id)?;
    let (text, before, end) =
        tokio::task::spawn_blocking(move || log_page(&run.log_path, q.before, q.after, q.lines.unwrap_or(200)))
            .await??;
    if q.after.is_some() || yes(&q.page) || q.before.is_some() {
        Ok(Json(json!({ "text": text, "before": before, "end": end })).into_response())
    } else {
        Ok(text.into_response())
    }
}

fn log_page(path: &str, before: Option<u64>, after: Option<u64>, lines: usize) -> std::io::Result<(String, u64, u64)> {
    use std::io::{Read, Seek, SeekFrom};
    let mut file = match std::fs::File::open(path) {
        Ok(f) => f,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok((String::new(), 0, 0)),
        Err(e) => return Err(e),
    };
    let length = file.metadata()?.len();
    let end = before.unwrap_or(length).min(length);
    if lines == 0 {
        return Ok((String::new(), end, end));
    }
    let floor = after.filter(|n| *n <= end).unwrap_or(0);
    let mut start = end;
    let mut remaining = lines;
    let mut block = [0u8; 8192];
    'scan: while start > floor {
        let n = (start - floor).min(block.len() as u64) as usize;
        start -= n as u64;
        file.seek(SeekFrom::Start(start))?;
        file.read_exact(&mut block[..n])?;
        for i in (0..n).rev() {
            let after = start + i as u64 + 1;
            if block[i] == b'\n' && after < end {
                remaining -= 1;
                if remaining == 0 {
                    start = after;
                    break 'scan;
                }
            }
        }
    }
    file.seek(SeekFrom::Start(start))?;
    let mut bytes = Vec::new();
    file.take(end - start).read_to_end(&mut bytes)?;
    if after.is_some() {
        // A running process can be partway through writing a multibyte character. Re-read
        // those trailing bytes next time, and keep line endings to join partial lines.
        if let Err(e) = std::str::from_utf8(&bytes)
            && e.error_len().is_none()
        {
            bytes.truncate(e.valid_up_to());
        }
        return Ok((String::from_utf8_lossy(&bytes).into_owned(), start, start + bytes.len() as u64));
    }
    Ok((String::from_utf8_lossy(&bytes).lines().collect::<Vec<_>>().join("\n"), start, end))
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
        return Ok(prompts::usage_guide(&crate::usage::file(&app.cfg.home)));
    }
    let scratch = app.scratch_dir(member.id).to_string_lossy().replace('\\', "/");
    prompts::guide(&Vars { member: &member, group: &g, scratch: &scratch }, &topic)
        .ok_or_else(|| anyhow::anyhow!("no guide {topic:?}; topics: {}", topics.join(", ")).into())
}

// ---------------------------------------------------------------- remote control (crate::remote)

async fn remote_host(State(app): AppState) -> ApiResult {
    crate::remote::ready(&app)?;
    ok(crate::remote::host::status(&app))
}

#[derive(Deserialize)]
struct RemoteHostPatch {
    enabled: bool,
}

async fn remote_host_patch(State(app): AppState, Json(b): Json<RemoteHostPatch>) -> ApiResult {
    if b.enabled {
        crate::remote::host::start(&app).await?;
    } else {
        crate::remote::host::stop(&app).await?;
    }
    ok(crate::remote::host::status(&app))
}

async fn remote_invite(State(app): AppState) -> ApiResult {
    ok(crate::remote::host::invite(&app)?)
}

async fn remote_request(State(app): AppState, Path((id, action)): Path<(i64, String)>) -> ApiResult {
    let allow = match action.as_str() {
        "allow" => true,
        "deny" => false,
        other => return Err(anyhow::anyhow!("unknown action {other:?} (allow, deny)").into()),
    };
    crate::remote::host::decide(&app, id, allow)?;
    ok(json!({ "ok": true }))
}

async fn remote_revoke(State(app): AppState, Path(id): Path<i64>) -> ApiResult {
    crate::remote::host::revoke(&app, id)?;
    ok(json!({ "ok": true }))
}

async fn remote_hosts(State(app): AppState) -> ApiResult {
    crate::remote::ready(&app)?;
    ok(crate::remote::guest::list(&app))
}

#[derive(Deserialize)]
struct NewHost {
    code: String,
    address: Option<String>,
}

async fn remote_add(State(app): AppState, Json(b): Json<NewHost>) -> ApiResult {
    crate::remote::ready(&app)?;
    let address = b.address.as_deref().map(str::trim).filter(|a| !a.is_empty());
    ok(crate::remote::guest::add(&app, &b.code, address))
}

async fn remote_forget(State(app): AppState, Path(id): Path<i64>) -> ApiResult {
    crate::remote::guest::forget(&app, id)?;
    ok(json!({ "ok": true }))
}

async fn remote_nearby(State(app): AppState) -> Json<Value> {
    Json(json!(crate::remote::guest::nearby(&app).await))
}

// ---------------------------------------------------------------- leads across groups (crate::remote::relay)

async fn relay_reach(State(app): AppState) -> ApiResult {
    ok(crate::remote::relay::reach(&app).await?)
}

async fn relay_out(
    State(app): AppState,
    Path(key): Path<String>,
    Json(b): Json<crate::remote::relay::Out>,
) -> ApiResult {
    let g = group(&app, &key)?;
    ok(crate::remote::relay::send(&app, g, b).await?)
}

// ---------------------------------------------------------------- wake-ups (crate::wakeups)

async fn list_wakeups(State(app): AppState, Path(key): Path<String>) -> ApiResult {
    let g = group(&app, &key)?;
    ok(app.db().wakeups(g.id)?)
}

async fn create_wakeup(
    State(app): AppState,
    Path(key): Path<String>,
    Json(b): Json<crate::wakeups::Create>,
) -> ApiResult {
    let g = group(&app, &key)?;
    ok(crate::wakeups::create(&app, &g, b).await?)
}

#[derive(Deserialize)]
struct ByQuery {
    by: Option<String>,
}

async fn cancel_wakeup(
    State(app): AppState,
    Path((key, id)): Path<(String, i64)>,
    Query(q): Query<ByQuery>,
) -> ApiResult {
    let g = group(&app, &key)?;
    crate::wakeups::cancel(&app, &g, id, q.by.as_deref().unwrap_or(BOSS))?;
    ok(json!({ "ok": true }))
}

#[cfg(test)]
mod tests {
    #[test]
    fn unknown_engine_in_a_launch_request_keeps_its_error() {
        assert_eq!(known_engine("other").unwrap_err().to_string(), "unknown engine other");
    }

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

#[cfg(test)]
mod upload_tests {
    use super::*;
    use axum::body::{Body, Bytes};

    #[test]
    fn log_pages_use_exclusive_byte_offsets() {
        use std::io::Write;
        let mut file = tempfile::NamedTempFile::new().unwrap();
        let prefix = "前".repeat(4000);
        write!(file, "{prefix}\r\n\n行二\r\n末尾").unwrap();
        let p = file.path().to_str().unwrap();
        let (tail, start, end) = log_page(p, None, None, 2).unwrap();
        assert_eq!(tail, "行二\n末尾");
        assert_eq!(log_page(p, None, Some(start), 2).unwrap(), ("行二\r\n末尾".into(), start, end));
        assert_eq!(log_page(p, None, Some(end), 2).unwrap(), (String::new(), end, end));
        assert_eq!(end, file.as_file().metadata().unwrap().len());
        assert_eq!(log_page(p, Some(start), None, 2).unwrap(), (format!("{prefix}\n"), 0, start));
        assert_eq!(log_page(p, None, None, 0).unwrap(), (String::new(), end, end));
    }

    #[tokio::test]
    async fn interrupted_upload_removes_partial_file() {
        let dir = tempfile::tempdir().unwrap();
        let stream = tokio_stream::iter([Ok(Bytes::from(vec![0; 512 * 1024])), Err(std::io::Error::other("cut off"))]);
        let error = save_upload(dir.path(), "interrupted.mp4", Body::from_stream(stream)).await.unwrap_err();
        assert!(format!("{error:#}").contains("cut off"));
        assert_eq!(dir.path().read_dir().unwrap().count(), 0);
    }

    /// A combined rename and configuration request checks every field before saving or telling
    /// anybody: an invalid title, figure, engine or name leaves the member untouched.
    #[tokio::test]
    async fn combined_rename_and_configure_is_atomic() {
        let home = tempfile::tempdir().unwrap();
        let cfg = crate::app::Config {
            home: home.path().into(),
            port: 0,
            max_running: 1,
            bin: std::path::PathBuf::new(),
            token: "local".into(),
        };
        let app = App::new(cfg, crate::store::Store::memory());
        let g = app
            .create_group(
                "demo",
                &home.path().to_string_lossy(),
                MemberConfig { engine: Some("claude".into()), ..Default::default() },
            )
            .unwrap();
        app.recruit(g.id, BOSS, "kai", MemberConfig { engine: Some("codex".into()), ..Default::default() }).unwrap();
        let thread = app.begin_thread(g.id, "T", None, "", &MessageExtra::default()).unwrap().0.id;

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}/api/groups/demo/members", listener.local_addr().unwrap());
        let server = tokio::spawn(axum::serve(listener, router(app.clone())).into_future());
        let client = reqwest::Client::new();
        let patch = |name: &str, body: Value| {
            let url = format!("{base}/{name}");
            let client = client.clone();
            async move {
                let res = client.patch(url).bearer_auth("local").json(&body).send().await.unwrap();
                (res.status().as_u16(), res.json::<Value>().await.unwrap_or_default())
            }
        };

        let mut events = app.subscribe();
        // Combined CLI payload: valid rename with an invalid title, figure or engine must change nothing.
        for bad in [
            json!({ "by": "lead", "name": "noa", "title": "everything that has to do with tests" }),
            json!({ "by": "lead", "name": "noa", "figure": "nobody" }),
            json!({ "by": "lead", "name": "noa", "engine": "unknown-engine" }),
        ] {
            let (status, _) = patch("kai", bad).await;
            assert_ne!(status, 200);
            assert!(app.member(g.id, "kai").is_ok() && app.member(thread, "kai").is_ok());
            assert!(app.member(g.id, "noa").is_err());
        }
        // Invalid rename with a valid config must also leave config untouched.
        let (status, _) = patch("kai", json!({ "by": "lead", "name": "lead", "title": "QA" })).await;
        assert_ne!(status, 200);
        assert_eq!(app.member(g.id, "kai").unwrap().title, "");

        let seen: Vec<_> = std::iter::from_fn(|| events.try_recv().ok()).collect();
        assert!(seen.is_empty(), "failed edits must emit no events: {seen:?}");
        let rename_notices = |gid: i64| {
            app.db()
                .messages(gid, 0, None, 50)
                .unwrap()
                .into_iter()
                .filter(|m| m.meta.as_ref().is_some_and(|v| v["code"] == "member_renamed"))
                .count()
        };
        assert_eq!((rename_notices(g.id), rename_notices(thread)), (0, 0));

        // Now a valid combined rename + configure commits both together and broadcasts once.
        let (status, body) =
            patch("kai", json!({ "by": "lead", "name": "noa", "title": "QA", "effort": "high" })).await;
        assert_eq!(status, 200, "{body}");
        assert_eq!((&body["name"], &body["title"], &body["effort"]), (&json!("noa"), &json!("QA"), &json!("high")));
        for gid in [g.id, thread] {
            let m = app.member(gid, "noa").unwrap();
            assert_eq!((m.name.as_str(), m.title.as_str(), m.effort.as_deref()), ("noa", "QA", Some("high")));
        }
        let seen: Vec<_> = std::iter::from_fn(|| events.try_recv().ok()).collect();
        assert!(
            seen.iter().any(|e| matches!(e, Event::MemberRenamed { from, to, .. } if from == "kai" && to == "noa"))
        );
        assert!(
            seen.iter()
                .any(|e| matches!(e, Event::Member { member, .. } if member.name == "noa" && member.title == "QA"))
        );
        assert_eq!(rename_notices(g.id), 1);

        server.abort();
    }
}

#[cfg(test)]
mod thread_tests {
    use super::*;
    use axum::http::Method;

    /// The daemon's API as a window (or, through it, a paired computer) reaches it.
    struct Api {
        client: reqwest::Client,
        base: String,
    }

    impl Api {
        async fn call(&self, method: Method, path: &str, body: Value) -> (u16, Value) {
            let mut req = self.client.request(method.clone(), format!("{}{path}", self.base)).bearer_auth("local");
            if method != Method::GET {
                req = req.json(&body);
            }
            let res = req.send().await.unwrap();
            (res.status().as_u16(), res.json().await.unwrap_or_default())
        }

        async fn get(&self, path: &str) -> Value {
            self.call(Method::GET, path, Value::Null).await.1
        }

        async fn post(&self, path: &str, body: Value) -> (u16, Value) {
            self.call(Method::POST, path, body).await
        }

        /// The event stream's events up to the message `text`.
        async fn events_until(mut stream: reqwest::Response, text: &str) -> Vec<Value> {
            let (mut buf, mut out) = (String::new(), vec![]);
            loop {
                let chunk = tokio::time::timeout(Duration::from_secs(20), stream.chunk()).await.unwrap().unwrap();
                buf.push_str(&String::from_utf8_lossy(&chunk.unwrap()));
                while let Some((line, rest)) = buf.split_once('\n') {
                    let event = line.strip_prefix("data:").and_then(|d| serde_json::from_str::<Value>(d).ok());
                    buf = rest.to_string();
                    let Some(mut e) = event else { continue };
                    if e["kind"] == "remote_event" {
                        e = e["event"].take();
                    }
                    let last = e["message"]["text"] == text;
                    out.push(e);
                    if last {
                        return out;
                    }
                }
            }
        }
    }

    /// From a window here and from a paired computer. An older version of either still sends the switch
    /// that turned Headquarters on and off: it is taken and changes nothing.
    #[test]
    fn a_thread_is_shown_changed_and_moved_to() {
        crate::remote::host::tests::with_pair(async |pair| {
            for (app, root) in [(&pair.guest, ""), (&pair.host, "/r/1")] {
                let api = Api { client: reqwest::Client::new(), base: format!("{}{root}", pair.base) };
                tokio::spawn(crate::work::follow(app.clone()));
                let events = Api { client: reqwest::Client::new(), base: pair.base.clone() };
                let events = events.client.get(format!("{}/events?threads=true", events.base)).bearer_auth("local");
                let events = events.send().await.unwrap();
                let said = api.post("/groups/g/messages", json!({ "text": "The footer is wrong." })).await.1;
                let path = format!("/groups/g/messages/{}/move", said["id"]);
                for on in [false, true] {
                    let (status, g) = api.call(Method::PATCH, "/groups/g", json!({ "thread_tasks": on })).await;
                    assert_eq!((status, &g["thread_tasks"]), (200, &json!(true)), "{g}");
                }

                let (status, moved) = api.post(&path, json!({ "title": "Footer", "goal": "It is right." })).await;
                assert_eq!(status, 200, "{moved}");
                let t = moved["group"]["id"].as_i64().unwrap();
                assert_eq!(moved["message"]["meta"]["moved_from"]["message"], said["id"]);
                let work = api.get(&format!("/groups/{t}")).await["group"]["work"].clone();
                assert_eq!((&work["goal"], &work["owner"]), (&json!("It is right."), &json!("lead")));
                assert_eq!(api.get("/groups/g/threads").await[0]["work"], work);
                let change = json!({ "goal": "Blue.", "after": [] });
                let (status, work) = api.call(Method::PATCH, &format!("/groups/{t}/work"), change).await;
                assert_eq!((status, &work["goal"]), (200, &json!("Blue.")), "{work}");

                // what a member says about the work, and what an owner opens in its own words
                let note = json!({ "kind": "note" });
                let step = serde_json::from_value(json!({ "text": "on it", "step": note })).unwrap();
                let m = app.post(t, "lead", "on it", &step).unwrap();
                assert_eq!(m.meta.unwrap()["step"], note);

                // the lists say whose turn failed, and whom somebody stopped
                for (status, lists) in
                    [("error", [json!(["lead"]), json!([])]), ("stopped", [json!([]), json!(["lead"])])]
                {
                    let lead = app.db().members(t).unwrap()[0].id;
                    app.db().set_status(lead, status, "").unwrap();
                    let listed = api.get("/groups/g/threads").await[0].clone();
                    assert_eq!([&listed["failed"], &listed["stopped"]], [&lists[0], &lists[1]], "{listed}");
                    app.db().set_status(lead, "idle", "").unwrap();
                }
                if root.is_empty() {
                    let own = json!({ "by": "lead", "title": "Header", "goal": "It is there.", "after": [t] });
                    let (status, own) = api.post("/groups/g/threads", own).await;
                    assert_eq!((status, &own["group"]["title"]), (200, &json!("Header")), "{own}");
                }

                let (status, back) = api.call(Method::DELETE, &path, json!({})).await;
                assert_eq!((status, &back["meta"]["moved_to"]), (200, &Value::Null), "{back}");
                tokio::time::sleep(Duration::from_millis(300)).await;
                api.post("/groups/g/messages", json!({ "text": "the end" })).await;
                let seen = Api::events_until(events, "the end").await;
                let told: Vec<_> = seen.iter().filter(|e| e["kind"] == "work" && e["group_id"] == t).collect();
                assert!(told.iter().any(|e| e["work"]["goal"] == "Blue."), "{told:?}");
            }
        });
    }

    /// A thread from its first message to its end, from a window here and from a paired computer;
    /// what does not ask for threads (an older window, an older paired computer) goes on with main.
    #[test]
    fn a_thread_is_begun_closed_and_opened_again() {
        crate::remote::host::tests::with_pair(async |pair| {
            for (app, root, paired) in [(&pair.guest, "", false), (&pair.host, "/r/1", true)] {
                let api = Api { client: reqwest::Client::new(), base: format!("{}{root}", pair.base) };
                let streams = Api { client: reqwest::Client::new(), base: pair.base.clone() };
                // an older window's switch: nothing changes
                let (status, g) = api.call(Method::PATCH, "/groups/g", json!({ "threads": false })).await;
                assert_eq!(status, if paired { 403 } else { 200 }, "{g}");
                assert!(paired || g["threads"] == true, "{g}");
                let stream =
                    |q: &str| streams.client.get(format!("{}/events{q}", streams.base)).bearer_auth("local").send();
                let (older, newer) = (stream("").await.unwrap(), stream("?threads=true").await.unwrap());

                let (status, begun) =
                    api.post("/groups/g/threads", json!({ "text": "@lead Fix the footer. Then the header." })).await;
                assert_eq!(status, 200, "{begun}");
                let t = begun["group"]["id"].as_i64().unwrap();
                assert_eq!(
                    (&begun["group"]["title"], &begun["group"]["titled"]),
                    (&json!("Fix the footer"), &json!(false))
                );
                assert_eq!(begun["message"]["group_id"], t);
                assert_ne!(api.post("/groups/g/threads", json!({ "text": " " })).await.0, 200);
                let bad = json!({ "text": "x", "reply_to": 999 });
                assert_ne!(api.post("/groups/g/threads", bad).await.0, 200);

                // the lists
                let ids =
                    |v: &Value| v.as_array().unwrap().iter().map(|g| g["id"].as_i64().unwrap()).collect::<Vec<_>>();
                assert_eq!(ids(&api.get("/groups?unread_limit=9").await), [1], "main only, unless asked");
                let all = api.get("/groups?threads=true").await;
                assert_eq!(ids(&all), [1, t], "nothing is kept of a thread that could not begin");
                assert_eq!(all[1], api.get("/groups/g/threads").await[0]);
                assert_eq!((&all[1]["project"], &all[1]["working"]), (&json!(1), &json!(0)));
                assert_eq!((&all[1]["at_work"], &all[1]["waited_for"]), (&json!([]), &json!(["lead"])));
                assert_eq!(
                    all[1]["last_line"],
                    json!({ "who": "boss", "text": "@lead Fix the footer. Then the header." })
                );

                let office = api.get("/groups/g/office").await;
                let rooms = |o: &Value| {
                    o.as_array().unwrap().iter().map(|m| m["group_id"].as_i64().unwrap()).collect::<Vec<_>>()
                };
                assert_eq!(rooms(&office), [1, t], "the lead in main and in the thread");
                assert_eq!((&office[1]["status"], &office[1]["last_turn_at"]), (&json!("idle"), &Value::Null));

                let thread = format!("/groups/{t}");
                let named = api.call(Method::PATCH, &thread, json!({ "title": "Footer" })).await.1;
                assert_eq!((&named["name"], &named["titled"]), (&json!("g · Footer"), &json!(true)));
                assert_ne!(api.call(Method::PATCH, "/groups/g", json!({ "title": "Footer" })).await.0, 200);

                // split off from it, or from main at a message; not from what is not there
                let said = begun["message"]["id"].clone();
                let split = |from: Value| json!({ "from": from });
                let (status, from) = api.post("/groups/g/threads", split(json!({ "thread": t }))).await;
                assert_eq!((status, &from["group"]["title"]), (200, &json!("(2) Footer")), "{from}");
                assert_eq!(from["message"], Value::Null);
                assert_eq!(from["group"]["origin"], json!({ "thread": t, "message": null, "whole": false }));
                let at = split(json!({ "thread": t, "message": said }));
                let (_, from) = api.post("/groups/g/threads", at).await;
                assert_eq!(from["group"]["title"], "Fix the footer");
                // a lead cannot see that a title is taken: it is told; the boss may give it twice
                let other = from["group"]["id"].as_i64().unwrap();
                assert!(app.title_thread(other, "lead", "Footer").is_err());
                assert!(app.title_thread(other, BOSS, "Footer").is_ok());
                assert!(app.title_thread(other, "lead", "Footer links").is_ok());
                assert_eq!(from["group"]["origin"]["message"], said);
                for wrong in [json!({ "thread": 1, "message": said }), json!({ "thread": 999 })] {
                    assert_ne!(api.post("/groups/g/threads", split(wrong)).await.0, 200);
                }

                // unfinished: refused with what is, until the boss says so
                let ask = MessageExtra { ask: true, ..Default::default() };
                let asked = app.post(t, "lead", "Blue or green?", &ask).unwrap().id;
                let card = app.create_card(t, "lead", "Paint it", "", None, None, &[]).unwrap().id;
                let closed = format!("{thread}/closed");
                let close = |force: bool| json!({ "closed": true, "result": "Footer is blue", "force": force });
                let (status, why) = api.post(&closed, close(false)).await;
                assert_eq!((status, &why["code"]), (409, &json!("thread_unfinished")));
                assert_eq!(why["params"]["asks"], json!([{ "id": asked, "text": "Blue or green?" }]));
                assert_eq!(why["params"]["cards"], json!([{ "id": card, "title": "Paint it", "assignee": null }]));
                assert!(app.close_thread(t, "lead", "done", true).is_err(), "not over a question to the boss");
                assert_ne!(api.post("/groups/g/closed", close(true)).await.0, 200, "main stays");
                let (status, g) = api.post(&closed, close(true)).await;
                assert_eq!((status, &g["result"]), (200, &json!("Footer is blue")));
                assert!(g["closed_at"].is_string());
                assert!(!rooms(&api.get("/groups/g/office").await).contains(&t), "a closed thread has no room");
                assert_eq!(api.get(&format!("{thread}/asks")).await, json!([]));
                assert_eq!(app.db().message(t, asked).unwrap().meta.unwrap()["withdrawn"], true);
                let told = app.db().messages(1, 0, None, 1).unwrap().pop().unwrap();
                assert_eq!(told.meta.unwrap()["code"], "thread_closed");
                assert!(app.db().waited_for(1).unwrap().is_empty(), "nobody is woken");

                // closed: nothing goes on there, whatever the window knows
                let refused = async |code: &str| {
                    let writes = [
                        (Method::POST, "/messages", json!({ "text": "@lead go" })),
                        (Method::POST, "/cards", json!({ "title": "x", "by": "boss" })),
                        (Method::PATCH, "", json!({ "title": "x" })),
                        (Method::POST, "/reload", json!({ "by": "boss", "name": "lead" })),
                    ];
                    for (method, path, body) in writes {
                        let (_, e) = api.call(method, &format!("{thread}{path}"), body).await;
                        assert_eq!(e["code"], code, "{path}: {e}");
                    }
                    assert!(app.db().members_to_wake().unwrap().iter().all(|m| m.group_id != t));
                    assert!(!api.get(&format!("{thread}/messages")).await.as_array().unwrap().is_empty());
                };
                refused("thread_closed").await;
                assert_eq!(api.post(&closed, json!({ "closed": false })).await.0, 200);
                assert!(app.db().members_to_wake().unwrap().iter().any(|m| m.group_id == t), "it goes on");

                assert_eq!(api.post("/groups/g/messages", json!({ "text": "still here" })).await.0, 200);

                // the event streams: threads only for who asked
                let seen = Api::events_until(older, "still here").await;
                assert!(seen.iter().any(|e| e["message"]["meta"]["code"] == "thread_closed"), "main's own");
                let of_thread = |e: &&Value| e["project"] == 1;
                assert!(seen.iter().all(|e| e.get("project").is_none() && e["group_id"] != t && e["group"]["id"] != t));
                let seen = Api::events_until(newer, "still here").await;
                let kinds: Vec<&str> = seen.iter().filter(of_thread).filter_map(|e| e["kind"].as_str()).collect();
                for kind in ["group", "member", "message", "card", "group_removed"] {
                    assert!(kinds.contains(&kind), "{kind}: {kinds:?}");
                }
            }
        });
    }
}
