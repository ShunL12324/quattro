//! Which task a member means who names none, and what they do with it.

use anyhow::{Result, bail};

use crate::model::Card;
use crate::store::{CardPatch, Store};
use crate::tasks::CardStatus;
use crate::tasks::checkpoints::Tick;

/// The first of their cards like this, and whether it is the only one.
pub(super) fn only_one(cards: &[Card], who: &str, like: impl Fn(&Card) -> bool) -> Option<(i64, bool)> {
    let mut mine = cards.iter().filter(|c| c.assignee.as_deref() == Some(who) && c.children.is_empty() && like(c));
    mine.next().map(|c| (c.id, mine.next().is_none()))
}

/// What a member means who names no task.
pub(super) enum AtHand {
    One(i64),
    Several,
    Nothing,
}

/// Of their cards in progress and not handed in: the only one, or the one their turn works on.
pub(super) fn at_hand(db: &Store, group: i64, cards: &[Card], who: &str) -> Result<AtHand> {
    let open = |c: &Card| c.status == CardStatus::Doing && !c.handed_in();
    Ok(match only_one(cards, who, open) {
        None => AtHand::Nothing,
        Some((id, true)) => AtHand::One(id),
        Some(_) => {
            let turn = db.turn_of(group, who)?.and_then(|(_, card)| card);
            only_one(cards, who, |c| open(c) && Some(c.id) == turn).map_or(AtHand::Several, |(id, _)| AtHand::One(id))
        }
    })
}

/// The card a question to the boss is about: the one named, else the one the asker has at hand.
pub fn asked_on(db: &Store, group: i64, asker: &str, card: Option<i64>) -> Result<Option<i64>> {
    let cards = db.cards_light(group)?;
    match card {
        Some(id) if !cards.iter().any(|c| c.id == id) => bail!("#card-{id} is not a task of this chat"),
        Some(id) => Ok(Some(id)),
        None => Ok(match at_hand(db, group, &cards, asker)? {
            AtHand::One(id) => Some(id),
            _ => None,
        }),
    }
}

/// The card a member means: the one named, else the one `by` has at hand.
pub fn meant(db: &Store, group: i64, by: &str, card: Option<i64>) -> Result<i64> {
    match card {
        Some(id) => Ok(id),
        None => match at_hand(db, group, &db.cards_light(group)?, by)? {
            AtHand::One(id) => Ok(id),
            AtHand::Several => bail!("you have several tasks in progress: say which with --card N"),
            AtHand::Nothing => bail!("you have no task in progress: say which one with --card N"),
        },
    }
}

/// Who ticks something in a card of their own, or asks the boss about it, has begun it.
pub fn begin(db: &Store, by: &str, card: Card) -> Result<Card> {
    if card.status != CardStatus::Todo || card.assignee.as_deref() != Some(by) || !card.children.is_empty() {
        return Ok(card);
    }
    let doing = CardPatch { status: Some(CardStatus::Doing), ..Default::default() };
    db.update_card(card.group_id, card.id, &doing)
}

/// The boss has answered: of `cards`, whose questions changed with it, those with none left open do
/// not need the boss any more (a flag somebody set by hand).
pub fn answered(db: &Store, cards: &mut [Card]) -> Result<()> {
    for card in cards.iter_mut().filter(|c| c.asks.is_none() && c.flags.iter().any(|f| f == "needs")) {
        let flags = card.flags.iter().filter(|f| *f != "needs").cloned().collect();
        *card = db.update_card(card.group_id, card.id, &CardPatch { flags: Some(flags), ..Default::default() })?;
    }
    Ok(())
}

