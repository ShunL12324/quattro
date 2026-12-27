//! The work is what wakes a member, the chat is where it is told. A thread is one matter, with a
//! goal, an owner (its lead) and a state (Store::work). It holds the tasks for it: the cards, each
//! with an owner of its own. Headquarters (the project's main chat) holds tasks too.
//!
//! Who is woken at once:
//! - by the boss: always, as in any chat;
//! - by what a member says about the work (`quattro done | question | answer | problem | back`,
//!   [`Said`]): whom it is for ([`plan`]);
//! - by the owner's plain words to a member: the owner hands out the work;
//! - by a card given, freed or finished, a wake-up, a thread waited on that has its result.
//!
//! Progress (`quattro note`) wakes nobody. Any other plain sentence to a member is held back
//! ([`HELD`]): it comes along with the next thing that wakes them, or wakes them itself then. So
//! nothing said to somebody is lost, whatever it was called.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use anyhow::{Context, Result, bail};
use serde_json::json;
use tokio::sync::Notify;

use crate::app::App;
use crate::changes::{Changes, MAX_ROOTS, Placed, Root, Shared};
use crate::coded::{Notice, coded};
use crate::model::{
    BOSS, Card, CardOpen, CardResult, Event, Group, Member, Message, Note, Said, SaidKind, Shares, ThreadWork,
};
use crate::outcome::Tick;
use crate::store::{CardPatch, MessageExtra, Store};

/// How long a plain sentence waits for something else to wake its member.
pub const HELD: Duration = Duration::from_secs(600);
/// How long a thread with a goal may be at rest before its owner is told, once.
const STILL: Duration = Duration::from_secs(600);
/// How often threads at rest are looked for …
const LOOK_EVERY: Duration = Duration::from_secs(60);
/// … and, every so many looks, threads that change the same files.
const FILES_EVERY: u32 = 3;
/// How soon a message moved back wakes who answers for its chat.
const BACK: Duration = Duration::from_secs(5);
/// How much of a progress note is kept as the thread's line.
const LINE: usize = 200;
/// How much of a message's beginning is kept with what is open on a card.
const OPENING: usize = 160;
/// How much of the line that hands a task in is kept as its result: a long sentence, not a paragraph.
const RESULT: usize = 300;

/// What a member's words about the work do.
pub struct Plan {
    /// Whom they wake.
    pub to: Vec<String>,
    /// The card they are about, and what is open on it from now on (`None`: nothing).
    card: Option<(i64, Option<SaidKind>)>,
    /// The thread's line from now on.
    line: bool,
    /// They state what came of the whole thread.
    pub reached: bool,
    pub said: Said,
}

/// Works out what `sender`'s words about the work do, before they are posted. `mentions`: the
/// members they name.
pub fn plan(
    db: &Store,
    group: &Group,
    members: &[Member],
    sender: &str,
    said: &Said,
    mentions: &[String],
) -> Result<Plan> {
    let owner = members.iter().find(|m| m.is_lead).context("nobody answers for this chat")?.name.clone();
    let own = sender == owner;
    let all = mentions.iter().any(|n| n == "all");
    let named: Vec<String> =
        members.iter().map(|m| &m.name).filter(|n| *n != sender && (all || mentions.contains(n))).cloned().collect();
    let mut said = said.clone();
    let card = |id: i64| -> Result<Card> { db.card(group.id, id) };
    let to_boss = "you answer for the work here: what you cannot settle goes to the boss with `quattro ask`";
    let (to, open) = match said.kind {
        SaidKind::Note => (vec![], None),
        SaidKind::Finished => {
            if own && (group.project.is_none() || said.card.is_some()) {
                bail!("you close tasks here yourself: `quattro card move N done` (or `quattro merge N`)");
            }
            if own {
                let cards = db.cards_light(group.id)?;
                let open: Vec<_> =
                    cards.iter().filter(|c| c.status != "done").map(|c| format!("#card-{}", c.id)).collect();
                if !open.is_empty() {
                    bail!(
                        "your `done` states the result of the whole thread, and these tasks are open: {}. Finish or \
                         drop them first; you close a task with `quattro card move N done` (or `quattro merge N`)",
                        open.join(", ")
                    );
                }
            } else if said.card.is_none() {
                // the task at hand, else the one handed in (this says more of it), else the one not begun,
                // when that is clear
                let cards = db.cards_light(group.id)?;
                said.card = match at_hand(db, group.id, &cards, sender)? {
                    AtHand::One(id) => Some(id),
                    AtHand::Several => None,
                    AtHand::Nothing => {
                        let handed_in = only_one(&cards, sender, |c| c.status == "doing");
                        let first = handed_in.or_else(|| only_one(&cards, sender, |c| c.status == "todo"));
                        first.filter(|(_, only)| *only).map(|(id, _)| id)
                    }
                };
            }
            if let Some(id) = said.card {
                let c = card(id)?;
                if c.assignee.as_deref() != Some(sender) {
                    bail!("#card-{id} is not yours: {}", c.assignee.as_deref().unwrap_or("nobody has it"));
                }
                if c.status == "done" {
                    bail!("#card-{id} is done already");
                }
            }
            (if own { vec![] } else { vec![owner] }, Some(SaidKind::Finished))
        }
        SaidKind::Question if named.is_empty() && own => {
            bail!("name whom you ask: `quattro question NAME \"…\"`; {to_boss}")
        }
        SaidKind::Question if named.is_empty() => (vec![owner], Some(SaidKind::Question)),
        SaidKind::Question => (named, Some(SaidKind::Question)),
        SaidKind::Problem if own => bail!("{to_boss}"),
        SaidKind::Problem => (vec![owner], Some(SaidKind::Problem)),
        SaidKind::SentBack => {
            if !own {
                bail!("only {owner}, who answers for the work here, sends a task back");
            }
            let id = said.card.context("which task goes back?")?;
            let to = card(id)?.assignee.with_context(|| format!("#card-{id} has nobody to go back to"))?;
            if to == sender {
                bail!("#card-{id} is your own task");
            }
            (vec![to], Some(SaidKind::SentBack))
        }
        SaidKind::Answer => {
            let id = said.answers.context("which message do you answer?")?;
            // An open question stays in the original transcript when its card moves.
            let on = db.cards_light(group.id)?.into_iter().find(|c| c.open.as_ref().is_some_and(|o| o.message == id));
            let asker = match on.as_ref().and_then(|c| c.open.as_ref()).filter(|o| o.kind == SaidKind::Question) {
                Some(o) => db.member_by_name(group.id, &o.by)?.name,
                None => db.message(group.id, id)?.sender,
            };
            if asker == sender || !members.iter().any(|m| m.name == asker) {
                bail!("#{id} is not a member's question");
            }
            if let Some(c) = on {
                if said.card.is_some_and(|card| card != c.id) {
                    bail!("#{id} belongs to #card-{}", c.id);
                }
                said.card = Some(c.id);
            }
            (vec![asker], None)
        }
    };
    let card = match (said.card, said.kind) {
        (None, _) | (_, SaidKind::Note) => None,
        (Some(id), _) => {
            card(id)?;
            Some((id, open))
        }
    };
    let line = matches!(said.kind, SaidKind::Note | SaidKind::Finished | SaidKind::Problem);
    let reached = own && said.kind == SaidKind::Finished;
    Ok(Plan { to, card, line, reached, said })
}

/// The first of their cards like this, and whether it is the only one.
fn only_one(cards: &[Card], who: &str, like: impl Fn(&Card) -> bool) -> Option<(i64, bool)> {
    let mut mine = cards.iter().filter(|c| c.assignee.as_deref() == Some(who) && c.children.is_empty() && like(c));
    mine.next().map(|c| (c.id, mine.next().is_none()))
}

/// What a member means who names no task.
enum AtHand {
    One(i64),
    Several,
    Nothing,
}

/// Of their cards in progress and not handed in: the only one, or the one their turn works on.
fn at_hand(db: &Store, group: i64, cards: &[Card], who: &str) -> Result<AtHand> {
    let open = |c: &Card| c.status == "doing" && !c.handed_in();
    Ok(match only_one(cards, who, open) {
        None => AtHand::Nothing,
        Some((id, true)) => AtHand::One(id),
        Some(_) => {
            let turn = db.turn_of(group, who)?.and_then(|(_, card)| card);
            only_one(cards, who, |c| open(c) && Some(c.id) == turn).map_or(AtHand::Several, |(id, _)| AtHand::One(id))
        }
    })
}

/// The card a question to the boss is about: the one named, else the one the asker has at hand.
pub fn asked_on(db: &Store, group: i64, asker: &str, card: Option<i64>) -> Result<Option<i64>> {
    let cards = db.cards_light(group)?;
    match card {
        Some(id) if !cards.iter().any(|c| c.id == id) => bail!("#card-{id} is not a task of this chat"),
        Some(id) => Ok(Some(id)),
        None => Ok(match at_hand(db, group, &cards, asker)? {
            AtHand::One(id) => Some(id),
            _ => None,
        }),
    }
}

/// `quattro tick`: the card named, else the one `by` has at hand. A turn works on what it ticks, and
/// a card of their own with something true in it has begun.
pub fn tick(db: &Store, group: i64, by: &str, card: Option<i64>, tick: &Tick) -> Result<Card> {
    let id = match card {
        Some(id) => id,
        None => match at_hand(db, group, &db.cards_light(group)?, by)? {
            AtHand::One(id) => id,
            AtHand::Several => bail!("you have several tasks in progress: say which with --card N"),
            AtHand::Nothing => bail!("you have no task in progress: say which one with --card N"),
        },
    };
    let mut card = db.tick(group, id, tick)?;
    let begun = !tick.off && !tick.points.is_empty() && card.assignee.as_deref() == Some(by);
    if begun && card.status == "todo" && card.children.is_empty() {
        let doing = CardPatch { status: Some("doing".into()), ..Default::default() };
        card = db.update_card(group, id, &doing)?;
    }
    db.turn_does(group, by, &card, true)?;
    Ok(card)
}

/// How a message begins: its first line with words, as plain text, without whom it is for.
fn opening(text: &str, most: usize) -> String {
    let text = crate::im::text::plain(text, crate::im::text::Words::new("en"));
    // (what stands for a heading, a list, a quote or code)
    let mark = |c: char| c.is_whitespace() || "▍│•-*+>".contains(c);
    let mut lines = text.lines().map(|l| crate::app::title_line(l.trim_start_matches(mark)));
    let line = lines.find(|l| !l.is_empty()).unwrap_or_default();
    match line.char_indices().nth(most) {
        Some((cut, _)) => format!("{}…", line[..cut].trim_end()),
        None => line,
    }
}

/// What the plan changes beside the chat, once its message is there. Returns the card as it is now.
pub fn carry_out(db: &Store, plan: &Plan, message: &Message) -> Result<Option<Card>> {
    if plan.line {
        let line = message.text.lines().find(|l| !l.trim().is_empty()).unwrap_or_default();
        let text = line.trim().chars().take(LINE).collect();
        db.set_note(message.group_id, &Note { who: message.sender.clone(), text, at: message.created_at.clone() })?;
    }
    let result = || CardResult {
        text: opening(&message.text, RESULT),
        message: message.id,
        by: message.sender.clone(),
        at: message.created_at.clone(),
    };
    if plan.reached {
        db.set_reached(message.group_id, Some(&result()))?;
    }
    let Some((id, open)) = plan.card else { return Ok(None) };
    if matches!(open, Some(SaidKind::Finished | SaidKind::SentBack)) {
        let c = db.card(message.group_id, id)?;
        if c.status != "doing" && c.children.is_empty() {
            let doing = CardPatch { status: Some("doing".into()), ..Default::default() };
            db.update_card(message.group_id, id, &doing)?;
        }
        let result = (open == Some(SaidKind::Finished)).then(result);
        // (a message without words says nothing)
        db.set_card_result(id, result.as_ref().filter(|r| !r.text.is_empty()))?;
    }
    let open = open.map(|kind| CardOpen {
        kind,
        by: message.sender.clone(),
        message: message.id,
        text: opening(&message.text, OPENING),
        at: message.created_at.clone(),
    });
    db.set_card_open(message.group_id, id, open.as_ref())?;
    Ok(Some(db.card(message.group_id, id)?))
}

