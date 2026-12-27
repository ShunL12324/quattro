//! Wakes members: picks idle members with pending routed messages, claims
//! those messages for a run, runs one headless turn of the member's engine
//! and settles the run (ack on success, release on failure or stop).
//!
//! Handing over to a newer daemon: no new turn starts; once every running turn can be followed on
//! by the next daemon (its engine has said how), they are left to it and this daemon exits. The next
//! daemon takes them first thing ([`adopt`]) and settles them as if it had started them.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use anyhow::Result;
use tokio::sync::{Notify, mpsc};

use crate::app::{App, RunHandle};
use crate::engine::{self, Outcome};
use crate::model::{BOSS, Card, Event, Group, Member, Message, Run, SYSTEM};
use crate::places;
use crate::prompts::{self, Vars, Wake};

/// Unrouted chat shown as context in a wake prompt.
const AMBIENT_LIMIT: i64 = 30;

pub async fn run(app: Arc<App>) {
    match adopt(&app) {
        Ok(followed) => {
            engine::agy::end_left(&app.cfg.home, &followed);
            // no Codex turn to follow on: a Codex server left running has nothing to do
            if !followed.iter().any(|(e, _)| e == "codex") {
                engine::codex::end_left(&app.cfg.home).await;
            }
        }
        Err(e) => eprintln!("quattro: taking over the turns the previous daemon left: {e:#}"),
    }
    idle_from_start(&app);
    loop {
        // handing over to a newer daemon: leave once every running turn can go on there (and
        // pushes to the boss going out now have gone)
        if app.draining() {
            crate::handover::look(&app);
            crate::im::settle(&app, Duration::from_secs(2)).await;
            match app.leave_for_successor() {
                Ok(true) => {
                    eprintln!("quattro: handed over; exiting");
                    std::process::exit(0);
                }
                Ok(false) => {}
                Err(e) => eprintln!("quattro: handing over: {e:#}"),
            }
        }
        if let Err(e) = tick(&app) {
            eprintln!("quattro: scheduler: {e:#}");
        }
        // handing over: look again soon (an engine reports its handoff moments after it starts)
        let pause = if app.draining() { Duration::from_millis(300) } else { Duration::from_secs(5) };
        tokio::select! {
            _ = app.wake.notified() => {}
            _ = tokio::time::sleep(pause) => {}
        }
    }
}

/// Takes over the turns a daemon handing over left to this one: each is followed on to its end and
/// settled here, with the messages it claimed (nobody is woken twice). Messages that arrived in
/// between go to the turn now, as they would have. Returns the turns taken: engine and what it left.
pub fn adopt(app: &Arc<App>) -> Result<Vec<(String, serde_json::Value)>> {
    let left = app.db().take_handoffs()?;
    let mut followed = vec![];
    for (run, handoff) in left {
        let found = {
            let db = app.db();
            db.member(run.member_id).and_then(|m| Ok((m, db.group(run.group_id)?)))
        };
        let Ok((member, group)) = found else {
            // (its member or group is gone: nothing to follow it for)
            let db = app.db();
            db.release_run(run.id)?;
            db.finish_run(run.id, "failed", Some(crate::model::INTERRUPTED))?;
            continue;
        };
        let read_upto = handoff.get("read_upto").and_then(serde_json::Value::as_i64).unwrap_or(0);
        let state = handoff.get("engine").cloned().unwrap_or_default();
        // what the previous daemon had claimed for the turn and its engine never got: given again below
        app.db().release_untaken(run.id, &engine::carries(&state))?;
        eprintln!("quattro: following on the turn of {} (run {})", member.name, run.id);
        followed.push((run.engine.clone(), state.clone()));
        let turn = register(app, member, group, run, Some(state), read_upto);
        announce(app, &turn);
        let (group_id, member_id) = (turn.group.id, turn.member.id);
        tokio::spawn(execute(app.clone(), turn));
        app.deliver_live(group_id, &[member_id]);
    }
    Ok(followed)
}

/// A member not working whose engine still holds it in memory: since when, and on which engine
/// (the one whose process it is, should the member's engine change meanwhile).
pub struct Idle {
    pub engine: String,
    pub since: Instant,
    /// Its engine has just worked, so it surely is in memory (unknown for one of a previous daemon).
    pub live: bool,
}

impl Idle {
    pub fn now(engine: &str, live: bool) -> Self {
        Self { engine: engine.to_string(), since: Instant::now(), live }
    }
}

/// Members not working when the daemon starts count as idle from now: sessions a previous daemon
/// left live are put away after a while too.
fn idle_from_start(app: &Arc<App>) {
    let members: Vec<Member> = {
        let db = app.db();
        let groups = db.groups().unwrap_or_default();
        groups.iter().flat_map(|g| db.members(g.id).unwrap_or_default()).collect()
    };
    let running = app.running.lock().unwrap_or_else(|e| e.into_inner());
    let mut idle = app.idle.lock().unwrap_or_else(|e| e.into_inner());
    for m in members.into_iter().filter(|m| !running.contains_key(&m.id)) {
        idle.entry(m.id).or_insert_with(|| Idle::now(&m.engine, false));
    }
}

/// The idle members whose engine process is put away now: idle for their engine's
/// [`engine::park_after`] (its conversation is kept; the next message brings it back). A shared
/// process counts from its most recently idle member, so one member idle for long does not take
/// it from another that just finished. While memory is `short` they all go sooner,
/// `paused` members at once (a shared process once nobody else needs it).
fn due_to_park(
    idle: &HashMap<i64, Idle>,
    running: impl Fn(i64) -> bool,
    paused: impl Fn(i64) -> bool,
    now: Instant,
    short: bool,
) -> Vec<i64> {
    let after = |engine: &str| if short { places::PARK_SHORT } else { engine::park_after(engine) };
    let mut latest: HashMap<&str, Instant> = HashMap::new();
    for (_, i) in idle.iter().filter(|(id, i)| engine::shared_process(&i.engine) && !paused(**id)) {
        let at = latest.entry(i.engine.as_str()).or_insert(i.since);
        *at = (*at).max(i.since);
    }
    idle.iter()
        .filter(|(id, i)| {
            let shared = latest.get(i.engine.as_str()).copied();
            if running(**id) || (paused(**id) && shared.is_none()) {
                return !running(**id);
            }
            let since = shared.unwrap_or(i.since);
            now.saturating_duration_since(since) >= after(&i.engine)
        })
        .map(|(id, _)| *id)
        .collect()
}

/// Starts a turn for every member that needs one and has a place (crate::places); puts away the
/// engine processes of members idle for a while.
fn tick(app: &Arc<App>) -> Result<()> {
    tick_with(app, |m| {
        tokio::spawn(execute(app.clone(), prepare(app, m)?));
        Ok(())
    })
}

pub(crate) fn tick_with(app: &Arc<App>, begin: impl FnMut(&Member) -> Result<()>) -> Result<()> {
    // this daemon is gone in a moment
    if app.leaving() {
        return Ok(());
    }
    park_idle(app);
    let mut candidates = app.db().members_to_wake()?;
    // one that was dismissed and came back while its turn still stops waits for the end of that
    candidates.retain(|m| !app.running.lock().unwrap_or_else(|e| e.into_inner()).contains_key(&m.id));
    places::give(app, candidates, begin)
}

fn park_idle(app: &Arc<App>) {
    let short = places::short(app);
    let paused = app.db().paused_members().unwrap_or_default();
    let due: Vec<i64> = {
        let running = app.running.lock().unwrap_or_else(|e| e.into_inner());
        let mut idle = app.idle.lock().unwrap_or_else(|e| e.into_inner());
        let due = due_to_park(&idle, |id| running.contains_key(&id), |id| paused.contains(&id), Instant::now(), short);
        for id in &due {
            idle.remove(id);
        }
        due
    };
    for id in due {
        // the member may have left meanwhile
        if let Ok(m) = app.db().member(id) {
            let app = app.clone();
            tokio::spawn(async move {
                if !engine::park(&m).await {
                    still_there(&app, &m);
                }
            });
        }
    }
}

/// An idle member's engine could not be put away yet: it is looked at again after a while, unless a
/// turn has begun meanwhile (its end counts then).
fn still_there(app: &App, m: &Member) {
    let running = app.running.lock().unwrap_or_else(|e| e.into_inner());
    if !running.contains_key(&m.id) {
        let mut idle = app.idle.lock().unwrap_or_else(|e| e.into_inner());
        idle.entry(m.id).or_insert_with(|| Idle::now(&m.engine, true));
    }
}

/// A claimed turn, ready to run.
pub(crate) struct Turn {
    member: Member,
    group: Group,
    pub(crate) run: Run,
    system: String,
    pub(crate) prompt: String,
    stop: Arc<Notify>,
    /// Messages that arrive while the turn runs, for engines that take them mid-turn.
    live: Option<mpsc::UnboundedReceiver<engine::Mail>>,
    /// The engine's reports about the turn, for engines that send them (engine::reports_turns).
    hooks: Option<mpsc::UnboundedReceiver<serde_json::Value>>,
    /// A turn a previous daemon left: what its engine needs to follow it on.
    adopt: Option<serde_json::Value>,
    /// The session it begins in a copy of, and its prompt when that fails (crate::fork).
    fork: Option<(crate::fork::Source, String)>,
    /// The member's engine reloads its setup before this turn (App::reload).
    reload: bool,
    /// Where the engine's handoff reports go (RunHandle::handoff).
    pub handoff: Arc<std::sync::Mutex<Option<serde_json::Value>>>,
    /// The boss pauses during the turn (RunHandle::pausing).
    pausing: Arc<crate::pause::Pausing>,
    /// Set when the member is dismissed during the turn (RunHandle::dismissed).
    dismissed: Arc<std::sync::atomic::AtomicBool>,
}

#[cfg(test)]
impl Turn {
    pub(crate) fn safe_point(&self) {
        self.pausing.safe_point(&self.stop);
    }

