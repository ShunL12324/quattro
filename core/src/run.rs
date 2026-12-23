//! Runs sessions: starts what the schedule says, passes on what comes for a running one, and writes
//! down how it ended.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use tokio::sync::mpsc::{UnboundedSender, unbounded_channel};

use crate::contract::{Engine, Id, Now};
use crate::core::Core;
use crate::engine::{Incoming, Job, Report, Start};
use crate::flow::{self, Given};
use crate::model::first_line;
use crate::prompt::{self, Thread};
use crate::store::{Open, SessionInfo, Tx};
use crate::{log, schedule};

/// A session at rest this long gives its process's memory back.
const REST: Duration = Duration::from_secs(10 * 60);

/// Sessions running now.
#[derive(Default)]
pub struct Runs {
    running: Mutex<HashMap<i64, UnboundedSender<Incoming>>>,
    /// Held while a session's process is started, used or put away.
    gates: Mutex<HashMap<i64, Arc<tokio::sync::Mutex<()>>>>,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

impl Runs {
    /// What a session's engine posted.
    pub fn hook(&self, session: i64, event: serde_json::Value) {
        if let Some(inbox) = lock(&self.running).get(&session) {
            let _ = inbox.send(Incoming::Hook(event));
        }
    }

    fn gate(&self, session: i64) -> Arc<tokio::sync::Mutex<()>> {
        lock(&self.gates).entry(session).or_default().clone()
    }
}

/// Until the core ends: after every write, starts what may start and passes on what came.
pub async fn work(core: Arc<Core>) {
    let mut changed = core.store.changed();
    if let Err(e) = pick_up(&core) {
        log(&format!("picking up the runs of the last core: {e:#}"));
    }
    loop {
        changed.borrow_and_update();
        if let Err(e) = pass_on(&core).and_then(|()| start(&core)) {
            log(&format!("starting runs: {e:#}"));
        }
        if changed.changed().await.is_err() {
            return;
        }
    }
}

/// Runs the last core left: their engines worked on without it.
fn pick_up(core: &Arc<Core>) -> anyhow::Result<()> {
    let mut resting = core.store.conversations()?;
    for Open { turn, session, origin } in core.store.open_turns()? {
        resting.retain(|s| *s != session);
        let info = core.store.write(|tx| tx.session(session))?;
        match (info, origin) {
            (Some(info), Some(origin)) if info.engine_ref.is_some() => {
                let engine_ref = info.engine_ref.clone().unwrap_or_default();
                let origin = u64::try_from(origin).unwrap_or(0);
                spawn(core, info, turn, Start::Follow { engine_ref, origin })?;
            }
            // it never reached its engine
            _ => flow::end(&core.store, session, turn, &[], Some("Quattro stopped before it started"))?,
        }
    }
    for session in resting {
        put_away_later(core, session);
    }
    Ok(())
}

fn pass_on(core: &Arc<Core>) -> anyhow::Result<()> {
    // (held across both: a run that ends takes its inbox away first, so nothing goes to a dead one)
    let running = lock(&core.runs.running);
    for (session, inbox) in running.iter() {
        let more = core.store.write(|tx| -> anyhow::Result<_> {
            let Some(given) = flow::take(tx, *session)? else { return Ok(None) };
            let text = thread(tx, given.session.post)?.news(&given.wakes);
            Ok(Some(Incoming::More { wakes: given.wakes.iter().map(|w| w.id).collect(), text }))
        })?;
        if let Some(more) = more {
            let _ = inbox.send(more);
        }
    }
    Ok(())
}

fn start(core: &Arc<Core>) -> anyhow::Result<()> {
    for Given { turn, session, wakes } in schedule::start(&core.store, core.max_running)? {
        let told = core.store.write(|tx| -> anyhow::Result<_> {
            let thread = thread(tx, session.post)?;
            Ok((thread.news(&wakes), thread.all(&wakes)))
        });
        let (news, whole) = match told {
            Ok(t) => t,
            Err(e) => {
                flow::end(&core.store, session.id, turn, &[], Some(&format!("{e:#}")))?;
                continue;
            }
        };
        let start = Start::Tell { engine_ref: session.engine_ref.clone(), news, whole };
        spawn(core, session, turn, start)?;
    }
    Ok(())
}

pub fn thread(tx: &Tx, post: i64) -> anyhow::Result<Thread> {
    let post = tx.post(post)?.ok_or_else(|| anyhow::anyhow!("the post is gone"))?;
    let comments = tx.comments(post.id.0)?;
    let mut names = HashMap::new();
    for author in comments.iter().filter_map(|c| c.author).chain(post.author) {
        if let Some(m) = tx.member(author.0)? {
            names.insert(author.0, m.name);
        }
    }
    Ok(Thread { post, comments, names })
}

/// Runs the turn on its own task, reachable through `core.runs` from now on.
fn spawn(core: &Arc<Core>, session: SessionInfo, turn: i64, start: Start) -> anyhow::Result<()> {
    let (job, told) = match job(core, &session, start) {
        Ok(j) => j,
        Err(e) => return Ok(flow::end(&core.store, session.id, turn, &[], Some(&format!("{e:#}")))?),
    };
    let (tx, mut inbox) = unbounded_channel();
    lock(&core.runs.running).insert(session.id, tx);
    let core = core.clone();
    tokio::spawn(async move {
        let id = session.id;
        let gate = core.runs.gate(id);
        let held = gate.lock().await;
        let report = |r: Report| {
            let done = match r {
                Report::HandedOver { engine_ref, origin } => {
                    let origin = i64::try_from(origin).unwrap_or(0);
                    core.store.write(|tx| tx.handed_over((id, turn), &engine_ref, origin, &told))
                }
                Report::Used(tokens) => core.store.write(|tx| tx.set_tokens((id, turn), tokens)),
                Report::Says(line) => {
                    core.now.set(session.post, Now { session: Id(id), text: Some(line) });
                    Ok(())
                }
            };
            if let Err(e) = done {
                log(&format!("session {id}: {e:#}"));
            }
        };
        let over = core.engine.run(&job, &mut inbox, &report).await;
        // nothing more comes for this run; what it had taken but not passed on waits for the next
        lock(&core.runs.running).remove(&id);
        let mut unread = Vec::new();
        while let Ok(incoming) = inbox.try_recv() {
            if let Incoming::More { wakes, .. } = incoming {
                unread.extend(wakes);
            }
        }
        let error = over.err().map(|e| {
            log(&format!("session {id}, turn {turn}: {e:#}"));
            first_line(&format!("{e:#}"), 300)
        });
        core.now.set(session.post, Now { session: Id(id), text: None });
        drop(held);
        if let Err(e) = flow::end(&core.store, id, turn, &unread, error.as_deref()) {
            log(&format!("ending turn {turn} of session {id}: {e:#}"));
        }
        put_away_later(&core, id);
    });
    Ok(())
}

/// The job, and the version of the rules it tells.
fn job(core: &Core, session: &SessionInfo, start: Start) -> anyhow::Result<(Job, String)> {
    let (member, project, n) = core.store.write(|tx| -> anyhow::Result<_> {
        let gone = || anyhow::anyhow!("the member or its project is gone");
        let member = tx.member(session.member)?.ok_or_else(gone)?;
        let project = tx.project(member.project.0)?.ok_or_else(gone)?;
        Ok((member, project, tx.post(session.post)?.ok_or_else(gone)?.n))
    })?;
    anyhow::ensure!(member.engine == Engine::Claude, "this engine comes later");
    let rules = prompt::moderator_rules(&member, &project);
    let version = prompt::version(&rules);
    let start = match start {
        Start::Tell { engine_ref: Some(r), news, whole } if session.told.as_deref() != Some(&*version) => {
            Start::Tell { engine_ref: Some(r), news: format!("{}{news}", prompt::new_rules(&rules)), whole }
        }
        other => other,
    };
    let job = Job {
        dir: core.home.join("sessions").join(session.id.to_string()),
        cwd: project.path.clone().into(),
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
    Ok((job, told))
}

/// Puts the session's process away once it has rested, unless it ran again by then.
fn put_away_later(core: &Arc<Core>, session: i64) {
    let core = core.clone();
    tokio::spawn(async move {
        let before = core.store.last_turn(session).ok();
        tokio::time::sleep(REST).await;
        let gate = core.runs.gate(session);
        let _held = gate.lock().await;
        if core.store.last_turn(session).ok() != before {
            return;
        }
        if let Ok(Some(SessionInfo { engine_ref: Some(r), .. })) = core.store.write(|tx| tx.session(session)) {
            core.engine.park(&r).await;
        }
    });
}
