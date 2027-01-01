//! A project's threads. A thread is a group of its own under the project (its main group): its own
//! chat, cards and wake-ups, and a row of its own for each of the project's people. Sessions, inboxes,
//! scratch and temp folders and stops all hang on that row, so one member is at work in several
//! threads at once without one getting into the other. `members.person` says who the row is in main.

use anyhow::{Context, Result, bail};
use chrono::{DateTime, FixedOffset};
use rusqlite::{OptionalExtension, params};
use serde_json::json;

use super::{GROUPS, MEMBER_COLS, Store, group_row, member_row, message_row, run_row};
use crate::coded::coded;
use crate::model::{Group, Member, Message, Origin, Run, now};

/// The chats nobody works in: closed threads, and what the boss paused (store/pause.rs: PAUSED).
pub(super) const ASLEEP: &str = "SELECT id FROM groups WHERE closed_at IS NOT NULL
     UNION SELECT g.id FROM groups g JOIN pauses p ON p.project IN (0, COALESCE(g.project, g.id))";

/// The threads about to go on in another (store/merge.rs): no turn begins there, but wake-ups still
/// fire, and what they say goes along.
pub(super) const LEAVING: &str = "SELECT thread FROM merges WHERE goal IS NOT NULL";

impl Store {
    /// A project's threads, oldest first (main is the project itself, not among them).
    pub fn threads(&self, project_id: i64) -> Result<Vec<Group>> {
        let mut st = self.conn.prepare(&format!("{GROUPS} WHERE project = ? ORDER BY id"))?;
        Ok(st.query_map([project_id], group_row)?.collect::<rusqlite::Result<_>>()?)
    }

    /// The chat a card is on the board of.
    pub fn card_chat(&self, card: i64) -> Result<Option<i64>> {
        Ok(self.conn.query_row("SELECT group_id FROM cards WHERE id = ?", [card], |r| r.get(0)).optional()?)
    }