    pub(crate) fn was_cut(&self) -> bool {
        self.pausing.cut().is_some()
    }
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

/// Claims the member's pending messages for a new run and builds its prompt. When that fails after the
/// run was made, the run ends as failed here: its messages are given back and the reason is told.
pub(crate) fn prepare(app: &Arc<App>, m: &Member) -> Result<Turn> {
    let mut claimed = None;
    let ready = set_up(app, m, &mut claimed);
    match (ready, claimed) {
        (Ok(()), Some(turn)) => Ok(turn),
        (Ok(()), None) => anyhow::bail!("no turn was made"),
        (Err(e), None) => Err(e),
        (Err(e), Some(mut turn)) => {
            // (nobody takes what arrived meanwhile: it waits for the next turn)
            turn.live = None;
            settle(app, &turn, Outcome { error: Some(format!("{e:#}")), ..Default::default() }, 0);
            Err(e)
        }
    }
}

/// [`prepare`]'s work; `claimed` is the turn from the moment its run exists.
fn set_up(app: &Arc<App>, m: &Member, claimed: &mut Option<Turn>) -> Result<()> {
    let db = app.db();
    // it was chosen a moment ago: its thread may be closed since, or it has left
    db.check_open(m.group_id)?;
    db.active_member(m.id)?;
    let group = db.group(m.group_id)?;
    let pending = db.pending(m.id)?;
    let woken = woken_by_member(&db, &group, &pending)?;

    let had = m;
    let (now, start) = crate::desk::begin(app, &db, &group, m, &pending);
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
    let my_cards: Vec<_> =
        cards.iter().filter(|c| c.assignee.as_deref() == Some(&m.name) && c.status != "done").cloned().collect();
    // the turn works on the card it was woken for, else on the member's one card in progress, if it
    // has exactly one (not a parent, not handed in). Known from the start: a turn can fail before it begins the card
    let doing: Vec<_> =
        my_cards.iter().filter(|c| c.status == "doing" && c.children.is_empty() && !c.handed_in()).collect();
    let only = if let [one] = doing[..] { Some(one.id) } else { None };
    if let Some(card) = woken_for(&pending, &my_cards).or(only) {
        db.set_run_card(run.id, Some(card))?;
    }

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
    let shown = messages.iter().filter(|(x, _)| x.id > m.cursor && x.sender != m.name).count() as i64;
    let omitted = (db.count_unseen(m.group_id, m.cursor, &m.name)? - shown).max(0);

    let team = db.members(m.group_id)?;
    let came = came_from(&db, &group, &member);
    let shown: Vec<i64> = messages.iter().map(|(x, _)| x.id).collect();
    let work = db.work_told(&group, member.is_lead)?;
    let beside = if member.is_lead { db.opened_with(&group)? } else { vec![] };
    let right_now = member.is_lead.then(|| crate::right_now::text(&db, &group, &member, false)).transpose()?;
    // (after the claim: this wake-up is one of them)
    let told = match woken.filter(|n| n % crate::right_now::TELL_EVERY == 0) {
        Some(n) => Some(crate::right_now::woke_each_other(n, &db.woken_by(group.id)?)),
        None => None,
    };
    drop(db);
    if let Some(text) = told {
        app.note_to_lead(group.id, &text);
    }
    if start == crate::desk::Start::Ask {
        app.ask_desk_notes(&group, had)?;
    }
    let memory = crate::desk::told(app, &group, &member, &shown)?;
    let kept = crate::kept::at_start(&app.db(), &member)?;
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

/// What a member woken in a thread is told of where that was split off from.
#[derive(Default)]
struct Came {
    told: Option<String>,
    /// Its memory of it, to be copied, and what it is told instead when that fails.
    copy: Option<(crate::fork::Source, Option<String>)>,
    lost: Option<crate::fork::Why>,
}

/// In full while it has no conversation here, one line after that. (A chat the thread came from
/// that is gone leaves nothing to tell.)
fn came_from(db: &crate::store::Store, group: &Group, member: &Member) -> Came {
    use crate::fork::{Memory, line, memory, told};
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

/// Registers a turn as running (its handle: stop, live input, hook reports, handoff). The store may
/// be held meanwhile.
fn register(
    app: &Arc<App>,
    member: Member,
    group: Group,
    run: Run,
    adopt: Option<serde_json::Value>,
    read_upto: i64,
) -> Turn {
    // engines that take messages mid-turn get them through this channel (see App::post)
    let (input, live) = if engine::live_input(&member.engine) {
        let (tx, rx) = mpsc::unbounded_channel();
        (Some(tx), Some(rx))
    } else {
        (None, None)
    };
    let (hooks_tx, hooks) = if engine::reports_turns(&member.engine) {
        let (tx, rx) = mpsc::unbounded_channel();
        (Some(tx), Some(rx))
    } else {
        (None, None)
    };
    let turn = Turn {
        member,
        group,
        run,
        system: String::new(),
        prompt: String::new(),
        stop: Arc::new(Notify::new()),
        live,
        hooks,
        adopt,
        fork: None,
        reload: false,
        handoff: Arc::default(),
        pausing: Arc::default(),
        dismissed: Arc::default(),
    };
    let there = app.idle.lock().unwrap_or_else(|e| e.into_inner()).remove(&turn.member.id).is_some_and(|i| i.live);
    app.running.lock().unwrap_or_else(|e| e.into_inner()).insert(
        turn.member.id,
        RunHandle {
            stop: turn.stop.clone(),
            run_id: turn.run.id,
            group: turn.group.id,
            project: turn.group.project.unwrap_or(turn.group.id),
            begun: (!there && turn.adopt.is_none()).then(Instant::now),
            input,
            hooks: hooks_tx,
            read_upto: Arc::new(read_upto.into()),
            handoff: turn.handoff.clone(),
            pausing: turn.pausing.clone(),
            dismissed: turn.dismissed.clone(),
        },
    );
    turn
}

/// Tells the app of a turn that begins, and the turn of a pause that came just before.
fn announce(app: &Arc<App>, turn: &Turn) {
    crate::pause::ask(app, turn.member.id, turn.group.id);
    app.emit_member(&turn.member);
    app.emit(Event::Run { group_id: turn.group.id, run: turn.run.clone() });
}

async fn execute(app: Arc<App>, mut t: Turn) {
    let run_dir = app.runs_dir().join(t.run.id.to_string());
    let log_path = run_dir.join("output.log");
    let (home, cwd) = (app.cfg.home.clone(), PathBuf::from(&t.group.cwd));
    // Antigravity's allowance is asked while its members work and after each turn (crate::quota)
    let agy = t.member.engine == "agy";
    if agy {
        app.quota.agy_turn(true);
    }
    // API errors the engine retried this turn (crate::alerts)
    let retries = std::sync::atomic::AtomicU32::new(0);
    let result = async {
        std::fs::create_dir_all(&run_dir)?;
        app.db().set_run_log(t.run.id, &log_path.to_string_lossy())?;
        std::fs::create_dir_all(crate::leftovers::temp_dir(&app.cfg.home, t.member.id))?;
        let env = member_env(&app, t.group.id, &t.member).await;
        let member_id = t.member.id;
        // the turn's latest steps (a turn followed on goes on from those it had)
        let recent = std::sync::Mutex::new(t.run.recent.clone());
        let asides = crate::asides::Asides::new(&app, t.group.id, &t.member.name, t.run.id);
        let said = |text: &str| asides.said(text);
        let report = |a: engine::Activity| {
            if t.dismissed.load(std::sync::atomic::Ordering::SeqCst) {
                return;
            }
            asides.next(&a);
            if !a.action.is_step() {
                t.pausing.safe_point(&t.stop);
            }
            // the store is let go before the event (App::emit_member reads it again)
            let set = app.db().set_activity(member_id, &a.line, Some(&a.action));
            if let Ok(m) = set {
                app.emit_member(&m);
            }
            if a.action.is_step() {
                let steps = {
                    let mut r = recent.lock().unwrap_or_else(|e| e.into_inner());
                    r.push(a.action);
                    let over = r.len().saturating_sub(crate::model::RECENT_STEPS);
                    r.drain(..over);
                    r.clone()
                };
                if let Ok(run) = app.db().set_run_recent(t.run.id, &steps) {
                    app.emit(Event::Run { group_id: t.group.id, run });
                }
            }
        };
        // the turn's steps and changed files, on the run (a turn followed on goes on from its counts)
        let stats = std::sync::Mutex::new(Stats { steps: t.run.steps, files: t.run.files.clone() });
        let scratch = app.scratch_dir(member_id);
        let (run_id, group_id) = (t.run.id, t.group.id);
        let upgrade = t.adopt.is_some() && t.run.tokens.is_some() && app.db().needs_counters(run_id).unwrap_or(false);
        if let Some(tokens) = t.run.tokens.filter(|_| upgrade) {
            let (path, engine) = (log_path.clone(), t.run.engine.clone());
            let old = tokio::task::spawn_blocking(move || engine::old_counters(&path, &engine, tokens)).await;
            if let Ok(Some(counters)) = old
                && let Err(e) = app.db().restore_counters(run_id, counters)
            {
                eprintln!("quattro: restoring token counters for run {run_id}: {e:#}");
            }
        }
        let step = |files: Vec<String>| {
            // (the step before is done, this one has hardly begun)
            t.pausing.safe_point(&t.stop);
            let (steps, files) = {
                let mut s = stats.lock().unwrap_or_else(|e| e.into_inner());
                s.add(files, &cwd, &scratch);
                (s.steps, s.files.clone())
            };
            if let Ok(run) = app.db().set_run_stats(run_id, steps, &files) {
                app.emit(Event::Run { group_id, run });
            }
        };
        let usage = |report: Option<crate::model::TokenReport<'_>>, context: Option<crate::model::ContextUse>| {
            if let Some(c) = context
                && let Some(size) = c.size
            {
                crate::alerts::context(&app, &t.member, c.used, size);
            }
            let saved = app.db().record_usage(run_id, report, context);
            match saved {
                Ok(run) => app.emit(Event::Run { group_id, run }),
                Err(e) => eprintln!("quattro: recording usage for run {run_id}: {e:#}"),
            }
        };
        let quota = |q: crate::quota::Quota| app.quota.report(&app, q, true);
        let retried = |error: &str| {
            let n = retries.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
            crate::alerts::retried(&app, &t.member, n, error);
        };
        let kept_note = || {
            crate::kept::after_shortening(&app.db(), &t.member).unwrap_or_else(|e| {
                eprintln!("quattro: the note {} kept: {e:#}", t.member.name);
                None
            })
        };
        let failed = || app.fork_lost(group_id, &t.member, crate::fork::Why::Failed);
        let started = |session: &str| {
            if let Err(e) = app.db().set_session(member_id, Some(session)) {
                eprintln!("quattro: keeping the session of {}: {e:#}", t.member.name);
            }
        };
        let slot = t.handoff.clone();
        let kept = engine::outlives_a_crash(&t.member.engine);
        let handoff = |state: serde_json::Value| {
            if kept {
                // (it reports each message it took: no `read_upto`)
                let kept = app.db().set_handoff(run_id, &serde_json::json!({ "engine": state }));
                if let Err(e) = kept {
                    eprintln!("quattro: keeping how to follow run {run_id} on: {e:#}");
                }
            }
            *slot.lock().unwrap_or_else(|e| e.into_inner()) = Some(state);
        };
        let taken = |mail: &engine::Mail| {
            // (dismissed: the turn ends without a word, and what it took goes back)
            if !t.dismissed.load(std::sync::atomic::Ordering::SeqCst) {
                app.taken(member_id, run_id, mail);
            }
        };
        let ctx = engine::TurnCtx {
            member: &t.member,
            group_name: &t.group.name,
            cwd: &cwd,
            home: &home,
            system: &t.system,
            prompt: &t.prompt,
            session: t.member.session_id.as_deref(),
            run_dir: &run_dir,
            log: &log_path,
            env: &env,
            stop: &t.stop,
            live: t.live.as_mut(),
            taken: &taken,
            hooks: t.hooks.as_mut(),
            activity: &report,
            said: &said,
            posted: &|| app.db().run_posted(group_id, run_id),
            step: &step,
            usage: &usage,
            quota: &quota,
            kept: &kept_note,
            retried: &retried,
            started: &started,
            handoff: &handoff,
            reload: t.reload,
            adopt: t.adopt.as_ref(),
            fork: t.fork.as_ref().map(|(from, without)| engine::Fork { from, without, failed: &failed }),
        };
        engine::run_turn(&t.member.engine, ctx).await
    }
    .await;
    if agy {
        app.quota.agy_turn(false);
        crate::quota::after_agy_turn(&app);
    }
    let out = result.unwrap_or_else(|e| Outcome { error: Some(format!("{e:#}")), ..Default::default() });
    // the turn is over: messages from now on wait for the next one
    if let Some(rx) = t.live.as_mut() {
        rx.close();
    }
    let retried = retries.load(std::sync::atomic::Ordering::SeqCst);
    settle(&app, &t, out, retried);
}

/// Records the run's end and returns the member to the right state.
pub(crate) fn settle(app: &Arc<App>, t: &Turn, out: Outcome, retried: u32) {
    // (looked up before another turn of the member can begin: that one's builds are its own)
    let builds = crate::heavy::builds_of(&app.cfg.home, &t.group.id.to_string(), &t.member.name);
    {
        let mut running = app.running.lock().unwrap_or_else(|e| e.into_inner());
        if running.get(&t.member.id).is_some_and(|h| h.run_id == t.run.id) {
            running.remove(&t.member.id);
        }
    }
    let gone = app.db().active_member(t.member.id).is_err();
    let dismissed = gone || t.dismissed.load(std::sync::atomic::Ordering::SeqCst);
    app.idle.lock().unwrap_or_else(|e| e.into_inner()).insert(t.member.id, Idle::now(&t.member.engine, true));
    // the boss paused, or an update came: it goes on later, nothing has failed
    let paused = t.pausing.cut().filter(|_| !out.ok);
    if let Some((since, crate::pause::Cause::Update)) = &paused
        && !dismissed
    {
        // (before the run ends: this daemon may leave right then)
        app.notify(
            t.group.id,
            crate::coded::Notice::resume_turn(&t.member.name, since, None, false),
            &[&t.member.name],
        );
    }
    let settled = (|| -> Result<(Run, Option<Member>)> {
        let db = app.db();
        // (dismissed and back already: it came back with the session it has now)
        if out.session.is_some() && (gone || !dismissed) {
            db.set_session(t.member.id, out.session.as_deref())?;
        }
        let (run_status, member_status) = match (out.ok, out.stopped) {
            (true, _) => ("ok", "idle"),
            _ if paused.is_some() => ("stopped", "idle"),
            (false, true) => ("stopped", "stopped"),
            (false, false) => ("failed", "error"),
        };
        if out.ok {
            db.ack_run(t.run.id)?;
        } else {
            db.release_run(t.run.id)?;
        }
        let error = out.error.as_deref().filter(|_| paused.is_none());
        let run = db.finish_run(t.run.id, run_status, error)?;
        // dismissed during the turn (and maybe back already): the turn ended because of that, so
        // it leaves the member as it is, says nothing and wakes nobody (GitHub #2)
        if dismissed {
            return Ok((run, None));
        }
        let activity = if out.ok { "" } else { error.unwrap_or_default() };
        let member = db.set_status(t.member.id, member_status, &engine::one_line(activity, 200))?;
        Ok((run, Some(member)))
    })();
    match settled {
        Ok((run, None)) => {
            app.changes.turn_ended(app.main_of(t.group.id));
            app.emit(Event::Run { group_id: t.group.id, run });
        }
        Ok((run, Some(m))) => {
            app.changes.turn_ended(app.main_of(t.group.id));
            app.emit(Event::Run { group_id: t.group.id, run: run.clone() });
            app.emit_member(&m);
            // it asked to reload: woken to go on (its next turn reloads); a turn that did not end
            // well reloads next time without a wake
            if app.db().take_reload_wake(t.member.id).unwrap_or(false) && out.ok {
                app.notify(t.group.id, crate::coded::Notice::reloaded(&t.member.name), &[&t.member.name]);
            }
            let interrupted = match &paused {
                Some((since, crate::pause::Cause::Boss)) => Some(since.as_str()),
                _ => None,
            };
            crate::pause::settled(app, &m, interrupted);
            if !out.ok && !out.stopped && paused.is_none() {
                let why = out.error.as_deref().map(|e| engine::one_line(e, 300)).unwrap_or_default();
                let card = run.card_id.and_then(|id| app.db().card(t.group.id, id).ok());
                let card = card.as_ref().map(|c| (c.id, c.title.as_str()));
                app.system_message(t.group.id, crate::coded::Notice::turn_failed(&t.member.name, &why, &run, card));
                // and its lead hears of it, woken (only it sees this)
                let log = app.runs_dir().join(t.run.id.to_string()).join("output.log");
                crate::alerts::failed(app, &m, &why, &log.to_string_lossy());
            }
            if out.ok {
                crate::alerts::turn_ok(app, &m, retried);
            }
        }
        Err(e) => eprintln!("quattro: settling run {}: {e:#}", t.run.id),
    }
    // its builds do not go on without it
    if (out.stopped && paused.is_none()) || dismissed {
        let home = app.cfg.home.clone();
        tokio::task::spawn_blocking(move || crate::heavy::end(&home, &builds));
    }
    // whoever stood in a merged task's folder may be out of it now
    if !app.db().merged_folders().unwrap_or_default().is_empty() {
        let app = app.clone();
        tokio::task::spawn_blocking(move || {
            if let Err(e) = crate::merge::tidy(&app) {
                eprintln!("quattro: folders of merged tasks: {e:#}");
            }
        });
    }
    // between turns: what it waits on (a wake-up it set, a build it started …)
    crate::waiting::after_turn(app, t.group.id, (out.ok && !dismissed).then_some((t.member.id, t.run.id)));
    app.wake.notify_one();
}

/// A run's steps so far and the files they changed.
#[derive(Default)]
struct Stats {
    steps: i64,
    files: Vec<String>,
}

impl Stats {
    /// One more step, changing `files` (a relative path is in `cwd`). Files in `skip` (the
    /// member's scratch folder) are not counted; a file changed again is listed once.
    fn add(&mut self, files: Vec<String>, cwd: &Path, skip: &Path) {
        // compared with `/` and, on Windows, in any case
        let key = |p: &Path| {
            let s = p.to_string_lossy().replace('\\', "/");
            if cfg!(windows) { s.to_lowercase() } else { s }
        };
        let skip = format!("{}/", key(skip).trim_end_matches('/'));
        self.steps += 1;
        for f in files {
            let path = cwd.join(&f);
            let shown = path.to_string_lossy().replace('\\', "/");
            if key(&path).starts_with(&skip) || self.files.iter().any(|x| key(Path::new(x)) == key(&path)) {
                continue;
            }
            self.files.push(shown);
        }
    }
}

/// `path` with the directory of this executable first, so agents find `quattro`.
/// What Quattro puts in a member's engine environment: who it is, where the daemon is, its own
/// temp folder, and PATH with `quattro` first.
pub(crate) async fn member_env(app: &App, group_id: i64, member: &Member) -> Vec<(String, String)> {
    let temp = crate::leftovers::temp_dir(&app.cfg.home, member.id).to_string_lossy().into_owned();
    vec![
        ("QUATTRO_URL".to_string(), format!("http://127.0.0.1:{}", app.cfg.port)),
        ("QUATTRO_GROUP".to_string(), group_id.to_string()),
        ("QUATTRO_MEMBER".to_string(), member.name.clone()),
        // where the CLI finds the daemon should it move to another port (crate::address)
        ("QUATTRO_HOME".to_string(), app.cfg.home.to_string_lossy().into_owned()),
        // which Quattro its processes belong to
        (crate::leftovers::ENV.to_string(), crate::leftovers::owner(&app.cfg.home)),
        (crate::auth::ENV.to_string(), app.cfg.token.clone()),
        // files its tools put in "the temp folder" land in a folder of its own (crate::leftovers)
        ("TEMP".to_string(), temp.clone()),
        ("TMP".to_string(), temp.clone()),
        ("TMPDIR".to_string(), temp),
        ("PATH".to_string(), engine_path(app).await),
    ]
}

/// The PATH engines run with: the user's, with the folder of `quattro` first.
pub(crate) async fn engine_path(app: &App) -> String {
    path_with_bin(&app.cfg.bin, &crate::user_path::get().await).to_string_lossy().into_owned()
}

fn path_with_bin(bin: &Path, path: &std::ffi::OsStr) -> std::ffi::OsString {
    let mut dirs: Vec<PathBuf> = bin.parent().map(|d| vec![d.to_path_buf()]).unwrap_or_default();
    dirs.extend(std::env::split_paths(path));
    std::env::join_paths(dirs).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app::Config;
    use crate::model::{Said, SaidKind};
    use crate::store::{CardPatch, MemberConfig, MessageExtra, Store};

    fn idle_for(now: Instant, engine: &str, minutes: u64) -> Idle {
        Idle { engine: engine.into(), since: now.checked_sub(Duration::from_secs(minutes * 60)).unwrap(), live: true }
    }

    fn sorted(mut ids: Vec<i64>) -> Vec<i64> {
        ids.sort();
        ids
    }

    #[test]
    fn each_engine_is_put_away_after_its_own_idle_time() {
        let now = Instant::now();
        let idle: HashMap<i64, Idle> = [
            (1, idle_for(now, "agy", 1)),
            (2, idle_for(now, "agy", 2)),
            (3, idle_for(now, "claude", 2)),
            (4, idle_for(now, "claude", 3)),
            (5, idle_for(now, "codex", 9)),
            (6, idle_for(now, "other", 10)),
        ]
        .into();
        assert_eq!(sorted(due_to_park(&idle, |_| false, |_| false, now, false)), vec![2, 4, 6]);
        // a member working again is not put away
        assert_eq!(sorted(due_to_park(&idle, |id| id == 4, |_| false, now, false)), vec![2, 6]);
        // while memory is short they go after seconds, whatever their engine
        assert_eq!(sorted(due_to_park(&idle, |_| false, |_| false, now, true)), vec![1, 2, 3, 4, 5, 6]);
        let just = HashMap::from([(1, idle_for(now, "claude", 0))]);
        assert!(due_to_park(&just, |_| false, |_| false, now, true).is_empty());
    }

    #[test]
    fn a_shared_process_waits_for_its_most_recently_idle_member() {
        let now = Instant::now();
        // codex member 1 idle for long, member 2 finished a minute ago: the app-server stays
        let mut idle: HashMap<i64, Idle> =
            [(1, idle_for(now, "codex", 30)), (2, idle_for(now, "codex", 1)), (3, idle_for(now, "claude", 5))].into();
        assert_eq!(due_to_park(&idle, |_| false, |_| false, now, false), vec![3]);
        // all of them idle long enough: put away together
        idle.insert(2, idle_for(now, "codex", 10));
        assert_eq!(sorted(due_to_park(&idle, |_| false, |_| false, now, false)), vec![1, 2, 3]);
    }

    #[test]
    fn paused_members_are_put_away_at_once() {
        let now = Instant::now();
        let mut idle: HashMap<i64, Idle> =
            [(1, idle_for(now, "claude", 0)), (2, idle_for(now, "codex", 0)), (3, idle_for(now, "codex", 0))].into();
        // codex member 3 of another project has just worked: the process they share stays
        assert_eq!(due_to_park(&idle, |_| false, |id| id < 3, now, false), vec![1]);
        idle.remove(&3);
        assert_eq!(sorted(due_to_park(&idle, |_| false, |id| id < 3, now, false)), vec![1, 2]);
        assert!(due_to_park(&idle, |_| true, |_| true, now, false).is_empty(), "a turn at work ends first");
    }

    #[test]
    fn steps_and_the_files_they_change() {
        let (cwd, scratch) = (Path::new("/work/app"), Path::new("/home/q/members/3/scratch"));
        let mut s = Stats { steps: 2, files: vec!["/work/app/a.rs".into()] };
        s.add(vec![], cwd, scratch);
        s.add(vec!["src/b.rs".into(), "/work/app/a.rs".into()], cwd, scratch);
        s.add(vec!["/home/q/members/3/scratch/note.md".into()], cwd, scratch);
        assert_eq!(s.steps, 5, "every step counts, an edit of a scratch file too");
        assert_eq!(s.files, ["/work/app/a.rs", "/work/app/src/b.rs"], "once each, scratch left out");
    }

    /// A turn works on the card it was woken for, else on the member's one card in progress; with
    /// two of these, on neither (no guessing).
    #[tokio::test]
    async fn a_turn_works_on_the_one_card_in_progress() {
        let home = std::env::temp_dir().join(format!("quattro-turn-card-{}", std::process::id()));
        std::fs::create_dir_all(&home).unwrap();
        let cfg = Config { home: home.clone(), port: 0, max_running: 32, bin: PathBuf::new(), token: String::new() };
        let app = App::new(cfg, Store::memory());
        let g = {
            let db = app.db();
            let g = db.create_group("demo", &home.to_string_lossy()).unwrap();
            let claude = MemberConfig { engine: Some("claude".into()), ..Default::default() };
            db.create_member(g.id, "lead", true, &claude).unwrap();
            db.create_member(g.id, "kai", false, &claude).unwrap();
            g
        };
        let doing = |title: &str| {
            let c = app.create_card(g.id, "lead", title, "", Some("kai"), None, &[]).unwrap();
            app.update_card(g.id, BOSS, c.id, CardPatch { status: Some("doing".into()), ..Default::default() })
                .unwrap();
            c.id
        };
        let one = doing("one");
        let points = CardPatch { body: Some("- [x] a\n- [ ] b".into()), ..Default::default() };
        app.update_card(g.id, BOSS, one, points).unwrap();
        let told = std::cell::RefCell::new(String::new());
        let turn = |text: &str| {
            app.post(g.id, BOSS, text, &MessageExtra::default()).unwrap();
            let kai = app.member(g.id, "kai").unwrap();
            let t = prepare(&app, &kai).unwrap();
            told.replace(t.prompt);
            app.db().run(t.run.id).unwrap().card_id
        };
        assert_eq!(turn("@kai go"), Some(one));
        assert!(
            told.borrow().contains("] one (kai)\n  1. [x] a\n  2. [ ] b\n  (`quattro tick N`"),
            "{}",
            told.borrow()
        );
        let two = doing("two");
        assert_eq!(turn("@kai and now"), Some(two), "just given");
        assert_eq!(turn("@kai and now"), None);
        let step = Some(Said { kind: SaidKind::Finished, card: Some(two), answers: None });
        app.post(g.id, "kai", "It works.", &MessageExtra { step, ..Default::default() }).unwrap();
        assert_eq!(turn("@kai and now"), Some(one), "the other one is handed in");
        let _ = std::fs::remove_dir_all(&home);
    }

    /// #card-1208: a turn that fails before it can begin its card names it all the same.
    #[tokio::test]
    async fn a_turn_that_fails_at_its_start_names_its_card() {
        let home = tempfile::tempdir().unwrap();
        let cfg =
            Config { home: home.path().into(), port: 0, max_running: 32, bin: PathBuf::new(), token: String::new() };
        let app = App::new(cfg, Store::memory());
        let (g, kai) = {
            let db = app.db();
            let g = db.create_group("demo", &home.path().to_string_lossy()).unwrap();
            let claude = MemberConfig { engine: Some("claude".into()), ..Default::default() };
            db.create_member(g.id, "lead", true, &claude).unwrap();
            let kai = db.create_member(g.id, "kai", false, &claude).unwrap();
            (g, kai)
        };
        // the card the failure in the chat names, which the app offers to give to someone else
        let fails = || {
            let member = app.db().member(kai.id).unwrap();
            let turn = prepare(&app, &member).unwrap();
            settle(&app, &turn, Outcome { error: Some("no such model".into()), ..Default::default() }, 0);
            let db = app.db();
            let chat = db.messages(g.id, 0, None, 100).unwrap();
            let failed = chat.iter().rfind(|m| m.meta.as_ref().is_some_and(|v| v["code"] == "turn_failed")).unwrap();
            let named = failed.meta.as_ref().unwrap()["params"]["card"]["id"].as_i64();
            assert_eq!(named, db.run(turn.run.id).unwrap().card_id);
            named
        };
        let read = || app.db().sql("DELETE FROM inbox");
        let given =
            |title: &str, after: &[i64]| app.create_card(g.id, "lead", title, "", Some("kai"), None, after).unwrap().id;

        // nothing to do with a card
        app.post(g.id, BOSS, "@kai hello", &MessageExtra::default()).unwrap();
        assert_eq!(fails(), None);
        read();
        let one = given("one", &[]);
        assert_eq!(fails(), Some(one), "just given, not begun");
        read();
        // with several, the one that woke it: also before the one in progress
        let doing = CardPatch { status: Some("doing".into()), ..Default::default() };
        app.update_card(g.id, "kai", one, doing).unwrap();
        let two = given("two", &[]);
        assert_eq!(fails(), Some(two));
        read();
        // of two at once, the one that can begin
        given("later", &[one]);
        let three = given("three", &[]);
        assert_eq!(fails(), Some(three));
        read();
        // a card of somebody else is not its own
        app.create_card(g.id, "kai", "for the lead", "", Some("lead"), None, &[]).unwrap();
        app.post(g.id, BOSS, "@kai hello", &MessageExtra::default()).unwrap();
        assert_eq!(fails(), Some(one), "the one in progress, as before");
    }

    /// A wake shows the routed message however old, the newest unrouted chat from others, and
    /// says how many unseen messages are left out and from where `quattro read --before` finds them.
    #[tokio::test]
    async fn a_wake_counts_and_points_at_what_it_leaves_out() {
        let home = std::env::temp_dir().join(format!("quattro-wake-window-{}", std::process::id()));
        std::fs::create_dir_all(&home).unwrap();
        let cfg = Config { home: home.clone(), port: 0, max_running: 32, bin: PathBuf::new(), token: String::new() };
        let app = App::new(cfg, Store::memory());
        let (g, kai) = {
            let db = app.db();
            let g = db.create_group("demo", &home.to_string_lossy()).unwrap();
            let claude = MemberConfig { engine: Some("claude".into()), ..Default::default() };
            db.create_member(g.id, "lead", true, &claude).unwrap();
            (g.clone(), db.create_member(g.id, "kai", false, &claude).unwrap())
        };
        let x = MessageExtra::default();
        let routed = app.post(g.id, BOSS, "@kai the old one", &x).unwrap();
        let chat: Vec<Message> = (0..40).map(|i| app.post(g.id, "lead", &format!("note {i}"), &x).unwrap()).collect();
        for i in 0..5 {
            app.post(g.id, "kai", &format!("mine {i}"), &x).unwrap();
        }
        let kai = app.db().member(kai.id).unwrap();
        let turn = prepare(&app, &kai).unwrap();
        assert!(turn.prompt.contains(&format!("#{} ", routed.id)), "the routed message is shown");
        assert!(
            turn.prompt.contains("note 39") && turn.prompt.contains("note 10") && !turn.prompt.contains("note 9\n")
        );
        let hint = format!("(10 older unseen; `quattro read --before {}`)", chat[10].id);
        assert!(turn.prompt.contains(&hint), "{}", turn.prompt);
        let _ = std::fs::remove_dir_all(&home);
    }

    /// The boss pauses during a turn: it ends as stopped, not as failed, whatever its engine said; the
    /// member is free, its messages and its session are kept, and it goes on with them.
    #[tokio::test]
    async fn a_pause_ends_a_turn_without_a_failure() {
        let home = tempfile::tempdir().unwrap();
        let cfg =
            Config { home: home.path().into(), port: 0, max_running: 4, bin: PathBuf::new(), token: String::new() };
        let app = App::new(cfg, Store::memory());
        let (g, kai) = {
            let db = app.db();
            let g = db.create_group("demo", &home.path().to_string_lossy()).unwrap();
            let claude = MemberConfig { engine: Some("claude".into()), ..Default::default() };
            db.create_member(g.id, "lead", true, &claude).unwrap();
            (g.id, db.create_member(g.id, "kai", false, &claude).unwrap())
        };
        app.post(g, BOSS, "@kai go", &MessageExtra::default()).unwrap();
        let turn = prepare(&app, &kai).unwrap();
        crate::pause::pause(&app, Some(g)).unwrap();
        turn.pausing.safe_point(&turn.stop);
        let out = Outcome { error: Some("gone".into()), session: Some("s1".into()), ..Default::default() };
        settle(&app, &turn, out, 0);
        let m = app.db().member(kai.id).unwrap();
        assert_eq!((m.status.as_str(), m.activity.as_str(), m.session_id.as_deref()), ("idle", "", Some("s1")));
        let run = app.db().run(turn.run.id).unwrap();
        assert_eq!((run.status.as_str(), run.error), ("stopped", None));
        assert!(app.db().members_to_wake().unwrap().is_empty());
        crate::pause::go_on(&app, Some(g)).unwrap();
        let kai = app.db().members_to_wake().unwrap()[0].clone();
        let again = prepare(&app, &kai).unwrap();
        assert!(again.prompt.contains("@kai go") && again.prompt.contains("pause"), "{}", again.prompt);
        assert_eq!(again.member.session_id.as_deref(), Some("s1"));
    }

    /// GitHub #2: a member dismissed while its turn winds down. The turn ends (here as the engine
    /// reported it: its process gone) a moment after the dismissal.
    async fn dismissed_mid_turn(rejoin: bool) {
        let home = std::env::temp_dir().join(format!("quattro-dismiss-{rejoin}-{}", std::process::id()));
        std::fs::create_dir_all(&home).unwrap();
        let cfg = Config { home: home.clone(), port: 0, max_running: 4, bin: PathBuf::new(), token: String::new() };
        let app = App::new(cfg, Store::memory());
        let (g, kai) = {
            let db = app.db();
            let g = db.create_group("demo", &home.to_string_lossy()).unwrap();
            let agy = MemberConfig { engine: Some("agy".into()), ..Default::default() };
            db.create_member(g.id, "lead", true, &agy).unwrap();
            let kai = db.create_member(g.id, "kai", false, &agy).unwrap();
            (g, kai)
        };
        app.post(g.id, BOSS, "@kai go", &MessageExtra::default()).unwrap();
        let turn = prepare(&app, &kai).unwrap();
        let mut events = app.subscribe();

        app.dismiss(g.id, BOSS, "kai").unwrap();
        if rejoin {
            app.rejoin(g.id, BOSS, kai.id).await.unwrap();
        }
        let out = Outcome { error: Some("agy acp stopped during the turn".into()), ..Default::default() };
        settle(&app, &turn, out, 0);

        // the member is as dismissal (or the rejoin) left it, not "error"
        let row = app.db().member(kai.id).unwrap();
        assert_eq!(row.status, if rejoin { "idle" } else { "working" });
        assert!(!row.activity.contains("stopped during the turn"), "{row:?}");
        // no member update after it left: the app would show it again
        let mut left = false;
        while let Ok(e) = events.try_recv() {
            match e {
                Event::MemberRemoved { .. } => left = true,
                Event::Member { member, .. } if member.id == kai.id => {
                    assert!(rejoin, "an update for a dismissed member after it left: {member:?}");
                    assert_eq!(member.status, "idle", "only the rejoin's own update");
                }
                _ => {}
            }
        }
        assert!(left);
        // no "turn failed" notice for a turn ended by the dismissal
        let notices: Vec<String> = app.db().messages(g.id, 0, None, 50).unwrap().into_iter().map(|m| m.text).collect();
        assert!(!notices.iter().any(|t| t.contains("turn failed")), "{notices:?}");
        assert!(app.running.lock().unwrap().get(&kai.id).is_none());
        let _ = std::fs::remove_dir_all(&home);
    }

    /// A thread closed, or a member dismissed, between the choice of who begins and the claim: no turn,
    /// and the message stays. Closed after the claim, the turn is asked to stop.
    #[tokio::test]
    async fn a_thread_closed_in_between_starts_no_turn() {
        let home = tempfile::tempdir().unwrap();
        let cfg =
            Config { home: home.path().into(), port: 0, max_running: 4, bin: PathBuf::new(), token: String::new() };
        let app = App::new(cfg, Store::memory());
        let g = {
            let db = app.db();
            let g = db.create_group("demo", &home.path().to_string_lossy()).unwrap();
            let agy = MemberConfig { engine: Some("agy".into()), ..Default::default() };
            db.create_member(g.id, "lead", true, &agy).unwrap();
            db.create_member(g.id, "kai", false, &agy).unwrap();
            db.create_member(g.id, "mira", false, &agy).unwrap();
            g.id
        };
        let thread = |title: &str| {
            let t = app.db().begin_thread(g, title, true, None).unwrap().id;
            app.post(t, BOSS, "@kai go", &MessageExtra::default()).unwrap();
            t
        };
        let runs = |g: i64| app.db().runs(g, Some("kai"), None, 5).unwrap().len();

        let before = thread("closed before the claim");
        let kai = app.member(before, "kai").unwrap();
        tick_with(&app, |m| {
            if m.id == kai.id {
                app.close_thread(before, BOSS, "", true).unwrap();
            }
            prepare(&app, m).map(drop)
        })
        .unwrap();
        assert_eq!((runs(before), app.db().pending(kai.id).unwrap().len()), (0, 1));
        assert!(!app.running.lock().unwrap().contains_key(&kai.id));

        let after = thread("closed after it");
        let turn = prepare(&app, &app.member(after, "kai").unwrap()).unwrap();
        app.close_thread(after, BOSS, "", true).unwrap();
        tokio::time::timeout(Duration::from_secs(5), turn.stop.notified()).await.expect("asked to stop");

        app.post(g, BOSS, "@mira go", &MessageExtra::default()).unwrap();
        let mira = app.member(g, "mira").unwrap();
        app.dismiss(g, BOSS, "mira").unwrap();
        assert!(prepare(&app, &mira).is_err());
    }

    /// Dismissed, back and woken while the old turn still stops: the next one begins when that has
    /// ended, and an old turn's end touches neither the handle nor the session of a newer one.
    #[tokio::test]
    async fn a_turn_after_a_rejoin_waits_for_the_old_one() {
        let home = tempfile::tempdir().unwrap();
        let cfg =
            Config { home: home.path().into(), port: 0, max_running: 4, bin: PathBuf::new(), token: String::new() };
        let app = App::new(cfg, Store::memory());
        let (g, kai) = {
            let db = app.db();
            let g = db.create_group("demo", &home.path().to_string_lossy()).unwrap();
            let agy = MemberConfig { engine: Some("agy".into()), ..Default::default() };
            db.create_member(g.id, "lead", true, &agy).unwrap();
            (g.id, db.create_member(g.id, "kai", false, &agy).unwrap())
        };
        let due = || {
            let mut turns = vec![];
            tick_with(&app, |m| {
                turns.push(prepare(&app, m)?);
                Ok(())
            })
            .unwrap();
            turns
        };
        app.post(g, BOSS, "@kai go", &MessageExtra::default()).unwrap();
        let old = due().remove(0);
        app.dismiss(g, BOSS, "kai").unwrap();
        app.rejoin(g, BOSS, kai.id).await.unwrap();
        app.post(g, BOSS, "@kai again", &MessageExtra::default()).unwrap();
        assert!(due().is_empty(), "the old turn still stops");
        let ended = || Outcome { stopped: true, session: Some("old".into()), ..Default::default() };
        settle(&app, &old, ended(), 0);
        assert_eq!(app.db().member(kai.id).unwrap().session_id, None, "it came back without one");
        let new = due().remove(0);
        assert!(new.prompt.contains("@kai again"), "{}", new.prompt);
        settle(&app, &old, ended(), 0);
        assert_eq!(app.running.lock().unwrap().get(&kai.id).map(|h| h.run_id), Some(new.run.id));
    }

    #[tokio::test]
    async fn a_member_dismissed_during_its_turn_stays_gone() {
        dismissed_mid_turn(false).await;
    }

    #[tokio::test]
    async fn a_member_dismissed_and_back_during_its_turn_keeps_the_rejoin() {
        dismissed_mid_turn(true).await;
    }

    /// #card-756: a member's failed turn wakes its lead with a note only it sees, told once per problem.
    #[tokio::test]
    async fn a_failed_turn_is_told_to_the_lead_only_and_once() {
        let home = std::env::temp_dir().join(format!("quattro-alerts-{}", std::process::id()));
        std::fs::create_dir_all(&home).unwrap();
        let cfg = Config { home: home.clone(), port: 0, max_running: 4, bin: PathBuf::new(), token: String::new() };
        let app = App::new(cfg, Store::memory());
        let (g, lead, kai) = {
            let db = app.db();
            let g = db.create_group("demo", &home.to_string_lossy()).unwrap();
            let codex = MemberConfig { engine: Some("codex".into()), ..Default::default() };
            let lead = db.create_member(g.id, "lead", true, &codex).unwrap();
            let kai = db.create_member(g.id, "kai", false, &codex).unwrap();
            db.create_member(g.id, "mira", false, &codex).unwrap();
            (g, lead, kai)
        };
        let run = |app: &Arc<App>, who: &Member, out: Outcome| {
            app.post(g.id, BOSS, &format!("@{} go", who.name), &MessageExtra::default()).unwrap();
            let member = app.db().member(who.id).unwrap();
            let turn = prepare(app, &member).unwrap();
            settle(app, &turn, out, 0);
        };
        let failed = |e: &str| Outcome { error: Some(e.into()), ..Default::default() };
        let notes = |app: &Arc<App>| -> Vec<Message> {
            app.db().pending(lead.id).unwrap().into_iter().filter(|m| m.kind == "note").collect()
        };
        let mut events = app.subscribe();
        run(&app, &kai, failed("API Error: 500 token refresh failed"));

        // the lead is woken with the note …
        let n = notes(&app);
        assert_eq!(n.len(), 1, "{n:?}");
        assert!(n[0].text.contains("kai's turn failed: API Error: 500 token refresh failed"), "{}", n[0].text);
        assert!(n[0].text.contains("message @kai"));
        assert!(app.db().members_to_wake().unwrap().iter().any(|m| m.id == lead.id));
        // … which nobody else sees: not the app's chat, search or unread marks, nor another member
        let note = n[0].id;
        {
            let db = app.db();
            let chat = db.messages(g.id, 0, None, 100).unwrap();
            assert!(chat.iter().all(|m| m.id != note));
            assert!(
                db.messages_matching(g.id, Some("token refresh"), None, None, 100)
                    .unwrap()
                    .iter()
                    .all(|m| m.id != note)
            );
            assert!(!db.unread_ids(g.id, 100).unwrap().contains(&note));
            assert!(db.last_shown_message_id(g.id).unwrap() < note);
            assert!(db.unseen(g.id, 0, "mira", 100, usize::MAX).unwrap().iter().all(|m| m.id != note));
            assert!(db.unseen(g.id, 0, "lead", 100, usize::MAX).unwrap().iter().any(|m| m.id == note));
            // the visible notice in the chat stays as it was
            let told = chat.iter().find(|m| m.kind == "system" && m.text.starts_with("kai's turn failed")).unwrap();
            // it names the turn, which the member's page of this chat lists
            let meta = serde_json::to_value(&told.meta).unwrap();
            assert_eq!(meta["params"]["run"], db.runs(g.id, Some("kai"), None, 20).unwrap()[0].id);
            assert!(meta["params"]["seconds"].is_i64() && meta["params"]["card"].is_null());
        }
        while let Ok(e) = events.try_recv() {
            if let Event::Message { message, .. } = e {
                assert_ne!(message.kind, "note", "a note went to the app");
            }
        }

        // the same failure again: not told again; another one is
        run(&app, &kai, failed("API Error: 500 token refresh failed"));
        assert_eq!(notes(&app).len(), 1);
        run(&app, &kai, failed("codex app-server stopped during the turn"));
        assert_eq!(notes(&app).len(), 2);
        // a turn that ends well clears it: the first failure is told again
        run(&app, &kai, Outcome { ok: true, ..Default::default() });
        run(&app, &kai, failed("API Error: 500 token refresh failed"));
        assert_eq!(notes(&app).len(), 3);

        // the lead's own failure: nobody to tell
        run(&app, &lead, failed("boom"));
        let all = app.db().unseen(g.id, 0, "lead", 1000, usize::MAX).unwrap();
        assert!(!all.iter().any(|m| m.kind == "note" && m.text.contains("lead's turn")));
        let _ = std::fs::remove_dir_all(&home);
    }

    /// Only a member waking a member counts; at each further 100 the lead is told who woke whom, and
    /// nothing stops.
    #[tokio::test]
    async fn the_lead_is_told_when_members_wake_each_other_often() {
        let home = std::env::temp_dir().join(format!("quattro-relay-{}", std::process::id()));
        std::fs::create_dir_all(&home).unwrap();
        let cfg = Config { home: home.clone(), port: 0, max_running: 8, bin: PathBuf::new(), token: String::new() };
        let app = App::new(cfg, Store::memory());
        let (g, lead, kai) = {
            let db = app.db();
            let g = db.create_group("demo", &home.to_string_lossy()).unwrap();
            let agy = MemberConfig { engine: Some("agy".into()), ..Default::default() };
            let lead = db.create_member(g.id, "lead", true, &agy).unwrap();
            let kai = db.create_member(g.id, "kai", false, &agy).unwrap();
            (g, lead, kai)
        };
        let start = |who: &Member| {
            let member = app.db().member(who.id).unwrap();
            prepare(&app, &member).unwrap()
        };
        let used = || app.db().group(g.id).unwrap().chain_used;

        // the system waking members: a notice, a note for the lead, another group's lead
        app.notify(g.id, crate::coded::Notice::reloaded("kai"), &["kai"]);
        start(&kai);
        app.note_to_lead(g.id, "kai's turn failed: x");
        start(&lead);
        let from = serde_json::json!({ "group": "other", "lead": "lead", "computer": null });
        app.relay_in(g.id, from, "hello from the other group", vec![], None).unwrap();
        start(&lead);
        assert_eq!(used(), 0, "nothing the system wakes for is counted");

        // members waking members are counted, until the boss speaks
        let notes = || {
            let all = app.db().unseen(g.id, 0, "lead", 1000, usize::MAX).unwrap();
            all.into_iter().filter(|m| m.kind == "note" && m.text.contains("woken each other")).collect::<Vec<_>>()
        };
        app.post(g.id, "lead", "@kai go on", &MessageExtra::default()).unwrap();
        start(&kai);
        assert_eq!(used(), 1);
        app.post(g.id, BOSS, "carry on", &MessageExtra::default()).unwrap();
        assert_eq!(used(), 0);
        start(&lead);

        for n in 1..=200 {
            let (by, to) = if n % 4 == 0 { ("kai", &lead) } else { ("lead", &kai) };
            app.post(g.id, by, &format!("@{} go on", to.name), &MessageExtra::default()).unwrap();
            start(to);
            assert_eq!((used(), notes().len()), (n, n as usize / 100));
        }
        let told = notes();
        assert!(
            told[0]
                .text
                .contains("100 times since the boss last spoke: lead woke kai 75\u{d7}, kai woke lead 25\u{d7}.")
        );
        assert!(told[1].text.contains("200 times") && told[1].text.contains("again at 300"), "{}", told[1].text);
        let _ = std::fs::remove_dir_all(&home);
    }

    /// [prompt-english]: for a group whose own words are all English, everything Quattro adds to a
    /// member's turn (system prompt, wake-up sections, notices, decisions, cards, library) is too.
    #[tokio::test]
    async fn what_quattro_injects_is_english() {
        let home = std::env::temp_dir().join(format!("quattro-english-{}", std::process::id()));
        std::fs::create_dir_all(&home).unwrap();
        let cfg = Config { home: home.clone(), port: 0, max_running: 8, bin: PathBuf::new(), token: String::new() };
        let app = App::new(cfg, Store::memory());
        let (g, lead, kai) = {
            let db = app.db();
            let g = db.create_group("demo", &home.to_string_lossy()).unwrap();
            let agy = MemberConfig { engine: Some("agy".into()), ..Default::default() };
            let lead = db.create_member(g.id, "lead", true, &agy).unwrap();
            let role = MemberConfig { role: Some("backend".into()), ..agy };
            let kai = db.create_member(g.id, "kai", false, &role).unwrap();
            (g, lead, kai)
        };
        let lib = app.library_dir(g.id);
        std::fs::create_dir_all(&lib).unwrap();
        std::fs::write(lib.join("rules.md"), "---\nsummary: how we work\nby: lead\n---\nbody\n").unwrap();

        // cards: a parent, a dependency, an assignment
        let parent = app.create_card(g.id, "lead", "Search", "the feature", None, None, &[]).unwrap();
        let first =
            app.create_card(g.id, "lead", "Backend filter", "do it", Some("kai"), Some(parent.id), &[]).unwrap();
        app.create_card(g.id, "lead", "App search", "then this", Some("kai"), Some(parent.id), &[first.id]).unwrap();
        // a decision with a recommended option (no answer)
        let ask = MessageExtra {
            ask: true,
            options: vec!["Ship it".into(), "Wait".into()],
            recommend: Some("A".into()),
            ..Default::default()
        };
        app.post(g.id, "lead", "Release now?", &ask).unwrap();
        // notices the system writes, a note for the lead, another group's lead
        app.notify(g.id, crate::coded::Notice::reloaded("kai"), &["kai"]);
        app.notify(g.id, crate::coded::Notice::wake_failed("kai", 3, "check build", "no such command"), &["kai"]);
        app.note_to_lead(g.id, "kai's turn failed: boom");
        let from = serde_json::json!({ "group": "other", "lead": "lead", "computer": "Mac" });
        app.relay_in(g.id, from, "hello from the other group", vec![], None).unwrap();
        let waiting = crate::model::Waiting {
            kind: "card".into(),
            what: "Backend filter".into(),
            since: String::new(),
            until: None,
            wakeup: None,
            card: Some(first.id),
            pid: None,
        };
        app.db().set_waiting(kai.id, Some(&waiting)).unwrap();

        for who in [&lead, &kai] {
            let member = app.db().member(who.id).unwrap();
            let turn = prepare(&app, &member).unwrap();
            for (what, text) in [("system prompt", &turn.system), ("wake-up", &turn.prompt)] {
                assert!(
                    prompts::non_english(text).is_none(),
                    "{}'s {what} has non-English text: {:?}\n{text}",
                    who.name,
                    prompts::non_english(text)
                );
            }
            let shows = if who.is_lead { "Waits for the boss (1)" } else { "- A: Ship it (recommended)" };
            assert!(turn.prompt.contains(shows), "{}", turn.prompt);
        }
        let _ = std::fs::remove_dir_all(&home);
    }

    /// Turns begin by free memory: a few always, the boss's lead in a main chat too; the rest wait
    /// and say so, the boss's messages and the project with the fewest at work first.
    #[tokio::test]
    async fn turns_wait_for_a_place_and_say_so() {
        let home = tempfile::tempdir().unwrap();
        let cfg =
            Config { home: home.path().into(), port: 0, max_running: 20, bin: PathBuf::new(), token: String::new() };
        let app = App::new(cfg, Store::memory());
        let gb = |n: u64| n * crate::memory::GB;
        let memory = |ram: u64| {
            *app.places.free.lock().unwrap() = Some(crate::memory::Free { ram, promised: gb(99), total: gb(32) });
        };
        let claude = MemberConfig { engine: Some("claude".into()), ..Default::default() };
        let project = |name: &str, members: &[&str]| {
            let db = app.db();
            let g = db.create_group(name, &home.path().to_string_lossy()).unwrap().id;
            db.create_member(g, "lead", true, &claude).unwrap();
            members.iter().for_each(|m| drop(db.create_member(g, m, false, &claude).unwrap()));
            g
        };
        let (one, two) = (project("one", &["a", "b", "c", "d", "e", "f"]), project("two", &["a", "b"]));
        let say = |g: i64, from: &str, text: &str| drop(app.post(g, from, text, &MessageExtra::default()).unwrap());
        // who is at work; the turns' own tasks have not run yet (nothing is awaited here)
        let at_work = |g: i64| -> Vec<String> {
            app.db().members(g).unwrap().into_iter().filter(|m| m.status == "working").map(|m| m.name).collect()
        };
        let member = |g: i64, name: &str| app.db().members(g).unwrap().into_iter().find(|m| m.name == name).unwrap();
        let waits = |g: i64, name: &str| member(g, name).waiting.map(|w| w.kind);

        // no memory: four begin, two of each project though project one asked first
        memory(gb(1));
        say(one, "lead", "@a @b @c @d @e go on");
        say(two, "lead", "@a @b go on");
        tick(&app).unwrap();
        assert_eq!((at_work(one), at_work(two)), (vec!["a".into(), "b".into()], vec!["a".into(), "b".into()]));
        assert_eq!(waits(one, "c").as_deref(), Some("memory"));
        assert_eq!(waits(one, "f"), None, "nobody wrote to it");
        assert_eq!(app.db().waited_for(one).unwrap(), ["c", "d", "e"]);
        let since = member(one, "c").waiting.unwrap().since;
        let line = crate::waiting::describe(&member(one, "c").waiting.unwrap());
        assert_eq!(line, "a free place: this computer is short of memory");

        // what a member waits on is worked out again (a turn elsewhere ended): still the place
        app.waiting_changed(one);
        assert_eq!(waits(one, "c").as_deref(), Some("memory"));

        // a lead the boss wrote to never waits, in the main chat or in a thread; a member does
        let hello = MessageExtra::default();
        let thread = app.begin_thread(one, "", None, "one more matter", &hello).unwrap().0.id;
        say(one, BOSS, "@lead @f both of you");
        tick(&app).unwrap();
        assert_eq!(at_work(one), ["lead", "a", "b"]);
        assert_eq!(at_work(thread), ["lead"]);
        assert_eq!(waits(one, "f").as_deref(), Some("memory"));
        assert_eq!(member(one, "c").waiting.unwrap().since, since, "the same wait");

        // room for one more (six just begun still grow): the one the boss wrote to, before who waits longer
        memory(gb(4) + 7 * (150 << 20) + (50 << 20));
        tick(&app).unwrap();
        assert!(at_work(one).contains(&"f".to_string()));
        assert_eq!(waits(one, "c").as_deref(), Some("memory"));

        // plenty of memory: everyone begins, each once
        memory(gb(30));
        tick(&app).unwrap();
        assert_eq!(at_work(one).len(), 7);
        assert_eq!(app.running.lock().unwrap().len(), 10);
        assert!(app.db().waited_for(one).unwrap().is_empty());

        // an engine that could not be put away is looked at again; not one whose member has a turn
        let (busy, resting) = (member(one, "a"), member(two, "lead"));
        still_there(&app, &busy);
        still_there(&app, &resting);
        assert_eq!(app.idle.lock().unwrap().keys().copied().collect::<Vec<_>>(), [resting.id]);
    }

    /// `--max-running` holds whatever memory is free, and 0 begins nothing.
    #[tokio::test]
    async fn the_limit_holds_whatever_memory_is_free() {
        for max in [0, 1] {
            let home = tempfile::tempdir().unwrap();
            let cfg = Config {
                home: home.path().into(),
                port: 0,
                max_running: max,
                bin: PathBuf::new(),
                token: String::new(),
            };
            let app = App::new(cfg, Store::memory());
            let g = app.db().create_group("demo", &home.path().to_string_lossy()).unwrap().id;
            let claude = MemberConfig { engine: Some("claude".into()), ..Default::default() };
            app.db().create_member(g, "lead", true, &claude).unwrap();
            let kai = app.db().create_member(g, "kai", false, &claude).unwrap().id;
            let ada = app.db().create_member(g, "ada", false, &claude).unwrap().id;
            app.post(g, "lead", "@kai @ada go on", &MessageExtra::default()).unwrap();
            tick(&app).unwrap();
            let member = |id: i64| app.db().member(id).unwrap();
            assert_eq!(member(kai).status, ["idle", "working"][max]);
            assert_eq!(member(ada).status, "idle");
            assert_eq!(
                member(ada).waiting.map(|w| w.what),
                (max > 0).then(|| "a free place: 1 turns run already".into())
            );
        }
    }

    /// A thread split off from another begins with a copy of the member's session there, from main or
    /// where the engine cannot with the talk; the session there stays the member's own.
    #[tokio::test]
    async fn a_thread_split_off_brings_its_memory_or_the_talk() {
        let home = tempfile::tempdir().unwrap();
        let cfg =
            Config { home: home.path().into(), port: 0, max_running: 8, bin: PathBuf::new(), token: String::new() };
        let app = App::new(cfg, Store::memory());
        let g = {
            let db = app.db();
            let g = db.create_group("demo", &home.path().to_string_lossy()).unwrap().id;
            let of = |engine: &str| MemberConfig { engine: Some(engine.into()), ..Default::default() };
            db.create_member(g, "lead", true, &of("claude")).unwrap();
            db.create_member(g, "kai", false, &of("agy")).unwrap();
            g
        };
        let none = MessageExtra::default();
        let say = |g: i64, text: &str| app.post(g, BOSS, text, &none).unwrap().id;
        let turn = |g: i64, name: &str| prepare(&app, &app.member(g, name).unwrap()).unwrap();
        let work = |g: i64, name: &str, session: &str| {
            let t = turn(g, name);
            settle(&app, &t, Outcome { ok: true, session: Some(session.into()), ..Default::default() }, 0);
            std::thread::sleep(Duration::from_millis(5));
        };
        let codes = |g: i64| -> Vec<String> {
            let said = app.db().messages(g, 0, None, 50).unwrap();
            said.iter().filter_map(|m| Some(m.meta.as_ref()?["params"]["why"].as_str()?.to_string())).collect()
        };

        let card = app.create_card(g, BOSS, "Paint the door", "", None, None, &[]).unwrap().id;
        say(g, "@lead @kai APPLE");
        work(g, "lead", "main-lead");
        let asked = say(g, &format!("@lead PEAR, see #card-{card}"));
        work(g, "lead", "main-lead");

        // from main: the talk around the message, never the session
        let (a, first) = app.begin_thread(g, "", Some((g, Some(asked))), "", &none).unwrap();
        assert!(first.is_none() && !a.titled && a.title.as_deref().unwrap().contains("PEAR"), "{a:?}");
        assert!(!a.origin.as_ref().unwrap().whole);
        assert!(app.db().members_to_wake().unwrap().iter().all(|m| m.group_id == g), "nobody works in it yet");
        say(a.id, "@lead @kai go on");
        let t = turn(a.id, "lead");
        assert!(t.fork.is_none());
        for part in ["the group's Main thread", "You do not remember", "APPLE", "PEAR", "Paint the door"] {
            assert!(t.prompt.contains(part), "{part}: {}", t.prompt);
        }
        settle(&app, &t, Outcome { ok: true, session: Some("a-lead".into()), ..Default::default() }, 0);
        work(a.id, "kai", "a-kai");
        say(a.id, "@lead again");
        let t = turn(a.id, "lead");
        assert!(t.prompt.contains("work begun there stays there") && !t.prompt.contains("APPLE"), "{}", t.prompt);
        settle(&app, &t, Outcome { ok: true, session: Some("a-lead".into()), ..Default::default() }, 0);

        // from that thread, at a message: a copy of the session, cut there
        let at = app.db().messages(a.id, 0, None, 1).unwrap()[0].clone();
        say(a.id, "@kai LATER");
        work(a.id, "kai", "a-kai");
        let b = app.begin_thread(g, "Window", Some((a.id, Some(at.id))), "@kai @lead go", &none).unwrap().0;
        assert!(b.origin.as_ref().unwrap().whole && b.titled);
        let t = turn(b.id, "lead");
        let (from, without) = t.fork.as_ref().expect("a copy");
        assert_eq!((from.session.as_str(), from.at.to_rfc3339()), ("a-lead", at.created_at.clone()));
        assert!(t.prompt.contains("You are a copy") && !t.prompt.contains("LATER"));
        assert!(without.contains("You do not remember") && without.contains("LATER"));
        assert_eq!(app.member(a.id, "lead").unwrap().session_id.as_deref(), Some("a-lead"));

        // a session too long is not copied; one near its engine's limit is
        let there = app.member(a.id, "lead").unwrap().id;
        let later = (chrono::Utc::now() + chrono::Duration::days(1)).fixed_offset();
        let last = app.db().runs_around(there, &later).unwrap().0.unwrap().id;
        for (used, size, long) in [(250_000, Some(258_000), false), (400_000, None, false), (400_001, None, true)] {
            app.db().set_run_usage(last, None, Some(&crate::model::ContextUse { used, size })).unwrap();
            let d = app.begin_thread(g, "", Some((a.id, None)), "@lead go", &none).unwrap().0;
            assert_eq!(d.origin.as_ref().unwrap().whole, !long, "{used}");
            let t = turn(d.id, "lead");
            assert_eq!(t.fork.is_none(), long, "{used}");
            assert_eq!(codes(d.id), if long { vec!["long"] } else { vec![] });
            assert_eq!(t.prompt.contains("You do not remember"), long);
        }

        // kai's engine cannot cut, and kai went on there
        assert!(turn(b.id, "kai").fork.is_none());
        assert_eq!(codes(b.id), ["cut"]);
        assert!(app.db().group(b.id).unwrap().origin.unwrap().whole, "the lead still has its own");
        // … as it is now, it can
        let c = app.begin_thread(g, "", Some((a.id, None)), "@kai go", &none).unwrap().0;
        assert_eq!(turn(c.id, "kai").fork.unwrap().0.session, "a-kai");
        assert!(codes(c.id).is_empty());
        app.fork_lost(c.id, &app.member(c.id, "lead").unwrap(), crate::fork::Why::Failed);
        assert!(!app.db().group(c.id).unwrap().origin.unwrap().whole);

        // a chat of another project is not one to split off from
        let other = app.db().create_group("other", &home.path().to_string_lossy()).unwrap().id;
        assert!(app.begin_thread(g, "X", Some((other, None)), "", &none).is_err());
    }

    /// Renamed while it works, with cards and a thread: all of it goes on under the new name, and
    /// the running turn, which only knows the old one, is still it.
    #[tokio::test]
    async fn a_member_renamed_at_work_keeps_everything() {
        let home = tempfile::tempdir().unwrap();
        let cfg =
            Config { home: home.path().into(), port: 0, max_running: 8, bin: PathBuf::new(), token: String::new() };
        let app = App::new(cfg, Store::memory());
        let g = {
            let db = app.db();
            let g = db.create_group("demo", &home.path().to_string_lossy()).unwrap().id;
            let claude = MemberConfig { engine: Some("claude".into()), ..Default::default() };
            db.create_member(g, "lead", true, &claude).unwrap();
            let opus = db.create_member(g, "opus", false, &claude).unwrap();
            db.create_member(g, "kai", false, &claude).unwrap();
            db.set_session(opus.id, Some("session")).unwrap();
            g
        };
        let none = MessageExtra::default();
        let t = app.begin_thread(g, "Footer", None, "", &none).unwrap().0.id;
        let card = app.create_card(g, "opus", "Header", "", Some("opus"), None, &[]).unwrap().id;
        let there = app.create_card(t, BOSS, "Footer", "", Some("opus"), None, &[]).unwrap().id;
        let said = app.post(g, "opus", "hello @kai", &none).unwrap().id;
        let asked = app.post(g, BOSS, "@opus @kai go", &none).unwrap().id;
        let turn = prepare(&app, &app.member(g, "opus").unwrap()).unwrap();
        let old = member_env(&app, g, &turn.member).await;
        assert!(old.contains(&("QUATTRO_MEMBER".into(), "opus".into())));

        // who may, and to what
        assert!(app.rename(g, "kai", "opus", "noa").is_err(), "a member does not");
        assert!(app.rename(g, "lead", "opus", "kai").is_err(), "taken");
        assert!(app.rename(g, "lead", "opus", "all").is_err(), "reserved");
        assert!(app.rename(g, BOSS, "lead", "noa").is_err(), "every member's rules name @lead");
        let before = app.member(g, "opus").unwrap();
        let mut events = app.subscribe();
        let m = app.rename(t, "lead", "opus", "noa").unwrap();
        assert_eq!((m.group_id, m.name.as_str()), (t, "noa"));
        let first = events.try_recv().unwrap();
        assert!(
            matches!(first, Event::MemberRenamed { group_id, from, to } if group_id == g && from == "opus" && to == "noa")
        );

        let m = app.member(g, "noa").unwrap();
        assert_eq!((m.id, m.session_id.as_deref(), m.status.as_str()), (before.id, Some("session"), "working"));
        assert_eq!(app.db().card(g, card).unwrap().assignee.as_deref(), Some("noa"));
        assert_eq!(app.db().card(g, card).unwrap().created_by, "noa");
        assert_eq!(app.db().card(t, there).unwrap().assignee.as_deref(), Some("noa"));
        let said = app.db().message(g, said).unwrap();
        assert_eq!((said.sender.as_str(), said.text.as_str()), ("noa", "hello @kai"));
        let asked = app.db().message(g, asked).unwrap();
        assert_eq!((asked.mentions, asked.text.as_str()), (vec!["noa".into(), "kai".into()], "@opus @kai go"));

        // the turn at work says and does things under its old name; others may still call it by that
        assert_eq!(app.db().add_aside(g, &turn.member.name, turn.run.id, "looking").unwrap().sender, "noa");
        assert_eq!(app.member(g, "opus").unwrap().id, before.id);
        app.update_card(g, "noa", card, CardPatch { assignee: Some("opus".into()), ..Default::default() }).unwrap();
        assert_eq!(app.db().card(g, card).unwrap().assignee.as_deref(), Some("noa"));
        assert_eq!(app.post(g, "kai", "@opus @noa done", &none).unwrap().mentions, ["noa"]);
        settle(&app, &turn, Outcome { ok: true, session: Some("session".into()), ..Default::default() }, 0);
        assert_eq!(app.member(g, "noa").unwrap().status, "idle");

        // its next turn knows the new name, with the same conversation; a member told of it
        let next = prepare(&app, &app.member(g, "noa").unwrap()).unwrap();
        assert_eq!(next.member.session_id.as_deref(), Some("session"));
        assert!(next.system.contains("noa") && !next.system.contains("opus"));
        assert!(next.prompt.contains("lead renamed opus to noa"), "{}", next.prompt);

        // the old name is free again, and then someone else's
        let codex = MemberConfig { engine: Some("codex".into()), ..Default::default() };
        let new = app.recruit(g, BOSS, "opus", codex.clone()).unwrap();
        assert_eq!(app.member(g, "opus").unwrap().id, new.id);
        // without a name: one of the list, for a title that fits
        let title = |t: &str| MemberConfig { title: Some(t.into()), ..codex.clone() };
        let picked = app.recruit(g, BOSS, "", title("  Test   Lab ")).unwrap();
        assert!(picked.name.len() >= 3 && picked.title == "Test Lab");
        assert_eq!(app.member(t, &picked.name).unwrap().title, "Test Lab");
        assert!(app.configure(g, "kai", title("everything that has to do with tests")).is_err());
    }

    /// The daemon goes down in the first turn of a session: the retry goes on in it, with the message.
    #[tokio::test]
    async fn a_first_turn_cut_short_is_gone_on_with_in_its_session() {
        let home = tempfile::tempdir().unwrap();
        let cfg =
            Config { home: home.path().into(), port: 0, max_running: 8, bin: PathBuf::new(), token: String::new() };
        let app = App::new(cfg, Store::memory());
        let g = {
            let db = app.db();
            let g = db.create_group("demo", &home.path().to_string_lossy()).unwrap().id;
            let claude = MemberConfig { engine: Some("claude".into()), ..Default::default() };
            db.create_member(g, "lead", true, &claude).unwrap();
            g
        };
        app.post(g, BOSS, "@lead open a thread", &MessageExtra::default()).unwrap();
        let first = prepare(&app, &app.member(g, "lead").unwrap()).unwrap();
        assert_eq!(first.member.session_id, None);
        // what the turn stores when its engine reports the session (`TurnCtx::started`)
        app.db().set_session(first.member.id, Some("new")).unwrap();

        app.db().recover_interrupted().unwrap();
        app.db().recover_interrupted().unwrap(); // another restart before dispatch
        let due = app.db().members_to_wake().unwrap();
        let again = prepare(&app, &due[0]).unwrap();
        assert_eq!(again.member.session_id.as_deref(), Some("new"));
        assert!(again.fork.is_none() && again.prompt.contains("open a thread"));
        assert_eq!(again.prompt.matches("same job").count(), 1);
    }

    /// One member at work in main and in a thread at once: each turn gets its own chat, conversation,
    /// folders and cards, a message meanwhile reaches its own side only, and a stop or the switch too.
    #[tokio::test]
    async fn a_member_works_in_main_and_a_thread_at_once() {
        let home = tempfile::tempdir().unwrap();
        let cfg =
            Config { home: home.path().into(), port: 0, max_running: 8, bin: PathBuf::new(), token: String::new() };
        let app = App::new(cfg, Store::memory());
        let g = {
            let db = app.db();
            let g = db.create_group("demo", &home.path().to_string_lossy()).unwrap();
            let claude = MemberConfig { engine: Some("claude".into()), ..Default::default() };
            db.create_member(g.id, "lead", true, &claude).unwrap();
            let kai = db.create_member(g.id, "kai", false, &claude).unwrap();
            db.set_session(kai.id, Some("main-session")).unwrap();
            g.id
        };
        let t = app.begin_thread(g, "Footer", None, "", &MessageExtra::default()).unwrap().0.id;
        let place = |g: i64| app.member(g, "kai").unwrap();
        app.create_card(g, BOSS, "Header card", "", None, None, &[]).unwrap();
        app.create_card(t, BOSS, "Footer card", "", None, None, &[]).unwrap();

        let say = |g: i64, text: &str| app.post(g, BOSS, text, &MessageExtra::default()).unwrap().id;
        say(g, "@kai APPLE");
        say(t, "@kai PEAR");
        let due = app.db().members_to_wake().unwrap();
        assert_eq!(
            due.iter().map(|m| m.id).collect::<Vec<_>>(),
            [place(g).id, place(t).id],
            "neither waits for the other"
        );
        let mut turns: Vec<Turn> = due.iter().map(|m| prepare(&app, m).unwrap()).collect();
        let (mut b, mut a) = (turns.pop().unwrap(), turns.pop().unwrap());
        assert_eq!(a.member.session_id.as_deref(), Some("main-session"));
        assert_eq!(b.member.session_id, None, "a conversation of its own, blank");
        assert!(a.prompt.contains("APPLE") && !a.prompt.contains("PEAR") && !a.prompt.contains("Footer card"));
        assert!(b.prompt.contains("PEAR") && !b.prompt.contains("APPLE") && !b.prompt.contains("Header card"));
        assert_ne!(a.system, b.system, "each names its own scratch folder");
        for name in ["QUATTRO_GROUP", "TEMP"] {
            let of = |env: Vec<(String, String)>| env.into_iter().find(|(k, _)| k == name).unwrap().1;
            assert_ne!(of(member_env(&app, g, &a.member).await), of(member_env(&app, t, &b.member).await), "{name}");
        }

        // a message while both work goes to its own side's turn
        say(t, "@kai more for the thread");
        let more = b.live.as_mut().unwrap().try_recv().unwrap();
        assert!(more.text.contains("more for the thread"));
        app.taken(b.member.id, b.run.id, &more);
        assert!(a.live.as_mut().unwrap().try_recv().is_err());

        // one ends: its conversation and state, not the other's
        settle(&app, &b, Outcome { ok: true, session: Some("thread-session".into()), ..Default::default() }, 0);
        assert_eq!((place(t).status.as_str(), place(t).session_id.as_deref()), ("idle", Some("thread-session")));
        assert_eq!((place(g).status.as_str(), place(g).session_id.as_deref()), ("working", Some("main-session")));
        let there = place(t).id;
        assert!(app.db().pending(there).unwrap().is_empty());

        // closed: the turn in the thread is stopped, main's is not
        say(t, "@kai again");
        let m = place(t);
        let b = prepare(&app, &m).unwrap();
        app.close_thread(t, BOSS, "", true).unwrap();
        let stopped = |t: &Turn| {
            let stop = t.stop.clone();
            async move { tokio::time::timeout(Duration::from_millis(50), stop.notified()).await.is_ok() }
        };
        assert!(stopped(&b).await && !stopped(&a).await);
        assert!(app.post(t, BOSS, "@kai", &MessageExtra::default()).is_err());
        assert!(app.post(g, BOSS, "@kai", &MessageExtra::default()).is_ok());

        // and a project takes its threads with it
        app.delete_group(g).unwrap();
        assert!(app.db().groups().unwrap().is_empty());
    }

    /// What a member reads with `quattro read` during a turn belongs to that turn, like the task it
    /// began with: settled when the turn succeeds, pending again (once) when it fails or is stopped.
    #[tokio::test]
    async fn what_a_turn_read_is_settled_with_the_turn() {
        let home = tempfile::tempdir().unwrap();
        let cfg =
            Config { home: home.path().into(), port: 0, max_running: 8, bin: PathBuf::new(), token: String::new() };
        let app = App::new(cfg, Store::memory());
        let (g, kai) = {
            let db = app.db();
            let g = db.create_group("demo", &home.path().to_string_lossy()).unwrap();
            let claude = MemberConfig { engine: Some("claude".into()), ..Default::default() };
            db.create_member(g.id, "lead", true, &claude).unwrap();
            (g.id, db.create_member(g.id, "kai", false, &claude).unwrap().id)
        };
        let say = |text: &str| app.post(g, BOSS, text, &MessageExtra::default()).unwrap().id;
        let start = |id: i64| {
            let m = app.db().member(id).unwrap();
            prepare(&app, &m).unwrap()
        };
        let pending = |id: i64| app.db().pending(id).unwrap().iter().map(|m| m.id).collect::<Vec<_>>();
        let read = |id: i64| app.read_unseen(id, 50).unwrap().0.iter().map(|m| m.id).collect::<Vec<_>>();
        let again = |id: i64| app.db().set_status(id, "idle", "").unwrap();
        // a message that reaches the member while it works, by `quattro read` only: the turn's input is closed
        let late = |id: i64, text: &str| {
            app.running.lock().unwrap().get_mut(&id).unwrap().input = None;
            say(text)
        };
        let failed = || Outcome { error: Some("API Error: 500".into()), ..Default::default() };
        let desk = kai;

        // the turn fails: the task and what was read come back, once
        let task = say("@kai a long job");
        let t = start(desk);
        let more = late(desk, "@kai and this");
        assert_eq!(read(desk), [more]);
        assert_eq!(read(desk), Vec::<i64>::new(), "shown once in a turn");
        assert!(app.db().members_to_wake().unwrap().iter().all(|m| m.id != kai));
        settle(&app, &t, failed(), 0);
        assert_eq!(pending(desk), [task, more]);

        // stopped by the boss: kept for the next time too
        again(desk);
        let t = start(desk);
        assert_eq!(pending(desk), Vec::<i64>::new());
        read(desk);
        settle(&app, &t, Outcome { stopped: true, ..Default::default() }, 0);
        assert_eq!(pending(desk), [task, more]);
        assert!(app.db().members_to_wake().unwrap().iter().all(|m| m.id != kai), "until it is retried");

        // the turn succeeds: nothing comes back
        again(desk);
        let t = start(desk);
        let last = late(desk, "@kai one more");
        assert_eq!(read(desk), [last]);
        settle(&app, &t, Outcome { ok: true, ..Default::default() }, 0);
        assert_eq!(pending(desk), Vec::<i64>::new());
        assert!(app.db().members_to_wake().unwrap().iter().all(|m| m.id != kai));

        // read outside a turn: done
        say("@kai later");
        read(desk);
        assert_eq!(pending(desk), Vec::<i64>::new());
    }
}
