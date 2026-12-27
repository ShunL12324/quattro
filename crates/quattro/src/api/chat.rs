//! HTTP routes for chat messages, open decisions, and reading unseen messages.

use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, Query, State};
use serde::Deserialize;
use serde_json::{Value, json};

use super::{ApiResult, AppState, group, ok};
use crate::app::App;
use crate::model::BOSS;
use crate::store::MessageExtra;

#[derive(Deserialize)]
pub(super) struct Page {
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

pub(super) async fn list_messages(State(app): AppState, Path(key): Path<String>, Query(q): Query<Page>) -> ApiResult {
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

/// Decisions still waiting on the boss (independent of how much chat the client has loaded).
pub(super) async fn list_asks(State(app): AppState, Path(key): Path<String>) -> ApiResult {
    let g = group(&app, &key)?;
    ok(app.db().open_asks(g.id)?)
}

#[derive(Deserialize)]
pub(super) struct NewMessage {
    sender: Option<String>,
    #[serde(default)]
    pub(super) text: String,
    #[serde(flatten)]
    pub(super) extra: MessageExtra,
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
    pub(super) fn sent_from(
        &mut self,
        app: &Arc<App>,
        device: Option<axum::Extension<crate::remote::host::FromDevice>>,
    ) {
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

pub(super) async fn post_message(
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
                tokio::task::spawn_blocking(move || crate::checks::facts::post(&app, &g, &sender, &text, &extra))
                    .await??
            }
        }
    };
    let mut out = serde_json::to_value(&m)?;
    let (now, later) = app.db().wakes_whom(m.id)?;
    out["wakes"] = json!(now);
    out["later"] = json!(later);
    out["could_ask"] = json!(app.could_ask(&g, &m));
    // (a task handed in: what of it is not ticked, for who sent it)
    let step = m.meta.as_ref().map(|v| &v["step"]).filter(|s| s["kind"] == "finished");
    if let Some(id) = step.and_then(|s| s["card"].as_i64()) {
        let points = app.db().card(g.id, id)?.checkpoints;
        let numbered = crate::tasks::checkpoints::numbered(&points).into_iter().zip(&points);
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

#[derive(Deserialize)]
pub(super) struct ReadReq {
    member: String,
    limit: Option<i64>,
}

pub(super) async fn read_unseen(State(app): AppState, Path(key): Path<String>, Json(b): Json<ReadReq>) -> ApiResult {
    let g = group(&app, &key)?;
    let m = app.member(g.id, &b.member)?;
    let (messages, omitted) = app.read_unseen(m.id, b.limit.unwrap_or(50).clamp(1, 500))?;
    ok(json!({ "messages": messages, "omitted": omitted }))
}
