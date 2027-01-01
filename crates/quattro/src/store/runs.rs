//! Run history, usage accounting and recovery across daemon restarts.

use anyhow::Result;
use rusqlite::{OptionalExtension, Row, params};
use serde_json::json;

use super::{MEMBER_COLS, MessageExtra, Store, member_row};
use crate::model::{Card, ContextUse, Member, MessageKind, Run, Usage, now};

/// Joins each card `c` to the turns spent on it (`r`), in every chat of its project: a moved card keeps
/// its earlier ones. A turn that ended before the card was made was on a deleted card with the same ID.
pub(super) const TURNS_ON_CARD: &str = "JOIN runs r ON r.card_id = c.id
        AND (r.ended_at IS NULL OR julianday(r.ended_at) >= julianday(c.created_at))
    JOIN groups dest ON dest.id = c.group_id
    JOIN groups src ON src.id = r.group_id AND COALESCE(src.project, src.id) = COALESCE(dest.project, dest.id)";

pub(super) fn run_row(r: &Row) -> rusqlite::Result<Run> {
    Ok(Run {
        id: r.get("id")?,
        group_id: r.get("group_id")?,
        member_id: r.get("member_id")?,
        member: r.get("member")?,
        engine: r.get("engine")?,
        started_at: r.get("started_at")?,
        ended_at: r.get("ended_at")?,
        status: r.get("status")?,
        error: r.get("error")?,
        log_path: r.get("log_path")?,
        steps: r.get("steps")?,
        files: serde_json::from_str(&r.get::<_, String>("files")?).unwrap_or_default(),
        tokens: r.get::<_, Option<String>>("tokens")?.and_then(|t| serde_json::from_str(&t).ok()),
        context: r.get::<_, Option<String>>("context")?.and_then(|t| serde_json::from_str(&t).ok()),
        card_id: r.get("card_id")?,
        recent: serde_json::from_str(&r.get::<_, String>("recent")?).unwrap_or_default(),
    })
}

impl Store {
    pub fn create_run(&self, m: &Member, log_path: &str) -> Result<Run> {
        self.conn.execute(
            "INSERT INTO runs (group_id, member_id, member, engine, started_at, log_path) VALUES (?, ?, ?, ?, ?, ?)",
            params![m.group_id, m.id, m.name, m.engine, now(), log_path],
        )?;
        self.run(self.conn.last_insert_rowid())
    }

    pub fn set_run_log(&self, id: i64, log_path: &str) -> Result<()> {
        self.conn.execute("UPDATE runs SET log_path = ? WHERE id = ?", params![log_path, id])?;
        Ok(())
    }

    pub fn finish_run(&self, id: i64, status: &str, error: Option<&str>) -> Result<Run> {
        self.conn.execute(
            "UPDATE runs SET status = ?, error = ?, ended_at = ? WHERE id = ?",
            params![status, error, now(), id],
        )?;
        self.run(id)
    }

    /// Commit the turn, delivery disposition and schedule status together. `goes_on`: the same work is
    /// taken up again by itself (after a pause, or a broken connection), a scheduled one too.
    pub fn settle_run(&self, id: i64, status: &str, error: Option<&str>, goes_on: bool) -> Result<(Run, bool)> {
        let tx = self.conn.unchecked_transaction()?;
        let run = self.finish_run(id, status, error)?;
        let changed = !goes_on && self.finish_wakeups(&run)?;
        if status == "ok" {
            self.ack_run(id)?;
        } else {
            self.release_run(id)?;
        }
        tx.commit()?;
        Ok((run, changed))
    }

    /// The run's steps so far and the files they changed.
    pub fn set_run_stats(&self, id: i64, steps: i64, files: &[String]) -> Result<Run> {
        self.conn.execute(
            "UPDATE runs SET steps = ?, files = ? WHERE id = ?",
            params![steps, serde_json::to_string(files)?, id],
        )?;
        self.run(id)
    }

    /// A running turn's latest steps.
    pub fn set_run_recent(&self, id: i64, recent: &[crate::model::Action]) -> Result<Run> {
        self.conn.execute("UPDATE runs SET recent = ? WHERE id = ?", params![serde_json::to_string(recent)?, id])?;
        self.run(id)
    }

    pub fn set_run_usage(&self, id: i64, tokens: Option<&Usage>, context: Option<&ContextUse>) -> Result<Run> {
        let tokens = tokens.map(serde_json::to_string).transpose()?;
        let context = context.map(serde_json::to_string).transpose()?;
        self.conn.execute("UPDATE runs SET tokens = ?, context = ? WHERE id = ?", params![tokens, context, id])?;
        self.run(id)
    }

