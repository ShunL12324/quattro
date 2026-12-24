//! The core over HTTP, as contract/README.md says; `/hook`, `/read`, `/folder` and `/number` are for its
//! own sessions.

use std::collections::HashMap;
use std::sync::Arc;

use axum::Router;
use axum::body::{Body, Bytes};
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use tokio::sync::Notify;
use tower_http::cors::CorsLayer;

use crate::contract::*;
use crate::core::{Core, VERSION};
use crate::flow::{self, Error, refuse};
use crate::model::Who;
use crate::store::{SessionInfo, Tx};
use crate::{file, log, prompt, run};

type App = State<Arc<Core>>;
type Answer = Result<Response, Error>;

pub fn router(core: Arc<Core>) -> Router {
    Router::new()
        .route("/sync", get(sync))
        .route("/live", get(live))
        .route("/do", post(act))
        .route("/engines", get(engines))
        .route("/find", get(find))
        .route("/changes", get(change_list))
        .route("/changes/file", get(change_file))
        .route("/changes/image", get(change_image))
        .route("/file", post(upload))
        .route("/file/{id}", get(download))
        .route("/health", get(health))
        .route("/about", get(about))
        .route("/wechat", get(phone).post(set_phone))
        .route("/quit", post(quit))
        .route("/stop", post(stop))
        .route("/hook", post(hook))
        .route("/read", post(read))
        .route("/folder", post(folder))
        .route("/number", post(number))
        .fallback(async || refuse(Refusal::NotFound, "nothing here"))
        // any page may ask: the token is what protects it
        .layer(CorsLayer::permissive())
        .with_state(core)
}

impl IntoResponse for Error {
    fn into_response(self) -> Response {
        let (status, refused) = match self {
            Self::Refused(r) => {
                let status = match r.code {
                    Refusal::Invalid => StatusCode::BAD_REQUEST,
                    Refusal::Unknown => StatusCode::UNAUTHORIZED,
                    Refusal::NotAllowed => StatusCode::FORBIDDEN,
                    Refusal::NotFound => StatusCode::NOT_FOUND,
                    Refusal::Gone => StatusCode::GONE,
                    Refusal::Conflict => StatusCode::CONFLICT,
                };
                (status, r)
            }
            Self::Broken(e) => {
                log(&format!("{e:#}"));
                let message = format!("Quattro failed: {e:#}");
                (StatusCode::INTERNAL_SERVER_ERROR, Refused { code: Refusal::Invalid, message })
            }
        };
        json(status, &refused)
    }
}

fn json(status: StatusCode, body: &impl serde::Serialize) -> Response {
    let text = serde_json::to_string(body).unwrap_or_default();
    (status, [(header::CONTENT_TYPE, "application/json")], text).into_response()
}

fn who(core: &Core, token: Option<&str>) -> Result<Who, Error> {
    let unknown = || refuse(Refusal::Unknown, "no such token");
    let token = token.ok_or_else(unknown)?;
    if token == core.store.token {
        return Ok(Who::Boss);
    }
    core.store.session_of(token)?.map(Who::Session).ok_or_else(unknown)
}

fn bearer(headers: &HeaderMap) -> Option<&str> {
    headers.get(header::AUTHORIZATION)?.to_str().ok()?.strip_prefix("Bearer ")
}

fn boss(core: &Core, token: Option<&str>) -> Result<(), Error> {
    match who(core, token)? {
        Who::Boss => Ok(()),
        Who::Session(_) => Err(refuse(Refusal::NotAllowed, "only the boss does this")),
    }
}

fn member(core: &Core, headers: &HeaderMap) -> Result<i64, Error> {
    match who(core, bearer(headers))? {
        Who::Session(id) => Ok(id),
        Who::Boss => Err(refuse(Refusal::NotAllowed, "only a member's session does this")),
    }
}

async fn sync(State(core): App, headers: HeaderMap, Query(q): Query<HashMap<String, String>>) -> Answer {
    boss(&core, bearer(&headers))?;
    let number = |k: &str| match q.get(k) {
        None => Ok(None),
        Some(v) => v.parse().map(Some).map_err(|_| refuse(Refusal::Invalid, format!("{k} is not a number"))),
    };
    let watch = Watch {
        db: q.get("db").cloned(),
        since: Rev(number("since")?.unwrap_or(0)),
        post: number("post")?.map(Id),
        post_since: Rev(number("post_since")?.unwrap_or(0)),
        front: false,
    };
    Ok(json(StatusCode::OK, &core.store.sync(&watch)?))
}

