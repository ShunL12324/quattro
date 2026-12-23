//! Forum mode in the store. A topic is a top-level card. A member has one conversation per topic
//! ([`Seat`]); topic 0 is the group's desk, whose conversation is the `members` row itself, so a
//! group without forum mode keeps working on exactly the rows it always had.
//!
//! Everything here is added next to the old schema and never rewrites an old message, so an older
//! daemon still opens the database.

use std::path::Path;

use anyhow::{Context, Result, bail};
use rusqlite::{Connection, OptionalExtension, Row, params};

use super::{CardPatch, MessageExtra, Store, message_row};
use crate::model::{Card, Group, Member, Message, Seat, Section, now};

const TABLES: &str = r#"
-- A member's conversation in one topic (the desk's is the members row).
CREATE TABLE IF NOT EXISTS sessions (
    member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    topic_id INTEGER NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
    session_id TEXT,
    status TEXT NOT NULL DEFAULT 'idle',
    activity TEXT NOT NULL DEFAULT '',
    action TEXT,
    cursor INTEGER NOT NULL DEFAULT 0,
    waiting TEXT,
    library_seen INTEGER,
    reload INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    PRIMARY KEY (member_id, topic_id)
);
-- How far the boss has read each topic, shared by every device.
CREATE TABLE IF NOT EXISTS topic_seen (
    topic_id INTEGER PRIMARY KEY REFERENCES cards(id) ON DELETE CASCADE,
    message_id INTEGER NOT NULL
);
"#;

/// Columns forum mode adds: (table, column, declaration).
const COLUMNS: &[(&str, &str, &str)] = &[
    ("groups", "topics_on", "INTEGER NOT NULL DEFAULT 0"),
    // the newest message when forum mode was first turned on: written once, never cleared
    ("groups", "topics_from", "INTEGER"),
    // the group's sections (JSON list of model::Section)
    ("groups", "sections", "TEXT NOT NULL DEFAULT '[]'"),
    // the topic it is in (NULL: the desk, or history), and the subtask it is about
    ("messages", "topic_id", "INTEGER"),
    ("messages", "card_id", "INTEGER"),
    // the topic its sender's conversation is in: tells two conversations of one member apart
    ("messages", "from_topic", "INTEGER"),
    // a decision: the message that answered it
    ("messages", "answered_by", "INTEGER"),
    // a copy filed from the desk into a topic: the original
    ("messages", "forwarded_from", "INTEGER"),
    // its number as a post in its topic; or the post it is a comment on; a settled post's outcome
    ("messages", "floor", "INTEGER"),
    ("messages", "floor_id", "INTEGER"),
    ("messages", "settled", "TEXT"),
    ("runs", "topic_id", "INTEGER NOT NULL DEFAULT 0"),
    ("wakeups", "topic_id", "INTEGER NOT NULL DEFAULT 0"),
    ("leftovers", "topic_id", "INTEGER NOT NULL DEFAULT 0"),
    ("cards", "section", "INTEGER"),
    ("cards", "pinned", "INTEGER NOT NULL DEFAULT 0"),
    // what the topic has come to so far; its result once closed
    ("cards", "conclusion", "TEXT NOT NULL DEFAULT ''"),
    ("cards", "result_message", "INTEGER"),
    ("cards", "merged_into", "INTEGER"),
    ("cards", "chain_used", "INTEGER NOT NULL DEFAULT 0"),
    ("cards", "paused", "INTEGER NOT NULL DEFAULT 0"),
];

/// The topic a message counts for: with forum mode off, everything is at the desk (so turning it
/// off hands what is pending back to the members' own conversations). `m`: messages, `g`: groups.
pub(super) const TOPIC: &str = "(CASE WHEN g.topics_on THEN COALESCE(m.topic_id, 0) ELSE 0 END)";

/// How far apart a group's own relay budget and a topic's are: the group stops at this many times it.
pub const GROUP_BUDGET: i64 = 3;

fn has_column(conn: &Connection, table: &str, column: &str) -> Result<bool> {
    Ok(conn.prepare("SELECT 1 FROM pragma_table_info(?) WHERE name = ?")?.exists([table, column])?)
}