    /// Refuses what would go on in a closed thread.
    pub fn check_open(&self, group_id: i64) -> Result<()> {
        let g = self.group(group_id)?;
        if let Some(there) = g.merged_into {
            let text = format!("this thread goes on in thread #{there}, which it was merged into: write there");
            return Err(coded("thread_closed", json!({}), text));
        }
        if g.closed_at.is_some() {
            return Err(coded("thread_closed", json!({}), "this thread is closed; the boss can reopen it"));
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
    fn untitled(&self, project_id: i64, title: &str) -> Result<String> {
        let taken: Vec<String> = self.threads(project_id)?.into_iter().filter_map(|t| t.title).collect();
        if !taken.iter().any(|t| t == title) {
            return Ok(title.to_string());
        }
        // (split off from a numbered one: the next number, not a second one)
        let base = title
            .strip_prefix('(')
            .and_then(|t| t.split_once(") "))
            .filter(|(n, _)| n.parse::<u32>().is_ok())
            .map_or(title, |(_, base)| base);
        let mut n = 2;
        loop {
            let numbered = format!("({n}) {base}");
            if !taken.contains(&numbered) {
                return Ok(numbered);
            }
            n += 1;
        }
    }

    pub fn title_thread(&self, id: i64, title: &str) -> Result<Group> {
        let g = self.group(id)?;
        let p = self.group(g.project_id.context("not a thread")?)?;
        let name = self.thread_name(&p.name, title, id)?;
        self.conn
            .execute("UPDATE groups SET name = ?, title = ?, titled = 1 WHERE id = ?", params![name, title, id])?;
        self.group(id)
    }

    /// The project's name changed: its threads' names begin with it.
    pub(super) fn rename_with_project(&self, project_id: i64) -> Result<()> {
        let p = self.group(project_id)?;
        for t in self.threads(project_id)? {
            let name = self.thread_name(&p.name, t.title.as_deref().unwrap_or_default(), t.id)?;
            self.conn.execute("UPDATE groups SET name = ? WHERE id = ?", params![name, t.id])?;
        }
        Ok(())
    }

    /// Closes a thread, with its open questions to the boss withdrawn (returned as they are now):
    /// each stays in the chat as a plain message, `meta.withdrawn`.
    pub fn close_thread(&self, id: i64, result: Option<&str>) -> Result<(Group, Vec<Message>)> {
        let tx = self.conn.unchecked_transaction()?;
        // (closed without a word: with what its owner stated)
        let stated = if result.is_none() { self.last_stated(id)?.map(|r| r.text) } else { None };
        let result = result.or(stated.as_deref());
        let asks: Vec<i64> = self.open_asks(id)?.iter().map(|a| a.id).collect();
        for ask in &asks {
            tx.execute(
                "UPDATE messages SET kind = 'chat', meta = json_set(COALESCE(meta, '{}'), '$.withdrawn', json('true'))
                 WHERE id = ?",
                [ask],
            )?;
        }
        // Closing a thread ends its recurring work, including notices still in the queue, and its watches.
        for wake in self.wakeups(id)?.into_iter().filter(|w| w.kind().goes_on()) {
            self.cancel_schedule(wake.id)?;
        }
        tx.execute("UPDATE groups SET closed_at = ?, result = ? WHERE id = ?", params![now(), result, id])?;
        // (no more tries; what waited for one goes on if the thread is opened again, like any message there)
        tx.execute(
            "UPDATE members SET retry = NULL,
                    status = CASE WHEN json_extract(retry, '$.at') IS NULL THEN status ELSE 'idle' END
             WHERE group_id = ? AND retry IS NOT NULL",
            [id],
        )?;
        tx.commit()?;
        let asks = asks.into_iter().map(|a| self.message(id, a)).collect::<Result<_>>()?;
        Ok((self.group(id)?, asks))
    }

    pub fn reopen_thread(&self, id: i64) -> Result<Group> {
        // (its tasks and questions are the other's now)
        if let Some(there) = self.group(id)?.merged_into {
            bail!("this thread goes on in thread #{there}, which it was merged into: it cannot be reopened");
        }
        self.keep_result(&self.group(id)?)?;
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

    /// Members not at work whose turn is still to come: they wait on something (crate::work::waiting) or
    /// for the next try after their connection failed, or a message to them has not started a turn yet. (Who waits on the boss is not among them: the
    /// question is counted on its own, Self::boss_waiting.)
    pub fn waited_for(&self, group_id: i64) -> Result<Vec<String>> {
        let mut st = self.conn.prepare(
            "SELECT name FROM members m WHERE group_id = ? AND removed = 0 AND status != 'working'
             AND (json_extract(waiting, '$.kind') != 'boss'
                  OR (status = 'error' AND json_extract(retry, '$.at') IS NOT NULL) OR (status = 'idle' AND EXISTS
                  (SELECT 1 FROM inbox i WHERE i.member_id = m.id AND i.acked = 0 AND i.run_id IS NULL)))
             ORDER BY is_lead DESC, id",
        )?;
        Ok(st.query_map([group_id], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?)
    }

    /// Makes a thread with a row for each of the project's people (their setup, no conversation yet).
    pub fn begin_thread(&self, project_id: i64, title: &str, titled: bool, origin: Option<&Origin>) -> Result<Group> {
        let p = self.group(project_id)?;
        if p.project_id.is_some() {
            bail!("{} is a thread itself", p.name);
        }
        let tx = self.conn.unchecked_transaction()?;
        let title = if titled { title.to_string() } else { self.untitled(project_id, title)? };
        let name = self.thread_name(&p.name, &title, 0)?;
        tx.execute(
            "INSERT INTO groups (name, cwd, chain_budget, im_channel, created_at, project, title, titled, origin) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            params![
                name,
                p.cwd,
                p.chain_budget,
                p.im_channel,
                now(),
                project_id,
                title,
                titled,
                origin.map(serde_json::to_string).transpose()?
            ],
        )?;
        let id = tx.last_insert_rowid();
        for m in self.members(project_id)? {
            self.place_member(m.id, id)?;
        }
        tx.commit()?;
        self.group(id)
    }

    /// Gives one of the project's people a row in a thread: their setup, no conversation yet.
    fn place_member(&self, person: i64, thread: i64) -> Result<()> {
        self.conn.execute(
            "INSERT INTO members (id, group_id, name, title, figure, role, engine, model, effort, instructions, is_lead, cursor, created_at, person)
             SELECT ?4, ?1, name, title, figure, role, engine, model, effort, instructions, is_lead,
                    (SELECT COALESCE(MAX(id), 0) FROM messages WHERE group_id = ?1), ?2, id
             FROM members WHERE id = ?3",
            params![thread, now(), person, self.next_member_id()?],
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

    /// All rows for one of a project's people (main and threads), active or dismissed.
    pub fn person_rows(&self, person: i64) -> Result<Vec<Member>> {
        let sql =
            format!("SELECT {MEMBER_COLS} FROM members WHERE COALESCE(person, id) = ? ORDER BY person IS NOT NULL, id");
        let mut st = self.conn.prepare(&sql)?;
        Ok(st.query_map([person], member_row)?.collect::<rusqlite::Result<_>>()?)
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
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::MessageKind;
    use crate::store::MemberConfig;

    #[test]
    fn new_members_and_thread_places_skip_surviving_member_folders() {
        let home = tempfile::tempdir().unwrap();
        let s = Store::open(&home.path().join("quattro.db")).unwrap();
        let p = s.create_group("demo", "/p").unwrap();
        for old in [1, 3] {
            std::fs::create_dir_all(home.path().join(format!("members/{old}/scratch"))).unwrap();
        }
        let cfg = MemberConfig { engine: Some("claude".into()), ..Default::default() };
        assert_eq!(s.create_member(p.id, "lead", true, &cfg).unwrap().id, 2);
        let t = s.begin_thread(p.id, "new", true, None).unwrap();
        assert_eq!(s.lead(t.id).unwrap().id, 4);
    }

    #[test]
    fn a_thread_has_the_projects_people_with_rows_of_their_own() {
        let s = Store::memory();
        let p = s.create_group("demo", "/p").unwrap();
        let cfg = |e: &str| MemberConfig { engine: Some(e.into()), model: Some("m".into()), ..Default::default() };
        s.create_member(p.id, "lead", true, &cfg("claude")).unwrap();
        let kai = s.create_member(p.id, "kai", false, &cfg("codex")).unwrap();
        s.set_session(kai.id, Some("main-session")).unwrap();
        assert!(!s.group(p.id).unwrap().split);

        let a = s.begin_thread(p.id, "Footer", true, None).unwrap();
        let b = s.begin_thread(p.id, "Footer", true, None).unwrap();
        assert_eq!((a.project_id, a.title.as_deref(), a.cwd.as_str()), (Some(p.id), Some("Footer"), "/p"));
        assert_ne!(a.name, b.name);
        assert!(s.begin_thread(a.id, "deeper", true, None).is_err(), "a thread belongs to a project");
        assert_eq!(s.threads(p.id).unwrap().len(), 2);
        assert!(s.group(p.id).unwrap().split && !a.split && !a.threads);
        for t in [&a, &b] {
            let there = s.member_by_name(t.id, "kai").unwrap();
            assert_ne!(there.id, kai.id);
            assert_eq!((there.engine.as_str(), there.model.as_deref(), there.session_id), ("codex", Some("m"), None));
            assert!(s.lead(t.id).is_ok());
        }
        assert_eq!(s.member(kai.id).unwrap().session_id.as_deref(), Some("main-session"));

        // closed: only main is woken; what waits in the thread is there when it is opened again
        let there = s.member_by_name(a.id, "kai").unwrap();
        for m in [&kai, &there] {
            let msg = s
                .insert_message(m.group_id, "boss", "@kai go", &["kai".into()], MessageKind::Chat, &Default::default())
                .unwrap();
            s.route(m.id, msg.id).unwrap();
        }
        let due = |s: &Store| s.members_to_wake().unwrap().into_iter().map(|m| m.id).collect::<Vec<_>>();
        assert_eq!(due(&s), [kai.id, there.id]);
        s.close_thread(a.id, None).unwrap();
        assert!(s.check_open(a.id).is_err() && s.check_open(p.id).is_ok());
        assert_eq!(due(&s), [kai.id]);
        s.reopen_thread(a.id).unwrap();
        assert_eq!(due(&s), [kai.id, there.id]);
    }

    #[test]
    fn threads_nobody_named_yet_are_told_apart() {
        let s = Store::memory();
        let p = s.create_group("demo", "/p").unwrap();
        s.create_member(p.id, "lead", true, &MemberConfig { engine: Some("claude".into()), ..Default::default() })
            .unwrap();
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
}