async fn engines(State(core): App, headers: HeaderMap) -> Answer {
    boss(&core, bearer(&headers))?;
    Ok(json(StatusCode::OK, &crate::engine::info::list().await))
}

#[derive(serde::Deserialize)]
struct Search {
    project: Option<Id>,
    q: String,
    section: Option<String>,
}

async fn find(State(core): App, headers: HeaderMap, Query(search): Query<Search>) -> Answer {
    let project = match who(&core, bearer(&headers))? {
        Who::Boss => search.project.ok_or_else(|| refuse(Refusal::Invalid, "give the project to search"))?,
        Who::Session(id) => {
            let own = core.store.session_project(id)?;
            if search.project.is_some_and(|p| p != own) {
                return Err(refuse(Refusal::NotAllowed, "members search their own project"));
            }
            own
        }
    };
    let hits = tokio::task::spawn_blocking(move || core.store.find(project, &search.q, search.section.as_deref()))
        .await
        .map_err(|e| Error::Broken(e.into()))??;
    if headers.get(header::ACCEPT).is_some_and(|v| v == "text/plain") {
        use std::fmt::Write;
        let mut lines = String::new();
        if hits.near {
            lines.push_str("Nothing has all these words. The posts most like them:\n");
        }
        for hit in hits.items {
            let comment = hit.found.comment.map_or(String::new(), |c| format!(" (comment {})", c.0));
            let _ = writeln!(lines, "#{}{comment}: {}", hit.n, hit.found.text);
        }
        return Ok(lines.into_response());
    }
    let result =
        FindResult { hits: hits.items.into_iter().map(|hit| hit.found).collect(), more: hits.more, near: hits.near };
    Ok(json(StatusCode::OK, &result))
}

async fn change_list(State(core): App, headers: HeaderMap, Query(q): Query<crate::changes::Query>) -> Answer {
    change(core, headers, q, crate::changes::Read::List).await
}

async fn change_file(State(core): App, headers: HeaderMap, Query(q): Query<crate::changes::Query>) -> Answer {
    change(core, headers, q, crate::changes::Read::Patch).await
}

async fn change_image(State(core): App, headers: HeaderMap, Query(q): Query<crate::changes::Query>) -> Answer {
    change(core, headers, q, crate::changes::Read::Image).await
}

async fn change(core: Arc<Core>, headers: HeaderMap, q: crate::changes::Query, read: crate::changes::Read) -> Answer {
    let allowed = match who(&core, bearer(&headers))? {
        Who::Boss => None,
        Who::Session(id) => Some(core.store.session_project(id)?),
    };
    crate::changes::read(core, allowed, q, read).await
}

#[derive(serde::Deserialize)]
struct Upload {
    name: String,
}

async fn upload(State(core): App, headers: HeaderMap, Query(q): Query<Upload>, body: Body) -> Answer {
    who(&core, bearer(&headers))?;
    Ok(json(StatusCode::OK, &file::save(&core.store, &core.home, q.name, body).await?))
}

async fn download(
    State(core): App,
    headers: HeaderMap,
    Path(id): Path<i64>,
    Query(q): Query<HashMap<String, String>>,
) -> Answer {
    who(&core, bearer(&headers).or_else(|| q.get("token").map(String::as_str)))?;
    let (meta, leaf) =
        core.store.write(|tx| tx.file(Id(id)))?.ok_or_else(|| refuse(Refusal::NotFound, "no such file"))?;
    let bytes = tokio::fs::File::open(file::path(&core.home, &leaf)).await.map_err(|e| Error::Broken(e.into()))?;
    let image = file::image_type(&meta.name);
    let disposition = if image.is_some() { "inline" } else { "attachment" };
    let filename = percent_encoding::utf8_percent_encode(&meta.name, percent_encoding::NON_ALPHANUMERIC);
    Ok((
        [
            (header::CONTENT_TYPE, image.unwrap_or("application/octet-stream").to_owned()),
            (header::CONTENT_LENGTH, meta.size.to_string()),
            (header::CONTENT_DISPOSITION, format!("{disposition}; filename*=UTF-8''{filename}")),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff".into()),
            (header::CONTENT_SECURITY_POLICY, "default-src 'none'; sandbox".into()),
            (header::REFERRER_POLICY, "no-referrer".into()),
        ],
        Body::from_stream(tokio_util::io::ReaderStream::new(bytes)),
    )
        .into_response())
}

