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

/// `quattro tick`: the card named, else the one `by` has at hand. A turn works on what it ticks, and
/// a card of their own with something true in it has begun.
pub fn tick(db: &Store, group: i64, by: &str, card: Option<i64>, tick: &Tick) -> Result<Card> {
    let id = meant(db, group, by, card)?;
    let mut card = db.tick(group, id, tick)?;
    let begun = !tick.off && !tick.points.is_empty() && card.assignee.as_deref() == Some(by);
    if begun && card.status == CardStatus::Todo && card.children.is_empty() {
        let doing = CardPatch { status: Some(CardStatus::Doing), ..Default::default() };
        card = db.update_card(group, id, &doing)?;
    }
    db.turn_does(group, by, &card, true)?;
    Ok(card)
}
