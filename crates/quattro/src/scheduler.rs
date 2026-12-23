//! Wakes members: picks idle members with pending routed messages, claims
//! those messages for a run, runs one headless turn of the member's engine
//! and settles the run (ack on success, release on failure or stop).
//!
//! Handing over to a newer daemon: no new turn starts; once every running turn can be followed on
//! by the next daemon (engine::adoptable), they are left to it and this daemon exits. The next
//! daemon takes them first thing ([`adopt`]) and settles them as if it had started them.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use anyhow::Result;
use tokio::sync::{Notify, mpsc};

use crate::app::{App, RunHandle};
use crate::engine::{self, Outcome};
use crate::model::{BOSS, Event, Group, Member, Message, Run, SYSTEM, Seat};
use crate::prompts::{self, Vars, Wake};

/// Messages given to a conversation started anew in place of an earlier one (forum mode).
const RECAP: i64 = 20;
/// Unrouted chat shown as context in a wake prompt.
const AMBIENT_LIMIT: i64 = 30;

pub async fn run(app: Arc<App>) {
    match adopt(&app) {
        // no Codex turn to follow on: a Codex server left running has nothing to do
        Ok(engines) if !engines.iter().any(|e| e == "codex") => engine::codex::end_left(&app.cfg.home).await,
        Ok(_) => {}
        Err(e) => eprintln!("quattro: taking over the turns the previous daemon left: {e:#}"),
    }
    idle_from_start(&app);
    loop {
        // handing over to a newer daemon: leave once every running turn can go on there (and
        // pushes to the boss going out now have gone)
        if app.draining() {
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
/// between go to the turn now, as they would have. Returns the engines of the turns taken.
fn adopt(app: &Arc<App>) -> Result<Vec<String>> {
    let left = app.db().take_handoffs()?;
    let engines = left.iter().map(|(run, _)| run.engine.clone()).collect();
    for (run, handoff) in left {
        let found = {
            let db = app.db();
            db.member_at(run.seat()).and_then(|m| Ok((m, db.group(run.group_id)?)))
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
        eprintln!("quattro: following on the turn of {} (run {})", member.name, run.id);
        let turn = begin(app, member, group, run, String::new(), String::new(), Some(state), read_upto);
        let (group_id, seat) = (turn.group.id, turn.member.seat());
        tokio::spawn(execute(app.clone(), turn));
        app.deliver_live(group_id, &[seat]);
    }
    Ok(engines)
}

/// A member not working whose engine still holds it in memory: since when, and on which engine
/// (the one whose process it is, should the member's engine change meanwhile).
pub struct Idle {
    pub engine: String,
    pub since: Instant,
}

impl Idle {
    pub fn now(engine: &str) -> Self {
        Self { engine: engine.to_string(), since: Instant::now() }
    }
}

/// Members not working when the daemon starts count as idle from now: sessions a previous daemon
/// left live are put away after a while too.
fn idle_from_start(app: &Arc<App>) {
    let members: Vec<Member> = {
        let db = app.db();
        let groups = db.groups().unwrap_or_default();
        groups
            .iter()
            .flat_map(|g| db.members(g.id).unwrap_or_default())
            .flat_map(|m| db.seats(m.id).unwrap_or_default())
            .filter(|m| m.topic == 0 || m.session_id.is_some())
            .collect()
    };
    let running = app.running.lock().unwrap_or_else(|e| e.into_inner());
    let mut idle = app.idle.lock().unwrap_or_else(|e| e.into_inner());
    for m in members.into_iter().filter(|m| !running.contains_key(&m.seat())) {
        idle.entry(m.seat()).or_insert_with(|| Idle::now(&m.engine));
    }
}

/// The idle members whose engine process is put away now: idle for their engine's
/// [`engine::park_after`] (its conversation is kept; the next message brings it back). A shared
/// process counts from its most recently idle member, so one member idle for long does not take
/// it from another that just finished.
fn due_to_park(idle: &HashMap<Seat, Idle>, running: impl Fn(Seat) -> bool, now: Instant) -> Vec<Seat> {
    let mut latest: HashMap<&str, Instant> = HashMap::new();
    for i in idle.values().filter(|i| engine::shared_process(&i.engine)) {
        let at = latest.entry(i.engine.as_str()).or_insert(i.since);
        *at = (*at).max(i.since);
    }
    idle.iter()
        .filter(|(id, i)| {
            let since = latest.get(i.engine.as_str()).copied().unwrap_or(i.since);
            !running(**id) && now.saturating_duration_since(since) >= engine::park_after(&i.engine)
        })
        .map(|(id, _)| *id)
        .collect()
}

/// Starts a turn for every member that needs one, within the concurrency cap (leads are exempt);
/// puts away the engine processes of members idle for a while.
fn tick(app: &Arc<App>) -> Result<()> {
    // handing over to a newer daemon: start nothing (run() leaves once nothing runs)
    if app.draining() {
        return Ok(());
    }
    park_idle(app);
    let candidates = app.db().members_to_wake()?;
    for m in candidates {
        // (a member over the cap waits; a lead later in the list still starts)
        if !has_room(app, &m) {
            continue;
        }
        if let Some(turn) = prepare(app, &m)? {
            let app = app.clone();
            tokio::spawn(async move { execute(app, turn).await });
        }
    }
    Ok(())
}

/// Whether a turn of this conversation may start now. The desk of a lead always may (it is what
/// takes the boss's words and frees everyone else); a lead's topics count for its own limit only.
fn has_room(app: &App, m: &Member) -> bool {
    if m.is_lead && m.topic == 0 {
        return true;
    }
    if !m.is_lead && member_turns(app) >= app.cfg.max_running {
        return false;
    }
    let running = app.running.lock().unwrap_or_else(|e| e.into_inner());
    let own = running.keys().filter(|s| s.member == m.id && !(m.is_lead && s.topic == 0)).count();
    own < app.cfg.topics_per_member
}

/// Running turns that count toward the cap: every turn but a lead's.
fn member_turns(app: &App) -> usize {
    app.running.lock().unwrap_or_else(|e| e.into_inner()).values().filter(|h| !h.lead).count()
}

fn park_idle(app: &Arc<App>) {
    let due: Vec<Seat> = {
        let running = app.running.lock().unwrap_or_else(|e| e.into_inner());
        let mut idle = app.idle.lock().unwrap_or_else(|e| e.into_inner());
        let due = due_to_park(&idle, |id| running.contains_key(&id), Instant::now());
        for id in &due {
            idle.remove(id);
        }
        due
    };
    for seat in due {
        // the member may have left meanwhile
        if let Ok(m) = app.db().member_at(seat) {
            tokio::spawn(async move { engine::park(&m).await });
        }
    }
}

/// A claimed turn, ready to run.
struct Turn {
    member: Member,
    group: Group,
    run: Run,
    system: String,
    prompt: String,
    /// engine::TurnCtx::recap
    recap: Option<String>,
    stop: Arc<Notify>,
    /// Messages that arrive while the turn runs, for engines that take them mid-turn.
    live: Option<mpsc::UnboundedReceiver<String>>,
    /// The engine's reports about the turn, for engines that send them (engine::reports_turns).
    hooks: Option<mpsc::UnboundedReceiver<serde_json::Value>>,
    /// A turn a previous daemon left: what its engine needs to follow it on.
    adopt: Option<serde_json::Value>,
    /// The member's engine reloads its setup before this turn (App::reload).
    reload: bool,
    /// Where the engine's handoff reports go (RunHandle::handoff).
    handoff: Arc<std::sync::Mutex<Option<serde_json::Value>>>,
    /// Set when the member is dismissed during the turn (RunHandle::dismissed).
    dismissed: Arc<std::sync::atomic::AtomicBool>,
}

/// Whether agents may start another agent-triggered run in a group.
enum Budget {
    Allow,
    Deny,
    /// Denied, and this call is the one that paused the group.
    JustPaused(Group),
    /// The same for one topic: its budget is spent, the group goes on.
    TopicPaused,
}

/// Messages from the boss always wake. A member waking another (its own message) spends the
/// group's chain budget, which resets when the boss posts; what the system wakes a member for (a
/// card ready, a wake-up it set, a note for the lead, a message from another group) does not, but
/// waits like the rest while the group is paused.
///
/// In forum mode each topic has that budget, and the group a few times it as the outer limit.
fn check_budget(db: &crate::store::Store, group: &Group, topic: i64, pending: &[Message]) -> Result<Budget> {
    if pending.iter().any(|x| x.sender == BOSS) {
        return Ok(Budget::Allow);
    }
    if group.paused || (topic != 0 && db.topic_chain(topic)?.1) {
        return Ok(Budget::Deny);
    }
    // a member's name has no `@`: `lead@<group>` is another group's lead (crate::remote::relay)
    let by_member = |x: &Message| x.sender != SYSTEM && !x.sender.contains('@');
    if !pending.iter().any(by_member) {
        return Ok(Budget::Allow);
    }
    let whole = if group.topics_on { group.chain_budget * crate::store::GROUP_BUDGET } else { group.chain_budget };
    if group.chain_used >= whole {
        return Ok(if db.pause_chain(group.id)? { Budget::JustPaused(db.group(group.id)?) } else { Budget::Deny });
    }
    if topic == 0 {
        db.charge_chain(group.id)?;
    } else if db.topic_chain(topic)?.0 >= group.chain_budget {
        return Ok(if db.pause_topic(topic)? { Budget::TopicPaused } else { Budget::Deny });
    } else {
        db.charge_topic(group.id, topic)?;
    }
    Ok(Budget::Allow)
}

/// Claims the member's pending messages for a new run and builds its prompt.
/// Returns `None` when the group's chain budget does not allow the run.
fn prepare(app: &Arc<App>, m: &Member) -> Result<Option<Turn>> {
    let db = app.db();
    let group = db.group(m.group_id)?;
    let seat = m.seat();
    let pending = db.pending(seat)?;
    match check_budget(&db, &group, m.topic, &pending)? {
        Budget::Allow => {}
        Budget::Deny => return Ok(None),
        Budget::JustPaused(g) => {
            drop(db);
            app.emit(Event::Group { group: g.clone() });
            app.system_message(g.id, crate::coded::Notice::chain_paused(g.chain_used));
            return Ok(None);
        }
        Budget::TopicPaused => {
            drop(db);
            app.notify_in(group.id, m.topic, crate::coded::Notice::chain_paused(group.chain_budget), &[]);
            return Ok(None);
        }
    }

    app.idle.lock().unwrap_or_else(|e| e.into_inner()).remove(&seat);
    let run = db.create_run(m, "")?;
    db.claim_ids(m.id, run.id, &pending.iter().map(|x| x.id).collect::<Vec<_>>())?;
    // everything posted so far is now read by this member (the "working" event carries it: 已读)
    let read_to = db.max_message_id(m.group_id)?;
    db.advance_cursor(seat, read_to)?;
    let member = db.set_status(seat, "working", "starting")?;
    let reload = db.take_reload(seat)?;

    // Routed messages always; recent unrouted chat as context, capped.
    let ambient = db.unseen(m, AMBIENT_LIMIT, usize::MAX)?;
    // unseen messages left out are all older than the window (routed ones older still are shown)
    let window = ambient.first().map_or(0, |x| x.id);
    let mut messages: Vec<(Message, bool)> = pending.into_iter().map(|x| (x, true)).collect();
    for x in ambient {
        if !messages.iter().any(|(y, _)| y.id == x.id) {
            messages.push((x, false));
        }
    }
    messages.sort_by_key(|(x, _)| x.id);
    let shown = messages.iter().filter(|(x, _)| x.id > m.cursor && !m.wrote(x)).count() as i64;
    let omitted = (db.count_unseen(m)? - shown).max(0);

    let team = db.members(m.group_id)?;
    let cards = db.cards(m.group_id)?;
    let my_cards: Vec<_> = cards
        .iter()
        .filter(|c| c.assignee.as_deref() == Some(&m.name) && c.status != "done")
        // in a topic: what there is to do here; at the desk: everything
        .filter(|c| m.topic == 0 || c.parent.unwrap_or(c.id) == m.topic)
        .cloned()
        .collect();
    // the turn works on the member's one card in progress, if it has exactly one (not a parent)
    if let [one] = my_cards.iter().filter(|c| c.status == "doing" && c.children.is_empty()).collect::<Vec<_>>()[..] {
        db.set_run_card(run.id, Some(one.id))?;
    }
    let (topic, recap) = if group.topics_on {
        // what the member's conversation had, but for what this prompt shows
        let mut before = db.topic_messages(group.id, m.topic, 0, None, RECAP)?;
        before.retain(|x| !messages.iter().any(|(y, _)| y.id == x.id));
        (Some(topic_view(&db, m, &cards)?), Some(prompts::recap(&before)))
    } else {
        (None, None)
    };
    drop(db);

    let scratch_dir = app.scratch_dir(seat);
    std::fs::create_dir_all(&scratch_dir)?;
    let scratch = scratch_dir.to_string_lossy().replace('\\', "/");
    let vars = Vars { member: &member, group: &group, scratch: &scratch };
    let system = prompts::system(&vars);
    // the lead of a group on an IM channel is told where the boss is
    let im = if member.is_lead { crate::im::prompt_block(app, &group) } else { None };
    let prompt = prompts::wake(&Wake {
        group: &group,
        team: &team,
        messages: &messages,
        omitted,
        omitted_before: window,
        my_cards: &my_cards,
        cards: &cards,
        im,
        boss_on: boss_device(app, group.id),
        library: app.library_for_wake(&member),
        relay: member.is_lead.then(|| relay_line(app, group.id)).flatten(),
        topic: topic.as_deref(),
    });
    let mut turn = begin(app, member, group, run, system, prompt, None, 0);
    turn.reload = reload;
    turn.recap = recap;
    Ok(Some(turn))
}

/// In forum mode, what the conversation is in: its topic (state, brief, open decisions),
/// or the desk; and the group's other open topics, one line each.
fn topic_view(db: &crate::store::Store, m: &Member, cards: &[crate::model::Card]) -> Result<String> {
    let asks = db.open_asks(m.group_id)?;
    let here: Vec<&Message> = asks.iter().filter(|a| a.topic.unwrap_or(0) == m.topic).collect();
    let topic = cards.iter().find(|c| c.id == m.topic);
    let mut others: Vec<&crate::model::Card> =
        cards.iter().filter(|c| c.parent.is_none() && c.status != "done" && c.id != m.topic).collect();
    others.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    Ok(prompts::topic(m, topic, cards, &here, &others))
}

/// For the lead: how much of the relay budget is spent, once it is 70% or more.
fn relay_line(app: &App, group_id: i64) -> Option<String> {
    let g = app.db().group(group_id).ok()?;
    let budget = if g.topics_on { g.chain_budget * crate::store::GROUP_BUDGET } else { g.chain_budget };
    (budget > 0 && g.chain_used * 10 >= budget * 7).then(|| prompts::relay(g.chain_used, budget))
}

/// The paired computer the boss's latest message in the group came from (remote control).
fn boss_device(app: &App, group_id: i64) -> Option<String> {
    let m = app.db().last_boss_message(group_id).ok()??;
    m.meta.as_ref()?.get("device")?.as_str().map(String::from)
}

/// Registers a turn as running (its handle: stop, live input, hook reports, handoff) and tells
/// the app.
#[allow(clippy::too_many_arguments)]
fn begin(
    app: &Arc<App>,
    member: Member,
    group: Group,
    run: Run,
    system: String,
    prompt: String,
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
        system,
        prompt,
        recap: None,
        stop: Arc::new(Notify::new()),
        live,
        hooks,
        adopt,
        reload: false,
        handoff: Arc::default(),
        dismissed: Arc::default(),
    };
    app.running.lock().unwrap_or_else(|e| e.into_inner()).insert(
        turn.member.seat(),
        RunHandle {
            stop: turn.stop.clone(),
            run_id: turn.run.id,
            lead: turn.member.is_lead,
            input,
            hooks: hooks_tx,
            read_upto: Arc::new(read_upto.into()),
            handoff: turn.handoff.clone(),
            dismissed: turn.dismissed.clone(),
        },
    );
    app.emit_member(&turn.member);
    app.emit(Event::Run { group_id: turn.group.id, run: turn.run.clone() });
    turn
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
        std::fs::create_dir_all(crate::leftovers::temp_dir(&app.cfg.home, t.member.seat()))?;
        let env = member_env(&app, t.group.id, &t.member).await;
        let seat = t.member.seat();
        // the turn's latest steps (a turn followed on goes on from those it had)
        let recent = std::sync::Mutex::new(t.run.recent.clone());
        let report = |a: engine::Activity| {
            if t.dismissed.load(std::sync::atomic::Ordering::SeqCst) {
                return;
            }
            // the store is let go before the event (App::emit_member reads it again)
            let set = app.db().set_activity(seat, &a.line, Some(&a.action));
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
        let stats = std::sync::Mutex::new(Stats {
            steps: t.run.steps,
            files: t.run.files.clone(),
            tokens: t.run.tokens,
            context: t.run.context,
        });
        let scratch = app.scratch_dir(seat);
        let (run_id, group_id) = (t.run.id, t.group.id);
        let step = |files: Vec<String>| {
            let (steps, files) = {
                let mut s = stats.lock().unwrap_or_else(|e| e.into_inner());
                s.add(files, &cwd, &scratch);
                (s.steps, s.files.clone())
            };
            if let Ok(run) = app.db().set_run_stats(run_id, steps, &files) {
                app.emit(Event::Run { group_id, run });
            }
        };
        let usage = |used: crate::model::Usage, context: Option<crate::model::ContextUse>| {
            let (tokens, context) = {
                let mut s = stats.lock().unwrap_or_else(|e| e.into_inner());
                if !used.is_zero() {
                    s.tokens.get_or_insert_default().add(&used);
                }
                if let Some(c) = context {
                    s.context = Some(c);
                    if let Some(size) = c.size {
                        crate::alerts::context(&app, &t.member, c.used, size);
                    }
                }
                (s.tokens, s.context)
            };
            if let Ok(run) = app.db().set_run_usage(run_id, tokens.as_ref(), context.as_ref()) {
                app.emit(Event::Run { group_id, run });
            }
        };
        let quota = |q: crate::quota::Quota| app.quota.report(&app, q, true);
        let retried = |error: &str| {
            let n = retries.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
            crate::alerts::retried(&app, &t.member, n, error);
        };
        let slot = t.handoff.clone();
        let handoff = move |state: serde_json::Value| *slot.lock().unwrap_or_else(|e| e.into_inner()) = Some(state);
        let ctx = engine::TurnCtx {
            member: &t.member,
            group_name: &t.group.name,
            cwd: &cwd,
            home: &home,
            system: &t.system,
            prompt: &t.prompt,
            session: t.member.session_id.as_deref(),
            recap: t.recap.as_deref(),
            run_dir: &run_dir,
            log: &log_path,
            env: &env,
            stop: &t.stop,
            live: t.live.as_mut(),
            hooks: t.hooks.as_mut(),
            activity: &report,
            step: &step,
            usage: &usage,
            quota: &quota,
            retried: &retried,
            handoff: &handoff,
            reload: t.reload,
            adopt: t.adopt.as_ref(),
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
fn settle(app: &Arc<App>, t: &Turn, out: Outcome, retried: u32) {
    app.running.lock().unwrap_or_else(|e| e.into_inner()).remove(&t.member.seat());
    let dismissed =
        t.dismissed.load(std::sync::atomic::Ordering::SeqCst) || app.db().active_member(t.member.id).is_err();
    app.idle.lock().unwrap_or_else(|e| e.into_inner()).insert(t.member.seat(), Idle::now(&t.member.engine));
    let settled = (|| -> Result<(Run, Option<Member>)> {
        let db = app.db();
        if out.session.is_some() {
            db.set_session(t.member.seat(), out.session.as_deref())?;
        }
        let (run_status, member_status) = match (out.ok, out.stopped) {
            (true, _) => ("ok", "idle"),
            (false, true) => ("stopped", "stopped"),
            (false, false) => ("failed", "error"),
        };
        if out.ok {
            db.ack_run(t.run.id)?;
        } else {
            db.release_run(t.run.id)?;
        }
        let run = db.finish_run(t.run.id, run_status, out.error.as_deref())?;
        // dismissed during the turn (and maybe back already): the turn ended because of that, so
        // it leaves the member as it is, says nothing and wakes nobody (GitHub #2)
        if dismissed {
            return Ok((run, None));
        }
        let activity = if out.ok { String::new() } else { out.error.clone().unwrap_or_default() };
        let member = db.set_status(t.member.seat(), member_status, &engine::one_line(&activity, 200))?;
        Ok((run, Some(member)))
    })();
    match settled {
        Ok((run, None)) => {
            app.changes.turn_ended(t.group.id);
            app.emit(Event::Run { group_id: t.group.id, run });
        }
        Ok((run, Some(m))) => {
            app.changes.turn_ended(t.group.id);
            app.emit(Event::Run { group_id: t.group.id, run });
            app.emit_member(&m);
            // it asked to reload: woken to go on (its next turn reloads); a turn that did not end
            // well reloads next time without a wake
            if app.db().take_reload_wake(t.member.seat()).unwrap_or(false) && out.ok {
                app.notify_in(
                    t.group.id,
                    t.member.topic,
                    crate::coded::Notice::reloaded(&t.member.name),
                    &[&t.member.name],
                );
            }
            if !out.ok && !out.stopped {
                let why = out.error.as_deref().map(|e| engine::one_line(e, 300)).unwrap_or_default();
                app.notify_in(t.group.id, t.member.topic, crate::coded::Notice::turn_failed(&t.member.name, &why), &[]);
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
    // between turns: what it waits on (a wake-up it set, a build it started …)
    app.waiting_changed(t.group.id);
    app.wake.notify_one();
}

/// A run's steps so far and the files they changed.
#[derive(Default)]
struct Stats {
    steps: i64,
    files: Vec<String>,
    tokens: Option<crate::model::Usage>,
    context: Option<crate::model::ContextUse>,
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
    let temp = crate::leftovers::temp_dir(&app.cfg.home, member.seat()).to_string_lossy().into_owned();
    vec![
        ("QUATTRO_URL".to_string(), format!("http://127.0.0.1:{}", app.cfg.port)),
        ("QUATTRO_GROUP".to_string(), group_id.to_string()),
        ("QUATTRO_MEMBER".to_string(), member.name.clone()),
        // the topic of this conversation: where its messages, reads and wake-ups go (0: the desk)
        ("QUATTRO_TOPIC".to_string(), member.topic.to_string()),
        // where the CLI finds the daemon should it move to another port (crate::address)
        ("QUATTRO_HOME".to_string(), app.cfg.home.to_string_lossy().into_owned()),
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
    use crate::store::{CardPatch, MemberConfig, MessageExtra, Store};

    fn idle_for(now: Instant, engine: &str, minutes: u64) -> Idle {
        Idle { engine: engine.into(), since: now.checked_sub(Duration::from_secs(minutes * 60)).unwrap() }
    }

    fn sorted(mut ids: Vec<i64>) -> Vec<i64> {
        ids.sort();
        ids
    }

    /// The member as if it had read nothing.
    fn unread(db: &Store, group_id: i64, name: &str) -> Member {
        Member { cursor: 0, ..db.member_by_name(group_id, name).unwrap() }
    }

    fn desks<const N: usize>(idle: [(i64, Idle); N]) -> HashMap<Seat, Idle> {
        idle.map(|(id, i)| (Seat::desk(id), i)).into()
    }

    fn parked(idle: &HashMap<Seat, Idle>, busy: impl Fn(i64) -> bool, now: Instant) -> Vec<i64> {
        sorted(due_to_park(idle, |s| busy(s.member), now).into_iter().map(|s| s.member).collect())
    }

    #[test]
    fn each_engine_is_put_away_after_its_own_idle_time() {
        let now = Instant::now();
        let idle = desks([
            (1, idle_for(now, "agy", 1)),
            (2, idle_for(now, "agy", 2)),
            (3, idle_for(now, "claude", 2)),
            (4, idle_for(now, "claude", 3)),
            (5, idle_for(now, "codex", 9)),
            (6, idle_for(now, "other", 10)),
        ]);
        assert_eq!(parked(&idle, |_| false, now), vec![2, 4, 6]);
        // a member working again is not put away
        assert_eq!(parked(&idle, |id| id == 4, now), vec![2, 6]);
    }

    #[test]
    fn a_shared_process_waits_for_its_most_recently_idle_member() {
        let now = Instant::now();
        // codex member 1 idle for long, member 2 finished a minute ago: the app-server stays
        let mut idle =
            desks([(1, idle_for(now, "codex", 30)), (2, idle_for(now, "codex", 1)), (3, idle_for(now, "claude", 5))]);
        assert_eq!(parked(&idle, |_| false, now), vec![3]);
        // all of them idle long enough: put away together
        idle.insert(Seat::desk(2), idle_for(now, "codex", 10));
        assert_eq!(parked(&idle, |_| false, now), vec![1, 2, 3]);
    }

    #[test]
    fn steps_and_the_files_they_change() {
        let (cwd, scratch) = (Path::new("/work/app"), Path::new("/home/q/members/3/scratch"));
        let mut s = Stats { steps: 2, files: vec!["/work/app/a.rs".into()], ..Default::default() };
        s.add(vec![], cwd, scratch);
        s.add(vec!["src/b.rs".into(), "/work/app/a.rs".into()], cwd, scratch);
        s.add(vec!["/home/q/members/3/scratch/note.md".into()], cwd, scratch);
        assert_eq!(s.steps, 5, "every step counts, an edit of a scratch file too");
        assert_eq!(s.files, ["/work/app/a.rs", "/work/app/src/b.rs"], "once each, scratch left out");
    }

    /// A turn works on the member's one card in progress; with two, on neither (no guessing).
    #[tokio::test]
    async fn a_turn_works_on_the_one_card_in_progress() {
        let home = std::env::temp_dir().join(format!("quattro-turn-card-{}", std::process::id()));
        std::fs::create_dir_all(&home).unwrap();
        let cfg = Config {
            home: home.clone(),
            port: 0,
            max_running: 32,
            topics_per_member: 4,
            bin: PathBuf::new(),
            token: String::new(),
        };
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
            let c = app.create_card(g.id, "lead", title, "", Some("kai"), None, &[], 0).unwrap();
            app.update_card(g.id, BOSS, c.id, CardPatch { status: Some("doing".into()), ..Default::default() })
                .unwrap();
            c.id
        };
        let one = doing("one");
        let turn = |text: &str| {
            app.post(g.id, BOSS, text, &MessageExtra::default()).unwrap();
            let kai = app.member(g.id, "kai").unwrap();
            let t = prepare(&app, &kai).unwrap().expect("a turn");
            app.db().run(t.run.id).unwrap().card_id
        };
        assert_eq!(turn("@kai go"), Some(one));
        doing("two");
        assert_eq!(turn("@kai and now"), None);
        let _ = std::fs::remove_dir_all(&home);
    }

    /// A wake shows the routed message however old, the newest unrouted chat from others, and
    /// says how many unseen messages are left out and from where `quattro read --before` finds them.
    #[tokio::test]
    async fn a_wake_counts_and_points_at_what_it_leaves_out() {
        let home = std::env::temp_dir().join(format!("quattro-wake-window-{}", std::process::id()));
        std::fs::create_dir_all(&home).unwrap();
        let cfg = Config {
            home: home.clone(),
            port: 0,
            max_running: 32,
            topics_per_member: 4,
            bin: PathBuf::new(),
            token: String::new(),
        };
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
        let turn = prepare(&app, &kai).unwrap().expect("a turn");
        assert!(turn.prompt.contains(&format!("#{} ", routed.id)), "the routed message is shown");
        assert!(
            turn.prompt.contains("note 39") && turn.prompt.contains("note 10") && !turn.prompt.contains("note 9\n")
        );
        let hint = format!("(10 older unseen; `quattro read --before {}`)", chat[10].id);
        assert!(turn.prompt.contains(&hint), "{}", turn.prompt);
        let _ = std::fs::remove_dir_all(&home);
    }

    /// GitHub #2: a member dismissed while its turn winds down. The turn ends (here as the engine
    /// reported it: its process gone) a moment after the dismissal.
    fn dismissed_mid_turn(rejoin: bool) {
        let home = std::env::temp_dir().join(format!("quattro-dismiss-{rejoin}-{}", std::process::id()));
        std::fs::create_dir_all(&home).unwrap();
        let cfg = Config {
            home: home.clone(),
            port: 0,
            max_running: 4,
            topics_per_member: 4,
            bin: PathBuf::new(),
            token: String::new(),
        };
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
        let turn = prepare(&app, &kai).unwrap().expect("kai's turn starts");
        let mut events = app.subscribe();

        app.dismiss(g.id, BOSS, "kai").unwrap();
        if rejoin {
            app.rejoin(g.id, BOSS, kai.id).unwrap();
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
        assert!(app.running.lock().unwrap().get(&Seat::desk(kai.id)).is_none());
        let _ = std::fs::remove_dir_all(&home);
    }

    #[tokio::test]
    async fn a_member_dismissed_during_its_turn_stays_gone() {
        dismissed_mid_turn(false);
    }

    #[tokio::test]
    async fn a_member_dismissed_and_back_during_its_turn_keeps_the_rejoin() {
        dismissed_mid_turn(true);
    }

    /// #card-756: a member's failed turn wakes its lead with a note only it sees, told once per problem.
    #[tokio::test]
    async fn a_failed_turn_is_told_to_the_lead_only_and_once() {
        let home = std::env::temp_dir().join(format!("quattro-alerts-{}", std::process::id()));
        std::fs::create_dir_all(&home).unwrap();
        let cfg = Config {
            home: home.clone(),
            port: 0,
            max_running: 4,
            topics_per_member: 4,
            bin: PathBuf::new(),
            token: String::new(),
        };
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
            let turn = prepare(app, &member).unwrap().expect("the turn starts");
            settle(app, &turn, out, 0);
        };
        let failed = |e: &str| Outcome { error: Some(e.into()), ..Default::default() };
        let notes = |app: &Arc<App>| -> Vec<Message> {
            app.db().pending(Seat::desk(lead.id)).unwrap().into_iter().filter(|m| m.kind == "note").collect()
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
            assert!(db.unseen(&unread(&db, g.id, "mira"), 100, usize::MAX).unwrap().iter().all(|m| m.id != note));
            assert!(db.unseen(&unread(&db, g.id, "lead"), 100, usize::MAX).unwrap().iter().any(|m| m.id == note));
            // the visible notice in the chat stays as it was
            assert!(chat.iter().any(|m| m.kind == "system" && m.text.starts_with("kai's turn failed")));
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
        let all = {
            let db = app.db();
            db.unseen(&unread(&db, g.id, "lead"), 1000, usize::MAX).unwrap()
        };
        assert!(!all.iter().any(|m| m.kind == "note" && m.text.contains("lead's turn")));
        let _ = std::fs::remove_dir_all(&home);
    }

    /// #card-819: only a member waking a member spends the relay budget; the lead sees it from 70%.
    #[tokio::test]
    async fn the_relay_budget_counts_members_waking_members() {
        let home = std::env::temp_dir().join(format!("quattro-relay-{}", std::process::id()));
        std::fs::create_dir_all(&home).unwrap();
        let cfg = Config {
            home: home.clone(),
            port: 0,
            max_running: 8,
            topics_per_member: 4,
            bin: PathBuf::new(),
            token: String::new(),
        };
        let app = App::new(cfg, Store::memory());
        let (g, lead, kai) = {
            let db = app.db();
            let g = db.create_group("demo", &home.to_string_lossy()).unwrap();
            assert_eq!(g.chain_budget, 100, "the default");
            let agy = MemberConfig { engine: Some("agy".into()), ..Default::default() };
            let lead = db.create_member(g.id, "lead", true, &agy).unwrap();
            let kai = db.create_member(g.id, "kai", false, &agy).unwrap();
            db.update_group(g.id, None, None, Some(3)).unwrap();
            (g, lead, kai)
        };
        let start = |who: &Member| {
            let member = app.db().member(who.id).unwrap();
            prepare(&app, &member).unwrap()
        };
        let used = || app.db().group(g.id).unwrap().chain_used;

        // the system waking members: a notice, a note for the lead, another group's lead
        app.notify(g.id, crate::coded::Notice::reloaded("kai"), &["kai"]);
        assert!(start(&kai).is_some());
        app.note_to_lead(g.id, 0, "kai's turn failed: x");
        assert!(start(&lead).is_some());
        let from = serde_json::json!({ "group": "other", "lead": "lead", "computer": null });
        app.relay_in(g.id, from, "hello from the other group", vec![], None).unwrap();
        assert!(start(&lead).is_some());
        assert_eq!(used(), 0, "nothing the system wakes for is counted");

        // members waking members: counted, and the group pauses at the budget
        for n in 1..=3 {
            app.post(g.id, "lead", "@kai go on", &MessageExtra::default()).unwrap();
            assert!(start(&kai).is_some());
            assert_eq!(used(), n);
        }
        app.post(g.id, "lead", "@kai one more", &MessageExtra::default()).unwrap();
        assert!(start(&kai).is_none(), "over the budget");
        assert!(app.db().group(g.id).unwrap().paused);
        // paused: a system wake waits too, until the boss speaks
        app.notify(g.id, crate::coded::Notice::reloaded("kai"), &["kai"]);
        assert!(start(&kai).is_none());
        app.post(g.id, BOSS, "carry on", &MessageExtra::default()).unwrap();
        assert_eq!(used(), 0);
        assert!(!app.db().group(g.id).unwrap().paused);
        assert!(start(&kai).is_some());

        // the lead's wake text names the budget from 70% (7 of 10), not below, not for others
        app.db().update_group(g.id, None, None, Some(10)).unwrap();
        let prompt_at = |n: i64, who: &Member| {
            app.post(g.id, BOSS, "reset", &MessageExtra::default()).unwrap();
            for _ in 0..n {
                app.db().charge_chain(g.id).unwrap();
            }
            app.notify(g.id, crate::coded::Notice::reloaded(&who.name), &[&who.name]);
            start(who).unwrap().prompt
        };
        assert!(prompt_at(7, &lead).contains("Relay budget: members have woken each other 7 of 10 times"));
        assert!(!prompt_at(6, &lead).contains("Relay budget"));
        assert!(!prompt_at(9, &kai).contains("Relay budget"));
        app.db().update_group(g.id, None, None, Some(0)).unwrap();
        assert!(!prompt_at(0, &lead).contains("Relay budget"), "0: members never wake each other; nothing to show");
        let _ = std::fs::remove_dir_all(&home);
    }

    /// [prompt-english]: for a group whose own words are all English, everything Quattro adds to a
    /// member's turn (system prompt, wake-up sections, notices, decisions, cards, library) is too.
    #[tokio::test]
    async fn what_quattro_injects_is_english() {
        let home = std::env::temp_dir().join(format!("quattro-english-{}", std::process::id()));
        std::fs::create_dir_all(&home).unwrap();
        let cfg = Config {
            home: home.clone(),
            port: 0,
            max_running: 8,
            topics_per_member: 4,
            bin: PathBuf::new(),
            token: String::new(),
        };
        let app = App::new(cfg, Store::memory());
        let (g, lead, kai) = {
            let db = app.db();
            let g = db.create_group("demo", &home.to_string_lossy()).unwrap();
            let agy = MemberConfig { engine: Some("agy".into()), ..Default::default() };
            let lead = db.create_member(g.id, "lead", true, &agy).unwrap();
            let role = MemberConfig { role: Some("backend".into()), ..agy };
            let kai = db.create_member(g.id, "kai", false, &role).unwrap();
            db.update_group(g.id, None, None, Some(10)).unwrap();
            (g, lead, kai)
        };
        let lib = app.library_dir(g.id);
        std::fs::create_dir_all(&lib).unwrap();
        std::fs::write(lib.join("rules.md"), "---\nsummary: how we work\nby: lead\n---\nbody\n").unwrap();

        // members waking members: the lead sees the relay budget (from 7 of 10)
        for _ in 0..7 {
            app.post(g.id, "lead", "@kai go on", &MessageExtra::default()).unwrap();
            let member = app.db().member(kai.id).unwrap();
            assert!(prepare(&app, &member).unwrap().is_some());
        }
        // cards: a parent, a dependency, an assignment
        let parent = app.create_card(g.id, "lead", "Search", "the feature", None, None, &[], 0).unwrap();
        let first =
            app.create_card(g.id, "lead", "Backend filter", "do it", Some("kai"), Some(parent.id), &[], 0).unwrap();
        app.create_card(g.id, "lead", "App search", "then this", Some("kai"), Some(parent.id), &[first.id], 0).unwrap();
        // a decision with a recommended option (no answer: a boss message resets the relay budget)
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
        app.note_to_lead(g.id, 0, "kai's turn failed: boom");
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
        app.db().set_waiting(Seat::desk(kai.id), Some(&waiting)).unwrap();

        for who in [&lead, &kai] {
            let member = app.db().member(who.id).unwrap();
            let turn = prepare(&app, &member).unwrap().expect("a turn");
            for (what, text) in [("system prompt", &turn.system), ("wake-up", &turn.prompt)] {
                assert!(
                    prompts::non_english(text).is_none(),
                    "{}'s {what} has non-English text: {:?}\n{text}",
                    who.name,
                    prompts::non_english(text)
                );
            }
            let shows = if who.is_lead { "Relay budget" } else { "- A: Ship it (recommended)" };
            assert!(turn.prompt.contains(shows), "{}", turn.prompt);
        }
        let _ = std::fs::remove_dir_all(&home);
    }

    #[tokio::test]
    async fn a_lead_starts_while_member_turns_fill_the_cap() {
        let home = std::env::temp_dir().join(format!("quattro-lead-cap-{}", std::process::id()));
        std::fs::create_dir_all(&home).unwrap();
        let cfg = Config {
            home: home.clone(),
            port: 0,
            max_running: 32,
            topics_per_member: 4,
            bin: PathBuf::new(),
            token: String::new(),
        };
        let app = App::new(cfg, Store::memory());
        let (g, kai, lead) = {
            let db = app.db();
            let g = db.create_group("demo", &home.to_string_lossy()).unwrap();
            let claude = MemberConfig { engine: Some("claude".into()), ..Default::default() };
            // kai comes first in the wake order: a capped member must not hold the lead back
            let kai = db.create_member(g.id, "kai", false, &claude).unwrap();
            let lead = db.create_member(g.id, "lead", true, &claude).unwrap();
            (g, kai, lead)
        };
        // 32 member turns running elsewhere
        for id in 0..app.cfg.max_running as i64 {
            let h = RunHandle {
                stop: Arc::default(),
                run_id: -1,
                lead: false,
                input: None,
                hooks: None,
                read_upto: Arc::default(),
                handoff: Arc::default(),
                dismissed: Arc::default(),
            };
            app.running.lock().unwrap().insert(Seat::desk(10_000 + id), h);
        }
        app.post(g.id, BOSS, "@kai @lead both of you", &MessageExtra::default()).unwrap();

        tick(&app).unwrap();

        assert_eq!(app.db().member(lead.id).unwrap().status, "working", "the lead starts over the cap");
        assert!(app.running.lock().unwrap()[&Seat::desk(lead.id)].lead);
        assert_eq!(app.db().member(kai.id).unwrap().status, "idle", "a member waits for room");
        assert_eq!(app.db().pending(Seat::desk(kai.id)).unwrap().len(), 1);
        assert_eq!(member_turns(&app), app.cfg.max_running, "the lead's turn does not count");
        let _ = std::fs::remove_dir_all(&home);
    }

    // ------------------------------------------------------------ forum mode (#card-942)

    struct Forum {
        app: Arc<App>,
        group: Group,
        lead: Member,
        kai: Member,
        home: PathBuf,
    }

    impl Drop for Forum {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.home);
        }
    }

    impl Forum {
        fn new(tag: &str) -> Self {
            let home = std::env::temp_dir().join(format!("quattro-forum-{tag}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&home);
            std::fs::create_dir_all(&home).unwrap();
            let cfg = Config {
                home: home.clone(),
                port: 0,
                max_running: 8,
                topics_per_member: 2,
                bin: PathBuf::new(),
                token: String::new(),
            };
            let app = App::new(cfg, Store::open(&home.join("quattro.db")).unwrap());
            let (group, lead, kai) = {
                let db = app.db();
                let g = db.create_group("demo", &home.to_string_lossy()).unwrap();
                let claude = MemberConfig { engine: Some("claude".into()), ..Default::default() };
                let lead = db.create_member(g.id, "lead", true, &claude).unwrap();
                let kai = db.create_member(g.id, "kai", false, &claude).unwrap();
                (g, lead, kai)
            };
            Self { app, group, lead, kai, home }
        }

        fn on(tag: &str) -> Self {
            let f = Self::new(tag);
            f.app.set_topics(f.group.id, true).unwrap();
            f
        }

        /// A topic whose post names kai.
        fn topic(&self, title: &str) -> i64 {
            let c = self.app.open_topic(self.group.id, title, &format!("@kai {title}"), &MessageExtra::default());
            c.unwrap().id
        }

        fn post(&self, sender: &str, text: &str, topic: i64, from: Option<i64>) -> Message {
            let extra = MessageExtra { topic, from_topic: from, ..Default::default() };
            self.app.post(self.group.id, sender, text, &extra).unwrap()
        }

        fn start(&self, m: &Member, topic: i64) -> Option<Turn> {
            let m = self.app.db().member_at(Seat::new(m.id, topic)).unwrap();
            prepare(&self.app, &m).unwrap()
        }

        fn pending(&self, m: &Member, topic: i64) -> Vec<String> {
            self.app.db().pending(Seat::new(m.id, topic)).unwrap().into_iter().map(|m| m.text).collect()
        }

        fn waiting(&self) -> Vec<Seat> {
            self.app.db().members_to_wake().unwrap().iter().map(Member::seat).collect()
        }

        fn end(&self, t: &Turn, ok: bool) {
            settle(&self.app, t, Outcome { ok, stopped: false, ..Default::default() }, 0);
        }
    }

    #[tokio::test]
    async fn one_member_works_in_two_topics_and_nothing_crosses() {
        let f = Forum::on("two");
        let (a, b) = (f.topic("alpha"), f.topic("beta"));
        assert_eq!(f.waiting(), [Seat::new(f.kai.id, a), Seat::new(f.kai.id, b)]);
        let (mut ta, mut tb) = (f.start(&f.kai, a).unwrap(), f.start(&f.kai, b).unwrap());
        assert!(ta.prompt.contains("@kai alpha") && !ta.prompt.contains("@kai beta"), "{}", ta.prompt);
        assert!(tb.prompt.contains("@kai beta") && !tb.prompt.contains("@kai alpha"), "{}", tb.prompt);
        assert_ne!(ta.member.seat().dir(&f.home), tb.member.seat().dir(&f.home));
        // a third topic waits: two at once is this daemon's limit
        let c = f.topic("gamma");
        assert!(!has_room(&f.app, &f.app.db().member_at(Seat::new(f.kai.id, c)).unwrap()));

        // mid-turn: only to the turn of the topic it was said in
        f.post(BOSS, "@kai more on alpha", a, None);
        assert!(ta.live.as_mut().unwrap().try_recv().unwrap().contains("more on alpha"));
        assert!(tb.live.as_mut().unwrap().try_recv().is_err());

        // `read` in one topic shows and marks that topic only
        f.post("lead", "a note in alpha", a, Some(a));
        f.post("lead", "a note in beta", b, Some(b));
        let read = |topic| -> Vec<String> {
            let (m, _) = f.app.read_unseen(Seat::new(f.kai.id, topic), 50).unwrap();
            m.into_iter().map(|m| m.text).collect()
        };
        assert_eq!(read(a).last().unwrap(), "a note in alpha");
        assert!(read(a).is_empty());
        assert_eq!(read(b), ["a note in beta"]);

        // one fails: its task and all it was given or read is pending again, the other's are done
        f.post(BOSS, "@kai even more on alpha", a, None);
        f.end(&tb, true);
        f.end(&ta, false);
        let back = ["@kai alpha", "@kai more on alpha", "@kai even more on alpha"];
        assert_eq!(f.pending(&f.kai, a), back);
        assert!(f.pending(&f.kai, b).is_empty());
        let status = |topic| f.app.db().member_at(Seat::new(f.kai.id, topic)).unwrap().status;
        assert_eq!((status(a).as_str(), status(b).as_str(), status(0).as_str()), ("error", "idle", "idle"));
        // the lead hears of it in that topic
        assert_eq!(f.pending(&f.lead, a).len(), 1);
        assert!(f.pending(&f.lead, 0).is_empty());
        // tried again: with each of them, once
        f.app.retry(f.group.id, "kai", Some(a)).unwrap();
        let again = f.start(&f.kai, a).unwrap();
        assert_eq!(again.prompt.matches("► #").count(), back.len(), "{}", again.prompt);
        f.end(&again, true);
        assert!(f.pending(&f.kai, a).is_empty());
    }

    #[tokio::test]
    async fn stopping_one_topic_leaves_the_other_running() {
        let f = Forum::on("stop");
        let (a, b) = (f.topic("alpha"), f.topic("beta"));
        let (ta, tb) = (f.start(&f.kai, a).unwrap(), f.start(&f.kai, b).unwrap());
        assert!(f.app.stop(f.kai.id, Some(a)));
        let stopped = |t: &Turn| {
            let stop = t.stop.clone();
            async move { tokio::time::timeout(Duration::from_millis(50), stop.notified()).await.is_ok() }
        };
        assert!(stopped(&ta).await);
        assert!(!stopped(&tb).await);
        // an app that knows no topics stops all of them
        assert!(f.app.stop(f.kai.id, None));
        assert!(stopped(&ta).await && stopped(&tb).await);
    }

    /// A daemon handing over leaves one topic's turn to its successor; the other was cut off.
    #[tokio::test]
    async fn a_restart_keeps_each_topic_s_turn_apart() {
        let f = Forum::on("restart");
        let (a, b) = (f.topic("alpha"), f.topic("beta"));
        let (ta, _tb) = (f.start(&f.kai, a).unwrap(), f.start(&f.kai, b).unwrap());
        let db = f.app.db();
        db.set_handoff(ta.run.id, &serde_json::json!({ "engine": { "session": "s" }, "read_upto": 0 })).unwrap();
        db.recover_interrupted().unwrap();
        let status = |topic| db.member_at(Seat::new(f.kai.id, topic)).unwrap().status;
        assert_eq!((status(a).as_str(), status(b).as_str()), ("working", "error"));
        let pending = |topic| db.pending(Seat::new(f.kai.id, topic)).unwrap().len();
        assert_eq!((pending(a), pending(b)), (0, 1), "one goes on, the other is to be done again");
        let left = db.take_handoffs().unwrap();
        assert_eq!(left.iter().map(|(r, _)| r.seat()).collect::<Vec<_>>(), [Seat::new(f.kai.id, a)]);
    }

    /// The desk's lead and a topic's are two conversations of one member: each wakes the other,
    /// and neither itself.
    #[tokio::test]
    async fn the_desk_and_a_topic_wake_each_other() {
        let f = Forum::on("cross");
        let a = f.topic("alpha");
        let m = f.post("lead", "@lead please summarise", a, Some(0));
        assert_eq!(f.pending(&f.lead, a), ["@lead please summarise"]);
        assert!(f.pending(&f.lead, 0).is_empty());
        // written to the desk, it wakes the desk's
        f.post("lead", "here it is", 0, Some(a));
        assert_eq!(f.pending(&f.lead, 0), ["here it is"]);
        assert_eq!(f.pending(&f.lead, a).len(), 1);
        // a reply stays under the comment it answers, also one written from the desk
        let extra = MessageExtra { topic: a, from_topic: Some(a), reply_to: Some(m.id), ..Default::default() };
        let r = f.app.post(f.group.id, "kai", "half done", &extra).unwrap();
        assert_eq!(r.topic, Some(a));
        assert_eq!(f.pending(&f.lead, a), ["@lead please summarise", "half done"]);
        // talking in its own conversation wakes nobody
        f.post("lead", "@lead to myself", a, Some(a));
        assert_eq!(f.pending(&f.lead, a).len(), 2);
    }

    /// Filed while the desk's turn on it runs, and that turn fails: handled in the topic, once.
    #[tokio::test]
    async fn a_message_filed_by_a_turn_that_fails_is_handled_once() {
        let f = Forum::on("file");
        let a = f.topic("alpha");
        let m = f.post(BOSS, "also do this for alpha", 0, None);
        let desk = f.start(&f.lead, 0).unwrap();
        f.app.forward(f.group.id, "lead", m.id, a).unwrap();
        f.end(&desk, false);
        assert!(f.pending(&f.lead, 0).is_empty(), "done at the desk though its turn failed");
        assert_eq!(f.pending(&f.lead, a), ["also do this for alpha"]);
        assert!(f.app.forward(f.group.id, "lead", m.id, a).is_err(), "filed there once");
        assert!(f.app.forward(f.group.id, "kai", m.id, a).is_err(), "only the lead files");
    }

    #[tokio::test]
    async fn decisions_stay_open_until_answered_and_through_the_switch() {
        let f = Forum::new("asks");
        let g = f.group.id;
        let ask = |text: &str, topic: i64| {
            let extra = MessageExtra { ask: true, topic, from_topic: Some(topic), ..Default::default() };
            f.app.post(g, "lead", text, &extra).unwrap().id
        };
        let open = || -> Vec<String> { f.app.db().open_asks(g).unwrap().into_iter().map(|a| a.text).collect() };
        let answered = ask("Old, answered?", 0);
        let reply = |to: i64| MessageExtra { reply_to: Some(to), ..Default::default() };
        f.app.post(g, BOSS, "yes", &reply(answered)).unwrap();
        ask("Old, open?", 0);
        assert_eq!(open(), ["Old, open?"]);

        f.app.set_topics(g, true).unwrap();
        assert_eq!(open(), ["Old, open?"], "asked again at the desk, not twice");
        let a = f.topic("alpha");
        let one = ask("Which one?", a);
        ask("Which two?", a);
        // said in the topic, about something else: nothing is answered by it
        f.post(BOSS, "by the way, nice work", a, None);
        assert_eq!(open().len(), 3);
        f.app.post(g, BOSS, "the first", &reply(one)).unwrap();
        assert_eq!(open(), ["Old, open?", "Which two?"]);
        // answered in plain words: the lead closes it with what the boss said
        let said = f.post(BOSS, "take B for the second", a, None);
        let two = f.app.db().open_asks(g).unwrap()[1].id;
        assert!(f.app.close_ask(g, "kai", two, said.id).is_err());
        f.app.close_ask(g, "lead", two, said.id).unwrap();
        assert_eq!(open(), ["Old, open?"]);

        ask("Third?", a);
        let before = open();
        f.app.set_topics(g, false).unwrap();
        assert_eq!(open(), before, "off");
        f.app.set_topics(g, true).unwrap();
        assert_eq!(open(), before, "on again");
        f.app.set_topics(g, false).unwrap();
        assert_eq!(open(), before, "off again");
    }

    /// Turned off while a topic still has something for a member: its own conversation gets it.
    #[tokio::test]
    async fn turning_it_off_hands_over_what_is_pending() {
        let f = Forum::on("off");
        let a = f.topic("alpha");
        let t = f.start(&f.kai, a).unwrap();
        assert!(f.app.set_topics(f.group.id, false).is_err(), "not while a turn runs");
        f.end(&t, true);
        f.post(BOSS, "@kai one more", a, None);
        f.app.set_topics(f.group.id, false).unwrap();
        assert_eq!(f.waiting(), [Seat::desk(f.kai.id)]);
        assert_eq!(f.pending(&f.kai, 0), ["@kai one more"]);
        let t = f.start(&f.kai, 0).unwrap();
        assert!(!t.prompt.contains("This topic") && !t.prompt.contains("The desk"), "{}", t.prompt);
    }

    /// The outer limit stops the group; the boss speaking in any post frees it.
    #[tokio::test]
    async fn the_boss_in_a_topic_frees_a_paused_group() {
        let f = Forum::on("freed");
        f.app.db().update_group(f.group.id, None, None, Some(1)).unwrap();
        let group = || f.app.db().group(f.group.id).unwrap();
        let spend = || {
            let mut last = 0;
            for i in 0..4 {
                last = f.app.open_topic(f.group.id, &format!("t{i}"), "x", &MessageExtra::default()).unwrap().id;
            }
            // (opening a post is the boss speaking: the members' part comes after)
            for t in last - 3..=last {
                f.post("lead", "@kai go", t, Some(t));
                if let Some(turn) = f.start(&f.kai, t) {
                    f.end(&turn, true);
                }
            }
            last
        };
        let last = spend();
        assert!(group().paused, "the outer limit was reached");
        f.post(BOSS, "carry on", last, None);
        assert_eq!((group().paused, group().chain_used), (false, 0));
        spend();
        assert!(group().paused);
        f.topic("a new post");
        assert!(!group().paused);
    }

    /// A card someone was told about has a conversation, started or not: it stays a post.
    #[tokio::test]
    async fn a_topic_someone_was_told_about_never_becomes_a_subtask() {
        let f = Forum::on("sub");
        let card = |title: &str, to: Option<&str>| {
            f.app.create_card(f.group.id, "lead", title, "", to, None, &[], 0).unwrap().id
        };
        let (big, part, quiet) = (card("big", None), card("part", Some("kai")), card("quiet", None));
        let under = || CardPatch { parent: Some(big), ..Default::default() };
        assert!(f.app.update_card(f.group.id, "lead", part, under()).is_err());
        assert_eq!(f.waiting(), [Seat::new(f.kai.id, part)]);
        f.post("kai", "done", part, Some(part));
        f.app.update_card(f.group.id, "lead", quiet, under()).unwrap();
    }

    #[tokio::test]
    async fn what_someone_works_on_or_did_is_not_given_to_them_again() {
        let f = Forum::on("claimed");
        let a = f.topic("alpha");
        f.end(&f.start(&f.kai, a).unwrap(), true);
        let m = f.post(BOSS, "@kai build it", 0, None);
        let t = f.start(&f.kai, 0).unwrap();
        let e = f.app.forward(f.group.id, "lead", m.id, a).unwrap_err().to_string();
        assert!(e.contains("@kai is working on"), "{e}");
        f.end(&t, true);
        // done at the desk: filed for the lead there, not for kai again
        f.app.forward(f.group.id, "lead", m.id, a).unwrap();
        assert!(f.pending(&f.kai, a).is_empty());
        assert_eq!(f.pending(&f.lead, a), ["@kai build it"]);
    }

    #[tokio::test]
    async fn forum_mode_takes_only_engines_with_a_conversation_per_topic() {
        for engine in ["agy", "codex"] {
            let f = Forum::new(&format!("engine-{engine}"));
            let g = f.group.id;
            let cfg = || MemberConfig { engine: Some(engine.into()), ..Default::default() };
            let other = f.app.db().create_member(g, "mira", false, &cfg()).unwrap();
            let e = f.app.set_topics(g, true).unwrap_err().to_string();
            assert!(e.contains("@mira") && e.contains(engine), "{e}");
            assert!(!f.app.db().group(g).unwrap().topics_on);
            // nor do they come in later
            f.app.dismiss(g, "lead", "mira").unwrap();
            f.app.set_topics(g, true).unwrap();
            assert!(f.app.rejoin(g, "lead", other.id).is_err());
            assert!(f.app.recruit(g, "lead", "rex", cfg()).is_err());
            assert!(f.app.configure(g, "kai", cfg()).is_err());
        }
    }

    #[tokio::test]
    async fn turning_it_off_leaves_stopped_work_stopped() {
        let f = Forum::on("stopped");
        let a = f.topic("alpha");
        f.app.db().set_status(Seat::new(f.kai.id, a), "stopped", "").unwrap();
        f.app.set_topics(f.group.id, false).unwrap();
        assert!(f.waiting().is_empty());
        assert_eq!(f.app.db().member(f.kai.id).unwrap().status, "stopped");
        f.app.retry(f.group.id, "kai", None).unwrap();
        assert_eq!(f.waiting(), [Seat::desk(f.kai.id)]);
    }

    /// A settled decision reads as one with forum mode off, and is stored as one again when on.
    #[tokio::test]
    async fn settled_decisions_stay_decisions() {
        let f = Forum::on("kinds");
        let (g, a) = (f.group.id, f.topic("alpha"));
        let extra = MessageExtra { ask: true, topic: a, from_topic: Some(a), ..Default::default() };
        let ask = f.app.post(g, "lead", "Blue?", &extra).unwrap().id;
        let yes = f.post(BOSS, "@kai yes, blue", a, None);
        f.app.close_ask(g, "lead", ask, yes.id).unwrap();
        for on in [false, true, false] {
            f.app.set_topics(g, on).unwrap();
            let db = f.app.db();
            let m = db.message(g, ask).unwrap();
            assert_eq!((m.kind.as_str(), m.answered_by), ("ask", Some(yes.id)));
            assert!(db.open_asks(g).unwrap().is_empty());
        }
    }

    /// A group that never had forum mode: every conversation is the member's one, on its old row.
    #[tokio::test]
    async fn without_forum_mode_topics_do_not_exist() {
        let f = Forum::new("none");
        let g = f.group.id;
        assert!(f.app.open_topic(g, "x", "y", &MessageExtra::default()).is_err());
        let m = f.post(BOSS, "@kai hello", 7, None);
        assert_eq!((m.topic, m.from_topic), (None, None));
        assert_eq!(f.waiting(), [Seat::desk(f.kai.id)]);
        let t = f.start(&f.kai, 0).unwrap();
        assert!(t.recap.is_none() && !t.prompt.contains("The desk"));
        assert_eq!(t.member.seat().dir(&f.home), f.home.join("members").join(f.kai.id.to_string()));
        let own = f.app.db().seats(f.kai.id).unwrap();
        assert_eq!(own.len(), 1);
        // the lead's own name wakes nobody, as always
        f.post("lead", "@lead hm", 0, Some(3));
        assert!(f.pending(&f.lead, 0).is_empty());
    }

    /// What a member reads with `quattro read` during a turn belongs to that turn, like the task it
    /// began with: settled when the turn succeeds, pending again (once) when it fails or is stopped.
    #[tokio::test]
    async fn what_a_turn_read_is_settled_with_the_turn() {
        let home = tempfile::tempdir().unwrap();
        let cfg = Config {
            home: home.path().into(),
            port: 0,
            max_running: 8,
            topics_per_member: 4,
            bin: PathBuf::new(),
            token: String::new(),
        };
        let app = App::new(cfg, Store::memory());
        let (g, kai) = {
            let db = app.db();
            let g = db.create_group("demo", &home.path().to_string_lossy()).unwrap();
            let claude = MemberConfig { engine: Some("claude".into()), ..Default::default() };
            db.create_member(g.id, "lead", true, &claude).unwrap();
            (g.id, db.create_member(g.id, "kai", false, &claude).unwrap().id)
        };
        let say =
            |topic: i64, text: &str| app.post(g, BOSS, text, &MessageExtra { topic, ..Default::default() }).unwrap().id;
        let start = |seat: Seat| {
            let m = app.db().member_at(seat).unwrap();
            prepare(&app, &m).unwrap().expect("a turn")
        };
        let pending = |seat: Seat| app.db().pending(seat).unwrap().iter().map(|m| m.id).collect::<Vec<_>>();
        let read = |seat: Seat| app.read_unseen(seat, 50).unwrap().0.iter().map(|m| m.id).collect::<Vec<_>>();
        let again = |seat: Seat| app.db().set_status(seat, "idle", "").unwrap();
        // a message that reaches the member while it works, by `quattro read` only: the turn's input is closed
        let late = |seat: Seat, text: &str| {
            app.running.lock().unwrap().get_mut(&seat).unwrap().input = None;
            say(seat.topic, text)
        };
        let failed = || Outcome { error: Some("API Error: 500".into()), ..Default::default() };
        let desk = Seat::desk(kai);

        // the turn fails: the task and what was read come back, once
        let task = say(0, "@kai a long job");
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
        say(0, "@kai later");
        read(desk);
        assert_eq!(pending(desk), Vec::<i64>::new());

        // two posts at once: each read goes with its own turn
        app.set_topics(g, true).unwrap();
        let post = |title: &str| {
            let id = app.create_card(g, "lead", title, "", None, None, &[], 0).unwrap().id;
            (Seat::new(kai, id), say(id, "@kai do it"))
        };
        let ((a, task_a), (b, _)) = (post("a"), post("b"));
        let (ta, tb) = (start(a), start(b));
        let (more_a, more_b) = (late(a, "@kai more for a"), late(b, "@kai more for b"));
        assert_eq!((read(a), read(b)), (vec![more_a], vec![more_b]));
        settle(&app, &tb, Outcome { ok: true, ..Default::default() }, 0);
        settle(&app, &ta, failed(), 0);
        assert_eq!((pending(a), pending(b)), (vec![task_a, more_a], vec![]));
    }
}
