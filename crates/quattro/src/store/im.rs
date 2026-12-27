//! What was said on an IM channel, and where it belongs (crate::im::threads): a quote is found by
//! it, and so is the chat a plain text goes on with. And what waits for the boss to say where it
//! goes.

use anyhow::Result;
use rusqlite::{OptionalExtension, params};

use super::Store;
use crate::model::Message;

/// How many of these are kept per channel.
const KEPT: i64 = 500;

/// Who said it: the boss, a lead (a push), or the channel itself (a receipt).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Who {
    Boss,
    Lead,
    Hub,
}

/// One thing said on a channel.
#[derive(Clone, Debug)]
pub struct Said {
    pub who: Who,
    /// The paired computer the chat is on, 0 for this one.
    pub host: i64,
    pub project_id: i64,
    pub group: i64,
    /// The message in that chat.
    pub message: Option<i64>,
    /// As it stood on the channel.
    pub text: String,
    /// The channel's own id for it, where it told one.
    pub ext: Option<String>,
}

/// The boss's messages (as the hub keeps them) not sent yet, and the chats offered for them.
pub struct Asked {
    pub at_ms: i64,
    pub items: String,
    pub offered: Vec<(i64, i64)>,
}

impl Store {
    pub fn im_say(&self, channel: &str, s: &Said) -> Result<()> {
        self.conn.execute(
            "INSERT INTO im_said (channel, who, host, project, group_id, message_id, text, ext) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            params![channel, s.who as i64, s.host, s.project_id, s.group, s.message, s.text, s.ext],
        )?;
        self.conn.execute(
            "DELETE FROM im_said WHERE channel = ?1 AND id <=
               (SELECT id FROM im_said WHERE channel = ?1 ORDER BY id DESC LIMIT 1 OFFSET ?2)",
            params![channel, KEPT],
        )?;
        Ok(())
    }

    /// The channel gave our own message back, with its id for it.
    pub fn im_echo(&self, channel: &str, text: &str, ext: &str) -> Result<()> {
        self.conn.execute(
            "UPDATE im_said SET ext = ?1 WHERE channel = ?2 AND who != 0 AND ext IS NULL AND substr(?3, 1, length(text)) = text",
            params![ext, channel, text],
        )?;
        Ok(())
    }

    /// What was said, the newest first.
    pub fn im_said(&self, channel: &str) -> Result<Vec<Said>> {
        let mut st = self.conn.prepare("SELECT * FROM im_said WHERE channel = ? ORDER BY id DESC")?;
        let rows = st.query_map([channel], |r| {
            Ok(Said {
                who: match r.get("who")? {
                    0i64 => Who::Boss,
                    1 => Who::Lead,
                    _ => Who::Hub,
                },
                host: r.get("host")?,
                project_id: r.get("project")?,
                group: r.get("group_id")?,
                message: r.get("message_id")?,
                text: r.get("text")?,
                ext: r.get("ext")?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Files that did not reach the boss though their message did, by name: until the boss is told.
    pub fn im_unsent(&self, channel: &str) -> Result<Vec<String>> {
        let names = self.conn.query_row("SELECT unsent FROM im_channels WHERE id = ?", [channel], |r| r.get(0));
        Ok(serde_json::from_str(&names.optional()?.unwrap_or_else(|| "[]".to_string())).unwrap_or_default())
    }

    pub fn set_im_unsent(&self, channel: &str, names: &[String]) -> Result<()> {
        let names = serde_json::to_string(names)?;
        self.conn.execute("UPDATE im_channels SET unsent = ? WHERE id = ?", params![names, channel])?;
        Ok(())
    }

    /// Another account is on the channel: nothing said before is in its chat.
    pub fn im_forget(&self, channel: &str) -> Result<()> {
        self.conn.execute("DELETE FROM im_said WHERE channel = ?", [channel])?;
        self.set_im_unsent(channel, &[])?;
        self.im_ask(channel, None)
    }

    /// Keeps the boss's messages until the boss says where they go (`None`: they went).
    pub fn im_ask(&self, channel: &str, asked: Option<&Asked>) -> Result<()> {
        self.conn.execute("DELETE FROM im_asked WHERE channel = ?", [channel])?;
        if let Some(a) = asked {
            self.conn.execute(
                "INSERT INTO im_asked (channel, at_ms, items, offered) VALUES (?, ?, ?, ?)",
                params![channel, a.at_ms, a.items, serde_json::to_string(&a.offered)?],
            )?;
        }
        Ok(())
    }

    pub fn im_asked(&self, channel: &str) -> Result<Option<Asked>> {
        Ok(self
            .conn
            .query_row("SELECT * FROM im_asked WHERE channel = ?", [channel], |r| {
                Ok(Asked {
                    at_ms: r.get("at_ms")?,
                    items: r.get("items")?,
                    offered: serde_json::from_str(&r.get::<_, String>("offered")?).unwrap_or_default(),
                })
            })
            .optional()?)
    }

    /// The boss's latest message in any chat of a project with threads; where it has none, in the
    /// group itself: the boss is in one place, whichever chat they last wrote in.
    pub fn last_boss_word(&self, group_id: i64) -> Result<Option<Message>> {
        let mut last = None;
        for id in self.chats_of(group_id)? {
            last = last.into_iter().chain(self.last_boss_message(id)?).max_by_key(|m: &Message| m.id);
        }
        Ok(last)
    }

    /// The paired computer (and its channel) the boss last wrote from in any of those chats.
    pub fn boss_im_device_of(&self, group_id: i64) -> Result<Option<(i64, String)>> {
        let own = self.boss_im_device(group_id)?;
        if own.is_some() {
            return Ok(own);
        }
        for id in self.chats_of(group_id)? {
            if let Some(d) = self.boss_im_device(id)? {
                return Ok(Some(d));
            }
        }
        Ok(None)
    }

    /// Main and its threads.
    fn chats_of(&self, group_id: i64) -> Result<Vec<i64>> {
        let project_id = self.group(group_id)?.project_id.unwrap_or(group_id);
        Ok(std::iter::once(project_id).chain(self.threads(project_id)?.into_iter().map(|t| t.id)).collect())
    }
}
