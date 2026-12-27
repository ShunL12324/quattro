//! Decide whom a message wakes and how it changes the task before committing either effect.

use std::time::Duration;

use anyhow::{Context, Result, bail};

use crate::app::App;
use crate::model::{BOSS, Card, CardOpen, CardResult, Group, Member, Message, Note, Said, SaidKind};
use crate::store::{CardPatch, Store};
use crate::tasks::CardStatus;
use crate::tasks::checkpoints::Tick;

/// How long a plain sentence waits for something else to wake its member.
pub const HELD: Duration = Duration::from_secs(600);
/// How much of a progress note is kept as the thread's line.
const LINE: usize = 200;
/// How much of a message's beginning is kept with what is open on a card.
const OPENING: usize = 160;
/// How much of the line that hands a task in is kept as its result: a long sentence, not a paragraph.
const RESULT: usize = 300;

/// What a member's words about the work do.
pub struct Plan {
    /// Whom they wake.
    pub to: Vec<String>,
    /// The card they are about, and what is open on it from now on (`None`: nothing).
    card: Option<(i64, Option<SaidKind>)>,
    /// The thread's line from now on.
    line: bool,
    pub said: Said,
}

/// Works out what `sender`'s words about the work do, before they are posted. `mentions`: the
/// members they name.
pub fn plan(
    db: &Store,
    group: &Group,
    members: &[Member],
    sender: &str,
    said: &Said,
    mentions: &[String],
) -> Result<Plan> {
    let owner = members.iter().find(|m| m.is_lead).context("nobody answers for this chat")?.name.clone();
    let own = sender == owner;
    let all = mentions.iter().any(|n| n == "all");
    let named: Vec<String> =
        members.iter().map(|m| &m.name).filter(|n| *n != sender && (all || mentions.contains(n))).cloned().collect();
    let mut said = said.clone();
    let card = |id: i64| -> Result<Card> { db.card(group.id, id) };
    let to_boss = "you answer for the work here: what you cannot settle goes to the boss with `quattro ask`";
    let (to, open) = match said.kind {
        SaidKind::Note => (vec![], None),
        SaidKind::Finished => {
            if own {
                bail!(
                    "you answer for the work here yourself: close a task with `quattro card move N done` (or `quattro \
                     merge N`), and the thread with `quattro thread close \"RESULT\"`"
                );
            }
            if said.card.is_none() {
                // the task at hand, else the one handed in (this says more of it), else the one not begun,
                // when that is clear
                let cards = db.cards_light(group.id)?;
                said.card = match at_hand(db, group.id, &cards, sender)? {
                    AtHand::One(id) => Some(id),
                    AtHand::Several => None,
                    AtHand::Nothing => {
                        let handed_in = only_one(&cards, sender, |c| c.status == CardStatus::Doing);
                        let first = handed_in.or_else(|| only_one(&cards, sender, |c| c.status == CardStatus::Todo));
                        first.filter(|(_, only)| *only).map(|(id, _)| id)
                    }
                };
            }
            if let Some(id) = said.card {
                let c = card(id)?;
                if c.assignee.as_deref() != Some(sender) {
                    bail!("#card-{id} is not yours: {}", c.assignee.as_deref().unwrap_or("nobody has it"));
                }
                if c.status == CardStatus::Done {
                    bail!("#card-{id} is done already");
                }
            }
            (vec![owner], Some(SaidKind::Finished))
        }
        SaidKind::Question if named.is_empty() && own => {
            bail!("name whom you ask: `quattro question NAME \"…\"`; {to_boss}")
        }
        SaidKind::Question if named.is_empty() => (vec![owner], Some(SaidKind::Question)),
        SaidKind::Question => (named, Some(SaidKind::Question)),
        SaidKind::Problem if own => bail!("{to_boss}"),
        SaidKind::Problem => (vec![owner], Some(SaidKind::Problem)),
        SaidKind::SentBack => {
            if !own {
                bail!("only {owner}, who answers for the work here, sends a task back");
            }
            let id = said.card.context("which task goes back?")?;
            let to = card(id)?.assignee.with_context(|| format!("#card-{id} has nobody to go back to"))?;
            if to == sender {
                bail!("#card-{id} is your own task");
            }
            (vec![to], Some(SaidKind::SentBack))
        }
        SaidKind::Answer => {
            let id = said.answers.context("which message do you answer?")?;
            // An open question stays in the original transcript when its card moves.
            let on = db.cards_light(group.id)?.into_iter().find(|c| c.open.as_ref().is_some_and(|o| o.message == id));
            let asker = match on.as_ref().and_then(|c| c.open.as_ref()).filter(|o| o.kind == SaidKind::Question) {
                Some(o) => db.member_by_name(group.id, &o.by)?.name,
                None => db.message(group.id, id)?.sender,
            };
            if asker == sender || !members.iter().any(|m| m.name == asker) {
                bail!("#{id} is not a member's question");
            }
            if let Some(c) = on {
                if said.card.is_some_and(|card| card != c.id) {
                    bail!("#{id} belongs to #card-{}", c.id);
                }
                said.card = Some(c.id);
            }
            (vec![asker], None)
        }
    };
    let card = match (said.card, said.kind) {
        (None, _) | (_, SaidKind::Note) => None,
        (Some(id), _) => {
            card(id)?;
            Some((id, open))
        }
    };
    let line = matches!(said.kind, SaidKind::Note | SaidKind::Finished | SaidKind::Problem);
    Ok(Plan { to, card, line, said })
}

