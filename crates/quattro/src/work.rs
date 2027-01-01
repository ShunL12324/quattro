//! The work is what wakes a member, the chat is where it is told. A thread is one matter, with a
//! goal, an owner (its lead) and a state (Store::work). It holds the tasks for it: the cards, each
//! with an owner of its own. Headquarters (the project's main chat) holds tasks too.
//!
//! Who is woken at once:
//! - by the boss: always, as in any chat;
//! - by what a member says about the work (`quattro done | question | answer | problem | back`,
//!   [`crate::model::Said`]): whom it is for ([`plan`]);
//! - by the owner's plain words to a member: the owner hands out the work;
//! - by a card given, freed or finished, a wake-up, a thread waited on that has its result.
//!
//! Progress (`quattro note`) wakes nobody. Any other plain sentence to a member is held back
//! ([`HELD`]): it comes along with the next thing that wakes them, or wakes them itself then. So
//! nothing said to somebody is lost, whatever it was called.

pub(crate) mod alerts;
pub(crate) mod desk;
pub(crate) mod fork;
pub(crate) mod kept;
pub(crate) mod plan;
pub(crate) mod prompts;
pub(crate) mod right_now;
pub(crate) mod waiting;

mod at_hand;
mod ending;
mod merge;
mod routing;
mod shares;
mod threads;

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use anyhow::Result;
use tokio::sync::Notify;

use crate::app::App;
use crate::changes::Shared;
use crate::coded::Notice;
use crate::model::{Event, Shares, ThreadWork};

pub(crate) use at_hand::{answered, asked_on, begin, meant, tick};
pub(crate) use routing::{HELD, carry_out, holds, plan};
pub(crate) use threads::{To, check_unmoved, link_move};

/// How long a thread with a goal may be at rest before its owner is told, once.
const STILL: Duration = Duration::from_secs(600);
/// How often threads at rest are looked for …
const LOOK_EVERY: Duration = Duration::from_secs(60);
/// … and, every so many looks, threads that change the same files.
const FILES_EVERY: u32 = 3;

impl App {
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

    /// The thread may stand differently: looked at soon ([`follow`]).
    pub(crate) fn mark(&self, group: i64) {
        self.work.marked.lock().unwrap_or_else(PoisonError::into_inner).insert(group);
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
    let marked = std::mem::take(&mut *app.work.marked.lock().unwrap_or_else(PoisonError::into_inner));
    for id in marked {
        let work = {
            let db = app.db();
            db.group(id).and_then(|g| db.work(&g))
        };
        let mut told = app.work.told.lock().unwrap_or_else(PoisonError::into_inner);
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
    let compared: Vec<i64> = app.work.shares.lock().unwrap_or_else(PoisonError::into_inner).keys().copied().collect();
    // (held throughout: two that tell at once would tell in the wrong order)
    let mut told = app.work.shares_told.lock().unwrap_or_else(PoisonError::into_inner);
    let known: HashSet<i64> = told.keys().copied().chain(compared).collect();
    for project_id in known {
        let Ok(shares) = app.shares(&app.db(), project_id) else { continue };
        if told.get(&project_id).map_or(&[][..], Vec::as_slice) != shares {
            told.insert(project_id, shares.clone());
            app.emit(Event::Shares { group_id: project_id, shares });
        }
    }
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use serde_json::json;

    use super::*;
    use crate::app::Config;
    use crate::model::{BOSS, Card, Message, MessageKind, Said, SaidKind, ThreadState};
    use crate::store::{CardPatch, MemberConfig, MessageExtra, Store};
    use crate::tasks::CardStatus;

    pub(super) struct Demo {
        pub(super) app: Arc<App>,
        pub(super) home: PathBuf,
        pub(super) main: i64,
        /// A thread kai answers for.
        pub(super) thread: i64,
    }

    impl Drop for Demo {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.home);
        }
    }

