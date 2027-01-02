//! What a member between turns waits on, so the team does not read "idle" while it waits on a
//! build, a wake-up or another card. Nothing is asked of the member: the daemon already knows.
//!
//! Sources, the first that applies wins (`kind`):
//! 1. `wakeup`: an open wake-up of its own (the newest): `quattro wake --when | --at | --in`;
//! 2. `boss`: a card of its own flagged `needs` (a decision of the boss's), else a decision it asked
//!    (`quattro ask`) that is still open;
//! 3. `card`: a card of its own that waits on another card (`--after`): one in `doing` first, else
//!    one in `todo` when it has no other card it could start;
//! 4. `review`: a card of its own in `doing` it handed back: its last message names the card and
//!    mentions the lead (since that message);
//! 5. `process`: a process it started that still runs (crate::runtime::leftovers, ones marked "keep" aside):
//!    the newest of those not started by another of them (`cargo build`, not each `rustc` under it).
//!
//! Before all of these comes a member with messages whose turn waits for a place (`memory`, `place`:
//! crate::runtime::places).
//!
//! Worked out for a group's idle members when a turn ends, when wake-ups or cards change, at start,
//! and when a process waited on ends (looked up by pid every [`WATCH_EVERY`]); kept on the member
//! (`waiting`, cleared by any new status) and sent with its event. Never per request.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::Duration;

use anyhow::Result;
use chrono::{Local, TimeZone};

use crate::app::App;
use crate::model::{Card, Member, Message, Waiting};
use crate::runtime::leftovers::{Found, Proc};
use crate::tasks::CardStatus;
use crate::wakeups::Wakeup;

/// How often the processes members wait on are looked up.
const WATCH_EVERY: Duration = Duration::from_secs(10);

/// What the group has that members may wait on.
#[derive(Default)]
pub struct Known<'a> {
    pub wakeups: &'a [Wakeup],
    pub cards: &'a [Card],
    /// Decisions still open (store::open_asks).
    pub asks: &'a [Message],
    /// The lead's name.
    pub lead: &'a str,
}

/// What one member has: the processes it left running, and its last message.
#[derive(Default)]
pub struct Theirs<'a> {
    pub procs: &'a [Found],
    pub last_said: Option<&'a Message>,
}

/// What `member` waits on now. `old` is what it waited on before: the same wait keeps its `since`.
pub fn compute(member: &Member, k: &Known, t: &Theirs, old: Option<&Waiting>, now: &str) -> Option<Waiting> {
    let mut w = from_wakeups(member, k.wakeups)
        .or_else(|| from_boss(member, k, now))
        .or_else(|| from_cards(member, k.cards, now))
        .or_else(|| from_review(member, k, t.last_said))
        .or_else(|| from_processes(t.procs))?;
    if let Some(o) = old.filter(|o| o.same(&w)) {
        w.since = o.since.clone();
    }
    Some(w)
}

/// Its own cards of work not done (a parent is the sum of its subtasks).
fn own_cards<'a>(member: &Member, cards: &'a [Card]) -> Vec<&'a Card> {
    cards
        .iter()
        .filter(|c| {
            c.assignee.as_deref() == Some(&member.name) && c.status != CardStatus::Done && c.children.is_empty()
        })
        .collect()
}

fn on_card(kind: &str, card: &Card, since: &str) -> Waiting {
    Waiting {
        kind: kind.into(),
        what: card.title.clone(),
        since: since.to_string(),
        until: None,
        wakeup: None,
        card: Some(card.id),
        pid: None,
    }
}

fn from_boss(member: &Member, k: &Known, now: &str) -> Option<Waiting> {
    if let Some(c) = own_cards(member, k.cards).into_iter().find(|c| c.flags.iter().any(|f| f == "needs")) {
        return Some(on_card("boss", c, now));
    }
    let ask = k.asks.iter().rfind(|a| a.sender == member.name)?;
    let question = ask.ask.as_ref().map_or(ask.text.as_str(), |a| a.prompt.as_str());
    Some(Waiting {
        kind: "boss".into(),
        what: crate::engine::one_line(question, 200),
        since: ask.created_at.clone(),
        until: None,
        wakeup: None,
        card: None,
        pid: None,
    })
}

