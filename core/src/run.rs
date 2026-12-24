//! Runs sessions: starts what the schedule says, passes on what comes for a running one, and writes
//! down how it ended.

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use tokio::sync::mpsc::{UnboundedSender, unbounded_channel};
use tokio::time::Instant;

use crate::contract::{Engine, Id, Ms, Now};
use crate::core::Core;
use crate::engine::fault::Fault;
use crate::engine::{Inbox, Incoming, Job, Report, Sent, Start};
use crate::flow::{self, Given};
use crate::model::{Again, first_line};
use crate::pieces::Pieces;
use crate::prompt::{self, Beginning, Thread};
use crate::store::{Open, SessionInfo, Store, Tx, Wake};
use crate::{log, schedule};

/// A session at rest this long gives its process's memory back, and the project's folder: Windows lets nobody
/// rename or remove one that a process works in. Waking it again takes a second or three and no more tokens:
/// the prompt cache does not go with the process. (Long enough for a boss who writes again after a minute or two.)
const REST: Duration = Duration::from_mins(3);

/// How many of the project's posts a new moderator hears of: open ones, and the last done.
const OTHER_POSTS: (i64, i64) = (60, 20);

#[derive(Default)]
struct SessionGate {
    process: Arc<tokio::sync::Mutex<()>>,
    /// The most recent turn and when its process may be parked.
    rest: Option<(i64, Instant)>,
}

/// Sessions running now.
#[derive(Default)]
pub struct Runs {
    running: Mutex<HashMap<i64, UnboundedSender<Incoming>>>,
    /// Held while a session's process is started, used or put away.
    gates: Mutex<HashMap<i64, SessionGate>>,
    /// Sessions whose run was stopped while it started, until nothing is left of it: their engine is not to work.
    unwanted: Mutex<HashSet<i64>>,
    /// Sessions whose member just did what its run was for: nothing is left of it but a last word.
    over: Mutex<HashSet<i64>>,
    /// The core stops: a run that ends now was cut short.
    stopping: AtomicBool,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

impl Runs {
    /// What a session's engine posted. Returns the answer: Claude Code drops a prompt that is blocked, before
    /// the model sees it.
    pub fn hook(&self, session: i64, event: serde_json::Value) -> serde_json::Value {
        // (not for the run that may wait for this one's end)
        if lock(&self.unwanted).contains(&session) {
            return match event.get("hook_event_name").and_then(|e| e.as_str()) {
                Some("UserPromptSubmit") => serde_json::json!({ "decision": "block", "reason": "Quattro: stopped" }),
                _ => serde_json::json!({}),
            };
        }
        if let Some(inbox) = lock(&self.running).get(&session) {
            let _ = inbox.send(Incoming::Hook(event));
        }
        serde_json::json!({})
    }

    /// The member did what ends its work.
    pub fn did_its_last(&self, session: i64) {
        lock(&self.over).insert(session);
    }

    /// Whether it did, for the hook after that very command; said once.
    pub fn is_over(&self, session: i64) -> bool {
        lock(&self.over).remove(&session)
    }

    fn gate(&self, session: i64) -> Arc<tokio::sync::Mutex<()>> {
        lock(&self.gates).entry(session).or_default().process.clone()
    }

