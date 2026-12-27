//! The daemon's service layer: every state change goes through `App`, which
//! updates the store, publishes events and wakes the scheduler. HTTP
//! handlers and the scheduler are thin callers of these methods.

mod chat;
mod leftovers;
mod library;
mod projects;
mod tasks;
mod team;

pub use chat::{RECOMMENDED, ask_text};
pub(crate) use library::library_cursor;
pub use projects::dunce;
pub(crate) use projects::title_line;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Instant;

use anyhow::Result;
use serde_json::json;
use tokio::sync::{Notify, broadcast, mpsc};

use crate::model::{Event, Member};
use crate::store::Store;

pub struct Config {
    pub home: PathBuf,
    pub port: u16,
    /// The most turns at the same time, across all groups (crate::runtime::places); 0: none begins.
    pub max_running: usize,
    /// The `quattro` members run: its folder goes first on their PATH (crate::daemon::cli_copy).
    pub bin: PathBuf,
    /// What every API request must carry (crate::daemon::auth).
    pub token: String,
}

/// A running turn the daemon can stop (and, for engines that take it, write to).
pub struct RunHandle {
    pub stop: Arc<Notify>,
    pub run_id: i64,
    pub group: i64,
    /// The project the group belongs to (a main chat: itself).
    pub project_id: i64,
    /// When it began, for one whose engine started with it and still grows; `None` when the engine
    /// was in memory before.
    pub begun: Option<Instant>,
    /// Messages for the turn while it runs; `None` when its engine takes input only at the start.
    pub input: Option<mpsc::UnboundedSender<crate::engine::Mail>>,
    /// The engine's reports about the turn (engine::reports_turns), passed on to it.
    pub hooks: Option<mpsc::UnboundedSender<serde_json::Value>>,
    /// The read cursor to set at the next prompt the session takes, for a turn left by a daemon from
    /// before engines reported each message they took ([`App::taken`]); else 0.
    pub read_upto: Arc<std::sync::atomic::AtomicI64>,
    /// What another daemon needs to follow the turn on, as its engine last reported it (`None`
    /// until the engine has the turn).
    pub handoff: Arc<Mutex<Option<serde_json::Value>>>,
    /// The boss pauses while the turn runs (crate::daemon::pause).
    pub pausing: Arc<crate::daemon::pause::Pausing>,
    /// The member was dismissed while the turn ran: the turn ends without a word (App::dismiss).
    pub dismissed: Arc<std::sync::atomic::AtomicBool>,
}

pub struct App {
    /// Itself, for work it hands to a background task (a leftover scan after a card is done).
    me: std::sync::Weak<Self>,
    pub cfg: Config,
    store: Mutex<Store>,
    pub changes: crate::changes::Cache,
    library_edit: Mutex<()>,
    events: broadcast::Sender<Event>,
    /// Which groups are threads, and of which project (Self::parent_project_id, for every event sent).
    threads: Mutex<HashMap<i64, i64>>,
    /// Pinged whenever someone may need waking.
    pub wake: Notify,
    /// member id -> running turn
    pub running: Mutex<HashMap<i64, RunHandle>>,
    /// Members awaiting process cleanup. Resume drains this before allowing new work.
    pub pause_sweeps: Mutex<Vec<Member>>,
    /// member id -> since when it is idle, while its engine still holds it in memory
    pub idle: Mutex<HashMap<i64, crate::scheduler::Idle>>,
    /// Handing over to a newer daemon after an update.
    pub handover: crate::daemon::handover::Handover,
    /// IM channels (WeChat …) the boss chats from.
    pub im: crate::im::Hub,
    /// Remote control on the home network (crate::remote).
    pub remote: crate::remote::Remote,
    /// The engines' usage allowances (crate::engine::quota).
    pub quota: crate::engine::quota::Store,
    /// The user's own usage scripts (crate::engine::usage).
    pub usage: crate::engine::usage::Store,
    /// What the leads were told about their members' problems (crate::work::alerts).
    pub told: crate::work::alerts::Told,
    /// Whose turn waits for a place (crate::runtime::places).
    pub places: crate::runtime::places::Places,
    /// How the threads stand, for the app.
    pub work: crate::work::Watch,
}

/// The member's conversation is over: the engine may drop what it keeps for it (a Claude Code
/// background session).
fn forget_session(m: &Member) {
    let m = m.clone();
    tokio::spawn(async move { crate::engine::forget(&m).await });
}

