//! Handing over to a newer daemon after an update. Turns of adoptable engines go on there
//! ([`crate::engine::adoptable`]); one of another engine holds the switch up. While one does, the team
//! works on: messages reach turns at work, and members whose engine can be handed over start as
//! always, the others wait ([`crate::places`]). After [`PATIENCE`], or once the boss says so or
//! writes to a lead that has to wait, the turns that hold it up end at their next safe point; the
//! next daemon wakes those members, in the same session, with a note to go on.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use axum::Json;
use axum::extract::State;
use serde_json::{Value, json};

use crate::app::App;
use crate::model::Event;
use crate::pause::Cause;

/// How long the switch waits for turns that cannot be handed over.
const PATIENCE: Duration = Duration::from_secs(3 * 60);
/// A turn that has not said by then how to follow it on cannot be handed over either.
const REPORTS: Duration = Duration::from_secs(45);
/// A message given to a turn at work is on its way to the engine this long.
const IN_FLIGHT: Duration = Duration::from_secs(3);

#[derive(Default)]
pub struct Handover {
    draining: AtomicBool,
    now: AtomicBool,
    /// Every turn is left to the next daemon: nothing more goes to them. (Set with the store held.)
    left: AtomicBool,
    inner: Mutex<Inner>,
}

#[derive(Default)]
struct Inner {
    since: Option<Instant>,
    waits_for: Vec<String>,
    delivered: Option<Instant>,
}

impl Handover {
    fn inner(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// A message goes to a turn at work (call it with the store held); `false`: too late.
    pub fn delivers(&self) -> bool {
        self.inner().delivered = Some(Instant::now());
        !self.left.load(Ordering::SeqCst)
    }

    /// The turns that hold it up end at their next safe point.
    pub fn at_once(&self) {
        self.now.store(true, Ordering::SeqCst);
    }

    pub fn waits_for(&self) -> Vec<String> {
        self.inner().waits_for.clone()
    }
}

/// A turn the switch has to wait for.
struct Holds {
    member: i64,
    name: String,
}

impl App {
    /// Starts handing over to a newer daemon; returns how many turns are still running.
    pub fn hand_over(&self) -> usize {
        if !self.handover.draining.swap(true, Ordering::SeqCst) {
            eprintln!("quattro: handing over to a newer daemon (running turns go on there, or finish here first)");
            self.handover.inner().since = Some(Instant::now());
            self.emit(Event::Draining { waits_for: vec![] });
        }
        self.wake.notify_one();
        self.running.lock().unwrap_or_else(PoisonError::into_inner).len()
    }

    pub fn draining(&self) -> bool {
        self.handover.draining.load(Ordering::SeqCst)
    }

    /// Handing over with no turn to wait for: this daemon is gone in a moment and begins nothing.
    pub fn leaving(&self) -> bool {
        self.draining() && self.holding().is_empty()
    }

    fn holding(&self) -> Vec<Holds> {
        let runs = self.db().running_runs().unwrap_or_default();
        let running = self.running.lock().unwrap_or_else(PoisonError::into_inner);
        let silent = |started: &str| {
            chrono::DateTime::parse_from_rfc3339(started)
                .is_ok_and(|at| (chrono::Utc::now() - at.to_utc()).to_std().is_ok_and(|age| age > REPORTS))
        };
        runs.into_iter()
            .filter(|run| {
                running.get(&run.member_id).filter(|h| h.run_id == run.id).is_some_and(|h| {
                    let reported = h.handoff.lock().unwrap_or_else(PoisonError::into_inner).is_some();
                    !crate::engine::adoptable(&run.engine) || (!reported && silent(&run.started_at))
                })
            })
            .map(|run| Holds { member: run.member_id, name: run.member })
            .collect()
    }