async fn act(State(core): App, headers: HeaderMap, body: Bytes) -> Answer {
    let who = who(&core, bearer(&headers))?;
    let bad = |e: serde_json::Error| refuse(Refusal::Invalid, format!("not a request: {e}"));
    let mut request: serde_json::Value = serde_json::from_slice(&body).map_err(bad)?;
    // a member's commands leave out the post, and an owner's its piece: the token and the run say which
    if let (Who::Session(id), Some(fields)) = (who, request.as_object_mut())
        && let Some(session) = core.store.write(|tx| tx.session(id))?
    {
        fields.entry("post").or_insert(session.post.into());
        let does = fields.get("do").and_then(|d| d.as_str());
        if does == Some("branch") && session.moderates {
            fields.insert("do".into(), "place".into());
        } else if matches!(does, Some("branch" | "done")) && !fields.contains_key("work") {
            fields.insert("work".into(), its_piece(&core, id)?.into());
        }
        let does = fields.get("do").and_then(|d| d.as_str());
        if does == Some("post") {
            let project = core.store.write(|tx| tx.post(session.post))?.map(|p| p.project);
            fields.insert("project".into(), serde_json::to_value(project).map_err(bad)?);
            let from = serde_json::json!({ "post": session.post, "comment": fields.remove("from") });
            fields.entry("origin").or_insert(from);
        }
        // (members call a post by its number)
        for which in ["into", "other"] {
            if let Some(n) = fields.get(which).and_then(|n| n.as_str()) {
                let post = called(&core, &session, n)?.id;
                fields.insert(which.into(), post.0.into());
            }
        }
        for old in fields.get_mut("replaces").and_then(|r| r.as_array_mut()).into_iter().flatten() {
            if let Some(n) = old.as_str() {
                *old = called(&core, &session, n)?.id.0.into();
            }
        }
    }
    let request: Request = serde_json::from_value(request).map_err(bad)?;
    // (its run was for this; `ask` and `wait` leave open whether something else is left)
    let last = match (who, &request.act) {
        (Who::Session(id), Act::Solve { .. } | Act::Join { .. }) => Some(id),
        (Who::Session(id), Act::Done { work, .. }) => its_piece(&core, id).is_ok_and(|w| w == work.0).then_some(id),
        _ => None,
    };
    let runs = core.clone();
    let did = match request.act {
        Act::Remove { project, stop } => {
            let mut changed = core.store.changed();
            let worker = core.clone();
            let key = request.key.trim().to_owned();
            let mut done = tokio::task::spawn_blocking(move || {
                worker.pieces.remove(&worker.store, who, project, stop, &request.key)
            })
            .await
            .map_err(|e| Error::Broken(e.into()))??;
            loop {
                if let Some(did) = done {
                    break did;
                }
                changed.changed().await.map_err(|e| Error::Broken(e.into()))?;
                done = core.store.write(|tx| tx.answered(&key))?;
            }
        }
        Act::Project { .. }
        | Act::Move { .. }
        | Act::Branch { .. }
        | Act::Place { .. }
        | Act::Done { .. }
        | Act::Merge { .. }
        | Act::Drop { .. }
        | Act::Solve { .. } => tokio::task::spawn_blocking(move || core.pieces.act(&core.store, who, &request))
            .await
            .map_err(|e| Error::Broken(e.into()))??,
        _ => flow::act(&core.store, who, &request)?,
    };
    if let Some(id) = last {
        runs.runs.did_its_last(id);
    }
    Ok(json(StatusCode::OK, &did))
}

fn its_piece(core: &Core, session: i64) -> Result<i64, Error> {
    core.store.write(|tx| flow::its_piece(tx, session))
}

/// Where the owner changes files for the piece its run is about.
async fn folder(State(core): App, headers: HeaderMap) -> Answer {
    let me = member(&core, &headers)?;
    let own = core.store.write(|tx| tx.session(me))?.filter(|s| s.moderates);
    if let Some(session) = own {
        let folder = core.store.write(|tx| {
            let post = tx.post(session.post)?;
            let project = post.map_or(Ok(None), |p| tx.project(p.project.0))?.map(|p| p.path);
            Ok::<_, rusqlite::Error>(tx.whole(session.post)?.and_then(|w| w.folder).or(project))
        })?;
        return Ok(folder.ok_or_else(|| refuse(Refusal::NotFound, "the project is gone"))?.into_response());
    }
    let work = its_piece(&core, me)?;
    let folder = core.store.write(|tx| tx.tree(work))?.and_then(|t| t.folder);
    Ok(folder.ok_or_else(|| refuse(Refusal::NotFound, "the piece has no folder"))?.into_response())
}

