//! The boss's Pause: a project, or everything on this computer, stops soon and gives its memory back,
//! and nothing is lost. A turn at work ends at its next safe point (between two steps), at the latest
//! after [`GRACE`]; engines are put away; what members started (`quattro heavy`, processes left
//! running, but not those marked "keep") is ended. While it lasts nobody is woken: messages and
//! wake-ups wait (store/pause.rs, `threads::ASLEEP`). On "Go on", whom it cut short goes on in the
//! same session and is told so once; others wake for what came meanwhile.
//!
//! `quattro heavy` asks no daemon, so what is paused is also in a file it reads ([`paused_in`]).

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use anyhow::{Result, bail};
use axum::Json;
use axum::extract::{Query, State};
use serde::{Deserialize, Serialize};
use tokio::sync::Notify;

use crate::app::App;
use crate::coded::Notice;
use crate::model::{Event, Member};

/// How long a turn at work has to come to a safe point.
const GRACE: Duration = Duration::from_secs(10);

/// What the app shows.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Paused {
    /// Since when everything is.
    pub all: Option<String>,
    pub projects: Vec<Project>,
    pub waiting: Vec<Waiting>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Project {
    #[serde(rename = "project")]
    pub project_id: i64,
    pub since: String,
}

/// The members of a paused project who go on or wake once it ends.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Waiting {
    #[serde(rename = "project")]
    pub project_id: i64,
    pub members: i64,
}

/// Why a turn is asked to stop.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Cause {
    Boss,
    /// It holds up the switch to a newer daemon (crate::daemon::handover).
    Update,
}

/// A running turn's part in it (RunHandle::pausing).
#[derive(Default)]
pub struct Pausing(Mutex<Asked>);

#[derive(Default)]
struct Asked {
    /// To stop at the next safe point; since when it is paused.
    asked: Option<(String, Cause)>,
    cut: Option<(String, Cause)>,
}

impl Pausing {
    fn lock(&self) -> std::sync::MutexGuard<'_, Asked> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// `false`: it was asked before. (What the boss says counts more than an update.)
    fn ask(&self, since: String, cause: Cause) -> bool {
        let mut a = self.lock();
        if a.cut.is_some() || a.asked.as_ref().is_some_and(|(_, c)| cause == Cause::Update || *c == cause) {
            return false;
        }
        a.asked = Some((since, cause));
        true
    }

    /// The pause is over; an update still wants it to stop.
    fn take_back(&self) {
        self.lock().asked.take_if(|(_, c)| *c == Cause::Boss);
    }

    /// The turn is at a safe point: it ends here if it was asked to.
    pub fn safe_point(&self, stop: &Notify) {
        let mut a = self.lock();
        if let Some(asked) = a.asked.take() {
            a.cut = Some(asked);
            stop.notify_one();
        }
    }

    /// For a turn it ended: since when it was to stop, and why.
    pub fn cut(&self) -> Option<(String, Cause)> {
        self.lock().cut.clone()
    }
}

pub fn state(app: &App) -> Result<Paused> {
    let db = app.db();
    let (all, projects): (Vec<_>, Vec<_>) = db.pauses()?.into_iter().partition(|(p, _)| *p == 0);
    Ok(Paused {
        all: all.into_iter().next().map(|(_, since)| since),
        projects: projects.into_iter().map(|(project_id, since)| Project { project_id, since }).collect(),
        waiting: db
            .paused_waiting()?
            .into_iter()
            .map(|(project_id, members)| Waiting { project_id, members })
            .collect(),
    })
}

/// Pauses a project (`None`: everything on this computer).
pub fn pause(app: &Arc<App>, project_id: Option<i64>) -> Result<()> {
    let mut pending = app.pause_sweeps.lock().unwrap_or_else(PoisonError::into_inner);
    {
        let db = app.db();
        if let Some(id) = project_id
            && db.group(id)?.project_id.is_some()
        {
            bail!("a thread is paused with its project");
        }
        // Keep validation and pause together so a deletion cannot intervene.
        db.pause(project_id.unwrap_or(0))?;
    }
    changed(app)?;
    let running: Vec<(i64, i64)> = {
        let r = app.running.lock().unwrap_or_else(PoisonError::into_inner);
        r.iter().map(|(id, h)| (*id, h.group)).collect()
    };
    for (member, group) in &running {
        ask_locked(app, *member, *group);
    }
    // those between turns: what they started goes now, a turn at work takes its own with it
    let idle: Vec<Member> = {
        let db = app.db();
        let mut all = vec![];
        for g in db.paused_groups()? {
            all.extend(db.members(g)?);
        }
        all.retain(|m| !running.iter().any(|(id, _)| *id == m.id));
        all
    };
    pending.extend(idle);
    schedule_sweep(app);
    // the engines of those between turns are put away
    app.wake.notify_one();
    Ok(())
}

