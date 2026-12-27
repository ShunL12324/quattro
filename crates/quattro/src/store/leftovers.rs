//! Registered leftovers and processes explicitly kept by members.

use anyhow::{Result, bail};
use rusqlite::params;

use super::Store;
use crate::model::now;

/// A `leftovers` row: a registered item, or (with `process`: pid, start time) a process marked "keep".
pub struct LeftoverRow {
    pub item: crate::runtime::leftovers::Item,
    pub process: Option<(u32, u64)>,
}

impl Store {
    /// Registered items and kept processes: the group's, or one member's.
    pub fn leftover_rows(&self, group_id: i64, member: Option<&str>) -> Result<Vec<LeftoverRow>> {
        let mut st = self.conn.prepare(
            "SELECT id, member, what, place, undo, card, pid, started, keep, created_at FROM leftovers
             WHERE group_id = ?1 AND (?2 IS NULL OR member = ?2) ORDER BY id",
        )?;
        let rows = st.query_map(params![group_id, member], |r| {
            Ok(LeftoverRow {
                item: crate::runtime::leftovers::Item {
                    id: r.get(0)?,
                    member: r.get(1)?,
                    what: r.get(2)?,
                    place: r.get(3)?,
                    undo: r.get(4)?,
                    card: r.get(5)?,
                    keep: r.get(8)?,
                    created_at: r.get(9)?,
                },
                process: r.get::<_, Option<u32>>(6)?.zip(r.get::<_, Option<i64>>(7)?.map(crate::model::unix)),
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn add_leftover(
        &self,
        group_id: i64,
        member: &str,
        what: &str,
        place: &str,
        undo: &str,
        card: Option<i64>,
    ) -> Result<i64> {
        self.conn.execute(
            "INSERT INTO leftovers (group_id, member, what, place, undo, card, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
            params![group_id, member, what, place, undo, card, now()],
        )?;
        Ok(self.conn.last_insert_rowid())
    }

    /// A process marked "keep" (replacing an earlier mark of it).
    pub fn keep_process(
        &self,
        group_id: i64,
        member: &str,
        pid: u32,
        started: u64,
        what: &str,
        why: &str,
    ) -> Result<()> {
        self.conn.execute("DELETE FROM leftovers WHERE group_id = ? AND pid = ?", params![group_id, pid])?;
        self.conn.execute(
            "INSERT INTO leftovers (group_id, member, what, pid, started, keep, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
            params![group_id, member, what, pid, i64::try_from(started)?, why, now()],
        )?;
        Ok(())
    }

    pub fn keep_leftover(&self, group_id: i64, id: i64, why: &str) -> Result<()> {
        let n = self
            .conn
            .execute("UPDATE leftovers SET keep = ? WHERE group_id = ? AND id = ?", params![why, group_id, id])?;
        if n == 0 {
            bail!("no registered leftover {id} (`quattro leftover` lists them)");
        }
        Ok(())
    }

    pub fn clear_leftover(&self, group_id: i64, id: i64) -> Result<()> {
        let n = self.conn.execute("DELETE FROM leftovers WHERE group_id = ? AND id = ?", params![group_id, id])?;
        if n == 0 {
            bail!("no registered leftover {id} (`quattro leftover` lists them)");
        }
        Ok(())
    }
}
