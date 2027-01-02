//! HTTP routes for task cards, checkpoints, plans, proofs, merges, worktrees, and current status.

use axum::Json;
use axum::extract::{Path, Query, State};
use serde::Deserialize;
use serde_json::json;

use super::groups::GroupQuery;
use super::{ApiResult, AppState, group, ok};
use crate::model::BOSS;
use crate::store::CardPatch;

pub(super) async fn list_cards(
    State(app): AppState,
    Path(key): Path<String>,
    Query(q): Query<GroupQuery>,
) -> ApiResult {
    let g = group(&app, &key)?;
    let cards = { if q.light { app.db().cards_light(g.id)? } else { app.db().cards(g.id)? } };
    ok(cards)
}

#[derive(Deserialize)]
pub(super) struct MergeCard {
    by: String,
    branch: Option<String>,
    repo: Option<String>,
}

pub(super) async fn merge_card(
    State(app): AppState,
    Path((key, id)): Path<(String, i64)>,
    Json(b): Json<MergeCard>,
) -> ApiResult {
    let g = group(&app, &key)?;
    let report = tokio::task::spawn_blocking(move || {
        crate::checks::facts::merge(&app, &g, id, &b.by, b.branch.as_deref(), b.repo.as_deref())
    })
    .await??;
    ok(report)
}

#[derive(Deserialize)]
pub(super) struct NowFor {
    member: String,
}

/// How the work stands, for a member (`quattro now`).
pub(super) async fn right_now(State(app): AppState, Path(key): Path<String>, Query(q): Query<NowFor>) -> ApiResult {
    let g = group(&app, &key)?;
    let me = app.member(g.id, &q.member)?;
    let text = crate::work::right_now::text(&app.db(), &g, &me, true)?;
    ok(json!({ "text": text }))
}

/// The steps of a thread as `quattro plan` prints them (crate::work::plan).
pub(super) async fn show_plan(State(app): AppState, Path(key): Path<String>) -> ApiResult {
    let g = group(&app, &key)?;
    let cards = app.db().cards_light(g.id)?;
    ok(json!({ "text": crate::work::plan::show(&cards, g.project_id.is_some()) }))
}

#[derive(Deserialize)]
pub(super) struct PlanText {
    by: Option<String>,
    text: String,
}

/// Writes, changes and drops steps, all that the text says or nothing. Says what became of each line.
pub(super) async fn write_plan(State(app): AppState, Path(key): Path<String>, Json(b): Json<PlanText>) -> ApiResult {
    let g = group(&app, &key)?;
    let by = b.by.as_deref().unwrap_or(BOSS);
    ok(json!({ "text": crate::work::plan::write(&app, &g, by, &b.text)? }))
}

pub(super) async fn show_card(State(app): AppState, Path((key, id)): Path<(String, i64)>) -> ApiResult {
    let g = group(&app, &key)?;
    ok(app.db().card(g.id, id)?)
}

