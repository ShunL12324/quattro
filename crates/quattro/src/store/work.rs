//! A thread is one matter and holds the tasks (cards) for it: what it is for, who
//! answers for it, how it stands and which threads it waits on; and the messages held back because
//! they are only a sentence, not a change of the work. Tables and columns of their own, added to an
//! older database: an earlier version opens it and shows threads and cards as it knows them.

use anyhow::{Result, bail};
use rusqlite::{OptionalExtension, params};
use serde_json::json;

use super::{Store, reaches};
use crate::model::{
    BOSS, CardOpen, CardResult, ContextUse, Group, Message, Note, Steps, ThreadState, ThreadWork, ToBoss, now,
};
use crate::tasks::CardStatus;
use crate::wakeups::Kind;
use crate::work::desk::{Kept, Taken};

/// A merged task's checkout, still to be removed.
#[derive(Debug, Clone)]
pub struct MergedFolder {
    pub card: i64,
    /// The primary checkout.
    pub repo: String,
    pub branch: String,
    /// What was merged. With anything newer on the branch, the folder stays.
    pub tip: String,
}

impl Store {
    fn begin_work(&self, thread: i64) -> Result<()> {
        self.conn.execute("INSERT OR IGNORE INTO thread_work (thread) VALUES (?)", [thread])?;
        Ok(())
    }

    pub fn set_goal(&self, thread: i64, goal: &str) -> Result<()> {
        self.begin_work(thread)?;
        // (a result was for the goal it had)
        self.conn.execute(
            "UPDATE thread_work SET reached = CASE WHEN goal = ?1 THEN reached END, goal = ?1 WHERE thread = ?2",
            params![goal.trim(), thread],
        )?;
        Ok(())
    }

    /// The owner stated what came of the thread; `None`: that counts no more.
    pub fn set_reached(&self, thread: i64, result: Option<&CardResult>) -> Result<()> {
        self.begin_work(thread)?;
        let result = result.map(serde_json::to_string).transpose()?;
        self.conn.execute("UPDATE thread_work SET reached = ? WHERE thread = ?", params![result, thread])?;
        Ok(())
    }

    /// The result stated last, also when the work went on after it.
    pub(super) fn last_stated(&self, thread: i64) -> Result<Option<CardResult>> {
        let kept: Option<Option<String>> = self
            .conn
            .query_row("SELECT reached FROM thread_work WHERE thread = ?", [thread], |r| r.get(0))
            .optional()?;
        Ok(kept.flatten().and_then(|r| serde_json::from_str(&r).ok()))
    }

    /// The result stated, while it holds: no task is open or was after it. A word of the boss's alone ("thanks")
    /// leaves it, unless the owner went down over it: then nobody answers them.
    fn reached(&self, thread: i64) -> Result<Option<CardResult>> {
        let Some(result) = self.last_stated(thread)? else { return Ok(None) };
        // (a finished task's `since` is when it was finished)
        let worked = self
            .conn
            .prepare_cached(
                "SELECT 1 FROM cards WHERE group_id = ? AND (status != 'done' OR julianday(since) > julianday(?))",
            )?
            .exists(params![thread, result.at])?;
        let down = "SELECT 1 FROM members WHERE group_id = ? AND is_lead = 1 AND removed = 0
                    AND (status = 'stopped' OR (status = 'error' AND json_extract(retry, '$.at') IS NULL))";
        let holds = !worked
            && (!self.conn.prepare_cached(down)?.exists([thread])? || self.nothing_new(thread, result.message)?);
        Ok(holds.then_some(result))
    }

    /// A closed thread is opened again: what it was closed with is its result, also when nobody stated it before.
    pub(super) fn keep_result(&self, g: &Group) -> Result<()> {
        let (Some(at), Some(text)) = (&g.closed_at, &g.result) else { return Ok(()) };
        if self.last_stated(g.id)?.is_some_and(|r| r.text == *text) {
            return Ok(());
        }
        let last = "SELECT COALESCE(MAX(id), 0) FROM messages WHERE group_id = ?";
        let message = self.conn.query_row(last, [g.id], |r| r.get(0))?;
        let by = self.lead(g.id)?.name;
        self.set_reached(g.id, Some(&CardResult { text: text.clone(), message, by, at: at.clone(), group_id: None }))
    }