    /// Leaves the running turns to the next daemon when each can be followed on there (an
    /// adoptable engine that has reported its handoff); false while some turn has to end here
    /// first. The runs stay running with their claimed messages, so nobody is woken twice.
    pub fn leave_for_successor(&self) -> anyhow::Result<bool> {
        let db = self.db();
        if self.handover.inner().delivered.is_some_and(|at| at.elapsed() < IN_FLIGHT) {
            return Ok(false);
        }
        let runs = db.running_runs()?;
        let left = {
            let running = self.running.lock().unwrap_or_else(PoisonError::into_inner);
            let mut left = vec![];
            for run in &runs {
                // (a turn without a handle is being set up or settled right now: wait for it)
                let Some(h) = running.get(&run.member_id).filter(|h| h.run_id == run.id) else { return Ok(false) };
                let state = h.handoff.lock().unwrap_or_else(PoisonError::into_inner).clone();
                let Some(state) = state.filter(|_| crate::engine::adoptable(&run.engine)) else { return Ok(false) };
                left.push((run.id, state, h.read_upto.load(Ordering::SeqCst)));
            }
            left
        };
        for (run_id, state, read_upto) in left {
            db.set_handoff(run_id, &json!({ "engine": state, "read_upto": read_upto }))?;
        }
        self.handover.left.store(true, Ordering::SeqCst);
        Ok(true)
    }
}

/// While handing over: tells the app whom the switch waits for, and ends those turns when it has
/// waited long enough.
pub fn look(app: &Arc<App>) {
    let holding = app.holding();
    let names: Vec<String> = holding.iter().map(|h| h.name.clone()).collect();
    let (changed, over) = {
        let mut i = app.handover.inner();
        let changed = i.waits_for != names;
        i.waits_for.clone_from(&names);
        (changed, i.since.is_some_and(|at| at.elapsed() >= PATIENCE))
    };
    if changed {
        eprintln!(
            "quattro: handing over waits for {}",
            if names.is_empty() { "nobody".into() } else { names.join(", ") }
        );
        app.emit(Event::Draining { waits_for: names });
    }
    if over || app.handover.now.load(Ordering::SeqCst) {
        for h in holding {
            crate::pause::stop_soon(app, h.member, crate::model::now(), Cause::Update);
        }
    }
}

/// "Switch now".
pub async fn now(State(app): State<Arc<App>>) -> Json<Value> {
    app.handover.at_once();
    app.wake.notify_one();
    Json(json!({ "ok": true }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app::Config;
    use crate::model::{BOSS, Member};
    use crate::scheduler::{Turn, prepare, settle, tick_with};
    use crate::store::{MemberConfig, MessageExtra, Store};

    struct Desk {
        app: Arc<App>,
        group: i64,
        lead: Member,
        kai: Member,
        mira: Member,
        _home: tempfile::TempDir,
    }

    /// Mira (Antigravity) is at work when the update comes.
    fn desk(lead: &str) -> (Desk, Turn) {
        let home = tempfile::tempdir().unwrap();
        let cfg =
            Config { home: home.path().into(), port: 0, max_running: 1, bin: Default::default(), token: String::new() };
        let app = App::new(cfg, Store::memory());
        let of = |engine: &str| MemberConfig { engine: Some(engine.into()), ..Default::default() };
        let (group, lead, kai, mira) = {
            let db = app.db();
            let g = db.create_group("demo", &home.path().to_string_lossy()).unwrap().id;
            let lead = db.create_member(g, "lead", true, &of(lead)).unwrap();
            let kai = db.create_member(g, "kai", false, &of("agy")).unwrap();
            (g, lead, kai, db.create_member(g, "mira", false, &of("agy")).unwrap())
        };
        let d = Desk { app, group, lead, kai, mira, _home: home };
        d.say("@mira go");
        let turn = prepare(&d.app, &d.mira).unwrap();
        d.app.hand_over();
        look(&d.app);
        (d, turn)
    }

    impl Desk {
        fn say(&self, text: &str) {
            self.app.post(self.group, BOSS, text, &MessageExtra::default()).unwrap();
        }

        /// Whose turns begin now.
        fn begin(&self) -> Vec<Turn> {
            let mut turns = vec![];
            tick_with(&self.app, |m| {
                turns.push(prepare(&self.app, m)?);
                Ok(())
            })
            .unwrap();
            turns
        }

        fn waits(&self, m: &Member) -> Option<String> {
            self.app.db().member(m.id).unwrap().waiting.map(|w| w.kind)
        }
    }

    /// The lead starts though the switch waits and the limit is reached, and hears what the boss
    /// writes to it at work; an engine that cannot be handed over starts nothing and says why.
    #[tokio::test]
    async fn the_boss_reaches_the_lead_while_an_update_waits() {
        let (d, mira) = desk("claude");
        assert_eq!(d.app.handover.waits_for(), ["mira"]);
        assert!(!d.app.leave_for_successor().unwrap());
        d.say("@kai you too");
        d.say("are you there?");
        let turns = d.begin();
        assert_eq!(turns.len(), 1);
        assert_eq!(d.app.db().member(d.lead.id).unwrap().status, "working");
        assert_eq!(d.waits(&d.kai).as_deref(), Some("update"));
        d.say("and one more thing");
        assert!(d.app.db().pending(d.lead.id).unwrap().is_empty(), "given to the turn at work");

        // mira is done: nothing new begins, and what is on its way to a turn arrives first
        settle(&d.app, &mira, crate::engine::Outcome { ok: true, ..Default::default() }, 0);
        look(&d.app);
        assert!(d.app.leaving() && d.app.handover.waits_for().is_empty());
        assert!(d.begin().is_empty());
        *d.app.running.lock().unwrap()[&d.lead.id].handoff.lock().unwrap() = Some(json!({}));
        assert!(!d.app.leave_for_successor().unwrap(), "in flight");
        d.app.handover.inner().delivered = None;
        assert!(d.app.leave_for_successor().unwrap());
        assert!(!d.app.handover.delivers());
    }

    /// After a while the turn that holds it up ends at a safe point, without a failure, and its
    /// member goes on with the next daemon: same session, same messages, a note.
    #[tokio::test]
    async fn the_switch_waits_only_so_long() {
        let (d, mira) = desk("claude");
        mira.safe_point();
        assert!(!mira.was_cut(), "not yet");
        d.app.handover.inner().since = Instant::now().checked_sub(PATIENCE);
        look(&d.app);
        mira.safe_point();
        assert!(mira.was_cut());
        let out = crate::engine::Outcome { stopped: true, session: Some("s1".into()), ..Default::default() };
        settle(&d.app, &mira, out, 0);
        let m = d.app.db().member(d.mira.id).unwrap();
        assert_eq!((m.status.as_str(), m.session_id.as_deref()), ("idle", Some("s1")));
        assert!(d.begin().is_empty());
        assert!(d.app.leave_for_successor().unwrap());
        let told: Vec<String> = d.app.db().pending(m.id).unwrap().into_iter().map(|m| m.text).collect();
        assert!(told.len() == 2 && told[0] == "@mira go" && told[1].contains("mira will continue"), "{told:?}");
    }

    /// A lead whose own engine cannot be handed over: the boss's message brings the switch at once.
    #[tokio::test]
    async fn the_boss_does_not_wait_for_a_lead_that_cannot_be_handed_over() {
        let (d, mira) = desk("agy");
        d.say("are you there?");
        assert!(d.begin().is_empty());
        look(&d.app);
        mira.safe_point();
        assert!(mira.was_cut());
    }
}
