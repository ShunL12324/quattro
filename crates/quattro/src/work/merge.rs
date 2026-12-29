//! The boss wants two threads to be one. Somebody has to understand both for that, so it goes in two
//! steps: whoever works in the one that closes writes down what they know, and the owner of the one
//! that goes on reads it all; then that owner says what holds for both. With that, everything that
//! hangs on the other moves over by itself (Store::merge_threads), and nothing is cut short: it waits,
//! also over a restart, for the turns that run there.

use anyhow::{Result, bail};

use crate::app::App;
use crate::coded::Notice;
use crate::model::{BOSS, Event, Group, MessageKind, SYSTEM};
use crate::store::{Merge, MessageExtra, Ready};
use crate::tasks::CardStatus;

impl App {
    /// Begins to merge `thread` into `into`: whoever has work there writes down what they know, then the
    /// owner of `into` is woken to read it (`merge_waiting`). Returns whom it waits for.
    pub fn begin_merge(&self, thread: i64, into: i64, by: &str) -> Result<Vec<String>> {
        self.may_merge(thread, by)?;
        let mut m = Merge { thread, into, by: by.into(), asked: None, ready: None };
        self.db().ask_merge(&m)?;
        let (from, to, reader, asked) = {
            let db = self.db();
            let begun = db.cards_light(thread)?.into_iter().filter(|c| c.status == CardStatus::Doing);
            let mut asked = vec![db.lead(thread)?.name];
            asked.extend(begun.filter_map(|c| c.assignee));
            asked.sort();
            asked.dedup();
            (db.group(thread)?, db.group(into)?, db.lead(into)?.name, asked)
        };
        let names: Vec<&str> = asked.iter().map(String::as_str).collect();
        m.asked = self.notified(thread, Notice::thread_merge_asked(by, &from, &to, &reader, &names), &names);
        self.db().ask_merge(&m)?;
        self.emit(Event::Group { group: self.db().group(thread)? });
        self.wake.notify_one();
        Ok(asked)
    }

    /// The owner of `into` has read `thread`: it goes on there, now or as soon as nobody works in it.
    /// Returns the thread that closes, and whose turns it waits for.
    pub fn finish_merge(&self, thread: i64, into: i64, by: &str, ready: Ready) -> Result<(Group, Vec<String>)> {
        let begun = self.db().merges()?.into_iter().find(|m| m.thread == thread && m.into == into);
        // (the boss's wish came through the lead: the owner carries it out)
        if begun.is_none() || by != self.db().lead(into)?.name {
            self.may_merge(thread, by)?;
        }
        if ready.goal.trim().is_empty() || ready.summary.trim().is_empty() {
            bail!("say with --goal what is true when both are done, and after it what came of #{thread} so far");
        }
        let m = Merge { thread, into, by: by.into(), asked: None, ready: Some(ready) };
        self.db().ask_merge(&m)?;
        if let Err(e) = self.carry_out(&m) {
            // (nothing moved: it is as it was before)
            match begun {
                Some(begun) => self.db().ask_merge(&begun)?,
                None => self.db().end_merge(thread)?,
            }
            return Err(e);
        }
        let g = self.db().group(thread)?;
        let busy = if g.merging_into.is_some() { self.at_work_in(thread)? } else { vec![] };
        self.emit(Event::Group { group: g.clone() });
        self.wake.notify_one();
        Ok((g, busy))
    }

    /// Only the project's lead or the boss: it is about more than either thread.
    fn may_merge(&self, thread: i64, by: &str) -> Result<()> {
        let lead = self.db().lead(self.project_main_chat_id(thread))?.name;
        if by != BOSS && by != lead {
            bail!("only {lead}, the project's lead, begins to merge threads, when the boss says so");
        }
        Ok(())
    }