fn from_review(member: &Member, k: &Known, last_said: Option<&Message>) -> Option<Waiting> {
    let said = last_said.filter(|m| !member.is_lead && m.mentions.iter().any(|n| n == k.lead))?;
    let card = own_cards(member, k.cards)
        .into_iter()
        .find(|c| c.status == CardStatus::Doing && crate::work::fork::names_card(&said.text, c.id))?;
    Some(on_card("review", card, &said.created_at))
}

/// (a schedule or a watch goes on beside its work: nobody is waiting for the end of it)
fn from_wakeups(member: &Member, wakeups: &[Wakeup]) -> Option<Waiting> {
    let w = wakeups.iter().filter(|w| w.member_id == member.id && !w.kind().goes_on()).max_by_key(|w| w.id)?;
    Some(Waiting {
        kind: "wakeup".into(),
        what: w.note.clone(),
        since: w.created_at.clone(),
        until: w.due_at.clone(),
        wakeup: Some(w.id),
        card: None,
        pid: None,
    })
}

fn from_cards(member: &Member, cards: &[Card], now: &str) -> Option<Waiting> {
    let mine = own_cards(member, cards);
    // (one begun early and handed in waits for whoever looks at it)
    let blocked = |status: CardStatus| {
        mine.iter().find(|c| c.status == status && !c.waiting_on.is_empty() && !c.handed_in()).copied()
    };
    let free_todo = mine.iter().any(|c| c.status == CardStatus::Todo && c.waiting_on.is_empty());
    let card = blocked(CardStatus::Doing).or_else(|| if free_todo { None } else { blocked(CardStatus::Todo) })?;
    let on = card.waiting_on[0];
    let what = cards.iter().find(|c| c.id == on).map_or_else(|| format!("#card-{on}"), |c| c.title.clone());
    Some(Waiting {
        kind: "card".into(),
        what,
        since: now.to_string(),
        until: None,
        wakeup: None,
        card: Some(on),
        pid: None,
    })
}

fn from_processes(procs: &[Found]) -> Option<Waiting> {
    let p = procs.iter().max_by_key(|p| (p.start, p.pid))?;
    Some(Waiting {
        kind: "process".into(),
        what: p.brief.clone(),
        since: since_epoch(p.start),
        until: None,
        wakeup: None,
        card: None,
        pid: Some(p.pid),
    })
}

fn since_epoch(secs: u64) -> String {
    i64::try_from(secs)
        .ok()
        .and_then(|secs| Local.timestamp_opt(secs, 0).single())
        .map(|t| t.to_rfc3339_opts(chrono::SecondsFormat::Millis, false))
        .unwrap_or_default()
}

/// One line for the team list (`quattro team`, a wake's team block).
pub fn describe(w: &Waiting) -> String {
    let what = crate::engine::one_line(&w.what, 80);
    match w.kind.as_str() {
        "wakeup" => {
            let at = w
                .until
                .as_deref()
                .and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok())
                .map(|t| format!(" (at {})", t.with_timezone(&Local).format("%H:%M")))
                .unwrap_or_default();
            format!("wake-up #{}: {what}{at}", w.wakeup.unwrap_or_default())
        }
        "card" => format!("#card-{} {what}", w.card.unwrap_or_default()),
        "review" => format!("lead's review of #card-{} {what}", w.card.unwrap_or_default()),
        "boss" => match w.card {
            Some(c) => format!("the boss's decision on #card-{c} {what}"),
            None => format!("the boss's answer: {what}"),
        },
        _ => match w.pid {
            Some(pid) => format!("{what} (pid {pid})"),
            None => what,
        },
    }
}

/// The processes members wait on, per member: left behind by their tools (of any age: after a turn
/// nothing is in flight), not marked "keep" (`kept`: pid and start), and not started by another of
/// them.
pub fn waited_processes(
    procs: &[Proc],
    group_id: i64,
    before: u64,
    kept: &[(u32, u64)],
) -> HashMap<String, Vec<Found>> {
    let parent: HashMap<u32, Option<u32>> = procs.iter().map(|p| (p.pid, p.parent)).collect();
    let mut found = crate::runtime::leftovers::found_older(procs, group_id, before);
    for list in found.values_mut() {
        let pids: HashSet<u32> = list.iter().map(|f| f.pid).collect();
        list.retain(|f| {
            !kept.contains(&(f.pid, f.start))
                && parent.get(&f.pid).copied().flatten().is_none_or(|pp| !pids.contains(&pp))
        });
    }
    found.retain(|_, list| !list.is_empty());
    found
}

