//! Claim pending messages and assemble the context for the member's wake prompt.

use super::{Turn, announce, register};
use crate::app::App;
use crate::model::{BOSS, Card, Group, Member, Message, SYSTEM};
use crate::tasks::CardStatus;
use crate::work::prompts::{self, Vars, Wake};
use anyhow::Result;
use std::sync::Arc;

/// Unrouted chat shown as context in a wake prompt.
const AMBIENT_LIMIT: i64 = 30;

/// [`super::prepare`]'s work; `claimed` is the turn from the moment its run exists.
pub(super) fn set_up(app: &Arc<App>, m: &Member, claimed: &mut Option<Turn>) -> Result<()> {
    let db = app.db();
    // it was chosen a moment ago: its thread may be closed since, or it has left
    db.check_open(m.group_id)?;
    db.active_member(m.id)?;
    let group = db.group(m.group_id)?;
    let pending = db.pending(m.id)?;
    let woken = woken_by_member(&db, &group, &pending)?;

    let had = m;
    let (now, start) = crate::work::desk::begin(app, &db, &group, m, &pending);
    let m = &now;
    let run = db.create_run(m, "")?;
    // registered with the store still held: from the claim on it can be stopped
    let turn = claimed.insert(register(app, m.clone(), group.clone(), run.clone(), None, 0));
    db.claim(m.id, run.id)?;
    // everything posted so far is now read by this member (the "working" event carries it: 已读)
    let read_to = db.max_message_id(m.group_id)?;
    db.advance_cursor(m.id, read_to)?;
    let member = db.set_status(m.id, "working", "starting")?;
    turn.member = member.clone();

    let cards = db.cards(m.group_id)?;
    let my_cards = cards_for_run(&db, m, run.id, &cards, &pending)?;
    let WakeMessages { messages, window, omitted } = wake_messages(&db, m, pending)?;
    let team = db.members(m.group_id)?;
    let came = came_from(&db, &group, &member);
    let shown: Vec<i64> = messages.iter().map(|(x, _)| x.id).collect();
    let work = db.work_told(&group, member.is_lead)?;
    let beside = if member.is_lead { db.opened_with(&group)? } else { vec![] };
    let right_now = member.is_lead.then(|| crate::work::right_now::text(&db, &group, &member, false)).transpose()?;
    // (after the claim: this wake-up is one of them)
    let told = match woken.filter(|n| n % crate::work::right_now::TELL_EVERY == 0) {
        Some(n) => Some(crate::work::right_now::woke_each_other(n, &db.woken_by(group.id)?)),
        None => None,
    };
    drop(db);
    if let Some(text) = told {
        app.note_to_lead(group.id, &text);
    }
    if start == crate::work::desk::Start::Ask {
        app.ask_desk_notes(&group, had)?;
    }
    let memory = crate::work::desk::told(app, &group, &member, &shown)?;
    let kept = crate::work::kept::at_start(&app.db(), &member)?;
    let memory = (memory.is_some() || kept.is_some()).then(|| memory.unwrap_or_default() + &kept.unwrap_or_default());

    let scratch_dir = app.scratch_dir(member.id);
    std::fs::create_dir_all(&scratch_dir)?;
    let scratch = scratch_dir.to_string_lossy().replace('\\', "/");
    let vars = Vars { member: &member, group: &group, scratch: &scratch };
    let system = prompts::system(&vars);
    // the lead of a group on an IM channel is told where the boss is
    let im = if member.is_lead { crate::im::prompt_block(app, &group) } else { None };
    let mut wake = Wake {
        group: &group,
        for_lead: member.is_lead,
        origin: None,
        team: &team,
        messages: &messages,
        omitted,
        omitted_before: window,
        my_cards: &my_cards,
        cards: &cards,
        im,
        boss_on: boss_device(app, group.id),
        library: app.library_for_wake(&member),
        right_now,
        work,
        beside,
        memory,
    };
    wake.origin = came.told.as_deref();
    let prompt = prompts::wake(&wake);
    let fork = match &came.copy {
        Some((from, without)) => {
            wake.origin = without.as_deref();
            Some((from.clone(), prompts::wake(&wake)))
        }
        None => None,
    };
    // (last: a turn that cannot start leaves it to the next one)
    turn.reload = app.db().take_reload(member.id)?;
    turn.system = system;
    turn.prompt = prompt;
    turn.fork = fork;
    announce(app, turn);
    if let Some(why) = came.lost {
        app.fork_lost(group.id, &member, why);
    }
    Ok(())
}