    /// The merges that waited and can go on now (before a new turn begins: scheduler).
    pub(crate) fn merge_waiting(&self) {
        let waiting = self.db().merges().unwrap_or_default();
        for m in waiting {
            if let Err(e) = self.carry_out(&m) {
                // (nothing moved: both go on as they are)
                eprintln!("quattro: merging thread #{} into #{}: {e:#}", m.thread, m.into);
                let _ = self.db().end_merge(m.thread);
                let main = self.project_main_chat_id(m.thread);
                self.note_to_lead(main, &format!("Thread #{} could not be merged into #{}: {e:#}", m.thread, m.into));
            }
        }
    }

    /// Whoever has a turn in a thread, to its very end.
    fn at_work_in(&self, thread: i64) -> Result<Vec<String>> {
        let db = self.db();
        let mut names = db.turns_in(thread)?;
        let running = self.running.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        names.extend(db.members(thread)?.into_iter().filter(|m| running.contains_key(&m.id)).map(|m| m.name));
        names.sort();
        names.dedup();
        Ok(names)
    }

    /// All that was asked for is written down: the owner of the thread that goes on reads it.
    fn ask_to_read(&self, m: &Merge) -> Result<()> {
        if m.asked.is_none() || !self.db().written_down(m)? {
            return Ok(());
        }
        let (from, owner) = {
            let db = self.db();
            db.merge_told(m.thread)?;
            (db.group(m.thread)?, db.lead(m.into)?.name)
        };
        self.notify(m.into, Notice::thread_merge_read(&m.by, &from, m.into, &owner), &[&owner]);
        Ok(())
    }

