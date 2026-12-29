//! A successful turn can leave its own ready work behind. Store the reminder with the work so
//! later turns and restarts cannot keep waking its owner for the same state.
use anyhow::Result;
use rusqlite::{OptionalExtension, params};

use super::{MessageExtra, Store};
use crate::model::{Card, Group, Member, MessageKind, SYSTEM, SaidKind, ThreadState};
use crate::tasks::CardStatus;

impl Store {
    /// Called under the same store lock used to establish that the member has no deliberate wait.
    pub fn remind_ready(&self, m: &Member, run: i64, cards: &[Card]) -> Result<bool> {
        let g = self.group(m.group_id)?;
        if self.paused_since(g.id)?.is_some() || g.closed_at.is_some() || self.wakes(m.id)?.1 != 0 {
            return Ok(false);
        }
        // The process scan runs asynchronously. Its turn might already have been superseded.
        let current = self.conn.query_row(
            "SELECT MAX(id) = ?2 AND status = 'ok' FROM runs WHERE member_id = ?1",
            params![m.id, run],
            |r| r.get::<_, Option<bool>>(0),
        )?;
        if current != Some(true) {
            return Ok(false);
        }
        let own: Vec<_> = cards
            .iter()
            .filter(|c| c.assignee.as_deref() == Some(&m.name) && c.status != CardStatus::Done && c.children.is_empty())
            .collect();
        let work = self.work(&g)?;
        if work.as_ref().is_some_and(|w| matches!(w.state, ThreadState::Asks | ThreadState::Waits)) {
            return Ok(false);
        }
        let free = |c: &Card| c.flags.is_empty() && c.waiting_on.is_empty();
        let tx = self.conn.unchecked_transaction()?;
        let mut sent = false;
        // (with a task handed in or a question open, a member waits for somebody: that one is told)
        if !own.iter().any(|c| c.open.as_ref().is_some_and(|o| o.kind != SaidKind::SentBack)) {
            for c in own.iter().filter(|c| free(c)) {
                let piece = format!("#card-{} {} ({})", c.id, c.title, c.status);
                let note = format!(
                    "Your turn ended. {piece} is assigned to you and ready. Nothing is scheduled to wake you for it."
                );
                sent |= self.nudge(&g, m, c, &note, &piece)?;
            }
        }
        if !sent && work.as_ref().is_some_and(|w| w.state != ThreadState::Working) {
            sent = self.remind_whom_steps_wait_for(&g, cards)?;
        }
        // Beside these a thread has a timed reminder. When that reminder was
        // read and the thread still stands untouched, tell the project lead once.
        if m.is_lead && own.is_empty() && work.as_ref().is_some_and(|w| w.state == ThreadState::Stopped) {
            let notice = self
                .conn
                .query_row(
                    "SELECT msg.id FROM inbox i JOIN messages msg ON msg.id = i.message_id
                 WHERE i.run_id = ? AND i.acked = 1 AND json_extract(msg.meta, '$.code') = 'thread_still'
                 AND json_extract(msg.meta, '$.reported') IS NULL LIMIT 1",
                    [run],
                    |r| r.get::<_, i64>(0),
                )
                .optional()?;
            if let Some(id) = notice {
                sent |= self.report_ready(&g, m, None, g.title.as_deref().unwrap_or(&g.name))?;
                self.set_message_meta(g.id, id, "reported", Some(true.into()))?;
            }
        }
        tx.commit()?;
        Ok(sent)
    }