/// `quattro tick`: the card named, else the one `by` has at hand. A turn works on what it ticks, and
/// a card of their own with something true in it has begun.
pub fn tick(db: &Store, group: i64, by: &str, card: Option<i64>, tick: &Tick) -> Result<Card> {
    let id = meant(db, group, by, card)?;
    let mut card = db.tick(group, id, tick)?;
    if !tick.off && !tick.points.is_empty() {
        card = begin(db, by, card)?;
    }
    db.turn_does(group, by, &card, true)?;
    Ok(card)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::SaidKind;
    use crate::work::tests::demo;

    #[test]
    fn a_member_ticks_what_is_true() {
        let d = demo("tick");
        let add = |title: &str, body: &str| {
            let id = d.app.create_card(d.thread, "kai", title, body, Some("mira"), None, &[]).unwrap().id;
            let doing = CardPatch { status: Some(CardStatus::Doing), ..Default::default() };
            d.app.update_card(d.thread, "kai", id, doing).unwrap();
            id
        };
        let body = "Outcome: Links work.\n- [ ] a\n- [ ] b\nMore";
        let one = add("Links", body);
        d.quiet();
        let tick = |card: Option<i64>, points: &[usize], off: bool, add: Option<&str>| {
            let t = Tick { points: points.to_vec(), off, add: add.map(Into::into) };
            d.app.tick(d.thread, "mira", card, &t)
        };
        let card = tick(None, &[2], false, None).unwrap();
        assert_eq!(card.body, "Outcome: Links work.\n- [ ] a\n- [x] b\nMore");
        assert_eq!(card.outcome.as_deref(), Some("Links work."));
        let at = card.checkpoints[1].at.clone().unwrap();
        assert!(d.since().is_empty(), "wakes nobody");

        // who sends the text again loses no tick
        let again = CardPatch { body: Some(format!("{body}\n- [ ] c")), ..Default::default() };
        let card = d.app.update_card(d.thread, "kai", one, again).unwrap();
        let points: Vec<_> = card.checkpoints.iter().map(|p| (p.text.as_str(), p.done)).collect();
        assert_eq!(points, [("a", false), ("b", true), ("c", false)]);
        assert_eq!(card.checkpoints[1].at.as_ref(), Some(&at));

        let card = tick(None, &[2], true, Some("d")).unwrap();
        assert!(card.body.ends_with("- [ ] b\nMore\n- [ ] c\n- [ ] d") && card.checkpoints[1].at.is_none());
        let e = tick(None, &[5], false, None).unwrap_err().to_string();
        assert!(e.contains("4. [ ] d"), "{e}");

        // two at once: both are kept
        std::thread::scope(|s| {
            for n in 1..=4 {
                let tick = &tick;
                s.spawn(move || tick(None, &[n], false, None).unwrap());
            }
        });
        assert!(d.app.db().card(d.thread, one).unwrap().checkpoints.iter().all(|p| p.done));

        // with two in progress it is the one the turn works on; a tick moves the turn
        let two = add("Lines", "- [ ] x");
        assert!(tick(None, &[1], false, None).is_err(), "no guessing");
        let run = {
            let db = d.app.db();
            db.create_run(&db.member_by_name(d.thread, "mira").unwrap(), "").unwrap().id
        };
        let on = || d.app.db().run(run).unwrap().card_id;
        d.step("mira", "Which?", SaidKind::Question, Some(two), None).unwrap();
        assert_eq!(on(), Some(two), "a turn without a task takes the one asked about");
        d.step("mira", "How?", SaidKind::Question, Some(one), None).unwrap();
        assert_eq!(on(), Some(two));
        tick(Some(one), &[1], true, None).unwrap();
        assert_eq!(on(), Some(one));
        assert!(!tick(None, &[2], true, None).unwrap().checkpoints[1].done);
        // one handed in is not at hand any more
        let done = d.step("mira", "Links work.", SaidKind::Finished, None, None).unwrap();
        assert_eq!(done.meta.unwrap()["step"]["card"], one);
        assert_eq!(tick(None, &[1], false, None).unwrap().id, two);
    }

    /// #card-1321: the first tick of its own member begins a card.
    #[test]
    fn a_tick_begins_a_card() {
        let d = demo("begin");
        let id = d.app.create_card(d.thread, "kai", "Links", "- [ ] a\n- [ ] b", Some("mira"), None, &[]).unwrap().id;
        d.quiet();
        let tick = |by: &str, card: Option<i64>, points: &[usize], off: bool, add: Option<&str>| {
            let t = Tick { points: points.to_vec(), off, add: add.map(Into::into) };
            d.app.tick(d.thread, by, card, &t).map(|c| c.status.to_string())
        };
        assert!(tick("mira", None, &[1], false, None).is_err(), "not begun: which one is not guessed");
        assert_eq!(tick("kai", Some(id), &[1], false, None).unwrap(), "todo", "somebody else");
        assert_eq!(tick("mira", Some(id), &[1], true, None).unwrap(), "todo");
        assert_eq!(tick("mira", Some(id), &[], false, Some("c")).unwrap(), "todo");
        assert_eq!(tick("mira", Some(id), &[1], false, None).unwrap(), "doing");
        assert!(d.since().is_empty(), "wakes nobody");
        assert_eq!(tick("mira", None, &[2], false, None).unwrap(), "doing");
        // one that is done stays done
        let done = CardPatch { status: Some(CardStatus::Done), ..Default::default() };
        d.app.update_card(d.thread, "kai", id, done).unwrap();
        assert_eq!(tick("mira", Some(id), &[3], false, None).unwrap(), "done");
    }
}