/// Asks a running turn to stop, if its chat is paused (one that begins just then, or was left by the
/// daemon before, is asked as it begins).
pub fn ask(app: &Arc<App>, member: i64, group: i64) {
    if matches!(app.db().paused_since(group), Ok(None)) {
        return;
    }
    let _guard = app.pause_sweeps.lock().unwrap_or_else(PoisonError::into_inner);
    ask_locked(app, member, group);
}

fn ask_locked(app: &Arc<App>, member: i64, group: i64) {
    let since = match app.db().paused_since(group) {
        Ok(Some(since)) => since,
        Ok(None) => return,
        Err(e) => return eprintln!("quattro: pausing: {e:#}"),
    };
    stop_soon(app, member, since, Cause::Boss);
}

/// Asks a running turn to stop at its next safe point, at the latest after [`GRACE`].
pub fn stop_soon(app: &Arc<App>, member: i64, since: String, cause: Cause) {
    // between two steps now (thinking, writing): at once
    let between = app.db().member(member).is_ok_and(|m| m.action.is_some_and(|a| !a.is_step()));
    let Some((pausing, stop)) = ({
        let running = app.running.lock().unwrap_or_else(PoisonError::into_inner);
        running.get(&member).map(|h| (h.pausing.clone(), h.stop.clone()))
    }) else {
        return;
    };
    if !pausing.ask(since, cause) {
        return;
    }
    if between {
        return pausing.safe_point(&stop);
    }
    tokio::spawn(async move {
        tokio::time::sleep(GRACE).await;
        pausing.safe_point(&stop);
    });
}

/// Ends a pause (`None`: that of everything; a project paused on its own stays so).
pub fn go_on(app: &Arc<App>, project_id: Option<i64>) -> Result<()> {
    let mut pending = app.pause_sweeps.lock().unwrap_or_else(PoisonError::into_inner);
    sweep(app, &mut pending);
    let project_id = project_id.unwrap_or(0);
    let before = app.db().paused_groups()?;
    app.db().unpause(project_id)?;
    let still = app.db().paused_groups()?;
    let free: Vec<i64> = before.into_iter().filter(|g| !still.contains(g)).collect();
    crate::wakeups::after_pause(app, &free)?;
    {
        let running = app.running.lock().unwrap_or_else(PoisonError::into_inner);
        for h in running.values().filter(|h| free.contains(&h.group)) {
            h.pausing.take_back();
        }
    }
    let cut = app.db().take_cut()?;
    for c in cut {
        let member = app.db().active_member(c.member);
        if let Ok(m) = member {
            tell(app, &m, &c.since, &c.commands);
        }
    }
    changed(app)?;
    app.wake.notify_one();
    Ok(())
}

fn tell(app: &App, m: &Member, since: &str, commands: &[String]) {
    let ended = (!commands.is_empty()).then(|| commands.join("; "));
    app.notify(m.group_id, Notice::resume_turn(&m.name, since, ended.as_deref(), true), &[&m.name]);
}

/// A pause ended a member's turn (`since`) or commands of its: it is told once it may go on, or now
/// when that is already so.
fn cut(app: &App, m: &Member, since: Option<&str>, commands: &[String]) {
    let paused = {
        let db = app.db();
        db.paused_since(m.group_id).and_then(|p| match p {
            Some(p) => db.add_cut(m.id, &p, commands).map(|()| true),
            None => Ok(false),
        })
    };
    match paused {
        Ok(true) => said(app),
        Ok(false) => tell(app, m, since.unwrap_or(&crate::model::now()), commands),
        Err(e) => eprintln!("quattro: noting whom the pause stopped: {e:#}"),
    }
}

