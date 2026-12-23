//! The core over HTTP, as contract/README.md says; `/hook`, `/read` and `/folder` are for its
//! own sessions.

use std::collections::HashMap;
use std::sync::Arc;

use axum::Router;
use axum::body::Bytes;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use tower_http::cors::CorsLayer;

use crate::contract::*;
use crate::core::Core;
use crate::flow::{self, Error, refuse};
use crate::model::Who;
use crate::{log, run};

type App = State<Arc<Core>>;
type Answer = Result<Response, Error>;

pub fn router(core: Arc<Core>) -> Router {
    Router::new()
        .route("/sync", get(sync))
        .route("/live", get(live))
        .route("/do", post(act))
        .route("/health", get(health))
        .route("/quit", post(quit))
        .route("/hook", post(hook))
        .route("/read", post(read))
        .route("/folder", post(folder))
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
    };
    Ok(json(StatusCode::OK, &core.store.sync(&watch)?))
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
        if matches!(does, Some("branch" | "done")) && !fields.contains_key("work") {
            fields.insert("work".into(), its_piece(&core, id)?.into());
        }
    }
    let request: Request = serde_json::from_value(request).map_err(bad)?;
    let did = match request.act {
        Act::Branch { .. } | Act::Done { .. } | Act::Merge { .. } => {
            tokio::task::spawn_blocking(move || core.pieces.act(&core.store, who, &request))
                .await
                .map_err(|e| Error::Broken(e.into()))??
        }
        _ => flow::act(&core.store, who, &request)?,
    };
    Ok(json(StatusCode::OK, &did))
}

/// The piece the session's run is about.
fn its_piece(core: &Core, session: i64) -> Result<i64, Error> {
    let work = core.store.write(|tx| tx.open_turn(session))?.and_then(|(_, work)| work);
    work.ok_or_else(|| refuse(Refusal::Invalid, "this turn is about the post itself, not about a piece of work"))
}

/// Where the owner changes files for the piece its run is about.
async fn folder(State(core): App, headers: HeaderMap) -> Answer {
    let work = its_piece(&core, member(&core, &headers)?)?;
    let folder = core.store.write(|tx| tx.tree(work))?.and_then(|t| t.folder);
    Ok(folder.ok_or_else(|| refuse(Refusal::NotFound, "the piece has no folder"))?.into_response())
}

/// The app asks whether the core is there.
async fn health(State(core): App, headers: HeaderMap) -> Answer {
    boss(&core, bearer(&headers))?;
    Ok(StatusCode::OK.into_response())
}

async fn quit(State(core): App, headers: HeaderMap) -> Answer {
    boss(&core, bearer(&headers))?;
    // (after this answer has gone out)
    tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        core.quit.notify_one();
    });
    Ok(StatusCode::NO_CONTENT.into_response())
}

/// What an engine tells about a session's run.
async fn hook(State(core): App, headers: HeaderMap, body: Bytes) -> Answer {
    let session = member(&core, &headers)?;
    if let Ok(event) = serde_json::from_slice(&body) {
        core.runs.hook(session, event);
    }
    Ok(json(StatusCode::OK, &serde_json::json!({})))
}

/// `quattro read`: the post as text; what waited for the session is its run's from now on, and done
/// only when that run ends well.
async fn read(State(core): App, headers: HeaderMap) -> Answer {
    let session = member(&core, &headers)?;
    let text = core.store.write(|tx| -> anyhow::Result<_> {
        let info = tx.session(session)?.ok_or_else(|| anyhow::anyhow!("this session is over"))?;
        flow::take(tx, session)?;
        Ok(run::thread(tx, &info, None)?.whole())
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
    loop {
        // (what it is sent: rows, and with a new Watch also what its post's members are doing)
        let begins = tokio::select! {
            message = socket.recv() => match message {
                Some(Ok(Message::Text(text))) => {
                    watch = Some(serde_json::from_str(&text)?);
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
        let mut pushes = vec![Push::Sync(sync)];
        if let (true, Some(post)) = (begins, w.post) {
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