fn cards_for_run(
    db: &crate::store::Store,
    m: &Member,
    run_id: i64,
    cards: &[Card],
    pending: &[Message],
) -> Result<Vec<Card>> {
    let my_cards: Vec<_> = cards
        .iter()
        .filter(|c| c.assignee.as_deref() == Some(&m.name) && c.status != CardStatus::Done)
        .cloned()
        .collect();
    // the turn works on the card it was woken for, else on the member's one card in progress, if it
    // has exactly one (not a parent, not handed in). Known from the start: a turn can fail before it begins the card
    let doing: Vec<_> =
        my_cards.iter().filter(|c| c.status == CardStatus::Doing && c.children.is_empty() && !c.handed_in()).collect();
    let only = if let [one] = doing[..] { Some(one.id) } else { None };
    if let Some(card) = woken_for(pending, &my_cards).or(only) {
        db.set_run_card(run_id, Some(card))?;
    }
    Ok(my_cards)
}

struct WakeMessages {
    messages: Vec<(Message, bool)>,
    window: i64,
    omitted: i64,
}

fn wake_messages(db: &crate::store::Store, m: &Member, pending: Vec<Message>) -> Result<WakeMessages> {
    // Routed messages always; recent unrouted chat as context, capped.
    let ambient = db.unseen(m.group_id, m.cursor, &m.name, AMBIENT_LIMIT, usize::MAX)?;
    // unseen messages left out are all older than the window (routed ones older still are shown)
    let window = ambient.first().map_or(0, |x| x.id);
    let mut messages: Vec<(Message, bool)> = pending.into_iter().map(|x| (x, true)).collect();
    for x in ambient {
        if !messages.iter().any(|(y, _)| y.id == x.id) {
            messages.push((x, false));
        }
    }
    messages.sort_by_key(|(x, _)| x.id);
    let shown = messages.iter().filter(|(x, _)| x.id > m.cursor && x.sender != m.name).count();
    let omitted = (db.count_unseen(m.group_id, m.cursor, &m.name)? - i64::try_from(shown)?).max(0);
    Ok(WakeMessages { messages, window, omitted })
}

/// How many times members have woken each other since the boss last spoke, when one of them wakes
/// this one now (what the boss or the system wakes for does not count).
fn woken_by_member(db: &crate::store::Store, group: &Group, pending: &[Message]) -> Result<Option<i64>> {
    // a member's name has no `@`: `lead@<group>` is another group's lead (crate::remote::relay)
    let by_member = |x: &Message| x.sender != SYSTEM && !x.sender.contains('@');
    if pending.iter().any(|x| x.sender == BOSS) || !pending.iter().any(by_member) {
        return Ok(None);
    }
    db.charge_chain(group.id).map(Some)
}

/// The member's card that what woke it is about: given, free now, answered, sent back. Of several the
/// first that can be worked on.
fn woken_for(pending: &[Message], mine: &[Card]) -> Option<i64> {
    let about = |x: &Message| {
        let meta = x.meta.as_ref()?;
        let id = meta["params"]["card"].as_i64().or(meta["step"]["card"].as_i64())?;
        mine.iter().find(|c| c.id == id && c.children.is_empty())
    };
    let cards: Vec<&Card> = pending.iter().filter_map(about).collect();
    cards.iter().find(|c| c.waiting_on.is_empty()).or(cards.first()).map(|c| c.id)
}

/// What a member woken in a thread is told of where that was split off from.
#[derive(Default)]
struct Came {
    told: Option<String>,
    /// Its memory of it, to be copied, and what it is told instead when that fails.
    copy: Option<(crate::work::fork::Source, Option<String>)>,
    lost: Option<crate::work::fork::Why>,
}

/// In full while it has no conversation here, one line after that. (A chat the thread came from
/// that is gone leaves nothing to tell.)
fn came_from(db: &crate::store::Store, group: &Group, member: &Member) -> Came {
    use crate::work::fork::{Memory, line, memory, told};
    if group.origin.is_none() {
        return Came::default();
    }
    if member.session_id.is_some() {
        return Came { told: line(db, group), ..Came::default() };
    }
    let talk = told(db, group, false).unwrap_or_default();
    // (one whose conversation here was reset starts without the memory too)
    if db.has_worked(member.id).unwrap_or(true) {
        return Came { told: talk, ..Came::default() };
    }
    match memory(db, group, member).unwrap_or(Memory::None) {
        Memory::Copy(from) => {
            Came { told: told(db, group, true).unwrap_or_default(), copy: Some((from, talk)), lost: None }
        }
        Memory::Lost(why) => Came { told: talk, lost: Some(why), copy: None },
        Memory::None => Came { told: talk, ..Came::default() },
    }
}

/// The paired computer the boss's latest message in the group came from (remote control).
fn boss_device(app: &App, group_id: i64) -> Option<String> {
    let m = app.db().last_boss_message(group_id).ok()??;
    m.meta.as_ref()?.get("device")?.as_str().map(String::from)
}
