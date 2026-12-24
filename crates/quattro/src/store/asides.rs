//! What members say while they work (crate::asides): lines of the chat that are no messages. They
//! have a table of their own, so nothing that reads messages (inboxes, unread marks, search, the IM
//! channels, `quattro read`) can meet one; only who asks for them gets them. Their ids come from the
//! same sequence as the messages' (Store::insert_message), so the two sort together.

use anyhow::Result;
use rusqlite::{OptionalExtension, Row, params};

use super::Store;
use crate::model::{Message, now};

/// Kept of one turn: its newest.
const PER_RUN: i64 = 200;
/// Kept of one chat: its newest, and none older than [`KEEP_DAYS`].
const PER_GROUP: i64 = 2000;
const KEEP_DAYS: i64 = 14;
/// Given with one page of messages at most: the newest.
const PER_PAGE: i64 = 300;

fn aside_row(r: &Row) -> rusqlite::Result<Message> {
    Ok(Message {
        id: r.get("id")?,
        group_id: r.get("group_id")?,
        sender: r.get("member")?,
        text: r.get("text")?,
        mentions: vec![],
        kind: "aside".into(),
        reply_to: None,
        attachments: vec![],
        meta: None,
        created_at: r.get("created_at")?,
        run_id: Some(r.get("run_id")?),
        ask: None,
        answer: None,
    })
}

