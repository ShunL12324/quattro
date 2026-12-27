//! Scheduled wake-ups, their condition checks and the transaction that claims a wake-up.

use anyhow::Result;
use rusqlite::params;

use super::{Store, threads};
use crate::model::{Member, now};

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

    pub fn add_wakeup(&self, w: &crate::wakeups::New) -> Result<crate::wakeups::Wakeup> {
        self.conn.execute(
            "INSERT INTO wakeups (group_id, member_id, member, note, due_at, cmd, cwd, every, card, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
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
                now()
            ],
        )?;
        self.wakeup(self.conn.last_insert_rowid())
    }

    pub fn wakeup(&self, id: i64) -> Result<crate::wakeups::Wakeup> {
        Ok(self.conn.query_row("SELECT * FROM wakeups WHERE id = ?", [id], crate::wakeups::row)?)
    }

    /// A group's wake-ups (`None`: every group's), oldest first.
    pub fn wakeups(&self, group_id: i64) -> Result<Vec<crate::wakeups::Wakeup>> {
        let mut st = self.conn.prepare("SELECT * FROM wakeups WHERE group_id = ? ORDER BY id")?;
        let rows = st.query_map([group_id], crate::wakeups::row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// The wake-ups that may fire now: all but those of closed threads and paused
    /// projects, which go on once that ends.
    pub fn live_wakeups(&self) -> Result<Vec<crate::wakeups::Wakeup>> {
        let sql = format!("SELECT * FROM wakeups WHERE group_id NOT IN ({}) ORDER BY id", threads::ASLEEP);
        let mut st = self.conn.prepare(&sql)?;
        Ok(st.query_map([], crate::wakeups::row)?.collect::<rusqlite::Result<_>>()?)
    }

    /// Claim the wake until its notice and deliveries commit. A posting error restores it.
    pub(crate) fn begin_wakeup(&self, id: i64) -> Result<rusqlite::Transaction<'_>> {
        let tx = self.conn.unchecked_transaction()?;
        anyhow::ensure!(self.delete_wakeup(id)?, "wake-up #{id} already fired or cancelled");
        Ok(tx)
    }

    pub fn delete_wakeup(&self, id: i64) -> Result<bool> {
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
