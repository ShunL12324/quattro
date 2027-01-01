//! A member whose turn failed of a connection is tried again after growing pauses (crate::scheduler).
//! What is known of it is kept on the member (`retry`): which try comes, when, and the turn that began it.
//!
//! While it waits, the member's status stays `error`, so nothing else starts it. `at` goes away when the
//! time has come; a turn begun before that (a message, a retry by hand) leaves it, and uses up no try.

use anyhow::Result;
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::json;

use super::{MEMBER_COLS, MessageExtra, Store, member_row, threads};
use crate::model::{Member, MessageKind, Retry, Run, SYSTEM};

/// Minutes to wait after a failed turn, before each try.
const MINUTES: [u64; 5] = [5, 10, 30, 120, 360];

/// For trials of Quattro itself: the pauses in seconds, `10,20,30,40,50`.
const ENV: &str = "QUATTRO_RETRY_PAUSES";

fn pauses() -> &'static [u64] {
    static PAUSES: std::sync::OnceLock<Vec<u64>> = std::sync::OnceLock::new();
    PAUSES.get_or_init(|| {
        let set = std::env::var(ENV).ok().and_then(|v| v.split(',').map(|s| s.trim().parse().ok()).collect());
        set.unwrap_or_else(|| MINUTES.iter().map(|m| m * 60).collect())
    })
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
struct Kept {
    /// The number of the try that comes, or (without `at`) that has begun.
    n: usize,
    of: usize,
    at: Option<String>,
    /// The turn that failed first.
    run: i64,
}

/// As the member shows it: only while it waits.
pub(super) fn shown(status: &str, kept: Option<&str>) -> Option<Retry> {
    let kept: Kept = serde_json::from_str(kept.filter(|_| status == "error")?).ok()?;
    Some(Retry { n: kept.n, of: kept.of, at: kept.at? })
}

/// What a failed connection leads to.
#[derive(Debug, PartialEq, Eq)]
pub enum Ahead {
    /// The first try is set: this is told.
    Begins,
    /// Another is set: nobody is told.
    GoesOn,
    /// The last one failed, after so many.
    Over(usize),
    /// None (its thread is closed).
    Never,
}

/// What `next_retry` decided, to be kept once the turn is settled.
pub struct Next {
    pub ahead: Ahead,
    kept: Option<Kept>,
}

impl Next {
    pub fn waits(&self) -> bool {
        self.kept.is_some()
    }
}

impl Store {
    fn kept_retry(&self, member: i64) -> Result<Option<Kept>> {
        let kept: Option<String> =
            self.conn.query_row("SELECT retry FROM members WHERE id = ?", [member], |r| r.get(0)).optional()?.flatten();
        Ok(kept.and_then(|k| serde_json::from_str(&k).ok()))
    }

    /// The member's turn failed of its connection just now: which try comes, and when.
    pub fn next_retry(&self, run: &Run) -> Result<Next> {
        if self.group(run.group_id)?.closed_at.is_some() {
            return Ok(Next { ahead: Ahead::Never, kept: None });
        }
        let before = self.kept_retry(run.member_id)?;
        let (n, first) = match &before {
            None => (1, run.id),
            // (begun by hand: the same pause again)
            Some(k) if k.at.is_some() => (k.n, k.run),
            Some(k) => (k.n + 1, k.run),
        };
        let pauses = pauses();
        let Some(pause) = pauses.get(n - 1) else {
            return Ok(Next { ahead: Ahead::Over(pauses.len()), kept: None });
        };
        let at = chrono::Local::now() + chrono::Duration::seconds(i64::try_from(*pause)?);
        let at = at.to_rfc3339_opts(chrono::SecondsFormat::Millis, false);
        let ahead = if before.is_none() { Ahead::Begins } else { Ahead::GoesOn };
        Ok(Next { ahead, kept: Some(Kept { n, of: pauses.len(), at: Some(at), run: first }) })
    }

    /// The turn is settled: the try is kept with what the member is told when it begins, or (`None`)
    /// there is none any more.
    pub fn keep_retry(&self, member: &Member, next: Option<&Next>) -> Result<Member> {
        let kept = next.and_then(|n| n.kept.as_ref());
        let tx = self.conn.unchecked_transaction()?;
        self.conn.execute(
            "UPDATE members SET retry = ? WHERE id = ?",
            params![kept.map(serde_json::to_string).transpose()?, member.id],
        )?;
        if let Some(k) = kept {
            self.note_retry(member, k.run)?;
        }
        tx.commit()?;
        self.member(member.id)
    }

