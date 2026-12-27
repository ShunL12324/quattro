//! HTTP routes for project files, attachments, and Git changes, diffs, and commit graphs.

use anyhow::Context;
use axum::Json;
use axum::extract::{Path, Query, State};
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use serde_json::json;

use super::{ApiError, ApiResult, AppState, group, ok};

#[derive(Deserialize)]
pub(super) struct ChangesQuery {
    #[serde(default)]
    fresh: bool,
}

/// Every repository under the group's directory with its uncommitted files, unmerged worktree
/// commits and recent commits (read-only; git runs off the async runtime).
pub(super) async fn group_changes(
    State(app): AppState,
    Path(key): Path<String>,
    Query(q): Query<ChangesQuery>,
) -> ApiResult {
    let g = group(&app, &key)?;
    let dir = std::path::PathBuf::from(&g.cwd);
    let project_id = app.project_main_chat_id(g.id);
    let crate::changes::Snapshot { changes, stale, partial } = app.changes.get(project_id, dir, q.fresh).await?;
    let (roots, hidden) = app.placed(project_id, g.id, &changes)?;
    // (`placed`: the roots say whose they are; an older daemon does not)
    Ok(Json(json!({
        "roots": roots, "roots_hidden": hidden, "placed": true, "stale": stale, "partial": partial,
    })))
}

#[derive(Deserialize)]
pub(super) struct DiffQuery {
    root: String,
    /// working · ahead · a commit sha
    what: String,
    file: Option<String>,
}

pub(super) async fn group_diff(State(app): AppState, Path(key): Path<String>, Query(q): Query<DiffQuery>) -> ApiResult {
    let g = group(&app, &key)?;
    let dir = std::path::PathBuf::from(&g.cwd);
    let diff =
        tokio::task::spawn_blocking(move || crate::changes::diff(&dir, &q.root, &q.what, q.file.as_deref())).await??;
    ok(json!(diff))
}

#[derive(Deserialize)]
pub(super) struct GraphQuery {
    root: Option<String>,
    limit: Option<usize>,
    before: Option<String>,
}

pub(super) async fn group_graph(
    State(app): AppState,
    Path(key): Path<String>,
    Query(q): Query<GraphQuery>,
) -> ApiResult {
    let g = group(&app, &key)?;
    let dir = std::path::PathBuf::from(&g.cwd);
    let (card_owners, members) = {
        // (the repository is the project's: its branches come from the cards of all its threads)
        let project_id = app.project_main_chat_id(g.id);
        let db = app.db();
        let mut card_owners = std::collections::HashMap::new();
        for chat in std::iter::once(project_id).chain(db.threads(project_id)?.into_iter().map(|t| t.id)) {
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
pub(super) struct PathQuery {
    #[serde(default)]
    path: String,
    /// `/file`: `raw=1` sends the file's bytes, as they are (to download or open), instead of a
    /// text preview
    #[serde(default)]
    raw: Option<String>,
}

/// One folder of the group's directory (the side panel's file tree opens one level at a time).
pub(super) async fn group_tree(State(app): AppState, Path(key): Path<String>, Query(q): Query<PathQuery>) -> ApiResult {
    let g = group(&app, &key)?;
    let dir = std::path::PathBuf::from(&g.cwd);
    ok(tokio::task::spawn_blocking(move || crate::files::list(&dir, &q.path)).await??)
}

/// A file of the group's directory: for preview (`text: null` when it is too large or not text),
/// or with `raw=1` its bytes (crate::files::served).
pub(super) async fn group_file(
    State(app): AppState,
    Path(key): Path<String>,
    Query(q): Query<PathQuery>,
    headers: axum::http::HeaderMap,
) -> Result<Response, ApiError> {
    let g = group(&app, &key)?;
    let dir = std::path::PathBuf::from(&g.cwd);
    if matches!(q.raw.as_deref(), Some("1" | "true")) {
        let path = tokio::task::spawn_blocking(move || crate::files::inside(&dir, &q.path)).await??;
        return Ok(crate::files::served::file(&path, &headers).await?);
    }
    Ok(ok(tokio::task::spawn_blocking(move || crate::files::read(&dir, &q.path)).await??)?.into_response())
}

#[derive(Deserialize)]
pub(super) struct Upload {
    name: String,
}

/// Saves an attachment under `<cwd>/.quattro/attachments/` and returns its absolute path;
/// members read it from there like any other file.
pub(super) async fn upload_attachment(
    State(app): AppState,
    Path(key): Path<String>,
    Query(q): Query<Upload>,
    body: axum::body::Body,
) -> ApiResult {
    let g = group(&app, &key)?;
    let dir = crate::files::attachments::dir(std::path::Path::new(&g.cwd));
    let (path, size) = crate::files::uploads::save_upload(&dir, &q.name, body.into_data_stream()).await?;
    ok(json!({ "path": path.to_string_lossy().replace('\\', "/"), "size": size }))
}

#[derive(Deserialize)]
pub(super) struct AttachmentQuery {
    /// A stored name (`attachment:<name>` in a message) …
    name: Option<String>,
    /// … or the absolute path of an uploaded file (a message's attachment list).
    path: Option<String>,
}

/// An attachment's bytes, for previews and for opening it (only files in the group's attachments
/// folder, where uploads from the boss and the members are kept).
pub(super) async fn attachment(
    State(app): AppState,
    Path(key): Path<String>,
    Query(q): Query<AttachmentQuery>,
    headers: axum::http::HeaderMap,
) -> Result<Response, ApiError> {
    let g = group(&app, &key)?;
    let cwd = std::path::Path::new(&g.cwd);
    let path = match (q.name, q.path) {
        (Some(name), _) => crate::files::attachments::named(cwd, &name)?,
        (None, Some(path)) => {
            crate::files::attachments::not_network(&path)?;
            let dir = crate::files::attachments::dir(cwd).canonicalize()?;
            let path = std::path::Path::new(&path).canonicalize().context("no such attachment")?;
            if !path.starts_with(&dir) {
                return Err(anyhow::anyhow!("not an attachment of this project").into());
            }
            path
        }
        (None, None) => return Err(anyhow::anyhow!("name or path").into()),
    };
    Ok(crate::files::served::file(&path, &headers).await?)
}
