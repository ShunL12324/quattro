//! A successful turn can leave its own ready work behind. Store the reminder with the work so
//! later turns and restarts cannot keep waking its owner for the same state.
use anyhow::Result;
use rusqlite::{OptionalExtension, params};

use super::{MessageExtra, Store};
use crate::model::{Card, Group, Member, SYSTEM, SaidKind};

impl Store {
    /// Called under the same store lock used to establish that the member has no deliberate wait.
    pub fn remind_ready(&self, m: &Member, run: i64, cards: &[Card]) -> Result<bool> {
        let g = self.group(m.group_id)?;
        if g.paused
            || g.closed_at.is_some()
            || g.project.map(|p| self.group(p)).transpose()?.is_some_and(|p| p.paused)
            || self.wakes(m.id)?.1 != 0
        {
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
            .filter(|c| c.assignee.as_deref() == Some(&m.name) && c.status != "done" && c.children.is_empty())
            .collect();
        if own.iter().any(|c| c.open.as_ref().is_some_and(|o| o.kind != SaidKind::SentBack)) {
            return Ok(false);
        }
        if own.is_empty() && !(m.is_lead && g.thread_tasks && g.project.is_some()) {
            return Ok(false);
        }
        let work = self.work(&g)?;
        if work.as_ref().is_some_and(|w| matches!(w.state.as_str(), "asks" | "waits")) {
            return Ok(false);
        }
        let tx = self.conn.unchecked_transaction()?;
        let mut sent = false;
        for c in own.iter().filter(|c| c.flags.is_empty() && c.waiting_on.is_empty()) {
            let prior = self
                .conn
                .query_row(
                    "SELECT notice, reported FROM card_nudges WHERE card = ?1 AND owner = ?2 AND revision = ?3",
                    params![c.id, m.id, c.updated_at],
                    |r| Ok((r.get::<_, i64>(0)?, r.get::<_, bool>(1)?)),
                )
                .optional()?;
            let piece = format!("#card-{} {} ({})", c.id, c.title, c.status);
            match prior {
                None => {
                    let note = self.ready_note(m, &format!(
                        "Your turn ended. {piece} is assigned to you and ready. Nothing is scheduled to wake you for it."
                    ))?;
                    self.conn.execute(
                        "INSERT OR REPLACE INTO card_nudges (card, owner, revision, notice) VALUES (?, ?, ?, ?)",
                        params![c.id, m.id, c.updated_at, note],
                    )?;
                    sent = true;
                }
                Some((notice, false)) if self.has_read(m.id, notice)?.is_some() => {
                    sent |= self.report_ready(&g, m, Some(&c.created_by), &piece)?;
                    self.conn.execute("UPDATE card_nudges SET reported = 1 WHERE card = ?", [c.id])?;
                }
                _ => {}
            }
        }
        // A thread without a personal step already has a timed reminder. When that reminder was
        // read and the thread still stands untouched, tell the project lead once.
        if m.is_lead && own.is_empty() && work.as_ref().is_some_and(|w| w.state == "stopped") {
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

    fn ready_note(&self, to: &Member, text: &str) -> Result<i64> {
        let note = self.insert_message(
            to.group_id,
            SYSTEM,
            text,
            std::slice::from_ref(&to.name),
            "note",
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
            .or_else(|| g.project.and_then(|p| self.lead(p).ok()));
        let Some(to) = recipient.filter(|r| !matches!(r.status.as_str(), "stopped" | "error")) else {
            return Ok(false);
        };
        self.ready_note(&to, &format!("In {} (#{}), {} received a reminder about {piece}. Their turn ended and the work is still ready with no wake-up scheduled.",
            g.title.as_deref().unwrap_or(&g.name), g.id, m.name))?;
        Ok(true)
    }
}
