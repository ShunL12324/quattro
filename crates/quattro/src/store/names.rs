//! A member's name: who has it, who had it, and giving a member another one. Names are written into
//! what was said and done, so a rename rewrites them there; texts stay as they were written.

use anyhow::Result;
use rusqlite::{OptionalExtension, params};

use super::{MEMBER_COLS, MemberConfig, Store, member_row};
use crate::model::Member;

/// Where a member's name is written, besides its own row (each table has a `group_id`).
const WRITTEN: &[(&str, &str)] = &[
    ("messages", "sender"),
    ("asides", "member"),
    ("cards", "assignee"),
    ("cards", "created_by"),
    ("leftovers", "member"),
    ("runs", "member"),
    ("wakeups", "member"),
];

/// The group and its threads, by the project's id (?1).
const PROJECT: &str = "SELECT id FROM groups WHERE id = ?1 OR project = ?1";

impl Store {
    /// Whether someone on the team has this name now.
    pub fn has_member(&self, group_id: i64, name: &str) -> Result<bool> {
        let sql = "SELECT 1 FROM members WHERE group_id = ? AND name = ? AND removed = 0";
        Ok(self.conn.prepare(sql)?.exists(params![group_id, name])?)
    }

    /// The member on the team who had this name before a rename.
    pub(super) fn member_once_named(&self, group_id: i64, name: &str) -> Result<Option<Member>> {
        let sql = format!(
            "SELECT {MEMBER_COLS} FROM members WHERE group_id = ?1 AND removed = 0 AND COALESCE(person, id) =
             (SELECT person FROM renames WHERE old = ?2
              AND project = (SELECT COALESCE(project, id) FROM groups WHERE id = ?1))"
        );
        Ok(self.conn.query_row(&sql, params![group_id, name], member_row).optional()?)
    }

    /// Gives one of a project's people another name, in its main chat and every thread. `person`:
    /// the row in main. The caller has checked that the name is free.
    #[cfg(test)]
    pub fn rename_member(&self, person: i64, to: &str) -> Result<()> {
        let Member { group_id: project_id, name: from, .. } = self.member(person)?;
        let tx = self.conn.unchecked_transaction()?;
        Self::rename_in(&tx, project_id, person, &from, to)?;
        tx.commit()?;
        Ok(())
    }

    /// Renames (when `to` is `Some`) and updates one of a project's people across main and every
    /// thread in a single transaction. `person`: the row in main.
    pub fn edit_member(&self, person: i64, to: Option<&str>, cfg: &MemberConfig) -> Result<Vec<Member>> {
        let Member { group_id: project_id, name: from, .. } = self.member(person)?;
        let places = self.places(person)?;
        let tx = self.conn.unchecked_transaction()?;
        if let Some(to) = to {
            Self::rename_in(&tx, project_id, person, &from, to)?;
        }
        for p in &places {
            self.configure_member(p.id, cfg)?;
        }
        tx.commit()?;
        self.places(person)
    }

    fn rename_in(tx: &rusqlite::Transaction<'_>, project_id: i64, person: i64, from: &str, to: &str) -> Result<()> {
        for (table, column) in WRITTEN {
            tx.execute(
                &format!("UPDATE {table} SET {column} = ?3 WHERE {column} = ?2 AND group_id IN ({PROJECT})"),
                params![project_id, from, to],
            )?;
        }
        tx.execute(
            &format!(
                "UPDATE messages SET mentions =
                   (SELECT json_group_array(CASE value WHEN ?2 THEN ?3 ELSE value END) FROM json_each(mentions))
                 WHERE group_id IN ({PROJECT}) AND instr(mentions, json_quote(?2)) > 0"
            ),
            params![project_id, from, to],
        )?;
        tx.execute("UPDATE members SET name = ? WHERE COALESCE(person, id) = ?", params![to, person])?;
        tx.execute("DELETE FROM renames WHERE project = ? AND old = ?", params![project_id, to])?;
        tx.execute(
            "INSERT OR REPLACE INTO renames (project, old, person) VALUES (?, ?, ?)",
            params![project_id, from, person],
        )?;
        Ok(())
    }
}
