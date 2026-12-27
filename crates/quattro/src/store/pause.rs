//! What the boss paused (crate::pause), and whom that cut short: kept, so that a restart or an update
//! does not end a pause.

use anyhow::Result;
use rusqlite::{OptionalExtension, params};

use super::Store;
use crate::model::now;

/// `pauses.project` 0: everything on this computer.
pub(super) const PAUSE_SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS pauses (
    project INTEGER PRIMARY KEY,
    since TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS pause_cut (
    member INTEGER PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE,
    since TEXT NOT NULL,
    commands TEXT NOT NULL DEFAULT '[]'
);";

/// The chats (projects and their threads) that are paused.
pub(super) const PAUSED: &str =
    "SELECT g.id FROM groups g JOIN pauses p ON p.project IN (0, COALESCE(g.project, g.id))";

/// Whom a pause cut short, and which of its commands were ended.
pub struct Cut {
    pub member: i64,
    pub since: String,
    pub commands: Vec<String>,
}

impl Store {
    /// Pauses a project (0: everything); one paused already stays paused since then.
    pub fn pause(&self, project: i64) -> Result<()> {
        self.conn.execute("INSERT OR IGNORE INTO pauses (project, since) VALUES (?, ?)", params![project, now()])?;
        Ok(())
    }

    pub fn unpause(&self, project: i64) -> Result<()> {
        self.conn.execute("DELETE FROM pauses WHERE project = ?", [project])?;
        Ok(())
    }

    /// What is paused, and since when; those of projects that are gone are not told.
    pub fn pauses(&self) -> Result<Vec<(i64, String)>> {
        let mut st = self.conn.prepare(
            "SELECT project, since FROM pauses WHERE project = 0 OR project IN (SELECT id FROM groups WHERE project IS NULL) ORDER BY project",
        )?;
        Ok(st.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<_>>()?)
    }

    /// Since when a chat is paused.
    pub fn paused_since(&self, group_id: i64) -> Result<Option<String>> {
        Ok(self.conn.query_row(
            "SELECT MIN(p.since) FROM groups g JOIN pauses p ON p.project IN (0, COALESCE(g.project, g.id)) WHERE g.id = ?",
            [group_id],
            |r| r.get(0),
        )?)
    }

    pub fn paused_groups(&self) -> Result<Vec<i64>> {
        let mut st = self.conn.prepare(&format!("SELECT DISTINCT id FROM ({PAUSED})"))?;
        Ok(st.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?)
    }

    pub fn paused_members(&self) -> Result<std::collections::HashSet<i64>> {
        let mut st = self.conn.prepare(&format!("SELECT id FROM members WHERE group_id IN ({PAUSED})"))?;
        Ok(st.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?)
    }

    /// Notes that a pause cut a member short; more ended commands are added to those noted before.
    pub fn add_cut(&self, member: i64, since: &str, commands: &[String]) -> Result<()> {
        let before: Option<String> = self
            .conn
            .query_row("SELECT commands FROM pause_cut WHERE member = ?", [member], |r| r.get(0))
            .optional()?;
        let mut all: Vec<String> = before.and_then(|c| serde_json::from_str(&c).ok()).unwrap_or_default();
        all.extend(commands.iter().cloned());
        self.conn.execute(
            "INSERT INTO pause_cut (member, since, commands) VALUES (?1, ?2, ?3)
             ON CONFLICT (member) DO UPDATE SET commands = excluded.commands",
            params![member, since, serde_json::to_string(&all)?],
        )?;
        Ok(())
    }

    /// Those cut short who may go on now; they are taken from the list.
    pub fn take_cut(&self) -> Result<Vec<Cut>> {
        let mut st = self.conn.prepare(&format!(
            "DELETE FROM pause_cut WHERE member NOT IN (SELECT id FROM members WHERE group_id IN ({PAUSED}))
             RETURNING member, since, commands"
        ))?;
        let rows = st.query_map([], |r| {
            let commands: String = r.get(2)?;
            let commands = serde_json::from_str(&commands).unwrap_or_default();
            Ok(Cut { member: r.get(0)?, since: r.get(1)?, commands })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// How many members of each paused project go on once the pause ends: those cut short and those
    /// with messages. One at work in several threads counts once.
    pub fn paused_waiting(&self) -> Result<Vec<(i64, i64)>> {
        let mut st = self.conn.prepare(&format!(
            "SELECT COALESCE(g.project, g.id) AS p, COUNT(DISTINCT m.name) FROM members m JOIN groups g ON g.id = m.group_id
             WHERE m.removed = 0 AND g.closed_at IS NULL AND g.id IN ({PAUSED})
               AND (m.id IN (SELECT member FROM pause_cut)
                    OR (m.status = 'idle' AND m.id IN (SELECT member_id FROM inbox WHERE acked = 0 AND run_id IS NULL)))
             GROUP BY p ORDER BY p"
        ))?;
        Ok(st.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<_>>()?)
    }
}