/// A turn that finished during the grace period missed the idle sweep too. Only an interrupted
/// turn needs a reminder when nothing was left running.
pub fn settled(app: &Arc<App>, m: &Member, interrupted: Option<&str>) {
    if interrupted.is_none() && matches!(app.db().paused_since(m.group_id), Ok(None)) {
        return;
    }
    let mut pending = app.pause_sweeps.lock().unwrap_or_else(PoisonError::into_inner);
    if interrupted.is_some() {
        cut(app, m, interrupted, &[]);
    }
    if app.db().paused_since(m.group_id).is_ok_and(|p| p.is_some()) {
        pending.push(m.clone());
        schedule_sweep(app);
    }
}

fn schedule_sweep(app: &Arc<App>) {
    let app = app.clone();
    tokio::task::spawn_blocking(move || {
        let mut pending = app.pause_sweeps.lock().unwrap_or_else(PoisonError::into_inner);
        sweep(&app, &mut pending);
    });
}

// Hold the lock through termination and recording. If Resume wins the lock it does the work
// itself, so a late worker never looks up processes by member name after the pause has ended.
fn sweep(app: &App, pending: &mut Vec<Member>) {
    if pending.is_empty() {
        return;
    }
    for (m, commands) in end_started(app, pending) {
        if !commands.is_empty() {
            cut(app, &m, None, &commands);
        }
    }
    pending.clear();
    app.wake.notify_one();
}

/// Ends what these members started: their commands in the queue, then processes they left running
/// but for those marked "keep". Returns what that was, in a few words each.
fn end_started(app: &App, members: &[Member]) -> Vec<(Member, Vec<String>)> {
    let mut out: Vec<(Member, Vec<String>)> = members
        .iter()
        .map(|m| (m.clone(), crate::runtime::heavy::end_of(&app.cfg.home, &m.group_id.to_string(), &m.name)))
        .collect();
    let procs = app.processes();
    for (m, ended) in &mut out {
        let kept: Vec<(u32, u64)> = app
            .db()
            .leftover_rows(m.group_id, None)
            .unwrap_or_default()
            .into_iter()
            .filter(|r| r.item.keep.is_some())
            .filter_map(|r| r.process)
            .collect();
        let found = crate::runtime::leftovers::to_end(&procs, m.group_id, &kept);
        let mut found = app.by_current_name(m.group_id, found);
        let theirs = found.remove(&m.name).unwrap_or_default();
        let pids: Vec<_> = theirs.iter().map(|f| (f.pid, f.start)).collect();
        if !pids.is_empty() {
            crate::runtime::leftovers::end_trees(&procs, &pids);
            ended.extend(theirs.into_iter().map(|f| f.brief));
        }
    }
    out
}

/// Tells the app how it is now.
pub fn said(app: &App) {
    match state(app) {
        Ok(pause) => app.emit(Event::Pause { pause }),
        Err(e) => eprintln!("quattro: what is paused: {e:#}"),
    }
}

fn file(home: &Path) -> PathBuf {
    home.join("paused.json")
}

/// What is paused has changed, or this daemon starts: written for `quattro heavy`, told to the app.
pub fn changed(app: &App) -> Result<()> {
    let groups = app.db().paused_groups()?;
    let file = file(&app.cfg.home);
    if groups.is_empty() {
        if file.exists() {
            std::fs::remove_file(&file)?;
        }
    } else {
        std::fs::write(&file, serde_json::to_string(&groups)?)?;
    }
    said(app);
    Ok(())
}

/// The paused chats, as the tickets of heavy commands name them.
pub fn paused_in(home: &Path) -> Vec<String> {
    let groups: Vec<i64> =
        std::fs::read_to_string(file(home)).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
    groups.iter().map(i64::to_string).collect()
}

// ---------------------------------------------------------------- the API

#[derive(Deserialize)]
pub struct Which {
    #[serde(rename = "project")]
    project_id: Option<i64>,
}

pub async fn show(State(app): State<Arc<App>>) -> crate::api::ApiResult<Json<Paused>> {
    Ok(Json(state(&app)?))
}

pub async fn begin(State(app): State<Arc<App>>, Json(w): Json<Which>) -> crate::api::ApiResult<Json<Paused>> {
    let worker = app.clone();
    tokio::task::spawn_blocking(move || pause(&worker, w.project_id)).await??;
    Ok(Json(state(&app)?))
}

