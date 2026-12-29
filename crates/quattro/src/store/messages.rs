//! Chat message storage, open questions, unread counts and history searches.

use std::collections::HashMap;

use anyhow::{Context, Result};
use rusqlite::{OptionalExtension, Row, params};

use super::{NEXT_ID, Store};
use crate::coded::Notice;
use crate::model::{Answer, Ask, Card, Member, Message, MessageKind, SYSTEM, now};

pub(super) fn message_row(r: &Row) -> rusqlite::Result<Message> {
    let mentions: String = r.get("mentions")?;
    Ok(Message {
        id: r.get("id")?,
        group_id: r.get("group_id")?,
        sender: r.get("sender")?,
        text: r.get("text")?,
        mentions: serde_json::from_str(&mentions).unwrap_or_default(),
        kind: r.get::<_, String>("kind")?.into(),
        reply_to: r.get("reply_to")?,
        attachments: serde_json::from_str(&r.get::<_, String>("attachments")?).unwrap_or_default(),
        meta: r.get::<_, Option<String>>("meta")?.and_then(|m| serde_json::from_str(&m).ok()),
        created_at: r.get("created_at")?,
        run_id: r.get("run_id")?,
        ask: r.get::<_, Option<String>>("ask")?.and_then(|a| serde_json::from_str(&a).ok()),
        answer: r.get::<_, Option<String>>("answer")?.and_then(|a| serde_json::from_str(&a).ok()),
    })
}

/// A notice saved with whom it is for, still to be made known (App::told).
pub struct Told {
    pub msg: Message,
    pub to: Vec<i64>,
    /// Those who had stopped and are there again.
    pub woken: Vec<Member>,
}

/// What the app shows of a chat: anything but notes, which are for members.
const SHOWN: &str = "kind != 'note'";

/// A message member `?3` may see: anything but a note for others (crate::work::alerts).
const MINE: &str = "(kind != 'note' OR instr(mentions, '\"' || ?3 || '\"') > 0)";

/// Optional parts of a message beyond its text.
#[derive(Default, Clone, serde::Deserialize)]
pub struct MessageExtra {
    pub reply_to: Option<i64>,
    #[serde(default)]
    pub attachments: Vec<String>,
    /// A decision request to the boss (`quattro ask`, lead only): kind `ask`.
    #[serde(default)]
    pub ask: bool,
    /// The card the decision is about (kept as `meta.card`; default: the asker's one card in progress).
    #[serde(default)]
    pub card: Option<i64>,
    /// A system notice's code and values (set by the daemon only, never read from a request).
    #[serde(skip)]
    pub meta: Option<serde_json::Value>,
    /// The scheduled wake this notice consumes along with its inbox delivery.
    #[serde(skip)]
    pub wakeups: Vec<crate::wakeups::Claim>,
    /// A note for the members it names only (crate::work::alerts): kind `note`, never shown in the app.
    #[serde(skip)]
    pub note: bool,
    /// The lead pushes it to the boss on the group's IM channel (`quattro say|ask --im`).
    #[serde(default)]
    pub im: bool,
    /// Written on a paired computer (crate::remote): links name files there, not here, so none
    /// are copied in; attachments must already be the group's.
    #[serde(skip)]
    pub remote: bool,
    /// A decision's options (`quattro ask --option`), lettered A, B, C … in this order …
    #[serde(default)]
    pub options: Vec<String>,
    /// … and the letter of the one recommended.
    #[serde(default)]
    pub recommend: Option<String>,
    /// The boss answers the decision in `reply_to` with this option (its letter).
    #[serde(default)]
    pub choice: Option<String>,
    /// What a member says about the work, not only in the chat (crate::work).
    #[serde(default)]
    pub step: Option<crate::model::Said>,
    /// With a finished step: what was not tried …
    #[serde(default)]
    pub not_tried: Option<String>,
    /// … and what Quattro knows about the work, in a few lines (crate::checks::facts).
    #[serde(skip)]
    pub facts: Vec<String>,
    /// Set by the daemon (App::post): the sender's turn, the decision's options, the answer's choice.
    #[serde(skip)]
    pub run_id: Option<i64>,
    #[serde(skip)]
    pub ask_options: Option<Ask>,
    #[serde(skip)]
    pub answer: Option<Answer>,
}