    /// A task begun can wait for somebody of the thread who is at rest too: it was handed in, or a
    /// question or a problem is open on it. When the thread's last turn ends like that, they hear
    /// of it. Not while anybody has a message to come or a command that runs.
    fn remind_whom_steps_wait_for(&self, g: &Group, cards: &[Card]) -> Result<bool> {
        let members = self.members(g.id)?;
        for x in &members {
            if self.wakes(x.id)?.1 != 0 || x.waiting.as_ref().is_some_and(|w| w.kind == "process") {
                return Ok(false);
            }
        }
        let mut sent = false;
        for c in cards {
            if c.status == CardStatus::Done || !c.children.is_empty() || !c.flags.is_empty() || !c.waiting_on.is_empty()
            {
                continue;
            }
            let Some(who) = members.iter().find(|x| c.assignee.as_deref() == Some(&x.name)) else { continue };
            let mut asked = vec![];
            let what = match c.open.as_ref().map(|o| (o.kind, o)) {
                Some((SaidKind::Finished, o)) => format!("{} handed it in with #{}", who.name, o.message),
                Some((SaidKind::Problem, o)) => format!("{} reported a problem with it in #{}", who.name, o.message),
                Some((SaidKind::Question, o)) => {
                    asked = self.question_mentions(g.id, o)?;
                    format!("{} asked about it in #{}", who.name, o.message)
                }
                // (asked for in plain words: crate::work::waiting)
                _ if who.waiting.as_ref().is_some_and(|w| w.kind == "review" && w.card == Some(c.id)) => {
                    format!("{} asked for a look at it", who.name)
                }
                _ => continue,
            };
            let named = members.iter().find(|x| x.id != who.id && asked.iter().any(|n| *n == x.name || n == "all"));
            let Some(x) = named.or_else(|| members.iter().find(|x| x.is_lead)) else { continue };
            if x.id == who.id || x.status != "idle" || x.waiting.is_some() {
                continue;
            }
            let piece = format!("#card-{} {} ({})", c.id, c.title, c.status);
            let note = format!(
                "{piece} waits for you: {what}. Nobody in this thread is at work and nothing is scheduled to wake you."
            );
            sent |= self.nudge(g, x, c, &note, &piece)?;
        }
        Ok(sent)
    }

    /// One reminder of a piece of work as it stands. Read, and the work left as it is: whoever gave
    /// it hears so, once.
    fn nudge(&self, g: &Group, m: &Member, c: &Card, note: &str, piece: &str) -> Result<bool> {
        let prior = self
            .conn
            .query_row(
                "SELECT notice, reported FROM card_nudges WHERE card = ?1 AND owner = ?2 AND revision = ?3",
                params![c.id, m.id, c.updated_at],
                |r| Ok((r.get::<_, i64>(0)?, r.get::<_, bool>(1)?)),
            )
            .optional()?;
        match prior {
            None => {
                let note = self.ready_note(m, note)?;
                self.conn.execute(
                    "INSERT OR REPLACE INTO card_nudges (card, owner, revision, notice) VALUES (?, ?, ?, ?)",
                    params![c.id, m.id, c.updated_at, note],
                )?;
                Ok(true)
            }
            Some((notice, false)) if self.has_read(m.id, notice)?.is_some() => {
                let sent = self.report_ready(g, m, Some(&c.created_by), piece)?;
                self.conn.execute("UPDATE card_nudges SET reported = 1 WHERE card = ?", [c.id])?;
                Ok(sent)
            }
            _ => Ok(false),
        }
    }

    fn ready_note(&self, to: &Member, text: &str) -> Result<i64> {
        let note = self.insert_message(
            to.group_id,
            SYSTEM,
            text,
            std::slice::from_ref(&to.name),
            MessageKind::Note,
            &MessageExtra::default(),
        )?;
        self.route(to.id, note.id)?;
        Ok(note.id)
    }

    fn report_ready(&self, g: &Group, m: &Member, giver: Option<&str>, piece: &str) -> Result<bool> {
        let recipient = giver
            .and_then(|name| self.member_by_name(g.id, name).ok())
            .filter(|r| r.id != m.id)
            .or_else(|| self.lead(g.id).ok().filter(|r| r.id != m.id))
            .or_else(|| g.project_id.and_then(|p| self.lead(p).ok()));
        let Some(to) = recipient.filter(|r| !matches!(r.status.as_str(), "stopped" | "error")) else {
            return Ok(false);
        };
        self.ready_note(&to, &format!("In {} (#{}), {} received a reminder about {piece}. Their turn ended and the work is still ready with no wake-up scheduled.",
            g.title.as_deref().unwrap_or(&g.name), g.id, m.name))?;
        Ok(true)
    }
}
