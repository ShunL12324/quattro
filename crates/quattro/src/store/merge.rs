//! One thread goes on in another (crate::work::merge): asked for, kept here until its owner has read it
//! and nobody works in it, then moved in one go with all that hangs on it.

use anyhow::{Context, Result, bail};
use rusqlite::{OptionalExtension, Row, params};
use serde_json::json;

use super::{NEXT_ID, Store, reaches};
use crate::model::{BOSS, Message, SYSTEM, now};

/// A merge asked for and not carried out to its end.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Merge {
    /// The thread that closes …
    pub thread: i64,
    /// … and the one that goes on.
    pub into: i64,
    pub by: String,
    /// The message that asks its members to write down what they know, until they did.
    pub asked: Option<i64>,
    /// How it goes on, once the owner of the one that does has read the other.
    pub ready: Option<Ready>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Ready {
    /// What the one that goes on is for from then on.
    pub goal: String,
    /// What came of the other and matters here.
    pub summary: String,
}

fn merge_row(r: &Row) -> rusqlite::Result<Merge> {
    let (goal, summary): (Option<String>, Option<String>) = (r.get("goal")?, r.get("summary")?);
    Ok(Merge {
        thread: r.get("thread")?,
        into: r.get("into_id")?,
        by: r.get("by")?,
        asked: r.get("asked")?,
        ready: goal.zip(summary).map(|(goal, summary)| Ready { goal, summary }),
    })
}

impl Store {
    /// Refuses what cannot be merged, also for another merge of one of the two: each is in one at most.
    pub fn check_merge(&self, thread: i64, into: i64) -> Result<()> {
        for id in [thread, into] {
            if self.group(id)?.project_id.is_none() {
                bail!("the Main thread cannot be merged: only its threads can");
            }
            self.check_open(id)?;
        }
        if thread == into {
            bail!("name two threads: the one that closes and the one that goes on");
        }
        if self.group(thread)?.project_id != self.group(into)?.project_id {
            bail!("both threads must be of one project");
        }
        if let Some(o) = self.merges()?.iter().find(|o| [o.thread, o.into].iter().any(|t| [thread, into].contains(t))) {
            let (a, b) = (o.thread, o.into);
            bail!(
                "#{a} is being merged into #{b} already: let that end first, or call it off with \
                 `quattro thread merge {a} {b} --stop`"
            );
        }
        self.check_waits(thread, into)
    }

    pub fn keep_merge(&self, thread: i64, into: i64, by: &str, asked: i64) -> Result<()> {
        self.conn.execute(
            "INSERT INTO merges (thread, into_id, by, asked) VALUES (?, ?, ?, ?)",
            params![thread, into, by, asked],
        )?;
        Ok(())
    }

    pub fn merges(&self) -> Result<Vec<Merge>> {
        let mut st = self.conn.prepare("SELECT * FROM merges ORDER BY thread")?;
        Ok(st.query_map([], merge_row)?.collect::<rusqlite::Result<_>>()?)
    }

    /// The merge of these two, as it stands.
    pub fn merge_of(&self, thread: i64, into: i64) -> Result<Option<Merge>> {
        Ok(self.merges()?.into_iter().find(|m| m.thread == thread && m.into == into))
    }

    /// How it goes on, said by the owner of the one that does (`None`: not said yet).
    pub fn set_ready(&self, thread: i64, ready: Option<&Ready>) -> Result<()> {
        self.conn.execute(
            "UPDATE merges SET goal = ?, summary = ? WHERE thread = ?",
            params![ready.map(|r| r.goal.trim()), ready.map(|r| r.summary.trim()), thread],
        )?;
        Ok(())
    }

    pub fn end_merge(&self, thread: i64) -> Result<()> {
        self.conn.execute("DELETE FROM merges WHERE thread = ?", [thread])?;
        Ok(())
    }

