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
mod runs;
mod schema;
mod threads;
pub mod tokens;
mod wakeups;
mod work;
use runs::run_row;
pub use work::MergedFolder;

pub use im::{Asked, Said, Who};
pub use now::AtWork;
pub use plan::kept_links;

pub struct Store {
    conn: Connection,
}

/// A committed handoff to broadcast and, when the assignee is running, deliver live.
pub struct CardHandoff {
    pub message: Message,
    pub recipient: Option<i64>,
    pub revived: Option<Member>,
}

/// The id of the next line of a chat: messages and asides share one sequence (store/asides.rs).
const NEXT_ID: &str =
    "(SELECT max(coalesce((SELECT max(id) FROM messages), 0), coalesce((SELECT max(id) FROM asides), 0)) + 1)";

fn card_row(r: &Row) -> rusqlite::Result<Card> {
    let body: String = r.get("body")?;
    let ticks: Option<String> = r.get("ticks")?;
    let ticks = ticks.and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
    Ok(Card {
        id: r.get("id")?,
        group_id: r.get("group_id")?,
        title: r.get("title")?,
        outcome: crate::outcome::outcome(&body),
        checkpoints: crate::outcome::checkpoints(&body, &ticks),
        result: r.get::<_, Option<String>>("result")?.and_then(|o| serde_json::from_str(&o).ok()),
        body,
        body_left_out: false,
        status: r.get("status")?,
        flags: r.get::<_, String>("flags")?.split(',').filter(|f| !f.is_empty()).map(String::from).collect(),
        open: r.get::<_, Option<String>>("open")?.and_then(|o| serde_json::from_str(&o).ok()),
        // (an earlier version of Quattro takes a card up again without clearing it)
        dropped: r.get::<_, Option<String>>("dropped")?.filter(|_| r.get("status").is_ok_and(|s: String| s == "done")),
        asks: None,
        assignee: r.get("assignee")?,
        created_by: r.get("created_by")?,
        created_at: r.get("created_at")?,
        updated_at: r.get("updated_at")?,
        parent: r.get("parent")?,
        since: r.get("since")?,
        // the rest is filled from the other cards (Store::cards)
        children: vec![],
        after: vec![],
        waiting_on: vec![],
        unblocks: vec![],
        usage: None,
    })
}

/// Fields of a card that can be edited.
#[derive(Default, Clone, serde::Deserialize)]
pub struct CardPatch {
    pub title: Option<String>,
    pub body: Option<String>,
    pub status: Option<String>,
    /// Replaces the whole flag set.
    pub flags: Option<Vec<String>>,
    /// `Some("")` unassigns.
    pub assignee: Option<String>,
    /// Makes the card a subtask of this one; `Some(0)` makes it a card of its own again.
    pub parent: Option<i64>,
    /// Cards it waits on from now on.
    pub link: Option<Vec<i64>>,
    /// Cards it no longer waits on.
    pub unlink: Option<Vec<i64>>,
    /// Gives the card up, for this reason (store/plan.rs); nothing else of it changes with that.
    pub dropped: Option<String>,
    /// Handed back to the lead: what was not tried …
    pub not_tried: Option<String>,
    /// … and what Quattro knows about the work, in a few lines (crate::facts).
    #[serde(skip)]
    pub facts: Vec<String>,
}

/// A parent's status, from its children's: all done → done; any started (doing or done) → doing;
/// otherwise todo.
pub fn derived_status<'a>(children: impl IntoIterator<Item = &'a str>) -> &'static str {
    let (mut n, mut done, mut started) = (0, 0, false);
    for s in children {
        n += 1;
        done += usize::from(s == "done");
        started |= s != "todo";
    }
    match () {
        _ if n > 0 && done == n => "done",
        _ if started => "doing",
        _ => "todo",
    }
}

