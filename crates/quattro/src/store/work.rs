//! Threads that are tasks (a project's switch, `Group::thread_tasks`): what a thread is for, who
//! answers for it, how it stands and which threads it waits on; and the messages held back because
//! they are only a sentence, not a change of the work. Tables and columns of their own, added to an
//! older database: an earlier version opens it and shows threads and cards as it knows them.

use anyhow::{Result, bail};
use rusqlite::{OptionalExtension, params};
use serde_json::json;

use super::{Store, reaches};
use crate::model::{BOSS, CardOpen, Group, Message, Note, Steps, ThreadWork, now};

/// (`inbox.not_before`: epoch ms until which a message alone does not wake its member)
pub(super) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS thread_work (
    thread INTEGER PRIMARY KEY REFERENCES groups(id) ON DELETE CASCADE,
    goal TEXT NOT NULL DEFAULT '',
    note TEXT,
    state TEXT NOT NULL DEFAULT '',
    since TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS thread_deps (
    thread INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    after_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    PRIMARY KEY (thread, after_id)
);";

pub(super) const COLUMNS: &[(&str, &str, &str)] = &[
    ("groups", "thread_tasks", "INTEGER NOT NULL DEFAULT 0"),
    ("cards", "open", "TEXT"),
    ("inbox", "not_before", "INTEGER"),
];

impl Store {
    pub fn set_thread_tasks(&self, project: i64, on: bool) -> Result<Group> {
        if self.group(project)?.project.is_some() {
            bail!("a thread follows its project; switch it there");
        }
        self.conn.execute("UPDATE groups SET thread_tasks = ? WHERE id = ?", params![on, project])?;
        if !on {
            // nothing stays held back by a rule that no longer holds
            self.conn.execute(
                "UPDATE inbox SET not_before = NULL WHERE acked = 0 AND message_id IN
                 (SELECT id FROM messages WHERE group_id IN (SELECT id FROM groups WHERE id = ?1 OR project = ?1))",
                [project],
            )?;
        }
        self.group(project)
    }

    fn begin_work(&self, thread: i64) -> Result<()> {
        self.conn.execute("INSERT OR IGNORE INTO thread_work (thread) VALUES (?)", [thread])?;
        Ok(())
    }

    pub fn set_goal(&self, thread: i64, goal: &str) -> Result<()> {
        self.begin_work(thread)?;
        self.conn.execute("UPDATE thread_work SET goal = ? WHERE thread = ?", params![goal.trim(), thread])?;
        Ok(())
    }

    pub fn set_note(&self, thread: i64, note: &Note) -> Result<()> {
        self.begin_work(thread)?;
        self.conn.execute(
            "UPDATE thread_work SET note = ? WHERE thread = ?",
            params![serde_json::to_string(note)?, thread],
        )?;
        Ok(())
    }

    /// The threads it waits on from now on (all of them), in the same project and without a loop.
    pub fn set_after(&self, thread: i64, after: &[i64]) -> Result<()> {
        let project = self.group(thread)?.project;
        let mut st = self.conn.prepare("SELECT thread, after_id FROM thread_deps WHERE thread != ?")?;
        let edges: Vec<(i64, i64)> =
            st.query_map([thread], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<_>>()?;
        for &a in after {
            let other = self.group(a)?;
            if other.project.is_none() || other.project != project {
                bail!("{} is not a thread of this project", other.name);
            }
            if a == thread || reaches(&edges, a, thread) {
                bail!("thread {thread} cannot wait on thread {a}: that one waits on it");
            }
        }
        let tx = self.conn.unchecked_transaction()?;
        tx.execute("DELETE FROM thread_deps WHERE thread = ?", [thread])?;
        for a in after {
            tx.execute("INSERT OR IGNORE INTO thread_deps (thread, after_id) VALUES (?, ?)", [thread, *a])?;
        }
        tx.commit()?;
        Ok(())
    }

    fn after(&self, thread: i64) -> Result<Vec<(i64, bool)>> {
        let mut st = self.conn.prepare(
            "SELECT d.after_id, g.closed_at IS NULL FROM thread_deps d JOIN groups g ON g.id = d.after_id
             WHERE d.thread = ? ORDER BY d.after_id",
        )?;
        Ok(st.query_map([thread], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<_>>()?)
    }

    /// The open threads that waited on this one, now closed, and wait on nothing any more.
    pub fn freed_by(&self, closed: i64) -> Result<Vec<Group>> {
        let mut st = self.conn.prepare("SELECT thread FROM thread_deps WHERE after_id = ? ORDER BY thread")?;
        let waiting: Vec<i64> = st.query_map([closed], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
        let mut free = vec![];
        for id in waiting {
            let g = self.group(id)?;
            if g.closed_at.is_none() && self.after(id)?.iter().all(|(_, open)| !open) {
                free.push(g);
            }
        }
        Ok(free)
    }

    /// Makes one of a thread's members the one who answers for it.
    pub fn set_owner(&self, thread: i64, member: i64) -> Result<()> {
        if self.group(thread)?.project.is_none() {
            bail!("the main chat keeps the project's lead");
        }
        let tx = self.conn.unchecked_transaction()?;
        tx.execute("UPDATE members SET is_lead = 0 WHERE group_id = ?", [thread])?;
        let set = tx.execute(
            "UPDATE members SET is_lead = 1 WHERE group_id = ? AND id = ? AND removed = 0",
            params![thread, member],
        )?;
        if set != 1 {
            bail!("that member is not in this thread");
        }
        tx.commit()?;
        Ok(())
    }

    /// How a thread stands ([`ThreadWork`]); `None` where threads are not tasks. Its state is
    /// worked out here and nowhere else; `since` is kept, so it outlives a restart.
    pub fn work(&self, g: &Group) -> Result<Option<ThreadWork>> {
        if g.project.is_none() || !g.thread_tasks {
            return Ok(None);
        }
        type Kept = (String, Option<String>, String, String);
        let kept: Option<Kept> = self
            .conn
            .query_row("SELECT goal, note, state, since FROM thread_work WHERE thread = ?", [g.id], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
            })
            .optional()?;
        let (goal, note, old, since) = kept.unwrap_or_default();
        let members = self.members(g.id)?;
        let after = self.after(g.id)?;
        let waiting_on: Vec<i64> = after.iter().filter(|(_, open)| *open).map(|(id, _)| *id).collect();
        // (one that failed or was stopped waits for the boss or a new message, not for its turn)
        let due = |id: i64| {
            self.conn
                .prepare_cached(
                    "SELECT 1 FROM inbox WHERE member_id = ? AND acked = 0 AND run_id IS NULL
                     AND COALESCE(not_before, 0) <= ?",
                )?
                .exists([id, chrono::Utc::now().timestamp_millis()])
        };
        let mut working = false;
        for m in &members {
            working = working || m.status == "working" || (m.status == "idle" && due(m.id)?);
        }
        let awaited = |m: &crate::model::Member| {
            m.waiting.as_ref().is_some_and(|w| matches!(w.kind.as_str(), "wakeup" | "process" | "memory" | "place"))
        };
        let state = match () {
            _ if g.closed_at.is_some() => "done",
            _ if self.boss_waiting(g.id)? > 0 => "asks",
            _ if working => "working",
            _ if !waiting_on.is_empty() || members.iter().any(awaited) => "waits",
            _ => "idle",
        };
        let since = if old == state { since } else { now() };
        if old != state {
            self.begin_work(g.id)?;
            self.conn
                .execute("UPDATE thread_work SET state = ?, since = ? WHERE thread = ?", params![state, since, g.id])?;
        }
        let steps = self.conn.query_row(
            "SELECT COALESCE(SUM(status = 'done'), 0), COUNT(*) FROM cards c WHERE group_id = ?
             AND NOT EXISTS (SELECT 1 FROM cards k WHERE k.parent = c.id)",
            [g.id],
            |r| Ok(Steps { done: r.get(0)?, total: r.get(1)? }),
        )?;
        Ok(Some(ThreadWork {
            goal,
            owner: members.iter().find(|m| m.is_lead).map(|m| m.name.clone()).unwrap_or_default(),
            state: state.into(),
            since,
            note: note.and_then(|n| serde_json::from_str(&n).ok()),
            steps,
            after: after.into_iter().map(|(id, _)| id).collect(),
            waiting_on,
        }))
    }

    /// What a member is told of the work when woken: the thread's own; in the main chat, its lead:
    /// every open thread's.
    pub fn work_told(&self, g: &Group, lead: bool) -> Result<Vec<(i64, String, ThreadWork)>> {
        let threads = match g.project {
            _ if !g.thread_tasks => vec![],
            Some(_) => vec![g.clone()],
            None if lead => self.threads(g.id)?,
            None => vec![],
        };
        let mut out = vec![];
        for t in threads.into_iter().filter(|t| t.closed_at.is_none()) {
            if let Some(w) = self.work(&t)? {
                out.push((t.id, t.title.unwrap_or_default(), w));
            }
        }
        Ok(out)
    }

    // ------------------------------------------------------------ steps

    /// What is open on a step from now on; `None`: nothing.
    pub fn set_card_open(&self, group_id: i64, card: i64, open: Option<&CardOpen>) -> Result<()> {
        let open = open.map(serde_json::to_string).transpose()?;
        self.conn.execute(
            "UPDATE cards SET open = ?, updated_at = ? WHERE id = ? AND group_id = ?",
            params![open, now(), card, group_id],
        )?;
        Ok(())
    }

    /// Refuses cards that cannot leave their chat alone: one that waits on a card staying there, or
    /// that such a card waits on (nobody would hear when it is done), a part of another, and one
    /// whose assignee is at work on it.
    pub fn check_movable(&self, from: i64, cards: &[i64]) -> Result<()> {
        let all = self.cards_light(from)?;
        let goes = |id: i64| {
            cards.contains(&id) || all.iter().any(|c| c.id == id && c.parent.is_some_and(|p| cards.contains(&p)))
        };
        let mut linked = std::collections::BTreeSet::new();
        for c in &all {
            linked.extend(
                c.waiting_on.iter().filter(|w| goes(**w) != goes(c.id)).map(|w| if goes(c.id) { *w } else { c.id }),
            );
            linked.extend(c.parent.filter(|p| goes(c.id) && !goes(*p)));
        }
        if !linked.is_empty() {
            let list: Vec<String> = linked.iter().map(|c| format!("#card-{c}")).collect();
            bail!("these belong together with {}: take them along too, or unlink them first", list.join(", "));
        }
        let working: Vec<_> = self.members(from)?.into_iter().filter(|m| m.status == "working").collect();
        for c in all.iter().filter(|c| goes(c.id) && c.status == "doing") {
            if let Some(m) = working.iter().find(|m| c.assignee.as_ref() == Some(&m.name)) {
                bail!("{} is at work on #card-{} right now: take it along when that turn is over", m.name, c.id);
            }
        }
        Ok(())
    }

    /// Moves a chat's cards, with their subtasks, to another of the project: they become its steps.
    pub fn move_cards(&self, from: i64, cards: &[i64], to: i64) -> Result<()> {
        let tx = self.conn.unchecked_transaction()?;
        for id in cards {
            let own = "UPDATE cards SET group_id = ?1, parent = NULL WHERE id = ?2 AND group_id = ?3";
            if tx.execute(own, params![to, id, from])? != 1 {
                bail!("no card #{id} in this chat");
            }
            tx.execute("UPDATE cards SET group_id = ?1 WHERE parent = ?2 AND group_id = ?3", params![to, id, from])?;
        }
        tx.commit()?;
        Ok(())
    }

    // ------------------------------------------------------------ messages

    /// Routes a message that only says something: it wakes its member by itself not before `until`
    /// (epoch ms), and comes along with whatever wakes it sooner.
    pub fn route_held(&self, member_id: i64, message_id: i64, until: i64) -> Result<()> {
        self.conn.execute(
            "INSERT OR IGNORE INTO inbox (member_id, message_id, not_before) VALUES (?, ?, ?)",
            params![member_id, message_id, until],
        )?;
        Ok(())
    }

    /// The same for a message its member may have read already: it counts once more. `false`: a
    /// turn that runs now has taken it, and would be done with it at its end.
    pub fn route_again(&self, member_id: i64, message_id: i64, until: i64) -> Result<bool> {
        let read = "DELETE FROM inbox WHERE member_id = ? AND message_id = ? AND acked = 1";
        self.conn.execute(read, [member_id, message_id])?;
        self.route_held(member_id, message_id, until)?;
        let taken = "SELECT 1 FROM inbox WHERE member_id = ? AND message_id = ? AND run_id IS NOT NULL";
        Ok(!self.conn.prepare(taken)?.exists([member_id, message_id])?)
    }

    /// What one member has not read yet goes to another, in the same chat.
    pub fn hand_on_messages(&self, from: i64, to: i64) -> Result<()> {
        self.conn.execute(
            "UPDATE OR IGNORE inbox SET member_id = ?, run_id = NULL WHERE member_id = ? AND acked = 0",
            [to, from],
        )?;
        Ok(())
    }

    /// Sets (`Some`) or takes away one value of a message's `meta`.
    pub fn set_message_meta(
        &self,
        group_id: i64,
        id: i64,
        key: &str,
        value: Option<serde_json::Value>,
    ) -> Result<Message> {
        let mut meta = self.message(group_id, id)?.meta.unwrap_or_else(|| json!({}));
        match (value, meta.as_object_mut()) {
            (Some(v), _) => meta[key] = v,
            (None, Some(o)) => drop(o.remove(key)),
            (None, None) => {}
        }
        let meta = Some(meta).filter(|m| m.as_object().is_none_or(|o| !o.is_empty())).map(|m| m.to_string());
        self.conn.execute("UPDATE messages SET meta = ? WHERE id = ?", params![meta, id])?;
        self.message(group_id, id)
    }

    /// Nobody is woken any more by a message no turn has taken yet.
    pub fn unroute(&self, message_id: i64) -> Result<()> {
        self.conn.execute("DELETE FROM inbox WHERE message_id = ? AND acked = 0 AND run_id IS NULL", [message_id])?;
        Ok(())
    }

    /// The members whose running turn took the message.
    pub fn taken_by(&self, message_id: i64) -> Result<Vec<String>> {
        let mut st = self.conn.prepare(
            "SELECT m.name FROM inbox i JOIN members m ON m.id = i.member_id
             WHERE i.message_id = ? AND i.acked = 0 AND i.run_id IS NOT NULL",
        )?;
        Ok(st.query_map([message_id], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?)
    }

    /// Whether the boss said nothing in a chat but this message.
    pub fn boss_said_only(&self, group_id: i64, message_id: i64) -> Result<bool> {
        let other = "SELECT 1 FROM messages WHERE group_id = ? AND sender = ? AND id != ?";
        Ok(!self.conn.prepare(other)?.exists(params![group_id, BOSS, message_id])?)
    }
}