    /// Who has not ended the turn yet that `asked` woke them for, or another there (one whose engine
    /// fails is not waited for, also when it is tried again: that can be hours, and its messages go along).
    pub fn still_writing(&self, m: &Merge) -> Result<Vec<String>> {
        let mut st = self.conn.prepare(
            "SELECT p.name FROM inbox i JOIN members p ON p.id = i.member_id WHERE i.message_id = ? AND i.acked = 0
             AND p.removed = 0 AND p.status NOT IN ('error', 'stopped')",
        )?;
        let mut names: Vec<String> = st.query_map([m.asked], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
        names.extend(self.turns_in(m.thread)?);
        names.sort();
        names.dedup();
        Ok(names)
    }

    /// The owner of the one that goes on is told to read the other: once.
    pub fn merge_told(&self, thread: i64) -> Result<()> {
        self.conn.execute("UPDATE merges SET asked = NULL WHERE thread = ?", [thread])?;
        Ok(())
    }

    /// The members with a turn in a chat, also one that a daemon before this one began.
    pub fn turns_in(&self, group_id: i64) -> Result<Vec<String>> {
        let mut st = self
            .conn
            .prepare("SELECT DISTINCT member FROM runs WHERE group_id = ? AND status = 'running' ORDER BY member")?;
        Ok(st.query_map([group_id], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?)
    }

    /// Where a thread's matter goes on: itself, or the thread it was merged into.
    pub fn goes_on_in(&self, thread: i64) -> Result<i64> {
        let mut at = thread;
        // (as many steps as it takes, but never around)
        for _ in 0..100 {
            match self.group(at)?.merged_into {
                Some(next) => at = next,
                None => break,
            }
        }
        Ok(at)
    }

    /// Who waits on whom (`open`: still), without the two themselves waiting on each other.
    fn waits_beside(&self, a: i64, b: i64, open: bool) -> Result<Vec<(i64, i64)>> {
        let mut st = self.conn.prepare(
            "SELECT d.thread, d.after_id FROM thread_deps d JOIN groups g ON g.id = d.after_id
             WHERE NOT ?1 OR (NOT d.met AND g.closed_at IS NULL)",
        )?;
        let mut edges: Vec<(i64, i64)> =
            st.query_map([open], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<_>>()?;
        edges.retain(|e| *e != (a, b) && *e != (b, a));
        Ok(edges)
    }

    /// Refuses to make one of two threads that a third stands between: it would wait on itself.
    pub fn check_waits(&self, a: i64, b: i64) -> Result<()> {
        let edges = self.waits_beside(a, b, true)?;
        for (one, other) in [(a, b), (b, a)] {
            if let Some((_, third)) = edges.iter().find(|(t, after)| *t == one && reaches(&edges, *after, other)) {
                bail!(
                    "thread #{one} waits on thread #{third}, which waits on thread #{other}, so together they would wait on themselves: change \
                     that first with `quattro thread after`"
                );
            }
        }
        Ok(())
    }

    /// Moves everything of `from` into `into` and closes it (in the caller's transaction: all or
    /// nothing). Returns the open questions to the boss, as they stand in the closed thread now and where
    /// they are asked again.
    pub fn merge_threads(&self, from: i64, into: i64, ready: &Ready) -> Result<Vec<(Message, Message)>> {
        // (what waits on what can have changed since it was asked for)
        self.check_waits(from, into)?;
        self.set_goal(into, &ready.goal)?;
        self.conn.execute("UPDATE thread_work SET nudged = NULL WHERE thread = ?", [into])?;

        self.merge_people(from, into)?;
        self.conn
            .execute("UPDATE kept SET moved = 1 WHERE card IN (SELECT id FROM cards WHERE group_id = ?)", [from])?;
        self.conn.execute("UPDATE cards SET group_id = ? WHERE group_id = ?", [into, from])?;
        // (the mark of a process stays with it: a process belongs to the chat it was started in)
        self.conn.execute("UPDATE leftovers SET group_id = ? WHERE group_id = ? AND pid IS NULL", [into, from])?;
        self.merge_waits(from, into)?;

        let mut asks = vec![];
        for ask in self.open_asks(from)? {
            asks.push(self.ask_there(&ask, into)?);
        }
        // a quote of what was said there goes on here
        self.conn.execute(
            "UPDATE im_said SET group_id = ?, message_id = NULL WHERE group_id = ? AND host = 0",
            [into, from],
        )?;
        self.conn.execute("UPDATE im_channels SET focus = ? WHERE focus = ?", [into, from])?;

        self.conn.execute(
            "UPDATE groups SET closed_at = ?, result = ?, merged_into = ? WHERE id = ?",
            params![now(), ready.summary, into, from],
        )?;
        // (what waited for a try there has its messages here now)
        self.conn.execute("UPDATE members SET retry = NULL WHERE group_id = ?", [from])?;
        self.end_merge(from)?;
        Ok(asks)
    }

    /// What waits for each member there waits for the same person here.
    fn merge_people(&self, from: i64, into: i64) -> Result<()> {
        let owner = self.lead(into)?;
        for m in self.members(from)? {
            let to = self.same_person(m.id, into)?;
            if m.is_lead {
                self.hand_on_work(m.id, &m.name, owner.id)?;
            }
            self.hand_on_messages(m.id, to)?;
            // (left: only what the other has already)
            self.conn.execute("UPDATE inbox SET acked = 1 WHERE member_id = ? AND acked = 0", [m.id])?;
            self.conn
                .execute("UPDATE wakeups SET group_id = ?, member_id = ? WHERE member_id = ?", [into, to, m.id])?;
            self.conn.execute(
                "UPDATE card_nudges SET owner = ? WHERE owner = ?",
                [if m.is_lead { owner.id } else { to }, m.id],
            )?;
            self.conn.execute("UPDATE OR IGNORE pause_cut SET member = ? WHERE member = ?", [to, m.id])?;
        }
        Ok(())
    }

    /// What was not read yet and was for whoever answers for a thread, not for this person by name.
    fn hand_on_work(&self, from: i64, name: &str, to: i64) -> Result<()> {
        if from == to {
            return Ok(());
        }
        self.conn.execute(
            "UPDATE OR IGNORE inbox SET member_id = ?1, run_id = NULL
             WHERE member_id = ?2 AND acked = 0 AND run_id IS NULL AND message_id IN (
                 SELECT m.id FROM messages m WHERE m.id = inbox.message_id AND (
                     json_extract(m.meta, '$.step.kind') IN ('finished', 'problem')
                     OR (json_extract(m.meta, '$.step.kind') = 'question'
                         AND instr(m.mentions, '\"' || ?5 || '\"') = 0 AND instr(m.mentions, '\"all\"') = 0)
                     OR (m.sender = ?3 AND instr(m.mentions, '\"' || ?5 || '\"') = 0)
                     OR (m.sender = ?4 AND (m.meta ->> '$.code' LIKE 'card_%' OR m.meta ->> '$.code' LIKE 'thread_%'))))",
            params![to, from, BOSS, SYSTEM, name],
        )?;
        Ok(())
    }

    /// The row of a member's person in another thread, made if there is none.
    fn same_person(&self, member: i64, thread: i64) -> Result<i64> {
        let person: i64 =
            self.conn.query_row("SELECT COALESCE(person, id) FROM members WHERE id = ?", [member], |r| r.get(0))?;
        let there = || {
            let row = "SELECT id FROM members WHERE group_id = ? AND person = ? AND removed = 0";
            self.conn.query_row(row, [thread, person], |r| r.get(0)).optional()
        };
        if let Some(id) = there()? {
            return Ok(id);
        }
        self.place_everywhere(person)?;
        there()?.context("a member has no place in the thread that goes on")
    }

    /// Who waited on it waits on the other now, and the other on what it waited on; nobody on themselves.
    fn merge_waits(&self, from: i64, into: i64) -> Result<()> {
        let mut st =
            self.conn.prepare("SELECT thread, after_id, met FROM thread_deps WHERE ?1 IN (thread, after_id)")?;
        let old: Vec<(i64, i64, bool)> =
            st.query_map([from], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.collect::<rusqlite::Result<_>>()?;
        self.conn.execute("DELETE FROM thread_deps WHERE ? IN (thread, after_id)", [from])?;
        for (thread, after, met) in old {
            let here = |id: i64| if id == from { into } else { id };
            let (thread, after) = (here(thread), here(after));
            // (a loop here is of threads that no longer wait: see check_waits)
            if thread == after || reaches(&self.waits_beside(from, from, !met)?, after, thread) {
                continue;
            }
            self.conn.execute(
                "INSERT INTO thread_deps (thread, after_id, met) VALUES (?, ?, ?)
                 ON CONFLICT (thread, after_id) DO UPDATE SET met = met AND excluded.met",
                params![thread, after, met],
            )?;
        }
        for (this, other) in [("first", "second"), ("second", "first")] {
            self.conn.execute(
                &format!("UPDATE OR IGNORE thread_same_files SET {this} = ?1 WHERE {this} = ?2 AND {other} != ?1"),
                [into, from],
            )?;
        }
        self.conn.execute("DELETE FROM thread_same_files WHERE ? IN (first, second)", [from])?;
        Ok(())
    }

    /// An open question to the boss is asked in the thread that goes on, where it can be answered; in
    /// the closed one it stays to be read, with where it went.
    fn ask_there(&self, ask: &Message, into: i64) -> Result<(Message, Message)> {
        let came = json!({ "thread": ask.group_id, "message": ask.id }).to_string();
        self.conn.execute(
            &format!(
                "INSERT INTO messages (id, group_id, sender, text, mentions, kind, attachments, meta, created_at, ask)
                 SELECT {NEXT_ID}, ?1, sender, text, mentions, kind, attachments,
                        json_set(COALESCE(meta, '{{}}'), '$.moved_from', json(?2)), ?3, ask FROM messages WHERE id = ?4"
            ),
            params![into, came, now(), ask.id],
        )?;
        let copy = self.conn.last_insert_rowid();
        self.conn.execute("UPDATE messages SET kind = 'chat' WHERE id = ?", [ask.id])?;
        let went = json!({ "thread": into, "message": copy });
        let old = self.set_message_meta(ask.group_id, ask.id, "moved_to", Some(went))?;
        for table in ["im_said", "im_outbox"] {
            self.conn.execute(
                &format!("UPDATE {table} SET group_id = ?, message_id = ? WHERE group_id = ? AND message_id = ?"),
                [into, copy, ask.group_id, ask.id],
            )?;
        }
        Ok((old, self.message(into, copy)?))
    }

    /// A message a member of this chat was sent: said here, or in a thread that goes on here.
    pub fn said_to(&self, chat: i64, id: i64) -> Result<Message> {
        let of: Option<i64> =
            self.conn.query_row("SELECT group_id FROM messages WHERE id = ?", [id], |r| r.get(0)).optional()?;
        let from = of.filter(|g| self.goes_on_in(*g).is_ok_and(|to| to == chat));
        self.message(from.unwrap_or(chat), id)
    }

    /// The merge that waits for a turn to end, and in which this thread is to close or to go on.
    pub fn merging(&self, thread: i64) -> Result<Option<Merge>> {
        Ok(self.merges()?.into_iter().find(|m| m.ready.is_some() && (m.thread == thread || m.into == thread)))
    }
}