/// The project's post that a member calls `#N`.
fn called(core: &Core, session: &SessionInfo, name: &str) -> Result<Post, Error> {
    let nothing = || refuse(Refusal::NotFound, format!("no post {name} in this project"));
    let n = name.trim().trim_start_matches('#').parse().map_err(|_| nothing())?;
    core.store
        .write(|tx| match tx.post(session.post)? {
            Some(mine) => tx.post_called(mine.project.0, n),
            None => Ok(None),
        })?
        .ok_or_else(nothing)
}

/// How people call the post with an id.
async fn number(State(core): App, headers: HeaderMap, Query(q): Query<HashMap<String, String>>) -> Answer {
    member(&core, &headers)?;
    let id = q.get("post").and_then(|p| p.parse().ok()).unwrap_or(0);
    let post = core.store.write(|tx| tx.post(id))?.ok_or_else(|| refuse(Refusal::NotFound, format!("no post {id}")))?;
    Ok(format!("#{}", post.n).into_response())
}

/// The app asks whether the core is there.
async fn health(State(core): App, headers: HeaderMap) -> Answer {
    boss(&core, bearer(&headers))?;
    Ok(StatusCode::OK.into_response())
}

async fn about(State(core): App, headers: HeaderMap) -> Answer {
    boss(&core, bearer(&headers))?;
    let home = core.home.to_string_lossy().into_owned();
    Ok(json(StatusCode::OK, &About { version: VERSION.into(), home, started_at: core.started_at }))
}

async fn phone(State(core): App, headers: HeaderMap) -> Answer {
    boss(&core, bearer(&headers))?;
    Ok(json(StatusCode::OK, &crate::wechat::status(&core)?))
}

async fn set_phone(State(core): App, headers: HeaderMap, body: Bytes) -> Answer {
    boss(&core, bearer(&headers))?;
    let act = serde_json::from_slice(&body).map_err(|e| refuse(Refusal::Invalid, e.to_string()))?;
    crate::wechat::act(&core, act)?;
    Ok(json(StatusCode::OK, &crate::wechat::status(&core)?))
}

/// Another core takes over: members work on meanwhile.
async fn quit(State(core): App, headers: HeaderMap) -> Answer {
    boss(&core, bearer(&headers))?;
    Ok(soon(core, |core| &core.quit))
}

/// The boss wants nothing to run any more.
async fn stop(State(core): App, headers: HeaderMap) -> Answer {
    boss(&core, bearer(&headers))?;
    Ok(soon(core, |core| &core.stop))
}

/// Tells it after this answer has gone out.
fn soon(core: Arc<Core>, what: fn(&Core) -> &Notify) -> Response {
    tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        what(&core).notify_one();
    });
    StatusCode::NO_CONTENT.into_response()
}

/// What an engine tells about a session's run.
async fn hook(State(core): App, headers: HeaderMap, body: Bytes) -> Answer {
    let session = member(&core, &headers)?;
    let Ok(event) = serde_json::from_slice::<serde_json::Value>(&body) else {
        return Ok(json(StatusCode::OK, &serde_json::json!({})));
    };
    let answer = if event["hook_event_name"] == "PostToolUse" {
        after_command(&core, session, &event)?
    } else {
        core.runs.hook(session, event)
    };
    Ok(json(StatusCode::OK, &answer))
}

