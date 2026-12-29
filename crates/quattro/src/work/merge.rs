//! The boss wants two threads to be one. Somebody has to understand both for that, so it goes in two
//! steps: whoever works in the one that closes writes down what they know, and the owner of the one
//! that goes on reads it all; then that owner says what holds for both. With that, everything that
//! hangs on the other moves over by itself (Store::merge_threads), and nothing is cut short: it waits,
//! also over a restart, for the turns that run there.

use anyhow::{Result, bail};

use crate::app::App;
use crate::coded::Notice;
use crate::model::{BOSS, Event, Group, Member};
use crate::store::{Merge, Ready, Store};
use crate::tasks::CardStatus;

impl App {
    /// Begins to merge `thread` into `into`: whoever has work there writes down what they know, then the
    /// owner of `into` is woken to read it (`merge_waiting`). Returns whom it waits for.
    pub fn begin_merge(&self, thread: i64, into: i64, by: &str) -> Result<Vec<String>> {
        self.may_merge(thread, by)?;
        let (told, names, group) = {
            let db = self.db();
            if let Some(m) = db.merge_of(thread, into)? {
                bail!("#{thread} is being merged into #{into} already: {}", stands(&db, &m)?);
            }
            db.check_merge(thread, into)?;
            // (at work, or with a task begun)
            let mut names = db.turns_in(thread)?;
            names.push(db.lead(thread)?.name);
            let begun = db.cards_light(thread)?.into_iter().filter(|c| c.status == CardStatus::Doing);
            names.extend(begun.filter_map(|c| c.assignee));
            let members = db.members(thread)?;
            let to: Vec<&Member> = members.iter().filter(|m| names.contains(&m.name)).collect();
            let who: Vec<&str> = to.iter().map(|m| m.name.as_str()).collect();
            let reader = db.lead(into)?.name;
            let notice = Notice::thread_merge_asked(by, &db.group(thread)?, &db.group(into)?, &reader, &who);
            let told = db.atomic(|| {
                let told = db.tell(thread, &notice, &to)?;
                db.keep_merge(thread, into, by, told.msg.id)?;
                Ok(told)
            })?;
            (told, who.iter().map(ToString::to_string).collect(), db.group(thread)?)
        };
        self.told(told);
        self.emit(Event::Group { group });
        Ok(names)
    }

    /// The owner of `into` has read `thread`: it goes on there, now or as soon as nobody works in it.
    /// Returns the thread that closes, and whose turns it waits for.
    pub fn finish_merge(&self, thread: i64, into: i64, by: &str, ready: &Ready) -> Result<(Group, Vec<String>)> {
        {
            let db = self.db();
            let Some(m) = db.merge_of(thread, into)? else {
                bail!(
                    "nobody began to merge #{thread} into #{into}: the project's lead does, when the boss says so, with \
                     `quattro thread merge {thread} {into}`"
                );
            };
            let owner = db.lead(into)?.name;
            if by != owner {
                bail!("only {owner}, who answers for #{into}, says how both go on");
            }
            if m.asked.is_some() {
                bail!("not yet: {}", stands(&db, &m)?);
            }
            if ready.goal.trim().is_empty() || ready.summary.trim().is_empty() {
                bail!("say with --goal what is true when both are done, and after it what came of #{thread} so far");
            }
            db.check_waits(thread, into)?;
            db.set_ready(thread, Some(ready))?;
        }
        if let Err(e) = self.carry_out(thread, into) {
            // (nothing moved: its owner can say it again)
            self.db().set_ready(thread, None)?;
            return Err(e);
        }
        let g = self.db().group(thread)?;
        let busy = if g.merging_into.is_some() { self.at_work_in(thread)? } else { vec![] };
        self.emit(Event::Group { group: g.clone() });
        self.wake.notify_one();
        Ok((g, busy))
    }

