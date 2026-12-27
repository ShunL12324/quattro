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
    fn mark_project(&self, g: &Group) {
        let threads = g.project.and_then(|p| self.db().threads(p).ok()).unwrap_or_default();
        for t in threads {
            self.mark(t.id);
        }
    }
}
