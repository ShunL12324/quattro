//! Phone channel state, the groups on each channel and outgoing pushes held for later.

use anyhow::Result;
use rusqlite::{OptionalExtension, params};

use super::{GROUPS, Store, group_row};
use crate::model::{Group, Message};

/// An IM channel's state (`im_channels`).
#[derive(Clone, Debug)]
pub struct ChannelState {
    pub channel: String,
    /// The login (driver-specific); `None` when logged out.
    pub auth: Option<serde_json::Value>,
    /// The boss's id on the channel.
    pub owner: Option<String>,
    /// Where the message stream continues.
    pub cursor: String,
    /// What a push needs from the boss's latest message.
    pub reply_token: Option<String>,
    /// When the boss last wrote (epoch ms).
    pub last_inbound_at: Option<i64>,
    /// Pushes since then.
    pub sent: i64,
    /// The channel refused a push: none until the boss writes again.
    pub window_closed: bool,
    /// The login expired.
    pub stale: bool,
    /// The group the boss writes to from the channel.
    pub focus: Option<i64>,
    /// … or a group on a paired computer (then it comes first).
    pub focus_remote: Option<RemoteFocus>,
    /// Ids of the boss's latest messages (a repeated delivery is skipped).
    pub recent: Vec<String>,
    /// The language of what the channel says itself (command replies, labels).
    pub lang: String,
}

/// A group on a paired computer the boss writes to from an IM channel (crate::im::remote).
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct RemoteFocus {
    /// The paired computer (`remote::HostEntry::id`) and the group's id there.
    pub host: i64,
    pub group: i64,
    pub name: String,
    pub computer: String,
    /// The project of a thread; `None` when it is one itself.
    #[serde(rename = "project", default)]
    pub project_id: Option<i64>,
    /// A project there can have threads (not on a computer with an older version).
    #[serde(default)]
    pub threads: bool,
    /// It has begun one ([`Group::split`]).
    #[serde(default)]
    pub split: bool,
    /// Its Headquarters passes messages on ([`Group::thread_tasks`]; not on every computer with an
    /// older version).
    #[serde(default)]
    pub tasks: bool,
}

impl Store {
    /// Puts the group on an IM channel (or none), its threads with it: it leaves any other channel
    /// it was on.
    pub fn set_group_channel(&self, project_id: i64, channel: Option<&str>) -> Result<Group> {
        self.conn
            .execute("UPDATE groups SET im_channel = ?1 WHERE id = ?2 OR project = ?2", params![channel, project_id])?;
        self.group(project_id)
    }