/// Whether this database is from before forum mode (and has something to keep).
pub(super) fn is_older(conn: &Connection) -> Result<bool> {
    Ok(!has_column(conn, "groups", "topics_on")? && conn.prepare("SELECT 1 FROM groups")?.exists([])?)
}

pub(super) fn migrate(conn: &Connection) -> Result<()> {
    let tx = conn.unchecked_transaction()?;
    for (table, column, decl) in COLUMNS {
        if !has_column(&tx, table, column)? {
            tx.execute_batch(&format!("ALTER TABLE {table} ADD COLUMN {column} {decl};"))?;
        }
    }
    tx.execute_batch(TABLES)?;
    tx.execute_batch(
        "CREATE INDEX IF NOT EXISTS messages_topic ON messages(topic_id, id);
         CREATE UNIQUE INDEX IF NOT EXISTS messages_forwarded ON messages(forwarded_from, topic_id)
           WHERE forwarded_from IS NOT NULL;",
    )?;
    tx.commit()?;
    Ok(())
}

/// A copy of the whole database at `to` (which must not exist yet).
pub(super) fn copy_to(conn: &Connection, to: &Path) -> Result<()> {
    conn.execute("VACUUM INTO ?", [to.to_string_lossy()])
        .with_context(|| format!("backing up the database to {}", to.display()))?;
    Ok(())
}

/// The member as it is in one conversation: `sessions` over the members row.
fn sit(r: &Row, mut m: Member, topic: i64) -> rusqlite::Result<Member> {
    m.topic = topic;
    m.session_id = r.get("session_id")?;
    m.status = r.get("status")?;
    m.activity = r.get("activity")?;
    m.action = r.get::<_, Option<String>>("action")?.and_then(|a| serde_json::from_str(&a).ok());
    m.cursor = r.get("cursor")?;
    m.waiting = r.get::<_, Option<String>>("waiting")?.and_then(|w| serde_json::from_str(&w).ok());
    Ok(m)
}

impl Store {
    pub fn backup(&self, to: &Path) -> Result<()> {
        copy_to(&self.conn, to)
    }

    // ------------------------------------------------------------ conversations

    /// The table and row a conversation's state is in: (table, `WHERE`), for `?1` = member, `?2` = topic.
    pub(super) fn seat_row(&self, seat: Seat) -> Result<(&'static str, &'static str)> {
        if seat.topic == 0 {
            return Ok(("members", "id = ?1 AND ?2 = 0 AND removed = 0"));
        }
        self.conn.execute(
            "INSERT OR IGNORE INTO sessions (member_id, topic_id, created_at) VALUES (?, ?, ?)",
            params![seat.member, seat.topic, now()],
        )?;
        Ok(("sessions", "member_id = ?1 AND topic_id = ?2"))
    }

    /// The member in one of its conversations; one it has not had yet is idle and has read nothing.
    pub fn member_at(&self, seat: Seat) -> Result<Member> {
        let mut m = self.member(seat.member)?;
        if seat.topic == 0 {
            return Ok(m);
        }
        let found = self
            .conn
            .query_row("SELECT * FROM sessions WHERE member_id = ? AND topic_id = ?", [seat.member, seat.topic], |r| {
                sit(r, m.clone(), seat.topic)
            })
            .optional()?;
        if let Some(found) = found {
            return Ok(found);
        }
        m.topic = seat.topic;
        m.session_id = None;
        m.status = "idle".into();
        m.activity = String::new();
        m.action = None;
        m.cursor = 0;
        m.waiting = None;
        Ok(m)
    }

    /// Every conversation of a member: the desk's first.
    pub fn seats(&self, member_id: i64) -> Result<Vec<Member>> {
        let m = self.member(member_id)?;
        let mut st = self.conn.prepare("SELECT * FROM sessions WHERE member_id = ? ORDER BY topic_id")?;
        let rows = st.query_map([member_id], |r| sit(r, m.clone(), r.get("topic_id")?))?;
        let mut all = vec![m.clone()];
        for r in rows {
            all.push(r?);
        }
        Ok(all)
    }

    // ------------------------------------------------------------ topics