    pub fn set_note(&self, thread: i64, note: &Note) -> Result<()> {
        self.begin_work(thread)?;
        self.conn.execute(
            "UPDATE thread_work SET note = ? WHERE thread = ?",
            params![serde_json::to_string(note)?, thread],
        )?;
        Ok(())
    }

    /// A rejected update must leave the goal, dependencies and owner as they were.
    pub fn set_work(&self, thread: i64, goal: Option<&str>, after: Option<&[i64]>, owner: Option<i64>) -> Result<()> {
        self.atomic(|| {
            if self.group(thread)?.project_id.is_none() {
                bail!("only a thread has a goal and an owner of its own: this is the Main thread");
            }
            if let Some(goal) = goal {
                self.set_goal(thread, goal)?;
            }
            if let Some(after) = after {
                self.set_after(thread, after)?;
            }
            if let Some(member) = owner {
                self.set_owner(thread, member)?;
            }
            Ok(())
        })
    }

    /// The threads it waits on from now on (all of them), in the same project and without a loop.
    fn set_after(&self, thread: i64, after: &[i64]) -> Result<()> {
        let project_id = self.group(thread)?.project_id;
        let mut st = self.conn.prepare("SELECT thread, after_id FROM thread_deps WHERE thread != ?")?;
        let edges: Vec<(i64, i64)> =
            st.query_map([thread], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<_>>()?;
        // (one that was merged is done when the one it goes on in is)
        let after = after.iter().map(|a| self.goes_on_in(*a)).collect::<Result<Vec<_>>>()?;
        for &a in &after {
            let other = self.group(a)?;
            if other.project_id.is_none() || other.project_id != project_id {
                bail!("{} is not a thread of this project", other.name);
            }
            if a == thread || reaches(&edges, a, thread) {
                bail!("thread {thread} cannot wait on thread {a}: that one waits on it");
            }
        }
        let mut st = self.conn.prepare("SELECT after_id FROM thread_deps WHERE thread = ? AND met")?;
        let met: Vec<i64> = st.query_map([thread], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
        self.conn.execute("DELETE FROM thread_deps WHERE thread = ?", [thread])?;
        for a in &after {
            let met = met.contains(a) || self.reached(*a)?.is_some();
            self.conn.execute(
                "INSERT OR IGNORE INTO thread_deps (thread, after_id, met) VALUES (?, ?, ?)",
                params![thread, a, met],
            )?;
        }
        Ok(())
    }

    fn after(&self, thread: i64) -> Result<Vec<(i64, bool)>> {
        let mut st = self.conn.prepare(
            "SELECT d.after_id, g.closed_at IS NULL AND NOT d.met FROM thread_deps d JOIN groups g ON g.id = d.after_id
             WHERE d.thread = ? ORDER BY d.after_id",
        )?;
        Ok(st.query_map([thread], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<_>>()?)
    }

    /// The threads that wait on this one, closed or not, and were not told of a result of it yet.
    pub fn waiters(&self, thread: i64) -> Result<Vec<i64>> {
        let mut st =
            self.conn.prepare("SELECT thread FROM thread_deps WHERE after_id = ? AND NOT met ORDER BY thread")?;
        Ok(st.query_map([thread], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?)
    }

    /// This thread's result is stated: those that wait on it now do so no more, even if it goes on.
    pub fn meet(&self, thread: i64) -> Result<()> {
        self.conn.execute("UPDATE thread_deps SET met = 1 WHERE after_id = ?", [thread])?;
        Ok(())
    }

    /// Of threads that waited on one now done or gone: the open ones that wait on nothing any more.
    pub fn freed(&self, waiting: Vec<i64>) -> Result<Vec<Group>> {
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
    pub(super) fn set_owner(&self, thread: i64, member: i64) -> Result<()> {
        self.conn.execute("UPDATE members SET is_lead = 0 WHERE group_id = ?", [thread])?;
        let set = self.conn.execute(
            "UPDATE members SET is_lead = 1 WHERE group_id = ? AND id = ? AND removed = 0",
            params![thread, member],
        )?;
        if set != 1 {
            bail!("that member is not in this thread");
        }
        Ok(())
    }

    /// How a thread stands ([`ThreadWork`]); `None` for a project's Headquarters. Its state is
    /// worked out here and nowhere else; `since` is kept, so it outlives a restart.
    pub fn work(&self, g: &Group) -> Result<Option<ThreadWork>> {
        if g.project_id.is_none() {
            return Ok(None);
        }
        type Kept = (String, Option<String>, String, String, Option<i64>);
        let kept: Option<Kept> = self
            .conn
            .query_row("SELECT goal, note, state, since, nudged FROM thread_work WHERE thread = ?", [g.id], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
            })
            .optional()?;
        let (goal, note, old, since, nudged) = kept.unwrap_or_default();
        let old = ThreadState::from(old);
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
        // (not a program left running: its end wakes nobody)
        let awaited = |m: &crate::model::Member| {
            m.retry.is_some()
                || m.waiting.as_ref().is_some_and(|w| matches!(w.kind.as_str(), "wakeup" | "memory" | "place"))
        };
        // (what a watch here sees wakes somebody, however long it takes)
        let watched = self.wakeups(g.id)?.iter().any(|w| w.kind() == Kind::Watch);
        let owner = members.iter().find(|m| m.is_lead);
        let reached = if g.closed_at.is_none() { self.reached(g.id)? } else { None };
        // it has a goal and no result, and its owner went down or was told so already
        let stands = || -> Result<bool> {
            let down = owner.is_some_and(|m| matches!(m.status.as_str(), "error" | "stopped"));
            Ok(!goal.is_empty()
                && reached.is_none()
                && (down || nudged.map_or(Ok(false), |n| self.nothing_new(g.id, n))?))
        };
        let state = match () {
            () if g.closed_at.is_some() => ThreadState::Done,
            () if self.boss_waiting(g.id)? > 0 => ThreadState::Asks,
            () if working => ThreadState::Working,
            () if !waiting_on.is_empty() || watched || members.iter().any(awaited) => ThreadState::Waits,
            () if stands()? => ThreadState::Stopped,
            () => ThreadState::Idle,
        };
        let rests = matches!(state, ThreadState::Stopped | ThreadState::Idle);
        let result = reached.as_ref().map(|r| r.message);
        let to_boss = if rests { self.unanswered(g.id, result)? } else { None };
        let blocked = if rests { self.blocked(g.id)? } else { None };
        let since = if old == state { since } else { now() };
        if old != state {
            self.begin_work(g.id)?;
            self.conn.execute(
                "UPDATE thread_work SET state = ?, since = ? WHERE thread = ?",
                params![state.as_str(), since, g.id],
            )?;
        }
        let steps = self.conn.query_row(
            "SELECT COALESCE(SUM(status = 'done'), 0), COUNT(*) FROM cards c WHERE group_id = ?
             AND NOT (status = 'done' AND (dropped IS NOT NULL OR archived IS NOT NULL))
             AND NOT EXISTS (SELECT 1 FROM cards k WHERE k.parent = c.id)",
            [g.id],
            |r| Ok(Steps { done: r.get(0)?, total: r.get(1)? }),
        )?;
        let mut held = self.conn.prepare_cached(
            "SELECT DISTINCT assignee FROM cards c WHERE group_id = ? AND status != 'done' AND assignee IS NOT NULL
             AND COALESCE(json_extract(open, '$.kind'), '') != 'finished'
             AND NOT EXISTS (SELECT 1 FROM cards k WHERE k.parent = c.id)
             AND NOT EXISTS (SELECT 1 FROM card_deps d JOIN cards a ON a.id = d.after_id
                             WHERE d.card_id = c.id AND a.status != 'done')
             ORDER BY assignee",
        )?;
        let holders = held.query_map([g.id], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
        Ok(Some(ThreadWork {
            outcome: crate::tasks::checkpoints::of_goal(&goal),
            goal,
            owner: owner.map(|m| m.name.clone()).unwrap_or_default(),
            state,
            since,
            note: note.and_then(|n| serde_json::from_str(&n).ok()),
            steps,
            holders,
            after: after.into_iter().map(|(id, _)| id).collect(),
            waiting_on,
            to_boss,
            blocked,
            reached,
        }))
    }

    /// A member's latest message that names the boss, or states the thread's `result`, unless the boss
    /// wrote in the thread after it.
    fn unanswered(&self, thread: i64, result: Option<i64>) -> Result<Option<ToBoss>> {
        let last = "SELECT id, sender, text FROM messages m WHERE group_id = ?1 AND kind = 'chat'
                    AND (instr(mentions, '\"boss\"') > 0 OR id = ?3)
                    AND EXISTS (SELECT 1 FROM members WHERE group_id = ?1 AND name = m.sender)
                    AND NOT EXISTS (SELECT 1 FROM messages b WHERE b.group_id = ?1 AND b.sender = ?2 AND b.id > m.id)
                    ORDER BY id DESC LIMIT 1";
        let row = |r: &rusqlite::Row| {
            let text: String = r.get(2)?;
            Ok(ToBoss { message: r.get(0)?, who: r.get(1)?, text: text.chars().take(200).collect() })
        };
        Ok(self.conn.prepare_cached(last)?.query_row(params![thread, BOSS, result], row).optional()?)
    }

    /// What holds up the thread's blocked task, of several the one changed last.
    fn blocked(&self, thread: i64) -> Result<Option<String>> {
        let last =
            "SELECT CASE json_extract(open, '$.kind') WHEN 'problem' THEN json_extract(open, '$.text') END, title
                    FROM cards WHERE group_id = ? AND status != 'done'
                    AND (json_extract(open, '$.kind') = 'problem' OR instr(flags, 'blocked') > 0)
                    ORDER BY updated_at DESC, id DESC LIMIT 1";
        let says = |r: &rusqlite::Row| {
            let text: Option<String> = r.get(0)?;
            text.filter(|t| !t.is_empty()).map_or_else(|| r.get(1), Ok)
        };
        Ok(self.conn.prepare_cached(last)?.query_row([thread], says).optional()?)
    }

    /// Whether nothing happened in a thread after a message that gives its owner a reason to go on:
    /// no word of the boss's, no change of the work by somebody else.
    fn nothing_new(&self, thread: i64, after: i64) -> Result<bool> {
        let new = "SELECT 1 FROM messages WHERE group_id = ?1 AND id > ?2 AND (sender = ?3
                   OR (json_extract(meta, '$.step.kind') != 'note' AND sender !=
                       (SELECT name FROM members WHERE group_id = ?1 AND is_lead = 1 AND removed = 0)))";
        Ok(!self.conn.prepare(new)?.exists(params![thread, after, BOSS])?)
    }

    /// The threads with a goal and no result that have been at rest since before `than` and whose
    /// owner was not told yet.
    pub fn at_rest(&self, than: chrono::DateTime<chrono::Utc>) -> Result<Vec<(Group, ThreadWork)>> {
        let mut st = self.conn.prepare(&format!(
            "SELECT w.thread FROM thread_work w JOIN groups g ON g.id = w.thread
             WHERE w.state = '{}' AND w.goal != '' AND g.id NOT IN ({} UNION {}) ORDER BY w.thread",
            ThreadState::Idle,
            super::threads::ASLEEP,
            super::threads::LEAVING
        ))?;
        let ids: Vec<i64> = st.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
        let mut out = vec![];
        for id in ids {
            let g = self.group(id)?;
            let Some(w) = self.work(&g)? else { continue };
            let since = chrono::DateTime::parse_from_rfc3339(&w.since);
            if w.state == ThreadState::Idle && w.reached.is_none() && since.is_ok_and(|s| s < than) {
                let owner = self.lead(id)?;
                if owner.waiting.is_some()
                    || self
                        .conn
                        .prepare_cached(
                            "SELECT 1 FROM cards c LEFT JOIN card_nudges n ON n.card = c.id AND n.owner = ?3
                         AND n.revision = c.updated_at WHERE c.group_id = ?1 AND c.status != 'done'
                         AND (n.notice IS NOT NULL OR (c.assignee = ?2 AND (c.flags != ''
                             OR json_extract(c.open, '$.kind') IN ('question', 'problem', 'finished')))) LIMIT 1",
                        )?
                        .exists(params![id, owner.name, owner.id])?
                {
                    continue;
                }
                out.push((g, w));
            }
        }
        Ok(out)
    }

    /// A merged task whose folder was still in use (crate::merge::tidy).
    pub fn keep_merged_folder(&self, f: &MergedFolder) -> Result<()> {
        self.conn.execute(
            "INSERT OR REPLACE INTO merged_folders (card, repo, branch, tip) VALUES (?, ?, ?, ?)",
            params![f.card, f.repo, f.branch, f.tip],
        )?;
        Ok(())
    }

    pub fn merged_folders(&self) -> Result<Vec<MergedFolder>> {
        let mut st = self.conn.prepare("SELECT card, repo, branch, tip FROM merged_folders ORDER BY card")?;
        let rows = st.query_map([], |r| {
            Ok(MergedFolder { card: r.get(0)?, repo: r.get(1)?, branch: r.get(2)?, tip: r.get(3)? })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn forget_merged_folder(&self, card: i64) -> Result<()> {
        self.conn.execute("DELETE FROM merged_folders WHERE card = ?", [card])?;
        Ok(())
    }

    /// Whether the card stands at done, whatever its chat.
    pub fn is_done(&self, card: i64) -> Result<bool> {
        Ok(self.conn.prepare("SELECT 1 FROM cards WHERE id = ? AND status = 'done'")?.exists([card])?)
    }

    /// Whether the card was closed (or changed since) within the last day.
    pub fn done_today(&self, card: i64) -> Result<bool> {
        let sql =
            "SELECT 1 FROM cards WHERE id = ? AND status = 'done' AND julianday(updated_at) > julianday('now') - 1";
        Ok(self.conn.prepare(sql)?.exists([card])?)
    }

    /// The owner was told that the thread stands still (`true`), or that counts no more.
    pub fn set_nudged(&self, thread: i64, told: bool) -> Result<()> {
        self.conn.execute(
            "UPDATE thread_work SET nudged = CASE WHEN ?2 THEN (SELECT MAX(id) FROM messages WHERE group_id = ?1) END
             WHERE thread = ?1",
            params![thread, told],
        )?;
        Ok(())
    }

    /// Notes that two threads were told that they change the same files; `false`: they were before.
    pub fn told_same_files(&self, first: i64, second: i64) -> Result<bool> {
        let add = "INSERT OR IGNORE INTO thread_same_files (first, second) VALUES (?, ?)";
        Ok(self.conn.execute(add, [first, second])? == 1)
    }

    /// What a member is told of the work when woken: the thread's own; in the main chat, its lead:
    /// every open thread's.
    pub fn work_told(&self, g: &Group, lead: bool) -> Result<Vec<(i64, String, ThreadWork)>> {
        let threads = match g.project_id {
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

    /// The threads opened in the same turn as this one, open or closed, each as a member is told of
    /// it: they come from one request, and their owners do not see each other. Two that began at
    /// different messages of the boss's do not belong together.
    pub fn opened_with(&self, g: &Group) -> Result<Vec<String>> {
        if g.project_id.is_none() {
            return Ok(vec![]);
        }
        let mut st = self.conn.prepare(
            "SELECT DISTINCT s.id FROM groups t
             JOIN members l ON l.group_id = json_extract(t.origin, '$.thread') AND l.is_lead = 1
             JOIN runs r ON r.member_id = l.id
             JOIN groups s ON s.project = t.project AND s.id != t.id
                  AND json_extract(s.origin, '$.thread') = l.group_id
             WHERE t.id = ?
               AND julianday(t.created_at) BETWEEN julianday(r.started_at) AND julianday(COALESCE(r.ended_at, '9999-01-01'))
               AND julianday(s.created_at) BETWEEN julianday(r.started_at) AND julianday(COALESCE(r.ended_at, '9999-01-01'))
               AND COALESCE(json_extract(s.origin, '$.message') = json_extract(t.origin, '$.message'), 1)
             ORDER BY s.id",
        )?;
        let ids: Vec<i64> = st.query_map([g.id], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
        let mut told = vec![];
        for id in ids {
            let t = self.group(id)?;
            if let Some(w) = self.work(&t)? {
                told.push(crate::work::prompts::format_beside(&t, &w));
            }
        }
        Ok(told)
    }

    // ------------------------------------------------------------ Headquarters (crate::work::desk)

    pub fn desk(&self, member: i64) -> Result<Option<Kept>> {
        Ok(self
            .conn
            .query_row("SELECT asked, times, since, session, engine FROM front_desk WHERE member = ?", [member], |r| {
                Ok(Kept { asked: r.get(0)?, times: r.get(1)?, since: r.get(2)?, session: r.get(3)?, engine: r.get(4)? })
            })
            .optional()?)
    }

    pub fn set_desk(&self, member: i64, kept: Option<&Kept>) -> Result<()> {
        self.conn.execute("DELETE FROM front_desk WHERE member = ?", [member])?;
        if let Some(k) = kept {
            self.conn.execute(
                "INSERT INTO front_desk (member, asked, times, since, session, engine) VALUES (?, ?, ?, ?, ?, ?)",
                params![member, k.asked, k.times, k.since, k.session, k.engine],
            )?;
        }
        Ok(())
    }

    /// Whether a turn that ended well took the message, and whether that was the member's last one.
    pub fn has_read(&self, member: i64, message: i64) -> Result<Option<Taken>> {
        let read = "SELECT run_id IS (SELECT MAX(id) FROM runs WHERE member_id = ?1) FROM inbox
                    WHERE member_id = ?1 AND message_id = ?2 AND acked = 1";
        let last: Option<bool> = self.conn.query_row(read, [member, message], |r| r.get(0)).optional()?;
        Ok(last.map(|last| if last { Taken::LastTurn } else { Taken::Before }))
    }

    /// How many tokens a member's conversation held at the end of its last turn, and when that was;
    /// `None` when its engine did not say, or that turn did not end well.
    pub fn last_context(&self, member: i64) -> Result<Option<(i64, String)>> {
        let last =
            "SELECT IIF(status = 'ok', context, NULL), ended_at FROM runs WHERE member_id = ? ORDER BY id DESC LIMIT 1";
        type Row = (Option<String>, Option<String>);
        let row: Option<Row> = self.conn.query_row(last, [member], |r| Ok((r.get(0)?, r.get(1)?))).optional()?;
        let Some((Some(context), Some(ended))) = row else { return Ok(None) };
        Ok(Some((serde_json::from_str::<ContextUse>(&context)?.used, ended)))
    }

    /// A member's latest question to the boss (`quattro ask`) before a message.
    pub fn last_ask(&self, group: i64, name: &str, before: i64) -> Result<Option<i64>> {
        let last = "SELECT MAX(id) FROM messages WHERE group_id = ? AND sender = ? AND kind = 'ask' AND id < ?";
        Ok(self.conn.query_row(last, params![group, name, before], |r| r.get(0))?)
    }

    /// Whether the boss said something to a member between two messages of a chat.
    pub fn boss_said_between(&self, group: i64, name: &str, after: i64, before: i64) -> Result<bool> {
        let said = "SELECT 1 FROM messages WHERE group_id = ?1 AND sender = ?2 AND id > ?3 AND id < ?4
                    AND (mentions = '[]' OR instr(mentions, '\"all\"') > 0 OR instr(mentions, '\"' || ?5 || '\"') > 0)";
        Ok(self.conn.prepare(said)?.exists(params![group, BOSS, after, before, name])?)
    }

    /// The last messages between the boss and one member in a chat, oldest first.
    pub fn lately(&self, group: i64, name: &str, limit: i64) -> Result<Vec<Message>> {
        let mut st = self.conn.prepare(
            "SELECT * FROM (SELECT * FROM messages WHERE group_id = ? AND sender IN (?, ?) AND kind IN ('chat', 'ask')
             ORDER BY id DESC LIMIT ?) ORDER BY id",
        )?;
        let rows = st.query_map(params![group, BOSS, name, limit], super::message_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    // ------------------------------------------------------------ tasks

    /// An answer written where the question was asked follows the task within its project.
    pub fn answer_thread(&self, chat: i64, question: i64) -> Result<i64> {
        let sql = "SELECT c.group_id FROM messages m JOIN groups src ON src.id = m.group_id
                   JOIN cards c ON c.id = json_extract(m.meta, '$.step.card')
                   JOIN groups dest ON dest.id = c.group_id
                   WHERE m.group_id = ?1 AND m.id = ?2
                     AND COALESCE(src.project, src.id) = COALESCE(dest.project, dest.id)
                     AND json_extract(c.open, '$.kind') = 'question'
                     AND json_extract(c.open, '$.message') = m.id AND json_extract(c.open, '$.at') = m.created_at";
        Ok(self.conn.query_row(sql, [chat, question], |r| r.get(0)).optional()?.unwrap_or(chat))
    }

    /// The original chat may have been deleted or the message ID reused since the move.
    pub fn question_mentions(&self, chat: i64, open: &CardOpen) -> Result<Vec<String>> {
        let sql = "SELECT m.mentions FROM messages m JOIN groups src ON src.id = m.group_id
                   JOIN groups dest ON dest.id = ?1
                   WHERE m.id = ?2 AND m.created_at = ?3
                     AND COALESCE(src.project, src.id) = COALESCE(dest.project, dest.id)";
        let mentions: Option<String> =
            self.conn.query_row(sql, params![chat, open.message, open.at], |r| r.get(0)).optional()?;
        Ok(mentions.map(|s| serde_json::from_str(&s)).transpose()?.unwrap_or_default())
    }

    /// What is open on a card from now on; `None`: nothing. (On a finished one nothing is.)
    pub fn set_card_open(&self, group_id: i64, card: i64, open: Option<&CardOpen>) -> Result<()> {
        let open = open.map(serde_json::to_string).transpose()?;
        self.conn.execute(
            "UPDATE cards SET open = CASE WHEN status != 'done' THEN ? END, updated_at = ? WHERE id = ? AND group_id = ?",
            params![open, now(), card, group_id],
        )?;
        Ok(())
    }

    /// What came of a card; `None`: nothing (any more).
    pub fn set_card_result(&self, card: i64, result: Option<&CardResult>) -> Result<()> {
        let result = result.map(serde_json::to_string).transpose()?;
        self.conn.execute("UPDATE cards SET result = ? WHERE id = ?", params![result, card])?;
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
        for c in all.iter().filter(|c| goes(c.id) && c.status == CardStatus::Doing) {
            if let Some(m) = working.iter().find(|m| c.assignee.as_ref() == Some(&m.name)) {
                bail!("{} is at work on #card-{} right now: take it along when that turn is over", m.name, c.id);
            }
        }
        Ok(())
    }

    /// Moves a chat's cards, with their subtasks, to another of the project: they become its tasks.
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

    /// What one member has not read yet goes to another.
    pub fn hand_on_messages(&self, from: i64, to: i64) -> Result<()> {
        self.conn.execute(
            "UPDATE OR IGNORE inbox SET member_id = ?, run_id = NULL WHERE member_id = ? AND acked = 0",
            [to, from],
        )?;
        Ok(())
    }

    pub fn add_proof(&self, p: &crate::checks::facts::Proof) -> Result<()> {
        let facts = serde_json::to_string(p)?;
        self.conn.execute("INSERT INTO card_facts (card, facts) VALUES (?, ?)", params![p.card, facts])?;
        Ok(())
    }

    /// What was known at each hand-in and end of a card, the newest first; without a card, of every
    /// card of the chat, each one's newest only.
    pub fn proofs(&self, group_id: i64, card: Option<i64>) -> Result<Vec<crate::checks::facts::Proof>> {
        let mut st = self.conn.prepare(
            "SELECT f.facts FROM card_facts f JOIN cards c ON c.id = f.card
             WHERE c.group_id = ?1 AND (c.id = ?2 OR (?2 IS NULL AND f.id =
                (SELECT MAX(id) FROM card_facts WHERE card = c.id))) ORDER BY f.id DESC",
        )?;
        let all = st.query_map(params![group_id, card], |r| r.get::<_, String>(0))?;
        all.map(|f| Ok(serde_json::from_str(&f?)?)).collect()
    }

    /// Recheck under the same lock as the copy: preparing a destination can take time.
    pub fn begin_move<'a>(&self, source: &'a Message, to: &Group) -> Result<(rusqlite::Transaction<'_>, &'a Message)> {
        let tx = self.conn.unchecked_transaction()?;
        let from = self.group(source.group_id)?;
        let current = self.message(from.id, source.id)?;
        if from.project_id.unwrap_or(from.id) != to.project_id.unwrap_or(to.id)
            || current.created_at != source.created_at
            || current.sender != BOSS
        {
            bail!("the source of the move changed");
        }
        crate::work::check_unmoved(&current)?;
        Ok((tx, source))
    }

    /// A deleted destination can have both its chat and message IDs reused.
    pub fn moved_copy(&self, from: i64, id: i64, thread: i64, copy: i64) -> Result<Option<Group>> {
        let sql = "SELECT 1 FROM messages m JOIN groups g ON g.id = m.group_id JOIN groups src ON src.id = ?1
                   WHERE m.id = ?4 AND g.id = ?3 AND g.id != src.id AND m.sender = 'boss'
                     AND COALESCE(g.project, g.id) = COALESCE(src.project, src.id)
                     AND json_extract(m.meta, '$.moved_from.thread') = ?1
                     AND json_extract(m.meta, '$.moved_from.message') = ?2";
        if self.conn.prepare(sql)?.exists([from, id, thread, copy])? {
            return Ok(Some(self.group(thread)?));
        }
        Ok(None)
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