    /// Calls a merge off that has not moved anything yet.
    pub fn stop_merge(&self, thread: i64, into: i64, by: &str) -> Result<()> {
        self.may_merge(thread, by)?;
        let group = {
            let db = self.db();
            if db.merge_of(thread, into)?.is_none() {
                bail!("#{thread} is not being merged into #{into}");
            }
            db.end_merge(thread)?;
            db.group(thread)?
        };
        self.emit(Event::Group { group });
        for (here, what) in [(thread, "tell whoever stopped their work for it"), (into, "nothing comes here")] {
            let text = format!(
                "{by} called off that thread #{thread} goes on in thread #{into}. Both go on as they are: {what}."
            );
            self.note_to_lead(here, &text);
        }
        self.wake.notify_one();
        Ok(())
    }

    /// Only the project's lead or the boss: it is about more than either thread.
    fn may_merge(&self, thread: i64, by: &str) -> Result<()> {
        let lead = self.db().lead(self.project_main_chat_id(thread))?.name;
        if by != BOSS && by != lead {
            bail!("only {lead}, the project's lead, begins to merge threads or calls it off, when the boss says so");
        }
        Ok(())
    }

    /// The merges that waited and can go on now (before a new turn begins: scheduler).
    pub(crate) fn merge_waiting(&self) {
        let waiting = self.db().merges().unwrap_or_default();
        for m in waiting {
            let (thread, into) = (m.thread, m.into);
            let went = if m.ready.is_some() { self.carry_out(thread, into) } else { self.ask_to_read(thread, into) };
            let Err(e) = went else { continue };
            eprintln!("quattro: merging thread #{thread} into #{into}: {e:#}");
            // (nothing moved: its owner hears why and can say it again)
            if m.ready.is_some() && self.db().set_ready(thread, None).is_ok() {
                let text = format!(
                    "Thread #{thread} could not go on in this one: {e:#}. When that is settled, say it again with \
                     `quattro thread merge {thread} {into} --goal \"…\" \"SUMMARY\"`."
                );
                self.note_to_lead(into, &text);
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

    /// Once all that was asked for is written down, the owner of the thread that goes on reads it.
    fn ask_to_read(&self, thread: i64, into: i64) -> Result<()> {
        let told = {
            let db = self.db();
            let Some(m) = db.merge_of(thread, into)?.filter(|m| m.asked.is_some()) else { return Ok(()) };
            if !db.still_writing(&m)?.is_empty() {
                return Ok(());
            }
            let owner = db.lead(into)?;
            let notice = Notice::thread_merge_read(&m.by, &db.group(thread)?, into, &owner.name);
            db.atomic(|| {
                db.merge_told(thread)?;
                db.tell(into, &notice, &[&owner])
            })?
        };
        self.told(told);
        Ok(())
    }

    /// Moves everything, if its owner has said how both go on and nobody works there: once, whoever
    /// comes first, together with what is said about it.
    fn carry_out(&self, thread: i64, into: i64) -> Result<()> {
        if !self.at_work_in(thread)?.is_empty() {
            return Ok(());
        }
        let main = self.project_main_chat_id(into);
        let (from, into, asks, cards, members, told) = {
            let db = self.db();
            // (a turn begins with the store held: none did since)
            let ready = db.merge_of(thread, into)?.and_then(|m| m.ready);
            let Some(ready) = ready.filter(|_| db.turns_in(thread).is_ok_and(|t| t.is_empty())) else {
                return Ok(());
            };
            db.atomic(|| {
                let before = db.cards(into)?;
                let open = open_tasks(&db, thread)?;
                let asks = db.merge_threads(thread, into, &ready)?;
                let copies: Vec<i64> = asks.iter().map(|(_, copy)| copy.id).collect();
                let came = what_came(&open, &copies);
                let (from, to, owner) = (db.group(thread)?, db.group(into)?, db.lead(into)?);
                let says = |to_owner| Notice::thread_merged(&owner.name, &from, &to, &ready.summary, to_owner);
                let told = [
                    db.tell(into, &says(Some((&owner.name, &came))), &[&owner])?,
                    // (it is closed already: nothing else is said there)
                    db.tell(thread, &says(None), &[])?,
                    db.tell(main, &says(None), &[])?,
                ];
                let cards = crate::app::tasks::changed_cards(&before, &db.cards(into)?);
                Ok((from, to, asks, cards, db.members(into)?, told))
            })?
        };
        for (old, copy) in asks {
            self.emit(Event::Message { group_id: from.id, message: old });
            self.emit(Event::Message { group_id: into.id, message: copy });
        }
        self.emit_cards(cards);
        for member in &members {
            self.emit_member(member);
        }
        for group in [&from, &into] {
            self.emit(Event::Group { group: group.clone() });
            self.emit(Event::WakeupsChanged { group_id: group.id });
        }
        for t in told {
            self.told(t);
        }
        self.waiting_changed(from.id);
        self.waiting_changed(into.id);
        self.mark_project(&into);
        Ok(())
    }
}

/// What a merge waits for.
fn stands(db: &Store, m: &Merge) -> Result<String> {
    let owner = db.lead(m.into)?.name;
    Ok(if m.asked.is_some() {
        let who = db.still_writing(m)?.join(", ");
        format!("{who} still write down what they know, and {owner} is woken when that is done")
    } else if m.ready.is_none() {
        format!("{owner} reads it and then says how both go on")
    } else {
        format!("it goes on there when the turn of {} ends", db.turns_in(m.thread)?.join(", "))
    })
}

fn open_tasks(db: &Store, thread: i64) -> Result<Vec<String>> {
    let cards = db.cards_light(thread)?.into_iter().filter(|c| c.status != CardStatus::Done);
    Ok(cards.map(|c| format!("#card-{}{}", c.id, c.assignee.map(|a| format!(" ({a})")).unwrap_or_default())).collect())
}

/// What the owner of the thread that goes on is told came with the other.
fn what_came(tasks: &[String], asks: &[i64]) -> String {
    let mut came =
        if tasks.is_empty() { "no open task".to_string() } else { format!("the open tasks {}", tasks.join(", ")) };
    if !asks.is_empty() {
        let ids: Vec<String> = asks.iter().map(|id| format!("#{id}")).collect();
        came += &format!("; open questions to the boss, asked again here as {}", ids.join(", "));
    }
    came += ". Unread messages, wake-ups and watches came too.";
    if !tasks.is_empty() {
        came += "\nMake one plan of the tasks of both: put them in order (`quattro card edit N --parent P`, \
                 `quattro card link`), and of two for the same thing drop one (`quattro card drop`).";
    }
    came
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::model::{MessageKind, Said, SaidKind};
    use crate::store::{CardPatch, MessageExtra};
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

    impl Demo {
        /// Begun, written down and read: only its owner's word is missing.
        fn read_for_merge(&self, into: i64) {
            self.app.begin_merge(self.thread, into, "lead").unwrap();
            self.quiet();
            self.app.merge_waiting();
            assert_eq!(self.app.db().merge_of(self.thread, into).unwrap().unwrap().asked, None);
            self.quiet();
        }

        fn merged(&self, into: i64) -> bool {
            self.app.db().group(self.thread).unwrap().merged_into == Some(into)
        }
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
        assert!(d.app.finish_merge(d.thread, into, "lead", &ready()).unwrap_err().to_string().contains("only june"));
        assert_eq!(d.app.finish_merge(d.thread, into, "june", &ready()).unwrap().1, ["mira"]);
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
    }

    #[tokio::test]
    async fn a_merge_that_cannot_be_is_refused_and_changes_nothing() {
        let d = demo("merge-refused");
        let into = other(&d, "Header", "june", vec![]);
        let third = other(&d, "Third", "mira", vec![]);
        let a = d.thread;
        let not = |r: Result<()>, why: &str| {
            let e = r.unwrap_err().to_string();
            assert!(e.contains(why), "{e}");
        };
        let begin = |from: i64, to: i64, by: &str| d.app.begin_merge(from, to, by).map(|_| ());
        let finish = |by: &str, r: Ready| d.app.finish_merge(a, into, by, &r).map(|_| ());
        not(begin(a, into, "june"), "only lead");
        not(begin(a, d.main, "lead"), "Main thread");
        not(begin(into, into, "lead"), "two threads");
        not(finish("june", ready()), "nobody began");
        assert!(d.app.db().merges().unwrap().is_empty() && d.woken().is_empty());

        // one of a thread at a time, each step in its turn and by who it is for
        begin(a, into, "lead").unwrap();
        not(finish("june", ready()), "not yet: kai still write");
        not(begin(a, into, "lead"), "kai still write");
        for (x, y) in [(a, third), (third, into), (third, a), (into, third)] {
            not(begin(x, y, "lead"), "--stop");
        }
        d.quiet();
        d.app.merge_waiting();
        not(begin(a, into, "lead"), "june reads it");
        not(finish("lead", ready()), "only june");
        not(finish("june", Ready { goal: " ".into(), ..ready() }), "--goal");
        not(finish("june", Ready { summary: " ".into(), ..ready() }), "so far");
        assert!(d.app.db().merge_of(a, into).unwrap().unwrap().ready.is_none());

        // called off, or either thread closed: both are free again
        not(d.app.stop_merge(a, into, "june"), "only lead");
        d.quiet();
        d.app.stop_merge(a, into, "lead").unwrap();
        assert_eq!(d.since(), ["kai", "june"]);
        begin(a, into, "lead").unwrap();
        d.app.close_thread(into, BOSS, "", true).unwrap();
        assert!(d.app.db().merges().unwrap().is_empty());
        d.app.reopen_thread(into, BOSS).unwrap();
        d.quiet();

        // into waits on a third, which waits on the one that closes
        let waits = |x: i64, on: &[i64]| d.app.db().set_work(x, None, Some(on), None).unwrap();
        waits(third, &[a]);
        waits(into, &[third]);
        not(begin(a, into, "lead"), &format!("thread #{into} waits on thread #{third}, which waits on thread #{a}"));
        // the two waiting on each other is no reason
        waits(into, &[a]);
        d.read_for_merge(into);
        // so it has become while it waits for a turn: its owner hears of it and says it again
        let run = {
            let db = d.app.db();
            db.create_run(&db.member_by_name(a, "mira").unwrap(), "").unwrap()
        };
        finish("june", ready()).unwrap();
        waits(into, &[third]);
        d.app.db().finish_run(run.id, "ok", None).unwrap();
        d.app.merge_waiting();
        d.app.merge_waiting();
        let june = d.app.member(into, "june").unwrap().id;
        let told = d.app.db().pending(june).unwrap();
        assert!(
            told.len() == 1 && told[0].text.contains(&format!("thread #{into} waits on thread #{third}")),
            "{told:?}"
        );
        assert!(!d.merged(into) && d.app.db().cards(into).unwrap().is_empty());
        waits(into, &[a]);
        finish("june", ready()).unwrap();

        let db = d.app.db();
        let work = |id: i64| db.work(&db.group(id).unwrap()).unwrap().unwrap();
        assert_eq!((work(into).waiting_on, work(into).owner), (vec![], "june".to_string()));
        assert_eq!(work(third).waiting_on, [into]);
        // what waits for the thread that is gone waits for the one that goes on
        db.set_work(third, None, Some(&[a]), None).unwrap();
        assert_eq!(work(third).waiting_on, [into]);
        drop(db);
        let goes_on = format!("goes on in thread #{into}");
        not(d.app.post(a, "kai", "hm", &MessageExtra::default()).map(|_| ()), &goes_on);
        not(d.app.reopen_thread(a, BOSS).map(|_| ()), &goes_on);
    }

    /// Whoever is at work writes down what they know too, with or without a task begun; what each did not
    /// read comes along, a question to somebody by name with that person, and is shown when they look.
    #[tokio::test]
    async fn what_nobody_read_yet_is_for_the_same_person_and_seen_once() {
        let d = demo("merge-unread");
        let into = other(&d, "Header", "june", vec![]);
        let run = {
            let db = d.app.db();
            db.create_run(&db.member_by_name(d.thread, "mira").unwrap(), "").unwrap()
        };
        assert_eq!(d.app.begin_merge(d.thread, into, "lead").unwrap(), ["kai", "mira"]);
        d.app.db().finish_run(run.id, "ok", None).unwrap();
        d.quiet();
        d.app.merge_waiting();
        d.quiet();
        let named = d.step("mira", "@kai which colour?", SaidKind::Question, None, None).unwrap().id;
        let open = d.step("mira", "how wide?", SaidKind::Question, None, None).unwrap().id;
        d.app.finish_merge(d.thread, into, "june", &ready()).unwrap();
        let read = |who: &str| {
            let m = d.app.member(into, who).unwrap().id;
            let ids: Vec<i64> = d.app.read_unseen(m, 50).unwrap().0.iter().map(|m| m.id).collect();
            assert!(d.app.db().pending(m).unwrap().is_empty());
            [named, open].map(|id| ids.contains(&id))
        };
        assert_eq!((read("kai"), read("june")), ([true, false], [false, true]));
        assert_eq!((read("kai"), read("june")), ([false; 2], [false; 2]));
    }

    /// Whatever cannot be saved leaves the step undone, with nothing said; tried again, it is done once.
    #[tokio::test]
    async fn a_step_is_saved_with_what_is_said_about_it_or_not_at_all() {
        let d = demo("merge-step");
        let into = other(&d, "Header", "june", vec![]);
        let count = || {
            let db = d.app.db();
            [d.main, d.thread, into].map(|g| db.max_message_id(g).unwrap())
        };
        let broken = |on: &str, step: &dyn Fn()| {
            let before = (count(), d.woken());
            d.app.db().sql(&format!("CREATE TRIGGER stop BEFORE {on} BEGIN SELECT RAISE(ABORT, 'disk'); END"));
            step();
            d.app.db().sql("DROP TRIGGER stop");
            assert_eq!((count(), d.woken()), before);
        };
        broken("INSERT ON merges", &|| assert!(d.app.begin_merge(d.thread, into, "lead").is_err()));
        d.app.begin_merge(d.thread, into, "lead").unwrap();
        d.quiet();
        broken("INSERT ON inbox", &|| d.app.merge_waiting());
        d.app.merge_waiting();
        assert_eq!(d.since(), ["june"]);
        // (the last thing said, in the project's main chat)
        let main = format!("INSERT ON messages WHEN NEW.group_id = {}", d.main);
        broken(&main, &|| assert!(d.app.finish_merge(d.thread, into, "june", &ready()).is_err()));
        assert!(!d.merged(into) && d.app.db().merge_of(d.thread, into).unwrap().unwrap().ready.is_none());
        d.app.finish_merge(d.thread, into, "june", &ready()).unwrap();
        let after = count();
        // (the scheduler comes to it at the same time)
        d.app.carry_out(d.thread, into).unwrap();
        assert!(d.merged(into) && count() == after);
    }

    /// Every step is kept with the rest: another daemon on the same data goes on with it.
    #[tokio::test]
    async fn a_waiting_merge_is_there_after_a_restart() {
        let d = demo("merge-restart");
        let into = other(&d, "Header", "june", vec![]);
        let restarted = |from: &App, n: u8| {
            let file = d.home.join(format!("restart-{n}.db"));
            from.db().sql(&format!("VACUUM INTO '{}'", file.to_string_lossy()));
            let cfg = crate::app::Config {
                home: d.home.clone(),
                port: 0,
                max_running: 16,
                bin: std::path::PathBuf::new(),
                token: String::new(),
            };
            App::new(cfg, Store::open(&file).unwrap())
        };
        d.app.begin_merge(d.thread, into, "lead").unwrap();
        let app = restarted(&d.app, 1);
        app.merge_waiting();
        assert!(app.db().merge_of(d.thread, into).unwrap().unwrap().asked.is_some(), "kai has not written yet");
        app.db().sql("UPDATE inbox SET acked = 1");
        app.merge_waiting();
        let app = restarted(&app, 2);
        app.merge_waiting();
        let woken = app.db().members_to_wake().unwrap();
        assert_eq!(woken.iter().map(|m| m.name.as_str()).collect::<Vec<_>>(), ["june"]);
        let run = {
            let db = app.db();
            db.create_run(&db.member_by_name(d.thread, "mira").unwrap(), "").unwrap()
        };
        app.finish_merge(d.thread, into, "june", &ready()).unwrap();
        let app = restarted(&app, 3);
        app.merge_waiting();
        assert_eq!(app.db().group(d.thread).unwrap().merging_into, Some(into), "the turn still runs");
        app.db().finish_run(run.id, "ok", None).unwrap();
        app.merge_waiting();
        assert_eq!(app.db().group(d.thread).unwrap().merged_into, Some(into));
    }
}
