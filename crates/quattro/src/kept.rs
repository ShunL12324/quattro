//! `quattro note --keep`: what a member wants to know again on a task (known, decided, next step). An
//! engine shortens a member's memory in the middle of a long turn, to a tenth and less; what it read
//! before is gone, and it reads it again. The note comes back by itself right after that, and when
//! somebody starts afresh on the task. How each engine tells:
//! - Claude Code runs a command then (its SessionStart hook, `compact`) and adds what that prints;
//! - Codex reports the item `contextCompaction`: the note goes into the running turn;
//! - Antigravity says nothing, but the context it reports falls: the note goes in like a message.

use std::sync::Arc;

use anyhow::{Result, bail};
use axum::Json;
use axum::extract::{Path, Query, State};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::api::ApiResult;
use crate::app::App;
use crate::model::{BOSS, Card, Member};
use crate::store::Store;

/// Every member pays for it each time it comes back.
const MOST: usize = 2000;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Kept {
    pub by: String,
    pub text: String,
    pub at: String,
}

/// What `quattro note` takes for it.
// (not in `Cmd` itself: clap builds that in one function, whose variables in an unoptimised build
// nearly fill the 1 MB stack a program has on Windows)
#[derive(clap::Args)]
pub struct Own {
    /// Not progress but your own note on a task, instead of the one before (known, decided, next
    /// step). It comes back when your memory is shortened or you start afresh on the task
    #[arg(long, conflicts_with = "attach")]
    pub keep: bool,
    /// The task a kept note is on. Default: the one you have in progress
    #[arg(long, value_parser = crate::cli::card_id, requires = "keep")]
    pub card: Option<i64>,
    /// Print the notes kept on your tasks (run by a hook after a shortening)
    #[arg(long, hide = true, conflicts_with = "keep")]
    pub kept: bool,
}

/// Keeps the note on the card named, else on the one `by` has at hand.
pub fn keep(db: &Store, group: i64, by: &str, card: Option<i64>, text: &str) -> Result<Card> {
    let text = text.trim();
    let long = text.chars().count();
    if text.is_empty() {
        bail!("the note is empty");
    }
    if long > MOST {
        bail!(
            "the note has {long} characters, and at most {MOST} come back: name files and messages, do not copy them"
        );
    }
    let card = db.card(group, crate::work::meant(db, group, by, card)?)?;
    db.keep(card.id, by, text)?;
    Ok(card)
}

/// The notes on a member's tasks until it hands them in (also on one still listed as to do: whoever
/// keeps a note has begun), each with the task's checkpoints. Afresh: only
/// those it does not know, all of them in a new conversation, else what somebody else left.
fn notes(db: &Store, member: &Member, afresh: bool) -> Result<Option<String>> {
    let cards = db.cards(member.group_id)?;
    let mine = |c: &&Card| c.assignee.as_deref() == Some(&member.name) && c.status != "done" && !c.handed_in();
    let mut s = String::new();
    for c in cards.iter().filter(mine) {
        let Some(k) = db.kept(c.id)? else { continue };
        if afresh && member.session_id.is_some() && k.by == member.name {
            continue;
        }
        s.push_str(&format!("#card-{} {}\n", c.id, c.title));
        crate::outcome::numbered(&c.checkpoints).iter().for_each(|p| s.push_str(&format!("  {p}\n")));
        s.push_str(&format!("{}\n{}\n\n", head(&k), k.text));
    }
    Ok((!s.is_empty()).then_some(s))
}

/// Whose note, and how old.
pub fn head(k: &Kept) -> String {
    let ago = crate::right_now::ago(&k.at);
    format!("Note kept by {}{}:", k.by, if ago.is_empty() { ago } else { format!(" {ago} ago") })
}

/// For a member whose memory was shortened just now.
pub fn after_shortening(db: &Store, member: &Member) -> Result<Option<String>> {
    Ok(notes(db, member, false)?.map(|n| {
        format!(
            "[quattro] Your memory was shortened just now. What you kept for yourself, perhaps older than your last \
             steps:\n\n{n}"
        )
    }))
}