    /// The next step of a merge, if what it waits for is there.
    fn carry_out(&self, m: &Merge) -> Result<()> {
        let Some(ready) = &m.ready else { return self.ask_to_read(m) };
        if !self.at_work_in(m.thread)?.is_empty() {
            return Ok(());
        }
        let (from, into, asks, cards, came) = {
            let db = self.db();
            // (a turn begins with the store held: none did since)
            if !db.turns_in(m.thread)?.is_empty() {
                return Ok(());
            }
            let before = db.cards(m.into)?;
            let moved: Vec<String> = db
                .cards_light(m.thread)?
                .iter()
                .filter(|c| c.status != CardStatus::Done)
                .map(|c| {
                    format!("#card-{}{}", c.id, c.assignee.as_ref().map(|a| format!(" ({a})")).unwrap_or_default())
                })
                .collect();
            let asks = db.merge_threads(m, ready)?;
            let mut came = if moved.is_empty() {
                "no open task".to_string()
            } else {
                format!("the open tasks {}", moved.join(", "))
            };
            if !asks.is_empty() {
                let ids: Vec<String> = asks.iter().map(|(_, copy)| format!("#{}", copy.id)).collect();
                came += &format!("; open questions to the boss, asked again here as {}", ids.join(", "));
            }
            came += ". Unread messages, wake-ups and watches came too.";
            if !moved.is_empty() {
                came += "\nMake one plan of the tasks of both: put them in order (`quattro card edit N --parent P`, \
                         `quattro card link`), and of two for the same thing drop one (`quattro card drop`).";
            }
            let cards = crate::app::tasks::changed_cards(&before, &db.cards(m.into)?);
            (db.group(m.thread)?, db.group(m.into)?, asks, cards, came)
        };
        for (old, copy) in asks {
            self.emit(Event::Message { group_id: from.id, message: old });
            self.emit(Event::Message { group_id: into.id, message: copy });
        }
        self.emit_cards(cards);
        let (members, main) = (self.db().members(into.id)?, self.project_main_chat_id(into.id));
        for member in &members {
            self.emit_member(member);
        }
        for group in [&from, &into] {
            self.emit(Event::Group { group: group.clone() });
            self.emit(Event::WakeupsChanged { group_id: group.id });
        }
        let owner = self.db().lead(into.id)?.name;
        let summary = &ready.summary;
        self.notify(into.id, Notice::thread_merged(&m.by, &from, &into, summary, Some((&owner, &came))), &[&owner]);
        let told = Notice::thread_merged(&m.by, &from, &into, summary, None);
        // (it is closed already: nothing else is said there)
        let extra = MessageExtra { meta: Some(told.meta()), ..MessageExtra::default() };
        let last = self.db().insert_message(from.id, SYSTEM, &told.text, &[], MessageKind::System, &extra)?;
        self.emit(Event::Message { group_id: from.id, message: last });
        self.system_message(main, told);
        self.waiting_changed(from.id);
        self.waiting_changed(into.id);
        self.mark_project(&into);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::model::{Said, SaidKind};
    use crate::store::CardPatch;
    use crate::wakeups::New;
    use crate::work::tests::{Demo, demo};
    use crate::work::threads::To;

    fn other(d: &Demo, title: &str, owner: &str, after: Vec<i64>) -> i64 {
        let to = To { title: title.into(), goal: "g".into(), owner: Some(owner.into()), after, ..To::default() };
        let id = d.app.open_thread(d.main, "lead", &to).unwrap().id;
        d.quiet();
        id
    }

    fn ready() -> Ready {
        Ready { goal: "Both are right.".into(), summary: "The links are half done.".into() }
    }

    #[tokio::test]
    async fn a_thread_goes_on_in_another_with_all_that_hangs_on_it() {
        let d = demo("merge");
        let into = other(&d, "Header", "june", vec![]);
        let waits = other(&d, "Later", "kai", vec![d.thread]);
        let card = |title: &str, who: &str, status, after: &[i64]| {
            let id = d.app.create_card(d.thread, "kai", title, "", Some(who), None, after).unwrap().id;
            let patch = CardPatch { status: Some(status), ..Default::default() };
            d.app.update_card(d.thread, "kai", id, patch).unwrap();
            id
        };
        let done = card("Drawn", "mira", CardStatus::Done, &[]);
        let doing = card("Links", "mira", CardStatus::Doing, &[]);
        let next = card("Test", "kai", CardStatus::Todo, &[doing]);
        let q = d.step("mira", "@kai which colour?", SaidKind::Question, Some(doing), None).unwrap();
        d.quiet();
        let (run, watch) = {
            let db = d.app.db();
            db.keep(doing, "mira", "half of them").unwrap();
            let mira = db.member_by_name(d.thread, "mira").unwrap();
            let wake = |cmd: Option<Vec<String>>, due: Option<&str>| New {
                repeat: None,
                group_id: d.thread,
                member_id: mira.id,
                member: "mira".into(),
                note: "look".into(),
                due_at: due.map(str::to_string),
                watch: cmd.is_some(),
                cmd,
                cwd: None,
                every: 60,
                card: Some(doing),
                until: None,
            };
            db.add_wakeup(&wake(None, Some("2099-01-01T09:00:00+00:00"))).unwrap();
            let watch = db.add_wakeup(&wake(Some(vec!["true".into()]), None)).unwrap().id;
            (db.create_run(&mira, "").unwrap(), watch)
        };

        // whoever has work there writes down what they know; then who answers for the other reads it
        assert_eq!(d.app.begin_merge(d.thread, into, "lead").unwrap(), ["kai", "mira"]);
        let (june, mira) = (d.app.member(into, "june").unwrap(), d.app.member(d.thread, "mira").unwrap());
        let told = || d.app.db().pending(june.id).unwrap();
        d.app.merge_waiting();
        assert_eq!((d.since(), told().len()), (vec!["kai".to_string(), "mira".into()], 0));
        d.app.merge_waiting();
        assert!(told().is_empty(), "mira is still at it");
        d.app.db().finish_run(run.id, "ok", None).unwrap();
        d.app.merge_waiting();
        d.app.merge_waiting();
        assert_eq!((d.since(), d.app.db().merges().unwrap().len()), (vec!["june".to_string()], 1), "once");
        d.say("mira", "both go on as before until june is done");

        // somebody is at work: it waits, no turn begins there, and what comes meanwhile is kept
        let run = d.app.db().create_run(&mira, "").unwrap();
        assert!(d.app.finish_merge(d.thread, into, "mira", ready()).unwrap_err().to_string().contains("only lead"));
        assert_eq!(d.app.finish_merge(d.thread, into, "june", ready()).unwrap().1, ["mira"]);
        assert_eq!(d.app.db().group(d.thread).unwrap().merging_into, Some(into));
        let word = d.say(BOSS, "make it wide");
        let ask = MessageExtra { ask: true, ..Default::default() };
        let ask = d.app.post(d.thread, "kai", "Blue?", &ask).unwrap();
        d.app.merge_waiting();
        assert!(d.app.db().merging(d.thread).unwrap().is_some());
        assert!(d.woken().is_empty(), "{:?}", d.woken());
        for id in [d.thread, into] {
            assert!(d.app.close_thread(id, BOSS, "", true).unwrap_err().to_string().contains("about to be merged"));
        }

        d.app.db().finish_run(run.id, "ok", None).unwrap();
        d.app.merge_waiting();
        let db = d.app.db();
        assert!(db.merges().unwrap().is_empty());
        let (a, b) = (db.group(d.thread).unwrap(), db.group(into).unwrap());
        assert!(a.closed_at.is_some() && a.merged_into == Some(into) && b.closed_at.is_none());
        assert_eq!(a.result.as_deref(), Some("The links are half done."));
        let work = db.work(&b).unwrap().unwrap();
        assert_eq!((work.goal.as_str(), work.owner.as_str()), ("Both are right.", "june"));

        // the tasks, with their owners, order, links and notes
        let cards = db.cards(into).unwrap();
        let at = |id: i64| cards.iter().find(|c| c.id == id).unwrap();
        assert_eq!((at(done).status.clone(), at(doing).status.clone()), (CardStatus::Done, CardStatus::Doing));
        assert_eq!((at(next).after.clone(), at(next).assignee.as_deref()), (vec![doing], Some("kai")));
        assert!(db.cards(d.thread).unwrap().is_empty());
        assert!(db.kept(doing).unwrap().unwrap().moved);
        // wake-ups and watches of the same person
        let mira = db.member_by_name(into, "mira").unwrap();
        let wakeups = db.wakeups(into).unwrap();
        assert_eq!(wakeups.len(), 2);
        assert!(wakeups.iter().all(|w| w.member_id == mira.id) && db.wakeups(d.thread).unwrap().is_empty());
        assert!(db.live_wakeups().unwrap().iter().any(|w| w.id == watch));
        // the question to the boss is open here, and can be read there
        let asks = db.open_asks(into).unwrap();
        assert_eq!((asks.len(), asks[0].text.as_str(), asks[0].sender.as_str()), (1, "Blue?", "kai"));
        let old = db.message(d.thread, ask.id).unwrap();
        assert_eq!((old.kind, &old.meta.unwrap()["moved_to"]["message"]), (MessageKind::Chat, &json!(asks[0].id)));
        assert!(db.open_asks(d.thread).unwrap().is_empty());
        // the boss's word goes to who answers for it now, with where it was said
        let unread = db.pending(db.member_by_name(into, "june").unwrap().id).unwrap();
        let boss = unread.iter().find(|m| m.id == word.id).expect("the boss's word came along");
        assert_eq!(boss.meta.as_ref().unwrap()["said_in"], d.thread);
        assert!(unread.iter().any(|m| m.text.contains("The links are half done.") && m.text.contains("#card-")));
        // who waited on it waits on the other
        assert_eq!(db.work(&db.group(waits).unwrap()).unwrap().unwrap().waiting_on, [into]);
        let woken: Vec<_> = db.members_to_wake().unwrap().into_iter().map(|m| (m.group_id, m.name)).collect();
        assert_eq!(woken, [(into, "june".to_string())], "once, and nobody else");
        drop(db);
        d.quiet();

        // a question asked there is answered here
        let step = Said { kind: SaidKind::Answer, card: None, answers: Some(q.id) };
        let extra = MessageExtra { step: Some(step), ..Default::default() };
        assert_eq!(d.app.post(into, "kai", "blue", &extra).unwrap().group_id, into);
        assert!(d.app.db().card(into, doing).unwrap().open.is_none());
        assert_eq!(d.since(), ["mira"]);
        let err = d.app.post(d.thread, "kai", "hm", &MessageExtra::default()).unwrap_err();
        assert!(err.to_string().contains(&format!("goes on in thread #{into}")), "{err}");
        // and what waits for the thread that is gone waits for the one that goes on
        let db = d.app.db();
        db.set_work(waits, None, Some(&[d.thread]), None).unwrap();
        assert_eq!(db.work(&db.group(waits).unwrap()).unwrap().unwrap().waiting_on, [into]);
    }

    #[tokio::test]
    async fn a_merge_that_cannot_be_is_refused_and_changes_nothing() {
        let d = demo("merge-refused");
        let into = other(&d, "Header", "june", vec![]);
        let (a, june) = (d.thread, "june");
        let refused = |from: i64, to: i64, by: &str, ready: Ready, why: &str| {
            let e = d.app.finish_merge(from, to, by, ready).unwrap_err().to_string();
            assert!(e.contains(why), "{e}");
            assert!(d.app.db().merges().unwrap().is_empty());
        };
        refused(a, into, "kai", ready(), "only lead");
        refused(a, into, june, ready(), "only lead");
        refused(a, into, "lead", Ready { goal: " ".into(), ..ready() }, "--goal");
        refused(a, into, "lead", Ready { summary: " ".into(), ..ready() }, "so far");
        refused(a, d.main, "lead", ready(), "Main thread");
        refused(into, into, "lead", ready(), "two threads");
        assert!(d.app.begin_merge(a, into, june).is_err() && d.app.begin_merge(a, d.main, "lead").is_err());
        // one only begun ends when either thread is closed
        d.app.begin_merge(a, into, "lead").unwrap();
        d.app.close_thread(into, BOSS, "", true).unwrap();
        assert!(d.app.db().merges().unwrap().is_empty());
        d.app.reopen_thread(into, BOSS).unwrap();
        d.quiet();
        // into waits on a third, which waits on the one that closes
        let third = other(&d, "Third", "mira", vec![d.thread]);
        d.app.db().set_work(into, None, Some(&[third]), None).unwrap();
        refused(a, into, "lead", ready(), "wait on themselves");
        // the two waiting on each other is no reason
        d.app.db().set_work(into, None, Some(&[d.thread]), None).unwrap();
        d.app.finish_merge(a, into, "lead", ready()).unwrap();
        let db = d.app.db();
        let work = |id: i64| db.work(&db.group(id).unwrap()).unwrap().unwrap();
        assert_eq!((work(into).waiting_on, work(into).owner), (vec![], "june".to_string()));
        assert_eq!(work(third).waiting_on, [into]);
        assert!(db.group(d.thread).unwrap().merged_into == Some(into));
    }

    /// What is asked for is kept with the rest: another daemon on the same data goes on with it.
    #[tokio::test]
    async fn a_waiting_merge_is_there_after_a_restart() {
        let d = demo("merge-restart");
        let into = other(&d, "Header", "june", vec![]);
        let file = d.home.join("restart.db");
        let run = {
            let db = d.app.db();
            db.create_run(&db.member_by_name(d.thread, "mira").unwrap(), "").unwrap()
        };
        d.app.finish_merge(d.thread, into, "lead", ready()).unwrap();
        d.app.db().sql(&format!("VACUUM INTO '{}'", file.to_string_lossy()));
        let cfg = crate::app::Config {
            home: d.home.clone(),
            port: 0,
            max_running: 16,
            bin: std::path::PathBuf::new(),
            token: String::new(),
        };
        let app = App::new(cfg, crate::store::Store::open(&file).unwrap());
        app.merge_waiting();
        assert_eq!(app.db().group(d.thread).unwrap().merging_into, Some(into), "the turn still runs");
        app.db().finish_run(run.id, "ok", None).unwrap();
        app.merge_waiting();
        assert_eq!(app.db().group(d.thread).unwrap().merged_into, Some(into));
    }
}
