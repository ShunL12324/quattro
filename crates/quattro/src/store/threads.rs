//! A project's threads. A thread is a group of its own under the project (its main group): its own
//! chat, cards and wake-ups, and a row of its own for each of the project's people. Sessions, inboxes,
//! scratch and temp folders and stops all hang on that row, so one member is at work in several
//! threads at once without one getting into the other. `members.person` says who the row is in main.

use std::path::Path;

use anyhow::{Context, Result, bail};
use chrono::{DateTime, FixedOffset};
use rusqlite::{OptionalExtension, params};
use serde_json::json;

use super::{MEMBER_COLS, Store, group_row, member_row, message_row, run_row};
use crate::coded::coded;
use crate::model::{Group, Member, Message, Origin, Run, now};

/// The threads nobody works in: closed, or switched off with their project's.
pub(super) const ASLEEP: &str = "SELECT t.id FROM groups t JOIN groups p ON p.id = t.project
                                  WHERE t.closed_at IS NOT NULL OR p.threads = 0";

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

    /// Refuses what would go on in a thread where nobody works: closed, or switched off with its
    /// project's threads.
    pub fn check_open(&self, group_id: i64) -> Result<()> {
        let g = self.group(group_id)?;
        self.check_on(&g)?;
        if g.closed_at.is_some() {
            return Err(coded("thread_closed", json!({}), "this thread is closed; the boss can reopen it"));
        }
        Ok(())
    }

    /// Refuses a thread whose project has its threads switched off.
    pub fn check_on(&self, g: &Group) -> Result<()> {
        if let Some(p) = g.project
            && !self.group(p)?.threads
        {
            return Err(coded("thread_off", json!({}), "this thread is switched off with its project's threads"));
        }
        Ok(())
    }

    /// A name no other group has for the project's thread `title` (names are unique: the same
    /// title again gets a number).
    fn thread_name(&self, project: &str, title: &str, own: i64) -> Result<String> {
        let base = format!("{project} · {title}");
        let mut name = base.clone();
        let mut n = 1;
        while self.conn.prepare("SELECT 1 FROM groups WHERE name = ? AND id != ?")?.exists(params![name, own])? {
            n += 1;
            name = format!("{base} ({n})");
        }
        Ok(name)
    }

    /// The title of a thread nobody has named yet: one the project already has gets a number, in
    /// front, where a list that cuts long titles short still shows it.
    fn untitled(&self, project: i64, title: &str) -> Result<String> {
        let taken: Vec<String> = self.threads(project)?.into_iter().filter_map(|t| t.title).collect();
        if !taken.iter().any(|t| t == title) {
            return Ok(title.to_string());
        }
        // (split off from a numbered one: the next number, not a second one)
        let base = title
            .strip_prefix('(')
            .and_then(|t| t.split_once(") "))
            .filter(|(n, _)| n.parse::<u32>().is_ok())
            .map_or(title, |(_, base)| base);
        let mut numbered = (2..).map(|n| format!("({n}) {base}"));
        Ok(numbered.find(|t| !taken.contains(t)).expect("numbers do not run out"))
    }

    pub fn title_thread(&self, id: i64, title: &str) -> Result<Group> {
        let g = self.group(id)?;
        let p = self.group(g.project.context("not a thread")?)?;
        let name = self.thread_name(&p.name, title, id)?;
        self.conn
            .execute("UPDATE groups SET name = ?, title = ?, titled = 1 WHERE id = ?", params![name, title, id])?;
        self.group(id)
    }

    /// The project's name changed: its threads' names begin with it.
    pub(super) fn rename_with_project(&self, project: i64) -> Result<()> {
        let p = self.group(project)?;
        for t in self.threads(project)? {
            let name = self.thread_name(&p.name, t.title.as_deref().unwrap_or_default(), t.id)?;
            self.conn.execute("UPDATE groups SET name = ? WHERE id = ?", params![name, t.id])?;
        }
        Ok(())
    }

    /// Closes a thread, with its open questions to the boss withdrawn (returned as they are now):
    /// each stays in the chat as a plain message, `meta.withdrawn`.
    pub fn close_thread(&self, id: i64, result: Option<&str>) -> Result<(Group, Vec<Message>)> {
        let tx = self.conn.unchecked_transaction()?;
        let asks: Vec<i64> = self.open_asks(id)?.iter().map(|a| a.id).collect();
        for ask in &asks {
            tx.execute(
                "UPDATE messages SET kind = 'chat', meta = json_set(COALESCE(meta, '{}'), '$.withdrawn', json('true'))
                 WHERE id = ?",
                [ask],
            )?;
        }
        tx.execute("UPDATE groups SET closed_at = ?, result = ? WHERE id = ?", params![now(), result, id])?;
        tx.commit()?;
        let asks = asks.into_iter().map(|a| self.message(id, a)).collect::<Result<_>>()?;
        Ok((self.group(id)?, asks))
    }

    pub fn reopen_thread(&self, id: i64) -> Result<Group> {
        self.conn.execute("UPDATE groups SET closed_at = NULL, result = NULL WHERE id = ?", [id])?;
        self.group(id)
    }

    /// The last thing said in a chat, notices left out.
    pub fn last_said(&self, group_id: i64) -> Result<Option<Message>> {
        Ok(self
            .conn
            .query_row(
                "SELECT * FROM messages WHERE group_id = ? AND kind NOT IN ('system', 'note') ORDER BY id DESC LIMIT 1",
                [group_id],
                message_row,
            )
            .optional()?)
    }

    /// Members not at work whose turn is still to come: they wait on something (crate::waiting), or
    /// a message to them has not started a turn yet. (Who waits on the boss is not among them: the
    /// question is counted on its own, Self::boss_waiting.)
    pub fn waited_for(&self, group_id: i64) -> Result<Vec<String>> {
        let mut st = self.conn.prepare(
            "SELECT name FROM members m WHERE group_id = ? AND removed = 0 AND status != 'working'
             AND (json_extract(waiting, '$.kind') != 'boss' OR (status = 'idle' AND EXISTS
                  (SELECT 1 FROM inbox i WHERE i.member_id = m.id AND i.acked = 0 AND i.run_id IS NULL)))
             ORDER BY is_lead DESC, id",
        )?;
        Ok(st.query_map([group_id], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?)
    }

    /// Makes a thread with a row for each of the project's people (their setup, no conversation yet).
    pub fn begin_thread(&self, project: i64, title: &str, titled: bool, origin: Option<&Origin>) -> Result<Group> {
        let p = self.group(project)?;
        if p.project.is_some() {
            bail!("{} is a thread itself", p.name);
        }
        if !p.threads {
            return Err(coded("thread_off", json!({}), format!("{} has its threads switched off", p.name)));
        }
        let tx = self.conn.unchecked_transaction()?;
        let title = if titled { title.to_string() } else { self.untitled(project, title)? };
        let name = self.thread_name(&p.name, &title, 0)?;
        tx.execute(
            "INSERT INTO groups (name, cwd, chain_budget, im_channel, created_at, project, title, titled, origin) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            params![
                name,
                p.cwd,
                p.chain_budget,
                p.im_channel,
                now(),
                project,
                title,
                titled,
                origin.map(serde_json::to_string).transpose()?
            ],
        )?;
        let id = tx.last_insert_rowid();
        for m in self.members(project)? {
            self.place_member(m.id, id)?;
        }
        tx.commit()?;
        self.group(id)
    }

    /// Gives one of the project's people a row in a thread: their setup, no conversation yet.
    fn place_member(&self, person: i64, thread: i64) -> Result<()> {
        self.conn.execute(
            "INSERT INTO members (group_id, name, role, engine, model, effort, instructions, is_lead, cursor, created_at, person)
             SELECT ?1, name, role, engine, model, effort, instructions, is_lead,
                    (SELECT COALESCE(MAX(id), 0) FROM messages WHERE group_id = ?1), ?2, id
             FROM members WHERE id = ?3",
            params![thread, now(), person],
        )?;
        Ok(())
    }

    /// A member's rows on the team: in the project's main chat first, then in each thread.
    /// `member`: any of them.
    pub fn places(&self, member: i64) -> Result<Vec<Member>> {
        let sql = format!(
            "SELECT {MEMBER_COLS} FROM members WHERE removed = 0 AND COALESCE(person, id) =
             (SELECT COALESCE(person, id) FROM members WHERE id = ?) ORDER BY person IS NOT NULL, id"
        );
        let mut st = self.conn.prepare(&sql)?;
        Ok(st.query_map([member], member_row)?.collect::<rusqlite::Result<_>>()?)
    }

    /// One of the project's people (their row in main) is in every thread too: back in those they
    /// were dismissed from, new in the others.
    pub fn place_everywhere(&self, person: i64) -> Result<()> {
        for t in self.threads(self.member(person)?.group_id)? {
            let row = "SELECT id, removed FROM members WHERE group_id = ? AND person = ?";
            let there: Option<(i64, bool)> =
                self.conn.query_row(row, [t.id, person], |r| Ok((r.get(0)?, r.get(1)?))).optional()?;
            match there {
                Some((id, true)) => {
                    self.restore_member(t.id, id)?;
                }
                Some(_) => {}
                None => self.place_member(person, t.id)?,
            }
        }
        Ok(())
    }

    pub fn set_origin(&self, id: i64, origin: &Origin) -> Result<Group> {
        self.conn.execute("UPDATE groups SET origin = ? WHERE id = ?", params![serde_json::to_string(origin)?, id])?;
        self.group(id)
    }

    /// What was said in a chat up to a message and a time, notices left out: the newest, oldest first.
    pub fn said_before(&self, group_id: i64, upto: i64, until: &str, limit: i64) -> Result<Vec<Message>> {
        let mut st = self.conn.prepare(
            "SELECT * FROM (SELECT * FROM messages WHERE group_id = ? AND id <= ? AND kind NOT IN ('system', 'note')
             AND julianday(created_at) <= julianday(?) ORDER BY id DESC LIMIT ?) ORDER BY id",
        )?;
        Ok(st.query_map(params![group_id, upto, until, limit], message_row)?.collect::<rusqlite::Result<_>>()?)
    }

    /// What was said next in a chat after a message, up to a time, notices left out.
    pub fn said_after(&self, group_id: i64, after: i64, until: &str, limit: i64) -> Result<Vec<Message>> {
        let mut st = self.conn.prepare(
            "SELECT * FROM messages WHERE group_id = ? AND id > ? AND kind NOT IN ('system', 'note')
             AND julianday(created_at) <= julianday(?) ORDER BY id LIMIT ?",
        )?;
        Ok(st.query_map(params![group_id, after, until, limit], message_row)?.collect::<rusqlite::Result<_>>()?)
    }

    /// A member's last turn begun by a time, and whether it began another after it.
    pub fn runs_around(&self, member: i64, at: &DateTime<FixedOffset>) -> Result<(Option<Run>, bool)> {
        let at = at.to_rfc3339();
        let before = self
            .conn
            .query_row(
                "SELECT * FROM runs WHERE member_id = ? AND julianday(started_at) <= julianday(?) ORDER BY id DESC LIMIT 1",
                params![member, at],
                run_row,
            )
            .optional()?;
        let after = "SELECT 1 FROM runs WHERE member_id = ? AND julianday(started_at) > julianday(?)";
        Ok((before, self.conn.prepare(after)?.exists(params![member, at])?))
    }

    /// Whether a turn of the member ever ended well.
    pub fn has_worked(&self, member: i64) -> Result<bool> {
        Ok(self.conn.prepare("SELECT 1 FROM runs WHERE member_id = ? AND status = 'ok'")?.exists([member])?)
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
        assert!(s.begin_thread(p.id, "Footer", true, None).is_err(), "off until switched on");
        assert!(s.set_threads(p.id, true).unwrap().threads);

        let a = s.begin_thread(p.id, "Footer", true, None).unwrap();
        let b = s.begin_thread(p.id, "Footer", true, None).unwrap();
        assert_eq!((a.project, a.title.as_deref(), a.cwd.as_str()), (Some(p.id), Some("Footer"), "/p"));
        assert_ne!(a.name, b.name);
        assert!(s.begin_thread(a.id, "deeper", true, None).is_err(), "a thread belongs to a project");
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
        assert!(s.check_open(a.id).is_err() && s.check_open(p.id).is_ok());
        assert_eq!(due(&s), [kai.id]);
        s.set_threads(p.id, true).unwrap();
        assert_eq!(due(&s), [kai.id, there.id]);
    }

    #[test]
    fn threads_nobody_named_yet_are_told_apart() {
        let s = Store::memory();
        let p = s.create_group("demo", "/p").unwrap();
        s.create_member(p.id, "lead", true, &MemberConfig { engine: Some("claude".into()), ..Default::default() })
            .unwrap();
        s.set_threads(p.id, true).unwrap();
        let begin = |title: &str, titled: bool| s.begin_thread(p.id, title, titled, None).unwrap();
        let title = |title: &str, titled: bool| begin(title, titled).title.unwrap();
        assert_eq!(title("Footer", false), "Footer");
        let second = begin("Footer", false);
        assert_eq!((second.title.as_deref(), second.project_name()), (Some("(2) Footer"), "demo"));
        assert_eq!(title("Footer", false), "(3) Footer");
        assert_eq!(title("(2) Footer", false), "(4) Footer", "split off from the second");
        assert_eq!(title("(draft) Menu", false), "(draft) Menu");
        assert_eq!(title("(draft) Menu", false), "(2) (draft) Menu");
        assert_eq!(title("Footer", true), "Footer", "a title given is kept as it is");
        assert_eq!(s.title_thread(second.id, "Footer").unwrap().title.as_deref(), Some("Footer"));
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
