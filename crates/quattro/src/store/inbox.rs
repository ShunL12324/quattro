//! Routing messages to members and tracking each run's claims and acknowledgments.

use anyhow::Result;
use rusqlite::params;
use serde_json::json;

use super::{MEMBER_COLS, Store, member_row, message_row, threads};
use crate::model::{Member, Message};

impl Store {
    pub fn route(&self, member_id: i64, message_id: i64) -> Result<()> {
        self.conn.execute(
            "INSERT OR IGNORE INTO inbox (member_id, message_id) VALUES (?, ?)",
            params![member_id, message_id],
        )?;
        Ok(())
    }

    /// Whom a message wakes: at once, and those it reaches later ([`Store::route_held`]).
    pub fn wakes_whom(&self, message_id: i64) -> Result<(Vec<String>, Vec<String>)> {
        let mut st = self.conn.prepare(
            "SELECT m.name, COALESCE(i.not_before, 0) > ? FROM inbox i JOIN members m ON m.id = i.member_id
             WHERE i.message_id = ? AND m.removed = 0 ORDER BY m.id",
        )?;
        let rows = st.query_map([chrono::Utc::now().timestamp_millis(), message_id], |r| Ok((r.get(0)?, r.get(1)?)))?;
        let (later, now): (Vec<_>, Vec<_>) =
            rows.collect::<rusqlite::Result<Vec<(String, bool)>>>()?.into_iter().partition(|(_, held)| *held);
        let names = |l: Vec<(String, bool)>| l.into_iter().map(|(name, _)| name).collect();
        Ok((names(now), names(later)))
    }

    pub fn wake_with(&self, member: &Member, message_id: i64) -> Result<Option<Member>> {
        self.route(member.id, message_id)?;
        // (a note of Quattro's own is no reason to try a broken connection before its time)
        if member.retry.is_some() && self.is_note(message_id)? {
            return Ok(None);
        }
        if matches!(member.status.as_str(), "error" | "stopped") {
            return Ok(Some(self.set_status(member.id, "idle", "")?));
        }
        Ok(None)
    }

    fn is_note(&self, message_id: i64) -> Result<bool> {
        let sql = "SELECT EXISTS (SELECT 1 FROM messages WHERE id = ? AND kind = 'note')";
        Ok(self.conn.query_row(sql, [message_id], |r| r.get(0))?)
    }

    /// Idle members with unclaimed, unacked routed messages, one of them not held back (any more:
    /// Store::route_held).
    pub fn members_to_wake(&self) -> Result<Vec<Member>> {
        let sql = format!(
            "SELECT {MEMBER_COLS} FROM members m WHERE removed = 0 AND status = 'idle' AND EXISTS
             (SELECT 1 FROM inbox i WHERE i.member_id = m.id AND i.acked = 0 AND i.run_id IS NULL
              AND COALESCE(i.not_before, 0) <= {})
             AND m.group_id NOT IN ({} UNION {}) ORDER BY id",
            chrono::Utc::now().timestamp_millis(),
            threads::ASLEEP,
            threads::LEAVING
        );
        let mut st = self.conn.prepare(&sql)?;
        Ok(st.query_map([], member_row)?.collect::<rusqlite::Result<_>>()?)
    }

