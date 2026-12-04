//! HTTP API of the daemon. Handlers parse input, call `App`, return JSON.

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
use crate::model::{BOSS, Group, Member};
use crate::prompts::{self, Vars};
use crate::store::{CardPatch, MemberConfig, MessageExtra};

type AppState = State<Arc<App>>;
type ApiResult<T = Json<Value>> = Result<T, ApiError>;

pub struct ApiError(anyhow::Error);

impl<E: Into<anyhow::Error>> From<E> for ApiError {
    fn from(e: E) -> Self {
        Self(e.into())
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (StatusCode::BAD_REQUEST, Json(json!({ "error": format!("{:#}", self.0) }))).into_response()
    }
}

fn ok<T: serde::Serialize>(v: T) -> ApiResult {
    Ok(Json(serde_json::to_value(v)?))
}

pub fn router(app: Arc<App>) -> Router {
    let g = "/api/groups/{g}";
    Router::new()
        .route("/api/health", get(|| async { Json(json!({ "ok": true, "version": env!("CARGO_PKG_VERSION") })) }))
        .route("/api/events", get(events))
        .route("/api/groups", get(list_groups).post(create_group))
        .route(g, get(show_group).patch(update_group).delete(delete_group))
        .route(&format!("{g}/messages"), get(list_messages).post(post_message))
        .route(&format!("{g}/attachments"), post(upload_attachment))
        .route("/api/engines/{engine}/models", get(engine_models))
        .route(&format!("{g}/read"), post(read_unseen))
        .route(&format!("{g}/members"), get(list_members).post(recruit))
        .route(&format!("{g}/members/{{name}}"), get(show_member).patch(configure).delete(dismiss))
        .route(&format!("{g}/members/{{name}}/{{action}}"), post(member_action))
        .route(&format!("{g}/cards"), get(list_cards).post(create_card))
        .route(&format!("{g}/cards/{{id}}"), get(show_card).patch(update_card))
        .route(&format!("{g}/runs"), get(list_runs))
        .route(&format!("{g}/guide/{{topic}}"), get(guide))
        .route("/api/runs/{id}/log", get(run_log))
        .layer(tower_http::cors::CorsLayer::permissive())
        .with_state(app)
}

fn group(app: &App, key: &str) -> anyhow::Result<Group> {
    app.db().find_group(key)
}

async fn events(State(app): AppState) -> Sse<impl Stream<Item = Result<SseEvent, Infallible>>> {
    let stream = BroadcastStream::new(app.subscribe()).filter_map(|e| {
        let e = e.ok()?;
        Some(Ok(SseEvent::default().json_data(e).unwrap_or_default()))
    });
    Sse::new(stream).keep_alive(KeepAlive::new().interval(Duration::from_secs(15)))
}

// ---------------------------------------------------------------- groups

/// Groups plus what the rail needs: the newest message id (for unread) and how many
/// messages wait on the boss.
async fn list_groups(State(app): AppState) -> ApiResult {
    let db = app.db();
    let mut out = vec![];
    for g in db.groups()? {
        let mut v = serde_json::to_value(&g)?;
        v["last_message_id"] = json!(db.max_message_id(g.id)?);
        v["waiting"] = json!(db.boss_waiting(g.id)?);
        out.push(v);
    }
    ok(out)
}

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

async fn show_group(State(app): AppState, Path(key): Path<String>) -> ApiResult {
    let g = group(&app, &key)?;
    let db = app.db();
    ok(json!({ "group": g, "members": db.members(g.id)?, "cards": db.cards(g.id)? }))
}

#[derive(Deserialize)]
struct GroupPatch {
    name: Option<String>,
    cwd: Option<String>,
    chain_budget: Option<i64>,
}

async fn update_group(State(app): AppState, Path(key): Path<String>, Json(b): Json<GroupPatch>) -> ApiResult {
    let g = group(&app, &key)?;
    ok(app.update_group(g.id, b.name.as_deref(), b.cwd.as_deref(), b.chain_budget)?)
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
}

async fn list_messages(State(app): AppState, Path(key): Path<String>, Query(q): Query<Page>) -> ApiResult {
    let g = group(&app, &key)?;
    ok(app.db().messages(g.id, q.after, q.before, q.limit.unwrap_or(200).clamp(1, 1000))?)
}

#[derive(Deserialize)]
struct NewMessage {
    sender: Option<String>,
    #[serde(default)]
    text: String,
    #[serde(flatten)]
    extra: MessageExtra,
}

async fn post_message(State(app): AppState, Path(key): Path<String>, Json(b): Json<NewMessage>) -> ApiResult {
    let g = group(&app, &key)?;
    ok(app.post(g.id, b.sender.as_deref().unwrap_or(BOSS), &b.text, &b.extra)?)
}

#[derive(Deserialize)]
struct Upload {
    name: String,
}