impl App {
    pub fn new(cfg: Config, store: Store) -> Arc<Self> {
        let (events, _) = broadcast::channel(1024);
        let threads = store.groups().unwrap_or_default().iter().filter_map(|g| Some((g.id, g.project_id?))).collect();
        let remote = crate::remote::Remote::new(&cfg.home);
        Arc::new_cyclic(|me| Self {
            me: me.clone(),
            cfg,
            store: Mutex::new(store),
            events,
            threads: Mutex::new(threads),
            changes: Default::default(),
            library_edit: Mutex::new(()),
            wake: Notify::new(),
            running: Mutex::new(HashMap::new()),
            pause_sweeps: Mutex::default(),
            idle: Mutex::new(HashMap::new()),
            handover: Default::default(),
            im: crate::im::Hub::default(),
            remote,
            quota: Default::default(),
            usage: Default::default(),
            told: Default::default(),
            places: Default::default(),
            work: Default::default(),
        })
    }

    pub fn db(&self) -> MutexGuard<'_, Store> {
        self.store.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn subscribe(&self) -> broadcast::Receiver<Event> {
        self.events.subscribe()
    }

    pub fn emit(&self, e: Event) {
        // (how a thread stands follows from these: crate::work)
        if let Event::Group { .. } | Event::Message { .. } | Event::Member { .. } | Event::Card { .. } = &e
            && let Some(group) = e.group_id()
        {
            self.mark(group);
        }
        let _ = self.events.send(e);
    }

    /// A member's change, as the app shows it (Self::with_tokens). It reads the store: call it with
    /// no store guard held.
    pub fn emit_member(&self, m: &Member) {
        // a member dismissed meanwhile: a late update (a turn winding down) would bring it back
        // into the app's team list
        if self.db().active_member(m.id).is_err() {
            return;
        }
        let member = self.with_tokens(m.clone());
        self.emit(Event::Member { group_id: m.group_id, member });
    }

    /// A member as the app shows it: with the tokens of its finished turns (Member::tokens_total) and
    /// when it last worked (Member::last_turn_at).
    pub fn with_tokens(&self, mut m: Member) -> Member {
        let db = self.db();
        m.tokens_total = db.member_tokens_done(m.id).ok().flatten();
        m.last_turn_at = db.member_last_turn(m.id).ok().flatten();
        drop(db);
        m
    }

    /// Works out again what the group's idle members wait on (crate::work::waiting): after a turn ends,
    /// a wake-up or a card changes.
    pub fn waiting_changed(&self, group_id: i64) {
        if let Some(app) = self.me.upgrade() {
            crate::work::waiting::refresh(&app, group_id);
        }
    }

    pub fn runs_dir(&self) -> PathBuf {
        self.cfg.home.join("runs")
    }

    /// What a member's model used: its running turn (steps, tokens, context; `null` when not
    /// working), and its tokens today and in all (`null` when its engine reported none).
    pub fn member_usage(&self, m: &Member) -> Result<serde_json::Value> {
        let run_id = self.running.lock().unwrap_or_else(PoisonError::into_inner).get(&m.id).map(|h| h.run_id);
        let db = self.db();
        let turn = match run_id {
            Some(id) => {
                let r = db.run(id)?;
                json!({ "run": r.id, "steps": r.steps, "tokens": r.tokens, "context": r.context })
            }
            None => serde_json::Value::Null,
        };
        let today = chrono::Local::now().format("%Y-%m-%dT00:00:00").to_string();
        Ok(json!({
            "turn": turn,
            "today": db.member_tokens(m.id, Some(&today))?,
            "total": db.member_tokens(m.id, None)?,
        }))
    }

    /// Members as the API shows them: each with its `usage` (Self::member_usage).
    pub fn members_with_usage(&self, members: Vec<Member>) -> Result<Vec<serde_json::Value>> {
        members
            .into_iter()
            .map(|m| {
                let usage = self.member_usage(&m)?;
                let mut v = serde_json::to_value(self.with_tokens(m))?;
                v["usage"] = usage;
                Ok(v)
            })
            .collect()
    }

