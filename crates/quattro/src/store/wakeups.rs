//! Scheduled wake-ups, their condition checks and the transaction that claims a wake-up.

use anyhow::Result;
use rusqlite::params;

use super::{Store, threads};
use crate::model::{Member, Message, now};
use crate::wakeups::Wakeup;

impl Store {
    /// Count short timers among the last `limit` relevant events. A post by this member or
    /// the boss, or a different kind of wake-up for this member, breaks a consecutive streak.
    pub fn recent_short_wakes(&self, member: &Member, since: &str, limit: i64) -> Result<i64> {
        Ok(self.conn.query_row(
            "SELECT count(*) FROM (
                SELECT sender = ?3 AND json_extract(meta, '$.params.short') IS 1 AS short
                FROM messages
                WHERE group_id = ?1 AND julianday(created_at) >= max(julianday(?5), julianday(?6))
                  AND (sender IN (?2, ?4) OR (sender = ?3 AND json_extract(meta, '$.params.member') = ?2
                       AND json_extract(meta, '$.code') IN ('wake_time', 'wake_condition', 'wake_failed')))
                ORDER BY id DESC LIMIT ?7
             ) WHERE short",
            params![
                member.group_id,
                member.name,
                crate::model::SYSTEM,
                crate::model::BOSS,
                since,
                member.created_at,
                limit
            ],
            |r| r.get(0),
        )?)
    }

    pub fn add_wakeup(&self, w: &crate::wakeups::New) -> Result<Wakeup> {
        self.check_open(w.group_id)?;
        self.active_member(w.member_id)?;
        self.conn.execute(
            "INSERT INTO wakeups (group_id, member_id, member, note, due_at, cmd, cwd, every, card, created_at, repeat)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            params![
                w.group_id,
                w.member_id,
                w.member,
                w.note,
                w.due_at,
                w.cmd.as_ref().map(|c| serde_json::to_string(c).unwrap_or_default()),
                w.cwd,
                w.every,
                w.card,
                now(),
                w.repeat.as_ref().map(serde_json::to_string).transpose()?
            ],
        )?;
        self.wakeup(self.conn.last_insert_rowid())
    }

    pub fn wakeup(&self, id: i64) -> Result<Wakeup> {
        Ok(self.conn.query_row("SELECT * FROM wakeups WHERE id = ?", [id], crate::wakeups::row)?)
    }

    /// Includes paused projects. A paired app needs only the summary of a command check.
    pub fn schedules(&self) -> Result<Vec<crate::wakeups::Schedule>> {
        let mut st = self.conn.prepare(
            "SELECT w.*, p.id AS project_id, p.name AS project_name, g.title AS thread_title
             FROM wakeups w JOIN groups g ON g.id = w.group_id JOIN groups p ON p.id = COALESCE(g.project, g.id)
             JOIN members m ON m.id = w.member_id
             WHERE g.closed_at IS NULL AND p.closed_at IS NULL AND m.removed = 0 ORDER BY w.id",
        )?;
        let rows = st.query_map([], |r| {
            let wakeup = Wakeup { last_out: None, cwd: None, ..crate::wakeups::row(r)? };
            Ok(crate::wakeups::Schedule {
                project_id: r.get("project_id")?,
                project_name: r.get("project_name")?,
                thread_title: r.get("thread_title")?,
                wakeup,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// A group's wake-ups, oldest first.
    pub fn wakeups(&self, group_id: i64) -> Result<Vec<Wakeup>> {
        let mut st = self.conn.prepare("SELECT * FROM wakeups WHERE group_id = ? ORDER BY id")?;
        let rows = st.query_map([group_id], crate::wakeups::row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// The wake-ups that may fire now: all but those of closed threads and paused
    /// projects, which go on once that ends.
    pub fn live_wakeups(&self) -> Result<Vec<Wakeup>> {
        let sql = format!("SELECT * FROM wakeups WHERE group_id NOT IN ({}) ORDER BY id", threads::ASLEEP);
        let mut st = self.conn.prepare(&sql)?;
        Ok(st.query_map([], crate::wakeups::row)?.collect::<rusqlite::Result<_>>()?)
    }

    /// Claim the wake until its notice and deliveries commit. A posting error restores it.
    pub(crate) fn begin_wakeup(&self, w: &Wakeup) -> Result<rusqlite::Transaction<'_>> {
        let tx = self.conn.unchecked_transaction()?;
        let current = self.wakeup(w.id)?;
        anyhow::ensure!(current.member == w.member && current.due_at == w.due_at, "wake-up changed");
        self.check_open(w.group_id)?;
        self.active_member(w.member_id)?;
        if w.due_at.is_some() {
            anyhow::ensure!(self.paused_since(w.group_id)?.is_none(), "project paused");
        }
        if w.repeat.is_none() {
            self.delete_wakeup(w.id)?;
        }
        Ok(tx)
    }

    /// Only a matching snapshot may advance the timer: resume and the regular loop can race.
    pub fn retime(&self, w: &Wakeup, next: &str, skipped: bool) -> Result<bool> {
        Ok(self.conn.execute(
            "UPDATE wakeups SET due_at = ?, last_skipped_at = COALESCE(?, last_skipped_at)
             WHERE id = ? AND due_at = ?",
            params![next, skipped.then(now), w.id, w.due_at],
        )? > 0)
    }

    pub(crate) fn record_wakeup(&self, w: &Wakeup, msg: &Message) -> Result<()> {
        let Some(rule) = &w.repeat else { return Ok(()) };
        let next = rule.next(chrono::Local::now())?;
        self.conn.execute(
            "UPDATE wakeups SET due_at = ?, runs = runs + 1, last_msg_id = ?, last_fired_at = ?,
             last_run_status = 'running', last_run_at = NULL, last_run_error = NULL WHERE id = ?",
            params![next.to_rfc3339(), msg.id, msg.created_at, w.id],
        )?;
        Ok(())
    }

    /// Match the inbox delivery, including messages received mid-turn. A pause or handover
    /// keeps the notice pending. A failed occurrence ends here, so tomorrow can run afresh.
    pub(super) fn finish_wakeups(&self, run: &crate::model::Run) -> Result<bool> {
        let ok = run.status == "ok";
        let error = (!ok).then(|| crate::engine::one_line(run.error.as_deref().unwrap_or(&run.status), 200));
        let count = self.conn.execute(
            "UPDATE wakeups SET last_run_status = ?, last_run_at = ?, last_run_error = ?
             WHERE member_id = ? AND last_run_status = 'running' AND EXISTS (
                 SELECT 1 FROM inbox i WHERE i.member_id = wakeups.member_id AND i.message_id = wakeups.last_msg_id
                   AND i.run_id = ? AND i.on_the_way IS NULL)",
            params![if ok { "ok" } else { "failed" }, run.ended_at, error, run.member_id, run.id],
        )?;
        if !ok && count > 0 {
            self.conn.execute(
                "UPDATE inbox SET acked = 1 WHERE member_id = ?1 AND run_id = ?2 AND on_the_way IS NULL
                 AND message_id IN (SELECT last_msg_id FROM wakeups WHERE member_id = ?1)",
                params![run.member_id, run.id],
            )?;
        }
        Ok(count > 0)
    }

    /// Leave a turn already underway alone. Discard queued and retry deliveries.
    pub(super) fn cancel_schedule(&self, id: i64) -> Result<bool> {
        self.conn.execute(
            "UPDATE inbox SET acked = 1 WHERE (member_id, message_id) =
             (SELECT member_id, last_msg_id FROM wakeups WHERE id = ? AND repeat IS NOT NULL)",
            [id],
        )?;
        self.delete_wakeup(id)
    }

    pub fn cancel_wakeup(&self, id: i64) -> Result<bool> {
        let tx = self.conn.unchecked_transaction()?;
        let removed = self.cancel_schedule(id)?;
        tx.commit()?;
        Ok(removed)
    }

    fn delete_wakeup(&self, id: i64) -> Result<bool> {
        Ok(self.conn.execute("DELETE FROM wakeups WHERE id = ?", [id])? > 0)
    }

    pub fn delete_wakeups_of(&self, member_id: i64) -> Result<()> {
        self.conn.execute("DELETE FROM wakeups WHERE member_id = ?", [member_id])?;
        Ok(())
    }

    /// A condition's check ended: when, its exit code (`None`: it did not run or was stopped), and
    /// the tail of its output.
    pub fn checked(&self, id: i64, code: Option<i32>, out: &str) -> Result<()> {
        self.conn.execute(
            "UPDATE wakeups SET checks = checks + 1, last_at = ?, last_code = ?, last_out = ? WHERE id = ?",
            params![now(), code, out, id],
        )?;
        Ok(())
    }
}