    /// A note for the member only, among its messages: it wakes nobody now, and is read with whatever
    /// starts the next turn. Takes the place of the one before. It names all that was done since `first` failed.
    fn note_retry(&self, member: &Member, first: i64) -> Result<()> {
        self.conn.execute(
            "UPDATE inbox SET acked = 1 WHERE member_id = ? AND acked = 0 AND message_id IN
               (SELECT id FROM messages WHERE group_id = ? AND kind = 'note' AND json_extract(meta, '$.try_again'))",
            params![member.id, member.group_id],
        )?;
        let replayed: Vec<i64> = self.pending(member.id)?.iter().map(|m| m.id).collect();
        let runs: Vec<Run> = {
            let mut st = self.conn.prepare("SELECT * FROM runs WHERE member_id = ? AND id >= ? ORDER BY id")?;
            st.query_map([member.id, first], super::runs::run_row)?.collect::<rusqlite::Result<_>>()?
        };
        let posted: Vec<i64> = {
            let mut st = self.conn.prepare(
                "SELECT m.id FROM messages m JOIN runs r ON r.id = m.run_id
                 WHERE r.member_id = ? AND r.id >= ? AND m.kind IN ('chat', 'ask') ORDER BY m.id",
            )?;
            st.query_map([member.id, first], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?
        };
        // (most tries fail before they do anything: the one that did something is the one to look at)
        let Some(run) = runs.iter().rev().find(|r| r.steps > 0).or(runs.first()) else { return Ok(()) };
        let card = runs.iter().rev().find_map(|r| r.card_id);
        let steps: i64 = runs.iter().map(|r| r.steps).sum();
        let mut files: Vec<&str> = runs.iter().flat_map(|r| &r.files).map(String::as_str).collect();
        files.sort_unstable();
        files.dedup();
        let text = crate::work::prompts::try_again(&member.name, run.id, steps, &files, &posted);
        let meta = json!({
            "try_again": true, "interrupted_run": run.id, "replayed": replayed, "params": { "card": card },
        });
        let note = self.insert_message(
            member.group_id,
            SYSTEM,
            &text,
            std::slice::from_ref(&member.name),
            MessageKind::Note,
            &MessageExtra { meta: Some(meta), ..Default::default() },
        )?;
        self.route(member.id, note.id)
    }

    /// Members whose try is due, the longest due first; none where nobody is woken now.
    pub fn due_retries(&self) -> Result<Vec<Member>> {
        let sql = format!(
            "SELECT {MEMBER_COLS} FROM members WHERE removed = 0 AND status = 'error' AND retry IS NOT NULL
             AND group_id NOT IN ({} UNION {})",
            threads::ASLEEP,
            threads::LEAVING
        );
        let all: Vec<Member> = self.conn.prepare(&sql)?.query_map([], member_row)?.collect::<rusqlite::Result<_>>()?;
        let now = chrono::Utc::now();
        let due = |m: &Member| Some(chrono::DateTime::parse_from_rfc3339(&m.retry.as_ref()?.at).ok()?.to_utc());
        let mut due: Vec<_> = all.into_iter().filter_map(|m| Some((due(&m).filter(|at| *at <= now)?, m))).collect();
        due.sort_by_key(|(at, m)| (*at, m.id));
        Ok(due.into_iter().map(|(_, m)| m).collect())
    }

    /// Its time has come: it may be woken again, unless something else did that since (`None`).
    pub fn begin_retry(&self, member: i64) -> Result<Option<Member>> {
        let n = self.conn.execute(
            "UPDATE members SET status = 'idle', activity = '', action = NULL, waiting = NULL,
                    retry = json_set(retry, '$.at', NULL)
             WHERE id = ? AND removed = 0 AND status = 'error' AND json_extract(retry, '$.at') IS NOT NULL",
            [member],
        )?;
        if n == 0 { Ok(None) } else { self.member(member).map(Some) }
    }

    /// A member that waits for its next try is stopped: there is none (`None`: it does not wait).
    pub fn stop_retry(&self, member: i64) -> Result<Option<Member>> {
        let n = self.conn.execute(
            "UPDATE members SET status = 'stopped', retry = NULL
             WHERE id = ? AND removed = 0 AND status = 'error' AND json_extract(retry, '$.at') IS NOT NULL",
            [member],
        )?;
        if n == 0 { Ok(None) } else { self.member(member).map(Some) }
    }

    /// As if every pause were over.
    #[cfg(test)]
    pub fn retries_due_now(&self) {
        let sql = "UPDATE members SET retry = json_set(retry, '$.at', '2020-01-01T00:00:00.000+00:00')
                   WHERE json_extract(retry, '$.at') IS NOT NULL";
        self.conn.execute(sql, []).unwrap();
    }
}