/// What each of the group's idle members waits on, written and sent when it changed.
fn apply(app: &App, group_id: i64, procs: &HashMap<String, Vec<Found>>, ended: Option<(i64, i64)>) -> Result<()> {
    let db = app.db();
    let members = db.members(group_id)?;
    let wakeups = db.wakeups(group_id)?;
    let cards = db.cards_light(group_id)?;
    let asks = db.open_asks(group_id)?;
    let mut changed = vec![];
    let lead = members.iter().find(|m| m.is_lead).map_or("", |m| m.name.as_str());
    let known = Known { wakeups: &wakeups, cards: &cards, asks: &asks, lead };
    let now = crate::model::now();
    for m in members.iter().filter(|m| m.status == "idle") {
        let last_said = db.last_message_from(group_id, &m.name)?;
        let theirs = Theirs { procs: procs.get(&m.name).map_or(&[][..], Vec::as_slice), last_said: last_said.as_ref() };
        let w = (app.places.waited_for(m.id, app.cfg.max_running))
            .or_else(|| compute(m, &known, &theirs, m.waiting.as_ref(), &now));
        if let Some(updated) = db.set_waiting(m.id, w.as_ref())? {
            changed.push(updated);
        }
        if let Some((_, run)) = ended.filter(|(member, _)| *member == m.id && w.is_none())
            && db.remind_ready(m, run, &cards)?
        {
            app.wake.notify_one();
        }
    }
    drop(db);
    for m in changed {
        app.emit_member(&m);
    }
    Ok(())
}

/// Works out again what the group's idle members wait on: in the background, as it scans the
/// processes. (Tests: at once, with no processes; the machine's own are not theirs.)
pub fn refresh(app: &Arc<App>, group_id: i64) {
    after_turn(app, group_id, None);
}

/// Only a successfully completed turn can trigger a new reminder. Ordinary refreshes only update waits.
pub fn after_turn(app: &Arc<App>, group_id: i64, ended: Option<(i64, i64)>) {
    #[cfg(test)]
    if let Err(e) = apply(app, group_id, &HashMap::new(), ended) {
        eprintln!("quattro: what members wait on: {e:#}");
    }
    #[cfg(not(test))]
    if tokio::runtime::Handle::try_current().is_ok() {
        let app = app.clone();
        tokio::task::spawn_blocking(move || {
            let procs = scan(&app, group_id);
            if let Err(e) = apply(&app, group_id, &procs, ended) {
                eprintln!("quattro: what members wait on: {e:#}");
            }
        });
    }
}

#[cfg_attr(test, expect(dead_code, reason = "tests supply process snapshots instead of scanning the host"))]
fn scan(app: &App, group_id: i64) -> HashMap<String, Vec<Found>> {
    let procs = app.processes();
    let kept: Vec<(u32, u64)> =
        app.db().leftover_rows(group_id, None).unwrap_or_default().into_iter().filter_map(|r| r.process).collect();
    let now = crate::model::unix_now();
    app.by_current_name(group_id, waited_processes(&procs, group_id, now, &kept))
}

/// At start, what every group's idle members wait on; then, every [`WATCH_EVERY`], whether the
/// processes members wait on still run (by pid and start: nothing else is read).
pub async fn run(app: Arc<App>) {
    let groups = app.db().groups().unwrap_or_default();
    for g in &groups {
        refresh(&app, g.id);
    }
    loop {
        tokio::time::sleep(WATCH_EVERY).await;
        if app.leaving() {
            continue;
        }
        let watched: Vec<(i64, u32, u64)> = {
            let db = app.db();
            let groups = db.groups().unwrap_or_default();
            groups
                .iter()
                .flat_map(|g| db.members(g.id).unwrap_or_default())
                .filter_map(|m| {
                    let w = m.waiting.as_ref().filter(|w| w.kind == "process")?;
                    let start = chrono::DateTime::parse_from_rfc3339(&w.since).ok()?.timestamp();
                    Some((m.group_id, w.pid?, crate::model::unix(start)))
                })
                .collect()
        };
        if watched.is_empty() {
            continue;
        }
        let ended = tokio::task::spawn_blocking(move || ended(&watched)).await.unwrap_or_default();
        for g in ended {
            refresh(&app, g);
        }
    }
}