    /// A later turn moves the deadline of the existing sleeper.
    fn rest(&self, session: i64, turn: i64) -> Option<(Instant, Arc<tokio::sync::Mutex<()>>)> {
        let mut gates = lock(&self.gates);
        let gate = gates.entry(session).or_default();
        let deadline = Instant::now() + REST;
        if let Some(rest) = &mut gate.rest {
            if turn >= rest.0 {
                *rest = (turn, deadline);
            }
            return None;
        }
        gate.rest = Some((turn, deadline));
        Some((deadline, gate.process.clone()))
    }
}

/// At most this long until it is looked again who waits for the service (the computer may have slept), and
/// whether a folder that was in use can be removed by now.
const LOOK_AGAIN: Duration = Duration::from_secs(30);

/// At most this long until a stopping core ends. A run that is still not over then is followed by the next core.
const STOPPED: Duration = Duration::from_secs(25);

/// Until the core stops: after every write, starts what may start and passes on what came; also when a pause
/// is over, and while folders are left to remove.
pub async fn work(core: Arc<Core>) {
    let mut changed = core.store.changed();
    if let Err(e) = pick_up(&core) {
        log(&format!("picking up the runs of the last core: {e:#}"));
    }
    loop {
        changed.borrow_and_update();
        let looked = crate::store::now();
        if let Err(e) = pass_on(&core).and_then(|()| start(&core)).and_then(|()| tidy(&core)) {
            log(&format!("starting runs: {e:#}"));
        }
        let next = next_look(&core.store, looked).unwrap_or_else(|e| {
            log(&format!("when to look again: {e:#}"));
            Some(LOOK_AGAIN)
        });
        let paused = async {
            match next {
                Some(wait) => tokio::time::sleep(wait.min(LOOK_AGAIN)).await,
                None => std::future::pending().await,
            }
        };
        tokio::select! {
            on = changed.changed() => if on.is_err() { return },
            () = paused => {}
            () = core.stop.notified() => {
                if tokio::time::timeout(STOPPED, stop(&core)).await.is_err() {
                    log("stopping: not everything had ended in time");
                }
                return;
            }
        }
    }
}

/// Ends every run, to be told again by the next core, and frees what resting sessions hold.
async fn stop(core: &Arc<Core>) {
    core.runs.stopping.store(true, Ordering::SeqCst);
    for inbox in lock(&core.runs.running).values() {
        let _ = inbox.send(Incoming::Stop);
    }
    while core.store.open_turns().is_ok_and(|open| !open.is_empty()) {
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    // (a run that was stopped while it started may still have something to end)
    let gates: Vec<_> = lock(&core.runs.gates).values().map(|g| g.process.clone()).collect();
    for gate in gates {
        drop(gate.lock().await);
    }
    let mut parked = tokio::task::JoinSet::new();
    for session in core.store.conversations().unwrap_or_default() {
        let core = core.clone();
        parked.spawn(async move { put_away(&core, session).await });
    }
    while parked.join_next().await.is_some() {}
}

/// When there is something to do though nothing is written; `None`: not before the next write. `looked`: when that
/// was looked for last.
fn next_look(store: &Store, looked: Ms) -> rusqlite::Result<Option<Duration>> {
    store.write(|tx| {
        let next = tx.next_try(looked)?;
        // (a folder that could not be removed: nothing else may ever happen that would have it tried again)
        let left = !tx.trees_left()?.is_empty() || !tx.wholes_left()?.is_empty();
        Ok(if left { Some(next.map_or(LOOK_AGAIN, |n| n.min(LOOK_AGAIN))) } else { next })
    })
}

/// Runs the last core left: their engines worked on without it.
fn pick_up(core: &Arc<Core>) -> anyhow::Result<()> {
    let mut resting = core.store.conversations()?;
    for open in core.store.open_turns()? {
        let Open { turn, session, work, origin, .. } = open;
        resting.retain(|s| *s != session);
        let (info, sent) = core.store.write(|tx| -> rusqlite::Result<_> {
            // (first: it may give back)
            let sent = tx.not_taken(turn)?;
            Ok((tx.session(session)?, sent))
        })?;
        match (info, origin) {
            (Some(info), Some(origin)) if info.engine_ref.is_some() => {
                let engine_ref = info.engine_ref.clone().unwrap_or_default();
                let origin = u64::try_from(origin).unwrap_or(0);
                spawn(core, info, (turn, work), Start::Follow { engine_ref, origin, sent })?;
            }
            (Some(info), None) => {
                let core = core.clone();
                tokio::spawn(async move {
                    if let Err(e) = look_for(&core, info, open, sent).await {
                        log(&format!("session {session}, which the last core was starting: {e:#}"));
                    }
                });
            }
            _ => unstarted(core, session, turn)?,
        }
    }
    for session in resting {
        if let Some(turn) = core.store.last_turn(session)? {
            put_away_later(core, session, turn);
        }
    }
    Ok(())
}

/// It never reached its engine.
fn unstarted(core: &Core, session: i64, turn: i64) -> anyhow::Result<()> {
    let why = ("Quattro stopped before it started", Again::Unstarted);
    flow::over(&core.store, session, turn, Some(why)).map_err(broken)
}

/// A run the last core was handing over as it was killed: followed if its engine has begun it all the same, else it
/// starts anew. Until that is known it counts as running, so no second one starts beside it.
async fn look_for(
    core: &Arc<Core>,
    session: SessionInfo,
    Open { turn, work, since, engine, .. }: Open,
    sent: Vec<Sent>,
) -> anyhow::Result<()> {
    let id = session.id;
    let (now_on, cwd) = core.store.write(|tx| -> rusqlite::Result<_> {
        let Some(member) = tx.member(session.member)? else { return Ok((session.engine, String::new())) };
        Ok((member.engine, tx.project(member.project.0)?.map(|p| p.path).unwrap_or_default()))
    })?;
    // (an older core did not write it down)
    let engine = engine.unwrap_or(now_on);
    let (dir, its) = (dir(core, id), core.engines.of(engine)?);
    let Some(engine_ref) = its.begun(&dir, since).await else {
        // (what it started before it had a conversation: the next run may be on another engine)
        its.park(&dir, "").await;
        return unstarted(core, id, turn);
    };
    // (the rules it was started with; this core's may be others)
    let told = std::fs::read_to_string(dir.join("rules.md")).map(|r| prompt::version(&r)).unwrap_or_default();
    let session = core.store.write(|tx| {
        tx.handed_over((id, turn), (engine, &engine_ref, &cwd), 0, &told)?;
        tx.session(id)
    })?;
    let Some(session) = session else { return Ok(()) };
    spawn(core, session, (turn, work), Start::Follow { engine_ref, origin: 0, sent })?;
    // (a core that was told to stop meanwhile has told only those it knew of)
    if core.runs.stopping.load(Ordering::SeqCst)
        && let Some(inbox) = lock(&core.runs.running).get(&id)
    {
        let _ = inbox.send(Incoming::Stop);
    }
    Ok(())
}

fn pass_on(core: &Arc<Core>) -> anyhow::Result<()> {
    // (held across both: a run that ends takes its inbox away first, so nothing goes to a dead one)
    let running = lock(&core.runs.running);
    let stopping = core.store.write(|tx| tx.to_stop())?;
    // (what comes for a run that is being stopped waits for the next)
    for (session, inbox) in running.iter().filter(|(s, _)| !stopping.contains(s)) {
        let more = core.store.write(|tx| -> anyhow::Result<_> {
            let Some(given) = flow::take(tx, *session)? else { return Ok(None) };
            tx.on_the_way(*session, given.work, &given.wakes)?;
            let text = tell(tx, &core.home, &given.session, given.work, &given.wakes, false)?.0;
            tx.sent(&given.wakes, &text)?;
            Ok(Some(Incoming::More { wakes: given.wakes.iter().map(|w| w.id).collect(), text }))
        })?;
        if let Some(more) = more {
            let _ = inbox.send(more);
        }
    }
    for session in stopping {
        if let Some(inbox) = running.get(&session) {
            let _ = inbox.send(Incoming::Stop);
        }
    }
    Ok(())
}

/// Folders of pieces that ended are removed on the side; what did not work is tried again later.
fn tidy(core: &Arc<Core>) -> anyhow::Result<()> {
    let left = core.pieces.untidy(&core.store)?;
    if !left.is_empty() {
        let core = core.clone();
        tokio::task::spawn_blocking(move || core.pieces.tidy(&core.store, &left));
    }
    Ok(())
}

fn start(core: &Arc<Core>) -> anyhow::Result<()> {
    let told = |tx: &Tx, given: &Given| tell(tx, &core.home, &given.session, given.work, &given.wakes, true);
    for (Given { turn, session, work, .. }, told) in schedule::start_told(&core.store, core.max_running, told)? {
        let (news, whole) = match told {
            Ok(t) => t,
            Err(e) => {
                flow::end(&core.store, session.id, turn, Some(&format!("{e:#}"))).map_err(broken)?;
                continue;
            }
        };
        let start = Start::Tell { engine_ref: session.engine_ref.clone(), news, whole };
        spawn(core, session, (turn, work), start)?;
    }
    Ok(())
}

fn broken(e: flow::Error) -> anyhow::Error {
    match e {
        flow::Error::Refused(r) => anyhow::anyhow!(r.message),
        flow::Error::Broken(e) => e,
    }
}

/// What the session is told, for a conversation that goes on and for a new one. It knows it from now on.
/// `begins`: with this its run starts.
fn tell(
    tx: &Tx,
    home: &std::path::Path,
    session: &SessionInfo,
    work: Option<i64>,
    wakes: &[Wake],
    begins: bool,
) -> anyhow::Result<(String, String)> {
    let mut thread = thread(tx, home, session.post, session, work)?;
    if begins && session.moderates {
        thread.split_off = tx.split_off(session.post)?;
        if tx.first_run(session.id)? {
            thread.other_posts = tx.other_posts(session.post, OTHER_POSTS)?;
        }
    }
    tx.set_seen(session.id, work, thread.newest())?;
    Ok((thread.news(wakes), thread.all(wakes)))
}

/// The post as the session reads it.
pub fn thread(
    tx: &Tx,
    home: &std::path::Path,
    post: i64,
    session: &SessionInfo,
    work: Option<i64>,
) -> anyhow::Result<Thread> {
    let gone = || anyhow::anyhow!("the post is gone");
    let show = |text: &mut String| -> rusqlite::Result<()> {
        *text = crate::file::tell(tx, home, std::mem::take(text))?;
        Ok(())
    };
    let read_post = |id| -> anyhow::Result<_> {
        let mut row = tx.post(id)?.ok_or_else(gone)?;
        show(&mut row.body)?;
        if let Some(result) = &mut row.result {
            show(result)?;
        }
        Ok(row)
    };
    let there = read_post(post)?;
    let mut comments = tx.comments(post)?;
    for (comment, _) in &mut comments {
        show(&mut comment.body)?;
    }
    let mut works = tx.works(post)?;
    for work in &mut works {
        if let Some(result) = &mut work.result {
            show(result)?;
        }
    }
    let origin = match &there.origin {
        Some(o) => {
            let mut branch = o.comment.map_or(Ok(vec![]), |c| tx.branch_to(c.0))?;
            for comment in &mut branch {
                show(&mut comment.body)?;
            }
            Some(Beginning { post: read_post(o.post.0)?, branch, members: tx.people(o.post.0)? })
        }
        None => None,
    };
    Ok(Thread {
        comments,
        works,
        questions: tx.questions(post)?,
        members: tx.people(post)?,
        me: session.member,
        work,
        seen: tx.seen(session.id, work)?,
        broke: work.map_or(Ok(None), |w| tx.last_error(w))?,
        failed: tx.failed(post)?,
        lost: tx.given_up(post)?,
        held: tx.held(post)?,
        whole: tx.whole(post)?.and_then(|w| Some((w.branch, w.into, w.folder?))),
        origin,
        joined: there.joined.map_or(Ok(None), |p| tx.post(p.0))?.map(|p| p.n),
        newer: there.newer.map_or(Ok(None), |p| tx.post(p.0))?.map(|p| p.n),
        joined_here: tx.joined_here(post)?,
        split_off: vec![],
        other_posts: vec![],
        post: there,
    })
}

/// Runs the turn on its own task, reachable through `core.runs` from now on.
fn spawn(core: &Arc<Core>, session: SessionInfo, (turn, work): (i64, Option<i64>), start: Start) -> anyhow::Result<()> {
    let (job, engine, told) = match job(core, &session, (turn, work), start) {
        Ok(j) => j,
        Err(e) => return flow::end(&core.store, session.id, turn, Some(&format!("{e:#}"))).map_err(broken),
    };
    let (tx, inbox) = unbounded_channel();
    let mut inbox = Inbox::from(inbox);
    lock(&core.runs.over).remove(&session.id);
    lock(&core.runs.running).insert(session.id, tx);
    let core = core.clone();
    tokio::spawn(async move {
        let id = session.id;
        // for everyone but this task, which may have to clean up after it; only the first time counts
        let is_over = AtomicBool::new(false);
        let end = |over: anyhow::Result<()>| {
            if !is_over.swap(true, Ordering::SeqCst) {
                ended(&core, &session, turn, over);
            }
        };
        let stopped = || {
            if let Err(e) = core.store.write(|tx| tx.never_began((id, turn))) {
                log(&format!("session {id}: {e:#}"));
            }
            end(Ok(()));
        };
        let gate = core.runs.gate(id);
        let Some(_held) = inbox.unless_stopped(gate.lock()).await else {
            stopped();
            return put_away_later(&core, id, turn);
        };
        let report = |r: Report| {
            if is_over.load(Ordering::SeqCst) {
                return;
            }
            let done = match r {
                Report::HandedOver { engine_ref, origin } => {
                    let origin = i64::try_from(origin).unwrap_or(0);
                    core.store.write(|tx| {
                        tx.handed_over((id, turn), (engine, &engine_ref, &job.cwd.to_string_lossy()), origin, &told)
                    })
                }
                Report::Heard => core.store.write(|tx| tx.heard(turn)),
                Report::Took(wakes) => core.store.write(|tx| tx.taken(turn, &wakes)),
                Report::Used(tokens) => core.store.write(|tx| tx.set_tokens((id, turn), tokens)),
                Report::Ran(ran) => {
                    let core = core.clone();
                    tokio::task::spawn_blocking(move || {
                        if let Err(e) = core.pieces.committed(&core.store, id, &ran) {
                            log(&format!("what session {id} committed: {e:#}"));
                        }
                    });
                    Ok(())
                }
                Report::Says(line) => {
                    core.now.set(session.post, Now { session: Id(id), text: Some(line) });
                    Ok(())
                }
                Report::Stopped => {
                    // (first: from here on its next run may be in `running`)
                    lock(&core.runs.unwanted).insert(id);
                    stopped();
                    Ok(())
                }
            };
            if let Err(e) = done {
                log(&format!("session {id}: {e:#}"));
            }
        };
        let mut before = std::pin::pin!(async {
            // (a member whose engine was changed leaves its old conversation behind)
            if (session.engine != engine || matches!(job.start, Start::Tell { engine_ref: None, .. }))
                && let Some(old) = &session.engine_ref
                && let Ok(its) = core.engines.of(session.engine)
            {
                its.park(&dir(&core, id), old).await;
            }
            git(&core, work, Pieces::before).await
        });
        let ready = match &job.start {
            Start::Tell { .. } => inbox.unless_stopped(&mut before).await,
            // (it runs already: its engine stops it)
            Start::Follow { .. } => Some(before.as_mut().await),
        };
        let over = match ready {
            Some(Ok(())) => match core.engines.of(engine) {
                Ok(its) => its.run(&job, &mut inbox, &report).await,
                Err(e) => Err(e),
            },
            Some(Err(e)) => Err(e.context("the piece's folder")),
            None => {
                stopped();
                // (not left halfway: the next run finds it done)
                before.await
            }
        };
        if let Err(e) = git(&core, work, Pieces::after).await {
            log(&format!("what session {id} changed: {e:#}"));
        }
        end(over);
        lock(&core.runs.unwanted).remove(&id);
        put_away_later(&core, id, turn);
    });
    Ok(())
}

/// The run is over: writes down how. Its session may run again from now on.
fn ended(core: &Core, session: &SessionInfo, turn: i64, over: anyhow::Result<()>) {
    let id = session.id;
    // nothing more comes for this run
    lock(&core.runs.running).remove(&id);
    let cut = core.runs.stopping.load(Ordering::SeqCst)
        && core.store.write(|tx| tx.goes_on(turn)).unwrap_or(true)
        && over.as_ref().err().is_none_or(|e| !e.downcast_ref::<Fault>().is_some_and(|f| f.again != Again::Once));
    let over = if cut { Err(Fault::away("Quattro was stopped").into()) } else { over };
    let error = over.err().map(|e| {
        log(&format!("session {id}, turn {turn}: {e:#}"));
        (first_line(&format!("{e:#}"), 300), e.downcast_ref::<Fault>().map_or(Again::Once, |f| f.again))
    });
    core.now.set(session.post, Now { session: Id(id), text: None });
    if let Err(e) = flow::over(&core.store, id, turn, error.as_ref().map(|(e, again)| (&**e, *again))) {
        log(&format!("ending turn {turn} of session {id}: {:#}", broken(e)));
    }
}

/// Something git does for a run's piece, if it is about one.
async fn git(
    core: &Arc<Core>,
    work: Option<i64>,
    what: fn(&Pieces, &Store, i64) -> anyhow::Result<()>,
) -> anyhow::Result<()> {
    let Some(work) = work else { return Ok(()) };
    let core = core.clone();
    tokio::task::spawn_blocking(move || what(&core.pieces, &core.store, work)).await?
}

/// The session's own folder.
fn dir(core: &Core, session: i64) -> PathBuf {
    core.home.join("sessions").join(session.to_string())
}

/// The job, the engine it is for, and the version of the rules it tells.
fn job(
    core: &Core,
    session: &SessionInfo,
    (turn, work): (i64, Option<i64>),
    start: Start,
) -> anyhow::Result<(Job, Engine, String)> {
    let (member, project, n, moderator, piece) = core.store.write(|tx| -> anyhow::Result<_> {
        let gone = || anyhow::anyhow!("the member or its project is gone");
        let member = tx.member(session.member)?.ok_or_else(gone)?;
        // (before anything starts there: the next core has to look on the same one)
        if matches!(start, Start::Tell { .. }) {
            tx.set_engine(turn, member.engine)?;
        }
        let project = tx.project(member.project.0)?.ok_or_else(gone)?;
        let post = tx.post(session.post)?.ok_or_else(gone)?;
        let moderator = tx.member(post.moderator.0)?.ok_or_else(gone)?.name;
        let piece = work.map_or(Ok(None), |w| tx.work(w))?.filter(|w| w.owner.0 == session.member);
        Ok((member, project, post.n, moderator, piece))
    })?;
    // a run is followed where it is; a new one is on the member's engine, and goes on with a conversation there
    let (engine, start) = match start {
        Start::Follow { .. } => (session.engine, start),
        Start::Tell { news, whole, .. } => {
            let engine_ref = session
                .talk_on(member.engine)
                .filter(|_| member.engine != Engine::Claude || session.cwd.as_deref() == Some(&project.path))
                .map(String::from);
            (member.engine, Start::Tell { engine_ref, news, whole })
        }
    };
    let rules = if session.moderates {
        prompt::moderator_rules(&member, &project)
    } else {
        prompt::member_rules(&member, &moderator, &project)
    };
    let version = prompt::version(&rules);
    let start = match start {
        Start::Tell { engine_ref: Some(r), news, whole } if session.told.as_deref() != Some(&*version) => {
            Start::Tell { engine_ref: Some(r), news: format!("{}{news}", prompt::new_rules(&rules)), whole }
        }
        other => other,
    };
    let job = Job {
        dir: dir(core, session.id),
        place: piece
            .and_then(|w| Some(PathBuf::from(w.branch?.folder?)))
            .filter(|f| f.is_dir())
            .unwrap_or_else(|| project.path.clone().into()),
        cwd: project.path.clone().into(),
        work: core.home.join("work"),
        name: format!("quattro next · {} #{n} · {}", project.name, member.name),
        model: member.model,
        rules,
        url: core.url.clone(),
        token: session.token.clone(),
        bin: core.home.join("bin"),
        start,
    };
    // (followed on, it still knows the rules it was told, whatever this core's are)
    let told =
        if matches!(job.start, Start::Follow { .. }) { session.told.clone().unwrap_or_default() } else { version };
    Ok((job, engine, told))
}

/// Puts the session's process away once it has rested, unless it ran again by then.
fn put_away_later(core: &Arc<Core>, session: i64, turn: i64) {
    let Some((mut deadline, gate)) = core.runs.rest(session, turn) else { return };
    let core = Arc::downgrade(core);
    tokio::spawn(async move {
        loop {
            tokio::time::sleep_until(deadline).await;
            let Some(core) = core.upgrade() else { return };
            let _held = gate.lock().await;
            let turn = {
                let mut gates = lock(&core.runs.gates);
                let entry = gates.get_mut(&session).unwrap();
                let (turn, until) = entry.rest.unwrap();
                if until > Instant::now() {
                    deadline = until;
                    continue;
                }
                entry.rest = None;
                turn
            };
            if core.store.last_turn(session) == Ok(Some(turn)) {
                put_away(&core, session).await;
            }
            // Another run may already be waiting on this same gate.
            let mut gates = lock(&core.runs.gates);
            if Arc::strong_count(&gate) == 2 {
                gates.remove(&session);
            }
            return;
        }
    });
}

async fn put_away(core: &Core, session: i64) {
    if let Ok(Some(SessionInfo { engine_ref: Some(r), engine, .. })) = core.store.write(|tx| tx.session(session))
        && let Ok(its) = core.engines.of(engine)
    {
        its.park(&dir(core, session), &r).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::contract::{Act, Request};
    use crate::model::Who;

    #[tokio::test(start_paused = true)]
    async fn repeated_turns_share_one_timer_and_release_the_session_gate() {
        let dir = tempfile::tempdir().unwrap();
        let core = Arc::new(Core {
            store: Store::memory(),
            engines: crate::engine::Engines::real(),
            home: dir.path().to_owned(),
            url: String::new(),
            max_running: 1,
            runs: Runs::default(),
            pieces: Pieces::new(dir.path()),
            now: Default::default(),
            phone: Default::default(),
            started_at: crate::store::now(),
            quit: Default::default(),
            stop: Default::default(),
        });
        let metrics = tokio::runtime::Handle::current().metrics();
        put_away_later(&core, 1, 1);
        tokio::time::advance(REST / 2).await;
        for turn in 2..=100 {
            put_away_later(&core, 1, turn);
        }
        assert_eq!(metrics.num_alive_tasks(), 1);
        tokio::time::advance(REST / 2).await;
        tokio::task::yield_now().await;
        assert!(lock(&core.runs.gates).contains_key(&1), "the last turn still has time");

        tokio::time::advance(REST / 2).await;
        tokio::task::yield_now().await;
        assert!(lock(&core.runs.gates).is_empty());
        assert_eq!(metrics.num_alive_tasks(), 0);
    }

    #[test]
    fn it_looks_again_while_a_folder_is_left() {
        let (store, dir) = (Store::memory(), tempfile::tempdir().unwrap());
        let act = |who: Who, key: &str, act: Act| flow::act(&store, who, &Request { key: key.into(), act }).unwrap().id;
        let project = act(Who::Boss, "p", Act::Project { path: dir.path().to_string_lossy().into_owned() });
        let post = act(Who::Boss, "q", Act::Post { project, body: "Do it".into(), origin: None });
        let moderator = Who::Session(schedule::start(&store, 3).unwrap()[0].session.id);
        act(moderator, "h", Act::Hire { post, name: "kai".into(), role: "x".into(), stay: false });
        let (title, body, owner) = ("Part".into(), "Do it".into(), "kai".into());
        let work = act(moderator, "s", Act::Start { post, title, body, owner, helpers: vec![], after: vec![] });
        store.write(|tx| tx.set_branch(work.0, Some(("post-1/1", "main", "there")))).unwrap();
        assert_eq!(next_look(&store, crate::store::now()).unwrap(), None);
        act(moderator, "d", Act::Drop { work, result: "Not needed".into() });
        assert_eq!(next_look(&store, crate::store::now()).unwrap(), Some(LOOK_AGAIN));
        store.write(|tx| tx.folder_gone(work.0)).unwrap();
        assert_eq!(next_look(&store, crate::store::now()).unwrap(), None);
    }

    #[derive(Default)]
    struct StillThere(AtomicBool);

    impl crate::engine::Engine for StillThere {
        fn run<'a>(
            &'a self,
            _: &'a Job,
            _: &'a mut Inbox,
            _: &'a (dyn Fn(Report) + Send + Sync),
        ) -> crate::engine::Boxed<'a, anyhow::Result<()>> {
            Box::pin(std::future::pending())
        }

        fn park<'a>(&'a self, _: &'a std::path::Path, _: &'a str) -> crate::engine::Boxed<'a, ()> {
            Box::pin(async {})
        }