    /// Of a member's pending messages: whether the boss wrote one, and the id of the oldest.
    pub fn wakes(&self, member_id: i64) -> Result<(bool, i64)> {
        Ok(self.conn.query_row(
            "SELECT IFNULL(MAX(m.sender = ?), 0), IFNULL(MIN(m.id), 0) FROM inbox i JOIN messages m ON m.id = i.message_id
             WHERE i.member_id = ? AND i.acked = 0 AND i.run_id IS NULL",
            params![crate::model::BOSS, member_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?)
    }

    /// Pending routed messages of a member, oldest first.
    pub fn pending(&self, member_id: i64) -> Result<Vec<Message>> {
        let mut st = self.conn.prepare(
            "SELECT m.* FROM inbox i JOIN messages m ON m.id = i.message_id
             WHERE i.member_id = ? AND i.acked = 0 AND i.run_id IS NULL ORDER BY m.id",
        )?;
        let mut all: Vec<Message> = st.query_map([member_id], message_row)?.collect::<rusqlite::Result<_>>()?;
        // (one from a thread merged into this one stays in that chat)
        let here = self.member(member_id)?.group_id;
        for m in all.iter_mut().filter(|m| m.group_id != here) {
            m.meta.get_or_insert_with(|| json!({}))["said_in"] = json!(m.group_id);
        }
        Ok(all)
    }

    /// Gives every pending routed message of the member to a run.
    pub fn claim(&self, member_id: i64, run_id: i64) -> Result<()> {
        self.conn.execute(
            "UPDATE inbox SET run_id = ?, on_the_way = NULL WHERE member_id = ? AND acked = 0 AND run_id IS NULL",
            params![run_id, member_id],
        )?;
        Ok(())
    }

    /// Gives these pending routed messages of the member to a running run (delivered mid-turn): on the
    /// way to its engine until that has taken them ([`Self::taken`]).
    pub fn claim_ids(&self, member_id: i64, run_id: i64, message_ids: &[i64]) -> Result<()> {
        for id in message_ids {
            self.conn.execute(
                "UPDATE inbox SET run_id = ?, on_the_way = 1
                 WHERE member_id = ? AND message_id = ? AND acked = 0 AND run_id IS NULL",
                params![run_id, member_id, id],
            )?;
        }
        Ok(())
    }

    /// Hands claimed messages back (the run could not take them after all).
    pub fn unclaim_ids(&self, run_id: i64, message_ids: &[i64]) -> Result<()> {
        for id in message_ids {
            self.conn.execute(
                "UPDATE inbox SET run_id = NULL WHERE run_id = ? AND message_id = ? AND acked = 0",
                params![run_id, id],
            )?;
        }
        Ok(())
    }

    /// The engine of a running run has taken these messages.
    pub fn taken(&self, run_id: i64, message_ids: &[i64]) -> Result<()> {
        for id in message_ids {
            self.conn.execute(
                "UPDATE inbox SET on_the_way = NULL WHERE run_id = ? AND message_id = ?",
                params![run_id, id],
            )?;
        }
        Ok(())
    }

    /// The run succeeded: what it claimed is done, but for what its engine never took, which becomes
    /// pending again.
    pub fn ack_run(&self, run_id: i64) -> Result<()> {
        self.release_untaken(run_id, &[])?;
        self.conn.execute("UPDATE inbox SET acked = 1 WHERE run_id = ?", [run_id])?;
        Ok(())
    }

    /// What is on the way to a run's engine becomes pending again, but for these messages.
    pub fn release_untaken(&self, run_id: i64, but: &[i64]) -> Result<()> {
        self.conn.execute(
            "UPDATE inbox SET run_id = NULL WHERE run_id = ? AND acked = 0 AND on_the_way = 1
             AND message_id NOT IN (SELECT value FROM json_each(?))",
            params![run_id, json!(but).to_string()],
        )?;
        Ok(())
    }

    /// The run failed or was stopped: its claims become pending again.
    pub fn release_run(&self, run_id: i64) -> Result<()> {
        self.conn.execute("UPDATE inbox SET run_id = NULL WHERE run_id = ? AND acked = 0", [run_id])?;
        Ok(())
    }

    /// The member read messages up to `upto` itself. Read during a turn, they are that turn's, like
    /// those it started with: done when it succeeds, pending again when it does not. Read outside a
    /// turn, they are done except scheduled work, which still needs a turn. What a turn has claimed already stays as it is, no longer on the way.
    /// `came`: the messages it read that a merged thread left here (Self::pending); others of those it did
    /// not see.
    pub fn read_upto(&self, member_id: i64, upto: i64, came: &[i64]) -> Result<()> {
        let came = json!(came).to_string();
        let read = "member_id = ?1 AND acked = 0 AND message_id IN (
                        SELECT id FROM messages WHERE id <= ?2 AND group_id = (SELECT group_id FROM members WHERE id = ?1)
                        UNION SELECT value FROM json_each(?3))";
        self.conn
            .execute(&format!("UPDATE inbox SET on_the_way = NULL WHERE {read}"), params![member_id, upto, came])?;
        self.conn.execute(
            &format!(
                "WITH turn AS (SELECT MAX(id) AS id FROM runs WHERE member_id = ?1 AND status = 'running')
                 UPDATE inbox SET run_id = (SELECT id FROM turn), acked = (SELECT id FROM turn) IS NULL
                 WHERE {read} AND run_id IS NULL
                   AND ((SELECT id FROM turn) IS NOT NULL OR message_id NOT IN (
                       SELECT last_msg_id FROM wakeups WHERE member_id = ?1 AND last_run_status = 'running'
                       AND last_msg_id IS NOT NULL))"
            ),
            params![member_id, upto, came],
        )?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use crate::model::MessageKind;
    use crate::store::{MessageExtra, tests::setup};

    #[test]
    fn claims_survive_failed_runs() {
        let (s, g, lead) = setup();
        let msg = s.insert_message(g.id, "boss", "hi", &[], MessageKind::Chat, &MessageExtra::default()).unwrap();
        s.route(lead.id, msg.id).unwrap();
        assert_eq!(s.members_to_wake().unwrap().len(), 1);

        let run = s.create_run(&lead, "").unwrap();
        s.claim(lead.id, run.id).unwrap();
        assert!(s.members_to_wake().unwrap().is_empty());

        s.release_run(run.id).unwrap();
        assert_eq!(s.pending(lead.id).unwrap().len(), 1);

        let run = s.create_run(&lead, "").unwrap();
        s.claim(lead.id, run.id).unwrap();
        s.ack_run(run.id).unwrap();
        assert!(s.pending(lead.id).unwrap().is_empty());
    }

    /// A good end settles what the turn began with and what its engine took on the way, no more.
    #[test]
    fn what_the_engine_never_took_is_pending_after_a_good_end() {
        let (s, g, lead) = setup();
        let say = || {
            let msg = s.insert_message(g.id, "boss", "hi", &[], MessageKind::Chat, &MessageExtra::default()).unwrap();
            s.route(lead.id, msg.id).unwrap();
            msg.id
        };
        let pending = || s.pending(lead.id).unwrap().iter().map(|m| m.id).collect::<Vec<_>>();
        say();
        let run = s.create_run(&lead, "").unwrap();
        s.claim(lead.id, run.id).unwrap();
        let [taken, lost, read] = [say(), say(), say()];
        s.claim_ids(lead.id, run.id, &[taken, lost]).unwrap();
        assert_eq!(pending(), [read]);
        s.taken(run.id, &[taken]).unwrap();
        s.ack_run(run.id).unwrap();
        assert_eq!(pending(), [lost, read]);

        // the next turn begins with one; the other comes on the way, and the member reads it itself
        let run = s.create_run(&lead, "").unwrap();
        s.claim(lead.id, run.id).unwrap();
        let late = say();
        s.claim_ids(lead.id, run.id, &[late]).unwrap();
        s.read_upto(lead.id, late, &[]).unwrap();
        s.ack_run(run.id).unwrap();
        assert!(pending().is_empty());
    }
}