    /// The topic a card belongs to: itself, or the card it is a subtask of. 0 when the group has no
    /// forum mode.
    pub fn topic_of_card(&self, group_id: i64, card: i64) -> Result<i64> {
        self.conn
            .query_row(
                "SELECT CASE WHEN g.topics_on THEN COALESCE(c.parent, c.id) ELSE 0 END
                 FROM cards c JOIN groups g ON g.id = c.group_id WHERE c.group_id = ? AND c.id = ?",
                [group_id, card],
                |r| r.get(0),
            )
            .optional()?
            .with_context(|| format!("no card #{card}"))
    }

    /// Checks that `topic` can hold messages: a top-level card of a group in forum mode, or the desk.
    pub fn check_topic(&self, group: &Group, topic: i64) -> Result<()> {
        if topic == 0 {
            return Ok(());
        }
        if !group.topics_on {
            bail!("this group has no topics (forum mode is off)");
        }
        let parent: Option<i64> = self
            .conn
            .query_row("SELECT parent FROM cards WHERE group_id = ? AND id = ?", [group.id, topic], |r| r.get(0))
            .optional()?
            .with_context(|| format!("no topic #{topic}"))?;
        if let Some(p) = parent {
            bail!("#{topic} is a subtask of #{p}: it has no conversation of its own, write in topic #{p}");
        }
        Ok(())
    }

    /// Whether anything was said in the topic, or a member has a conversation there.
    pub(super) fn topic_in_use(&self, topic: i64) -> Result<bool> {
        Ok(self
            .conn
            .prepare(
                "SELECT 1 FROM messages WHERE topic_id = ?1 AND kind != 'system'
                 UNION ALL SELECT 1 FROM sessions WHERE topic_id = ?1",
            )?
            .exists([topic])?)
    }

    pub fn set_sections(&self, group_id: i64, sections: &[Section]) -> Result<Group> {
        if sections.iter().any(|s| s.name.trim().is_empty()) {
            bail!("a section needs a name");
        }
        let tx = self.conn.unchecked_transaction()?;
        tx.execute(
            "UPDATE groups SET sections = ? WHERE id = ?",
            params![serde_json::to_string(sections)?, group_id],
        )?;
        // topics of a section that is gone have none
        tx.execute(
            "UPDATE cards SET section = NULL WHERE group_id = ?1 AND section IS NOT NULL AND section NOT IN
               (SELECT json_extract(value, '$.id') FROM groups, json_each(groups.sections) WHERE groups.id = ?1)",
            [group_id],
        )?;
        tx.commit()?;
        self.group(group_id)
    }