/// Whether `to` can be reached from `from` along `edges` (a → b: a waits on b, or a is the
/// parent of b, whose status waits on its children's).
pub(super) fn reaches(edges: &[(i64, i64)], from: i64, to: i64) -> bool {
    let mut seen = std::collections::HashSet::new();
    let mut todo = vec![from];
    while let Some(x) = todo.pop() {
        if x == to {
            return true;
        }
        if seen.insert(x) {
            todo.extend(edges.iter().filter(|(a, _)| *a == x).map(|(_, b)| *b));
        }
    }
    false
}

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

    /// A group's cards, with their subtasks and dependencies filled in.
    pub fn cards(&self, group_id: i64) -> Result<Vec<Card>> {
        self.list_cards(group_id, false)
    }

    /// The same without the bodies of those done: most of what an old group's cards weigh.
    pub fn cards_light(&self, group_id: i64) -> Result<Vec<Card>> {
        self.list_cards(group_id, true)
    }

    fn list_cards(&self, group_id: i64, light: bool) -> Result<Vec<Card>> {
        let mut st = self.conn.prepare(
            "SELECT id, group_id, title, body, status, flags, open, dropped, ticks, result, assignee, created_by, created_at, updated_at,
                    since, parent
             FROM cards WHERE group_id = ? ORDER BY id",
        )?;
        let mut cards: Vec<Card> = st.query_map([group_id], card_row)?.collect::<rusqlite::Result<_>>()?;
        for c in cards.iter_mut().filter(|c| light && c.status == "done") {
            c.body.clear();
            c.body_left_out = true;
        }
        let asks = self.asked_cards(group_id)?;
        let deps = self.deps(group_id)?;
        let status: HashMap<i64, String> = cards.iter().map(|c| (c.id, c.status.clone())).collect();
        let parents: Vec<(i64, i64)> = cards.iter().filter_map(|c| Some((c.parent?, c.id))).collect();
        for c in &mut cards {
            c.asks = asks.get(&c.id).copied();
            c.children = parents.iter().filter(|(p, _)| *p == c.id).map(|(_, k)| *k).collect();
            c.after = deps.iter().filter(|(x, _)| *x == c.id).map(|(_, a)| *a).collect();
            c.waiting_on = c.after.iter().copied().filter(|a| status.get(a).is_some_and(|s| s != "done")).collect();
            c.unblocks = deps.iter().filter(|(_, a)| *a == c.id).map(|(x, _)| *x).collect();
        }
        // what the turns on each card used; a parent's adds its subtasks'
        let mut st =
            self.conn.prepare("SELECT card_id, tokens FROM runs WHERE group_id = ? AND card_id IS NOT NULL")?;
        let mut own: HashMap<i64, CardUsage> = HashMap::new();
        for row in st.query_map([group_id], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, Option<String>>(1)?)))? {
            let (card, tokens) = row?;
            let u = own.entry(card).or_default();
            u.runs += 1;
            if let Some(t) = tokens.and_then(|t| serde_json::from_str::<Usage>(&t).ok()) {
                u.tokens.add(&t);
            }
        }
        for c in &mut cards {
            let mut total = own.get(&c.id).copied();
            for k in &c.children {
                if let Some(u) = own.get(k) {
                    let t = total.get_or_insert_default();
                    t.runs += u.runs;
                    t.tokens.add(&u.tokens);
                }
            }
            c.usage = total;
        }
        Ok(cards)
    }

    /// The group's dependencies: (card, the card it waits on).
    fn deps(&self, group_id: i64) -> Result<Vec<(i64, i64)>> {
        let mut st = self.conn.prepare(
            "SELECT d.card_id, d.after_id FROM card_deps d JOIN cards c ON c.id = d.card_id
             WHERE c.group_id = ? ORDER BY d.card_id, d.after_id",
        )?;
        Ok(st.query_map([group_id], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<_>>()?)
    }

    pub fn card(&self, group_id: i64, id: i64) -> Result<Card> {
        self.cards(group_id)?.into_iter().find(|c| c.id == id).with_context(|| format!("no card #{id}"))
    }

    /// Adds a card, as a subtask of `parent` and waiting on `after` when given.
    #[allow(clippy::too_many_arguments)]
    pub fn create_card(
        &self,
        group_id: i64,
        title: &str,
        body: &str,
        assignee: Option<&str>,
        by: &str,
        parent: Option<i64>,
        after: &[i64],
    ) -> Result<(Card, Option<CardHandoff>)> {
        let tx = self.conn.unchecked_transaction()?;
        let owner = assignee.map(|name| self.member_by_name(group_id, name)).transpose()?;
        let id = self.insert_card(group_id, title, body, owner.as_ref().map(|m| m.name.as_str()), by)?;
        let link = Some(after.to_vec()).filter(|a| !a.is_empty());
        self.apply(group_id, id, &CardPatch { parent, link, ..CardPatch::default() })?;
        let card = self.card(group_id, id)?;
        let handoff = if let Some(owner) = owner {
            let unfinished = crate::prompts::not_finished(&card, &self.cards(group_id)?);
            let notice = crate::coded::Notice::card_assigned_early(card.id, &card.title, &owner.name, unfinished);
            let extra = MessageExtra { meta: Some(notice.meta()), ..Default::default() };
            let message = self.insert_message(
                group_id,
                crate::model::SYSTEM,
                &notice.text,
                std::slice::from_ref(&owner.name),
                "system",
                &extra,
            )?;
            let recipient = (by != owner.name).then_some(owner.id);
            let revived = if recipient.is_some() { self.wake_with(&owner, message.id)? } else { None };
            Some(CardHandoff { message, recipient, revived })
        } else {
            None
        };
        tx.commit()?;
        Ok((card, handoff))
    }

    pub(super) fn insert_card(
        &self,
        group_id: i64,
        title: &str,
        body: &str,
        assignee: Option<&str>,
        by: &str,
    ) -> Result<i64> {
        let t = now();
        self.conn.execute(
            "INSERT INTO cards (group_id, title, body, assignee, created_by, created_at, updated_at, since) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            params![group_id, title, body, assignee, by, t, t, t],
        )?;
        let id = self.conn.last_insert_rowid();
        self.set_ticks(id, &[], body)?;
        Ok(id)
    }

    /// Keeps when the checkpoints of a card's text were met (`before`: as they were until now).
    fn set_ticks(&self, id: i64, before: &[crate::model::Checkpoint], body: &str) -> Result<()> {
        let ticks = crate::outcome::ticks(before, body, &now());
        let ticks = (!ticks.is_empty()).then(|| serde_json::to_string(&ticks)).transpose()?;
        self.conn.execute("UPDATE cards SET ticks = ? WHERE id = ?", params![ticks, id])?;
        Ok(())
    }

    /// Ticks checkpoints of a card, or adds one, in the text as it is at this moment.
    pub fn tick(&self, group_id: i64, id: i64, tick: &crate::outcome::Tick) -> Result<Card> {
        let card = self.card(group_id, id)?;
        let body = tick.apply(&card)?;
        if body != card.body {
            self.set_ticks(id, &card.checkpoints, &body)?;
            self.conn.execute("UPDATE cards SET body = ?, updated_at = ? WHERE id = ?", params![body, now(), id])?;
        }
        self.card(group_id, id)
    }

    pub fn update_card(&self, group_id: i64, id: i64, p: &CardPatch) -> Result<Card> {
        let tx = self.conn.unchecked_transaction()?;
        self.apply(group_id, id, p)?;
        tx.commit()?;
        self.card(group_id, id)
    }

    /// Checks and applies a change to a card (in the caller's transaction), then brings the
    /// parents' statuses in line.
    pub(super) fn apply(&self, group_id: i64, id: i64, p: &CardPatch) -> Result<()> {
        let cards = self.cards(group_id)?;
        let card = cards.iter().find(|c| c.id == id).with_context(|| format!("no card #{id}"))?;
        let find = |x: i64| cards.iter().find(|c| c.id == x).with_context(|| format!("no card #{x}"));
        if let Some(reason) = &p.dropped {
            self.drop_card(&cards, card, reason)?;
            return self.derive_parents(group_id);
        }
        if let Some(s) = &p.status
            && !crate::model::CARD_STATUSES.contains(&s.as_str())
        {
            bail!("unknown status {s:?} (use {})", crate::model::CARD_STATUSES.join(", "));
        }
        if let Some(fs) = &p.flags
            && let Some(bad) = fs.iter().find(|f| !crate::model::CARD_FLAGS.contains(&f.as_str()))
        {
            bail!("unknown flag {bad:?} (use {})", crate::model::CARD_FLAGS.join(", "));
        }
        if p.status.as_ref().is_some_and(|s| *s != card.status) && !card.children.is_empty() {
            return Err(coded(
                "card_parent_derived",
                json!({ "id": id, "children": card.children }),
                format!("#card-{id} has subtasks: it moves by itself as they move (move them instead)"),
            ));
        }

        // what waits on what: a → b (a waits on b, or a is b's parent); a new link must not close a loop
        let mut edges = self.deps(group_id)?;
        edges.extend(cards.iter().filter_map(|c| Some((c.parent?, c.id))));
        if let Some(parent) = p.parent.filter(|x| *x != 0 && Some(*x) != card.parent) {
            let pc = find(parent)?;
            if parent == id || pc.parent.is_some() {
                bail!("#card-{parent} is a subtask itself: subtasks go one level deep");
            }
            if !card.children.is_empty() {
                bail!("#card-{id} has subtasks of its own: it cannot become a subtask (one level deep)");
            }
            if reaches(&edges, id, parent) {
                bail!(
                    "#card-{id} cannot be a subtask of #card-{parent}: #card-{parent} would end up waiting on itself"
                );
            }
            edges.push((parent, id));
        }
        for &a in p.link.iter().flatten() {
            find(a)?;
            if a == id {
                bail!("#card-{id} cannot wait on itself");
            }
            if reaches(&edges, a, id) {
                bail!(
                    "#card-{id} cannot wait on #card-{a}: #card-{a} already waits on #card-{id} (directly or through others)"
                );
            }
            edges.push((id, a));
        }

        // Finishing a card settles everything that was pending on it.
        let flags = if p.status.as_deref() == Some("done") {
            Some(String::new())
        } else {
            p.flags.as_ref().map(|fs| fs.join(","))
        };
        if let Some(f) = flags {
            self.conn.execute("UPDATE cards SET flags = ? WHERE id = ?", params![f, id])?;
        }
        if p.status.as_deref() == Some("done") {
            self.conn.execute("UPDATE cards SET open = NULL WHERE id = ?", [id])?;
        } else if p.status.is_some() {
            self.conn.execute("UPDATE cards SET dropped = NULL WHERE id = ?", [id])?;
        }
        if p.status.as_deref().is_some_and(|s| s != "done" && s != card.status) {
            self.set_card_result(id, None)?;
        }
        let body = p.body.as_deref().map(|b| crate::outcome::keep(&card.checkpoints, b));
        if let Some(b) = &body {
            self.set_ticks(id, &card.checkpoints, b)?;
        }
        let fields: [(&str, Option<Option<&str>>); 4] = [
            ("title", p.title.as_deref().map(Some)),
            ("body", body.as_deref().map(Some)),
            ("status", p.status.as_deref().map(Some)),
            ("assignee", p.assignee.as_deref().map(|a| Some(a).filter(|a| !a.is_empty()))),
        ];
        for (col, value) in fields {
            if let Some(v) = value {
                self.conn.execute(&format!("UPDATE cards SET {col} = ? WHERE id = ?"), params![v, id])?;
            }
        }
        let moved = p.status.as_ref().is_some_and(|s| *s != card.status)
            || p.assignee.as_deref().is_some_and(|a| a != card.assignee.as_deref().unwrap_or_default());
        if moved {
            self.conn.execute("UPDATE cards SET since = ? WHERE id = ?", params![now(), id])?;
        }
        if let Some(parent) = p.parent {
            self.conn
                .execute("UPDATE cards SET parent = ? WHERE id = ?", params![Some(parent).filter(|x| *x != 0), id])?;
        }
        for a in p.link.iter().flatten() {
            self.conn.execute("INSERT OR IGNORE INTO card_deps (card_id, after_id) VALUES (?, ?)", params![id, a])?;
        }
        for a in p.unlink.iter().flatten() {
            self.conn.execute("DELETE FROM card_deps WHERE card_id = ? AND after_id = ?", params![id, a])?;
        }
        self.conn.execute("UPDATE cards SET updated_at = ? WHERE id = ?", params![now(), id])?;
        self.derive_parents(group_id)
    }

    /// Brings every parent's status in line with its children's.
    fn derive_parents(&self, group_id: i64) -> Result<()> {
        let cards = self.cards(group_id)?;
        for c in cards.iter().filter(|c| !c.children.is_empty()) {
            let children: Vec<&Card> = cards.iter().filter(|k| k.parent == Some(c.id)).collect();
            let status = derived_status(children.iter().map(|k| k.status.as_str()));
            // given up, not finished, when all of them were, or when it was dropped itself
            let all = children[0].dropped.as_ref().filter(|_| children.iter().all(|k| k.dropped.is_some()));
            let dropped = all.or(c.dropped.as_ref()).filter(|_| status == "done");
            if status != c.status || dropped.is_some() != c.dropped.is_some() {
                // a finished parent settles its flags too, as any finished card
                let flags = if status == "done" { String::new() } else { c.flags.join(",") };
                self.conn.execute(
                    "UPDATE cards SET status = ?1, flags = ?2, updated_at = ?3, since = ?3, dropped = ?5 WHERE id = ?4",
                    params![status, flags, now(), c.id, dropped],
                )?;
                if c.status == "done" && status != "done" {
                    self.set_card_result(c.id, None)?;
                }
                if dropped.is_some() {
                    self.hand_on_waits(c.id)?;
                }
            }
        }
        Ok(())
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

    #[test]
    fn failed_handoff_rolls_back_the_card_and_message() {
        let (s, g, _) = setup();
        s.conn
            .execute_batch("CREATE TRIGGER fail_route BEFORE INSERT ON inbox BEGIN SELECT RAISE(ABORT, 'test'); END;")
            .unwrap();
        assert!(s.create_card(g.id, "t", "", Some("lead"), "boss", None, &[]).is_err());
        assert!(s.cards(g.id).unwrap().is_empty());
        assert_eq!(s.max_message_id(g.id).unwrap(), 0);
    }

    #[test]
    fn card_patch() {
        let (s, g, _) = setup();
        let (c, _) = s.create_card(g.id, "t", "", Some("lead"), "lead", None, &[]).unwrap();
        let c = s
            .update_card(
                g.id,
                c.id,
                &CardPatch { status: Some("doing".into()), assignee: Some("".into()), ..Default::default() },
            )
            .unwrap();
        assert_eq!(c.status, "doing");
        assert_eq!(c.assignee, None);
        assert!(s.update_card(g.id, c.id, &CardPatch { status: Some("nope".into()), ..Default::default() }).is_err());
        assert!(s.update_card(g.id, c.id, &CardPatch { status: Some("review".into()), ..Default::default() }).is_err());
        let c = s
            .update_card(
                g.id,
                c.id,
                &CardPatch { flags: Some(vec!["needs".into(), "blocked".into()]), ..Default::default() },
            )
            .unwrap();
        assert_eq!(c.flags, ["needs", "blocked"]);
        assert!(
            s.update_card(g.id, c.id, &CardPatch { flags: Some(vec!["late".into()]), ..Default::default() }).is_err()
        );
        let c = s.update_card(g.id, c.id, &CardPatch { status: Some("done".into()), ..Default::default() }).unwrap();
        assert!(c.flags.is_empty());
    }

    fn code(e: anyhow::Error) -> Option<&'static str> {
        e.downcast_ref::<crate::coded::Coded>().map(|c| c.code)
    }

    fn mv(s: &Store, g: &Group, id: i64, status: &str) -> Result<Card> {
        s.update_card(g.id, id, &CardPatch { status: Some(status.into()), ..Default::default() })
    }

    #[test]
    fn a_parent_follows_its_subtasks() {
        let (s, g, _) = setup();
        let (p, _) = s.create_card(g.id, "goal", "", None, "lead", None, &[]).unwrap();
        let (a, _) = s.create_card(g.id, "a", "", None, "lead", Some(p.id), &[]).unwrap();
        let (b, _) = s.create_card(g.id, "b", "", None, "lead", Some(p.id), &[]).unwrap();
        let card = |id| s.card(g.id, id).unwrap();
        assert_eq!(card(p.id).children, [a.id, b.id]);
        assert_eq!(card(a.id).parent, Some(p.id));
        assert_eq!(card(p.id).status, "todo");
        mv(&s, &g, a.id, "doing").unwrap();
        assert_eq!(card(p.id).status, "doing");
        mv(&s, &g, a.id, "done").unwrap();
        assert_eq!(card(p.id).status, "doing", "one of two done: started");
        mv(&s, &g, b.id, "done").unwrap();
        assert_eq!(card(p.id).status, "done");
        mv(&s, &g, b.id, "doing").unwrap();
        assert_eq!(card(p.id).status, "doing", "a subtask reopened reopens its parent");
        // never by hand
        assert_eq!(code(mv(&s, &g, p.id, "done").unwrap_err()), Some("card_parent_derived"));
        // a subtask taken out: the parent follows the ones left
        let none = CardPatch { parent: Some(0), ..Default::default() };
        assert_eq!(s.update_card(g.id, b.id, &none).unwrap().parent, None);
        assert_eq!(card(p.id).status, "done");
        assert_eq!(derived_status(["todo", "todo"]), "todo");
    }

    #[test]
    fn subtasks_go_one_level_deep() {
        let (s, g, _) = setup();
        let (p, _) = s.create_card(g.id, "goal", "", None, "lead", None, &[]).unwrap();
        let (a, _) = s.create_card(g.id, "a", "", None, "lead", Some(p.id), &[]).unwrap();
        assert!(s.create_card(g.id, "a1", "", None, "lead", Some(a.id), &[]).is_err());
        let (other, _) = s.create_card(g.id, "other", "", None, "lead", None, &[]).unwrap();
        let under = CardPatch { parent: Some(other.id), ..Default::default() };
        assert!(s.update_card(g.id, p.id, &under).is_err(), "a parent cannot become a subtask");
        assert!(s.create_card(g.id, "x", "", None, "lead", Some(999), &[]).is_err());
        assert_eq!(s.cards(g.id).unwrap().len(), 3, "a refused card is not half made");
    }

    #[test]
    fn dependencies_cannot_loop() {
        let (s, g, _) = setup();
        let (a, _) = s.create_card(g.id, "a", "", None, "lead", None, &[]).unwrap();
        let (b, _) = s.create_card(g.id, "b", "", None, "lead", None, &[a.id]).unwrap();
        let (c, _) = s.create_card(g.id, "c", "", None, "lead", None, &[b.id]).unwrap();
        let link =
            |id: i64, to: i64| s.update_card(g.id, id, &CardPatch { link: Some(vec![to]), ..Default::default() });
        assert!(link(a.id, c.id).is_err(), "a → c → b → a");
        assert!(link(a.id, a.id).is_err());
        assert!(link(c.id, a.id).is_ok(), "no loop: c waits on a twice over");
        assert_eq!(s.card(g.id, c.id).unwrap().after, [a.id, b.id]);
        assert_eq!(s.card(g.id, a.id).unwrap().unblocks, [b.id, c.id]);
        // a subtask waiting on its own parent would wait forever
        let (p, _) = s.create_card(g.id, "goal", "", None, "lead", None, &[]).unwrap();
        let (k, _) = s.create_card(g.id, "k", "", None, "lead", Some(p.id), &[]).unwrap();
        assert!(link(k.id, p.id).is_err());
        let unlink = CardPatch { unlink: Some(vec![a.id]), ..Default::default() };
        assert_eq!(s.update_card(g.id, c.id, &unlink).unwrap().after, [b.id]);
    }

    #[test]
    fn a_waiting_card_can_start_and_says_what_is_not_finished() {
        let (s, g, _) = setup();
        let (a, _) = s.create_card(g.id, "a", "", None, "lead", None, &[]).unwrap();
        let (b, _) = s.create_card(g.id, "b", "", None, "lead", None, &[a.id]).unwrap();
        assert_eq!(s.card(g.id, b.id).unwrap().waiting_on, [a.id]);
        let b = mv(&s, &g, b.id, "doing").unwrap();
        assert_eq!((b.status.as_str(), &b.waiting_on[..]), ("doing", &[a.id][..]));
        let lines = crate::prompts::not_finished(&b, &s.cards(g.id).unwrap());
        assert_eq!(lines.len(), 1);
        let start = format!("not finished yet: #card-{} [todo] a (unassigned) · since ", a.id);
        assert!(lines[0].starts_with(&start), "{lines:?}");
        // only a new stage or another assignee counts for `since`
        s.conn.execute("UPDATE cards SET since = 'then'", []).unwrap();
        let renamed = CardPatch { title: Some("a2".into()), status: Some("todo".into()), ..Default::default() };
        assert_eq!(s.update_card(g.id, a.id, &renamed).unwrap().since.as_deref(), Some("then"));
        assert_ne!(mv(&s, &g, a.id, "done").unwrap().since.as_deref(), Some("then"));
        assert!(s.card(g.id, b.id).unwrap().waiting_on.is_empty());
    }
}
