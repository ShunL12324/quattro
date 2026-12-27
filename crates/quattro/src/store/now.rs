//! What "Right now" (crate::work::right_now) reads: who is at work on what, how long tasks took, and who
//! woke whom.

use anyhow::Result;
use rusqlite::params;

use super::Store;

/// A member's running turn, in the main chat or a thread.
pub struct AtWork {
    pub member: String,
    pub group: i64,
    /// The thread's title; `None`: the main chat.
    pub thread: Option<String>,
    pub since: String,
    /// The card it works on, when that is clear.
    pub card: Option<(i64, String)>,
}

/// The turns spent on a card.
pub struct Spent {
    pub card: i64,
    pub done: bool,
    pub minutes: i64,
}

/// How many of the latest finished cards say how long one usually takes.
const LATEST: i64 = 100;

impl Store {
    /// The running turns of a project, in all its chats, the longest first.
    pub fn at_work(&self, project_id: i64) -> Result<Vec<AtWork>> {
        let mut st = self.conn.prepare_cached(
            "SELECT m.name, m.group_id, CASE WHEN g.project IS NULL THEN NULL ELSE COALESCE(g.title, '') END,
                    r.started_at, r.card_id, c.title
             FROM groups g JOIN members m ON m.group_id = g.id AND m.removed = 0 AND m.status = 'working'
             JOIN runs r ON r.id = (SELECT id FROM runs WHERE member_id = m.id ORDER BY started_at DESC, id DESC LIMIT 1)
             LEFT JOIN cards c ON c.id = r.card_id
             WHERE g.id = ?1 OR g.project = ?1 ORDER BY r.started_at, r.id",
        )?;
        let rows = st.query_map([project_id], |r| {
            let card = r.get::<_, Option<i64>>(4)?.zip(r.get::<_, Option<String>>(5)?);
            Ok(AtWork { member: r.get(0)?, group: r.get(1)?, thread: r.get(2)?, since: r.get(3)?, card })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// The minutes of all turns on each card in progress, and on the latest finished ones.
    pub fn spent(&self, group: i64) -> Result<Vec<Spent>> {
        let mut st = self.conn.prepare_cached(
            "SELECT c.id, c.status = 'done',
                    CAST(ROUND(SUM(julianday(COALESCE(r.ended_at, ?3)) - julianday(r.started_at)) * 1440) AS INTEGER)
             FROM (SELECT * FROM (SELECT id, status FROM cards WHERE group_id = ?1 AND status = 'done' AND dropped IS NULL
                                  ORDER BY updated_at DESC LIMIT ?2)
                   UNION ALL SELECT id, status FROM cards WHERE group_id = ?1 AND status = 'doing') c
             JOIN runs r ON r.group_id = ?1 AND r.card_id = c.id GROUP BY c.id",
        )?;
        let rows = st.query_map(params![group, LATEST, crate::model::now()], |r| {
            Ok(Spent { card: r.get(0)?, done: r.get(1)?, minutes: r.get(2)? })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Who woke whom since the boss last spoke here, and how often, the most often first. (A message
    /// that reached a turn already running woke nobody.)
    pub fn woken_by(&self, group: i64) -> Result<Vec<(String, String, i64)>> {
        let mut st = self.conn.prepare(
            "SELECT m.sender, w.name, COUNT(DISTINCT r.id) AS times
             FROM messages m JOIN inbox i ON i.message_id = m.id JOIN runs r ON r.id = i.run_id
             JOIN members w ON w.id = i.member_id
             WHERE m.group_id = ?1 AND m.created_at <= r.started_at
               AND m.id > (SELECT COALESCE(MAX(id), 0) FROM messages WHERE group_id = ?1 AND sender = 'boss')
               AND m.sender NOT IN ('boss', ?2) AND instr(m.sender, '@') = 0
             GROUP BY m.sender, w.name ORDER BY times DESC, m.sender, w.name",
        )?;
        let rows = st.query_map(params![group, crate::model::SYSTEM], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }
}