impl Store {
    /// Keeps what a member said during a run, and clears away what is too old or too many. `None`
    /// where asides are not kept: outside projects with their threads switched on.
    pub fn add_aside(&self, group_id: i64, member: &str, run_id: i64, text: &str) -> Result<Option<Message>> {
        let g = self.group(group_id)?;
        let on = match g.project {
            Some(p) => self.group(p)?.threads,
            None => g.threads,
        };
        if !on {
            return Ok(None);
        }
        let tx = self.conn.unchecked_transaction()?;
        tx.execute(
            &format!(
                "INSERT INTO asides (id, group_id, member, run_id, text, created_at) VALUES ({}, ?, ?, ?, ?, ?)",
                super::NEXT_ID
            ),
            params![group_id, member, run_id, text, now()],
        )?;
        let id = tx.last_insert_rowid();
        tx.execute(
            "DELETE FROM asides WHERE group_id = ?1 AND (julianday(created_at) < julianday('now') - ?2
               OR id <= (SELECT id FROM asides WHERE group_id = ?1 ORDER BY id DESC LIMIT 1 OFFSET ?3)
               OR (run_id = ?4 AND id <= (SELECT id FROM asides WHERE group_id = ?1 AND run_id = ?4
                                          ORDER BY id DESC LIMIT 1 OFFSET ?5)))",
            params![group_id, KEEP_DAYS, PER_GROUP, run_id, PER_RUN],
        )?;
        tx.commit()?;
        Ok(Some(self.conn.query_row("SELECT * FROM asides WHERE id = ?", [id], aside_row)?))
    }

    /// The newest thing a member said while it worked.
    #[allow(dead_code)] // (the list of threads is to use it)
    pub fn last_aside(&self, group_id: i64) -> Result<Option<Message>> {
        Ok(self
            .conn
            .query_row("SELECT * FROM asides WHERE group_id = ? ORDER BY id DESC LIMIT 1", [group_id], aside_row)
            .optional()?)
    }

    /// A page of messages as [`Store::messages`] gives it (`limit` counts messages only), with the
    /// asides between them: from its first message on, or from `after` when nothing older is left.
    pub fn messages_and_asides(
        &self,
        group_id: i64,
        after: i64,
        before: Option<i64>,
        limit: i64,
    ) -> Result<Vec<Message>> {
        let mut page = self.messages(group_id, after, before, limit)?;
        let from = if page.len() as i64 == limit { page[0].id } else { after };
        let mut st = self
            .conn
            .prepare("SELECT * FROM asides WHERE group_id = ? AND id > ? AND id < ? ORDER BY id DESC LIMIT ?")?;
        let asides = st.query_map(params![group_id, from, before.unwrap_or(i64::MAX), PER_PAGE], aside_row)?;
        page.extend(asides.collect::<rusqlite::Result<Vec<_>>>()?);
        page.sort_by_key(|m| m.id);
        Ok(page)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::MemberConfig;

    fn project(s: &Store) -> i64 {
        let p = s.create_group("demo", "/p").unwrap();
        s.create_member(p.id, "kai", true, &MemberConfig { engine: Some("claude".into()), ..Default::default() })
            .unwrap();
        s.set_threads(p.id, true).unwrap();
        p.id
    }

    fn say(s: &Store, g: i64, text: &str) -> i64 {
        s.insert_message(g, "boss", text, &[], "chat", &Default::default()).unwrap().id
    }

    fn aside(s: &Store, g: i64, run: i64, text: &str) -> i64 {
        s.add_aside(g, "kai", run, text).unwrap().unwrap().id
    }

    #[test]
    fn only_a_project_with_threads_keeps_them() {
        let s = Store::memory();
        let p = project(&s);
        let t = s.begin_thread(p, "Footer").unwrap().id;
        assert_eq!(s.last_aside(t).unwrap().map(|m| m.text), None);
        aside(&s, p, 1, "in main");
        aside(&s, t, 2, "in the thread");
        assert_eq!(s.last_aside(t).unwrap().unwrap().text, "in the thread");
        s.set_threads(p, false).unwrap();
        assert!(s.add_aside(p, "kai", 1, "x").unwrap().is_none());
        assert!(s.add_aside(t, "kai", 2, "x").unwrap().is_none());
        s.delete_group(t).unwrap();
        assert!(s.last_aside(t).unwrap().is_none(), "they go with their thread");
    }

    #[test]
    fn a_page_counts_messages_and_has_the_asides_between_them() {
        let s = Store::memory();
        let p = project(&s);
        aside(&s, p, 1, "a0");
        for i in 1..=3 {
            say(&s, p, &format!("m{i}"));
            aside(&s, p, 1, &format!("a{i}"));
        }
        let page = |after, before, limit| -> (Vec<String>, i64) {
            let v = s.messages_and_asides(p, after, before, limit).unwrap();
            assert!(v.is_sorted_by_key(|m| m.id));
            (v.iter().map(|m| m.text.clone()).collect(), v[0].id)
        };
        // page by page, each aside once
        let (newest, first) = page(0, None, 2);
        assert_eq!(newest, ["m2", "a2", "m3", "a3"]);
        let (older, _) = page(0, Some(first), 2);
        assert_eq!(older, ["a0", "m1", "a1"]);
        assert_eq!(page(first, None, 50).0, ["a2", "m3", "a3"]);
        // who does not ask does not meet one
        assert!(s.messages(p, 0, None, 50).unwrap().iter().all(|m| m.kind == "chat"));
        assert_eq!(s.max_message_id(p).unwrap(), s.last_shown_message_id(p).unwrap());
        assert!(s.last_aside(p).unwrap().unwrap().id > s.max_message_id(p).unwrap());
        assert!(!s.unread_ids(p, 50).unwrap().contains(&s.last_aside(p).unwrap().unwrap().id));
        assert!(s.messages_matching(p, Some("a1"), None, None, 50).unwrap().is_empty());
        assert!(s.unseen(p, 0, "lead", 50, usize::MAX).unwrap().iter().all(|m| m.kind == "chat"));
    }

    #[test]
    fn old_ones_and_too_many_are_cleared_away() {
        let s = Store::memory();
        let p = project(&s);
        let first = aside(&s, p, 1, "first");
        s.conn.execute("UPDATE asides SET created_at = '2020-01-01T00:00:00.000+08:00'", []).unwrap();
        aside(&s, p, 1, "second");
        let count = |run: i64| -> i64 {
            s.conn.query_row("SELECT count(*) FROM asides WHERE run_id = ?", [run], |r| r.get(0)).unwrap()
        };
        assert_eq!(count(1), 1, "older than {KEEP_DAYS} days");
        assert!(s.last_aside(p).unwrap().unwrap().id > first);
        for i in 0..PER_RUN + 5 {
            aside(&s, p, 2, &i.to_string());
        }
        assert_eq!((count(1), count(2)), (1, PER_RUN), "a turn loses its own oldest");
        assert_eq!(s.last_aside(p).unwrap().unwrap().text, (PER_RUN + 4).to_string());
        for run in 3..15 {
            for i in 0..PER_RUN {
                aside(&s, p, run, &i.to_string());
            }
        }
        let all: i64 = s.conn.query_row("SELECT count(*) FROM asides", [], |r| r.get(0)).unwrap();
        assert_eq!(all, PER_GROUP);
    }

    /// A version that knows nothing of asides numbers its messages past them: those ids are taken.
    #[test]
    fn ids_an_older_version_gave_to_messages_are_the_messages() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.db");
        let s = Store::open(&path).unwrap();
        let p = project(&s);
        say(&s, p, "m");
        let id = aside(&s, p, 1, "a");
        s.conn
            .execute("INSERT INTO messages (group_id, sender, text, created_at) VALUES (?, 'boss', 'old', '')", [p])
            .unwrap();
        assert_eq!(s.max_message_id(p).unwrap(), id);
        drop(s);
        let s = Store::open(&path).unwrap();
        assert!(s.last_aside(p).unwrap().is_none());
        assert_eq!(say(&s, p, "next"), id + 1);
    }
}
