//! The steps of a thread changed as one (crate::work::plan), and cards given up.

use std::collections::{HashMap, HashSet};

use anyhow::{Result, bail};
use rusqlite::params;

use super::{CardPatch, Store, reaches};
use crate::model::{Card, now};
use crate::tasks::CardStatus;
use crate::work::plan::{Key, Line, Step, What};

/// What became of a plan's lines.
#[derive(Default)]
pub struct Applied {
    /// The card of each line, in their order, and whether the line changed anything.
    pub lines: Vec<(i64, bool)>,
    /// The cards whose member is to be woken although they still wait.
    pub early: Vec<i64>,
}

/// A line whose names are resolved: cards by id, new steps by a negative one until they have theirs.
struct Resolved<'a> {
    id: i64,
    what: Change<'a>,
}

enum Change<'a> {
    Step { step: &'a Step, who: Option<String>, after: Vec<i64> },
    Drop(&'a str),
}

impl Store {
    /// Applies every line, or none: what is wrong with them is said together, each with its line.
    pub fn apply_plan(&self, group: i64, by: &str, lines: &[Line]) -> Result<Applied> {
        let tx = self.conn.unchecked_transaction()?;
        let cards = self.cards(group)?;
        let resolved = self.resolve(group, &cards, lines)?;

        let mut ids = HashMap::new();
        for r in resolved.iter().filter(|r| r.id < 0) {
            if let Change::Step { step, who, .. } = &r.what {
                ids.insert(r.id, self.insert_card(group, &step.title, &step.body, who.as_deref(), by)?);
            }
        }
        let real = |id: i64| ids.get(&id).copied().unwrap_or(id);
        // what no longer waits goes first: links may turn around within one text
        let mut patches = vec![];
        for r in &resolved {
            let Change::Step { step, who, after } = &r.what else { continue };
            let old = cards.iter().find(|c| c.id == r.id);
            let had = old.map(|c| kept_links(c, &cards)).unwrap_or_default();
            let after: Vec<i64> = after.iter().map(|a| real(*a)).collect();
            let unlink: Vec<i64> = had.iter().copied().filter(|a| !after.contains(a)).collect();
            let link: Vec<i64> = after.into_iter().filter(|a| !had.contains(a)).collect();
            if !unlink.is_empty() {
                let p = CardPatch { unlink: Some(unlink.clone()), ..CardPatch::default() };
                self.apply(group, r.id, &p)?;
            }
            let mut p = CardPatch { link: Some(link).filter(|l| !l.is_empty()), ..CardPatch::default() };
            if let Some(c) = old {
                p.title = Some(step.title.clone()).filter(|t| *t != c.title);
                // (what was ticked meanwhile is no change of the text)
                p.body = Some(crate::tasks::checkpoints::keep(&c.checkpoints, &step.body))
                    .filter(|b| !b.is_empty() && *b != c.body);
                p.assignee = Some(who.clone().unwrap_or_default()).filter(|_| *who != c.assignee);
            }
            let changes = p.link.is_some() || p.title.is_some() || p.body.is_some() || p.assignee.is_some();
            patches.push((r.id, p, changes, !unlink.is_empty() || r.id < 0));
        }
        let mut done = Applied::default();
        let mut changed = HashSet::new();
        for (id, p, changes, already) in patches {
            if changes {
                self.apply(group, real(id), &p)?;
            }
            if changes || already {
                changed.insert(id);
            }
        }
        for r in &resolved {
            match &r.what {
                Change::Step { step, .. } => done.early.extend(step.early.then(|| real(r.id))),
                Change::Drop(reason) => {
                    if cards.iter().any(|c| c.id == r.id && c.dropped.as_deref() != Some(*reason)) {
                        self.apply(
                            group,
                            r.id,
                            &CardPatch { dropped: Some(reason.to_string()), ..CardPatch::default() },
                        )?;
                        changed.insert(r.id);
                    }
                }
            }
            done.lines.push((real(r.id), changed.contains(&r.id)));
        }
        tx.commit()?;
        Ok(done)
    }

    /// Finds the cards and members the lines name, and that no step would wait on itself.
    fn resolve<'a>(&self, group: i64, cards: &[Card], lines: &'a [Line]) -> Result<Vec<Resolved<'a>>> {
        let mut wrong: Vec<(usize, String)> = vec![];
        let mut keys: HashMap<Key, i64> = HashMap::new();
        // (a step without a card yet: a number below 0)
        for (line, new) in lines.iter().zip((i64::MIN..0).rev()) {
            let key = line.key();
            let id = match &key {
                Key::Card(id) => *id,
                Key::New(_) => new,
            };
            if keys.contains_key(&key) {
                wrong.push((line.no, format!("{key} has a line of its own already")));
            }
            keys.entry(key).or_insert(id);
        }
        let find = |id: i64| cards.iter().find(|c| c.id == id);
        let team = self.members(group)?;
        let mut out = vec![];
        for line in lines {
            let id = keys[&line.key()];
            let card = find(id);
            if id > 0 && card.is_none() {
                wrong.push((line.no, format!("there is no task #{id} here")));
                continue;
            }
            let what = match &line.what {
                What::Drop { reason, .. } => {
                    if card.is_some_and(|c| c.status == CardStatus::Done && c.dropped.is_none()) {
                        wrong.push((line.no, format!("#{id} is finished: there is nothing to drop")));
                    }
                    Change::Drop(reason)
                }
                What::Step(step) => {
                    if card.is_some_and(|c| c.dropped.is_some()) {
                        let again = format!("#{id} is dropped: `quattro card move {id} todo` takes it up again");
                        wrong.push((line.no, again));
                    }
                    let who = step.who.as_ref().and_then(|name| {
                        let found = self.member_by_name(group, name).ok().map(|m| m.name);
                        if found.is_none() {
                            let names: Vec<String> = team.iter().map(|m| format!("@{}", m.name)).collect();
                            wrong.push((line.no, format!("nobody here is @{name} (there are {})", names.join(", "))));
                        }
                        found
                    });
                    let mut after = vec![];
                    for key in &step.after {
                        match (key, keys.get(key)) {
                            (Key::New(name), None) => wrong.push((
                                line.no,
                                format!("no line is called {name:?} (a task that exists goes by its number, like #12)"),
                            )),
                            (Key::New(_), Some(a)) if !after.contains(a) => after.push(*a),
                            (Key::Card(a), _) => match find(*a) {
                                None => wrong.push((line.no, format!("there is no task #{a} here"))),
                                Some(c) if c.dropped.is_some() => {
                                    wrong.push((line.no, format!("#{a} is dropped: nothing can wait for it")));
                                }
                                Some(_) if !after.contains(a) => after.push(*a),
                                Some(_) => {}
                            },
                            _ => {}
                        }
                    }
                    Change::Step { step, who, after }
                }
            };
            out.push((line, Resolved { id, what }));
        }

        // the links as they would be, added in the order of the lines: the one that closes a circle is named
        let changed: HashSet<i64> =
            out.iter().filter(|(_, r)| matches!(r.what, Change::Step { .. })).map(|(_, r)| r.id).collect();
        let mut edges: Vec<(i64, i64)> = vec![];
        for c in cards {
            let own = kept_links(c, cards);
            edges.extend(c.after.iter().filter(|a| !changed.contains(&c.id) || !own.contains(a)).map(|a| (c.id, *a)));
            edges.extend(c.parent.map(|p| (p, c.id)));
        }
        for (line, r) in &out {
            let Change::Step { step, after, .. } = &r.what else { continue };
            for a in after {
                if reaches(&edges, *a, r.id) {
                    let on = step.after.iter().find(|k| keys.get(k).copied().unwrap_or_else(|| k.id()) == *a);
                    let on = on.map(Key::to_string).unwrap_or_default();
                    let why = if *a == r.id {
                        format!("{on} cannot wait for itself")
                    } else {
                        format!("{} cannot wait for {on}, which itself waits for {}: a circle", step.key, step.key)
                    };
                    wrong.push((line.no, why));
                } else {
                    edges.push((r.id, *a));
                }
            }
        }
        crate::work::plan::refuse(wrong)?;
        Ok(out.into_iter().map(|(_, r)| r).collect())
    }

    /// Closes a card as given up, with its subtasks that are not finished; what waited on it waits on
    /// what it waited on. (Its own links stay: taken up again, it is waited on as before.)
    pub(super) fn drop_card(&self, cards: &[Card], card: &Card, reason: &str) -> Result<()> {
        let (id, reason) = (card.id, reason.trim());
        if reason.is_empty() {
            bail!("say why #card-{id} is dropped");
        }
        if card.dropped.is_some() {
            self.conn
                .execute("UPDATE cards SET dropped = ?, updated_at = ? WHERE id = ?", params![reason, now(), id])?;
            return Ok(());
        }
        if card.status == CardStatus::Done {
            bail!("#card-{id} is finished: there is nothing to drop");
        }
        for c in cards.iter().filter(|c| c.status != CardStatus::Done) {
            if c.id == id || c.parent == Some(id) {
                self.conn.execute(
                    "UPDATE cards SET status = 'done', dropped = ?1, flags = '', open = NULL, result = NULL, updated_at = ?2,
                            since = ?2
                     WHERE id = ?3",
                    params![reason, now(), c.id],
                )?;
                self.hand_on_waits(c.id)?;
            }
        }
        Ok(())
    }

    /// What waits on this card waits on what it waits on, too.
    pub(super) fn hand_on_waits(&self, id: i64) -> Result<()> {
        self.conn.execute(
            "INSERT OR IGNORE INTO card_deps (card_id, after_id)
             SELECT d.card_id, on_.after_id FROM card_deps d JOIN card_deps on_ ON on_.card_id = d.after_id
             WHERE d.after_id = ?",
            [id],
        )?;
        Ok(())
    }
}

/// The links of a card a plan shows, and so can take away: not those to cards given up.
pub fn kept_links(c: &Card, cards: &[Card]) -> Vec<i64> {
    let dropped = |a: &i64| cards.iter().any(|x| x.id == *a && x.dropped.is_some());
    c.after.iter().copied().filter(|a| !dropped(a)).collect()
}
