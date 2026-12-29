//! Cross-project messages, delivery receipts and queues for paired computers.

use anyhow::Result;
use rusqlite::params;

use super::{MessageExtra, Store};
use crate::model::{Member, Message, MessageKind, now};

impl Store {
    /// Notes a delivery as taken (`relay_received`): a repeat of it is skipped.
    pub fn mark_relay_received(&self, receipt: &str) -> Result<()> {
        self.conn.execute("INSERT OR IGNORE INTO relay_received VALUES (?)", [receipt])?;
        Ok(())
    }

    pub fn relay_received(&self, receipt: &str) -> Result<bool> {
        Ok(self.conn.prepare("SELECT 1 FROM relay_received WHERE receipt=?")?.exists([receipt])?)
    }

    pub fn receive_relay(
        &self,
        group: i64,
        sender: &str,
        text: &str,
        extra: &MessageExtra,
        receipt: Option<&str>,
    ) -> Result<(Message, i64, Option<Member>)> {
        let tx = self.conn.unchecked_transaction()?;
        let lead = self.lead(group)?;
        let msg =
            self.insert_message(group, sender, text, std::slice::from_ref(&lead.name), MessageKind::Chat, extra)?;
        self.route(lead.id, msg.id)?;
        let revived = if lead.status == "error" || lead.status == "stopped" {
            Some(self.set_status(lead.id, "idle", "")?)
        } else {
            None
        };
        if let Some(key) = receipt {
            tx.execute("INSERT INTO relay_received VALUES (?)", [key])?;
        }
        tx.commit()?;
        Ok((msg, lead.id, revived))
    }

    /// Holds a message for a paired guest computer until it acknowledges it; returns its id.
    pub fn relay_hold(&self, device_id: i64, payload: &serde_json::Value) -> Result<i64> {
        self.conn.execute(
            "INSERT INTO relay_out (device_id, payload, created_at) VALUES (?, ?, ?)",
            params![device_id, payload.to_string(), now()],
        )?;
        Ok(self.conn.last_insert_rowid())
    }

    /// The messages held for a guest computer, oldest first: (id, payload).
    pub fn relay_held(&self, device_id: i64) -> Result<Vec<(i64, serde_json::Value)>> {
        let mut st = self.conn.prepare("SELECT id, payload FROM relay_out WHERE device_id = ? ORDER BY id")?;
        let rows = st.query_map([device_id], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?;
        let mut out = vec![];
        for r in rows {
            let (id, p) = r?;
            out.push((id, serde_json::from_str(&p).unwrap_or_default()));
        }
        Ok(out)
    }

    pub fn held_payload(&self, device: i64, id: i64) -> Result<String> {
        Ok(self.conn.query_row(
            "SELECT payload FROM relay_out WHERE device_id=? AND id=?",
            params![device, id],
            |r| r.get(0),
        )?)
    }

    /// The guest computer has it: no longer held.
    pub fn relay_delivered(&self, device_id: i64, id: i64) -> Result<()> {
        self.conn.execute("DELETE FROM relay_out WHERE id = ? AND device_id = ?", params![id, device_id])?;
        Ok(())
    }

    /// A guest group wrote here: it can be answered (`quattro groups` lists it).
    pub fn relay_peer(&self, device_id: i64, group_name: &str, lead: &str) -> Result<()> {
        self.conn.execute(
            "INSERT INTO relay_peers (device_id, group_name, lead, last_at) VALUES (?, ?, ?, ?)
             ON CONFLICT (device_id, group_name) DO UPDATE SET lead = excluded.lead, last_at = excluded.last_at",
            params![device_id, group_name, lead, now()],
        )?;
        Ok(())
    }

    /// (device id, group name, lead) of every guest group that wrote here.
    pub fn relay_peers(&self) -> Result<Vec<(i64, String, String)>> {
        let mut st = self.conn.prepare("SELECT device_id, group_name, lead FROM relay_peers ORDER BY last_at DESC")?;
        let rows = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// A guest computer was removed: nothing is held for it or answered to it any more.
    pub fn relay_forget(&self, device_id: i64) -> Result<()> {
        self.conn.execute("DELETE FROM relay_out WHERE device_id = ?", [device_id])?;
        self.conn.execute("DELETE FROM relay_peers WHERE device_id = ?", [device_id])?;
        Ok(())
    }
}
