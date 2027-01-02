//! Task records, assignment, checkpoints, dependency checks and parent progress.

use std::collections::HashMap;

use anyhow::{Context, Result, bail};
use rusqlite::{Row, params};
use serde_json::json;

use super::{MessageExtra, Store, runs::TURNS_ON_CARD};
use crate::coded::coded;
use crate::model::{Card, CardOpen, CardResult, CardUsage, Member, Message, MessageKind, Usage, now};
use crate::tasks::CardStatus;

/// A committed handoff to broadcast and, when the assignee is running, deliver live.
pub struct CardHandoff {
    pub message: Message,
    pub recipient: Option<i64>,
    pub revived: Option<Member>,
}

fn card_row(r: &Row) -> rusqlite::Result<Card> {
    let body: String = r.get("body")?;
    let ticks: Option<String> = r.get("ticks")?;
    let ticks = ticks.and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
    let status = CardStatus::from(r.get::<_, String>("status")?);
    let open = r.get::<_, Option<String>>("open")?.and_then(|o| serde_json::from_str::<CardOpen>(&o).ok());
    let result = r.get::<_, Option<String>>("result")?.and_then(|o| serde_json::from_str::<CardResult>(&o).ok());
    let (open_chat, result_chat) = (r.get("open_chat")?, r.get("result_chat")?);
    Ok(Card {
        id: r.get("id")?,
        group_id: r.get("group_id")?,
        title: r.get("title")?,
        outcome: crate::tasks::checkpoints::outcome(&body),
        checkpoints: crate::tasks::checkpoints::checkpoints(&body, &ticks),
        result: result.map(|x| CardResult { group_id: result_chat, ..x }),
        body,
        body_left_out: false,
        flags: r.get::<_, String>("flags")?.split(',').filter(|f| !f.is_empty()).map(String::from).collect(),
        open: open.map(|x| CardOpen { group_id: open_chat, ..x }),
        // (an earlier version of Quattro takes a card up again without clearing it)
        dropped: r.get::<_, Option<String>>("dropped")?.filter(|_| status == CardStatus::Done),
        archived: r.get::<_, Option<String>>("archived")?.filter(|_| status == CardStatus::Done),
        status,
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
    pub status: Option<CardStatus>,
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
    /// … and what Quattro knows about the work, in a few lines (crate::checks::facts).
    #[serde(skip)]
    pub facts: Vec<String>,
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

impl Store {
    /// A group's cards, with their subtasks and dependencies filled in.
    pub fn cards(&self, group_id: i64) -> Result<Vec<Card>> {
        self.list_cards(group_id, false)
    }

    /// The same without the bodies of those done: most of what an old group's cards weigh.
    pub fn cards_light(&self, group_id: i64) -> Result<Vec<Card>> {
        self.list_cards(group_id, true)
    }

    fn list_cards(&self, group_id: i64, light: bool) -> Result<Vec<Card>> {
        // (a message stays where it was said when its card is moved; its time: a removed one's number may be used again)
        let elsewhere = |said: &str| {
            format!(
                "(SELECT m.group_id FROM messages m WHERE m.id = json_extract(c.{said}, '$.message')
                  AND m.created_at = json_extract(c.{said}, '$.at') AND m.group_id != c.group_id)"
            )
        };
        let mut st = self.conn.prepare(&format!(
            "SELECT id, group_id, title, body, status, flags, open, dropped, archived, ticks, result, assignee, created_by, created_at, updated_at,
                    since, parent, {} AS open_chat, {} AS result_chat
             FROM cards c WHERE group_id = ? ORDER BY id",
            elsewhere("open"),
            elsewhere("result"),
        ))?;
        let mut cards: Vec<Card> = st.query_map([group_id], card_row)?.collect::<rusqlite::Result<_>>()?;
        for c in cards.iter_mut().filter(|c| light && c.status == CardStatus::Done) {
            c.body.clear();
            c.body_left_out = true;
        }
        let asks = self.asked_cards(group_id)?;
        let deps = self.deps(group_id)?;
        let status: HashMap<i64, CardStatus> = cards.iter().map(|c| (c.id, c.status.clone())).collect();
        let parents: Vec<(i64, i64)> = cards.iter().filter_map(|c| Some((c.parent?, c.id))).collect();
        for c in &mut cards {
            c.asks = asks.get(&c.id).copied();
            c.children = parents.iter().filter(|(p, _)| *p == c.id).map(|(_, k)| *k).collect();
            c.after = deps.iter().filter(|(x, _)| *x == c.id).map(|(_, a)| *a).collect();
            c.waiting_on =
                c.after.iter().copied().filter(|a| status.get(a).is_some_and(|s| *s != CardStatus::Done)).collect();
            c.unblocks = deps.iter().filter(|(_, a)| *a == c.id).map(|(x, _)| *x).collect();
        }
        // what the turns on each card used; a parent's adds its subtasks'
        let mut st =
            self.conn.prepare(&format!("SELECT c.id, r.tokens FROM cards c {TURNS_ON_CARD} WHERE c.group_id = ?"))?;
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
    #[expect(
        clippy::too_many_arguments,
        reason = "these are the fields and links written together when creating a card"
    )]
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
            let unfinished = crate::work::prompts::not_finished(&card, &self.cards(group_id)?);
            let notice = crate::coded::Notice::card_assigned_early(card.id, &card.title, &owner.name, unfinished);
            let extra = MessageExtra { meta: Some(notice.meta()), ..Default::default() };
            let message = self.insert_message(
                group_id,
                crate::model::SYSTEM,
                &notice.text,
                std::slice::from_ref(&owner.name),
                MessageKind::System,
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
        let ticks = crate::tasks::checkpoints::ticks(before, body, &now());
        let ticks = (!ticks.is_empty()).then(|| serde_json::to_string(&ticks)).transpose()?;
        self.conn.execute("UPDATE cards SET ticks = ? WHERE id = ?", params![ticks, id])?;
        Ok(())
    }

    /// Ticks checkpoints of a card, or adds one, in the text as it is at this moment.
    pub fn tick(&self, group_id: i64, id: i64, tick: &crate::tasks::checkpoints::Tick) -> Result<Card> {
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
        if let Some(CardStatus::Unknown(s)) = &p.status {
            let stages = CardStatus::ALL.each_ref().map(CardStatus::as_str).join(", ");
            bail!("unknown status {s:?} (use {stages})");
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

        if let Some(fs) = &p.flags {
            self.conn.execute("UPDATE cards SET flags = ? WHERE id = ?", params![fs.join(","), id])?;
        }
        let status = p.status.as_ref().unwrap_or(&card.status);
        if p.status.is_some() || p.flags.is_some() {
            self.set_stage(card, status, card.dropped.as_deref().filter(|_| *status == CardStatus::Done))?;
        }
        let body = p.body.as_deref().map(|b| crate::tasks::checkpoints::keep(&card.checkpoints, b));
        if let Some(b) = &body {
            self.set_ticks(id, &card.checkpoints, b)?;
        }
        let fields: [(&str, Option<Option<&str>>); 3] = [
            ("title", p.title.as_deref().map(Some)),
            ("body", body.as_deref().map(Some)),
            ("assignee", p.assignee.as_deref().map(|a| Some(a).filter(|a| !a.is_empty()))),
        ];
        for (col, value) in fields {
            if let Some(v) = value {
                self.conn.execute(&format!("UPDATE cards SET {col} = ? WHERE id = ?"), params![v, id])?;
            }
        }
        if p.assignee.as_deref().is_some_and(|a| a != card.assignee.as_deref().unwrap_or_default()) {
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

    /// Puts closed cards away, or takes them back (`back`): all of them or none, subtasks with their
    /// parent. Nothing else of a card changes, so it keeps the time it was closed.
    pub fn archive_cards(&self, group_id: i64, ids: &[i64], back: bool) -> Result<Vec<i64>> {
        let cards = self.cards(group_id)?;
        let mut all = vec![];
        for id in ids {
            let card = cards.iter().find(|c| c.id == *id).with_context(|| format!("no card #{id}"))?;
            if card.status != CardStatus::Done {
                bail!("#card-{id} is not closed: only finished or dropped cards are put away");
            }
            all.push(*id);
            all.extend(&card.children);
            // (one taken back is not left without the parent it is shown under)
            all.extend(card.parent.filter(|_| back));
        }
        all.sort_unstable();
        all.dedup();
        all.retain(|id| cards.iter().any(|c| c.id == *id && c.archived.is_some() == back));
        let at = (!back).then(now);
        let tx = self.conn.unchecked_transaction()?;
        for id in &all {
            tx.execute("UPDATE cards SET archived = ? WHERE id = ?", params![at, id])?;
        }
        tx.commit()?;
        Ok(all)
    }

    /// Puts a card (as it was until now) in a stage, given up when `dropped` says why: the one way to
    /// finish or reopen one, whoever does it. Finished, nothing is open or flagged on it any more.
    /// What came of it goes when it is given up, reopened, or moved back or on by hand; a parent that
    /// only follows its subtasks from one unfinished stage to another keeps it.
    pub(super) fn set_stage(&self, card: &Card, status: &CardStatus, dropped: Option<&str>) -> Result<()> {
        let done = *status == CardStatus::Done;
        let moved = *status != card.status;
        let again = moved && !done && (card.status == CardStatus::Done || card.children.is_empty());
        let since = moved || dropped.is_some() != card.dropped.is_some();
        self.conn.execute(
            "UPDATE cards SET status = ?2, dropped = ?3, updated_at = ?4,
                    since = CASE WHEN ?5 THEN ?4 ELSE since END,
                    flags = CASE WHEN ?6 THEN '' ELSE flags END,
                    open = CASE WHEN ?6 THEN NULL ELSE open END,
                    archived = CASE WHEN ?6 THEN archived ELSE NULL END,
                    result = CASE WHEN ?7 THEN NULL ELSE result END
             WHERE id = ?1",
            params![card.id, status.as_str(), dropped, now(), since, done, again || dropped.is_some()],
        )?;
        if dropped.is_some() && card.dropped.is_none() {
            self.hand_on_waits(card.id)?;
        }
        Ok(())
    }

    /// Brings every parent's status in line with its children's.
    fn derive_parents(&self, group_id: i64) -> Result<()> {
        let cards = self.cards(group_id)?;
        for c in cards.iter().filter(|c| !c.children.is_empty()) {
            let children: Vec<&Card> = cards.iter().filter(|k| k.parent == Some(c.id)).collect();
            let status = CardStatus::parent_of(children.iter().map(|k| &k.status));
            // given up, not finished, when all of them were, or when it was dropped itself
            let all = children[0].dropped.as_ref().filter(|_| children.iter().all(|k| k.dropped.is_some()));
            let dropped = all.or(c.dropped.as_ref()).filter(|_| status == CardStatus::Done);
            if status != c.status || dropped.is_some() != c.dropped.is_some() {
                self.set_stage(c, &status, dropped.map(String::as_str))?;
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Group;
    use crate::store::{members::MemberConfig, tests::setup};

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
    fn a_moved_card_keeps_the_turns_spent_on_it() {
        let (s, g, lead) = setup();
        let thread = s.begin_thread(g.id, "Footer", true, None).unwrap().id;
        let engine = MemberConfig { engine: Some(lead.engine.clone()), ..Default::default() };
        let there = s.create_member(thread, "ada", false, &engine).unwrap();
        let create = |title, parent| s.create_card(g.id, title, "", None, "lead", parent, &[]).unwrap().0.id;
        let (whole, stays) = (create("whole", None), create("stays", None));
        let part = create("part", Some(whole));
        let turn = |who: &Member, card, input| {
            let run = s.create_run(who, "log").unwrap().id;
            s.set_run_card(run, Some(card)).unwrap();
            s.set_run_usage(run, Some(&Usage { input, ..Default::default() }), None).unwrap();
            s.finish_run(run, "ok", None).unwrap();
            let ago = now_minus(input);
            s.conn.execute("UPDATE runs SET started_at = ? WHERE id = ?", params![ago, run]).unwrap();
        };
        let used = |chat| {
            let of = |c: Card| c.usage.map(|u| (c.id, u.runs, u.tokens.input));
            s.cards(chat).unwrap().into_iter().filter_map(of).collect::<Vec<_>>()
        };
        let minutes = |chat| s.spent(chat).unwrap().iter().map(|x| (x.card, x.minutes)).collect::<Vec<_>>();
        for (card, input) in [(whole, 10), (part, 20), (stays, 5)] {
            turn(&lead, card, input);
        }
        s.conn.execute("UPDATE cards SET status = 'doing'", []).unwrap();
        s.move_cards(g.id, &[whole], thread).unwrap();
        turn(&there, part, 40);

        assert_eq!(used(thread), [(whole, 3, 70), (part, 2, 60)]);
        assert_eq!(used(g.id), [(stays, 1, 5)]);
        assert_eq!((minutes(thread), minutes(g.id)), (vec![(whole, 10), (part, 60)], vec![(stays, 5)]));

        // the thread goes, its IDs are given out again: the old turns in the main chat are not theirs
        s.delete_group(thread).unwrap();
        s.conn.execute("UPDATE runs SET ended_at = ?1 WHERE card_id = ?2", params![now_minus(1), part]).unwrap();
        assert_eq!(create("new", None), part);
        assert_eq!(used(g.id), [(stays, 1, 5)]);
    }

    fn now_minus(minutes: i64) -> String {
        (chrono::Local::now() - chrono::Duration::minutes(minutes)).to_rfc3339()
    }

    #[test]
    fn stored_states_keep_their_spelling_and_selection_rules() {
        let (s, g, lead) = setup();
        let create = |title, after: &[i64]| s.create_card(g.id, title, "text", None, "lead", None, after).unwrap().0;
        let first = create("first", &[]);
        let next = create("next", &[first.id]);
        let run = s.create_run(&lead, "log").unwrap();
        s.conn.execute("UPDATE runs SET card_id = ? WHERE id = ?", params![first.id, run.id]).unwrap();
        for word in ["todo", "doing", "done", "review", "unknown", "Done", ""] {
            s.conn.execute("UPDATE cards SET status = ? WHERE id = ?", params![word, first.id]).unwrap();
            let card = s.card(g.id, first.id).unwrap();
            let wire = serde_json::to_value(&card).unwrap();
            assert_eq!(wire["status"], word);
            assert_eq!(serde_json::from_value::<Card>(wire).unwrap().status.as_str(), word);
            assert_eq!(s.is_done(first.id).unwrap(), word == "done");
            assert_eq!(s.card(g.id, next.id).unwrap().waiting_on.is_empty(), word == "done");
            let spent = s.spent(g.id).unwrap();
            assert_eq!(spent.len(), usize::from(matches!(word, "doing" | "done")));
            if let Some(row) = spent.first() {
                assert_eq!((row.card, row.done), (first.id, word == "done"));
            }
            let patch: CardPatch = serde_json::from_value(json!({ "status": word })).unwrap();
            let result = s.update_card(g.id, next.id, &patch);
            if matches!(word, "todo" | "doing" | "done") {
                assert_eq!(result.unwrap().status.as_str(), word);
            } else {
                assert_eq!(result.unwrap_err().to_string(), format!("unknown status {word:?} (use todo, doing, done)"));
            }
        }
    }

    #[test]
    fn card_patch() {
        let (s, g, _) = setup();
        let (c, _) = s.create_card(g.id, "t", "", Some("lead"), "lead", None, &[]).unwrap();
        let c = s
            .update_card(
                g.id,
                c.id,
                &CardPatch { status: Some(CardStatus::Doing), assignee: Some(String::new()), ..Default::default() },
            )
            .unwrap();
        assert_eq!(c.status, CardStatus::Doing);
        assert_eq!(c.assignee, None);
        assert!(
            s.update_card(g.id, c.id, &CardPatch { status: Some("nope".to_owned().into()), ..Default::default() })
                .is_err()
        );
        assert!(
            s.update_card(g.id, c.id, &CardPatch { status: Some("review".to_owned().into()), ..Default::default() })
                .is_err()
        );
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
        let c = s.update_card(g.id, c.id, &CardPatch { status: Some(CardStatus::Done), ..Default::default() }).unwrap();
        assert!(c.flags.is_empty());
    }

    fn code(e: anyhow::Error) -> Option<&'static str> {
        e.downcast_ref::<crate::coded::Coded>().map(|c| c.code)
    }

    fn mv(s: &Store, g: &Group, id: i64, status: &str) -> Result<Card> {
        s.update_card(g.id, id, &CardPatch { status: Some(status.to_owned().into()), ..Default::default() })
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
        assert_eq!(card(p.id).status, CardStatus::Todo);
        mv(&s, &g, a.id, "doing").unwrap();
        assert_eq!(card(p.id).status, CardStatus::Doing);
        mv(&s, &g, a.id, "done").unwrap();
        assert_eq!(card(p.id).status, CardStatus::Doing, "one of two done: started");
        mv(&s, &g, b.id, "done").unwrap();
        assert_eq!(card(p.id).status, CardStatus::Done);
        mv(&s, &g, b.id, "doing").unwrap();
        assert_eq!(card(p.id).status, CardStatus::Doing, "a subtask reopened reopens its parent");
        // never by hand
        assert_eq!(code(mv(&s, &g, p.id, "done").unwrap_err()), Some("card_parent_derived"));
        // a subtask taken out: the parent follows the ones left
        let none = CardPatch { parent: Some(0), ..Default::default() };
        assert_eq!(s.update_card(g.id, b.id, &none).unwrap().parent, None);
        assert_eq!(card(p.id).status, CardStatus::Done);
        assert_eq!(CardStatus::parent_of([&CardStatus::Todo, &CardStatus::Todo]), CardStatus::Todo);
    }

    #[test]
    fn a_finished_card_leaves_nothing_open_however_it_ends_or_opens_again() {
        use crate::model::{CardOpen, CardResult, SaidKind};
        let (s, g, _) = setup();
        let card = |id| s.card(g.id, id).unwrap();
        let create = |title, parent| s.create_card(g.id, title, "", None, "lead", parent, &[]).unwrap().0.id;
        // in progress and handed in, with a question open and a flag
        let begun = |parent| {
            let id = create("t", parent);
            mv(&s, &g, id, "doing").unwrap();
            id
        };
        let hand_in = |id| {
            let (by, text, at) = ("ada".to_string(), "ready".to_string(), "then".to_string());
            let result = CardResult { text: text.clone(), message: 1, by: by.clone(), at: at.clone(), group_id: None };
            s.set_card_result(id, Some(&result)).unwrap();
            let open = CardOpen { kind: SaidKind::Question, by, message: 1, text, at, group_id: None };
            s.set_card_open(g.id, id, Some(&open)).unwrap();
            let flags = CardPatch { flags: Some(vec!["needs".into()]), ..Default::default() };
            s.update_card(g.id, id, &flags).unwrap()
        };
        // its stage, whether it is given up, whether anything is open or flagged, whether it has a result
        let stands = |id| {
            let c = card(id);
            (c.status, c.dropped.is_some(), c.open.is_some() || !c.flags.is_empty(), c.result.is_some())
        };
        let drop = |id| {
            let patch = CardPatch { dropped: Some("not needed".into()), ..Default::default() };
            s.update_card(g.id, id, &patch).unwrap();
        };
        let (done, doing) = (CardStatus::Done, CardStatus::Doing);

        // by hand
        let a = begun(None);
        hand_in(a);
        assert_eq!(stands(a), (doing.clone(), false, true, true));
        mv(&s, &g, a, "done").unwrap();
        assert_eq!(stands(a), (done.clone(), false, false, true), "what came of it stays");
        hand_in(a);
        assert_eq!(stands(a), (done.clone(), false, false, true), "nothing opens on a finished card");
        mv(&s, &g, a, "doing").unwrap();
        assert_eq!(stands(a), (doing.clone(), false, false, false));

        // given up
        hand_in(a);
        drop(a);
        assert_eq!(stands(a), (done.clone(), true, false, false));
        mv(&s, &g, a, "doing").unwrap();
        assert_eq!(stands(a), (doing.clone(), false, false, false));

        // a parent, by its subtasks
        let whole = create("whole", None);
        let (b, c) = (begun(Some(whole)), begun(Some(whole)));
        hand_in(whole);
        mv(&s, &g, b, "done").unwrap();
        assert_eq!(stands(whole), (doing.clone(), false, true, true), "not finished yet");
        mv(&s, &g, c, "done").unwrap();
        assert_eq!(stands(whole), (done.clone(), false, false, true));
        mv(&s, &g, c, "doing").unwrap();
        assert_eq!(stands(whole), (doing.clone(), false, false, false));

        // a parent, by its last open subtask taken out
        hand_in(whole);
        s.update_card(g.id, c, &CardPatch { parent: Some(0), ..Default::default() }).unwrap();
        assert_eq!(stands(whole), (done.clone(), false, false, true));

        // a parent whose subtasks are all given up, and one given up itself
        let given_up = create("given up", None);
        let parts = [begun(Some(given_up)), begun(Some(given_up))];
        hand_in(given_up);
        parts.into_iter().for_each(drop);
        assert_eq!(stands(given_up), (done.clone(), true, false, false));
        let itself = create("itself", None);
        let part = begun(Some(itself));
        hand_in(itself);
        hand_in(part);
        drop(itself);
        assert_eq!([stands(itself), stands(part)], [(done.clone(), true, false, false), (done, true, false, false)]);
        mv(&s, &g, part, "doing").unwrap();
        assert_eq!(stands(itself), (doing, false, false, false));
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
        let lines = crate::work::prompts::not_finished(&b, &s.cards(g.id).unwrap());
        assert_eq!(lines.len(), 1);
        let start = format!("not finished yet: #card-{} [todo] a (unassigned) · since ", a.id);
        assert!(lines[0].starts_with(&start), "{lines:?}");
        // only a new stage or another assignee counts for `since`
        s.conn.execute("UPDATE cards SET since = 'then'", []).unwrap();
        let renamed = CardPatch { title: Some("a2".into()), status: Some(CardStatus::Todo), ..Default::default() };
        assert_eq!(s.update_card(g.id, a.id, &renamed).unwrap().since.as_deref(), Some("then"));
        assert_ne!(mv(&s, &g, a.id, "done").unwrap().since.as_deref(), Some("then"));
        assert!(s.card(g.id, b.id).unwrap().waiting_on.is_empty());
    }
}