impl Store {
    pub fn insert_message(
        &self,
        group_id: i64,
        sender: &str,
        text: &str,
        mentions: &[String],
        kind: MessageKind,
        extra: &MessageExtra,
    ) -> Result<Message> {
        self.conn.execute(
            &format!("INSERT INTO messages (id, group_id, sender, text, mentions, kind, reply_to, attachments, meta, created_at, run_id, ask, answer) VALUES ({NEXT_ID}, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"),
            params![
                group_id,
                sender,
                text,
                serde_json::to_string(mentions)?,
                kind.as_str(),
                extra.reply_to,
                serde_json::to_string(&extra.attachments)?,
                extra.meta.as_ref().map(ToString::to_string),
                now(),
                extra.run_id,
                extra.ask_options.as_ref().map(serde_json::to_string).transpose()?,
                extra.answer.as_ref().map(serde_json::to_string).transpose()?,
            ],
        )?;
        let id = self.conn.last_insert_rowid();
        Ok(self.conn.query_row("SELECT * FROM messages WHERE id = ?", [id], message_row)?)
    }

    /// A member's latest chat message in a group.
    pub fn last_message_from(&self, group_id: i64, sender: &str) -> Result<Option<Message>> {
        Ok(self
            .conn
            .query_row(
                "SELECT * FROM messages WHERE group_id = ? AND sender = ? AND kind = 'chat' ORDER BY id DESC LIMIT 1",
                params![group_id, sender],
                message_row,
            )
            .optional()?)
    }

    /// The boss's latest message in a group.
    pub fn last_boss_message(&self, group_id: i64) -> Result<Option<Message>> {
        Ok(self
            .conn
            .query_row(
                "SELECT * FROM messages WHERE group_id = ? AND sender = 'boss' ORDER BY id DESC LIMIT 1",
                [group_id],
                message_row,
            )
            .optional()?)
    }

    pub fn message(&self, group_id: i64, id: i64) -> Result<Message> {
        self.conn
            .query_row("SELECT * FROM messages WHERE group_id = ? AND id = ?", params![group_id, id], message_row)
            .optional()?
            .with_context(|| format!("no message #{id}"))
    }

