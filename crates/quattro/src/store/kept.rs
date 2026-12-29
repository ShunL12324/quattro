//! The note a member keeps on a task for itself (crate::work::kept): one per card, the newest only.

use anyhow::Result;
use rusqlite::{OptionalExtension, params};

use super::Store;
use crate::model::now;
use crate::work::kept::Kept;

impl Store {
    /// Puts the note in the place of the one before.
    pub fn keep(&self, card: i64, by: &str, text: &str) -> Result<()> {
        self.conn.execute(
            "INSERT OR REPLACE INTO kept (card, by, text, at) VALUES (?, ?, ?, ?)",
            params![card, by, text, now()],
        )?;
        Ok(())
    }

    pub fn kept(&self, card: i64) -> Result<Option<Kept>> {
        let row = |r: &rusqlite::Row| {
            Ok(Kept { by: r.get("by")?, text: r.get("text")?, at: r.get("at")?, moved: r.get("moved")? })
        };
        Ok(self.conn.query_row("SELECT * FROM kept WHERE card = ?", [card], row).optional()?)
    }
}
