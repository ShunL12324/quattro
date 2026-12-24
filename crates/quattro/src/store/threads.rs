//! A project's threads. A thread is a group of its own under the project (its main group): its own
//! chat, cards and wake-ups, and a row of its own for each of the project's people. Sessions, inboxes,
//! scratch and temp folders and stops all hang on that row, so one member is at work in several
//! threads at once without one getting into the other. `members.person` says who the row is in main.

use std::path::Path;

use anyhow::{Context, Result, bail};
use rusqlite::params;

use super::{Store, group_row};
use crate::model::{Group, now};

impl Store {
    /// A project's threads, oldest first (main is the project itself, not among them).
    pub fn threads(&self, project: i64) -> Result<Vec<Group>> {
        let mut st = self.conn.prepare("SELECT * FROM groups WHERE project = ? ORDER BY id")?;
        Ok(st.query_map([project], group_row)?.collect::<rusqlite::Result<_>>()?)
    }

    pub fn set_threads(&self, project: i64, on: bool) -> Result<Group> {
        self.conn.execute("UPDATE groups SET threads = ? WHERE id = ?", params![on, project])?;
        self.group(project)
    }

    /// False only for a thread whose project has its threads switched off.
    pub fn thread_on(&self, group_id: i64) -> Result<bool> {
        match self.group(group_id)?.project {
            Some(p) => Ok(self.group(p)?.threads),
            None => Ok(true),
        }
    }

    /// Makes a thread with a row for each of the project's people (their setup, no conversation yet).
    pub fn begin_thread(&self, project: i64, title: &str) -> Result<Group> {
        let p = self.group(project)?;
        if p.project.is_some() {
            bail!("{} is a thread itself", p.name);
        }
        if !p.threads {
            bail!("{} has its threads switched off", p.name);
        }
        let tx = self.conn.unchecked_transaction()?;
        // names are unique: the same title again gets a number
        let mut name = format!("{} · {title}", p.name);
        let mut n = 1;
        while tx.prepare("SELECT 1 FROM groups WHERE name = ?")?.exists([&name])? {
            n += 1;
            name = format!("{} · {title} ({n})", p.name);
        }
        tx.execute(
            "INSERT INTO groups (name, cwd, chain_budget, created_at, project, title) VALUES (?, ?, ?, ?, ?, ?)",
            params![name, p.cwd, p.chain_budget, now(), project, title],
        )?;
        let id = tx.last_insert_rowid();
        tx.execute(
            "INSERT INTO members (group_id, name, role, engine, model, effort, instructions, is_lead, cursor, created_at, person)
             SELECT ?, name, role, engine, model, effort, instructions, is_lead, 0, ?, id
             FROM members WHERE group_id = ? AND removed = 0 ORDER BY id",
            params![id, now(), project],
        )?;
        tx.commit()?;
        self.group(id)
    }

    /// Copies the whole database to `to`, which must not exist yet.
    pub fn backup(&self, to: &Path) -> Result<()> {
        let path = to.to_str().context("the backup's path is not UTF-8")?;
        self.conn.execute("VACUUM INTO ?", [path]).with_context(|| format!("backing up to {path}"))?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::MemberConfig;

    fn people(s: &Store, g: i64) -> Vec<(i64, String, String)> {
        s.members(g).unwrap().into_iter().map(|m| (m.id, m.name, m.engine)).collect()
    }

    #[test]
    fn a_thread_has_the_projects_people_with_rows_of_their_own() {
        let s = Store::memory();
        let p = s.create_group("demo", "/p").unwrap();
        let cfg = |e: &str| MemberConfig { engine: Some(e.into()), model: Some("m".into()), ..Default::default() };
        s.create_member(p.id, "lead", true, &cfg("claude")).unwrap();
        let kai = s.create_member(p.id, "kai", false, &cfg("codex")).unwrap();
        s.set_session(kai.id, Some("main-session")).unwrap();
        assert!(s.begin_thread(p.id, "Footer").is_err(), "off until switched on");
        assert!(s.set_threads(p.id, true).unwrap().threads);

        let a = s.begin_thread(p.id, "Footer").unwrap();
        let b = s.begin_thread(p.id, "Footer").unwrap();
        assert_eq!((a.project, a.title.as_deref(), a.cwd.as_str()), (Some(p.id), Some("Footer"), "/p"));
        assert_ne!(a.name, b.name);
        assert!(s.begin_thread(a.id, "deeper").is_err(), "a thread belongs to a project");
        assert_eq!(s.threads(p.id).unwrap().len(), 2);
        for t in [&a, &b] {
            let there = s.member_by_name(t.id, "kai").unwrap();
            assert_ne!(there.id, kai.id);
            assert_eq!((there.engine.as_str(), there.model.as_deref(), there.session_id), ("codex", Some("m"), None));
            assert!(s.lead(t.id).is_ok());
        }
        assert_eq!(s.member(kai.id).unwrap().session_id.as_deref(), Some("main-session"));

        // switched off: only main is woken; what waits in the thread is there when it is on again
        let there = s.member_by_name(a.id, "kai").unwrap();
        for m in [&kai, &there] {
            let msg =
                s.insert_message(m.group_id, "boss", "@kai go", &["kai".into()], "chat", &Default::default()).unwrap();
            s.route(m.id, msg.id).unwrap();
        }
        let due = |s: &Store| s.members_to_wake().unwrap().into_iter().map(|m| m.id).collect::<Vec<_>>();
        assert_eq!(due(&s), [kai.id, there.id]);
        s.set_threads(p.id, false).unwrap();
        assert!(!s.thread_on(a.id).unwrap() && s.thread_on(p.id).unwrap());
        assert_eq!(due(&s), [kai.id]);
        s.set_threads(p.id, true).unwrap();
        assert_eq!(due(&s), [kai.id, there.id]);
    }

    #[test]
    fn a_backup_opens_as_it_was() {
        let dir = tempfile::tempdir().unwrap();
        let s = Store::open(&dir.path().join("a.db")).unwrap();
        let p = s.create_group("demo", "/p").unwrap();
        s.create_member(p.id, "lead", true, &MemberConfig { engine: Some("claude".into()), ..Default::default() })
            .unwrap();
        let to = dir.path().join("b.db");
        s.backup(&to).unwrap();
        s.set_threads(p.id, true).unwrap();
        assert!(s.backup(&to).is_err(), "never over an earlier one");
        let b = Store::open(&to).unwrap();
        assert!(!b.group(p.id).unwrap().threads);
        assert_eq!(people(&b, p.id), people(&s, p.id));
    }
}