pub async fn end(State(app): State<Arc<App>>, Query(w): Query<Which>) -> crate::api::ApiResult<Json<Paused>> {
    let worker = app.clone();
    tokio::task::spawn_blocking(move || go_on(&worker, w.project_id)).await??;
    Ok(Json(state(&app)?))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app::{Config, RunHandle};
    use crate::model::{BOSS, Message};
    use crate::store::{MemberConfig, MessageExtra, Store};

    struct Desk {
        app: Arc<App>,
        home: tempfile::TempDir,
        group: i64,
        kai: Member,
    }

    fn app(home: &Path) -> Arc<App> {
        let cfg = Config { home: home.into(), port: 0, max_running: 32, bin: PathBuf::new(), token: String::new() };
        App::new(cfg, Store::open(&home.join("quattro.db")).unwrap())
    }

    fn desk() -> Desk {
        let home = tempfile::tempdir().unwrap();
        let app = app(home.path());
        let (group, kai) = {
            let db = app.db();
            let g = db.create_group("demo", &home.path().to_string_lossy()).unwrap();
            let claude = MemberConfig { engine: Some("claude".into()), ..Default::default() };
            db.create_member(g.id, "lead", true, &claude).unwrap();
            (g.id, db.create_member(g.id, "kai", false, &claude).unwrap())
        };
        Desk { app, home, group, kai }
    }

    /// A turn at work, as the scheduler keeps it.
    fn at_work(d: &Desk) -> (Arc<Notify>, Arc<Pausing>) {
        let run = d.app.db().create_run(&d.kai, "").unwrap();
        d.app.db().set_status(d.kai.id, "working", "").unwrap();
        let (stop, pausing) = (Arc::new(Notify::new()), Arc::<Pausing>::default());
        let h = RunHandle {
            stop: stop.clone(),
            run_id: run.id,
            group: d.group,
            project_id: d.group,
            begun: None,
            input: None,
            hooks: None,
            read_upto: Arc::default(),
            handoff: Arc::default(),
            pausing: pausing.clone(),
            dismissed: Arc::default(),
        };
        d.app.running.lock().unwrap().insert(d.kai.id, h);
        (stop, pausing)
    }

    fn say(d: &Desk, text: &str) -> Message {
        d.app.post(d.group, BOSS, text, &MessageExtra::default()).unwrap()
    }

    fn told(app: &App, kai: i64) -> Vec<String> {
        app.db().pending(kai).unwrap().into_iter().map(|m| m.text).collect()
    }

    /// A turn at work is asked to stop at its next safe point; "Go on" before that takes it back.
    #[tokio::test]
    async fn a_turn_stops_at_its_next_safe_point() {
        let d = desk();
        let (stop, pausing) = at_work(&d);
        pausing.safe_point(&stop);
        assert!(pausing.cut().is_none(), "nobody paused");
        pause(&d.app, Some(d.group)).unwrap();
        go_on(&d.app, Some(d.group)).unwrap();
        pausing.safe_point(&stop);
        assert!(pausing.cut().is_none(), "gone on before it came to one");
        pause(&d.app, None).unwrap();
        pausing.safe_point(&stop);
        assert!(pausing.cut().is_some());
        tokio::time::timeout(Duration::from_secs(1), stop.notified()).await.unwrap();
    }

    /// Whom it cut short is told once, with the ended commands, and only when the last pause over it
    /// has ended; messages written meanwhile wait and wake then. It lasts over a restart.
    #[tokio::test]
    async fn it_lasts_over_a_restart_and_going_on_tells_those_it_stopped() {
        let d = desk();
        pause(&d.app, Some(d.group)).unwrap();
        cut(&d.app, &d.kai, None, &[]);
        cut(&d.app, &d.kai, None, &["cargo test".into()]);
        say(&d, "@kai and the colours?");
        assert!(d.app.db().members_to_wake().unwrap().is_empty());
        assert_eq!(state(&d.app).unwrap().waiting, [Waiting { project_id: d.group, members: 1 }]);
        assert_eq!(paused_in(d.home.path()), [d.group.to_string()]);

        let again = app(d.home.path());
        changed(&again).unwrap();
        assert!(again.db().members_to_wake().unwrap().is_empty(), "a restart does not end it");
        pause(&again, None).unwrap();
        go_on(&again, Some(d.group)).unwrap();
        assert_eq!(told(&again, d.kai.id).len(), 1, "everything is still paused");
        go_on(&again, None).unwrap();
        let (texts, wake) = (told(&again, d.kai.id), again.db().members_to_wake().unwrap());
        assert!(texts.len() == 2 && texts[1].contains("cargo test"), "{texts:?}");
        assert_eq!(wake.iter().map(|m| m.name.as_str()).collect::<Vec<_>>(), ["kai"]);
        assert!(paused_in(d.home.path()).is_empty());
        go_on(&again, None).unwrap();
        assert_eq!(told(&again, d.kai.id).len(), 2, "told once");
    }

    /// A thread is paused with its project, and another project is not.
    #[tokio::test]
    async fn a_project_is_paused_with_its_threads() {
        let d = desk();
        let other = d.app.db().create_group("other", &d.home.path().to_string_lossy()).unwrap();
        let thread = d.app.db().begin_thread(d.group, "colours", true, None).unwrap().id;
        assert!(pause(&d.app, Some(thread)).is_err());
        pause(&d.app, Some(d.group)).unwrap();
        let since = |g| d.app.db().paused_since(g).unwrap();
        assert!(since(d.group).is_some() && since(thread).is_some() && since(other.id).is_none());
        pause(&d.app, None).unwrap();
        assert!(since(other.id).is_some());
    }

    const SHELL: (&str, [&str; 2]) =
        if cfg!(windows) { ("cmd", ["/c", "ping -n 120 127.0.0.1"]) } else { ("sh", ["-c", "sleep 120; :"]) };

    /// Stands for an engine on a Mac: `sh` and `sleep` show no environment there, what starts them does.
    #[test]
    #[ignore = "started by left_running"]
    fn an_engine_runs_a_command() {
        let _ = crate::daemon::start::blocking(SHELL.0).args(SHELL.1).status();
    }

    /// A command a member's tool shell left running, with this environment.
    fn left_running(env: &[(String, String)]) -> std::process::Child {
        let mut c = if cfg!(target_os = "macos") {
            let mut c = crate::daemon::start::blocking(std::env::current_exe().unwrap());
            c.args(["--exact", "daemon::pause::tests::an_engine_runs_a_command", "--ignored"]);
            c
        } else {
            let mut c = crate::daemon::start::blocking(SHELL.0);
            c.args(SHELL.1);
            c
        };
        for k in ["QUATTRO_GROUP", "QUATTRO_MEMBER", "QUATTRO_HOME", crate::runtime::leftovers::ENV] {
            c.env_remove(k);
        }
        c.envs(env.iter().cloned()).stdout(std::process::Stdio::null()).spawn().unwrap()
    }

    #[tokio::test]
    async fn finishing_during_grace_stops_background_work_without_replaying_the_turn() {
        use crate::runtime::leftovers::to_end;
        let d = desk();
        say(&d, "@kai go");
        let turn = crate::scheduler::prepare(&d.app, &d.kai).unwrap();
        let env = crate::scheduler::member_env(&d.app, d.group, &d.kai).await;
        let mut shell = left_running(&env);
        let background = || to_end(&d.app.processes(), d.group, &[]).contains_key("kai");
        for _ in 0..100 {
            if background() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        assert!(background());
        pause(&d.app, Some(d.group)).unwrap();
        crate::scheduler::settle(&d.app, &turn, crate::engine::Outcome { ok: true, ..Default::default() }, 0);
        assert_eq!(d.app.db().run(turn.run.id).unwrap().status, "ok");
        assert!(told(&d.app, d.kai.id).is_empty());
        for _ in 0..100 {
            if shell.try_wait().unwrap().is_some() {
                return;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        end_started(&d.app, &[d.kai]);
        shell.wait().unwrap();
        panic!("the successful turn's command survived Pause");
    }

    // the command under each shell, once it runs
    fn under(home: &Path, shell: u32) -> u32 {
        for _ in 0..100 {
            let procs = crate::runtime::leftovers::processes(home);
            let below = |pid: u32| procs.iter().find(|p| p.parent == Some(pid) && p.name != "conhost");
            // (on a Mac the shell is one further down, and `sh` turns into `bash` there)
            match below(shell) {
                Some(p) if !matches!(p.name.as_str(), "sh" | "bash") => return p.pid,
                Some(sh) => {
                    if let Some(p) = below(sh.pid) {
                        return p.pid;
                    }
                }
                None => {}
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        panic!("the shell started nothing");
    }

    fn end_shells(home: &Path, shells: &[u32]) {
        let procs = crate::runtime::leftovers::processes(home);
        let roots: Vec<_> = procs.iter().filter(|p| shells.contains(&p.pid)).map(|p| (p.pid, p.start)).collect();
        crate::runtime::leftovers::end_trees(&procs, &roots);
    }

    #[tokio::test]
    async fn resume_drains_a_delayed_sweep_before_new_work_can_start() {
        let d = desk();
        d.app.db().pause(d.group).unwrap();
        // The worker has not run yet. Resume must take its list away.
        d.app.pause_sweeps.lock().unwrap().push(d.kai.clone());
        go_on(&d.app, Some(d.group)).unwrap();
        let env = crate::scheduler::member_env(&d.app, d.group, &d.kai).await;
        let mut shell = left_running(&env);
        under(d.home.path(), shell.id());
        let mut pending = d.app.pause_sweeps.lock().unwrap();
        let drained = pending.is_empty();
        sweep(&d.app, &mut pending);
        let alive = shell.try_wait().unwrap().is_none();
        let home = d.home.path();
        end_shells(home, &[shell.id()]);
        shell.wait().unwrap();
        assert!(drained && alive);
    }

    /// Two Quattros on one computer, with the same project number and member name: a pause and
    /// `leftover stop` in one end nothing of the other, nor what cannot be told whose it is.
    #[tokio::test]
    async fn what_another_quattro_runs_is_left_alone() {
        use crate::runtime::leftovers::{stop, to_end};
        let (a, b) = (desk(), desk());
        assert_eq!((a.group, &a.kai.name), (b.group, &b.kai.name));
        let env_a = crate::scheduler::member_env(&a.app, a.group, &a.kai).await;
        let env_b = crate::scheduler::member_env(&b.app, b.group, &b.kai).await;
        let nobodys: Vec<_> =
            env_a.iter().filter(|(k, _)| k != crate::runtime::leftovers::ENV && k != "QUATTRO_HOME").cloned().collect();
        let mut others = [left_running(&env_b), left_running(&nobodys)];
        let mut own: Vec<_> = (0..3).map(|_| left_running(&env_a)).collect();
        let theirs = under(b.home.path(), others[0].id());
        let unknown = under(a.home.path(), others[1].id());
        let mine: Vec<u32> = own.iter().map(|c| under(a.home.path(), c.id())).collect();

        let left = |d: &Desk| -> Vec<u32> {
            let found = to_end(&d.app.processes(), d.group, &[]);
            found.get("kai").into_iter().flatten().map(|f| f.pid).collect()
        };
        // How many are left once `want` are, or at the end of the limit: a killed process may stay in
        // the system's list for a moment (a few milliseconds on a Mac).
        let settled = |want: usize| {
            for _ in 0..100 {
                if left(&a).len() == want {
                    break;
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            left(&a).len()
        };
        let mut seen = left(&a);
        seen.sort();
        let mut expected = mine.clone();
        expected.sort();
        let of_b = left(&b);

        // `leftover stop`
        let refused = [theirs, unknown].map(|pid| stop(&a.app.processes(), a.group, pid).is_err());
        let one = stop(&a.app.processes(), a.group, mine[0]).unwrap_or(0);
        let after_stop = settled(2);
        // a member's turn ended by a pause: all it left
        let ended = end_started(&a.app, std::slice::from_ref(&a.kai));
        let after_member = settled(0);
        // the project's pause, which works in the background
        own.push(left_running(&env_a));
        under(a.home.path(), own[3].id());
        pause(&a.app, Some(a.group)).unwrap();
        let mut gone = false;
        for _ in 0..100 {
            gone = own[3].try_wait().unwrap().is_some();
            if gone {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        let live = [theirs, unknown].map(|pid| a.app.processes().iter().any(|p| p.pid == pid));

        let shells: Vec<u32> = others.iter().chain(&own).map(std::process::Child::id).collect();
        end_shells(a.home.path(), &shells);
        for c in others.iter_mut().chain(&mut own) {
            let _ = c.wait();
        }
        assert_eq!(seen, expected, "its own, and only its own");
        assert_eq!(of_b, [theirs]);
        assert_eq!(refused, [true, true]);
        assert_eq!((one, after_stop), (1, 2));
        assert_eq!((ended[0].1.len(), after_member), (2, 0));
        assert!(gone, "the project's pause ends its own");
        assert_eq!(live, [true, true], "the other Quattro's, and the unknown one, still run");
    }
}
