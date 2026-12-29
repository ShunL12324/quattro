//! Decide whom a message wakes and how it changes the task before committing either effect.

use std::time::Duration;

use anyhow::{Context, Result, bail};

use super::at_hand::{AtHand, at_hand, only_one};
use super::ending::nothing_open;
use crate::app::App;
use crate::model::{BOSS, Card, CardOpen, CardResult, Group, Member, Message, MessageKind, Note, Said, SaidKind};
use crate::store::{CardPatch, Store};
use crate::tasks::CardStatus;
use crate::text::cut;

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
    pub card: Option<(i64, Option<SaidKind>)>,
    /// The thread's line from now on.
    line: bool,
    /// They state what came of the whole thread.
    pub reached: bool,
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
            if own && (group.project_id.is_none() || said.card.is_some()) {
                bail!("you close tasks here yourself: `quattro card move N done` (or `quattro merge N`)");
            }
            if own {
                nothing_open(db, group.id)?;
            } else if said.card.is_none() {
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
            (if own { vec![] } else { vec![owner] }, Some(SaidKind::Finished))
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
                None => db.said_to(group.id, id)?.sender,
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
    let reached = own && said.kind == SaidKind::Finished;
    Ok(Plan { to, card, line, reached, said })
}

/// How a message begins: its first line with words, as plain text, without whom it is for.
fn opening(text: &str, most: usize) -> String {
    let text = crate::im::text::plain(text, crate::im::text::Words::new("en"));
    // (what stands for a heading, a list, a quote or code)
    let mark = |c: char| c.is_whitespace() || "▍│•-*+>".contains(c);
    let mut lines = text.lines().map(|l| crate::app::title_line(l.trim_start_matches(mark)));
    let line = lines.find(|l| !l.is_empty()).unwrap_or_default();
    match cut(&line, most) {
        Some(start) => format!("{}…", start.trim_end()),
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
    let result = || CardResult {
        text: opening(&message.text, RESULT),
        message: message.id,
        by: message.sender.clone(),
        at: message.created_at.clone(),
        group_id: None,
    };
    if plan.reached {
        db.set_reached(message.group_id, Some(&result()))?;
    }
    let Some((id, open)) = plan.card else { return Ok(None) };
    if matches!(open, Some(SaidKind::Finished | SaidKind::SentBack)) {
        let c = db.card(message.group_id, id)?;
        if c.status != CardStatus::Doing && c.children.is_empty() {
            let doing = CardPatch { status: Some(CardStatus::Doing), ..Default::default() };
            db.update_card(message.group_id, id, &doing)?;
        }
        let result = (open == Some(SaidKind::Finished)).then(result);
        // (a message without words says nothing)
        db.set_card_result(id, result.as_ref().filter(|r| !r.text.is_empty()))?;
    }
    let open = open.map(|kind| CardOpen {
        kind,
        by: message.sender.clone(),
        message: message.id,
        text: opening(&message.text, OPENING),
        at: message.created_at.clone(),
        group_id: None,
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
    Ok(db.lead(group.project_id.unwrap_or(group.id))?.name != sender)
}

impl App {
    /// Whether a member's plain message names the boss in an open thread that member answers for, where
    /// it could be a decision to click (`quattro ask`).
    pub fn could_ask(&self, g: &Group, m: &Message) -> bool {
        let task = g.project_id.is_some() && g.closed_at.is_none();
        let step = m.meta.as_ref().is_some_and(|v| v["step"].is_object());
        task && !step
            && m.kind == MessageKind::Chat
            && m.mentions.iter().any(|n| n == BOSS)
            && self.db().lead(g.id).is_ok_and(|l| l.name == m.sender)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::ThreadState;
    use crate::store::MessageExtra;
    use crate::work::tests::{Demo, demo};

    #[test]
    fn a_message_knows_whom_it_wakes() {
        let d = demo("whom");
        let whom = |m: Message| d.app.db().wakes_whom(m.id).unwrap();
        let names = |n: &[&str]| n.iter().map(ToString::to_string).collect::<Vec<_>>();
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
        let is = CardResult { text: line, message: done.id, by: "mira".into(), at: done.created_at, group_id: None };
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
    fn a_subtask_sent_back_tells_of_every_card_it_changes() {
        let d = demo("back");
        let create = |title: &str, who: Option<&str>, parent, after: &[i64]| {
            d.app.create_card(d.thread, "kai", title, "", who, parent, after).unwrap().id
        };
        let whole = create("Links", None, None, &[]);
        let part = create("Long links", Some("mira"), Some(whole), &[]);
        let (next, last) = (create("Then", Some("june"), None, &[whole]), create("Last", None, None, &[part]));
        create("Apart", None, None, &[]);
        let done = CardPatch { status: Some(CardStatus::Done), ..Default::default() };
        d.app.update_card(d.thread, "kai", part, done).unwrap();
        d.quiet();

        let mut events = d.app.subscribe();
        d.step("kai", "One does not work.", SaidKind::SentBack, Some(part), None).unwrap();
        let told = Demo::told(&mut events);
        let seen: Vec<_> = told.iter().map(|(_, c)| (c.id, c.status.clone(), c.waiting_on.clone())).collect();
        assert_eq!(
            seen,
            [
                (whole, CardStatus::Doing, vec![]),
                (part, CardStatus::Doing, vec![]),
                (next, CardStatus::Todo, vec![whole]),
                (last, CardStatus::Todo, vec![part]),
            ]
        );
        assert_eq!(d.woken(), ["mira"], "nobody else is woken");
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
        let mut told = || Demo::told(&mut events).into_iter().map(|(_, c)| (c.id, c.asks)).collect::<Vec<_>>();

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
        assert_eq!((d.work().state, to_boss()), (ThreadState::Working, None));
        d.app.db().sql("UPDATE members SET status = 'idle' WHERE name = 'june'");
        assert_eq!(to_boss(), Some((own, "kai".into())));

        d.say(BOSS, "blue");
        d.quiet();
        assert_eq!((d.work().state, to_boss()), (ThreadState::Idle, None), "answered");

        d.say("kai", "@boss it is in");
        d.app.close_thread(d.thread, "kai", "The button is blue", false).unwrap();
        assert_eq!((d.work().state, to_boss()), (ThreadState::Done, None));
    }

    #[test]
    fn a_thread_at_rest_says_what_blocks_it() {
        let d = demo("blocked");
        let card = d.app.create_card(d.thread, "kai", "Links", "", Some("mira"), None, &[]).unwrap().id;
        let says = || (d.work().state, d.work().blocked);
        d.step("mira", "no access to the server", SaidKind::Problem, Some(card), None).unwrap();
        assert_eq!(says(), (ThreadState::Working, None), "its owner's turn is about to begin");
        d.quiet();
        assert_eq!(says(), (ThreadState::Idle, Some("no access to the server".into())));
        d.step("kai", "use the copy", SaidKind::SentBack, Some(card), None).unwrap();
        d.quiet();
        assert_eq!(says(), (ThreadState::Idle, None), "it can go on");

        let flags = CardPatch { flags: Some(vec!["blocked".into()]), ..Default::default() };
        d.app.update_card(d.thread, "kai", card, flags).unwrap();
        d.quiet();
        assert_eq!(says(), (ThreadState::Idle, Some("Links".into())), "without words, the task");
        d.app.db().sql(&format!("UPDATE cards SET status = 'done' WHERE id = {card}"));
        assert_eq!(says(), (ThreadState::Idle, None));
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
        assert_eq!((w.state, w.to_boss), (ThreadState::Asks, None), "a decision is counted as one");

        // the receipt of a plain message says so to the one who could have asked
        let could = |m: &Message| {
            let g = d.app.db().group(m.group_id).unwrap();
            d.app.could_ask(&g, m)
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
        assert_eq!(d.work().state, ThreadState::Idle, "nobody is at work on it yet");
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