    /// A member's own folder outside the project, for message drafts and other scratch files.
    pub fn scratch_dir(&self, member_id: i64) -> PathBuf {
        self.cfg.home.join("members").join(member_id.to_string()).join("scratch")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{BOSS, Group};
    use crate::store::{MemberConfig, MessageExtra};

    fn handle(run_id: i64, input: Option<mpsc::UnboundedSender<crate::engine::Mail>>) -> RunHandle {
        RunHandle {
            stop: Arc::default(),
            run_id,
            group: 1,
            project_id: 1,
            begun: None,
            input,
            hooks: None,
            read_upto: Arc::default(),
            handoff: Arc::default(),
            pausing: Arc::default(),
            dismissed: Arc::default(),
        }
    }

    #[test]
    fn handing_over_leaves_turns_that_can_go_on_and_waits_for_the_rest() {
        let home = std::env::temp_dir().join(format!("quattro-handover-{}", std::process::id()));
        std::fs::create_dir_all(&home).unwrap();
        let cfg = Config { home: home.clone(), port: 0, max_running: 16, bin: PathBuf::new(), token: String::new() };
        let app = App::new(cfg, Store::memory());
        let (g, lead, kai) = {
            let db = app.db();
            let g = db.create_group("demo", &home.to_string_lossy()).unwrap();
            let claude = MemberConfig { engine: Some("claude".into()), ..Default::default() };
            let agy = MemberConfig { engine: Some("agy".into()), ..Default::default() };
            let lead = db.create_member(g.id, "lead", true, &claude).unwrap();
            let kai = db.create_member(g.id, "kai", false, &agy).unwrap();
            (g, lead, kai)
        };
        let lead_run = app.db().create_run(&lead, "").unwrap();
        let (tx, mut rx) = mpsc::unbounded_channel();
        app.running.lock().unwrap().insert(lead.id, handle(lead_run.id, Some(tx)));
        app.hand_over();

        // the engine has not reported how to follow the turn on yet
        assert!(!app.leave_for_successor().unwrap());
        let h = app.running.lock().unwrap().get(&lead.id).map(|h| h.handoff.clone()).unwrap();
        *h.lock().unwrap() = Some(json!({ "session": "s1", "offset": 42, "working": true }));

        // a message for the lead now waits for the next daemon instead of going to this turn
        app.post(g.id, BOSS, "@lead one more thing", &MessageExtra::default()).unwrap();
        assert!(rx.try_recv().is_err());
        assert_eq!(app.db().pending(lead.id).unwrap().len(), 1);

        // one whose engine has not said how is waited for
        let kai_run = app.db().create_run(&kai, "").unwrap();
        app.running.lock().unwrap().insert(kai.id, handle(kai_run.id, None));
        assert!(!app.leave_for_successor().unwrap());
        *app.running.lock().unwrap()[&kai.id].handoff.lock().unwrap() = Some(json!({}));
        assert!(app.leave_for_successor().unwrap());
        let left = app.db().take_handoffs().unwrap();
        assert_eq!(left.len(), 2);
        assert_eq!(left[0].1["engine"]["offset"], 42);
        let _ = std::fs::remove_dir_all(&home);
    }

    /// A group with a lead (claude) and kai, on a fresh app.
    pub(super) fn team_app(tag: &str) -> (Arc<App>, Group, PathBuf) {
        let home = std::env::temp_dir().join(format!("quattro-{tag}-{}", std::process::id()));
        std::fs::create_dir_all(&home).unwrap();
        let cfg = Config { home: home.clone(), port: 0, max_running: 16, bin: PathBuf::new(), token: String::new() };
        let app = App::new(cfg, Store::memory());
        let g = {
            let db = app.db();
            let g = db.create_group("demo", &home.to_string_lossy()).unwrap();
            let claude = MemberConfig { engine: Some("claude".into()), ..Default::default() };
            db.create_member(g.id, "lead", true, &claude).unwrap();
            db.create_member(g.id, "kai", false, &claude).unwrap();
            g
        };
        (app, g, home)
    }

    /// Team, setup, library and IM channel are the project's: changed in main or in a thread, they
    /// hold in main and in every thread. Conversations stay each chat's own.
    #[tokio::test]
    async fn a_projects_team_and_library_are_the_same_in_its_threads() {
        let home = tempfile::tempdir().unwrap();
        let cfg =
            Config { home: home.path().into(), port: 0, max_running: 1, bin: PathBuf::new(), token: String::new() };
        let app = App::new(cfg, Store::memory());
        let of = |engine: &str| MemberConfig { engine: Some(engine.into()), ..Default::default() };
        let main = {
            let db = app.db();
            let g = db.create_group("demo", &home.path().to_string_lossy()).unwrap().id;
            db.create_member(g, "lead", true, &of("claude")).unwrap();
            g
        };
        let begin = |title: &str| app.begin_thread(main, title, None, "", &MessageExtra::default()).unwrap().0.id;
        let (a, b) = (begin("A"), begin("B"));
        app.close_thread(b, BOSS, "", false).unwrap();
        let all = [main, a, b];
        let everywhere = |name: &str| all.iter().filter(|g| app.member(**g, name).is_ok()).count();
        let codes = |g: i64| -> Vec<String> {
            let messages = app.db().messages(g, 0, None, 50).unwrap();
            messages.iter().filter_map(|m| Some(m.meta.as_ref()?["code"].as_str()?.to_string())).collect()
        };

        // a member added in a thread is on the team everywhere (a closed thread too), told in both chats
        assert!(app.recruit(a, "kai", "kai", of("codex")).is_err(), "not on the team");
        assert_eq!(app.recruit(a, "lead", "kai", of("codex")).unwrap().group_id, a);
        assert_eq!(everywhere("kai"), 3);
        assert!(app.recruit(main, BOSS, "kai", of("codex")).is_err(), "the name is taken");
        assert_eq!(
            (codes(a), codes(main)),
            (vec!["member_joined".into()], vec!["thread_closed".into(), "member_joined".into()])
        );

        // another setup: everywhere, each keeps its conversation
        for (g, session) in [(main, "in-main"), (a, "in-a")] {
            let id = app.member(g, "kai").unwrap().id;
            app.db().set_session(id, Some(session)).unwrap();
        }
        app.configure(a, "kai", MemberConfig { effort: Some("high".into()), ..Default::default() }).unwrap();
        for (g, session) in [(main, Some("in-main")), (a, Some("in-a")), (b, None)] {
            let m = app.member(g, "kai").unwrap();
            assert_eq!((m.effort.as_deref(), m.session_id.as_deref()), (Some("high"), session));
        }

        // another figure: the same everywhere, one that somebody has too; none that there is not
        let figure = |f: &str| MemberConfig { figure: Some(f.into()), ..of("codex") };
        app.configure(a, "kai", figure("lin")).unwrap();
        assert!([main, a, b].iter().all(|g| app.member(*g, "kai").unwrap().figure == "lin"));
        assert!(app.configure(a, "kai", figure("nobody")).is_err());
        assert!(app.recruit(a, BOSS, "rex", figure("nobody")).is_err() && everywhere("rex") == 0);

        // dismissed in main: gone everywhere; a thread begun meanwhile has them once they are back
        app.dismiss(main, "lead", "kai").unwrap();
        assert_eq!(everywhere("kai"), 0);
        let c = begin("C");
        let former = app.former(a).unwrap();
        assert_eq!((former.len(), former[0].member.group_id), (1, main));
        assert_eq!(app.rejoin(a, BOSS, former[0].member.id).await.unwrap().group_id, a);
        assert_eq!((everywhere("kai"), app.member(c, "kai").is_ok()), (3, true));
        assert!(app.former(main).unwrap().is_empty());

        // the library: one, whichever chat writes; the app is told for the project
        let mut events = app.subscribe();
        let body = |text: &str| {
            use std::io::Write;
            let mut f = tempfile::NamedTempFile::new().unwrap();
            f.write_all(text.as_bytes()).unwrap();
            f.into_temp_path()
        };
        app.library_write(a, "rules", Some(body("x")), Some("the rules"), "kai", crate::library::Mode::Add).unwrap();
        assert_eq!(app.library_dir(a), app.library_dir(main));
        assert_eq!(crate::library::index(&app.library_dir(main)).unwrap().len(), 1);
        let library = std::iter::from_fn(|| events.try_recv().ok()).find(|e| matches!(e, Event::Library { .. }));
        assert_eq!(library.unwrap().group_id(), Some(main));

        // settings of the project reach its threads; a thread has none of its own
        app.update_group(main, Some("shop"), None, Some(7)).unwrap();
        crate::im::bind(&app, main, Some("wechat")).unwrap();
        let g = app.db().group(a).unwrap();
        assert_eq!((g.name.as_str(), g.chain_budget, g.im_channel.as_deref()), ("shop · A", 7, Some("wechat")));
        assert_eq!(app.db().channel_groups("wechat").unwrap().iter().map(|g| g.id).collect::<Vec<_>>(), [main]);
        assert!(crate::im::bind(&app, a, None).is_err() && app.update_group(a, Some("x"), None, None).is_err());

        // a thread deleted takes nothing of the project along
        app.delete_group(a).unwrap();
        assert_eq!(crate::library::index(&app.library_dir(main)).unwrap().len(), 1);
        assert!(app.member(main, "kai").is_ok());
    }

    /// A running turn, as the scheduler keeps it (only what posting looks at).
    pub(super) fn running(app: &App, member: &Member) -> i64 {
        let run = app.db().create_run(member, "").unwrap();
        let h = RunHandle {
            stop: Arc::default(),
            run_id: run.id,
            group: member.group_id,
            project_id: member.group_id,
            begun: None,
            input: None,
            hooks: None,
            read_upto: Arc::default(),
            handoff: Arc::default(),
            pausing: Arc::default(),
            dismissed: Arc::default(),
        };
        app.running.lock().unwrap().insert(member.id, h);
        run.id
    }
}