/// The groups in which a process waited on has ended.
fn ended(watched: &[(i64, u32, u64)]) -> HashSet<i64> {
    use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};
    let pids: Vec<Pid> = watched.iter().map(|(_, pid, _)| Pid::from_u32(*pid)).collect();
    let mut sys = System::new();
    sys.refresh_processes_specifics(ProcessesToUpdate::Some(&pids), true, ProcessRefreshKind::nothing());
    watched
        .iter()
        .filter(|(_, pid, start)| sys.process(Pid::from_u32(*pid)).is_none_or(|p| p.start_time() != *start))
        .map(|(g, _, _)| *g)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::MessageKind;

    fn member(id: i64, name: &str) -> Member {
        Member {
            id,
            group_id: 1,
            name: name.into(),
            title: String::new(),
            figure: String::new(),
            role: String::new(),
            engine: "claude".into(),
            model: None,
            effort: None,
            instructions: String::new(),
            is_lead: false,
            session_id: None,
            status: "idle".into(),
            activity: String::new(),
            action: None,
            cursor: 0,
            created_at: String::new(),
            waiting: None,
            retry: None,
            tokens_total: None,
            last_turn_at: None,
        }
    }

    fn wakeup(id: i64, member_id: i64, note: &str, due: Option<&str>) -> Wakeup {
        Wakeup {
            id,
            group_id: 1,
            member_id,
            member: String::new(),
            note: note.into(),
            due_at: due.map(String::from),
            cmd: due.is_none().then(|| vec!["gh".into(), "run".into()]),
            cwd: None,
            every: 60,
            card: None,
            created_at: format!("2026-12-12T20:0{id}:00.000+08:00"),
            checks: 0,
            last_at: None,
            last_code: None,
            last_out: None,
            ..Default::default()
        }
    }

    fn card(id: i64, title: &str, assignee: &str, status: &str, waiting_on: &[i64]) -> Card {
        Card {
            open: None,
            dropped: None,
            archived: None,
            asks: None,
            id,
            group_id: 1,
            title: title.into(),
            body: String::new(),
            body_left_out: false,
            outcome: None,
            checkpoints: vec![],
            result: None,
            status: status.to_owned().into(),
            flags: vec![],
            assignee: Some(assignee.into()),
            created_by: "lead".into(),
            created_at: String::new(),
            updated_at: String::new(),
            parent: None,
            children: vec![],
            after: waiting_on.to_vec(),
            waiting_on: waiting_on.to_vec(),
            unblocks: vec![],
            since: None,
            usage: None,
        }
    }

    fn found(pid: u32, start: u64, brief: &str) -> Found {
        Found {
            pid,
            member: "kai".into(),
            name: brief.split(' ').next().unwrap().into(),
            cmd: brief.into(),
            brief: brief.into(),
            start,
            keep: None,
        }
    }

    const NOW: &str = "2026-12-12T21:00:00.000+08:00";

    /// [`compute`] with wake-ups, cards and processes only.
    fn wait(
        m: &Member,
        wakeups: &[Wakeup],
        cards: &[Card],
        procs: &[Found],
        old: Option<&Waiting>,
        now: &str,
    ) -> Option<Waiting> {
        let k = Known { wakeups, cards, asks: &[], lead: "lead" };
        compute(m, &k, &Theirs { procs, last_said: None }, old, now)
    }

    fn said(sender: &str, text: &str, kind: &str) -> Message {
        Message {
            id: 1,
            group_id: 1,
            sender: sender.into(),
            text: text.into(),
            mentions: crate::model::parse_mentions(text),
            kind: kind.to_string().into(),
            reply_to: None,
            attachments: vec![],
            meta: None,
            created_at: "2026-12-12T20:50:00.000+08:00".into(),
            run_id: None,
            ask: None,
            answer: None,
        }
    }

    /// Handed back: a card in progress with nothing to wait on, named in its last message to the
    /// lead; since that message. Anything said after (or a card that waits) ends it.
    #[test]
    fn a_card_handed_back_waits_for_the_lead() {
        let kai = member(7, "kai");
        let cards = [card(12, "Daemon: waiting", "kai", "doing", &[]), card(13, "Next", "kai", "todo", &[])];
        let k = Known { cards: &cards, lead: "lead", ..Default::default() };
        let back = said("kai", "@lead #card-12 is ready for review: branch q/12-x.", "chat");
        let w = compute(&kai, &k, &Theirs { last_said: Some(&back), ..Default::default() }, None, NOW).unwrap();
        assert_eq!((w.kind.as_str(), w.card, w.what.as_str()), ("review", Some(12), "Daemon: waiting"));
        assert_eq!(w.since, back.created_at);
        assert_eq!(describe(&w), "lead's review of #card-12 Daemon: waiting");
        let not = |text: &str| {
            let m = said("kai", text, "chat");
            compute(&kai, &k, &Theirs { last_said: Some(&m), ..Default::default() }, None, NOW)
        };
        assert_eq!(not("#card-12 is ready (no one told)"), None);
        assert_eq!(not("@lead #card-123 is ready"), None, "another card");
        assert_eq!(not("@lead #card-13 is ready"), None, "not in progress");
        assert_eq!(compute(&kai, &k, &Theirs::default(), None, NOW), None, "nothing said");
        // the lead hands nothing back to itself
        let lead = Member { is_lead: true, ..member(1, "lead") };
        let lead_cards = [card(14, "Lead's", "lead", "doing", &[])];
        let own = said("lead", "@lead #card-14 done", "chat");
        let k = Known { cards: &lead_cards, lead: "lead", ..Default::default() };
        assert_eq!(compute(&lead, &k, &Theirs { last_said: Some(&own), ..Default::default() }, None, NOW), None);
    }

    /// The boss: a card of its own flagged `needs` first, else a decision it asked that is still
    /// open (its question, since it was asked). A wake-up still comes first; this before the rest.
    #[test]
    fn a_decision_of_the_boss() {
        let lead = Member { is_lead: true, ..member(1, "lead") };
        let mut needs = card(20, "Pick a layout", "lead", "doing", &[]);
        needs.flags = vec!["needs".into()];
        let mut ask = said("lead", "Which option?", "ask");
        ask.ask = Some(crate::model::Ask { prompt: "Do 1-3 now?\nmore".into(), options: vec![], recommended: None });
        let asks = [ask.clone()];
        let busy = [card(21, "Waits", "lead", "doing", &[22]), needs];
        let k = Known { cards: &busy, asks: &asks, lead: "lead", ..Default::default() };
        let w = compute(&lead, &k, &Theirs::default(), None, NOW).unwrap();
        assert_eq!((w.kind.as_str(), w.card, w.what.as_str()), ("boss", Some(20), "Pick a layout"));
        assert_eq!(describe(&w), "the boss's decision on #card-20 Pick a layout");
        let k = Known { asks: &asks, lead: "lead", ..Default::default() };
        let w = compute(&lead, &k, &Theirs::default(), None, NOW).unwrap();
        assert_eq!((w.kind.as_str(), w.card, w.what.as_str()), ("boss", None, "Do 1-3 now?"));
        assert_eq!(w.since, ask.created_at);
        assert_eq!(describe(&w), "the boss's answer: Do 1-3 now?");
        assert_eq!(compute(&member(7, "kai"), &k, &Theirs::default(), None, NOW), None, "someone else's question");
        let ws = [wakeup(1, 1, "Release build", None)];
        let k = Known { wakeups: &ws, asks: &asks, lead: "lead", ..Default::default() };
        assert_eq!(compute(&lead, &k, &Theirs::default(), None, NOW).unwrap().kind, "wakeup");
    }

    /// A wake-up: the newest of its own, with its note, since it was set and (a time) until when.
    #[test]
    fn a_wakeup_is_waited_on_first() {
        let kai = member(7, "kai");
        let repeat = Wakeup {
            repeat: Some(crate::wakeups::Repeat::Daily { at: "09:00".into() }),
            ..wakeup(4, 7, "daily build", Some(NOW))
        };
        assert!(wait(&kai, &[repeat], &[], &[], None, NOW).is_none());
        let watch = Wakeup { watch: true, ..wakeup(5, 7, "the tunnel", None) };
        assert!(wait(&kai, &[watch], &[], &[], None, NOW).is_none());
        let ws = [
            wakeup(1, 7, "Release build", None),
            wakeup(2, 7, "check the deploy", Some("2026-12-12T21:30:00+08:00")),
            wakeup(3, 8, "otto's", None),
        ];
        let cards = [card(10, "mine", "kai", "doing", &[11]), card(11, "theirs", "otto", "doing", &[])];
        let w = wait(&kai, &ws, &cards, &[found(5, 100, "cargo build")], None, NOW).unwrap();
        assert_eq!((w.kind.as_str(), w.what.as_str(), w.wakeup), ("wakeup", "check the deploy", Some(2)));
        assert_eq!(w.since, ws[1].created_at);
        assert_eq!(w.until.as_deref(), Some("2026-12-12T21:30:00+08:00"));
        // told in the time of the machine it runs on
        let at = chrono::DateTime::parse_from_rfc3339("2026-12-12T21:30:00+08:00").unwrap().with_timezone(&Local);
        assert_eq!(describe(&w), format!("wake-up #2: check the deploy (at {})", at.format("%H:%M")));
        let w = wait(&kai, &ws[..1], &[], &[], None, NOW).unwrap();
        assert_eq!((w.what.as_str(), w.until), ("Release build", None));
        assert_eq!(wait(&member(9, "rex"), &ws, &[], &[], None, NOW), None, "no one else's");
    }

    /// A card of its own that waits on another: one in progress first; one not started only when
    /// it has nothing else to start. The same wait keeps its `since`.
    #[test]
    fn a_card_waiting_on_another() {
        let kai = member(7, "kai");
        let other = card(11, "Daemon: waiting status", "otto", "doing", &[]);
        let todo = card(12, "App: waiting", "kai", "todo", &[11]);
        let w = wait(&kai, &[], &[other.clone(), todo.clone()], &[], None, NOW).unwrap();
        assert_eq!((w.kind.as_str(), w.card, w.what.as_str()), ("card", Some(11), "Daemon: waiting status"));
        assert_eq!(describe(&w), "#card-11 Daemon: waiting status");
        assert_eq!(w.since, NOW);
        let later = "2026-12-12T21:05:00.000+08:00";
        assert_eq!(wait(&kai, &[], &[other.clone(), todo.clone()], &[], Some(&w), later).unwrap().since, NOW);

        // a card it could start: not waiting (on a card)
        let free = card(13, "free", "kai", "todo", &[]);
        assert_eq!(wait(&kai, &[], &[other.clone(), todo.clone(), free.clone()], &[], None, NOW), None);
        // … unless the one in progress waits
        let doing = card(14, "in progress", "kai", "doing", &[12]);
        let w = wait(&kai, &[], &[other, todo, free, doing], &[], None, NOW).unwrap();
        assert_eq!(w.card, Some(12));
        // done cards and others' cards do not count
        let done = card(15, "old", "kai", "done", &[16]);
        let otto = card(17, "otto's", "otto", "doing", &[18]);
        assert_eq!(wait(&kai, &[], &[done, otto], &[], None, NOW), None);
    }

    /// A process: the newest it left running, since it started.
    #[test]
    fn a_process_still_running() {
        let kai = member(7, "kai");
        let procs = [found(5, 1_765_540_000, "node vite.js"), found(9, 1_765_541_000, "cargo build")];
        let w = wait(&kai, &[], &[], &procs, None, NOW).unwrap();
        assert_eq!((w.kind.as_str(), w.what.as_str(), w.pid), ("process", "cargo build", Some(9)));
        assert_eq!(chrono::DateTime::parse_from_rfc3339(&w.since).unwrap().timestamp(), 1_765_541_000);
        assert_eq!(describe(&w), "cargo build (pid 9)");
        assert_eq!(wait(&kai, &[], &[], &[], None, NOW), None, "nothing: idle");
    }

    /// The processes waited on: the top of what a tool started (not each child), any age, kept
    /// ones aside, only this group's.
    #[test]
    fn processes_waited_on_are_the_top_ones_not_kept() {
        let p = |pid: u32, parent: u32, start: u64, name: &str, tag: Option<(i64, &str)>| Proc {
            pid,
            parent: Some(parent),
            start,
            name: name.into(),
            cmd: name.into(),
            brief: name.into(),
            tag: tag.map(|(g, m)| (g, m.to_string())),
            env_known: true,
            group: None,
        };
        let procs = vec![
            p(30, 5, 300, "claude", Some((2, "kai"))),
            p(31, 30, 310, "bash", Some((2, "kai"))),
            p(32, 31, 999, "cargo", Some((2, "kai"))), // a build started the moment before
            p(33, 32, 999, "rustc", Some((2, "kai"))), // … and its compiler
            p(34, 31, 320, "node", Some((2, "kai"))),  // a dev server marked "keep"
            p(35, 34, 330, "esbuild", Some((2, "kai"))),
            p(40, 41, 400, "vite", Some((3, "kai"))), // another group's
        ];
        let got = waited_processes(&procs, 2, 1000, &[(34, 320)]);
        let pids: Vec<u32> = got["kai"].iter().map(|f| f.pid).collect();
        assert_eq!(pids, [32]);
        assert!(waited_processes(&procs, 2, 1000, &[(34, 320), (32, 999)]).is_empty());
    }

    /// A self-assignment deliberately has no assignment wake. Ending that turn supplies the
    /// missing one. Ignoring it informs the giver once, even after another turn.
    #[test]
    #[expect(
        clippy::too_many_lines,
        reason = "compare reminder eligibility across transitions without resetting the test clock or history"
    )]
    fn only_unattended_ready_work_gets_a_private_reminder() {
        use crate::app::Config;
        use crate::store::{CardPatch, MemberConfig, MessageExtra, Store};
        for case in ["ready", "wake", "ask", "review", "paused", "stopped", "blocked", "process", "superseded"] {
            let db = Store::memory();
            let g = db.create_group("project", ".").unwrap();
            let config = MemberConfig { engine: Some("codex".into()), ..Default::default() };
            let lead = db.create_member(g.id, "lead", true, &config).unwrap();
            let m = db.create_member(g.id, "omar", false, &config).unwrap();
            let (card, _) = db.create_card(g.id, "Fix title", "", Some("omar"), "omar", None, &[]).unwrap();
            let run = db.create_run(&m, "").unwrap();
            db.finish_run(run.id, "ok", None).unwrap();
            let mut procs = HashMap::new();
            match case {
                "wake" => {
                    db.add_wakeup(&crate::wakeups::New {
                        repeat: None,
                        group_id: g.id,
                        member_id: m.id,
                        member: m.name.clone(),
                        note: "wait for CI".into(),
                        due_at: Some(NOW.into()),
                        cmd: None,
                        cwd: None,
                        every: 60,
                        card: None,
                        watch: false,
                        until: None,
                    })
                    .unwrap();
                }
                "ask" => {
                    db.insert_message(g.id, "omar", "Which title?", &[], MessageKind::Ask, &MessageExtra::default())
                        .unwrap();
                }
                "review" => {
                    db.update_card(g.id, card.id, &CardPatch { status: Some(CardStatus::Doing), ..Default::default() })
                        .unwrap();
                    db.insert_message(
                        g.id,
                        "omar",
                        &format!("@lead please review #card-{}", card.id),
                        std::slice::from_ref(&lead.name),
                        MessageKind::Chat,
                        &MessageExtra::default(),
                    )
                    .unwrap();
                }
                "paused" => {
                    db.pause(g.id).unwrap();
                }
                "stopped" => {
                    db.set_status(m.id, "stopped", "").unwrap();
                }
                "blocked" => {
                    db.update_card(
                        g.id,
                        card.id,
                        &CardPatch { flags: Some(vec!["blocked".into()]), ..Default::default() },
                    )
                    .unwrap();
                }
                "process" => {
                    procs.insert(m.name.clone(), vec![found(42, 1234, "cargo build")]);
                }
                "superseded" => {
                    db.create_run(&m, "").unwrap();
                }
                _ => {}
            }
            let cfg = Config {
                home: std::env::temp_dir(),
                port: 0,
                max_running: 4,
                bin: Default::default(),
                token: String::new(),
            };
            let app = App::new(cfg, db);
            let ended = Some((m.id, run.id));
            apply(&app, g.id, &procs, None).unwrap();
            assert!(app.db().pending(m.id).unwrap().is_empty(), "ordinary refresh");
            apply(&app, g.id, &procs, ended).unwrap();
            let pending = app.db().pending(m.id).unwrap();
            if case != "ready" {
                assert!(pending.is_empty(), "{case}");
                continue;
            }
            assert_eq!(pending.len(), 1);
            assert_eq!(pending[0].kind, MessageKind::Note);
            assert!(pending[0].text.contains(&format!("#card-{}", card.id)));
            for _ in 0..2 {
                let next = {
                    let db = app.db();
                    let next = db.create_run(&m, "").unwrap();
                    db.claim(m.id, next.id).unwrap();
                    db.ack_run(next.id).unwrap();
                    db.finish_run(next.id, "ok", None).unwrap()
                };
                apply(&app, g.id, &procs, Some((m.id, next.id))).unwrap();
                assert!(app.db().pending(m.id).unwrap().is_empty());
                let lead_notes = app.db().pending(lead.id).unwrap();
                assert_eq!(lead_notes.len(), 1);
                assert_eq!(lead_notes[0].kind, MessageKind::Note);
            }
            assert!(app.db().messages(g.id, 0, None, 100).unwrap().iter().all(|m| m.kind != MessageKind::Note));
        }
    }

    /// End to end on the daemon's own state: a card wait is written and sent, cleared by a new
    /// status, and set again when the turn ends; only idle members get one.
    #[tokio::test]
    async fn the_member_carries_it() {
        use crate::app::Config;
        use crate::store::{MemberConfig, Store};
        let home = std::env::temp_dir().join(format!("quattro-waiting-{}", std::process::id()));
        std::fs::create_dir_all(&home).unwrap();
        let cfg = Config { home: home.clone(), port: 0, max_running: 4, bin: Default::default(), token: String::new() };
        let app = App::new(cfg, Store::memory());
        let g = {
            let db = app.db();
            let claude = MemberConfig { engine: Some("claude".into()), ..Default::default() };
            let g = db.create_group("g", &home.to_string_lossy()).unwrap();
            db.create_member(g.id, "lead", true, &claude).unwrap();
            db.create_member(g.id, "kai", false, &claude).unwrap();
            db.create_member(g.id, "mira", false, &claude).unwrap();
            g
        };
        let mut events = app.subscribe();
        let first = app.create_card(g.id, "lead", "Daemon", "", Some("kai"), None, &[]).unwrap();
        app.create_card(g.id, "lead", "App", "", Some("mira"), None, &[first.id]).unwrap();
        let mira = app.member(g.id, "mira").unwrap();
        let w = mira.waiting.clone().expect("mira waits on the daemon card");
        assert_eq!((w.kind.as_str(), w.card, w.what.as_str()), ("card", Some(first.id), "Daemon"));
        let sent = std::iter::from_fn(|| events.try_recv().ok()).any(|e| {
            matches!(e, crate::model::Event::Member { member, .. } if member.name == "mira" && member.waiting.is_some())
        });
        assert!(sent, "the app is told");
        assert_eq!(app.member(g.id, "kai").unwrap().waiting, None);

        // working: no waiting; back to idle with the card still waiting: waiting again (since this stretch)
        let working = app.db().set_status(mira.id, "working", "x").unwrap();
        assert_eq!(working.waiting, None);
        assert_eq!(app.db().set_waiting(mira.id, Some(&w)).unwrap().map(|m| m.waiting), None, "not while working");
        app.db().set_status(mira.id, "idle", "").unwrap();
        refresh(&app, g.id);
        let again = app.member(g.id, "mira").unwrap().waiting.unwrap();
        assert!(again.same(&w) && again.since >= w.since, "{again:?}");

        // the card waited on is done: nothing to wait on
        app.update_card(
            g.id,
            crate::model::BOSS,
            first.id,
            crate::store::CardPatch { status: Some(CardStatus::Done), ..Default::default() },
        )
        .unwrap();
        assert_eq!(app.member(g.id, "mira").unwrap().waiting, None);
        let _ = std::fs::remove_dir_all(&home);
    }
}