/// Whether whom `sender` only names is woken later ([`HELD`]), in this chat: not by who answers for
/// it, nor by the project's lead, who may pass something on.
pub fn holds(db: &Store, group: &Group, members: &[Member], sender: &str) -> Result<bool> {
    if !members.iter().any(|m| m.name == sender && !m.is_lead) {
        return Ok(false);
    }
    Ok(db.lead(group.project.unwrap_or(group.id))?.name != sender)
}

/// Where a message of the boss's goes.
#[derive(Default, Clone, serde::Deserialize)]
pub struct To {
    /// An open thread of the project (or its main chat); else a new one, with the rest of this.
    pub thread: Option<i64>,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub goal: String,
    pub owner: Option<String>,
    #[serde(default)]
    pub after: Vec<i64>,
    /// Cards of the chat it comes from that go with it.
    #[serde(default)]
    pub cards: Vec<i64>,
}

/// What a message's `meta` says about its place while it is in no other thread.
const ABOUT_PLACE: &[&str] = &["moved_back", "where", "stays"];

pub(crate) fn check_unmoved(m: &Message) -> Result<()> {
    if m.meta.as_ref().is_some_and(|v| v.get("moved_to").is_some()) {
        let id = m.id;
        return Err(coded("already_moved", json!({ "id": id }), format!("#{id} was moved already")));
    }
    Ok(())
}

pub(crate) fn link_move(db: &Store, source: &Message, copy: &Message) -> Result<Message> {
    db.unroute(source.id)?;
    for gone in ABOUT_PLACE {
        db.set_message_meta(source.group_id, source.id, gone, None)?;
    }
    let to = json!({ "thread": copy.group_id, "message": copy.id });
    db.set_message_meta(source.group_id, source.id, "moved_to", Some(to))
}

impl App {
    /// Changes what a thread is for, who answers for it (they are told) or what it waits on.
    pub fn update_work(
        &self,
        thread: i64,
        by: &str,
        goal: Option<&str>,
        owner: Option<&str>,
        after: Option<&[i64]>,
    ) -> Result<ThreadWork> {
        self.may_steer(thread, by)?;
        let lead = self.db().lead(thread)?;
        let new = owner.map(|o| self.member(thread, o)).transpose()?.filter(|m| m.id != lead.id);
        self.db().set_work(thread, goal, after, new.as_ref().map(|m| m.id))?;
        if let Some(new) = &new {
            let members = self.db().members(thread)?;
            for m in &members {
                self.emit_member(m);
            }
            self.notify(thread, Notice::thread_owner(by, &new.name, &lead.name), &[&new.name]);
        } else if by == BOSS
            && let Some(goal) = goal.map(str::trim).filter(|g| !g.is_empty())
        {
            self.notify(thread, Notice::thread_goal(&lead.name, goal), &[&lead.name]);
        }
        self.mark(thread);
        let db = self.db();
        let g = db.group(thread)?;
        db.work(&g)?.context("only a thread has a goal and an owner of its own: this is the Main thread")
    }

    fn give_thread(&self, thread: i64, to: &Member) -> Result<()> {
        let members = {
            let db = self.db();
            db.set_work(thread, None, None, Some(to.id))?;
            db.members(thread)?
        };
        for m in &members {
            self.emit_member(m);
        }
        Ok(())
    }

    /// Whoever leaves the project answers for no thread any more: its lead does, and gets what was
    /// not read there yet.
    pub(crate) fn hand_on_threads(&self, places: &[Member], by: &str) -> Result<()> {
        for m in places.iter().filter(|m| m.is_lead) {
            let to = {
                let db = self.db();
                let Some(project) = db.group(m.group_id)?.project else { continue };
                db.member_by_name(m.group_id, &db.lead(project)?.name)?
            };
            self.give_thread(m.group_id, &to)?;
            let open = {
                let db = self.db();
                db.hand_on_messages(m.id, to.id)?;
                db.check_open(m.group_id).is_ok()
            };
            if open {
                self.notify(m.group_id, Notice::thread_owner(by, &to.name, &m.name), &[&to.name]);
            }
        }
        Ok(())
    }

    /// The boss, who answers for the chat, or the project's lead.
    fn may_steer(&self, chat: i64, by: &str) -> Result<()> {
        let main = self.main_of(chat);
        if self.db().lead(main)?.name == by { Ok(()) } else { self.require_lead_or_boss(chat, by) }
    }

    /// The lead begins a thread in its own words: its owner is told the goal and goes on from there.
    pub fn open_thread(&self, from: i64, by: &str, to: &To) -> Result<Group> {
        self.may_steer(from, by)?;
        let here = self.db().group(from)?;
        if to.goal.trim().is_empty() || to.title.trim().is_empty() {
            bail!("a thread needs a title, and a goal that says all its owner needs to know");
        }
        let g = self.begin_from(from, here.project.unwrap_or(here.id), None, to)?;
        let owner = self.db().lead(g.id)?.name;
        let waits = self.db().work(&g)?.is_some_and(|w| !w.waiting_on.is_empty());
        self.notify(g.id, Notice::thread_opened(by, &owner, to.goal.trim(), waits), &[&owner]);
        Ok(g)
    }

    /// Moves one of the boss's messages to another thread, or into a new one it begins: said there
    /// again, where the owner is woken; here it stays, with where it went (`meta.moved_to`).
    pub fn move_message(&self, from: i64, id: i64, by: &str, to: &To) -> Result<(Group, Message)> {
        self.may_steer(from, by)?;
        let here = self.db().group(from)?;
        let project = here.project.unwrap_or(here.id);
        let m = self.db().message(from, id)?;
        if m.sender != BOSS {
            bail!("#{id} is not from the boss: only what the boss said moves, and only that opens a thread");
        }
        check_unmoved(&m)?;
        // the new thread the lead had in mind when it asked (Self::ask_where)
        let asked = m.meta.as_ref().and_then(|v| v.get("where")).cloned();
        let meant = asked.as_ref().filter(|_| to.thread.is_none() && to.title.is_empty() && to.goal.is_empty());
        let meant = meant.map(|w| serde_json::from_value::<To>(w["new"].clone())).transpose()?;
        let to = meant.as_ref().unwrap_or(to);
        let there = match to.thread {
            Some(t) if t == from => bail!("#{id} is there already"),
            Some(t) => {
                let db = self.db();
                let g = db.group(t)?;
                if g.project.unwrap_or(g.id) != project {
                    bail!("{} is not a thread of this project", g.name);
                }
                db.check_open(t)?;
                g
            }
            None => self.begin_from(from, project, Some(id), to)?,
        };
        let begun = to.thread.is_none();
        let mut meta = m.meta.clone().unwrap_or_else(|| json!({}));
        if let Some(m) = meta.as_object_mut() {
            for gone in ABOUT_PLACE {
                m.remove(*gone);
            }
        }
        meta["moved_from"] = json!({ "thread": from, "message": id });
        let extra = MessageExtra { attachments: m.attachments.clone(), meta: Some(meta), ..Default::default() };
        let said = match self.post_waking(there.id, BOSS, &m.text, &extra, &[], Some(&m)) {
            Ok(s) => s,
            Err(e) => {
                // nothing is kept of a thread that never began (its tasks go back where they were)
                if begun {
                    self.db().move_cards(there.id, &to.cards, from)?;
                    self.delete_group(there.id)?;
                }
                return Err(e);
            }
        };
        let taken = self.db().taken_by(id)?;
        // whoever is at work on it here leaves it to the thread
        // (who asked where it belongs is done with it)
        let desk = if asked.is_some() { self.db().lead(from)?.name } else { by.to_string() };
        let taken: Vec<&str> = taken.iter().map(String::as_str).filter(|n| *n != by && *n != desk).collect();
        if !taken.is_empty() {
            let title = there.title.as_deref().unwrap_or("main");
            self.notify(from, Notice::message_moved(&taken, id, title), &taken);
        }
        self.waiting_changed(from);
        Ok((self.db().group(there.id)?, said))
    }

    /// The lead cannot tell where a message of the boss's belongs: the app shows the threads it may
    /// belong to and a new one (`meta.where`), and a click moves it ([`Self::move_message`]).
    pub fn ask_where(&self, from: i64, id: i64, by: &str, threads: &[i64], new: &To) -> Result<Message> {
        self.may_steer(from, by)?;
        let here = self.db().group(from)?;
        let m = self.db().message(from, id)?;
        if m.sender != BOSS || m.meta.as_ref().is_some_and(|v| v.get("moved_to").is_some()) {
            bail!("#{id} is not a message of the boss's that is still here");
        }
        if threads.is_empty() || threads.len() > 3 {
            bail!("name one to three threads it may belong to, the likeliest first");
        }
        let project = here.project.unwrap_or(here.id);
        for t in threads {
            let db = self.db();
            let g = db.group(*t)?;
            if g.project != Some(project) || g.id == from {
                bail!("#{t} is not another thread of this project");
            }
            db.check_open(*t)?;
        }
        if let Some(o) = &new.owner {
            self.member(from, o)?;
        }
        let title = Some(new.title.trim()).filter(|t| !t.is_empty());
        let new = json!({ "title": new.title, "goal": new.goal, "owner": new.owner });
        let place = json!({ "threads": threads, "title": title, "new": new });
        let m = self.db().set_message_meta(from, id, "where", Some(place))?;
        self.emit(Event::Message { group_id: from, message: m.clone() });
        Ok(m)
    }

    /// The boss: the message is for Headquarters itself, whose lead is woken with it again.
    pub fn stay_here(&self, from: i64, id: i64) -> Result<Message> {
        let (m, lead, routed) = {
            let db = self.db();
            if db.message(from, id)?.meta.is_none_or(|v| v.get("where").is_none()) {
                bail!("nobody asks where #{id} belongs");
            }
            db.set_message_meta(from, id, "where", None)?;
            let m = db.set_message_meta(from, id, "stays", Some(json!(true)))?;
            let lead = db.lead(from)?;
            (m, lead.name, db.route_again(lead.id, id, 0)?)
        };
        self.emit(Event::Message { group_id: from, message: m.clone() });
        if !routed {
            self.notify(from, Notice::message_stays(&lead, id), &[&lead]);
        }
        self.waiting_changed(from);
        self.wake.notify_one();
        Ok(m)
    }

    /// The new thread, before anything is said in it.
    fn begin_from(&self, from: i64, project: i64, message: Option<i64>, to: &To) -> Result<Group> {
        self.db().check_movable(from, &to.cards)?;
        let owner = to.owner.as_deref().map(|o| self.member(from, o)).transpose()?;
        let (g, _) = self.begin_thread(project, &to.title, Some((from, message)), "", &MessageExtra::default())?;
        let ready = (|| -> Result<()> {
            {
                let db = self.db();
                db.set_work(g.id, Some(&to.goal), Some(&to.after), None)?;
            }
            if let Some(o) = &owner {
                let there = self.member(g.id, &o.name)?;
                self.give_thread(g.id, &there)?;
            }
            // (last: what fails before leaves the cards where they are)
            self.db().move_cards(from, &to.cards, g.id)
        })();
        if let Err(e) = ready {
            self.delete_group(g.id)?;
            return Err(e);
        }
        if !to.cards.is_empty() {
            let cards = self.db().cards(g.id)?;
            for card in cards {
                self.emit(Event::Card { group_id: g.id, card });
            }
        }
        self.db().group(g.id)
    }

