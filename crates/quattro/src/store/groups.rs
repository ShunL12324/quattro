//! Projects and their limits on members waking each other.

use anyhow::{Context, Result};
use rusqlite::{OptionalExtension, Row, params};

use super::Store;
use crate::model::{Group, now};

/// Every group and thread, for [`group_row`].
pub(super) const GROUPS: &str = "SELECT *, EXISTS (SELECT 1 FROM groups t WHERE t.project = groups.id) AS split,
    COALESCE((SELECT p.thread_tasks FROM groups p WHERE p.id = groups.project), thread_tasks) AS tasks,
    (SELECT into_id FROM merges WHERE thread = groups.id) AS merging FROM groups";

pub(super) fn group_row(r: &Row) -> rusqlite::Result<Group> {
    Ok(Group {
        id: r.get("id")?,
        name: r.get("name")?,
        cwd: r.get("cwd")?,
        chain_budget: r.get("chain_budget")?,
        chain_used: r.get("chain_used")?,
        im_channel: r.get("im_channel")?,
        created_at: r.get("created_at")?,
        project_id: r.get("project")?,
        title: r.get("title")?,
        titled: r.get("titled")?,
        threads: r.get::<_, Option<i64>>("project")?.is_none(),
        split: r.get("split")?,
        thread_tasks: r.get("tasks")?,
        closed_at: r.get("closed_at")?,
        result: r.get("result")?,
        origin: r.get::<_, Option<String>>("origin")?.and_then(|o| serde_json::from_str(&o).ok()),
        merged_into: r.get("merged_into")?,
        merging_into: r.get("merging")?,
    })
}

/// How many times members may wake each other before the boss speaks again (a group's default).
pub const CHAIN_BUDGET: i64 = 100;

impl Store {
    pub fn groups(&self) -> Result<Vec<Group>> {
        let mut st = self.conn.prepare(&format!("{GROUPS} ORDER BY id"))?;
        Ok(st.query_map([], group_row)?.collect::<rusqlite::Result<_>>()?)
    }

    /// The groups themselves, without the threads in them.
    pub fn projects(&self) -> Result<Vec<Group>> {
        let mut groups = self.groups()?;
        groups.retain(|g| g.project_id.is_none());
        Ok(groups)
    }

    pub fn group(&self, id: i64) -> Result<Group> {
        self.conn
            .query_row(&format!("{GROUPS} WHERE id = ?"), [id], group_row)
            .optional()?
            .with_context(|| format!("no project {id}"))
    }

    /// Finds a group by id or name.
    pub fn find_group(&self, key: &str) -> Result<Group> {
        if let Ok(id) = key.parse::<i64>() {
            return self.group(id);
        }
        self.conn
            .query_row(&format!("{GROUPS} WHERE name = ?"), [key], group_row)
            .optional()?
            .with_context(|| format!("no project named {key:?}"))
    }

    pub fn create_group(&self, name: &str, cwd: &str) -> Result<Group> {
        // Older versions could leave pauses for deleted projects. Do not give their IDs to new projects.
        // given here: a database made before keeps the old column defaults
        self.conn.execute(
            "INSERT INTO groups (id, name, cwd, chain_budget, created_at, threads, thread_tasks)
             VALUES (MAX((SELECT COALESCE(MAX(id), 0) FROM groups),
                         (SELECT COALESCE(MAX(project), 0) FROM pauses)) + 1, ?, ?, ?, ?, 1, 1)",
            params![name, cwd, CHAIN_BUDGET, now()],
        )?;
        self.group(self.conn.last_insert_rowid())
    }

    pub fn update_group(
        &self,
        project_id: i64,
        name: Option<&str>,
        cwd: Option<&str>,
        chain_budget: Option<i64>,
    ) -> Result<Group> {
        let tx = self.conn.unchecked_transaction()?;
        if let Some(v) = name {
            tx.execute("UPDATE groups SET name = ? WHERE id = ?", params![v, project_id])?;
            self.rename_with_project(project_id)?;
        }
        // (its threads work in the same folder, each with the same settings)
        if let Some(v) = cwd {
            tx.execute("UPDATE groups SET cwd = ?1 WHERE id = ?2 OR project = ?2", params![v, project_id])?;
        }
        if let Some(v) = chain_budget {
            tx.execute("UPDATE groups SET chain_budget = ?1 WHERE id = ?2 OR project = ?2", params![v, project_id])?;
        }
        tx.commit()?;
        self.group(project_id)
    }

    pub fn delete_group(&self, id: i64) -> Result<()> {
        self.atomic(|| {
            self.conn.execute("DELETE FROM groups WHERE id = ?", [id])?;
            self.conn.execute("UPDATE groups SET merged_into = NULL WHERE merged_into = ?", [id])?;
            self.unpause(id)
        })
    }

    /// The boss spoke: members waking each other are counted anew.
    pub fn reset_chain(&self, group_id: i64) -> Result<()> {
        self.conn.execute("UPDATE groups SET chain_used = 0 WHERE id = ?", [group_id])?;
        Ok(())
    }

    /// Counts a member waking another; how many times that is since the boss last spoke.
    pub fn charge_chain(&self, group_id: i64) -> Result<i64> {
        let sql = "UPDATE groups SET chain_used = chain_used + 1 WHERE id = ? RETURNING chain_used";
        Ok(self.conn.query_row(sql, [group_id], |r| r.get(0))?)
    }
}