/// A run ends with the command that ended its work: the model is not asked again only to say "done". It is when
/// something was written to the member that it did not hear, nor when the step for the boss got lost: written after
/// the text it is a command of its own, which fails unseen.
fn after_command(core: &Core, session: i64, event: &serde_json::Value) -> Result<serde_json::Value, Error> {
    let command = event.pointer("/tool_input/command").and_then(|c| c.as_str()).unwrap_or_default();
    // (not the member's own subagent: the member goes on after it)
    let own = event.get("agent_id").is_none_or(serde_json::Value::is_null);
    let last = ["quattro solve", "quattro done", "quattro join"].iter().any(|c| command.contains(c));
    let over = own && last && core.runs.is_over(session) && core.store.write(|tx| tx.unread(session, None))?.is_empty();
    if over && command.contains("--todo") && core.store.write(|tx| todo(tx, session))?.is_none() {
        let output = serde_json::json!({ "hookEventName": "PostToolUse", "additionalContext": prompt::NO_TODO });
        return Ok(serde_json::json!({ "hookSpecificOutput": output }));
    }
    Ok(if over { serde_json::json!({ "continue": false, "stopReason": "done" }) } else { serde_json::json!({}) })
}

/// The step that the session's post leaves to the boss.
fn todo(tx: &Tx, session: i64) -> rusqlite::Result<Option<String>> {
    let post = tx.session(session)?.map_or(Ok(None), |s| tx.post(s.post))?;
    Ok(post.and_then(|p| p.todo))
}

/// `quattro read`: the post as text; what waited for the session is its run's from now on, and done
/// only when that run ends well. `post`: another one, by its number.
async fn read(State(core): App, headers: HeaderMap, Query(q): Query<HashMap<String, String>>) -> Answer {
    let session = member(&core, &headers)?;
    let other = match (q.get("post"), core.store.write(|tx| tx.session(session))?) {
        (Some(n), Some(info)) => Some(called(&core, &info, n)?.id.0).filter(|id| *id != info.post),
        _ => None,
    };
    let text = core.store.write(|tx| -> anyhow::Result<_> {
        let info = tx.session(session)?.ok_or_else(|| anyhow::anyhow!("this session is over"))?;
        if other.is_none() {
            flow::take(tx, session)?;
        }
        Ok(run::thread(tx, &core.home, other.unwrap_or(info.post), &info, None)?.whole())
    });
    Ok(text.map_err(Error::Broken)?.into_response())
}

async fn live(State(core): App, Query(q): Query<HashMap<String, String>>, upgrade: WebSocketUpgrade) -> Answer {
    boss(&core, q.get("token").map(String::as_str))?;
    Ok(upgrade.on_upgrade(async move |socket| {
        if let Err(e) = follow(&core, socket).await {
            log(&format!("a live connection ended: {e:#}"));
        }
    }))
}

/// Sends what a client does not have, at once and after every change, for as long as it is there.
async fn follow(core: &Core, mut socket: WebSocket) -> anyhow::Result<()> {
    let mut changed = core.store.changed();
    let mut told = core.now.told.subscribe();
    let mut watch: Option<Watch> = None;
    let mut front = None;
    loop {
        // (what it is sent: rows, and with a new Watch also what its post's members are doing)
        let begins = tokio::select! {
            message = socket.recv() => match message {
                Some(Ok(Message::Text(text))) => {
                    let new: Watch = serde_json::from_str(&text)?;
                    front = new.front.then(|| front.take().unwrap_or_else(|| core.phone.in_front()));
                    watch = Some(new);
                    true
                }
                Some(Ok(Message::Close(_)) | Err(_)) | None => return Ok(()),
                Some(Ok(_)) => continue,
            },
            c = changed.changed() => {
                c?;
                false
            }
            line = told.recv() => {
                if let (Ok((post, now)), Some(w)) = (line, &watch)
                    && w.post == Some(Id(post))
                    && core.store.write(|tx| tx.project_of_post(post))?.is_some()
                    && !send(&mut socket, &Push::Now(now)).await
                {
                    return Ok(());
                }
                continue;
            }
        };
        let Some(w) = &mut watch else { continue };
        changed.borrow_and_update();
        let sync = core.store.sync(w)?;
        (w.db, w.since, w.post_since) = (Some(sync.db.clone()), sync.rev, sync.rev);
        let post = sync.post;
        let mut pushes = vec![Push::Sync(sync)];
        if let (true, Some(post)) = (begins, post) {
            pushes.extend(core.now.of(post.0).into_iter().map(Push::Now));
        }
        for push in &pushes {
            if !send(&mut socket, push).await {
                return Ok(());
            }
        }
    }
}

/// Whether the client is still there.
async fn send(socket: &mut WebSocket, push: &Push) -> bool {
    match serde_json::to_string(push) {
        Ok(text) => socket.send(Message::Text(text.into())).await.is_ok(),
        Err(_) => false,
    }
}
