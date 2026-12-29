//! The end of a thread's work: its result stated, closed or deleted, and who goes on then.

use anyhow::{Result, bail};

use crate::app::App;
use crate::coded::Notice;
use crate::model::Group;
use crate::store::Store;
use crate::tasks::CardStatus;

/// The result of a whole thread is not stated over open tasks.
pub(super) fn nothing_open(db: &Store, group: i64) -> Result<()> {
    let cards = db.cards_light(group)?;
    let open: Vec<_> =
        cards.iter().filter(|c| c.status != CardStatus::Done).map(|c| format!("#card-{}", c.id)).collect();
    if !open.is_empty() {
        bail!(
            "your `done` states the result of the whole thread, and these tasks are open: {}. Finish or \
             drop them first; you close a task with `quattro card move N done` (or `quattro merge N`)",
            open.join(", ")
        );
    }
    Ok(())
}

impl App {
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

    /// Every open thread of its project may stand differently now.
    pub(super) fn mark_project(&self, g: &Group) {
        let threads = g.project_id.and_then(|p| self.db().threads(p).ok()).unwrap_or_default();
        for t in threads {
            self.mark(t.id);
        }
    }
}

#[cfg(test)]
mod tests {
    use crate::model::{BOSS, Said, SaidKind, ThreadState};
    use crate::store::{CardPatch, MessageExtra};
    use crate::tasks::CardStatus;
    use crate::work::To;
    use crate::work::tests::demo;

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
        assert_eq!((look().contains(&"kai".to_string()), d.work().state), (false, ThreadState::Idle));
        assert!(waits(next(vec![d.thread])).is_empty(), "opened later: it is there already");

        // more work comes: it can stand still again, and who has started goes on
        let finish = |card: i64| {
            // (a time of its own: they are kept to the millisecond)
            std::thread::sleep(std::time::Duration::from_millis(5));
            let done = CardPatch { status: Some(CardStatus::Done), ..CardPatch::default() };
            d.app.db().update_card(d.thread, card, &done).unwrap();
            std::thread::sleep(std::time::Duration::from_millis(5));
        };
        let header = task();
        assert_eq!(result(), None);
        finish(header);
        d.quiet();
        assert_eq!((result(), waits(first)), (None, vec![]), "finished, and nobody has said what came of it");
        let late = next(vec![d.thread]);
        assert_eq!(waits(late), [d.thread]);
        assert!(look().contains(&"kai".to_string()));
        assert_eq!(d.work().state, ThreadState::Stopped);
        state("The header too.").unwrap();
        assert_eq!((d.since(), d.work().state), (vec!["mira".to_string()], ThreadState::Idle), "only the late one");

        // a task opened again, or another goal
        let again = CardPatch { status: Some(CardStatus::Doing), ..CardPatch::default() };
        d.app.db().update_card(d.thread, header, &again).unwrap();
        assert_eq!(result(), None);
        finish(header);
        assert_eq!(result(), None);
        state("The header is blue.").unwrap();
        assert!(result().is_some());
        d.app.db().set_goal(d.thread, "It is blue.").unwrap();
        assert_eq!(result(), None);

        // the boss closes it: with the result stated, and nobody is woken again
        state("It is blue.").unwrap();
        d.quiet();
        let closed = d.app.close_thread(d.thread, BOSS, "", true).unwrap();
        assert_eq!((closed.result.as_deref(), d.woken()), (Some("It is blue."), vec![]));
    }

    /// Neither a word that asks for nothing nor opening the thread again takes its result away, and nobody is
    /// reminded; without a result, and where the owner went down, it stands still as any other.
    #[tokio::test]
    async fn a_result_stays_until_work_goes_on() {
        let d = demo("thanks");
        let result = || d.work().reached.map(|r| r.text);
        let look = || {
            d.quiet();
            d.work();
            d.app.wake_owners(chrono::Utc::now() + chrono::Duration::minutes(1)).unwrap();
            (d.since().contains(&"kai".to_string()), d.work().state)
        };
        let rests = || (false, ThreadState::Idle);
        let reopen = || {
            d.app.close_thread(d.thread, BOSS, "", true).unwrap();
            d.app.reopen_thread(d.thread, BOSS).unwrap();
        };
        d.step("kai", "The footer is right.", SaidKind::Finished, None, None).unwrap();
        d.say(BOSS, "thanks");
        assert_eq!(look(), rests(), "also when the owner says nothing to it");
        d.say("kai", "You're welcome");
        assert_eq!(look(), rests());
        assert_eq!((result().as_deref(), d.work().to_boss.is_none()), (Some("The footer is right."), true));
        reopen();
        assert_eq!(look(), rests());
        assert_eq!((result().as_deref(), d.work().to_boss.is_none()), (Some("The footer is right."), true));

        // the owner failed over a word of the boss's: that shows
        let status = |s: &str| d.app.db().sql(&format!("UPDATE members SET status = '{s}' WHERE name = 'kai'"));
        status("error");
        assert_eq!((result(), d.work().state), (None, ThreadState::Stopped));
        status("idle");
        assert!(result().is_some());

        // closed with other words: those are its result
        d.app.close_thread(d.thread, "kai", "The footer is blue.", true).unwrap();
        d.app.reopen_thread(d.thread, BOSS).unwrap();
        assert_eq!((look(), result().as_deref()), (rests(), Some("The footer is blue.")));

        // closed and opened again without any result: it stands still
        d.app.db().set_goal(d.thread, "It is green.").unwrap();
        reopen();
        assert_eq!((look(), result()), ((true, ThreadState::Stopped), None));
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
}