    /// The tokens a member's turns used (since a time, e.g. the start of today); `None` when no
    /// turn of it reported any.
    pub fn member_tokens(&self, member_id: i64, since: Option<&str>) -> Result<Option<Usage>> {
        let row = self.conn.query_row(
            "SELECT COUNT(tokens), SUM(json_extract(tokens, '$.input')), SUM(json_extract(tokens, '$.cache_read')),
                    SUM(json_extract(tokens, '$.cache_write')), SUM(json_extract(tokens, '$.output'))
             FROM runs WHERE member_id = ?1 AND tokens IS NOT NULL AND (?2 IS NULL OR started_at >= ?2)",
            params![member_id, since],
            |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    Usage {
                        input: r.get::<_, Option<i64>>(1)?.unwrap_or(0),
                        cache_read: r.get::<_, Option<i64>>(2)?.unwrap_or(0),
                        cache_write: r.get::<_, Option<i64>>(3)?.unwrap_or(0),
                        output: r.get::<_, Option<i64>>(4)?.unwrap_or(0),
                    },
                ))
            },
        )?;
        Ok((row.0 > 0).then_some(row.1))
    }

    /// All the tokens a member's finished turns used, in one number; `None` when none reported any.
    pub fn member_tokens_done(&self, member_id: i64) -> Result<Option<i64>> {
        let row: (i64, Option<i64>) = self.conn.query_row(
            "SELECT COUNT(tokens), SUM(json_extract(tokens, '$.input') + json_extract(tokens, '$.cache_read')
                    + json_extract(tokens, '$.cache_write') + json_extract(tokens, '$.output'))
             FROM runs WHERE member_id = ?1 AND tokens IS NOT NULL AND ended_at IS NOT NULL",
            [member_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        Ok((row.0 > 0).then(|| row.1.unwrap_or(0)))
    }

    /// When the member's newest turn ended (started, while it runs); None when it had none.
    pub fn member_last_turn(&self, member_id: i64) -> Result<Option<String>> {
        Ok(self
            .conn
            .query_row(
                "SELECT COALESCE(ended_at, started_at) FROM runs WHERE member_id = ? ORDER BY started_at DESC LIMIT 1",
                [member_id],
                |r| r.get(0),
            )
            .optional()?)
    }

    pub fn run(&self, id: i64) -> Result<Run> {
        Ok(self.conn.query_row("SELECT * FROM runs WHERE id = ?", [id], run_row)?)
    }

    /// The newest runs before `before` (all when None), newest first.
    pub fn runs(&self, group_id: i64, member: Option<&str>, before: Option<i64>, limit: i64) -> Result<Vec<Run>> {
        let mut st = self.conn.prepare(
            "SELECT * FROM runs WHERE group_id = ? AND (? IS NULL OR member = ?) AND id < ? ORDER BY id DESC LIMIT ?",
        )?;
        let before = before.unwrap_or(i64::MAX);
        Ok(st.query_map(params![group_id, member, member, before, limit], run_row)?.collect::<rusqlite::Result<_>>()?)
    }

    /// A message or decision received from this run, including a successful retry.
    pub fn run_posted(&self, group_id: i64, run_id: i64) -> Result<bool> {
        Ok(self
            .conn
            .prepare("SELECT 1 FROM messages WHERE group_id = ? AND run_id = ? AND kind IN ('chat','ask')")?
            .exists(params![group_id, run_id])?)
    }

    /// The turn a member is in, and the card it works on.
    pub fn turn_of(&self, group_id: i64, member: &str) -> Result<Option<(i64, Option<i64>)>> {
        let sql = "SELECT r.id, r.card_id FROM runs r JOIN members m ON m.id = r.member_id
                   WHERE m.group_id = ? AND m.name = ? AND m.removed = 0 AND r.status = 'running' ORDER BY r.id DESC";
        Ok(self.conn.query_row(sql, params![group_id, member], |r| Ok((r.get(0)?, r.get(1)?))).optional()?)
    }

    /// `member` does something with `card`: the turn they are in works on it when it is their own, and the
    /// turn had none so far (`moves`: also when it had).
    pub fn turn_does(&self, group_id: i64, member: &str, card: &Card, moves: bool) -> Result<()> {
        if card.assignee.as_deref() == Some(member)
            && card.children.is_empty()
            && let Some((run, had)) = self.turn_of(group_id, member)?
            && (had.is_none() || moves)
        {
            self.set_run_card(run, Some(card.id))?;
        }
        Ok(())
    }

    /// Records the card a running turn works on.
    pub fn set_run_card(&self, run_id: i64, card_id: Option<i64>) -> Result<()> {
        self.conn.execute("UPDATE runs SET card_id = ? WHERE id = ?", params![card_id, run_id])?;
        Ok(())
    }

    /// Requeue unfinished requests with their original owner. A planned handover keeps its claims.
    /// Commit the notice, claims and run status together so restarting recovery is safe.
    pub fn recover_interrupted(&self) -> Result<()> {
        let tx = self.conn.unchecked_transaction()?;
        let detected = now();
        let cut = {
            let mut st = self.conn.prepare("SELECT * FROM runs WHERE status = 'running' AND handoff IS NULL")?;
            st.query_map([], run_row)?.collect::<rusqlite::Result<Vec<_>>>()?
        };
        for run in cut {
            let sql = format!("SELECT {MEMBER_COLS} FROM members WHERE id = ? AND removed = 0 AND status = 'working'");
            let owner = self.conn.query_row(&sql, [run.member_id], member_row).optional()?;
            let pending = {
                let mut st = self
                    .conn
                    .prepare("SELECT message_id FROM inbox WHERE run_id = ? AND acked = 0 ORDER BY message_id")?;
                st.query_map([run.id], |r| r.get(0))?.collect::<rusqlite::Result<Vec<i64>>>()?
            };
            if let Some(member) = owner.filter(|_| !pending.is_empty()) {
                let command = member.action.as_ref().filter(|a| a.kind == "run").map(|a| a.target.as_str());
                let notice = crate::coded::Notice::resume_turn(&member.name, &detected, command, false);
                let mut meta = notice.meta();
                meta["interrupted_run"] = json!(run.id);
                meta["replayed"] = json!(pending);
                let msg = self.insert_message(
                    run.group_id,
                    crate::model::SYSTEM,
                    &notice.text,
                    std::slice::from_ref(&member.name),
                    MessageKind::System,
                    &MessageExtra { meta: Some(meta), ..Default::default() },
                )?;
                self.route(member.id, msg.id)?;
            }
            let reason = self.paused_since(run.group_id)?.is_none().then_some(crate::model::INTERRUPTED);
            self.finish_run(run.id, "stopped", reason)?;
        }
        self.conn.execute(
            "UPDATE inbox SET run_id = NULL WHERE acked = 0 AND run_id IS NOT NULL
             AND run_id NOT IN (SELECT id FROM runs WHERE status = 'running')",
            [],
        )?;
        self.conn.execute(
            "UPDATE members SET status = 'idle', activity = '', action = NULL, waiting = NULL WHERE status = 'working'
             AND id NOT IN (SELECT member_id FROM runs WHERE status = 'running')",
            [],
        )?;
        tx.commit()?;
        Ok(())
    }

    /// Runs still running (a daemon handing over leaves only when each can be followed on).
    pub fn running_runs(&self) -> Result<Vec<Run>> {
        let mut st = self.conn.prepare("SELECT * FROM runs WHERE status = 'running' ORDER BY id")?;
        Ok(st.query_map([], run_row)?.collect::<rusqlite::Result<_>>()?)
    }

    /// Leaves a running run to the next daemon, with what it needs to follow the turn on.
    pub fn set_handoff(&self, run_id: i64, handoff: &serde_json::Value) -> Result<()> {
        self.conn.execute(
            "UPDATE runs SET handoff = ? WHERE id = ? AND status = 'running'",
            params![handoff.to_string(), run_id],
        )?;
        Ok(())
    }

    /// The runs a previous daemon left to this one.
    pub fn handoffs(&self) -> Result<Vec<(Run, serde_json::Value)>> {
        let mut st =
            self.conn.prepare("SELECT * FROM runs WHERE status = 'running' AND handoff IS NOT NULL ORDER BY id")?;
        let rows: Vec<(Run, String)> = st
            .query_map([], |r| Ok((run_row(r)?, r.get::<_, String>("handoff")?)))?
            .collect::<rusqlite::Result<_>>()?;
        Ok(rows.into_iter().map(|(run, h)| (run, serde_json::from_str(&h).unwrap_or_default())).collect())
    }

    /// They are taken (cleared) as they are read, so a daemon that crashes later does not take them twice.
    pub fn take_handoffs(&self) -> Result<Vec<(Run, serde_json::Value)>> {
        let left = self.handoffs()?;
        self.conn.execute("UPDATE runs SET handoff = NULL WHERE handoff IS NOT NULL", [])?;
        Ok(left)
    }

    /// The run cannot be followed on after all: it was cut short ([`Self::recover_interrupted`]).
    pub fn clear_handoff(&self, run_id: i64) -> Result<()> {
        self.conn.execute("UPDATE runs SET handoff = NULL WHERE id = ?", [run_id])?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::{MemberConfig, tests::setup};

    #[test]
    fn tokens_add_up_per_member_and_day() {
        let (s, _g, m) = setup();
        assert_eq!(s.member_tokens(m.id, None).unwrap(), None, "no run reported any");
        let used = Usage { input: 10, cache_read: 100, cache_write: 5, output: 20 };
        let r1 = s.create_run(&m, "").unwrap();
        let ctx = ContextUse { used: 115, size: Some(1000) };
        let r1 = s.set_run_usage(r1.id, Some(&used), Some(&ctx)).unwrap();
        assert_eq!((r1.tokens, r1.context), (Some(used), Some(ctx)));
        s.create_run(&m, "").unwrap(); // an engine that reports nothing
        let r3 = s.create_run(&m, "").unwrap();
        s.set_run_usage(r3.id, Some(&used), None).unwrap();
        s.conn.execute("UPDATE runs SET started_at = '2026-01-01T10:00:00.000+08:00' WHERE id = ?", [r3.id]).unwrap();
        let total = s.member_tokens(m.id, None).unwrap().unwrap();
        assert_eq!(total.total(), 270);
        let today = chrono::Local::now().format("%Y-%m-%dT00:00:00").to_string();
        assert_eq!(s.member_tokens(m.id, Some(&today)).unwrap(), Some(used));
    }

    #[test]
    fn finished_turns_add_up_to_one_number() {
        let (s, _g, m) = setup();
        assert_eq!(s.member_tokens_done(m.id).unwrap(), None, "no run reported any");
        assert_eq!(s.member_last_turn(m.id).unwrap(), None);
        let used = Usage { input: 10, cache_read: 100, cache_write: 5, output: 20 };
        let done = s.create_run(&m, "").unwrap();
        s.set_run_usage(done.id, Some(&used), None).unwrap();
        s.conn
            .execute(
                "UPDATE runs SET started_at = '2026-01-01T10:00:00.000+08:00', ended_at = '2026-01-01T10:05:00.000+08:00'
                 WHERE id = ?",
                [done.id],
            )
            .unwrap();
        assert_eq!(s.member_last_turn(m.id).unwrap().as_deref(), Some("2026-01-01T10:05:00.000+08:00"));
        let running = s.create_run(&m, "").unwrap();
        s.set_run_usage(running.id, Some(&used), None).unwrap();
        assert_eq!(s.member_tokens_done(m.id).unwrap(), Some(135), "the running turn is the app's to add");
        assert_eq!(s.member_last_turn(m.id).unwrap(), Some(running.started_at.clone()), "at work now");
        assert_eq!(s.office(m.group_id).unwrap()[0].last_turn_at, Some(running.started_at));
    }

    #[test]
    fn handed_over_runs_survive_the_restart_and_are_taken_once() {
        let (s, g, lead) = setup();
        let cfg = MemberConfig { engine: Some("agy".into()), ..Default::default() };
        let kai = s.create_member(g.id, "kai", false, &cfg).unwrap();
        let mut runs = vec![];
        for m in [&lead, &kai] {
            let msg = s.insert_message(g.id, "boss", "go", &[], MessageKind::Chat, &MessageExtra::default()).unwrap();
            s.route(m.id, msg.id).unwrap();
            let run = s.create_run(m, "").unwrap();
            s.claim(m.id, run.id).unwrap();
            s.set_status(m.id, "working", "").unwrap();
            runs.push(run);
        }
        // the old daemon left the lead's turn to its successor; kai's was cut off
        s.set_handoff(runs[0].id, &serde_json::json!({ "engine": { "session": "abc" }, "read_upto": 0 })).unwrap();

        s.recover_interrupted().unwrap();
        assert_eq!(s.run(runs[0].id).unwrap().status, "running");
        assert_eq!(s.member(lead.id).unwrap().status, "working");
        assert!(s.pending(lead.id).unwrap().is_empty(), "the lead's message stays with its run: no second wake");
        assert_eq!(s.run(runs[1].id).unwrap().status, "stopped");
        assert_eq!(s.member(kai.id).unwrap().status, "idle");
        assert_eq!(s.pending(kai.id).unwrap().len(), 2);
        assert_eq!(s.members_to_wake().unwrap()[0].id, kai.id);

        let taken = s.take_handoffs().unwrap();
        assert_eq!(taken.len(), 1);
        assert_eq!(taken[0].0.id, runs[0].id);
        assert_eq!(taken[0].1["engine"]["session"], "abc");
        assert!(s.take_handoffs().unwrap().is_empty(), "taken once");

        // a later crash: the run (no longer handed over) is interrupted like any other
        s.recover_interrupted().unwrap();
        assert_eq!(s.run(runs[0].id).unwrap().status, "stopped");
        assert_eq!(s.pending(lead.id).unwrap().len(), 2);
    }

    #[test]
    fn a_finished_run_is_not_handed_over() {
        let (s, _, lead) = setup();
        let run = s.create_run(&lead, "").unwrap();
        s.finish_run(run.id, "ok", None).unwrap();
        s.set_handoff(run.id, &serde_json::json!({})).unwrap();
        assert!(s.take_handoffs().unwrap().is_empty());
    }
}