/// For the message a member is woken with, when it starts afresh on a task.
pub fn at_start(db: &Store, member: &Member) -> Result<Option<String>> {
    Ok(notes(db, member, true)?.map(|n| format!("## Kept on your tasks\n{n}")))
}

#[derive(Deserialize)]
pub struct New {
    by: Option<String>,
    card: Option<i64>,
    text: String,
}

pub async fn write(State(app): State<Arc<App>>, Path(key): Path<String>, Json(b): Json<New>) -> ApiResult {
    let g = crate::api::group(&app, &key)?;
    let card = keep(&app.db(), g.id, b.by.as_deref().unwrap_or(BOSS), b.card, &b.text)?;
    Ok(Json(serde_json::to_value(card)?))
}

#[derive(Deserialize)]
pub struct Whose {
    member: String,
}

/// What a member's hook prints after a shortening.
pub async fn again(State(app): State<Arc<App>>, Path(key): Path<String>, Query(q): Query<Whose>) -> ApiResult {
    let g = crate::api::group(&app, &key)?;
    let db = app.db();
    let member = db.member_by_name(g.id, &q.member)?;
    Ok(Json(json!({ "text": after_shortening(&db, &member)? })))
}

pub async fn of_card(State(app): State<Arc<App>>, Path((key, id)): Path<(String, i64)>) -> ApiResult {
    let g = crate::api::group(&app, &key)?;
    let db = app.db();
    db.card(g.id, id)?;
    Ok(Json(db.kept(id)?.map_or(Value::Null, |k| json!(k))))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::outcome::Tick;
    use crate::store::{CardPatch, MemberConfig};

    /// One note per task, the newest; it comes back to whoever has the task, until that is handed in.
    #[test]
    fn a_note_comes_back_after_a_shortening_and_at_a_fresh_start() {
        let db = Store::memory();
        let g = db.create_group("demo", "/p").unwrap().id;
        let on = MemberConfig { engine: Some("claude".into()), ..Default::default() };
        let [kai, mira] = ["kai", "mira"].map(|name| db.create_member(g, name, false, &on).unwrap());
        let card = db.create_card(g, "Links", "- [ ] a\n- [ ] b", Some("kai"), "boss", None, &[]).unwrap().0.id;
        let to = |patch: CardPatch| db.update_card(g, card, &patch).unwrap();
        assert!(keep(&db, g, "kai", None, "x").is_err(), "no task in progress");
        // named, a task can have one before it is moved to doing, and it comes back all the same
        keep(&db, g, "kai", Some(card), "early").unwrap();
        assert!(after_shortening(&db, &kai).unwrap().unwrap().contains("early"));
        to(CardPatch { status: Some("doing".into()), ..Default::default() });

        keep(&db, g, "kai", None, "old").unwrap();
        keep(&db, g, "kai", None, " next: the list ").unwrap();
        db.tick(g, card, &Tick { points: vec![1], off: false, add: None }).unwrap();
        let back = after_shortening(&db, &kai).unwrap().unwrap();
        assert!(back.contains("Links\n  1. [x] a\n  2. [ ] b\n"), "{back}");
        assert!(back.contains("next: the list\n") && !back.contains("old\n"), "{back}");
        assert_eq!(crate::prompts::non_english(&back), None);

        // in the message it is woken with only while it has no conversation, or what another left
        assert!(at_start(&db, &kai).unwrap().unwrap().contains("next: the list"));
        db.set_session(kai.id, Some("s")).unwrap();
        assert_eq!(at_start(&db, &db.member(kai.id).unwrap()).unwrap(), None);
        to(CardPatch { assignee: Some("mira".into()), ..Default::default() });
        db.set_session(mira.id, Some("s")).unwrap();
        assert!(at_start(&db, &db.member(mira.id).unwrap()).unwrap().unwrap().contains("kept by kai"));
        assert_eq!(after_shortening(&db, &kai).unwrap(), None);

        assert!(keep(&db, g, "mira", None, &"x".repeat(MOST + 1)).is_err());
        to(CardPatch { status: Some("done".into()), ..Default::default() });
        assert_eq!(after_shortening(&db, &mira).unwrap(), None);
    }
}