    /// Forum mode on. The first time, the chat so far becomes history: its open decisions are asked
    /// again at the desk, where they can be answered. What is pending goes to the topic of its card,
    /// or stays at the desk. Returns the decisions asked again.
    pub fn topics_enable(&self, group_id: i64, sections: &[Section]) -> Result<Vec<Message>> {
        let tx = self.conn.unchecked_transaction()?;
        let group = self.group(group_id)?;
        if group.topics_on {
            return Ok(vec![]);
        }
        // by the rule in force until now
        let open: Vec<i64> = self.open_asks(group_id)?.iter().map(|a| a.id).collect();
        self.record_answers(group_id, &open)?;
        let mut again = vec![];
        if group.topics_from.is_none() {
            let upto = self.max_message_id(group_id)?;
            tx.execute("UPDATE groups SET topics_from = ? WHERE id = ?", [upto, group_id])?;
            for id in open {
                again.push(self.ask_again(group_id, id)?);
            }
        }
        if group.sections.is_empty() {
            self.conn.execute(
                "UPDATE groups SET sections = ? WHERE id = ?",
                params![serde_json::to_string(sections)?, group_id],
            )?;
        }
        tx.execute(
            "UPDATE wakeups SET topic_id = COALESCE((SELECT COALESCE(c.parent, c.id) FROM cards c WHERE c.id = card), 0)
             WHERE group_id = ? AND topic_id = 0",
            [group_id],
        )?;
        tx.execute(
            "UPDATE messages SET topic_id = (SELECT COALESCE(c.parent, c.id) FROM cards c
                 WHERE c.group_id = messages.group_id
                   AND c.id = COALESCE(json_extract(meta, '$.params.next'), json_extract(meta, '$.params.id'),
                                       json_extract(meta, '$.params.card')))
             WHERE group_id = ?1 AND kind = 'system' AND topic_id IS NULL
               AND id IN (SELECT message_id FROM inbox WHERE acked = 0)",
            [group_id],
        )?;
        tx.execute("UPDATE groups SET topics_on = 1 WHERE id = ?", [group_id])?;
        tx.commit()?;
        Ok(again)
    }

    /// Forum mode off: one chat again, on the members' long-lived conversations. Refused while a
    /// topic's turn runs. The open decisions are asked again at the end of the chat, so that the
    /// rule of a chat without topics (and of an older daemon) finds exactly these open.
    pub fn topics_disable(&self, group_id: i64) -> Result<Vec<Message>> {
        let tx = self.conn.unchecked_transaction()?;
        if !self.group(group_id)?.topics_on {
            return Ok(vec![]);
        }
        let busy = self
            .conn
            .prepare("SELECT 1 FROM runs WHERE group_id = ? AND status = 'running'")?
            .exists([group_id])?;
        if busy {
            bail!("members are still working in this group: wait for their turns to end, or stop them");
        }
        let open = self.open_asks(group_id)?;
        let mut again = vec![];
        for a in &open {
            again.push(self.ask_again(group_id, a.id)?);
        }
        tx.execute("UPDATE groups SET topics_on = 0 WHERE id = ?", [group_id])?;
        // a decision settled here that the old rule would still call open is one no more
        let keep: Vec<i64> = again.iter().map(|a| a.id).collect();
        for a in self.asks_open_by_reading(group_id)? {
            if !keep.contains(&a.id) {
                tx.execute("UPDATE messages SET kind = 'chat' WHERE id = ?", [a.id])?;
            }
        }
        // the members have not read the topics in their own conversation, and need not: what was
        // for them is still pending
        let upto = self.max_message_id(group_id)?;
        tx.execute("UPDATE members SET cursor = MAX(cursor, ?) WHERE group_id = ?", [upto, group_id])?;
        tx.commit()?;
        Ok(again)
    }

    /// Writes down what answered each decision the old rule counts as answered.
    fn record_answers(&self, group_id: i64, open: &[i64]) -> Result<()> {
        let mut st = self.conn.prepare(
            "SELECT a.id, (SELECT MIN(b.id) FROM messages b WHERE b.group_id = a.group_id AND b.sender = 'boss' AND b.id > a.id
                AND (b.reply_to = a.id OR (b.reply_to IS NULL AND (b.mentions = '[]' OR instr(b.mentions, '\"all\"') > 0
                     OR instr(b.mentions, '\"' || a.sender || '\"') > 0))))
             FROM messages a WHERE a.group_id = ? AND a.kind = 'ask' AND a.answered_by IS NULL",
        )?;
        let rows: Vec<(i64, Option<i64>)> =
            st.query_map([group_id], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<_>>()?;
        for (ask, by) in rows.into_iter().filter(|(ask, _)| !open.contains(ask)) {
            self.conn.execute("UPDATE messages SET answered_by = ? WHERE id = ?", params![by, ask])?;
        }
        Ok(())
    }

    /// The same decision as a new message at the desk; the old one points at it.
    fn ask_again(&self, group_id: i64, id: i64) -> Result<Message> {
        let a = self.message(group_id, id)?;
        let extra = MessageExtra { attachments: a.attachments, ask_options: a.ask, meta: a.meta, ..Default::default() };
        let new = self.insert_message(group_id, &a.sender, &a.text, &a.mentions, "ask", &extra)?;
        self.answer(id, new.id)?;
        Ok(new)
    }

    /// What a topic's change needs in forum mode: a conclusion to close it; a subtask becomes a
    /// topic only before it starts, and a topic with a conversation never becomes a subtask.
    pub(super) fn check_topic_change(&self, card: &Card, p: &CardPatch) -> Result<()> {
        let conclusion = p.conclusion.as_deref().unwrap_or(&card.conclusion).trim();
        let closes = p.status.as_deref() == Some("done") && card.status != "done";
        if closes && card.parent.is_none() && conclusion.is_empty() && card.merged_into.is_none() {
            bail!("topic #{} closes with its result: give it a conclusion (what came of it, five sentences at most)", card.id);
        }
        match p.parent {
            Some(0) if card.parent.is_some() && card.status != "todo" => {
                bail!("#{} has started: only a subtask not started yet becomes a topic of its own", card.id)
            }
            Some(to) if to != 0 && card.parent.is_none() && self.topic_in_use(card.id)? => {
                bail!("#{} has a conversation of its own: it cannot become a subtask", card.id)
            }
            _ => Ok(()),
        }
    }

    // ------------------------------------------------------------ posts

    /// Where a new message goes in its topic: (its own number as a post, the post it is a comment
    /// on). The opening post is number 1; what replies to a post is a comment under it, and opens a
    /// settled exchange again.
    pub(super) fn place(&self, kind: &str, extra: &MessageExtra) -> Result<(Option<i64>, Option<i64>)> {
        if extra.topic == 0 || !matches!(kind, "chat" | "ask") {
            return Ok((None, None));
        }
        if let Some(to) = extra.reply_to {
            let post: Option<i64> = self
                .conn
                .query_row(
                    "SELECT CASE WHEN floor IS NOT NULL THEN id ELSE floor_id END FROM messages WHERE id = ? AND topic_id = ?",
                    [to, extra.topic],
                    |r| r.get(0),
                )
                .optional()?
                .flatten();
            if let Some(post) = post {
                self.conn.execute("UPDATE messages SET settled = NULL WHERE id = ?", [post])?;
                return Ok((None, Some(post)));
            }
        }
        if extra.opening {
            return Ok((Some(1), None));
        }
        let last: i64 = self.conn.query_row(
            "SELECT COALESCE(MAX(floor), 1) FROM messages WHERE topic_id = ?",
            [extra.topic],
            |r| r.get(0),
        )?;
        Ok((Some(last + 1), None))
    }

    /// Folds the exchange under a post into its outcome.
    pub fn settle_post(&self, group_id: i64, id: i64, outcome: &str) -> Result<Message> {
        let m = self.message(group_id, id)?;
        let post = m.floor_id.unwrap_or(m.id);
        if m.floor.is_none() && m.floor_id.is_none() {
            bail!("message #{id} is not a post in a topic");
        }
        self.conn.execute("UPDATE messages SET settled = ? WHERE id = ?", params![outcome.trim(), post])?;
        self.message(group_id, post)
    }

    // ------------------------------------------------------------ relay budget

    /// Another member waking a member in a topic: counted for the topic and the group.
    pub fn charge_topic(&self, group_id: i64, topic: i64) -> Result<()> {
        self.conn.execute("UPDATE cards SET chain_used = chain_used + 1 WHERE id = ?", [topic])?;
        self.charge_chain(group_id)
    }

    /// (used, paused) of a topic.
    pub fn topic_chain(&self, topic: i64) -> Result<(i64, bool)> {
        let sql = "SELECT chain_used, paused FROM cards WHERE id = ?";
        Ok(self.conn.query_row(sql, [topic], |r| Ok((r.get(0)?, r.get(1)?)))?)
    }

    /// Marks the topic paused; false if it already was.
    pub fn pause_topic(&self, topic: i64) -> Result<bool> {
        Ok(self.conn.execute("UPDATE cards SET paused = 1 WHERE id = ? AND paused = 0", [topic])? > 0)
    }

    /// The boss spoke in the topic: its members may wake each other again.
    pub fn reset_topic_chain(&self, topic: i64) -> Result<()> {
        self.conn.execute("UPDATE cards SET chain_used = 0, paused = 0 WHERE id = ?", [topic])?;
        Ok(())
    }

    // ------------------------------------------------------------ decisions

    /// A decision is settled by this message.
    pub fn answer(&self, ask: i64, by: i64) -> Result<()> {
        self.conn.execute("UPDATE messages SET answered_by = ? WHERE id = ? AND kind = 'ask'", [by, ask])?;
        Ok(())
    }

    // ------------------------------------------------------------ filing

    /// Files a message of the desk in a topic: a copy there from the same sender, the original done
    /// for whoever had it pending. In one step, so a turn that fails after it does not file it
    /// twice; the same message goes to one topic once.
    pub fn forward(&self, group_id: i64, id: i64, topic: i64, to: &[Member]) -> Result<Message> {
        let tx = self.conn.unchecked_transaction()?;
        let copy = self.forward_in(group_id, id, topic, to)?;
        tx.commit()?;
        Ok(copy)
    }

    /// [`Store::forward`] in the caller's transaction.
    fn forward_in(&self, group_id: i64, id: i64, topic: i64, to: &[Member]) -> Result<Message> {
        let group = self.group(group_id)?;
        if topic == 0 {
            bail!("name the topic to file it in");
        }
        self.check_topic(&group, topic)?;
        let m = self.message(group_id, id)?;
        if m.topic == Some(topic) {
            bail!("message #{id} is in topic #{topic} already");
        }
        if m.kind != "chat" {
            bail!("only a chat message is filed (a decision is answered where it was asked)");
        }
        if group.topics_from.is_some_and(|from| id <= from) {
            bail!("message #{id} is history, from before forum mode");
        }
        if let Some(copy) = self.forwarded(id, Some(topic))?.first() {
            bail!("message #{id} was filed in #{topic} already (as #{copy})");
        }
        let extra = MessageExtra {
            attachments: m.attachments,
            meta: m.meta,
            topic,
            forwarded_from: Some(id),
            // (its sender's conversation is where it wrote it)
            from_topic: m.from_topic,
            ..Default::default()
        };
        let copy = self.insert_message(group_id, &m.sender, &m.text, &m.mentions, "chat", &extra)?;
        for x in to {
            self.wake_with(&self.member_at(Seat::new(x.id, topic))?, copy.id)?;
        }
        self.conn.execute("UPDATE inbox SET acked = 1 WHERE message_id = ?", [id])?;
        Ok(copy)
    }

    /// The copies of a message filed in topics (in `topic` only, when given).
    pub fn forwarded(&self, id: i64, topic: Option<i64>) -> Result<Vec<i64>> {
        let mut st = self
            .conn
            .prepare("SELECT id FROM messages WHERE forwarded_from = ?1 AND (?2 IS NULL OR topic_id = ?2) ORDER BY id")?;
        Ok(st.query_map(params![id, topic], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?)
    }

    /// Puts a topic's posts from the boss into another and closes it as merged there.
    pub fn merge_topic(&self, group_id: i64, from: i64, into: i64, to: &[Member]) -> Result<Vec<Message>> {
        let tx = self.conn.unchecked_transaction()?;
        let card = self.card(group_id, from)?;
        if !card.children.is_empty() {
            bail!("#{from} has subtasks: it cannot be merged into another topic");
        }
        let ids: Vec<i64> = {
            let mut st = self
                .conn
                .prepare("SELECT id FROM messages WHERE topic_id = ? AND sender = 'boss' AND kind = 'chat' ORDER BY id")?;
            st.query_map([from], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?
        };
        if ids.is_empty() {
            bail!("#{from} has nothing from the boss to merge");
        }
        let mut copies = vec![];
        for id in ids {
            copies.push(self.forward_in(group_id, id, into, to)?);
        }
        tx.execute("UPDATE cards SET merged_into = ? WHERE id = ?", [into, from])?;
        self.apply(group_id, from, &CardPatch { status: Some("done".into()), ..Default::default() })?;
        tx.commit()?;
        Ok(copies)
    }

    /// A topic's messages after `after`, oldest first.
    pub fn topic_messages(&self, group_id: i64, topic: i64, after: i64, limit: i64) -> Result<Vec<Message>> {
        let mut st = self.conn.prepare(&format!(
            "SELECT * FROM (SELECT m.* FROM messages m JOIN groups g ON g.id = m.group_id
               WHERE m.group_id = ?1 AND {TOPIC} = ?2 AND m.id > ?3 AND m.kind != 'note' ORDER BY m.id DESC LIMIT ?4)
             ORDER BY id"
        ))?;
        Ok(st.query_map([group_id, topic, after, limit], message_row)?.collect::<rusqlite::Result<_>>()?)
    }
}