    /// Takes a move back. The message counts where it was first said again; the thread it went to is
    /// told, and closed when it began with this message and has nothing else.
    pub fn undo_move(&self, from: i64, id: i64) -> Result<Message> {
        let (back, lead, routed, destination) = {
            let db = self.db();
            db.atomic(|| {
                let m = db.message(from, id)?;
                let to = m.meta.as_ref().and_then(|v| v.get("moved_to")).context("that message was not moved")?;
                let thread = to["thread"].as_i64().context("moved to nowhere")?;
                let copy = to["message"].as_i64().context("missing copy id")?;
                let destination = if let Some(there) = db.moved_copy(from, id, thread, copy)? {
                    let withdrawn = db.set_message_meta(thread, copy, "withdrawn", Some(json!(true)))?;
                    db.unroute(copy)?;
                    let began = there.origin.as_ref().is_some_and(|o| o.thread == from && o.message == Some(id));
                    let empty = began && db.cards_light(thread)?.is_empty() && db.boss_said_only(thread, copy)?;
                    Some((there, withdrawn, empty))
                } else {
                    None
                };
                db.set_message_meta(from, id, "moved_to", None)?;
                let back = db.set_message_meta(from, id, "moved_back", Some(json!(true)))?;
                // A moment later: it may only be on its way to yet another thread.
                let soon = chrono::Utc::now().timestamp_millis() + BACK.as_millis() as i64;
                let lead = db.lead(from)?;
                Ok((back, lead.name, db.route_again(lead.id, id, soon)?, destination))
            })?
        };
        if let Some((there, withdrawn, empty)) = destination {
            let copy = withdrawn.id;
            self.emit(Event::Message { group_id: there.id, message: withdrawn });
            if there.closed_at.is_some() {
            } else if empty {
                self.close_thread(there.id, BOSS, "", true)?;
            } else {
                let owner = self.db().lead(there.id)?.name;
                self.notify(there.id, Notice::message_taken_back(&owner, copy), &[&owner]);
            }
        }
        self.emit(Event::Message { group_id: from, message: back.clone() });
        if !routed {
            self.notify(from, Notice::message_moved_back(&lead, id), &[&lead]);
        }
        self.waiting_changed(from);
        Ok(back)
    }

    /// Threads that waited only on this one, now closed or with its result stated, can go on: their
    /// owners are woken, once for both.
    pub(crate) fn thread_done(&self, thread: i64) {
        let looked = || -> Result<_> {
            let db = self.db();
            let (g, waited) = (db.group(thread)?, db.waiters(thread)?);
            let result = match &g.closed_at {
                Some(_) => g.result.clone(),
                None => {
                    db.meet(thread)?;
                    db.work(&g)?.and_then(|w| w.reached).map(|r| r.text)
                }
            };
            Ok((g, db.freed(waited)?, result))
        };
        let Ok((done, free, result)) = looked() else { return };
        for g in free {
            let Ok(owner) = self.db().lead(g.id).map(|m| m.name) else { continue };
            let title = done.title.as_deref().unwrap_or_default();
            self.notify(g.id, Notice::thread_ready(&owner, title, result.as_deref()), &[&owner]);
        }
        self.mark_project(&done);
    }

    /// Threads that waited on one that was deleted before it was done: the owners of those that wait
    /// on nothing else decide how to go on.
    pub(crate) fn thread_gone(&self, gone: &Group, waited: Vec<i64>) {
        let free = self.db().freed(waited).unwrap_or_default();
        for g in free {
            let Ok(owner) = self.db().lead(g.id).map(|m| m.name) else { continue };
            self.notify(g.id, Notice::thread_gone(&owner, gone.title.as_deref().unwrap_or_default()), &[&owner]);
        }
        self.mark_project(gone);
    }

    /// Tells the owner of each thread that stands still, once: nobody works in it, nothing is
    /// awaited, and it has no result. Left so, it is shown as stopped (Store::work).
    fn wake_owners(&self, before: chrono::DateTime<chrono::Utc>) -> Result<()> {
        let still = self.db().at_rest(before)?;
        for (g, w) in still {
            self.notify(g.id, Notice::thread_still(&w.owner, &w.goal), &[&w.owner]);
            self.db().set_nudged(g.id, true)?;
            self.mark(g.id);
        }
        Ok(())
    }

    /// Tells two threads whose tasks change the same files, once: the owner of the one begun later is
    /// woken, the other reads it when next at work. Not where one waits on the other. And keeps what
    /// every two chats share, those and Headquarters too, for the app ([`App::shares`]).
    fn warn_same_files(&self) -> Result<()> {
        let projects: Vec<Group> = self.db().groups()?.into_iter().filter(|g| g.project.is_none()).collect();
        let mut shared = HashMap::new();
        self.work.shares.lock().unwrap_or_else(|e| e.into_inner()).retain(|id, _| projects.iter().any(|p| p.id == *id));
        for p in projects {
            // the open threads, each with its cards (their branches: `q/<card>-<slug>`)
            let mut threads = vec![];
            // Headquarters keeps every task it ever had: only the open ones count
            let own: HashSet<i64>;
            {
                let db = self.db();
                own = db.cards_light(p.id)?.iter().filter(|c| c.status != "done").map(|c| c.id).collect();
                for (id, title, w) in db.work_told(&p, true)? {
                    let cards: HashSet<i64> = db.cards_light(id)?.iter().map(|c| c.id).collect();
                    if !cards.is_empty() {
                        threads.push((id, title, w, cards));
                    }
                }
            }
            let hq = threads.len();
            if hq + usize::from(!own.is_empty()) < 2 {
                self.work.shares.lock().unwrap_or_else(|e| e.into_inner()).remove(&p.id);
                continue;
            }
            let of = |branch: &str| {
                let card = crate::changes::branch_card_id(branch)?;
                let thread = threads.iter().position(|(_, _, _, cards)| cards.contains(&card));
                thread.or_else(|| own.contains(&card).then_some(hq))
            };
            // (no repository: nothing to compare; one that cannot be read now: what was kept stands)
            let Ok(branches) = crate::changes::touched(Path::new(&p.cwd), |b| of(b).is_some()) else { continue };
            let mut files = vec![BTreeSet::new(); hq + 1];
            for (branch, changed) in &branches {
                if let Some(i) = of(branch) {
                    files[i].extend(changed.iter().cloned());
                }
            }
            let id = |i: usize| threads.get(i).map_or(p.id, |t| t.0);
            let mut shares: Vec<Shares> = (0..=hq)
                .flat_map(|j| (0..j).map(move |i| (i, j)))
                .map(|(i, j)| Shares {
                    threads: [id(i).min(id(j)), id(i).max(id(j))],
                    files: files[i].intersection(&files[j]).count(),
                })
                .filter(|s| s.files > 0)
                .collect();
            shares.sort_by_key(|s| s.threads);
            self.work.shares.lock().unwrap_or_else(|e| e.into_inner()).insert(p.id, shares);
            let linked = |i: usize, j: usize| {
                threads[i].2.after.contains(&threads[j].0) || threads[j].2.after.contains(&threads[i].0)
            };
            for (branch, changed) in branches {
                let Some(i) = of(&branch).filter(|i| *i != hq) else { continue };
                let others = |file: &String| {
                    let too = (0..threads.len()).filter(|&j| j != i && files[j].contains(file) && !linked(i, j));
                    too.map(|j| threads[j].0).collect::<Vec<_>>()
                };
                let both = changed.into_iter().map(|path| Shared { threads: others(&path), path });
                shared.insert((p.id, branch), both.filter(|s| !s.threads.is_empty()).collect::<Vec<_>>());
            }
            for (i, j) in (0..threads.len()).flat_map(|j| (0..j).map(move |i| (i, j))) {
                let (first, second) = (&threads[i], &threads[j]);
                let same: Vec<&str> = files[i].intersection(&files[j]).map(String::as_str).collect();
                if same.is_empty() || linked(i, j) || !self.db().told_same_files(first.0, second.0)? {
                    continue;
                }
                let later = Notice::same_files(&second.2.owner, true, (first.0, &first.1, &first.2.owner), &same);
                self.notify(second.0, later, &[&second.2.owner]);
                let earlier = Notice::same_files(&first.2.owner, false, (second.0, &second.1, &second.2.owner), &same);
                self.system_message(first.0, earlier);
            }
        }
        *self.work.shared.lock().unwrap_or_else(|e| e.into_inner()) = shared;
        Ok(())
    }

    /// The open chats of a project that change the same files, as last compared. (`db`: its caller
    /// holds the store already.)
    pub fn shares(&self, db: &Store, project: i64) -> Result<Vec<Shares>> {
        let kept = self.work.shares.lock().unwrap_or_else(|e| e.into_inner()).get(&project).cloned();
        let mut shares = kept.unwrap_or_default();
        if !shares.is_empty() {
            // (a thread may have been closed since)
            let threads = db.threads(project)?;
            let open = |id: &i64| *id == project || threads.iter().any(|t| t.id == *id && t.closed_at.is_none());
            shares.retain(|s| s.threads.iter().all(open));
        }
        Ok(shares)
    }

    /// Whose work each of the project's repositories is, seen from the chat `from`: those shown, and
    /// how many are not. An open thread's branches are always among them, and `from`'s own.
    pub fn placed<'a>(&self, project: i64, from: i64, changes: &'a Changes) -> Result<(Vec<Placed<'a>>, usize)> {
        let (open, cards) = {
            let db = self.db();
            let threads = db.threads(project)?;
            let open: HashSet<i64> = threads.iter().filter(|t| t.closed_at.is_none()).map(|t| t.id).collect();
            let chats: HashSet<i64> = threads.iter().map(|t| t.id).chain([project]).collect();
            let mut cards = HashMap::new();
            for id in changes.roots.iter().filter_map(Root::card) {
                if let Some(chat) = db.card_chat(id)?.filter(|chat| chats.contains(chat)) {
                    cards.insert(id, chat);
                }
            }
            (open, cards)
        };
        let shared = self.work.shared.lock().unwrap_or_else(|e| e.into_inner());
        let mut out = vec![];
        for (at, root) in changes.roots.iter().enumerate() {
            let card = root.card().filter(|id| cards.contains_key(id));
            let thread = card.map(|id| cards[&id]).filter(|chat| *chat != project);
            if at >= MAX_ROOTS && !thread.is_some_and(|t| t == from || open.contains(&t)) {
                continue;
            }
            // (a thread may have been closed since the files were compared)
            let mut both = match thread {
                Some(t) if open.contains(&t) => shared.get(&(project, root.branch.clone())).cloned(),
                _ => None,
            }
            .unwrap_or_default();
            both.retain_mut(|s| {
                s.threads.retain(|t| open.contains(t));
                !s.threads.is_empty()
            });
            out.push(Placed { root, card, thread, shared: both });
        }
        let hidden = changes.roots_hidden + changes.roots.len() - out.len();
        Ok((out, hidden))
    }

    /// Every open thread of its project may stand differently now.
    fn mark_project(&self, g: &Group) {
        let threads = g.project.and_then(|p| self.db().threads(p).ok()).unwrap_or_default();
        for t in threads {
            self.mark(t.id);
        }
    }

    /// Whether a member's plain message names the boss in an open thread that member answers for, where
    /// it could be a decision to click (`quattro ask`).
    pub fn could_ask(&self, g: &Group, m: &Message) -> Result<bool> {
        let task = g.project.is_some() && g.closed_at.is_none();
        let step = m.meta.as_ref().is_some_and(|v| v["step"].is_object());
        Ok(task
            && !step
            && m.kind == "chat"
            && m.mentions.iter().any(|n| n == BOSS)
            && self.db().lead(g.id).is_ok_and(|l| l.name == m.sender))
    }

    /// The thread may stand differently: looked at soon ([`follow`]).
    pub(crate) fn mark(&self, group: i64) {
        self.work.marked.lock().unwrap_or_else(|e| e.into_inner()).insert(group);
        self.work.changed.notify_one();
    }
}

/// The threads to look at again, and how each stood when the app was last told.
#[derive(Default)]
pub struct Watch {
    marked: Mutex<HashSet<i64>>,
    told: Mutex<HashMap<i64, ThreadWork>>,
    /// By project and branch: the files other open threads change too, as last compared.
    shared: Mutex<HashMap<(i64, String), Vec<Shared>>>,
    /// By project: what its chats share, as last compared, and as the app was last told.
    shares: Mutex<HashMap<i64, Vec<Shares>>>,
    shares_told: Mutex<HashMap<i64, Vec<Shares>>>,
    changed: Notify,
}

