//! SQLite repository. Methods are small and synchronous; callers hold the
//! store behind a mutex for the duration of one logical operation.

use std::collections::HashMap;
use std::path::Path;

use anyhow::{Context, Result, bail};
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde_json::json;

use crate::coded::coded;

use crate::model::{Answer, Ask, Card, CardUsage, ContextUse, FormerMember, Group, Member, Message, Run, Usage, now};

pub use channels::{ChannelState, RemoteFocus};
mod asides;
mod cards;
mod channels;
pub mod figures;
use groups::{GROUPS, group_row};
pub use groups::CHAIN_BUDGET;
mod groups;
mod im;
mod inbox;
pub use leftovers::LeftoverRow;
mod leftovers;
use members::{MEMBER_COLS, member_row};
pub use members::MemberConfig;
mod members;
pub use messages::MessageExtra;
use messages::message_row;
mod messages;
mod names;
mod now;
mod pause;
mod plan;
mod ready;
mod relay;
use runs::run_row;
mod runs;
mod schema;
mod threads;
pub mod tokens;
mod wakeups;
mod work;
pub use cards::{CardHandoff, CardPatch, derived_status};
use cards::reaches;
pub use work::MergedFolder;

pub use im::{Asked, Said, Who};
pub use now::AtWork;
pub use plan::kept_links;

pub struct Store {
    conn: Connection,
}

/// The id of the next line of a chat: messages and asides share one sequence (store/asides.rs).
const NEXT_ID: &str =
    "(SELECT max(coalesce((SELECT max(id) FROM messages), 0), coalesce((SELECT max(id) FROM asides), 0)) + 1)";

/// How often what was saved is brought to the disk ([`keep_on_disk`]).
const ON_DISK_EVERY: std::time::Duration = std::time::Duration::from_secs(15);
/// The log is written into the database every so many times: its next entry begins it anew, and that
/// save waits for the disk, everybody behind it (100 ms and more while the disk is busy).
const INTO_DATABASE_EVERY: u32 = 4;

/// Brings what was saved to the disk while the daemon runs, beside the store: nobody waits for it but
/// the save after [`INTO_DATABASE_EVERY`]. (Without it the store does so itself, every 40,000 pages:
/// 160 MB, which 40 members at work do not write in between.)
pub fn keep_on_disk(path: &Path) -> Result<()> {
    let conn = Connection::open(path)?;
    let mut log = path.as_os_str().to_owned();
    log.push("-wal");
    std::thread::spawn(move || {
        for n in (1..=INTO_DATABASE_EVERY).cycle() {
            std::thread::sleep(ON_DISK_EVERY);
            let done = if n == INTO_DATABASE_EVERY { to_disk(&conn) } else { log_to_disk(Path::new(&log)) };
            if let Err(e) = done {
                eprintln!("quattro: bringing the database to the disk: {e:#}");
            }
        }
    });
    Ok(())
}

/// The log alone holds all that was saved. (SQLite keeps no locks on this file, which closing it here
/// would drop on a Mac.)
fn log_to_disk(log: &Path) -> Result<()> {
    Ok(std::fs::File::options().write(true).open(log)?.sync_data()?)
}

fn to_disk(conn: &Connection) -> Result<()> {
    // (waits for nobody: what is in use now is left for the next time)
    Ok(conn.query_row("PRAGMA wal_checkpoint(PASSIVE)", [], |_| Ok(()))?)
}

impl Store {
    pub(crate) fn atomic<T>(&self, change: impl FnOnce() -> Result<T>) -> Result<T> {
        let tx = self.conn.unchecked_transaction()?;
        let result = change()?;
        tx.commit()?;
        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// What is saved outlives a daemon that dies at once, and is on the disk after [`to_disk`] (a
    /// power cut keeps no more than that), with the store open and in use.
    #[test]
    fn what_is_saved_is_there_after_a_crash() {
        let dir = tempfile::tempdir().unwrap();
        let file = |n: &str| dir.path().join(n);
        let s = Store::open(&file("a.db")).unwrap();
        let mode = |p: &str| s.conn.query_row(&format!("PRAGMA {p}"), [], |r| r.get::<_, i64>(0)).unwrap();
        assert_eq!((mode("synchronous"), mode("wal_autocheckpoint")), (1, 40_000));
        let g = s.create_group("demo", "/p").unwrap();
        let say = |t: &str| s.insert_message(g.id, "boss", t, &[], "chat", &MessageExtra::default()).unwrap();
        // the files as they are now: what a killed daemon leaves
        let left = |to: &str, all: bool| {
            std::fs::copy(file("a.db"), file(to)).unwrap();
            if all {
                std::fs::copy(file("a.db-wal"), file(&format!("{to}-wal"))).unwrap();
            }
            let b = Store::open(&file(to)).unwrap();
            b.messages(g.id, 0, None, 10).unwrap().into_iter().map(|m| m.text).collect::<Vec<_>>()
        };
        say("one");
        assert_eq!(left("killed.db", true), ["one"]);
        to_disk(&Connection::open(file("a.db")).unwrap()).unwrap();
        assert_eq!(left("disk.db", false), ["one"]);
        say("two");
        log_to_disk(&file("a.db-wal")).unwrap();
        assert_eq!(left("later.db", true), ["one", "two"]);
    }

    pub(super) fn setup() -> (Store, Group, Member) {
        let s = Store::memory();
        let g = s.create_group("demo", "/tmp/demo").unwrap();
        let cfg = MemberConfig { engine: Some("claude".into()), ..Default::default() };
        let lead = s.create_member(g.id, "lead", true, &cfg).unwrap();
        (s, g, lead)
    }
}