        fn begun<'a>(&'a self, _: &'a std::path::Path, _: Ms) -> crate::engine::Boxed<'a, Option<String>> {
            self.0.store(true, Ordering::SeqCst);
            Box::pin(async { Some("already there".into()) })
        }
    }

    fn core_with(home: &std::path::Path, engines: crate::engine::Engines) -> Arc<Core> {
        Arc::new(Core {
            store: Store::memory(),
            engines,
            home: home.to_owned(),
            url: String::new(),
            max_running: 3,
            runs: Runs::default(),
            pieces: Pieces::new(home),
            now: Default::default(),
            phone: Default::default(),
            started_at: crate::store::now(),
            quit: Default::default(),
            stop: Default::default(),
        })
    }

    #[tokio::test]
    async fn a_run_is_looked_for_on_the_engine_it_started_on() {
        let dir = tempfile::tempdir().unwrap();
        let old = Arc::new(StillThere::default());
        let engines = crate::engine::Engines { claude: old.clone(), ..crate::engine::Engines::real() };
        let core = core_with(dir.path(), engines);
        let act =
            |key: &str, act: Act| flow::act(&core.store, Who::Boss, &Request { key: key.into(), act }).unwrap().id;
        let project = act("p", Act::Project { path: dir.path().display().to_string() });
        let worker = |member, engine| {
            let (name, role) = ("kai".into(), "export".into());
            Act::Member { project, member, name, role, engine, model: None }
        };
        let kai = act("kai", worker(None, Engine::Claude));
        let post = act("post", Act::Post { project, body: "Export".into(), origin: None });
        schedule::start(&core.store, 3).unwrap();
        act("job", Act::Say { post, parent: None, body: "@kai export once".into() });
        let run = schedule::start(&core.store, 3).unwrap().remove(0);
        let start = Start::Tell { engine_ref: None, news: String::new(), whole: String::new() };
        job(&core, &run.session, (run.turn, run.work), start).unwrap();
        // it is coming up there as the boss gives its member another engine, and the next core takes over
        act("switch", worker(Some(kai), Engine::Codex));
        let session = core.store.write(|tx| tx.session(run.session.id)).unwrap().unwrap();
        let open = core.store.open_turns().unwrap().into_iter().find(|o| o.turn == run.turn).unwrap();
        look_for(&core, session, open, vec![]).await.unwrap();
        assert!(old.0.load(Ordering::SeqCst));
        assert!(schedule::start(&core.store, 3).unwrap().is_empty(), "a second one would start beside it");
    }

    #[test]
    fn what_comes_as_a_run_starts_is_told_once() {
        let (store, dir) = (Store::memory(), tempfile::tempdir().unwrap());
        let act = |key: &str, act: Act| flow::act(&store, Who::Boss, &Request { key: key.into(), act }).unwrap().id;
        let project = act("p", Act::Project { path: dir.path().display().to_string() });
        let post = act("q", Act::Post { project, body: "Export".into(), origin: None });
        let told = |tx: &Tx, given: &Given, begins: bool| {
            tell(tx, dir.path(), &given.session, given.work, &given.wakes, begins).unwrap()
        };
        let (given, (_, first)) = schedule::start_told(&store, 3, |tx, given| told(tx, given, true)).unwrap().remove(0);
        act("more", Act::Say { post, parent: None, body: "Also in centimetres.".into() });
        let next = store.write(|tx| {
            let more = flow::take(tx, given.session.id)?.unwrap();
            Ok::<_, rusqlite::Error>(told(tx, &more, false).0)
        });
        assert!(!first.contains("centimetres") && next.unwrap().contains("centimetres"));
    }
}