/// Tells the app how threads stand, whenever that changes. Beside the changes themselves: what comes
/// in one go is told once, and nothing that holds the store waits for it. And looks, now and then,
/// for what nobody says: threads that stand still or get in each other's way.
pub async fn follow(app: Arc<App>) {
    let mut look = tokio::time::interval(LOOK_EVERY);
    let mut looks: u32 = 0;
    loop {
        tokio::select! {
            () = app.work.changed.notified() => {
                tokio::time::sleep(Duration::from_millis(100)).await;
                tell(&app);
                tell_shares(&app);
            }
            _ = look.tick() => {
                looks = looks.wrapping_add(1);
                if app.leaving() {
                    continue;
                }
                let app = app.clone();
                let files = looks % FILES_EVERY == 1; // (the first look too)
                // (git is asked: beside, and one look at a time)
                let _ = tokio::task::spawn_blocking(move || {
                    let looked = app.wake_owners(chrono::Utc::now() - STILL);
                    if let Err(e) = looked.and_then(|()| if files { app.warn_same_files() } else { Ok(()) }) {
                        eprintln!("quattro: looking after the threads: {e:#}");
                    }
                    tell_shares(&app);
                })
                .await;
            }
        }
    }
}

fn tell(app: &App) {
    let marked = std::mem::take(&mut *app.work.marked.lock().unwrap_or_else(|e| e.into_inner()));
    for id in marked {
        let work = {
            let db = app.db();
            db.group(id).and_then(|g| db.work(&g))
        };
        let mut told = app.work.told.lock().unwrap_or_else(|e| e.into_inner());
        match work {
            Ok(Some(w)) if told.get(&id) != Some(&w) => {
                told.insert(id, w.clone());
                drop(told);
                app.emit(Event::Work { group_id: id, work: w });
            }
            Ok(Some(_)) => {}
            // (gone, or its project was switched back)
            _ => drop(told.remove(&id)),
        }
    }
}