/// The first of their cards like this, and whether it is the only one.
fn only_one(cards: &[Card], who: &str, like: impl Fn(&Card) -> bool) -> Option<(i64, bool)> {
    let mut mine = cards.iter().filter(|c| c.assignee.as_deref() == Some(who) && c.children.is_empty() && like(c));
    mine.next().map(|c| (c.id, mine.next().is_none()))
}

/// What a member means who names no task.
enum AtHand {
    One(i64),
    Several,
    Nothing,
}

/// Of their cards in progress and not handed in: the only one, or the one their turn works on.
fn at_hand(db: &Store, group: i64, cards: &[Card], who: &str) -> Result<AtHand> {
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

/// `quattro tick`: the card named, else the one `by` has at hand. A turn works on what it ticks, and
/// a card of their own with something true in it has begun.
pub fn tick(db: &Store, group: i64, by: &str, card: Option<i64>, tick: &Tick) -> Result<Card> {
    let id = match card {
        Some(id) => id,
        None => match at_hand(db, group, &db.cards_light(group)?, by)? {
            AtHand::One(id) => id,
            AtHand::Several => bail!("you have several tasks in progress: say which with --card N"),
            AtHand::Nothing => bail!("you have no task in progress: say which one with --card N"),
        },
    };
    let mut card = db.tick(group, id, tick)?;
    let begun = !tick.off && !tick.points.is_empty() && card.assignee.as_deref() == Some(by);
    if begun && card.status == CardStatus::Todo && card.children.is_empty() {
        let doing = CardPatch { status: Some(CardStatus::Doing), ..Default::default() };
        card = db.update_card(group, id, &doing)?;
    }
    db.turn_does(group, by, &card, true)?;
    Ok(card)
}

/// How a message begins: its first line with words, as plain text, without whom it is for.
fn opening(text: &str, most: usize) -> String {
    let text = crate::im::text::plain(text, crate::im::text::Words::new("en"));
    // (what stands for a heading, a list, a quote or code)
    let mark = |c: char| c.is_whitespace() || "▍│•-*+>".contains(c);
    let mut lines = text.lines().map(|l| crate::app::title_line(l.trim_start_matches(mark)));
    let line = lines.find(|l| !l.is_empty()).unwrap_or_default();
    match line.char_indices().nth(most) {
        Some((cut, _)) => format!("{}…", line[..cut].trim_end()),
        None => line,
    }
}

/// What the plan changes beside the chat, once its message is there. Returns the card as it is now.
pub fn carry_out(db: &Store, plan: &Plan, message: &Message) -> Result<Option<Card>> {
    if plan.line {
        let line = message.text.lines().find(|l| !l.trim().is_empty()).unwrap_or_default();
        let text = line.trim().chars().take(LINE).collect();
        db.set_note(message.group_id, &Note { who: message.sender.clone(), text, at: message.created_at.clone() })?;
    }
    let Some((id, open)) = plan.card else { return Ok(None) };
    if matches!(open, Some(SaidKind::Finished | SaidKind::SentBack)) {
        let c = db.card(message.group_id, id)?;
        if c.status != CardStatus::Doing && c.children.is_empty() {
            let doing = CardPatch { status: Some(CardStatus::Doing), ..Default::default() };
            db.update_card(message.group_id, id, &doing)?;
        }
        let result = (open == Some(SaidKind::Finished)).then(|| CardResult {
            text: opening(&message.text, RESULT),
            message: message.id,
            by: message.sender.clone(),
            at: message.created_at.clone(),
        });
        // (a message without words says nothing)
        db.set_card_result(id, result.as_ref().filter(|r| !r.text.is_empty()))?;
    }
    let open = open.map(|kind| CardOpen {
        kind,
        by: message.sender.clone(),
        message: message.id,
        text: opening(&message.text, OPENING),
        at: message.created_at.clone(),
    });
    db.set_card_open(message.group_id, id, open.as_ref())?;
    Ok(Some(db.card(message.group_id, id)?))
}

/// Whether whom `sender` only names is woken later ([`HELD`]), in this chat: not by who answers for
/// it, nor by the project's lead, who may pass something on.
pub fn holds(db: &Store, group: &Group, members: &[Member], sender: &str) -> Result<bool> {
    if !members.iter().any(|m| m.name == sender && !m.is_lead) {
        return Ok(false);
    }
    Ok(db.lead(group.project.unwrap_or(group.id))?.name != sender)
}

impl App {
    /// Whether a member's plain message names the boss in an open thread that member answers for, where
    /// it could be a decision to click (`quattro ask`).
    pub fn could_ask(&self, g: &Group, m: &Message) -> Result<bool> {
        let task = g.project.is_some() && g.closed_at.is_none();
        Ok(task
            && m.kind == "chat"
            && m.mentions.iter().any(|n| n == BOSS)
            && self.db().lead(g.id).is_ok_and(|l| l.name == m.sender))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Event;
    use crate::store::MessageExtra;
    use crate::work::tests::demo;

    #[test]
    fn a_message_knows_whom_it_wakes() {
        let d = demo("whom");
        let whom = |m: Message| d.app.db().wakes_whom(m.id).unwrap();
        let names = |n: &[&str]| n.iter().map(|n| n.to_string()).collect::<Vec<_>>();
        assert_eq!(whom(d.say("kai", "@mira please commit")), (names(&["mira"]), vec![]), "the owner's words");
        assert_eq!(whom(d.say("mira", "@june look")), (vec![], names(&["june"])), "held");
        assert_eq!(whom(d.say("kai", "please commit")), (vec![], vec![]));
        let asked = d.step("mira", "@june which colour?", SaidKind::Question, None, None).unwrap();
        assert_eq!(whom(asked), (names(&["june"]), vec![]));
    }

    #[test]
    fn a_task_carries_its_result() {
        let d = demo("result");
        let id = d.app.create_card(d.thread, "kai", "Links", "", Some("mira"), None, &[]).unwrap().id;
        let result = || d.app.db().card(d.thread, id).unwrap().result;
        let moved = |status: &str| {
            let to = CardPatch { status: Some(status.to_owned().into()), ..Default::default() };
            d.app.update_card(d.thread, "kai", id, to).unwrap();
        };
        let line = format!("The links work{}.", ", also the long ones".repeat(9));
        assert!(line.len() > OPENING);
        let done = d.step("mira", &format!("**@kai {line}**\n\nmore"), SaidKind::Finished, None, None).unwrap();
        let is = CardResult { text: line, message: done.id, by: "mira".into(), at: done.created_at.clone() };
        assert_eq!(result(), Some(is.clone()));
        moved("done");
        assert_eq!(result(), Some(is), "closing it takes nothing away");
        moved("doing");
        assert_eq!(result(), None);

        d.step("mira", "Now they do.", SaidKind::Finished, None, None).unwrap();
        d.step("mira", "Now they all do.", SaidKind::Finished, None, None).unwrap();
        assert_eq!(result().unwrap().text, "Now they all do.", "said again");
        d.step("kai", "One does not.", SaidKind::SentBack, Some(id), None).unwrap();
        assert_eq!(result(), None);
        d.step("mira", "All of them.", SaidKind::Finished, None, None).unwrap();
        let drop = CardPatch { dropped: Some("not wanted".into()), ..Default::default() };
        d.app.update_card(d.thread, "kai", id, drop).unwrap();
        assert_eq!(result(), None);
    }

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

    #[test]
    fn a_card_says_why_it_is_stuck() {
        let d = demo("stuck");
        let card = d.app.create_card(d.thread, "kai", "Links", "", Some("mira"), None, &[]).unwrap().id;
        let open = || d.app.db().card(d.thread, card).unwrap().open;
        let said = "@kai\n\n## @kai **No access** to `main`, see [the log](https://x.dev/a)\n\nmore";
        d.step("mira", said, SaidKind::Problem, Some(card), None).unwrap();
        assert_eq!(open().unwrap().text, "No access to main, see the log (https://x.dev/a)");
        d.step("mira", &"word ".repeat(60), SaidKind::Problem, Some(card), None).unwrap();
        let text = open().unwrap().text;
        assert!(text.ends_with("word…") && text.chars().count() <= OPENING + 1, "{text}");

        // one from before this was kept
        let old = r#"{"kind":"problem","by":"mira","message":7,"at":"2026-12-01T10:00:00Z"}"#;
        d.app.db().sql(&format!("UPDATE cards SET open = '{old}' WHERE id = {card}"));
        let was = open().unwrap();
        assert_eq!((was.message, was.text.as_str()), (7, ""));
        assert_eq!(serde_json::to_string(&was).unwrap(), old);
    }

    #[test]
    fn a_question_to_the_boss_stands_on_its_card_until_it_is_answered() {
        let d = demo("asks");
        let give =
            |chat: i64, by: &str, to: &str| d.app.create_card(chat, by, "Links", "", Some(to), None, &[]).unwrap().id;
        let (hers, elsewhere) = (give(d.thread, "kai", "mira"), give(d.main, "lead", "june"));
        let asks = |id| d.app.db().card(d.thread, id).unwrap().asks;
        let ask = |card| {
            let extra = MessageExtra { ask: true, card, ..Default::default() };
            d.app.post(d.thread, "kai", "Blue or green?", &extra)
        };
        let mut events = d.app.subscribe();
        // the cards the app was told of, with their question
        let mut told = || {
            let mut cards = vec![];
            while let Ok(e) = events.try_recv() {
                if let Event::Card { card, .. } = e {
                    cards.push((card.id, card.asks));
                }
            }
            cards
        };

        assert!(ask(Some(elsewhere)).unwrap_err().to_string().contains("not a task of this chat"));
        ask(None).unwrap();
        assert_eq!((asks(hers), told()), (None, vec![]), "the asker has no card in progress");
        d.say(BOSS, "blue");

        let q = ask(Some(hers)).unwrap().id;
        assert_eq!((asks(hers), told()), (Some(q), vec![(hers, Some(q))]));
        d.say("mira", "I would take the blue one");
        assert_eq!(asks(hers), Some(q), "only the boss answers");
        d.say(BOSS, "blue");
        assert_eq!((asks(hers), told()), (None, vec![(hers, None)]));

        // without a card named: the asker's one in progress
        let own = give(d.thread, "kai", "kai");
        let doing = || CardPatch { status: Some(CardStatus::Doing), ..Default::default() };
        d.app.update_card(d.thread, "kai", own, doing()).unwrap();
        told();
        let q = ask(None).unwrap().id;
        assert_eq!((asks(own), told()), (Some(q), vec![(own, Some(q))]));
        let second = give(d.thread, "kai", "kai");
        d.app.update_card(d.thread, "kai", second, doing()).unwrap();
        ask(None).unwrap();
        assert_eq!((asks(own), asks(second)), (Some(q), None), "which of the two is not clear");

        told();
        d.app.close_thread(d.thread, BOSS, "", true).unwrap();
        assert_eq!((asks(own), told()), (None, vec![(own, None)]), "withdrawn with the thread");
    }

    #[test]
    fn a_change_of_the_work_wakes_whom_it_is_for() {
        use SaidKind::*;
        let d = demo("wakes");
        let card = d.app.create_card(d.thread, "kai", "Links", "", Some("mira"), None, &[]).unwrap().id;
        assert_eq!(d.since(), ["mira"], "a step given");
        let open = |id| d.app.db().card(d.thread, id).unwrap().open.map(|o| o.kind);

        d.step("mira", "half of it", Note, None, None).unwrap();
        assert_eq!(d.since(), Vec::<String>::new(), "progress wakes nobody");
        assert_eq!(d.work().note.unwrap().text, "half of it");

        let q = d.step("mira", "which colour?", Question, Some(card), None).unwrap();
        assert_eq!((d.since(), open(card)), (vec!["kai".to_string()], Some(Question)));
        d.step("kai", "the blue one", Answer, None, Some(q.id)).unwrap();
        assert_eq!((d.since(), open(card)), (vec!["mira".to_string()], None), "free of the question again");

        d.step("mira", "done, in q/1", Finished, None, None).unwrap();
        assert_eq!((d.since(), open(card)), (vec!["kai".to_string()], Some(Finished)), "her one step");
        assert_eq!(
            d.app.db().card(d.thread, card).unwrap().status,
            CardStatus::Doing,
            "the owner says when it is done"
        );
        assert!(d.step("june", "hm", SentBack, Some(card), None).is_err(), "only the owner");
        d.step("kai", "the last link is wrong", SentBack, Some(card), None).unwrap();
        assert_eq!((d.since(), open(card)), (vec!["mira".to_string()], Some(SentBack)));

        d.step("mira", "no access", Problem, None, None).unwrap();
        assert_eq!(d.since(), ["kai"]);
        d.step("mira", "@june how did you do it?", Question, None, None).unwrap();
        assert_eq!(d.since(), ["june"], "whom a question names");

        d.say(BOSS, "faster please");
        assert_eq!(d.since(), ["kai"], "the boss, always");
        d.say(BOSS, "@june and you?");
        assert_eq!(d.since(), ["june"]);
        d.say("kai", "@june take the header too");
        assert_eq!(d.since(), ["june"], "the owner hands out the work");
        d.say("lead", "@june a word from main");
        assert_eq!(d.since(), ["june"]);
    }

    /// A thread holds several tasks, each with an owner, and Headquarters holds tasks as well.
    #[test]
    fn tasks_are_given_out_in_a_thread_and_in_headquarters() {
        let d = demo("several");
        for (chat, answers) in [(d.thread, "kai"), (d.main, "lead")] {
            let give = |title: &str, to: &str| {
                let id = d.app.create_card(chat, answers, title, "", Some(to), None, &[]).unwrap().id;
                assert_eq!(d.since(), [to]);
                id
            };
            let (first, second) = (give("Links", "mira"), give("Colours", "june"));
            for (id, by) in [(first, "mira"), (second, "june")] {
                let said = Said { kind: SaidKind::Finished, card: Some(id), answers: None };
                let extra = MessageExtra { step: Some(said), ..Default::default() };
                d.app.post(chat, by, "it is done", &extra).unwrap();
                assert_eq!(d.since(), [answers], "who answers for the chat it is in");
                let done = CardPatch { status: Some(CardStatus::Done), ..Default::default() };
                d.app.update_card(chat, answers, id, done).unwrap();
                d.quiet();
            }
        }
        assert_eq!(d.work().steps, crate::model::Steps { done: 2, total: 2 });
    }

    #[test]
    fn the_work_says_who_holds_a_step() {
        let d = demo("holders");
        let give = |title: &str, to: &str, parent: Option<i64>, after: &[i64]| {
            d.app.create_card(d.thread, "kai", title, "", Some(to), parent, after).unwrap().id
        };
        assert!(d.work().holders.is_empty());
        let links = give("Links", "mira", None, &[]);
        assert_eq!(d.work().holders, ["mira"], "given out, not begun yet");
        give("Colours", "june", None, &[links]);
        assert_eq!(d.work().holders, ["mira"], "one that waits on another is nobody's turn");
        d.step("mira", "done", SaidKind::Finished, Some(links), None).unwrap();
        assert!(d.work().holders.is_empty(), "handed in");
        d.step("kai", "not yet", SaidKind::SentBack, Some(links), None).unwrap();
        assert_eq!(d.work().holders, ["mira"]);
        d.app.db().sql(&format!("UPDATE cards SET status = 'done' WHERE id = {links}"));
        assert_eq!(d.work().holders, ["june"]);
    }

    #[test]
    fn a_word_to_the_boss_stands_until_the_boss_writes() {
        let d = demo("to-boss");
        let to_boss = || d.work().to_boss.map(|b| (b.message, b.who));
        assert_eq!(to_boss(), None);
        let first = d.say("mira", "@boss the blue or the green one").id;
        assert_eq!(to_boss(), Some((first, "mira".into())), "whoever of the team it is, and with no question mark");
        d.say("kai", "the colour is yours to pick");
        assert_eq!(to_boss(), Some((first, "mira".into())), "what the team says after it changes nothing");
        let own = d.say("kai", "@boss (a) blue (b) green").id;
        assert_eq!(to_boss(), Some((own, "kai".into())));

        // not while somebody is at work, and again when they stop without an answer
        d.app.db().sql("UPDATE members SET status = 'working' WHERE name = 'june'");
        assert_eq!((d.work().state.as_str(), to_boss()), ("working", None));
        d.app.db().sql("UPDATE members SET status = 'idle' WHERE name = 'june'");
        assert_eq!(to_boss(), Some((own, "kai".into())));

        d.say(BOSS, "blue");
        d.quiet();
        assert_eq!((d.work().state.as_str(), to_boss()), ("idle", None), "answered");

        d.say("kai", "@boss it is in");
        d.app.close_thread(d.thread, "kai", "The button is blue", false).unwrap();
        assert_eq!((d.work().state.as_str(), to_boss()), ("done", None));
    }

    #[test]
    fn a_thread_at_rest_says_what_blocks_it() {
        let d = demo("blocked");
        let card = d.app.create_card(d.thread, "kai", "Links", "", Some("mira"), None, &[]).unwrap().id;
        let says = || (d.work().state, d.work().blocked);
        d.step("mira", "no access to the server", SaidKind::Problem, Some(card), None).unwrap();
        assert_eq!(says(), ("working".into(), None), "its owner's turn is about to begin");
        d.quiet();
        assert_eq!(says(), ("idle".into(), Some("no access to the server".into())));
        d.step("kai", "use the copy", SaidKind::SentBack, Some(card), None).unwrap();
        d.quiet();
        assert_eq!(says(), ("idle".into(), None), "it can go on");

        let flags = CardPatch { flags: Some(vec!["blocked".into()]), ..Default::default() };
        d.app.update_card(d.thread, "kai", card, flags).unwrap();
        d.quiet();
        assert_eq!(says(), ("idle".into(), Some("Links".into())), "without words, the task");
        d.app.db().sql(&format!("UPDATE cards SET status = 'done' WHERE id = {card}"));
        assert_eq!(says(), ("idle".into(), None));
    }

    #[test]
    fn the_owner_of_a_thread_asks_the_boss_there() {
        let d = demo("owner-asks");
        let ask = |chat: i64, who: &str| {
            let extra = MessageExtra { ask: true, ..Default::default() };
            d.app.post(chat, who, "Blue or green?", &extra)
        };
        let refused = |chat: i64, who: &str| ask(chat, who).unwrap_err().to_string();
        assert!(refused(d.thread, "mira").contains("bring it to @kai"));
        assert!(refused(d.main, "kai").contains("bring it to @lead"));
        ask(d.thread, "kai").unwrap();
        let w = d.work();
        assert_eq!((w.state.as_str(), w.to_boss), ("asks", None), "a decision is counted as one");

        // the receipt of a plain message says so to the one who could have asked
        let could = |m: &Message| {
            let g = d.app.db().group(m.group_id).unwrap();
            d.app.could_ask(&g, m).unwrap()
        };
        assert!(could(&d.say("kai", "@boss which one?")));
        assert!(!could(&d.say("mira", "@boss which one?")));
        assert!(!could(&d.say("kai", "@mira which one?")));
        let plain = d.app.post(d.main, "lead", "@boss hello", &MessageExtra::default()).unwrap();
        assert!(!could(&plain), "in Headquarters nothing changes");
    }

    #[test]
    fn no_message_that_asks_for_work_gets_lost() {
        let d = demo("held");
        let past = || d.app.db().sql("UPDATE inbox SET not_before = 1 WHERE acked = 0 AND not_before IS NOT NULL");
        let pending = |name: &str| -> Vec<i64> {
            let db = d.app.db();
            let m = db.member_by_name(d.thread, name).unwrap();
            db.pending(m.id).unwrap().iter().map(|m| m.id).collect()
        };
        // a plain sentence that asks for work: not at once …
        let asked = d.say("mira", "@june please fix the header as well").id;
        assert_eq!(d.woken(), Vec::<String>::new());
        assert_eq!(d.work().state, "idle", "nobody is at work on it yet");
        // … but by itself when nothing else wakes her
        assert_eq!(pending("june"), [asked]);
        past();
        assert_eq!(d.woken(), ["june"]);
        d.quiet();

        // … or along with what wakes her sooner
        let asked = d.say("mira", "@june and the menu").id;
        let sooner = d.say(BOSS, "@june hello").id;
        assert_eq!(d.woken(), ["june"]);
        assert_eq!(pending("june"), [asked, sooner]);
        d.quiet();

        // to everybody, to the owner, and to one whose turn failed
        d.app.db().sql("UPDATE members SET status = 'error' WHERE name = 'june'");
        d.say("mira", "@all the port is taken, please move");
        past();
        let mut all = d.woken();
        all.sort();
        assert_eq!(all, ["june", "kai", "lead"]);
        d.quiet();

        // named beside what the work changes: nobody is left out
        let card = d.app.create_card(d.thread, "kai", "Menu", "", Some("mira"), None, &[]).unwrap().id;
        d.quiet();
        let named =
            d.step("mira", "done; @june please fix the header too", SaidKind::Finished, Some(card), None).unwrap();
        assert_eq!((d.woken(), pending("june")), (vec!["kai".to_string()], vec![named.id]));
        past();
        assert_eq!(d.woken().len(), 2);
        d.quiet();
        d.step("kai", "wrong link; @june take the header", SaidKind::SentBack, Some(card), None).unwrap();
        assert_eq!(d.woken(), ["mira", "june"], "the owner hands out the work");
        d.quiet();
        d.step("mira", "@all who has the port?", SaidKind::Question, None, None).unwrap();
        assert_eq!(d.woken().len(), 3);
        d.quiet();
    }
}
