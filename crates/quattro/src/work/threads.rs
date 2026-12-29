//! Thread goals, ownership and dependencies, including moving a conversation to another thread.

use std::time::Duration;

use anyhow::{Context, Result, bail};
use serde_json::json;

use crate::app::App;
use crate::coded::{Notice, coded};
use crate::model::{BOSS, Event, Group, Member, Message, ThreadWork};
use crate::store::{MessageExtra, Store};

/// How soon a message moved back wakes who answers for its chat.
const BACK: Duration = Duration::from_secs(5);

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
                let Some(project_id) = db.group(m.group_id)?.project_id else { continue };
                db.member_by_name(m.group_id, &db.lead(project_id)?.name)?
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
        let project_id = self.project_main_chat_id(chat);
        if self.db().lead(project_id)?.name == by { Ok(()) } else { self.require_lead_or_boss(chat, by) }
    }

    /// The lead begins a thread in its own words: its owner is told the goal and goes on from there.
    pub fn open_thread(&self, from: i64, by: &str, to: &To) -> Result<Group> {
        self.may_steer(from, by)?;
        let here = self.db().group(from)?;
        if to.goal.trim().is_empty() || to.title.trim().is_empty() {
            bail!("a thread needs a title, and a goal that says all its owner needs to know");
        }
        let g = self.begin_from(from, here.project_id.unwrap_or(here.id), None, to)?;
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
        let project_id = here.project_id.unwrap_or(here.id);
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
                if g.project_id.unwrap_or(g.id) != project_id {
                    bail!("{} is not a thread of this project", g.name);
                }
                db.check_open(t)?;
                g
            }
            None => self.begin_from(from, project_id, Some(id), to)?,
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
                    self.move_cards(there.id, &to.cards, from)?;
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
        let project_id = here.project_id.unwrap_or(here.id);
        for t in threads {
            let db = self.db();
            let g = db.group(*t)?;
            if g.project_id != Some(project_id) || g.id == from {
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
    fn begin_from(&self, from: i64, project_id: i64, message: Option<i64>, to: &To) -> Result<Group> {
        self.db().check_movable(from, &to.cards)?;
        let owner = to.owner.as_deref().map(|o| self.member(from, o)).transpose()?;
        let (g, _) = self.begin_thread(project_id, &to.title, Some((from, message)), "", &MessageExtra::default())?;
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
            self.move_cards(from, &to.cards, g.id)
        })();
        if let Err(e) = ready {
            self.delete_group(g.id)?;
            return Err(e);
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
                let soon = (chrono::Utc::now() + BACK).timestamp_millis();
                let lead = db.lead(from)?;
                Ok((back, lead.name, db.route_again(lead.id, id, soon)?, destination))
            })?
        };
        if let Some((there, withdrawn, empty)) = destination {
            let copy = withdrawn.id;
            self.emit(Event::Message { group_id: there.id, message: withdrawn });
            let on = self.db().goes_on_in(there.id)?;
            if there.closed_at.is_some() && on == there.id {
            } else if empty && on == there.id {
                self.close_thread(there.id, BOSS, "", true)?;
            } else {
                let owner = self.db().lead(on)?.name;
                self.notify(on, Notice::message_taken_back(&owner, copy), &[&owner]);
            }
        }
        self.emit(Event::Message { group_id: from, message: back.clone() });
        if !routed {
            self.notify(from, Notice::message_moved_back(&lead, id), &[&lead]);
        }
        self.waiting_changed(from);
        Ok(back)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{Said, SaidKind, ThreadState};
    use crate::work::tests::{Demo, demo};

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

    #[tokio::test]
    async fn the_app_is_told_where_moved_cards_are_also_when_the_move_fails() {
        let d = demo("moved-cards");
        let create = |title: &str, parent| d.app.create_card(d.main, "lead", title, "", None, parent, &[]).unwrap().id;
        let whole = create("Links", None);
        let part = create("Long links", Some(whole));
        create("Apart", None);
        let to = To { title: "Links".into(), goal: "They work.".into(), cards: vec![whole], ..To::default() };
        let said = d.app.post(d.main, BOSS, "the links", &MessageExtra::default()).unwrap().id;
        let mut events = d.app.subscribe();
        let mut told = || Demo::told(&mut events).into_iter().map(|(chat, c)| (chat, c.id)).collect::<Vec<_>>();

        // the last word on each card is the chat it is in
        d.app.db().sql(
            "CREATE TRIGGER fail_copy BEFORE INSERT ON messages WHEN NEW.sender = 'boss'
             BEGIN SELECT RAISE(ABORT, 'test'); END;",
        );
        assert!(d.app.move_message(d.main, said, "lead", &to).is_err());
        let seen = told();
        assert_eq!(seen[2..], [(d.main, whole), (d.main, part)], "{seen:?}");
        assert_eq!(d.app.db().cards(d.main).unwrap().len(), 3);

        d.app.db().sql("DROP TRIGGER fail_copy;");
        let there = d.app.move_message(d.main, said, "lead", &to).unwrap().0.id;
        assert_eq!(told(), [(there, whole), (there, part)]);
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
    async fn a_moved_task_says_in_which_chat_its_messages_stand() {
        let d = demo("moved-messages");
        let begun = |title: &str| d.app.create_card(d.thread, "kai", title, "", Some("mira"), None, &[]).unwrap().id;
        let (asked, handed_in) = (begun("Paint"), begun("Draw"));
        d.step("mira", "@june which colour?", SaidKind::Question, Some(asked), None).unwrap();
        d.step("mira", "the drawing is there", SaidKind::Finished, Some(handed_in), None).unwrap();
        d.quiet();
        let chats = |thread: i64| {
            let db = d.app.db();
            let open = db.card(thread, asked).unwrap().open.unwrap().group_id;
            (open, db.card(thread, handed_in).unwrap().result.unwrap().group_id)
        };
        assert_eq!(chats(d.thread), (None, None), "in the task's own chat");
        let to = To { title: "Paint".into(), goal: "Done".into(), cards: vec![asked, handed_in], ..To::default() };
        let new = d.app.open_thread(d.thread, "kai", &to).unwrap().id;
        assert_eq!(chats(new), (Some(d.thread), Some(d.thread)));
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
        crate::daemon::pause::changed(&d.app).unwrap();
        d.app.delete_group(gone).unwrap();
        assert!(crate::daemon::pause::paused_in(&d.home).is_empty());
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
        for project_id in [d.main, 0] {
            db.pause(project_id).unwrap();
            assert!(db.paused_groups().unwrap().contains(&new.id));
            assert!(db.members_to_wake().unwrap().is_empty());
            db.unpause(project_id).unwrap();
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
        assert_eq!((w.state, w.waiting_on), (ThreadState::Waits, vec![d.thread]));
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
        crate::work::alerts::failed(&d.app, &june, "no network", "");
        assert!(d.app.db().pending(lead.id).unwrap().last().unwrap().text.contains("Team page"));

        // an owner who leaves the project: the lead answers for the thread, and has what was not read
        let unread = d.app.post(g.id, BOSS, "one more thing", &MessageExtra::default()).unwrap().id;
        d.app.dismiss(d.main, BOSS, "june").unwrap();
        let now = d.app.db().lead(g.id).unwrap();
        assert_eq!(now.name, "lead");
        let has = d.app.db().pending(now.id).unwrap();
        assert!(has[0].id == unread && has[1].text.contains("you answer for this thread"), "{has:?}");
    }
}