    /// Open decision requests (kind `ask`), oldest first. One is answered by a reply to it, or by a
    /// plain boss message that reaches its asker (no `@`, `@all`, or `@asker`); a boss message to
    /// someone else, or a reply to another message, leaves it open.
    pub fn open_asks(&self, group_id: i64) -> Result<Vec<Message>> {
        let mut st = self.conn.prepare(
            "SELECT a.* FROM messages a WHERE a.group_id = ?1 AND a.kind = 'ask' AND NOT EXISTS
               (SELECT 1 FROM messages b WHERE b.group_id = ?1 AND b.sender = 'boss' AND b.id > a.id
                  AND (b.reply_to = a.id OR (b.reply_to IS NULL AND (b.mentions = '[]'
                       OR instr(b.mentions, '\"all\"') > 0 OR instr(b.mentions, '\"' || a.sender || '\"') > 0)
                       -- a plain message answers only the asker's latest question (an older one needs a reply to it)
                       AND NOT EXISTS (SELECT 1 FROM messages c WHERE c.group_id = ?1 AND c.kind = 'ask'
                                         AND c.sender = a.sender AND c.id > a.id AND c.id < b.id))))
             ORDER BY a.id",
        )?;
        let rows = st.query_map([group_id], message_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    /// The cards an open question to the boss is about, each with the newest one's message.
    pub fn asked_cards(&self, group_id: i64) -> Result<HashMap<i64, i64>> {
        let asks = self.open_asks(group_id)?;
        Ok(asks.iter().filter_map(|a| Some((a.meta.as_ref()?.get("card")?.as_i64()?, a.id))).collect())
    }

    /// The cards whose question to the boss is another one, or none, since `before`.
    pub fn asked_since(&self, group_id: i64, before: &HashMap<i64, i64>) -> Result<Vec<Card>> {
        let now = self.asked_cards(group_id)?;
        if now == *before {
            return Ok(vec![]);
        }
        Ok(self.cards(group_id)?.into_iter().filter(|c| now.get(&c.id) != before.get(&c.id)).collect())
    }

    pub fn boss_waiting(&self, group_id: i64) -> Result<i64> {
        Ok(i64::try_from(self.open_asks(group_id)?.len())?)
    }

    /// Newest message that mentions the boss (an `@boss`, not a decision): drives the rail's "@" badge.
    pub fn last_boss_mention(&self, group_id: i64) -> Result<i64> {
        Ok(self.conn.query_row(
            "SELECT COALESCE(MAX(id), 0) FROM messages WHERE group_id = ? AND kind != 'system' AND sender != 'boss' AND mentions LIKE '%\"boss\"%'",
            [group_id],
            |r| r.get(0),
        )?)
    }

    /// The newest message the app shows (notes for members left out).
    pub fn last_shown_message_id(&self, group_id: i64) -> Result<i64> {
        Ok(self.conn.query_row(
            &format!("SELECT COALESCE(MAX(id), 0) FROM messages WHERE group_id = ? AND {SHOWN}"),
            [group_id],
            |r| r.get(0),
        )?)
    }

    pub fn max_message_id(&self, group_id: i64) -> Result<i64> {
        Ok(self
            .conn
            .query_row("SELECT COALESCE(MAX(id), 0) FROM messages WHERE group_id = ?", [group_id], |r| r.get(0))?)
    }

    /// Other senders' IDs within the latest page. Each desktop applies its own read marker.
    pub fn unread_ids(&self, group_id: i64, limit: i64) -> Result<Vec<i64>> {
        let mut st = self.conn.prepare(
            &format!("SELECT id FROM (SELECT id, sender FROM messages WHERE group_id = ? AND {SHOWN} ORDER BY id DESC LIMIT ?) WHERE sender != 'boss'"),
        )?;
        Ok(st.query_map(params![group_id, limit], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?)
    }

    /// Messages oldest first. `before` pages backwards; `limit` keeps the newest.
    pub fn messages(&self, group_id: i64, after: i64, before: Option<i64>, limit: i64) -> Result<Vec<Message>> {
        let mut st = self.conn.prepare(
            &format!("SELECT * FROM (SELECT * FROM messages WHERE group_id = ? AND id > ? AND id < ? AND {SHOWN} ORDER BY id DESC LIMIT ?) ORDER BY id"),
        )?;
        let before = before.unwrap_or(i64::MAX);
        Ok(st.query_map(params![group_id, after, before, limit], message_row)?.collect::<rusqlite::Result<_>>()?)
    }

    /// The newest messages before `before` whose text has `#card-N` or `#N` in it (a card's related
    /// messages, beyond what the app has loaded; it filters out `#N0`, code and the like itself).
    pub fn messages_naming(&self, group_id: i64, card: i64, before: Option<i64>, limit: i64) -> Result<Vec<Message>> {
        let mut st = self.conn.prepare(&format!(
            "SELECT * FROM (SELECT * FROM messages WHERE group_id = ? AND id < ? AND {SHOWN} \
             AND (instr(text, ?) > 0 OR instr(text, ?) > 0) ORDER BY id DESC LIMIT ?) ORDER BY id"
        ))?;
        let (long, short) = (format!("#card-{card}"), format!("#{card}"));
        let before = before.unwrap_or(i64::MAX);
        Ok(st
            .query_map(params![group_id, before, long, short, limit], message_row)?
            .collect::<rusqlite::Result<_>>()?)
    }

    /// The newest chat messages before `before` (app events left out) whose text or sender has `words`
    /// in it and, with `sender`, sent by exactly that name; oldest first: the app's search across the
    /// whole history, beyond what it has loaded. Case is ignored for ASCII letters in `words`; other
    /// scripts (Chinese) match as written.
    pub fn messages_matching(
        &self,
        group_id: i64,
        words: Option<&str>,
        sender: Option<&str>,
        before: Option<i64>,
        limit: i64,
    ) -> Result<Vec<Message>> {
        let mut st = self.conn.prepare(
            "SELECT * FROM (SELECT * FROM messages WHERE group_id = ?1 AND id < ?2 AND kind NOT IN ('system', 'note') \
             AND (?3 IS NULL OR instr(lower(text), lower(?3)) > 0 OR instr(lower(sender), lower(?3)) > 0) \
             AND (?4 IS NULL OR sender = ?4) ORDER BY id DESC LIMIT ?5) ORDER BY id",
        )?;
        let before = before.unwrap_or(i64::MAX);
        Ok(st
            .query_map(params![group_id, before, words, sender, limit], message_row)?
            .collect::<rusqlite::Result<_>>()?)
    }

    /// The newest messages after `after` not sent by `except`, oldest first: at most `limit`, and
    /// within about `max_bytes` of text (the newest one always).
    pub fn unseen(
        &self,
        group_id: i64,
        after: i64,
        except: &str,
        limit: i64,
        max_bytes: usize,
    ) -> Result<Vec<Message>> {
        let mut st = self
            .conn
            .prepare(&format!("SELECT * FROM messages WHERE group_id = ?1 AND id > ?2 AND sender != ?3 AND {MINE} ORDER BY id DESC LIMIT ?4"))?;
        let mut out = vec![];
        let mut bytes = 0;
        for m in st.query_map(params![group_id, after, except, limit], message_row)? {
            let m = m?;
            bytes += m.text.len();
            if bytes > max_bytes && !out.is_empty() {
                break;
            }
            out.push(m);
        }
        out.reverse();
        Ok(out)
    }

    /// A notice with those it wakes. Whoever changes something along with it does both in one transaction,
    /// then App::told.
    pub fn tell(&self, group_id: i64, notice: &Notice, to: &[&Member]) -> Result<Told> {
        let extra = MessageExtra { meta: Some(notice.meta()), ..MessageExtra::default() };
        let names: Vec<String> = to.iter().map(|m| m.name.clone()).collect();
        let msg = self.insert_message(group_id, SYSTEM, &notice.text, &names, MessageKind::System, &extra)?;
        let mut woken = vec![];
        for m in to {
            woken.extend(self.wake_with(m, msg.id)?);
        }
        Ok(Told { msg, to: to.iter().map(|m| m.id).collect(), woken })
    }

    /// Number of messages after `after`, not sent by `except`.
    pub fn count_unseen(&self, group_id: i64, after: i64, except: &str) -> Result<i64> {
        Ok(self.conn.query_row(
            &format!("SELECT COUNT(*) FROM messages WHERE group_id = ?1 AND id > ?2 AND sender != ?3 AND {MINE}"),
            params![group_id, after, except],
            |r| r.get(0),
        )?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::tests::setup;

    /// Unseen messages: the member's own are left out before the page is cut, and a page stays
    /// within its bytes (the newest message always comes).
    #[test]
    fn unseen_pages_skip_own_messages_and_stay_within_bytes() {
        let (s, g, _) = setup();
        let x = MessageExtra::default();
        let other = s.insert_message(g.id, "otto", "for you", &[], MessageKind::Chat, &x).unwrap();
        for i in 0..50 {
            s.insert_message(g.id, "kai", &format!("mine {i}"), &[], MessageKind::Chat, &x).unwrap();
        }
        let got = s.unseen(g.id, 0, "kai", 50, usize::MAX).unwrap();
        assert_eq!(got.iter().map(|m| m.id).collect::<Vec<_>>(), [other.id]);
        let big = "x".repeat(1000);
        let ids: Vec<i64> =
            (0..5).map(|_| s.insert_message(g.id, "otto", &big, &[], MessageKind::Chat, &x).unwrap().id).collect();
        let got = s.unseen(g.id, 0, "kai", 50, 2500).unwrap();
        assert_eq!(got.iter().map(|m| m.id).collect::<Vec<_>>(), ids[3..], "newest first, within the bytes");
        assert_eq!(s.unseen(g.id, 0, "kai", 50, 10).unwrap().len(), 1, "the newest even when larger");
    }

    #[test]
    fn a_cards_messages_are_found_past_any_page() {
        let (s, g, _) = setup();
        let say =
            |t: &str| s.insert_message(g.id, "boss", t, &[], MessageKind::Chat, &MessageExtra::default()).unwrap().id;
        let first = say("start #card-7 please");
        for _ in 0..5 {
            say("unrelated");
        }
        let short = say("#7 is done");
        say("#card-8 is next");
        let found: Vec<i64> = s.messages_naming(g.id, 7, None, 10).unwrap().iter().map(|m| m.id).collect();
        assert_eq!(found, [first, short]);
        let older: Vec<i64> = s.messages_naming(g.id, 7, Some(short), 10).unwrap().iter().map(|m| m.id).collect();
        assert_eq!(older, [first], "pages back from `before`");
    }

    #[test]
    fn a_search_finds_chat_messages_across_the_history() {
        let (s, g, _) = setup();
        let say = |t: &str, kind: &str| {
            s.insert_message(g.id, "boss", t, &[], kind.to_string().into(), &MessageExtra::default()).unwrap().id
        };
        let old = say("修复 Virtual List 的跳转", "chat");
        for _ in 0..5 {
            say("unrelated", "chat");
        }
        say("virtual list moved", "system");
        let new = say("the VIRTUAL list again", "chat");
        let found = |w: &str, before| -> Vec<i64> {
            s.messages_matching(g.id, Some(w), None, before, 10).unwrap().iter().map(|m| m.id).collect()
        };
        assert_eq!(found("virtual list", None), [old, new], "any case, app events left out");
        assert_eq!(found("跳转", None), [old]);
        assert_eq!(found("virtual list", Some(new)), [old], "pages back from `before`");
        assert_eq!(found("boss", None).len(), 7, "by sender too");
        assert!(found("100%_", None).is_empty(), "the words are plain text, not a pattern");
    }

    #[test]
    fn a_search_can_keep_to_one_sender() {
        let (s, g, _) = setup();
        let say = |from: &str, t: &str, kind: &str| {
            s.insert_message(g.id, from, t, &[], kind.to_string().into(), &MessageExtra::default()).unwrap().id
        };
        let a1 = say("kai", "fixed the park timer", "chat");
        let b1 = say("kaiser", "fixed the build", "chat");
        let c1 = say("boss", "kai fixed it?", "chat");
        say("kai", "fixed: a system note", "system");
        let a2 = say("kai", "next: the search", "chat");
        let a3 = say("kai", "fixed the search", "chat");
        let found = |w: Option<&str>, from: Option<&str>, before| -> Vec<i64> {
            s.messages_matching(g.id, w, from, before, 10).unwrap().iter().map(|m| m.id).collect()
        };
        assert_eq!(found(Some("fixed"), Some("kai"), None), [a1, a3], "words and sender both hold");
        assert_eq!(found(Some("fixed"), None, None), [a1, b1, c1, a3], "without a sender, anyone's");
        assert_eq!(found(None, Some("kai"), None), [a1, a2, a3], "the exact name only, chat only");
        assert_eq!(found(None, Some("kai"), Some(a3)), [a1, a2], "pages back from `before`");
        assert_eq!(s.messages_matching(g.id, None, Some("kai"), None, 2).unwrap().len(), 2, "the newest `limit`");
        assert_eq!(found(None, Some("kai"), Some(a2)), [a1]);
        assert!(found(None, Some("nobody"), None).is_empty(), "an unknown sender finds nothing");
    }

    #[test]
    fn rail_unread_matches_the_filtered_message_page() {
        let (s, g, _) = setup();
        let mut marker = 0;
        for sender in ["lead", "boss", "lead", "other", "boss", "lead"] {
            let msg = s.insert_message(g.id, sender, "hello", &[], MessageKind::Chat, &Default::default()).unwrap();
            if marker == 0 {
                marker = msg.id;
            }
        }
        for seen in [0, marker, marker + 3, i64::MAX] {
            for limit in [1, 3, 8] {
                let recent = s.unread_ids(g.id, limit).unwrap();
                let page = s.messages(g.id, seen, None, limit).unwrap();
                assert_eq!(
                    recent.iter().filter(|&&id| id > seen).count(),
                    page.iter().filter(|m| m.sender != "boss").count()
                );
            }
        }
    }

    #[test]
    fn only_asks_wait_on_the_boss_until_answered() {
        let (s, g, _) = setup();
        let boss = vec!["boss".to_string()];
        let none = MessageExtra::default();
        // a plain @boss is a mention, not a decision
        s.insert_message(g.id, "lead", "@boss done", &boss, MessageKind::Chat, &none).unwrap();
        assert_eq!(s.boss_waiting(g.id).unwrap(), 0);
        let a = s.insert_message(g.id, "lead", "A or B?", &boss, MessageKind::Ask, &none).unwrap();
        let b = s.insert_message(g.id, "lead", "ship now?", &boss, MessageKind::Ask, &none).unwrap();
        assert_eq!(s.boss_waiting(g.id).unwrap(), 2);
        // replying to one answers only that one
        s.insert_message(
            g.id,
            "boss",
            "A",
            &[],
            MessageKind::Chat,
            &MessageExtra { reply_to: Some(a.id), ..Default::default() },
        )
        .unwrap();
        assert_eq!(s.boss_waiting(g.id).unwrap(), 1);
        // a boss message to someone else does not answer the lead's question
        s.insert_message(g.id, "boss", "@fe tweak it", &["fe".to_string()], MessageKind::Chat, &none).unwrap();
        assert_eq!(s.boss_waiting(g.id).unwrap(), 1);
        // a plain boss message (it goes to the lead) answers whatever is still open
        s.insert_message(g.id, "boss", "yes", &[], MessageKind::Chat, &none).unwrap();
        assert_eq!(s.boss_waiting(g.id).unwrap(), 0);
        assert!(s.last_boss_mention(g.id).unwrap() >= b.id);
        // with two open, a plain message answers the latest; the older one waits for a reply to it
        let c = s.insert_message(g.id, "lead", "name it?", &boss, MessageKind::Ask, &none).unwrap();
        s.insert_message(g.id, "lead", "port?", &boss, MessageKind::Ask, &none).unwrap();
        s.insert_message(g.id, "boss", "8080", &[], MessageKind::Chat, &none).unwrap();
        let open = s.open_asks(g.id).unwrap();
        assert_eq!(open.iter().map(|m| m.id).collect::<Vec<_>>(), [c.id]);
    }
}
