//! HTTP routes for a project's shared knowledge base (documents, versions, batches, and search).

use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, Query, State};
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use serde_json::json;

use super::{ApiError, ApiResult, AppState, ByQuery, group, ok, yes};
use crate::model::BOSS;

#[derive(Deserialize)]
pub(super) struct LibraryQuery {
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

/// The library's documents, one entry each. A member listing it has looked (its next wake-up lists
/// what changed after this).
pub(super) async fn library_index(
    State(app): AppState,
    Path(key): Path<String>,
    Query(q): Query<LibraryQuery>,
) -> ApiResult {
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
pub(super) async fn library_doc(
    State(app): AppState,
    Path(key): Path<String>,
    Query(q): Query<LibraryQuery>,
    headers: axum::http::HeaderMap,
) -> Result<Response, ApiError> {
    let g = group(&app, &key)?;
    let root = app.library_dir(g.id);
    if yes(&q.raw) {
        let path = crate::library::path(&root, &q.name)?;
        return Ok(crate::files::served::file(&path, &headers).await?);
    }
    Ok(ok(tokio::task::spawn_blocking(move || crate::library::read(&root, &q.name)).await??)?.into_response())
}

/// Writes a document: the request body is the file (for Markdown, the text below its header).
pub(super) async fn library_write(
    State(app): AppState,
    Path(key): Path<String>,
    Query(q): Query<LibraryQuery>,
    body: axum::body::Body,
) -> ApiResult {
    let g = group(&app, &key)?;
    use axum::body::HttpBody;
    if body.size_hint().lower() > crate::library::MAX_WRITE {
        crate::files::uploads::discard_rejected_body(body.into_data_stream()).await;
        return Err(crate::library::too_large().into());
    }
    let mode = crate::library::Mode::parse(&q.mode)?;
    let by = q.by.unwrap_or_else(|| BOSS.into());
    app.check_writer(g.id, &by)?;
    crate::library::normalize(&q.name)?;
    let body = if yes(&q.keep) {
        None
    } else {
        Some(
            crate::files::uploads::stage_body(
                &app.library_dir(g.id),
                body.into_data_stream(),
                Some(crate::library::MAX_WRITE),
            )
            .await?
            .0,
        )
    };
    let doc =
        tokio::task::spawn_blocking(move || app.library_write(g.id, &q.name, body, q.summary.as_deref(), &by, mode))
            .await??;
    ok(doc)
}

pub(super) async fn library_remove(
    State(app): AppState,
    Path(key): Path<String>,
    Query(q): Query<LibraryQuery>,
) -> ApiResult {
    let g = group(&app, &key)?;
    let by = q.by.unwrap_or_else(|| BOSS.into());
    ok(tokio::task::spawn_blocking(move || app.library_remove(g.id, &q.name, &by)).await??)
}

pub(super) async fn library_batch(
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

pub(super) async fn library_versions(
    State(app): AppState,
    Path(key): Path<String>,
    Query(q): Query<LibraryQuery>,
) -> ApiResult {
    let g = group(&app, &key)?;
    let root = app.library_dir(g.id);
    ok(tokio::task::spawn_blocking(move || crate::library::versions(&root, &q.name)).await??)
}

pub(super) async fn library_restore(
    State(app): AppState,
    Path(key): Path<String>,
    Query(q): Query<LibraryQuery>,
) -> ApiResult {
    let g = group(&app, &key)?;
    let by = q.by.unwrap_or_else(|| BOSS.into());
    ok(tokio::task::spawn_blocking(move || app.library_restore(g.id, &q.name, &q.version, &by)).await??)
}

pub(super) async fn library_search(
    State(app): AppState,
    Path(key): Path<String>,
    Query(q): Query<LibraryQuery>,
) -> ApiResult {
    let g = group(&app, &key)?;
    let root = app.library_dir(g.id);
    ok(tokio::task::spawn_blocking(move || crate::library::search(&root, &q.q)).await??)
}