    /// The groups on an IM channel, by id (the boss writes to a group; a thread only pushes there).
    pub fn channel_groups(&self, channel: &str) -> Result<Vec<Group>> {
        let mut stmt = self.conn.prepare(&format!("{GROUPS} WHERE im_channel = ? AND project IS NULL ORDER BY id"))?;
        let rows = stmt.query_map([channel], group_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// A channel's state (a fresh one the first time).
    pub fn channel_state(&self, channel: &str) -> Result<ChannelState> {
        self.conn.execute("INSERT OR IGNORE INTO im_channels (id) VALUES (?)", [channel])?;
        Ok(self.conn.query_row("SELECT * FROM im_channels WHERE id = ?", [channel], |r| {
            Ok(ChannelState {
                channel: r.get("id")?,
                auth: r.get::<_, Option<String>>("auth")?.and_then(|a| serde_json::from_str(&a).ok()),
                owner: r.get("owner")?,
                cursor: r.get("cursor")?,
                reply_token: r.get("reply_token")?,
                last_inbound_at: r.get("last_inbound_at")?,
                sent: r.get("sent")?,
                window_closed: r.get("window_closed")?,
                stale: r.get("stale")?,
                focus: r.get("focus")?,
                focus_remote: r.get::<_, Option<String>>("focus_remote")?.and_then(|f| serde_json::from_str(&f).ok()),
                recent: serde_json::from_str(&r.get::<_, String>("recent")?).unwrap_or_default(),
                lang: r.get("lang")?,
            })
        })?)
    }

    pub fn save_channel_state(&self, s: &ChannelState) -> Result<()> {
        self.conn.execute(
            "UPDATE im_channels SET auth = ?, owner = ?, cursor = ?, reply_token = ?, last_inbound_at = ?, sent = ?,
             window_closed = ?, stale = ?, focus = ?, focus_remote = ?, recent = ?, lang = ? WHERE id = ?",
            params![
                s.auth.as_ref().map(serde_json::Value::to_string),
                s.owner,
                s.cursor,
                s.reply_token,
                s.last_inbound_at,
                s.sent,
                s.window_closed,
                s.stale,
                s.focus,
                s.focus_remote.as_ref().map(serde_json::to_string).transpose()?,
                serde_json::to_string(&s.recent)?,
                s.lang,
                s.channel
            ],
        )?;
        Ok(())
    }

    /// Holds a push back until the boss writes on the channel again.
    pub fn outbox_add(&self, channel: &str, group_id: i64, message_id: i64) -> Result<()> {
        self.conn.execute(
            "INSERT INTO im_outbox (channel, group_id, message_id) VALUES (?, ?, ?)",
            params![channel, group_id, message_id],
        )?;
        Ok(())
    }

    /// The pushes held back for a channel, oldest first: (entry id, group id, message id). They stay
    /// until [`Store::outbox_remove`] (once sent, or no longer to send).
    pub fn outbox(&self, channel: &str) -> Result<Vec<(i64, i64, i64)>> {
        let mut stmt =
            self.conn.prepare("SELECT id, group_id, message_id FROM im_outbox WHERE channel = ? ORDER BY id")?;
        Ok(stmt.query_map([channel], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.collect::<rusqlite::Result<_>>()?)
    }

    pub fn outbox_remove(&self, ids: &[i64]) -> Result<()> {
        let mut stmt = self.conn.prepare("DELETE FROM im_outbox WHERE id = ?")?;
        for id in ids {
            stmt.execute([id])?;
        }
        Ok(())
    }

    pub fn outbox_count(&self, channel: &str) -> Result<i64> {
        Ok(self.conn.query_row(
            "SELECT (SELECT COUNT(*) FROM im_outbox WHERE channel = ?1) + (SELECT COUNT(*) FROM im_outbox_remote WHERE channel = ?1)",
            [channel],
            |r| r.get(0),
        )?)
    }

    /// Holds a push from a group on a paired computer (the message with it: it is not here).
    pub fn outbox_remote_add(&self, channel: &str, group: &RemoteFocus, message: &Message) -> Result<()> {
        self.conn.execute(
            "INSERT INTO im_outbox_remote (channel, host, group_id, label, message) VALUES (?, ?, ?, ?, ?)",
            params![channel, group.host, group.group, serde_json::to_string(group)?, serde_json::to_string(message)?],
        )?;
        Ok(())
    }

    /// The held pushes from paired computers, oldest first: (entry id, group, message).
    pub fn outbox_remote(&self, channel: &str) -> Result<Vec<(i64, RemoteFocus, Message)>> {
        let mut stmt =
            self.conn.prepare("SELECT id, label, message FROM im_outbox_remote WHERE channel = ? ORDER BY id")?;
        let rows =
            stmt.query_map([channel], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)))?;
        let mut out = vec![];
        let mut unreadable = vec![];
        for row in rows {
            let (id, group, m) = row?;
            match (serde_json::from_str(&group), serde_json::from_str(&m)) {
                (Ok(group), Ok(m)) => out.push((id, group, m)),
                // (a newer version wrote it): dropped rather than holding up the rest
                _ => unreadable.push(id),
            }
        }
        self.outbox_remote_remove(&unreadable)?;
        Ok(out)
    }

    pub fn outbox_remote_remove(&self, ids: &[i64]) -> Result<()> {
        let mut stmt = self.conn.prepare("DELETE FROM im_outbox_remote WHERE id = ?")?;
        for id in ids {
            stmt.execute([id])?;
        }
        Ok(())
    }

    /// The paired computer whose IM channel the boss last wrote to this group from (crate::im::remote):
    /// (its device id, the channel).
    pub fn boss_im_device(&self, group_id: i64) -> Result<Option<(i64, String)>> {
        Ok(self
            .conn
            .query_row(
                "SELECT json_extract(meta, '$.device_id'), json_extract(meta, '$.via') FROM messages
                 WHERE group_id = ? AND sender = 'boss' AND json_extract(meta, '$.device_id') IS NOT NULL
                   AND json_extract(meta, '$.via') IS NOT NULL ORDER BY id DESC LIMIT 1",
                [group_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?)
    }
}