/// Saves an attachment under `<cwd>/.quattro/attachments/` and returns its absolute path;
/// members read it from there like any other file.
async fn upload_attachment(State(app): AppState, Path(key): Path<String>, Query(q): Query<Upload>, body: axum::body::Bytes) -> ApiResult {
    let g = group(&app, &key)?;
    let dir = std::path::Path::new(&g.cwd).join(".quattro").join("attachments");
    std::fs::create_dir_all(&dir)?;
    let safe: String = q.name.chars().map(|c| if c.is_alphanumeric() || "._-".contains(c) { c } else { '_' }).collect();
    let stamp = chrono::Utc::now().format("%Y%m%d-%H%M%S%3f");
    let path = dir.join(format!("{stamp}-{safe}"));
    std::fs::write(&path, &body)?;
    ok(json!({ "path": path.to_string_lossy().replace('\\', "/"), "size": body.len() }))
}

/// Models offered per engine. A seed list for now; probing each CLI comes later.
async fn engine_models(Path(engine): Path<String>) -> ApiResult {
    let m = |id: &str, label: &str, default: bool| json!({ "id": id, "label": label, "default": default });
    let list = match engine.as_str() {
        "claude" => vec![m("opus", "Opus", false), m("sonnet", "Sonnet", true), m("haiku", "Haiku", false), m("fable", "Fable", false)],
        "codex" => vec![m("gpt-6.2-sol", "gpt-6.2-sol", true), m("gpt-6.2-astra", "gpt-6.2-astra", false), m("gpt-6.2-terra", "gpt-6.2-terra", false), m("gpt-6.2-luna", "gpt-6.2-luna", false)],
        "agy" => vec![m("gemini-4-carbon", "Gemini 4 Carbon", true), m("gemini-4-neon", "Gemini 4 Neon", false), m("gemini-4-hydrogen", "Gemini 4 Hydrogen", false)],
        other => return Err(anyhow::anyhow!("unknown engine {other:?}").into()),
    };
    ok(list)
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
    ok(app.db().members(g.id)?)
}

async fn show_member(State(app): AppState, Path((key, name)): Path<(String, String)>) -> ApiResult {
    let g = group(&app, &key)?;
    ok(app.member(g.id, &name)?)
}

#[derive(Deserialize)]
struct Recruit {
    by: Option<String>,
    name: String,
    #[serde(flatten)]
    cfg: MemberConfig,
}

async fn recruit(State(app): AppState, Path(key): Path<String>, Json(b): Json<Recruit>) -> ApiResult {
    let g = group(&app, &key)?;
    ok(app.recruit(g.id, b.by.as_deref().unwrap_or(BOSS), &b.name, b.cfg)?)
}

async fn configure(State(app): AppState, Path((key, name)): Path<(String, String)>, Json(b): Json<MemberConfig>) -> ApiResult {
    let g = group(&app, &key)?;
    ok(app.configure(g.id, &name, b)?)
}

#[derive(Deserialize)]
struct By {
    by: Option<String>,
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

// ---------------------------------------------------------------- cards

async fn list_cards(State(app): AppState, Path(key): Path<String>) -> ApiResult {
    let g = group(&app, &key)?;
    ok(app.db().cards(g.id)?)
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
}

async fn create_card(State(app): AppState, Path(key): Path<String>, Json(b): Json<NewCard>) -> ApiResult {
    let g = group(&app, &key)?;
    ok(app.create_card(g.id, b.by.as_deref().unwrap_or(BOSS), &b.title, &b.body, b.assignee.as_deref())?)
}

async fn update_card(State(app): AppState, Path((key, id)): Path<(String, i64)>, Json(b): Json<CardPatch>) -> ApiResult {
    let g = group(&app, &key)?;
    ok(app.update_card(g.id, id, b)?)
}

// ---------------------------------------------------------------- runs and guides

#[derive(Deserialize)]
struct RunQuery {
    member: Option<String>,
    limit: Option<i64>,
}

async fn list_runs(State(app): AppState, Path(key): Path<String>, Query(q): Query<RunQuery>) -> ApiResult {
    let g = group(&app, &key)?;
    ok(app.db().runs(g.id, q.member.as_deref(), q.limit.unwrap_or(50))?)
}

#[derive(Deserialize)]
struct Tail {
    lines: Option<usize>,
}

async fn run_log(State(app): AppState, Path(id): Path<i64>, Query(q): Query<Tail>) -> ApiResult<String> {
    let run = app.db().run(id)?;
    let text = std::fs::read_to_string(&run.log_path).unwrap_or_default();
    let lines: Vec<&str> = text.lines().collect();
    let n = q.lines.unwrap_or(200);
    Ok(lines[lines.len().saturating_sub(n)..].join("\n"))
}

#[derive(Deserialize)]
struct GuideQuery {
    member: Option<String>,
}

async fn guide(State(app): AppState, Path((key, topic)): Path<(String, String)>, Query(q): Query<GuideQuery>) -> ApiResult<String> {
    let g = group(&app, &key)?;
    let member = match q.member {
        Some(name) => app.member(g.id, &name)?,
        None => app.db().lead(g.id)?,
    };
    let bin = app.cfg.bin.to_string_lossy().replace('\\', "/");
    let topics: Vec<&str> = prompts::GUIDES.iter().map(|(t, _)| *t).collect();
    prompts::guide(&Vars { member: &member, group: &g, bin: &bin }, &topic)
        .ok_or_else(|| anyhow::anyhow!("no guide {topic:?}; topics: {}", topics.join(", ")).into())
}