#[derive(Deserialize)]
pub(super) struct NewCard {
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

pub(super) async fn create_card(State(app): AppState, Path(key): Path<String>, Json(b): Json<NewCard>) -> ApiResult {
    let g = group(&app, &key)?;
    let by = b.by.as_deref().unwrap_or(BOSS);
    ok(app.create_card(g.id, by, &b.title, &b.body, b.assignee.as_deref(), b.parent, &b.after)?)
}

#[derive(Deserialize)]
pub(super) struct CardChange {
    /// Who changes it (default: the boss, as the app does).
    by: Option<String>,
    #[serde(flatten)]
    patch: CardPatch,
}

pub(super) async fn update_card(
    State(app): AppState,
    Path((key, id)): Path<(String, i64)>,
    Json(b): Json<CardChange>,
) -> ApiResult {
    let g = group(&app, &key)?;
    let by = b.by.unwrap_or(BOSS.into());
    ok(tokio::task::spawn_blocking(move || crate::checks::facts::change(&app, &g, &by, id, b.patch)).await??)
}

#[derive(Deserialize)]
pub(super) struct PutAway {
    by: Option<String>,
    #[serde(default)]
    cards: Vec<i64>,
    /// Also all before this card, or closed before this day.
    before: Option<String>,
    /// Takes them back.
    #[serde(default)]
    back: bool,
}

/// Puts closed cards away or takes them back. Says which changed.
pub(super) async fn archive_cards(State(app): AppState, Path(key): Path<String>, Json(b): Json<PutAway>) -> ApiResult {
    let g = group(&app, &key)?;
    let by = b.by.as_deref().unwrap_or(BOSS);
    ok(app.archive_cards(g.id, by, &b.cards, b.before.as_deref(), b.back)?)
}

#[derive(Deserialize)]
pub(super) struct Ticked {
    by: Option<String>,
    /// Default: the one `by` has at hand.
    card: Option<i64>,
    #[serde(flatten)]
    tick: crate::tasks::checkpoints::Tick,
}

pub(super) async fn tick(State(app): AppState, Path(key): Path<String>, Json(b): Json<Ticked>) -> ApiResult {
    let g = group(&app, &key)?;
    ok(app.tick(g.id, b.by.as_deref().unwrap_or(BOSS), b.card, &b.tick)?)
}

/// What Quattro knew each time the card was handed in, merged or closed, the newest first
/// (crate::checks::facts::Proof). It stays as it was: afterwards the branch may be gone.
pub(super) async fn card_facts(State(app): AppState, Path((key, id)): Path<(String, i64)>) -> ApiResult {
    let g = group(&app, &key)?;
    app.db().card(g.id, id)?;
    ok(app.db().proofs(g.id, Some(id))?)
}

/// The newest of these for every card of the chat. Only the app 0.1.91 asks for it: it stays for a computer that
/// still runs that one.
pub(super) async fn all_facts(State(app): AppState, Path(key): Path<String>) -> ApiResult {
    let g = group(&app, &key)?;
    ok(app.db().proofs(g.id, None)?)
}

#[derive(Deserialize)]
pub(super) struct LeftQuery {
    card: Option<i64>,
}

/// What of a card (or of all of the chat) is not merged or not committed now, before it is closed.
pub(super) async fn left(State(app): AppState, Path(key): Path<String>, Query(q): Query<LeftQuery>) -> ApiResult {
    let g = group(&app, &key)?;
    ok(tokio::task::spawn_blocking(move || crate::checks::facts::left(&app, &g, q.card)).await??)
}

#[derive(Deserialize)]
pub(super) struct CardWorktree {
    by: String,
    /// The branch and folder name after `<card>-` (default: from the title).
    slug: Option<String>,
    /// Repository path inside the project folder (for folders with several repositories).
    repo: Option<String>,
}

/// The card's worktree and branch, made when missing (crate::merge::make_worktree).
pub(super) async fn card_worktree(
    State(app): AppState,
    Path((key, id)): Path<(String, i64)>,
    Json(b): Json<CardWorktree>,
) -> ApiResult {
    let g = group(&app, &key)?;
    let made = tokio::task::spawn_blocking(move || {
        crate::merge::make_worktree(&app, &g, id, &b.by, b.slug.as_deref(), b.repo.as_deref())
    })
    .await??;
    ok(made)
}

#[derive(Deserialize)]
pub(super) struct Keep {
    by: Option<String>,
    card: Option<i64>,
    text: String,
}

/// A member's note for itself on a task (crate::work::kept).
pub(super) async fn keep_note(State(app): AppState, Path(key): Path<String>, Json(b): Json<Keep>) -> ApiResult {
    let g = group(&app, &key)?;
    ok(crate::work::kept::keep(&app.db(), g.id, b.by.as_deref().unwrap_or(BOSS), b.card, &b.text)?)
}

#[derive(Deserialize)]
pub(super) struct KeptQuery {
    member: String,
}

/// What a member's hook prints after a shortening.
pub(super) async fn kept_notes(State(app): AppState, Path(key): Path<String>, Query(q): Query<KeptQuery>) -> ApiResult {
    let g = group(&app, &key)?;
    let db = app.db();
    let member = db.member_by_name(g.id, &q.member)?;
    ok(json!({ "text": crate::work::kept::after_shortening(&db, &member)? }))
}

pub(super) async fn card_note(State(app): AppState, Path((key, id)): Path<(String, i64)>) -> ApiResult {
    let g = group(&app, &key)?;
    let db = app.db();
    db.card(g.id, id)?;
    ok(db.kept(id)?)
}