    pub(super) fn demo(name: &str) -> Demo {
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
        pub(super) fn woken(&self) -> Vec<String> {
            self.app.db().members_to_wake().unwrap().into_iter().map(|m| m.name).collect()
        }

        /// Everybody has read everything.
        pub(super) fn quiet(&self) {
            self.app.db().sql("UPDATE inbox SET acked = 1");
        }

        pub(super) fn say(&self, who: &str, text: &str) -> Message {
            self.app.post(self.thread, who, text, &MessageExtra::default()).unwrap()
        }

        pub(super) fn step(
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

        /// The cards the app was told of since the last look, each with its chat.
        pub(super) fn told(events: &mut tokio::sync::broadcast::Receiver<Event>) -> Vec<(i64, Card)> {
            let mut cards = vec![];
            while let Ok(e) = events.try_recv() {
                if let Event::Card { group_id, card } = e {
                    cards.push((group_id, card));
                }
            }
            cards
        }

        /// Who was woken since the last look.
        pub(super) fn since(&self) -> Vec<String> {
            let w = self.woken();
            self.quiet();
            w
        }

        pub(super) fn work(&self) -> ThreadWork {
            let db = self.app.db();
            db.work(&db.group(self.thread).unwrap()).unwrap().unwrap()
        }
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
            waiting::after_turn(&d.app, d.thread, Some((who.id, run.id)));
            let db = d.app.db();
            let hq_notes = db.pending(hq.id).unwrap();
            assert_eq!(hq_notes.len(), 1);
            assert_eq!(hq_notes[0].kind, MessageKind::Note);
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
            waiting::after_turn(&self.app, self.thread, Some(ended));
        }

        fn begun(&self, who: &str) -> i64 {
            let id = self.app.create_card(self.thread, "kai", "Links", "", Some(who), None, &[]).unwrap().id;
            let doing = CardPatch { status: Some(CardStatus::Doing), ..Default::default() };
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
        assert_eq!((d.since(), d.work().state), (vec!["kai".to_string()], ThreadState::Stopped));
        // what the owner says changes nothing, and nobody is woken for it again
        d.say("kai", "hm");
        look(1);
        assert_eq!((d.woken(), d.work().state), (vec![], ThreadState::Stopped));
        // the boss speaks: a new start
        d.say(BOSS, "go on");
        assert_eq!((d.since(), d.work().state), (vec!["kai".to_string()], ThreadState::Idle));
        look(1);
        assert_eq!((d.since(), d.work().state), (vec!["kai".to_string()], ThreadState::Stopped));
        d.step("mira", "done", SaidKind::Finished, None, None).unwrap();
        d.quiet();
        assert_eq!(d.work().state, ThreadState::Idle, "a step came back");

        // a program left running is nothing the thread waits for; a wake-up is
        let wait = |kind: &str| {
            let w = json!({ "kind": kind, "what": "x", "since": "" });
            d.app.db().sql(&format!("UPDATE members SET waiting = '{w}' WHERE name = 'kai'"));
            d.work().state
        };
        assert_eq!((wait("process"), wait("wakeup")), (ThreadState::Idle, ThreadState::Waits));
        look(1);
        assert_eq!(d.woken(), Vec::<String>::new());
        d.app.db().sql("UPDATE members SET waiting = NULL");

        // its owner was stopped by the boss: shown, and left alone
        d.app.db().sql("UPDATE members SET status = 'stopped' WHERE name = 'kai'");
        look(1);
        assert_eq!((d.woken(), d.work().state), (vec![], ThreadState::Stopped));
        d.app.db().sql("UPDATE members SET status = 'idle'");

        // without a goal (a talk), or done: never
        d.app.db().set_goal(d.thread, "").unwrap();
        look(1);
        d.app.db().set_goal(d.thread, "g").unwrap();
        d.app.close_thread(d.thread, "kai", "done", true).unwrap();
        look(1);
        assert_eq!(d.woken(), Vec::<String>::new());
    }
}