/// Tells the app which chats of a project change the same files, where that is not as last told.
fn tell_shares(app: &App) {
    let compared: Vec<i64> = app.work.shares.lock().unwrap_or_else(|e| e.into_inner()).keys().copied().collect();
    // (held throughout: two that tell at once would tell in the wrong order)
    let mut told = app.work.shares_told.lock().unwrap_or_else(|e| e.into_inner());
    let known: HashSet<i64> = told.keys().copied().chain(compared).collect();
    for project in known {
        let Ok(shares) = app.shares(&app.db(), project) else { continue };
        if told.get(&project).map_or(&[][..], Vec::as_slice) != shares {
            told.insert(project, shares.clone());
            app.emit(Event::Shares { group_id: project, shares });
        }
    }
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::*;
    use crate::app::Config;
    use crate::store::MemberConfig;

    struct Demo {
        app: Arc<App>,
        home: PathBuf,
        main: i64,
        /// A thread kai answers for.
        thread: i64,
    }

    impl Drop for Demo {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.home);
        }
    }

    fn demo(name: &str) -> Demo {
        let home = std::env::temp_dir().join(format!("quattro-work-{name}-{}", std::process::id()));
        std::fs::create_dir_all(&home).unwrap();
        let cfg = Config { home: home.clone(), port: 0, max_running: 16, bin: PathBuf::new(), token: String::new() };
        let app = App::new(cfg, Store::memory());
        let main = {
            let db = app.db();
            let g = db.create_group("demo", &home.to_string_lossy()).unwrap();
            let claude = MemberConfig { engine: Some("claude".into()), ..Default::default() };
            for (name, lead) in [("lead", true), ("kai", false), ("mira", false), ("june", false)] {
                db.create_member(g.id, name, lead, &claude).unwrap();
            }
            g.id
        };
        let to = To { title: "Footer".into(), goal: "It is right.".into(), owner: Some("kai".into()), ..To::default() };
        let thread = app.open_thread(main, "lead", &to).unwrap().id;
        let demo = Demo { app, home, main, thread };
        assert_eq!(demo.woken(), ["kai"], "its owner is told");
        demo.quiet();
        demo
    }

    impl Demo {
        /// Who is woken now, in the thread and in main.
        fn woken(&self) -> Vec<String> {
            self.app.db().members_to_wake().unwrap().into_iter().map(|m| m.name).collect()
        }

        /// Everybody has read everything.
        fn quiet(&self) {
            self.app.db().sql("UPDATE inbox SET acked = 1");
        }

        fn say(&self, who: &str, text: &str) -> Message {
            self.app.post(self.thread, who, text, &MessageExtra::default()).unwrap()
        }

        fn step(
            &self,
            who: &str,
            text: &str,
            kind: SaidKind,
            card: Option<i64>,
            answers: Option<i64>,
        ) -> Result<Message> {
            let extra = MessageExtra { step: Some(Said { kind, card, answers }), ..Default::default() };
            self.app.post(self.thread, who, text, &extra)
        }

        /// Who was woken since the last look.
        fn since(&self) -> Vec<String> {
            let w = self.woken();
            self.quiet();
            w
        }

        fn work(&self) -> ThreadWork {
            let db = self.app.db();
            db.work(&db.group(self.thread).unwrap()).unwrap().unwrap()
        }
    }

    #[test]
    fn a_message_knows_whom_it_wakes() {
        let d = demo("whom");
        let whom = |m: Message| d.app.db().wakes_whom(m.id).unwrap();
        let names = |n: &[&str]| n.iter().map(|n| n.to_string()).collect::<Vec<_>>();
        assert_eq!(whom(d.say("kai", "@mira please commit")), (names(&["mira"]), vec![]), "the owner's words");
        assert_eq!(whom(d.say("mira", "@june look")), (vec![], names(&["june"])), "held");
        assert_eq!(whom(d.say("kai", "please commit")), (vec![], vec![]));
        let asked = d.step("mira", "@june which colour?", SaidKind::Question, None, None).unwrap();
        assert_eq!(whom(asked), (names(&["june"]), vec![]));
    }

    #[test]
    fn threads_opened_in_one_turn_know_of_each_other() {
        let d = demo("beside");
        let of = |id: i64| {
            let db = d.app.db();
            db.opened_with(&db.group(id).unwrap()).unwrap()
        };
        let to = |title: &str, owner: &str| To {
            title: title.into(),
            goal: format!("{title} is right.\nMore."),
            owner: Some(owner.into()),
            ..To::default()
        };
        let said = |text: &str| d.app.post(d.main, BOSS, text, &MessageExtra::default()).unwrap().id;
        let turn = || {
            // (times are kept to the millisecond)
            std::thread::sleep(Duration::from_millis(5));
            let db = d.app.db();
            db.create_run(&db.lead(d.main).unwrap(), "").unwrap().id
        };
        let end = |run: i64| {
            std::thread::sleep(Duration::from_millis(5));
            d.app.db().finish_run(run, "ok", None).unwrap();
            std::thread::sleep(Duration::from_millis(5));
        };

        let run = turn();
        let (code, _) = d.app.move_message(d.main, said("code and a line"), "lead", &to("Code", "kai")).unwrap();
        assert_eq!(of(code.id), Vec::<String>::new(), "alone, and not with the thread of before");
        let line = d.app.open_thread(d.main, "lead", &to("Line", "mira")).unwrap();
        let other = d.app.move_message(d.main, said("something else"), "lead", &to("Else", "june")).unwrap().0;
        end(run);
        d.quiet();
        let seen = |id: i64, title: &str, owner: &str| {
            format!("- #{id} {title} · idle · owner {owner}\n  goal: {title} is right.")
        };
        assert_eq!(of(code.id), [seen(line.id, "Line", "mira")], "not one begun at another message");
        assert_eq!(of(line.id), [seen(code.id, "Code", "kai"), seen(other.id, "Else", "june")]);

        let run = turn();
        d.app.open_thread(d.main, "lead", &to("Later", "june")).unwrap();
        end(run);
        d.app.close_thread(line.id, "mira", "It is in.", true).unwrap();
        assert_eq!(of(code.id), [format!("- #{} Line · done · owner mira\n  result: It is in.", line.id)]);
        assert!(of(d.main).is_empty() && of(d.thread).is_empty());
    }

    #[test]
    fn a_task_carries_its_result() {
        let d = demo("result");
        let id = d.app.create_card(d.thread, "kai", "Links", "", Some("mira"), None, &[]).unwrap().id;
        let result = || d.app.db().card(d.thread, id).unwrap().result;
        let moved = |status: &str| {
            let to = CardPatch { status: Some(status.into()), ..Default::default() };
            d.app.update_card(d.thread, "kai", id, to).unwrap();
        };
        let line = format!("The links work{}.", ", also the long ones".repeat(9));
        assert!(line.len() > OPENING);
        let done = d.step("mira", &format!("**@kai {line}**\n\nmore"), SaidKind::Finished, None, None).unwrap();
        let is = CardResult { text: line, message: done.id, by: "mira".into(), at: done.created_at.clone() };
        assert_eq!(result(), Some(is.clone()));
        moved("done");
        assert_eq!(result(), Some(is), "closing it takes nothing away");
        moved("doing");
        assert_eq!(result(), None);

        d.step("mira", "Now they do.", SaidKind::Finished, None, None).unwrap();
        d.step("mira", "Now they all do.", SaidKind::Finished, None, None).unwrap();
        assert_eq!(result().unwrap().text, "Now they all do.", "said again");
        d.step("kai", "One does not.", SaidKind::SentBack, Some(id), None).unwrap();
        assert_eq!(result(), None);
        d.step("mira", "All of them.", SaidKind::Finished, None, None).unwrap();
        let drop = CardPatch { dropped: Some("not wanted".into()), ..Default::default() };
        d.app.update_card(d.thread, "kai", id, drop).unwrap();
        assert_eq!(result(), None);
    }

    #[test]
    fn a_member_ticks_what_is_true() {
        let d = demo("tick");
        let add = |title: &str, body: &str| {
            let id = d.app.create_card(d.thread, "kai", title, body, Some("mira"), None, &[]).unwrap().id;
            let doing = CardPatch { status: Some("doing".into()), ..Default::default() };
            d.app.update_card(d.thread, "kai", id, doing).unwrap();
            id
        };
        let body = "Outcome: Links work.\n- [ ] a\n- [ ] b\nMore";
        let one = add("Links", body);
        d.quiet();
        let tick = |card: Option<i64>, points: &[usize], off: bool, add: Option<&str>| {
            let t = Tick { points: points.to_vec(), off, add: add.map(Into::into) };
            d.app.tick(d.thread, "mira", card, &t)
        };
        let card = tick(None, &[2], false, None).unwrap();
        assert_eq!(card.body, "Outcome: Links work.\n- [ ] a\n- [x] b\nMore");
        assert_eq!(card.outcome.as_deref(), Some("Links work."));
        let at = card.checkpoints[1].at.clone().unwrap();
        assert!(d.since().is_empty(), "wakes nobody");

        // who sends the text again loses no tick
        let again = CardPatch { body: Some(format!("{body}\n- [ ] c")), ..Default::default() };
        let card = d.app.update_card(d.thread, "kai", one, again).unwrap();
        let points: Vec<_> = card.checkpoints.iter().map(|p| (p.text.as_str(), p.done)).collect();
        assert_eq!(points, [("a", false), ("b", true), ("c", false)]);
        assert_eq!(card.checkpoints[1].at.as_ref(), Some(&at));

        let card = tick(None, &[2], true, Some("d")).unwrap();
        assert!(card.body.ends_with("- [ ] b\nMore\n- [ ] c\n- [ ] d") && card.checkpoints[1].at.is_none());
        let e = tick(None, &[5], false, None).unwrap_err().to_string();
        assert!(e.contains("4. [ ] d"), "{e}");

        // two at once: both are kept
        std::thread::scope(|s| {
            for n in 1..=4 {
                let tick = &tick;
                s.spawn(move || tick(None, &[n], false, None).unwrap());
            }
        });
        assert!(d.app.db().card(d.thread, one).unwrap().checkpoints.iter().all(|p| p.done));

        // with two in progress it is the one the turn works on; a tick moves the turn
        let two = add("Lines", "- [ ] x");
        assert!(tick(None, &[1], false, None).is_err(), "no guessing");
        let run = {
            let db = d.app.db();
            db.create_run(&db.member_by_name(d.thread, "mira").unwrap(), "").unwrap().id
        };
        let on = || d.app.db().run(run).unwrap().card_id;
        d.step("mira", "Which?", SaidKind::Question, Some(two), None).unwrap();
        assert_eq!(on(), Some(two), "a turn without a task takes the one asked about");
        d.step("mira", "How?", SaidKind::Question, Some(one), None).unwrap();
        assert_eq!(on(), Some(two));
        tick(Some(one), &[1], true, None).unwrap();
        assert_eq!(on(), Some(one));
        assert!(!tick(None, &[2], true, None).unwrap().checkpoints[1].done);
        // one handed in is not at hand any more
        let done = d.step("mira", "Links work.", SaidKind::Finished, None, None).unwrap();
        assert_eq!(done.meta.unwrap()["step"]["card"], one);
        assert_eq!(tick(None, &[1], false, None).unwrap().id, two);
    }

    /// #card-1321: the first tick of its own member begins a card.
    #[test]
    fn a_tick_begins_a_card() {
        let d = demo("begin");
        let id = d.app.create_card(d.thread, "kai", "Links", "- [ ] a\n- [ ] b", Some("mira"), None, &[]).unwrap().id;
        d.quiet();
        let tick = |by: &str, card: Option<i64>, points: &[usize], off: bool, add: Option<&str>| {
            let t = Tick { points: points.to_vec(), off, add: add.map(Into::into) };
            d.app.tick(d.thread, by, card, &t).map(|c| c.status)
        };
        assert!(tick("mira", None, &[1], false, None).is_err(), "not begun: which one is not guessed");
        assert_eq!(tick("kai", Some(id), &[1], false, None).unwrap(), "todo", "somebody else");
        assert_eq!(tick("mira", Some(id), &[1], true, None).unwrap(), "todo");
        assert_eq!(tick("mira", Some(id), &[], false, Some("c")).unwrap(), "todo");
        assert_eq!(tick("mira", Some(id), &[1], false, None).unwrap(), "doing");
        assert!(d.since().is_empty(), "wakes nobody");
        assert_eq!(tick("mira", None, &[2], false, None).unwrap(), "doing");
        // one that is done stays done
        let done = CardPatch { status: Some("done".into()), ..Default::default() };
        d.app.update_card(d.thread, "kai", id, done).unwrap();
        assert_eq!(tick("mira", Some(id), &[3], false, None).unwrap(), "done");
    }

    #[test]
    fn a_card_says_why_it_is_stuck() {
        let d = demo("stuck");
        let card = d.app.create_card(d.thread, "kai", "Links", "", Some("mira"), None, &[]).unwrap().id;
        let open = || d.app.db().card(d.thread, card).unwrap().open;
        let said = "@kai\n\n## @kai **No access** to `main`, see [the log](https://x.dev/a)\n\nmore";
        d.step("mira", said, SaidKind::Problem, Some(card), None).unwrap();
        assert_eq!(open().unwrap().text, "No access to main, see the log (https://x.dev/a)");
        d.step("mira", &"word ".repeat(60), SaidKind::Problem, Some(card), None).unwrap();
        let text = open().unwrap().text;
        assert!(text.ends_with("word…") && text.chars().count() <= OPENING + 1, "{text}");

        // one from before this was kept
        let old = r#"{"kind":"problem","by":"mira","message":7,"at":"2026-12-01T10:00:00Z"}"#;
        d.app.db().sql(&format!("UPDATE cards SET open = '{old}' WHERE id = {card}"));
        let was = open().unwrap();
        assert_eq!((was.message, was.text.as_str()), (7, ""));
        assert_eq!(serde_json::to_string(&was).unwrap(), old);
    }

    #[test]
    fn a_question_to_the_boss_stands_on_its_card_until_it_is_answered() {
        let d = demo("asks");
        let give =
            |chat: i64, by: &str, to: &str| d.app.create_card(chat, by, "Links", "", Some(to), None, &[]).unwrap().id;
        let (hers, elsewhere) = (give(d.thread, "kai", "mira"), give(d.main, "lead", "june"));
        let asks = |id| d.app.db().card(d.thread, id).unwrap().asks;
        let ask = |card| {
            let extra = MessageExtra { ask: true, card, ..Default::default() };
            d.app.post(d.thread, "kai", "Blue or green?", &extra)
        };
        let mut events = d.app.subscribe();
        // the cards the app was told of, with their question
        let mut told = || {
            let mut cards = vec![];
            while let Ok(e) = events.try_recv() {
                if let Event::Card { card, .. } = e {
                    cards.push((card.id, card.asks));
                }
            }
            cards
        };

        assert!(ask(Some(elsewhere)).unwrap_err().to_string().contains("not a task of this chat"));
        ask(None).unwrap();
        assert_eq!((asks(hers), told()), (None, vec![]), "the asker has no card in progress");
        d.say(BOSS, "blue");

        let q = ask(Some(hers)).unwrap().id;
        assert_eq!((asks(hers), told()), (Some(q), vec![(hers, Some(q))]));
        d.say("mira", "I would take the blue one");
        assert_eq!(asks(hers), Some(q), "only the boss answers");
        d.say(BOSS, "blue");
        assert_eq!((asks(hers), told()), (None, vec![(hers, None)]));

        // without a card named: the asker's one in progress
        let own = give(d.thread, "kai", "kai");
        let doing = || CardPatch { status: Some("doing".into()), ..Default::default() };
        d.app.update_card(d.thread, "kai", own, doing()).unwrap();
        told();
        let q = ask(None).unwrap().id;
        assert_eq!((asks(own), told()), (Some(q), vec![(own, Some(q))]));
        let second = give(d.thread, "kai", "kai");
        d.app.update_card(d.thread, "kai", second, doing()).unwrap();
        ask(None).unwrap();
        assert_eq!((asks(own), asks(second)), (Some(q), None), "which of the two is not clear");

        told();
        d.app.close_thread(d.thread, BOSS, "", true).unwrap();
        assert_eq!((asks(own), told()), (None, vec![(own, None)]), "withdrawn with the thread");
    }

    #[test]
    fn a_change_of_the_work_wakes_whom_it_is_for() {
        use SaidKind::*;
        let d = demo("wakes");
        let card = d.app.create_card(d.thread, "kai", "Links", "", Some("mira"), None, &[]).unwrap().id;
        assert_eq!(d.since(), ["mira"], "a step given");
        let open = |id| d.app.db().card(d.thread, id).unwrap().open.map(|o| o.kind);

        d.step("mira", "half of it", Note, None, None).unwrap();
        assert_eq!(d.since(), Vec::<String>::new(), "progress wakes nobody");
        assert_eq!(d.work().note.unwrap().text, "half of it");

        let q = d.step("mira", "which colour?", Question, Some(card), None).unwrap();
        assert_eq!((d.since(), open(card)), (vec!["kai".to_string()], Some(Question)));
        d.step("kai", "the blue one", Answer, None, Some(q.id)).unwrap();
        assert_eq!((d.since(), open(card)), (vec!["mira".to_string()], None), "free of the question again");

        d.step("mira", "done, in q/1", Finished, None, None).unwrap();
        assert_eq!((d.since(), open(card)), (vec!["kai".to_string()], Some(Finished)), "her one step");
        assert_eq!(d.app.db().card(d.thread, card).unwrap().status, "doing", "the owner says when it is done");
        assert!(d.step("june", "hm", SentBack, Some(card), None).is_err(), "only the owner");
        d.step("kai", "the last link is wrong", SentBack, Some(card), None).unwrap();
        assert_eq!((d.since(), open(card)), (vec!["mira".to_string()], Some(SentBack)));

        d.step("mira", "no access", Problem, None, None).unwrap();
        assert_eq!(d.since(), ["kai"]);
        d.step("mira", "@june how did you do it?", Question, None, None).unwrap();
        assert_eq!(d.since(), ["june"], "whom a question names");

        d.say(BOSS, "faster please");
        assert_eq!(d.since(), ["kai"], "the boss, always");
        d.say(BOSS, "@june and you?");
        assert_eq!(d.since(), ["june"]);
        d.say("kai", "@june take the header too");
        assert_eq!(d.since(), ["june"], "the owner hands out the work");
        d.say("lead", "@june a word from main");
        assert_eq!(d.since(), ["june"]);
    }

    /// A thread holds several tasks, each with an owner, and Headquarters holds tasks as well.
    #[test]
    fn tasks_are_given_out_in_a_thread_and_in_headquarters() {
        let d = demo("several");
        for (chat, answers) in [(d.thread, "kai"), (d.main, "lead")] {
            let give = |title: &str, to: &str| {
                let id = d.app.create_card(chat, answers, title, "", Some(to), None, &[]).unwrap().id;
                assert_eq!(d.since(), [to]);
                id
            };
            let (first, second) = (give("Links", "mira"), give("Colours", "june"));
            for (id, by) in [(first, "mira"), (second, "june")] {
                let said = Said { kind: SaidKind::Finished, card: Some(id), answers: None };
                let extra = MessageExtra { step: Some(said), ..Default::default() };
                d.app.post(chat, by, "it is done", &extra).unwrap();
                assert_eq!(d.since(), [answers], "who answers for the chat it is in");
                let done = CardPatch { status: Some("done".into()), ..Default::default() };
                d.app.update_card(chat, answers, id, done).unwrap();
                d.quiet();
            }
        }
        assert_eq!(d.work().steps, crate::model::Steps { done: 2, total: 2 });
    }

    #[test]
    fn the_work_says_who_holds_a_step() {
        let d = demo("holders");
        let give = |title: &str, to: &str, parent: Option<i64>, after: &[i64]| {
            d.app.create_card(d.thread, "kai", title, "", Some(to), parent, after).unwrap().id
        };
        assert!(d.work().holders.is_empty());
        let links = give("Links", "mira", None, &[]);
        assert_eq!(d.work().holders, ["mira"], "given out, not begun yet");
        give("Colours", "june", None, &[links]);
        assert_eq!(d.work().holders, ["mira"], "one that waits on another is nobody's turn");
        d.step("mira", "done", SaidKind::Finished, Some(links), None).unwrap();
        assert!(d.work().holders.is_empty(), "handed in");
        d.step("kai", "not yet", SaidKind::SentBack, Some(links), None).unwrap();
        assert_eq!(d.work().holders, ["mira"]);
        d.app.db().sql(&format!("UPDATE cards SET status = 'done' WHERE id = {links}"));
        assert_eq!(d.work().holders, ["june"]);
    }

    #[test]
    fn a_word_to_the_boss_stands_until_the_boss_writes() {
        let d = demo("to-boss");
        let to_boss = || d.work().to_boss.map(|b| (b.message, b.who));
        assert_eq!(to_boss(), None);
        let first = d.say("mira", "@boss the blue or the green one").id;
        assert_eq!(to_boss(), Some((first, "mira".into())), "whoever of the team it is, and with no question mark");
        d.say("kai", "the colour is yours to pick");
        assert_eq!(to_boss(), Some((first, "mira".into())), "what the team says after it changes nothing");
        let own = d.say("kai", "@boss (a) blue (b) green").id;
        assert_eq!(to_boss(), Some((own, "kai".into())));

        // not while somebody is at work, and again when they stop without an answer
        d.app.db().sql("UPDATE members SET status = 'working' WHERE name = 'june'");
        assert_eq!((d.work().state.as_str(), to_boss()), ("working", None));
        d.app.db().sql("UPDATE members SET status = 'idle' WHERE name = 'june'");
        assert_eq!(to_boss(), Some((own, "kai".into())));

        d.say(BOSS, "blue");
        d.quiet();
        assert_eq!((d.work().state.as_str(), to_boss()), ("idle", None), "answered");

        d.say("kai", "@boss it is in");
        d.app.close_thread(d.thread, "kai", "The button is blue", false).unwrap();
        assert_eq!((d.work().state.as_str(), to_boss()), ("done", None));
    }

    #[test]
    fn a_thread_at_rest_says_what_blocks_it() {
        let d = demo("blocked");
        let card = d.app.create_card(d.thread, "kai", "Links", "", Some("mira"), None, &[]).unwrap().id;
        let says = || (d.work().state, d.work().blocked);
        d.step("mira", "no access to the server", SaidKind::Problem, Some(card), None).unwrap();
        assert_eq!(says(), ("working".into(), None), "its owner's turn is about to begin");
        d.quiet();
        assert_eq!(says(), ("idle".into(), Some("no access to the server".into())));
        d.step("kai", "use the copy", SaidKind::SentBack, Some(card), None).unwrap();
        d.quiet();
        assert_eq!(says(), ("idle".into(), None), "it can go on");

        let flags = CardPatch { flags: Some(vec!["blocked".into()]), ..Default::default() };
        d.app.update_card(d.thread, "kai", card, flags).unwrap();
        d.quiet();
        assert_eq!(says(), ("idle".into(), Some("Links".into())), "without words, the task");
        d.app.db().sql(&format!("UPDATE cards SET status = 'done' WHERE id = {card}"));
        assert_eq!(says(), ("idle".into(), None));
    }

    #[test]
    fn the_owner_of_a_thread_asks_the_boss_there() {
        let d = demo("owner-asks");
        let ask = |chat: i64, who: &str| {
            let extra = MessageExtra { ask: true, ..Default::default() };
            d.app.post(chat, who, "Blue or green?", &extra)
        };
        let refused = |chat: i64, who: &str| ask(chat, who).unwrap_err().to_string();
        assert!(refused(d.thread, "mira").contains("bring it to @kai"));
        assert!(refused(d.main, "kai").contains("bring it to @lead"));
        ask(d.thread, "kai").unwrap();
        let w = d.work();
        assert_eq!((w.state.as_str(), w.to_boss), ("asks", None), "a decision is counted as one");

        // the receipt of a plain message says so to the one who could have asked
        let could = |m: &Message| {
            let g = d.app.db().group(m.group_id).unwrap();
            d.app.could_ask(&g, m).unwrap()
        };
        assert!(could(&d.say("kai", "@boss which one?")));
        assert!(!could(&d.say("mira", "@boss which one?")));
        assert!(!could(&d.say("kai", "@mira which one?")));
        let plain = d.app.post(d.main, "lead", "@boss hello", &MessageExtra::default()).unwrap();
        assert!(!could(&plain), "in Headquarters nothing changes");
    }

    #[test]
    fn no_message_that_asks_for_work_gets_lost() {
        let d = demo("held");
        let past = || d.app.db().sql("UPDATE inbox SET not_before = 1 WHERE acked = 0 AND not_before IS NOT NULL");
        let pending = |name: &str| -> Vec<i64> {
            let db = d.app.db();
            let m = db.member_by_name(d.thread, name).unwrap();
            db.pending(m.id).unwrap().iter().map(|m| m.id).collect()
        };
        // a plain sentence that asks for work: not at once …
        let asked = d.say("mira", "@june please fix the header as well").id;
        assert_eq!(d.woken(), Vec::<String>::new());
        assert_eq!(d.work().state, "idle", "nobody is at work on it yet");
        // … but by itself when nothing else wakes her
        assert_eq!(pending("june"), [asked]);
        past();
        assert_eq!(d.woken(), ["june"]);
        d.quiet();

        // … or along with what wakes her sooner
        let asked = d.say("mira", "@june and the menu").id;
        let sooner = d.say(BOSS, "@june hello").id;
        assert_eq!(d.woken(), ["june"]);
        assert_eq!(pending("june"), [asked, sooner]);
        d.quiet();

        // to everybody, to the owner, and to one whose turn failed
        d.app.db().sql("UPDATE members SET status = 'error' WHERE name = 'june'");
        d.say("mira", "@all the port is taken, please move");
        past();
        let mut all = d.woken();
        all.sort();
        assert_eq!(all, ["june", "kai", "lead"]);
        d.quiet();

        // named beside what the work changes: nobody is left out
        let card = d.app.create_card(d.thread, "kai", "Menu", "", Some("mira"), None, &[]).unwrap().id;
        d.quiet();
        let named =
            d.step("mira", "done; @june please fix the header too", SaidKind::Finished, Some(card), None).unwrap();
        assert_eq!((d.woken(), pending("june")), (vec!["kai".to_string()], vec![named.id]));
        past();
        assert_eq!(d.woken().len(), 2);
        d.quiet();
        d.step("kai", "wrong link; @june take the header", SaidKind::SentBack, Some(card), None).unwrap();
        assert_eq!(d.woken(), ["mira", "june"], "the owner hands out the work");
        d.quiet();
        d.step("mira", "@all who has the port?", SaidKind::Question, None, None).unwrap();
        assert_eq!(d.woken().len(), 3);
        d.quiet();
    }

    #[test]
    fn a_refused_thread_edit_changes_nothing() {
        let d = demo("refused-edit");
        let before = d.work();
        let change = d.app.update_work(d.thread, BOSS, Some("New goal"), Some("june"), Some(&[d.thread]));
        assert!(change.unwrap_err().to_string().contains("cannot wait"));
        assert_eq!(d.work(), before);
        assert!(d.woken().is_empty());
        // A late failure assigning the owner must also roll back valid earlier fields.
        let other = d.app.db().begin_thread(d.main, "Other", true, None).unwrap();
        assert!(d.app.db().set_work(d.thread, Some("New goal"), Some(&[other.id]), Some(-1)).is_err());
        assert_eq!(d.work(), before);
    }

    #[tokio::test]
    async fn a_question_moves_with_its_task_and_can_be_answered_from_either_chat() {
        for from_old in [false, true] {
            let d = demo("move-question");
            let id = d.app.create_card(d.thread, "kai", "Paint", "", Some("mira"), None, &[]).unwrap().id;
            let q = d.step("mira", "@june which colour?", SaidKind::Question, Some(id), None).unwrap();
            d.quiet();
            let to = To { title: "Paint".into(), goal: "Done".into(), cards: vec![id], ..To::default() };
            let new = d.app.open_thread(d.thread, "kai", &to).unwrap().id;
            d.quiet();
            {
                let db = d.app.db();
                let mira = db.member_by_name(new, "mira").unwrap();
                let run = db.create_run(&mira, "").unwrap();
                db.finish_run(run.id, "ok", None).unwrap();
                assert!(db.remind_ready(&mira, run.id, &db.cards(new).unwrap()).unwrap());
                assert_eq!(db.members_to_wake().unwrap()[0].name, "june");
            }
            d.quiet();
            let step = Said { kind: SaidKind::Answer, card: None, answers: Some(q.id) };
            let extra = MessageExtra { step: Some(step), ..Default::default() };
            let chat = if from_old { d.thread } else { new };
            let answer = d.app.post(chat, "june", "blue", &extra).unwrap();
            assert_eq!(answer.group_id, new);
            let db = d.app.db();
            assert!(db.card(new, id).unwrap().open.is_none());
            assert_eq!(db.message(d.thread, q.id).unwrap().text, q.text);
            let wakes = db.members_to_wake().unwrap();
            assert_eq!(wakes.len(), 1);
            assert_eq!((wakes[0].group_id, wakes[0].name.as_str()), (new, "mira"));
        }
    }

    #[tokio::test]
    async fn competing_moves_route_only_the_winning_copy() {
        let d = demo("competing-moves");
        let extra = MessageExtra::default();
        let other = d.app.begin_thread(d.main, "Other", None, "", &extra).unwrap().0;
        let m = d.app.post(d.main, BOSS, "move once", &extra).unwrap();
        // Both requests read the same original before either gets to post.
        let to = To { thread: Some(d.thread), ..To::default() };
        let (_, copy) = d.app.move_message(d.main, m.id, BOSS, &to).unwrap();
        let stale = MessageExtra {
            meta: Some(json!({ "moved_from": { "thread": d.main, "message": m.id } })),
            ..Default::default()
        };
        assert!(d.app.post_waking(other.id, BOSS, &m.text, &stale, &[], Some(&m)).is_err());
        let db = d.app.db();
        assert_eq!(db.message(d.main, m.id).unwrap().meta.unwrap()["moved_to"]["message"], copy.id);
        assert_eq!(db.max_message_id(other.id).unwrap(), 0);
        assert!(db.pending(db.lead(other.id).unwrap().id).unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_deleted_project_cannot_pause_its_replacement() {
        let d = demo("delete-paused");
        let gone = d.app.db().create_group("gone", "/gone").unwrap().id;
        d.app.db().pause(gone).unwrap();
        crate::pause::changed(&d.app).unwrap();
        d.app.delete_group(gone).unwrap();
        assert!(crate::pause::paused_in(&d.home).is_empty());
        let db = d.app.db();
        let new = db.begin_thread(d.main, "new", true, None).unwrap();
        assert_eq!(new.id, gone);
        assert!(db.pauses().unwrap().is_empty());
        // Simulate a pause left by an older daemon. Only the project or global pause applies.
        db.pause(gone).unwrap();
        assert!(db.paused_since(new.id).unwrap().is_none());
        assert!(db.pauses().unwrap().is_empty());
        let lead = db.lead(new.id).unwrap();
        drop(db);
        d.app.post(new.id, BOSS, "ready", &MessageExtra::default()).unwrap();
        let db = d.app.db();
        assert_eq!(db.members_to_wake().unwrap()[0].id, lead.id);
        for project in [d.main, 0] {
            db.pause(project).unwrap();
            assert!(db.paused_groups().unwrap().contains(&new.id));
            assert!(db.members_to_wake().unwrap().is_empty());
            db.unpause(project).unwrap();
            assert_eq!(db.members_to_wake().unwrap()[0].id, lead.id);
        }
    }

    #[tokio::test]
    async fn undo_after_a_thread_is_deleted_leaves_reused_ids_alone() {
        for reuse_message in [false, true] {
            let d = demo("undo-deleted");
            let extra = MessageExtra::default();
            let m = d.app.post(d.main, BOSS, "move this", &extra).unwrap();
            let (gone, copy) = d.app.move_message(d.main, m.id, BOSS, &To::default()).unwrap();
            d.app.delete_group(gone.id).unwrap();
            let (new, _) = d.app.begin_thread(d.main, "Other", None, "", &extra).unwrap();
            assert_eq!(new.id, gone.id);
            if reuse_message {
                let fresh = d.app.post(new.id, BOSS, "unrelated", &extra).unwrap();
                assert_eq!(fresh.id, copy.id);
            }
            let back = d.app.undo_move(d.main, m.id).unwrap();
            assert_eq!(back.meta.unwrap()["moved_back"], true);
            let db = d.app.db();
            assert!(db.group(new.id).unwrap().closed_at.is_none());
            let pending = db.pending(db.lead(new.id).unwrap().id).unwrap();
            assert_eq!(pending.len(), usize::from(reuse_message));
            if reuse_message {
                assert_eq!(pending[0].text, "unrelated");
                assert!(db.message(new.id, copy.id).unwrap().meta.is_none());
            }
        }
    }

    #[tokio::test]
    async fn a_message_of_the_boss_goes_to_a_thread_and_back() {
        let d = demo("move");
        let say = |text: &str| d.app.post(d.main, BOSS, text, &MessageExtra::default()).unwrap();
        let card = d.app.create_card(d.main, "lead", "Old", "", Some("mira"), None, &[]).unwrap().id;
        d.quiet();

        // into an open one: its owner is woken, not the lead
        let m = say("make the footer blue");
        let to = To { thread: Some(d.thread), ..To::default() };
        assert!(d.app.move_message(d.main, m.id, "mira", &to).is_err(), "not anybody");
        let (g, there) = d.app.move_message(d.main, m.id, "lead", &to).unwrap();
        assert_eq!((g.id, there.sender.as_str(), d.woken()), (d.thread, BOSS, vec!["kai".to_string()]));
        let left = d.app.db().message(d.main, m.id).unwrap();
        assert_eq!(left.meta.unwrap()["moved_to"], json!({ "thread": d.thread, "message": there.id }));
        assert!(d.app.move_message(d.main, m.id, BOSS, &to).is_err(), "once");
        let back = d.app.undo_move(d.main, m.id).unwrap();
        assert!(back.meta.unwrap().get("moved_to").is_none());
        assert!(d.app.db().group(d.thread).unwrap().closed_at.is_none(), "it had more than this");
        d.quiet();

        // into a new one, with a card of main's as its step
        let m = say("a page for the team");
        let to = To {
            title: "Team page".into(),
            goal: "It is there.".into(),
            owner: Some("mira".into()),
            after: vec![d.thread],
            cards: vec![card],
            ..To::default()
        };
        let (g, _) = d.app.move_message(d.main, m.id, "lead", &to).unwrap();
        assert_eq!(d.since(), ["mira"]);
        let w = d.app.db().work(&g).unwrap().unwrap();
        assert_eq!((w.owner.as_str(), w.goal.as_str(), w.steps.total), ("mira", "It is there.", 1));
        assert_eq!((w.state.as_str(), w.waiting_on), ("waits", vec![d.thread]));
        assert!(d.app.update_work(d.thread, BOSS, None, None, Some(&[g.id])).is_err(), "a loop");
        // another answers for it
        d.app.update_work(g.id, "lead", None, Some("june"), None).unwrap();
        assert_eq!(d.since(), ["june"]);
        // the one it waited on is done
        d.app.close_thread(d.thread, "kai", "blue now", false).unwrap();
        assert_eq!(d.since(), ["june"]);

        // taken back while the lead's turn that moved it still runs: told, not lost with that turn
        let m = say("and a menu");
        let lead = d.app.db().member_by_name(d.main, "lead").unwrap();
        let run = d.app.db().create_run(&lead, "").unwrap();
        d.app.db().claim(lead.id, run.id).unwrap();
        d.app.move_message(d.main, m.id, "lead", &To::default()).unwrap();
        d.app.undo_move(d.main, m.id).unwrap();
        d.app.db().ack_run(run.id).unwrap();
        let left = d.app.db().pending(lead.id).unwrap();
        assert_eq!(left[0].meta.as_ref().unwrap()["code"], "message_moved_back");
        d.quiet();

        // cards that belong together leave together
        let add = |title: &str, parent, after: &[i64]| {
            d.app.create_card(d.main, "lead", title, "", None, parent, after).unwrap().id
        };
        let first = add("First", None, &[]);
        let (then, part) = (add("Then", None, &[first]), add("Part", Some(first), &[]));
        for alone in [first, then, part] {
            let to = To { cards: vec![alone], goal: "g".into(), title: "t".into(), ..To::default() };
            let e = d.app.open_thread(d.main, "lead", &to).unwrap_err().to_string();
            assert!(e.contains("belong together with #card-"), "{e}");
        }
        let to = To { cards: vec![first, then], goal: "g".into(), title: "t".into(), ..To::default() };
        let g = d.app.open_thread(d.main, "lead", &to).unwrap();
        let db = d.app.db();
        assert_eq!(db.card(g.id, then).unwrap().waiting_on, [first]);
        assert_eq!(db.card(g.id, part).unwrap().parent, Some(first));
        drop(db);
        d.quiet();

        // a thread that is only this message is closed when it is taken back
        let m = say("never mind this");
        let (g, _) = d.app.move_message(d.main, m.id, BOSS, &To::default()).unwrap();
        d.app.undo_move(d.main, m.id).unwrap();
        assert!(d.app.db().group(g.id).unwrap().closed_at.is_some());
        assert_eq!(d.woken(), Vec::<String>::new());
        d.app.db().sql("UPDATE inbox SET not_before = 1 WHERE acked = 0 AND not_before IS NOT NULL");
        assert_eq!(d.since(), ["lead"], "it is main's again, though the lead had read it");

        // an owner whose turn failed: the lead hears of it in main
        let g = d.app.db().threads(d.main).unwrap().into_iter().find(|t| t.title.as_deref() == Some("Team page"));
        let (g, lead) = (g.unwrap(), d.app.db().lead(d.main).unwrap());
        let june = d.app.db().lead(g.id).unwrap();
        crate::alerts::failed(&d.app, &june, "no network", "");
        assert!(d.app.db().pending(lead.id).unwrap().last().unwrap().text.contains("Team page"));

        // an owner who leaves the project: the lead answers for the thread, and has what was not read
        let unread = d.app.post(g.id, BOSS, "one more thing", &MessageExtra::default()).unwrap().id;
        d.app.dismiss(d.main, BOSS, "june").unwrap();
        let now = d.app.db().lead(g.id).unwrap();
        assert_eq!(now.name, "lead");
        let has = d.app.db().pending(now.id).unwrap();
        assert!(has[0].id == unread && has[1].text.contains("you answer for this thread"), "{has:?}");
    }

    #[test]
    fn an_ignored_thread_reminder_reaches_headquarters_once() {
        let d = demo("thread-reminder");
        d.work();
        d.app.wake_owners(chrono::Utc::now() + chrono::Duration::minutes(1)).unwrap();
        let (who, run, hq) = {
            let db = d.app.db();
            let who = db.lead(d.thread).unwrap();
            let run = db.create_run(&who, "").unwrap();
            db.claim(who.id, run.id).unwrap();
            db.ack_run(run.id).unwrap();
            db.finish_run(run.id, "ok", None).unwrap();
            (who, run, db.lead(d.main).unwrap())
        };
        for _ in 0..2 {
            crate::waiting::after_turn(&d.app, d.thread, Some((who.id, run.id)));
            let db = d.app.db();
            let hq_notes = db.pending(hq.id).unwrap();
            assert_eq!(hq_notes.len(), 1);
            assert_eq!(hq_notes[0].kind, "note");
            assert!(db.pending(who.id).unwrap().is_empty());
        }
    }

    impl Demo {
        /// `who` takes what waits for them, does nothing about it and ends the turn.
        fn turn(&self, who: &str) {
            let ended = {
                let db = self.app.db();
                let m = db.member_by_name(self.thread, who).unwrap();
                let run = db.create_run(&m, "").unwrap();
                db.claim(m.id, run.id).unwrap();
                db.ack_run(run.id).unwrap();
                db.finish_run(run.id, "ok", None).unwrap();
                (m.id, run.id)
            };
            crate::waiting::after_turn(&self.app, self.thread, Some(ended));
        }

        fn begun(&self, who: &str) -> i64 {
            let id = self.app.create_card(self.thread, "kai", "Links", "", Some(who), None, &[]).unwrap().id;
            let doing = CardPatch { status: Some("doing".into()), ..Default::default() };
            self.app.update_card(self.thread, who, id, doing).unwrap();
            self.quiet();
            id
        }
    }

    #[test]
    fn a_step_begun_that_waits_for_somebody_at_rest_reminds_them_once() {
        let nobody = Vec::<String>::new();
        // handed in, and its owner only says so
        let d = demo("handed-in");
        let id = d.begun("mira");
        d.step("mira", "The links work.", SaidKind::Finished, Some(id), None).unwrap();
        d.turn("mira");
        assert_eq!(d.woken(), ["kai"], "by the hand-in, with nothing added");
        d.say("kai", "Please commit (whose name got lost)");
        d.turn("kai");
        assert_eq!(d.woken(), ["kai"]);
        let told = {
            let db = d.app.db();
            let told = db.pending(db.lead(d.thread).unwrap().id).unwrap();
            assert_eq!((told.len(), told[0].kind.as_str()), (1, "note"));
            told[0].text.clone()
        };
        assert!(told.contains(&format!("#card-{id}")) && told.contains("mira handed it in"), "{told}");
        // read, and left: Headquarters hears of it, once; the thread's own reminder adds nothing
        d.turn("kai");
        assert_eq!(d.since(), ["lead"]);
        d.turn("kai");
        d.work();
        d.app.wake_owners(chrono::Utc::now() + chrono::Duration::minutes(1)).unwrap();
        assert_eq!(d.woken(), nobody);

        // a question put to june goes to june
        let d = demo("asked");
        let id = d.begun("mira");
        d.step("mira", "@june which colour?", SaidKind::Question, Some(id), None).unwrap();
        d.turn("june");
        assert_eq!(d.woken(), ["june"]);

        // begun and left lying: whoever has it
        let d = demo("left");
        d.begun("mira");
        d.turn("mira");
        assert_eq!(d.woken(), ["mira"]);
    }

    #[test]
    fn a_step_that_waits_for_something_real_reminds_nobody() {
        for case in ["at work", "command", "wake-up", "boss", "held", "thread"] {
            let d = demo(&format!("real-{}", case.replace(' ', "-")));
            let id = d.begun("mira");
            d.step("mira", "The links work.", SaidKind::Finished, Some(id), None).unwrap();
            d.quiet();
            let set =
                |what: &str, who: &str| d.app.db().sql(&format!("UPDATE members SET {what} WHERE name = '{who}'"));
            let waits = |kind: &str| format!("waiting = '{}'", json!({ "kind": kind, "what": "x", "since": "" }));
            match case {
                "at work" => set("status = 'working'", "june"),
                "command" | "wake-up" => {
                    // (what members wait on is worked out again at the end of a turn: asked directly)
                    set(&waits(if case == "command" { "process" } else { "wakeup" }), "june");
                    let db = d.app.db();
                    let kai = db.lead(d.thread).unwrap();
                    let run = db.create_run(&kai, "").unwrap();
                    db.finish_run(run.id, "ok", None).unwrap();
                    let cards = db.cards_light(d.thread).unwrap();
                    assert!(!db.remind_ready(&kai, run.id, &cards).unwrap(), "{case}");
                    continue;
                }
                "boss" => {
                    let ask = MessageExtra { ask: true, ..Default::default() };
                    d.app.post(d.thread, "kai", "Blue?", &ask).unwrap();
                }
                "held" => {
                    d.say("mira", "@june have a look");
                }
                _ => {
                    let to = To { title: "Next".into(), goal: "g".into(), owner: Some("june".into()), ..To::default() };
                    let other = d.app.open_thread(d.main, "lead", &to).unwrap().id;
                    d.app.db().set_work(d.thread, None, Some(&[other]), None).unwrap();
                    d.quiet();
                }
            }
            d.turn("kai");
            assert!(!d.woken().contains(&"kai".to_string()), "{case}");
        }
    }

    #[tokio::test]
    async fn a_thread_that_stands_still_wakes_its_owner_once() {
        let d = demo("still");
        let look = |minutes: i64| {
            d.work();
            d.app.wake_owners(chrono::Utc::now() + chrono::Duration::minutes(minutes)).unwrap();
        };
        look(-10);
        assert_eq!(d.woken(), Vec::<String>::new(), "at rest only a moment");
        look(1);
        assert_eq!((d.since(), d.work().state.as_str()), (vec!["kai".to_string()], "stopped"));
        // what the owner says changes nothing, and nobody is woken for it again
        d.say("kai", "hm");
        look(1);
        assert_eq!((d.woken(), d.work().state.as_str()), (vec![], "stopped"));
        // the boss speaks: a new start
        d.say(BOSS, "go on");
        assert_eq!((d.since(), d.work().state.as_str()), (vec!["kai".to_string()], "idle"));
        look(1);
        assert_eq!((d.since(), d.work().state.as_str()), (vec!["kai".to_string()], "stopped"));
        d.step("mira", "done", SaidKind::Finished, None, None).unwrap();
        d.quiet();
        assert_eq!(d.work().state, "idle", "a step came back");

        // a program left running is nothing the thread waits for; a wake-up is
        let wait = |kind: &str| {
            let w = json!({ "kind": kind, "what": "x", "since": "" });
            d.app.db().sql(&format!("UPDATE members SET waiting = '{w}' WHERE name = 'kai'"));
            d.work().state
        };
        assert_eq!((wait("process"), wait("wakeup")), ("idle".to_string(), "waits".to_string()));
        look(1);
        assert_eq!(d.woken(), Vec::<String>::new());
        d.app.db().sql("UPDATE members SET waiting = NULL");

        // its owner was stopped by the boss: shown, and left alone
        d.app.db().sql("UPDATE members SET status = 'stopped' WHERE name = 'kai'");
        look(1);
        assert_eq!((d.woken(), d.work().state.as_str()), (vec![], "stopped"));
        d.app.db().sql("UPDATE members SET status = 'idle'");

        // without a goal (a talk), or done: never
        d.app.db().set_goal(d.thread, "").unwrap();
        look(1);
        d.app.db().set_goal(d.thread, "g").unwrap();
        d.app.close_thread(d.thread, "kai", "done", true).unwrap();
        look(1);
        assert_eq!(d.woken(), Vec::<String>::new());
    }

    /// A result stated leaves the thread open and at rest, starts what waited for it, once, and counts
    /// until something new comes up.
    #[tokio::test]
    async fn an_owner_states_the_result_and_the_thread_stays_open() {
        let d = demo("reached");
        let state = |text: &str| d.step("kai", text, SaidKind::Finished, None, None);
        let result = || d.work().reached.map(|r| r.text);
        let look = || {
            d.work();
            d.app.wake_owners(chrono::Utc::now() + chrono::Duration::minutes(1)).unwrap();
            d.since()
        };
        let next = |after| {
            let to = To { title: "Next".into(), goal: "g".into(), owner: Some("mira".into()), after, ..To::default() };
            let id = d.app.open_thread(d.main, "lead", &to).unwrap().id;
            d.quiet();
            id
        };
        let waits = |id: i64| {
            let db = d.app.db();
            db.work(&db.group(id).unwrap()).unwrap().unwrap().waiting_on
        };
        let first = next(vec![d.thread]);
        assert_eq!(waits(first), [d.thread]);

        // not over an open task, nor in the Main thread, where nothing ends
        let task = || d.app.create_card(d.thread, "kai", "Links", "", Some("june"), None, &[]).unwrap().id;
        let card = task();
        assert!(state("All of it.").unwrap_err().to_string().contains(&format!("#card-{card}")));
        d.app.db().sql("UPDATE cards SET status = 'done'");
        let said = MessageExtra {
            step: Some(Said { kind: SaidKind::Finished, card: None, answers: None }),
            ..Default::default()
        };
        assert!(d.app.post(d.main, "lead", "All of it.", &said).is_err());
        assert!(d.app.post(d.thread, "kai", "", &said).is_err());
        d.quiet();

        let done = state("**The footer is right.**\n\nmore").unwrap();
        assert_eq!(d.since(), ["mira"], "who waited can start");
        assert_eq!((waits(first), result().as_deref()), (vec![], Some("The footer is right.")));
        assert_eq!(d.work().to_boss.map(|b| b.message), Some(done.id), "it is for the boss to read");
        assert!(d.app.db().group(d.thread).unwrap().closed_at.is_none());
        assert_eq!((look().contains(&"kai".to_string()), d.work().state.as_str()), (false, "idle"));
        assert!(waits(next(vec![d.thread])).is_empty(), "opened later: it is there already");

        // the boss wants more: it can stand still again, and who has started goes on
        d.say(BOSS, "and the header");
        d.quiet();
        assert_eq!((result(), waits(first)), (None, vec![]));
        let late = next(vec![d.thread]);
        assert_eq!(waits(late), [d.thread]);
        assert!(look().contains(&"kai".to_string()));
        assert_eq!(d.work().state, "stopped");
        state("The header too.").unwrap();
        assert_eq!((d.since(), d.work().state.as_str()), (vec!["mira".to_string()], "idle"), "only the late one");

        // a new task, or another goal
        task();
        assert_eq!(result(), None);
        d.app.db().sql("UPDATE cards SET status = 'done'");
        assert!(result().is_some());
        d.app.db().set_goal(d.thread, "It is blue.").unwrap();
        assert_eq!(result(), None);

        // the boss closes it: with the result stated, and nobody is woken again
        state("It is blue.").unwrap();
        d.quiet();
        let closed = d.app.close_thread(d.thread, BOSS, "", true).unwrap();
        assert_eq!((closed.result.as_deref(), d.woken()), (Some("It is blue."), vec![]));
        d.app.reopen_thread(d.thread, BOSS).unwrap();
        assert_eq!(result(), None);
    }

    #[tokio::test]
    async fn a_deleted_thread_frees_those_that_waited_on_it() {
        let d = demo("gone");
        let to =
            |after| To { title: "Next".into(), goal: "g".into(), owner: Some("mira".into()), after, ..To::default() };
        d.app.open_thread(d.main, "lead", &to(vec![d.thread])).unwrap();
        let other = d.app.open_thread(d.main, "lead", &to(vec![])).unwrap().id;
        d.app.open_thread(d.main, "lead", &to(vec![d.thread, other])).unwrap();
        d.quiet();
        d.app.delete_group(d.thread).unwrap();
        assert_eq!(d.since(), ["mira"], "not the one that waits on another too");
        d.app.close_thread(other, BOSS, "", true).unwrap();
        d.quiet();
        // the project itself: nobody is woken on the way
        d.app.delete_group(d.main).unwrap();
        assert!(d.woken().is_empty());
    }

    /// A repository with a.txt and b.txt as the project's folder, and what makes a card's worktree there.
    fn repository(d: &Demo) -> (PathBuf, impl Fn(i64, &str) -> PathBuf) {
        let repo = d.home.join("repo");
        std::fs::create_dir_all(&repo).unwrap();
        let at = repo.clone();
        let git = move |args: &[&str]| {
            let who = ["-c", "user.name=t", "-c", "user.email=t@example.com"];
            let out = crate::changes::git_output(&at, &[&who, args].concat()).unwrap();
            assert!(out.status.success(), "{args:?}: {}", String::from_utf8_lossy(&out.stderr));
        };
        git(&["init", "-q"]);
        for f in ["a.txt", "b.txt"] {
            std::fs::write(repo.join(f), "1\n").unwrap();
        }
        git(&["add", "."]);
        git(&["commit", "-qm", "one"]);
        d.app.db().sql(&format!("UPDATE groups SET cwd = '{}'", repo.to_string_lossy()));
        let tree = move |thread: i64, who: &str| {
            let card = d.app.create_card(thread, who, "Step", "", Some(who), None, &[]).unwrap().id;
            let dir = d.home.join(format!("t{card}"));
            git(&["worktree", "add", "-q", "-b", &format!("q/{card}-step"), &dir.to_string_lossy()]);
            dir
        };
        (repo, tree)
    }

    #[tokio::test]
    async fn the_app_is_told_which_chats_change_the_same_files() {
        let d = demo("shares");
        let (_, tree) = repository(&d);
        let to = To {
            title: "Header".into(),
            goal: "g".into(),
            owner: Some("mira".into()),
            after: vec![d.thread],
            ..To::default()
        };
        let second = d.app.open_thread(d.main, "lead", &to).unwrap().id;
        let (hq, one, two) = (tree(d.main, "june"), tree(d.thread, "kai"), tree(second, "mira"));
        let mut events = d.app.subscribe();
        let mut told = || {
            d.app.warn_same_files().unwrap();
            tell_shares(&d.app);
            let all = std::iter::from_fn(|| events.try_recv().ok());
            all.filter_map(|e| match e {
                Event::Shares { group_id, shares } => Some((group_id, shares)),
                _ => None,
            })
            .collect::<Vec<_>>()
        };
        std::fs::write(one.join("a.txt"), "2\n").unwrap();
        std::fs::write(hq.join("b.txt"), "2\n").unwrap();
        assert_eq!(told(), vec![], "different files");
        for f in ["a.txt", "b.txt"] {
            std::fs::write(two.join(f), "3\n").unwrap();
        }
        std::fs::write(one.join("b.txt"), "2\n").unwrap();
        let pair = |a, b, files| Shares { threads: [a, b], files };
        // the two threads too, although one waits on the other
        let all = vec![pair(d.main, d.thread, 1), pair(d.main, second, 1), pair(d.thread, second, 2)];
        assert_eq!(told(), vec![(d.main, all.clone())]);
        assert_eq!(d.app.shares(&d.app.db(), d.main).unwrap(), all, "what the lists carry");
        assert_eq!(told(), vec![], "nothing changed");
        d.app.close_thread(second, "mira", "done", true).unwrap();
        assert_eq!(told(), vec![(d.main, vec![all[0].clone()])], "a closed thread is near nobody");
        let card = d.app.db().cards_light(d.main).unwrap()[0].id;
        d.app.db().sql(&format!("UPDATE cards SET status = 'done' WHERE id = {card}"));
        assert_eq!(told(), vec![(d.main, vec![])], "nor does a finished task of Headquarters count");
    }

    #[tokio::test]
    async fn two_threads_that_change_the_same_files_are_told_once() {
        let d = demo("files");
        let (repo, tree) = repository(&d);
        let to = To { title: "Header".into(), goal: "g".into(), owner: Some("mira".into()), ..To::default() };
        let second = d.app.open_thread(d.main, "lead", &to).unwrap().id;
        let (one, two) = (tree(d.thread, "kai"), tree(second, "mira"));
        d.quiet();
        std::fs::write(one.join("a.txt"), "2\n").unwrap();
        std::fs::write(two.join("b.txt"), "2\n").unwrap();
        d.app.warn_same_files().unwrap();
        assert_eq!(d.woken(), Vec::<String>::new(), "different files");
        // one committed, the other not
        let commit = ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qam", "two"];
        assert!(crate::changes::git_output(&one, &commit).unwrap().status.success());
        std::fs::write(two.join("a.txt"), "3\n").unwrap();
        d.app.warn_same_files().unwrap();
        assert_eq!(d.since(), ["mira"], "the one begun later makes room");
        let last = |thread| d.app.db().messages(thread, 0, None, 200).unwrap().pop().unwrap().meta.unwrap();
        assert_eq!(
            (&last(second)["params"]["files"], &last(second)["params"]["thread"]),
            (&json!(["a.txt"]), &json!(d.thread))
        );
        assert_eq!(last(d.thread)["params"]["thread"], second, "the other is told too");

        // what the app is told: whose branch each is, and the files both change
        let changes = d.app.changes.get(d.main, repo.clone(), true).await.unwrap().changes;
        let placed = |from| {
            let (roots, hidden) = d.app.placed(d.main, from, &changes).unwrap();
            assert_eq!(hidden, 0);
            let mut out: Vec<_> = roots.iter().map(|p| (p.thread, p.card.is_some(), p.shared.clone())).collect();
            out.sort_by_key(|p| p.0);
            out
        };
        let both = |with| vec![Shared { path: "a.txt".into(), threads: vec![with] }];
        let mut expected =
            vec![(None, false, vec![]), (Some(d.thread), true, both(second)), (Some(second), true, both(d.thread))];
        assert_eq!(placed(d.main), expected);
        d.app.close_thread(second, "mira", "done", true).unwrap();
        (expected[1].2, expected[2].2) = (vec![], vec![]);
        assert_eq!(placed(d.main), expected, "a closed thread keeps its branch and is in nobody's way");
        d.app.reopen_thread(second, BOSS).unwrap();
        // more than are shown: an open thread's branch is, wherever it stands
        let (own, folder): (Vec<_>, Vec<_>) = changes.roots.iter().cloned().partition(|r| r.kind == "worktree");
        let many = vec![folder[0].clone(); MAX_ROOTS + 5].into_iter().chain(own).collect();
        let many = Changes { roots: many, roots_hidden: 1 };
        let (roots, hidden) = d.app.placed(d.main, d.main, &many).unwrap();
        assert_eq!((roots.len(), hidden), (MAX_ROOTS + 2, 6));
        d.quiet();
        d.app.warn_same_files().unwrap();
        assert_eq!(d.woken(), Vec::<String>::new(), "once");
    }
}
