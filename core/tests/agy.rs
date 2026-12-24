//! Antigravity members with a stand-in for `agy acp`, held by the real `quattro hold`. A core that is
//! killed is a run that is dropped here: nothing of it is left but the session's folder.

use std::io::{BufRead, Write};
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use quattro_core::contract::Tokens;
use quattro_core::engine::agy::{self, Agy, Patience};
use quattro_core::engine::fault::Fault;
use quattro_core::engine::{Boxed, Engine, Engines, Inbox, Incoming, Job, Report, Sent, Start};
use quattro_core::model::Again;
use serde_json::{Value, json};
use tokio::sync::mpsc::{UnboundedSender, unbounded_channel};
use tokio::task::JoinHandle;

/// Not a test: this program run again as `agy acp`. In its folder it keeps the sessions it knows, what it
/// was told and its process number. A prompt with "wait" is answered once there is a file `go`.
#[test]
#[ignore = "the stand-in, started by the other tests"]
fn stand_in() {
    let add = |file: &str, line: &str| {
        let mut f = std::fs::File::options().create(true).append(true).open(file).unwrap();
        writeln!(f, "{line}").unwrap();
    };
    let send = |v: Value| writeln!(std::io::stdout(), "{v}").unwrap();
    let update = |u: Value| send(json!({ "method": "session/update", "params": { "sessionId": "s", "update": u } }));
    let says = |text: &str| update(json!({ "sessionUpdate": "agent_message_chunk", "content": { "text": text } }));
    let done = |id: &Value, why: &str| {
        let usage = json!({ "inputTokens": 10, "cachedReadTokens": 100, "outputTokens": 1 });
        send(json!({ "id": id, "result": { "stopReason": why, "usage": usage } }));
    };
    add("pids", &std::process::id().to_string());
    let (tell, told) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        for line in std::io::stdin().lock().lines().map_while(Result::ok) {
            tell.send(line).unwrap();
        }
    });
    let mut waiting: Option<Value> = None;
    let mut asking: Option<Value> = None;
    loop {
        if Path::new("go").exists()
            && let Some(id) = waiting.take()
        {
            says("All done");
            done(&id, "end_turn");
        }
        let line = match told.recv_timeout(Duration::from_millis(20)) {
            Ok(l) => l,
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => continue,
            Err(_) => return,
        };
        let v: Value = serde_json::from_str(&line).unwrap();
        let known = std::fs::read_to_string("sessions").unwrap_or_default();
        match v["method"].as_str() {
            Some("initialize") if Path::new("slow").exists() => std::thread::sleep(Duration::from_secs(60)),
            Some("initialize" | "session/set_model") => send(json!({ "id": v["id"], "result": {} })),
            Some("session/new") => {
                let id = format!("s{}", known.lines().count() + 1);
                add("sessions", &id);
                send(json!({ "id": v["id"], "result": { "sessionId": id } }));
            }
            Some("session/load") if known.lines().any(|l| v["params"]["sessionId"] == l) => {
                says("what was said long ago");
                send(json!({ "id": v["id"], "result": {} }));
            }
            Some("session/load") => {
                let why = std::fs::read_to_string("broken").unwrap_or("Session not found: s1".into());
                send(json!({ "id": v["id"], "error": { "message": why } }));
            }
            Some("session/prompt") => {
                let text = v["params"]["prompt"][0]["text"].as_str().unwrap();
                add("told", &format!("{}: {text}", v["params"]["sessionId"].as_str().unwrap()));
                if let Some(id) = waiting.take() {
                    done(&id, "end_turn");
                }
                match text {
                    t if t.contains("wait") => {
                        says("Working");
                        says(" on it");
                        update(json!({ "sessionUpdate": "tool_call", "toolCallId": "t" }));
                        waiting = Some(v["id"].clone());
                    }
                    t if t.contains("may I") => {
                        let options = json!([{ "kind": "reject_once", "optionId": "no" }, { "kind": "allow_once", "optionId": "yes" }]);
                        let ask = json!({ "id": 1, "method": "session/request_permission", "params": { "options": options } });
                        send(ask);
                        asking = Some(v["id"].clone());
                    }
                    // as one that started without the network: no answer comes
                    t if t.contains("no models") => {
                        says("\n⚠ failed to construct executor: unknown model key X: model not found\n");
                    }
                    t if t.contains("silent") => {
                        update(json!({ "sessionUpdate": "available_commands_update", "availableCommands": [] }));
                    }
                    t if t.contains("offline") => {
                        says("One, two");
                        says("\n⚠ There was a network issue connecting to the server, please try again.\n");
                        done(&v["id"], "end_turn");
                    }
                    t if t.contains("fail") => send(json!({ "id": v["id"], "error": { "message": "no quota left" } })),
                    _ => done(&v["id"], "end_turn"),
                }
            }
            Some("session/cancel") => {
                if let Some(id) = waiting.take() {
                    done(&id, "cancelled");
                }
            }
            _ => {
                add("answered", &v["result"]["outcome"]["optionId"].to_string());
                if let Some(id) = asking.take() {
                    done(&id, "end_turn");
                }
            }
        }
    }
}

struct Place {
    home: tempfile::TempDir,
}

struct Going {
    over: JoinHandle<anyhow::Result<()>>,
    inbox: UnboundedSender<Incoming>,
    reports: Arc<Mutex<Vec<Report>>>,
}

fn engine() -> Agy {
    let me = std::env::current_exe().unwrap();
    let args = ["--ignored", "--exact", "stand_in", "--nocapture"];
    let command = Some(std::iter::once(me.into()).chain(args.map(Into::into)).collect());
    Agy { command, ..Agy::default() }
}

fn tell(engine_ref: Option<&str>, text: &str) -> Start {
    Start::Tell { engine_ref: engine_ref.map(Into::into), news: text.into(), whole: format!("everything, {text}") }
}

impl Place {
    fn new() -> Self {
        let home = tempfile::tempdir().unwrap();
        for d in ["bin", "session", "project"] {
            std::fs::create_dir(home.path().join(d)).unwrap();
        }
        let quattro = Path::new(env!("CARGO_BIN_EXE_quattro"));
        std::fs::copy(quattro, home.path().join("bin").join(quattro.file_name().unwrap())).unwrap();
        Self { home }
    }

    fn run(&self, start: Start) -> Going {
        self.run_on(engine(), "neon", start)
    }

    fn run_on(&self, engine: Agy, model: &str, start: Start) -> Going {
        let at = |d: &str| self.home.path().join(d);
        let job = Job {
            dir: at("session"),
            cwd: at("project"),
            place: at("project"),
            work: at("work"),
            name: "test".into(),
            model: Some(model.into()),
            rules: "Be brief.".into(),
            url: "http://127.0.0.1:1".into(),
            token: "t".into(),
            bin: at("bin"),
            start,
        };
        let (tx, inbox) = unbounded_channel();
        let mut inbox = Inbox::from(inbox);
        let reports = Arc::new(Mutex::new(Vec::new()));
        let seen = reports.clone();
        let over = tokio::spawn(async move {
            let report = |r: Report| seen.lock().unwrap().push(r);
            engine.run(&job, &mut inbox, &report).await
        });
        Going { over, inbox: tx, reports }
    }

    fn lines(&self, file: &str) -> Vec<String> {
        let text = std::fs::read_to_string(self.home.path().join("project").join(file)).unwrap_or_default();
        text.lines().map(String::from).collect()
    }

    fn go(&self) {
        std::fs::write(self.home.path().join("project/go"), "").unwrap();
    }

    async fn park(&self) {
        engine().park(&self.home.path().join("session"), "").await;
    }

    /// The stand-ins that still run.
    fn running(&self) -> usize {
        let pids = self.lines("pids").iter().map(|p| sysinfo::Pid::from_u32(p.parse().unwrap())).collect::<Vec<_>>();
        let mut system = sysinfo::System::new();
        system.refresh_processes(sysinfo::ProcessesToUpdate::Some(&pids), true);
        system.processes().len()
    }
}

/// Nothing runs on after a test that failed: what is held ends with its holder.
impl Drop for Place {
    fn drop(&mut self) {
        let Ok(bin) = self.home.path().join("bin").canonicalize() else { return };
        let mut system = sysinfo::System::new();
        system.refresh_processes(sysinfo::ProcessesToUpdate::All, true);
        let ours =
            |p: &&sysinfo::Process| p.exe().and_then(|e| e.canonicalize().ok()).is_some_and(|e| e.starts_with(&bin));
        for holder in system.processes().values().filter(ours) {
            holder.kill();
        }
    }
}

impl Going {
    async fn until(&self, what: &str, f: impl Fn(&Report) -> bool) {
        until(what, || self.reports.lock().unwrap().iter().any(&f)).await;
    }

    async fn working(&self) {
        self.until("it works", |r| *r == Report::Says("Working on it".into())).await;
    }

    fn origin(&self) -> u64 {
        let reports = self.reports.lock().unwrap();
        let origin = |r: &Report| if let Report::HandedOver { origin, .. } = r { Some(*origin) } else { None };
        reports.iter().find_map(origin).unwrap()
    }

    async fn end(self) -> (Result<(), String>, Vec<Report>) {
        let over = tokio::time::timeout(Duration::from_secs(20), self.over).await.expect("the run ends").unwrap();
        (over.map_err(|e| format!("{e:#}")), std::mem::take(&mut self.reports.lock().unwrap()))
    }
}

async fn until(what: &str, f: impl Fn() -> bool) {
    for _ in 0..1000 {
        if f() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("never: {what}");
}

fn used(prompts: i64) -> Report {
    Report::Used(Tokens { input: 10 * prompts, cached: 100 * prompts, output: prompts })
}

#[tokio::test(flavor = "multi_thread")]
async fn a_large_transcript_is_replaced_between_turns_in_the_same_conversation() {
    let place = Place::new();
    assert_eq!(place.run(tell(None, "hello")).end().await.0, Ok(()));
    let log = place.home.path().join("session/held.log");
    // Stand in for a large tool result from the completed turn.
    std::fs::OpenOptions::new().append(true).open(&log).unwrap().write_all(&vec![b' '; (4 << 20) + 1]).unwrap();
    assert_eq!(place.run(tell(Some("s1"), "next")).end().await.0, Ok(()));
    assert_eq!(place.lines("pids").len(), 2);
    assert_eq!(place.lines("told"), ["s1: everything, hello", "s1: next"]);
    assert!(log.metadata().unwrap().len() < 4 << 20);
    place.park().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn one_conversation_goes_on_in_one_process() {
    let place = Place::new();
    let first = place.run(tell(None, "wait"));
    first.working().await;
    first.inbox.send(Incoming::More { wakes: vec![1], text: "wait, and this".into() }).unwrap();
    first.until("it took it", |r| *r == Report::Took(vec![1])).await;
    until("it was told", || place.lines("told").len() == 2).await;
    assert!(!first.over.is_finished(), "the first prompt's answer is not the end");
    place.go();
    let (over, reports) = first.end().await;
    assert_eq!(over, Ok(()));
    assert!(matches!(&reports[0], Report::HandedOver { engine_ref, .. } if engine_ref == "s1"));
    assert!(!reports.contains(&Report::Says("All done".into())), "its last word is not progress: {reports:?}");
    assert_eq!(reports.last(), Some(&used(2)));

    let (over, reports) = place.run(tell(Some("s1"), "may I")).end().await;
    assert_eq!((over, reports.last()), (Ok(()), Some(&used(1))));
    assert_eq!(place.run(tell(Some("s1"), "fail")).end().await.0, Err("Antigravity: no quota left".into()));
    assert_eq!(place.lines("told"), ["s1: everything, wait", "s1: wait, and this", "s1: may I", "s1: fail"]);
    assert_eq!(place.lines("answered"), ["\"yes\""]);
    assert_eq!((place.lines("pids").len(), place.running()), (1, 1));

    // at rest nothing runs, and the conversation is still there
    place.park().await;
    until("nothing runs", || place.running() == 0).await;
    let (over, reports) = place.run(tell(Some("s1"), "hello again")).end().await;
    assert_eq!(over, Ok(()));
    assert!(!reports.iter().any(|r| matches!(r, Report::Says(_))), "what it shows again is not said: {reports:?}");
    assert_eq!(place.lines("told").last().unwrap(), "s1: hello again");
    place.park().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn the_next_core_goes_on_with_a_run() {
    let place = Place::new();
    let first = place.run(tell(None, "wait"));
    first.working().await;
    let origin = first.origin();
    first.over.abort();
    let follow = || place.run(Start::Follow { engine_ref: "s1".into(), origin, sent: vec![] });

    let second = follow();
    second.working().await;
    second.inbox.send(Incoming::More { wakes: vec![1], text: "wait, and this".into() }).unwrap();
    until("it was told", || place.lines("told").len() == 2).await;
    second.over.abort();
    // it ends while nobody looks
    place.go();
    tokio::time::sleep(Duration::from_millis(300)).await;
    let (over, reports) = follow().end().await;
    assert_eq!((over, reports.contains(&used(2))), (Ok(()), true));
    // and is known to have ended well when its process is gone too
    place.park().await;
    assert_eq!(follow().end().await.0, Ok(()));
    assert_eq!(place.lines("told").len(), 2, "nothing was done twice");
    assert_eq!(place.lines("pids").len(), 1);
}

/// A core that ended between writing down that it hands the message over and doing so.
#[tokio::test(flavor = "multi_thread")]
async fn what_came_later_is_not_given_without_the_first_message() {
    let place = Place::new();
    let first = place.run(tell(None, "wait"));
    first.working().await;
    place.go();
    let (over, reports) = first.end().await;
    assert!(over.is_ok() && reports.iter().filter(|r| **r == Report::Heard).count() == 1, "{reports:?}");
    let before = place.lines("told");
    let origin = std::fs::metadata(place.home.path().join("session/held.log")).unwrap().len();
    let next = place.run(Start::Follow { engine_ref: "s1".into(), origin, sent: vec![] });
    next.inbox.send(Incoming::More { wakes: vec![2], text: "second".into() }).unwrap();
    let why = next.over.await.unwrap().unwrap_err();
    assert!(!next.reports.lock().unwrap().contains(&Report::Heard));
    let again = why.downcast_ref::<Fault>().map(|f| f.again);
    assert_eq!((again, place.lines("told")), (Some(Again::Unstarted), before), "both are told again");
    place.park().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn only_what_never_came_is_given_again() {
    let place = Place::new();
    let first = place.run(tell(None, "wait"));
    first.working().await;
    first.inbox.send(Incoming::More { wakes: vec![1], text: "wait, one".into() }).unwrap();
    until("it was told", || place.lines("told").len() == 2).await;
    let origin = first.origin();
    first.over.abort();
    let sent = |wake, text: &str| Sent { wakes: vec![wake], text: text.into() };
    let sent = vec![sent(1, "wait, one"), sent(2, "wait, two")];
    let second = place.run(Start::Follow { engine_ref: "s1".into(), origin, sent });
    // (what comes meanwhile stays behind it)
    second.inbox.send(Incoming::More { wakes: vec![3], text: "wait, three".into() }).unwrap();
    second.until("it has all", |r| *r == Report::Took(vec![3])).await;
    until("it was told all", || place.lines("told").iter().any(|l| l.contains("three"))).await;
    let told = place.lines("told");
    assert_eq!(told[..2], ["s1: everything, wait", "s1: wait, one"]);
    assert!(told[2].starts_with("s1: You may have seen this already"), "{told:?}");
    assert_eq!(told[3..], ["", "wait, two", "s1: wait, three"]);
    place.go();
    let (over, reports) = second.end().await;
    let took = reports.into_iter().filter(|r| matches!(r, Report::Took(_))).collect::<Vec<_>>();
    assert_eq!((over, took), (Ok(()), [1, 2, 3].map(|w| Report::Took(vec![w])).to_vec()));
    place.park().await;
}

/// The engine of a core that is killed: while there is a file `deaf`, it is not heard to say that the member has
/// something, and makes a file `read` then.
struct Deaf;

impl Engine for Deaf {
    fn run<'a>(
        &'a self,
        job: &'a Job,
        inbox: &'a mut Inbox,
        report: &'a (dyn Fn(Report) + Send + Sync),
    ) -> Boxed<'a, anyhow::Result<()>> {
        Box::pin(async move {
            let start = match &job.start {
                Start::Tell { engine_ref, news, whole } => {
                    Start::Tell { engine_ref: engine_ref.clone(), news: news.clone(), whole: whole.clone() }
                }
                Start::Follow { engine_ref, origin, sent } => {
                    Start::Follow { engine_ref: engine_ref.clone(), origin: *origin, sent: sent.clone() }
                }
            };
            // (the core's own `quattro` is this test, which holds nothing)
            let job = Job {
                dir: job.dir.clone(),
                cwd: job.cwd.clone(),
                place: job.place.clone(),
                work: job.work.clone(),
                name: job.name.clone(),
                model: None,
                rules: job.rules.clone(),
                url: job.url.clone(),
                token: job.token.clone(),
                bin: job.cwd.parent().unwrap().join("bin"),
                start,
            };
            let hears = |r: Report| {
                if matches!(r, Report::Took(_)) && job.cwd.join("deaf").exists() {
                    std::fs::write(job.cwd.join("read"), "").unwrap();
                } else {
                    report(r);
                }
            };
            engine().run(&job, inbox, &hears).await
        })
    }

    fn park<'a>(&'a self, dir: &'a Path, engine_ref: &'a str) -> Boxed<'a, ()> {
        Box::pin(async move { engine().park(dir, engine_ref).await })
    }
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "the process that the test below kills"]
async fn core_to_kill() {
    let Some(home) = std::env::var_os("KILLED_HOME") else { return };
    let e = Arc::new(Deaf);
    let engines = Engines { claude: e.clone(), codex: e.clone(), agy: e };
    quattro_core::core::serve(Path::new(&home), engines).await.unwrap();
}

struct Daemon(std::process::Child, quattro_core::contract::Core);

impl Daemon {
    async fn start(home: &Path) -> Self {
        let child = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "core_to_kill", "--ignored", "--nocapture"])
            .env("KILLED_HOME", home)
            .stdout(std::process::Stdio::null())
            .spawn()
            .unwrap();
        let read = || serde_json::from_slice(&std::fs::read(home.join("core.json")).ok()?).ok();
        let there = || read().filter(|c: &quattro_core::contract::Core| c.pid == child.id());
        until("the core", || there().is_some()).await;
        let core = there().unwrap();
        Self(child, core)
    }

    async fn act(&self, body: Value) -> i64 {
        let (url, token) = (format!("{}/do", self.1.url), format!("Bearer {}", self.1.token));
        let answer = tokio::task::spawn_blocking(move || {
            let agent = ureq::Agent::config_builder().proxy(None).build().new_agent();
            let mut answer = agent.post(url).header("authorization", token).send_json(body).unwrap();
            answer.body_mut().read_json::<Value>().unwrap()
        });
        answer.await.unwrap()["id"].as_i64().unwrap()
    }
}

impl Drop for Daemon {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn what_the_member_read_as_the_core_was_killed_is_not_told_twice() {
    let place = Place::new();
    let (home, project) = (place.home.path().join("home"), place.home.path().join("project"));
    std::fs::create_dir(&home).unwrap();
    let told = |what: &str| place.lines("told").iter().filter(|l| l.contains(what)).count();
    let taken = || {
        let db = rusqlite::Connection::open(home.join("quattro.db")).unwrap();
        let sql = "select count(*) from wake where comment is not null and turn = 1 and before is null";
        db.query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap()
    };
    let first = Daemon::start(&home).await;
    let id = first.act(json!({ "do": "project", "key": "p", "path": project })).await;
    let post = first.act(json!({ "do": "post", "key": "q", "project": id, "body": "wait here" })).await;
    until("it works", || told("wait here") > 0).await;
    std::fs::write(project.join("deaf"), "").unwrap();
    first.act(json!({ "do": "say", "key": "a", "post": post, "body": "wait, send the letter" })).await;
    until("it has read it", || project.join("read").exists()).await;
    assert_eq!((told("send the letter"), taken()), (1, 0), "and that is not written down");
    drop(first);
    std::fs::remove_file(project.join("deaf")).unwrap();

    let next = Daemon::start(&home).await;
    until("that it has it is written down", || taken() == 1).await;
    next.act(json!({ "do": "say", "key": "b", "post": post, "body": "wait, and a stamp" })).await;
    until("the next one is too", || taken() == 2).await;
    assert_eq!((told("send the letter"), told("and a stamp")), (1, 1), "{:?}", place.lines("told"));
}

#[tokio::test(flavor = "multi_thread")]
async fn without_the_network_the_conversation_waits() {
    let again = |over: Result<(), anyhow::Error>| over.unwrap_err().downcast::<Fault>().unwrap().again;
    let place = Place::new();
    assert_eq!(place.run(tell(None, "hello")).end().await.0, Ok(()));
    // it says so and calls it a good end; its process is not kept
    assert_eq!(again(place.run(tell(Some("s1"), "offline")).over.await.unwrap()), Again::Away);
    assert_eq!(place.running(), 0);
    // a conversation that cannot be opened now is not replaced
    let project = place.home.path().join("project");
    let known = std::fs::read_to_string(project.join("sessions")).unwrap();
    std::fs::write(project.join("sessions"), "").unwrap();
    std::fs::write(project.join("broken"), "dial tcp 172.217.117.4:443: i/o timeout").unwrap();
    assert_eq!(again(place.run(tell(Some("s1"), "still offline")).over.await.unwrap()), Again::Away);
    std::fs::write(project.join("broken"), "the file is damaged").unwrap();
    assert_eq!(again(place.run(tell(Some("s1"), "damaged")).over.await.unwrap()), Again::Once);
    assert_eq!(place.lines("told").len(), 2);
    std::fs::write(project.join("sessions"), known).unwrap();
    assert_eq!(place.run(tell(Some("s1"), "back")).end().await.0, Ok(()));
    assert_eq!(place.lines("told").last().unwrap(), "s1: back");
    place.park().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_run_that_hangs_waits_for_the_service() {
    let place = Place::new();
    let short = Duration::from_millis(400);
    let long = Duration::from_secs(60);
    let run = |patience, text| place.run_on(Agy { patience, ..engine() }, "neon", tell(None, text));
    for (patience, text) in
        [(Patience { broken: short, first: long }, "no models"), (Patience { broken: long, first: short }, "silent")]
    {
        let over = tokio::time::timeout(Duration::from_secs(20), run(patience, text).over).await.expect(text);
        assert_eq!(over.unwrap().unwrap_err().downcast::<Fault>().unwrap().again, Again::Away, "{text}");
        until("its process is gone", || place.running() == 0).await;
    }
    // one at work may be silent
    let working = run(Patience { broken: short, first: short }, "wait");
    working.working().await;
    tokio::time::sleep(3 * short).await;
    assert!(!working.over.is_finished());
    place.go();
    assert_eq!(working.end().await.0, Ok(()));
    place.park().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_run_is_stopped_or_breaks_off() {
    let place = Place::new();
    let first = place.run(tell(None, "wait"));
    first.working().await;
    first.inbox.send(Incoming::Stop).unwrap();
    assert_eq!(first.end().await.0, Ok(()));

    // its process goes away
    let second = place.run(tell(Some("s1"), "wait"));
    second.working().await;
    let origin = second.origin();
    place.park().await;
    assert!(second.end().await.0.unwrap_err().starts_with("Antigravity ended before it was done"));
    let gone = place.run(Start::Follow { engine_ref: "s1".into(), origin, sent: vec![] });
    assert!(gone.end().await.0.is_err());

    // a run nobody followed to its end does not mix with the next one
    let third = place.run(tell(Some("s1"), "wait"));
    third.working().await;
    third.over.abort();
    assert_eq!(place.run(tell(Some("s1"), "go on")).end().await.0, Ok(()));
    assert_eq!(place.running(), 1);

    // a lost conversation is told everything
    place.park().await;
    std::fs::remove_file(place.home.path().join("project/sessions")).unwrap();
    assert_eq!(place.run(tell(Some("s1"), "still there?")).end().await.0, Ok(()));
    assert_eq!(place.lines("told").last().unwrap(), "s1: everything, still there?");
    place.park().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn one_that_is_stopped_while_it_starts_never_hears_its_message() {
    let place = Place::new();
    let slow = place.home.path().join("project/slow");
    for engine_ref in [None, Some("s1")] {
        std::fs::write(&slow, "").unwrap();
        let (pids, told) = (place.lines("pids").len(), place.lines("told").len());
        let run = place.run(tell(engine_ref, "work"));
        until("its process is there", || place.lines("pids").len() > pids).await;
        run.inbox.send(Incoming::More { wakes: vec![1], text: "more".into() }).unwrap();
        run.inbox.send(Incoming::Stop).unwrap();
        let asked = std::time::Instant::now();
        run.until("it is over", |r| *r == Report::Stopped).await;
        assert!(asked.elapsed() < Duration::from_secs(5), "{:?}", asked.elapsed());
        assert_eq!(run.end().await, (Ok(()), vec![Report::Stopped]));
        until("nothing runs", || place.running() == 0).await;
        assert_eq!(place.lines("told").len(), told);
        std::fs::remove_file(&slow).unwrap();
        assert_eq!(place.run(tell(engine_ref, "again")).end().await.0, Ok(()));
        place.park().await;
    }
    // before its holder can be called
    let run = place.run(tell(Some("s1"), "work"));
    run.inbox.send(Incoming::Stop).unwrap();
    assert_eq!(run.end().await, (Ok(()), vec![Report::Stopped]));
    assert_eq!(place.lines("told"), ["s1: everything, again", "s1: again"]);
    until("nothing runs", || place.running() == 0).await;
}

/// Takes half a minute and a little of the quota: after a change to the engine, and before a release.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "real Antigravity"]
async fn the_real_one_is_stopped_and_goes_on() {
    let info = agy::info().await;
    assert!(info.missing.is_none() && info.models.iter().any(|m| m == "gemini-4-neon-low"), "{info:?}");
    let place = Place::new();
    let run = |start: Start| place.run_on(Agy::default(), "gemini-4-neon-low", start);
    let node =
        "const fs=require('fs');fs.writeFileSync('started','');setTimeout(()=>fs.writeFileSync('ended',''),20000)";
    std::fs::write(place.home.path().join("project/slow.js"), node).unwrap();
    let there = |file: &str| place.home.path().join("project").join(file).exists();

    let first = run(tell(None, "The word is KIWI. Run `node slow.js` and wait until it ends."));
    until("it runs the command", || there("started")).await;
    first.inbox.send(Incoming::Stop).unwrap();
    let engine_ref =
        |r: &Report| if let Report::HandedOver { engine_ref, .. } = r { Some(engine_ref.clone()) } else { None };
    let (over, reports) = first.end().await;
    assert_eq!(over, Ok(()));
    let session = reports.iter().find_map(engine_ref).unwrap();

    place.park().await;
    let (over, reports) =
        run(tell(Some(&session), "Write the word I told you, and nothing else, to the file word.txt.")).end().await;
    assert_eq!(over, Ok(()));
    // (in a file: whether it says it on the way or as its last word is up to the model)
    assert!(place.lines("word.txt").iter().any(|l| l.contains("KIWI")), "{reports:?}");
    assert!(reports.iter().any(|r| matches!(r, Report::Used(t) if t.output > 0)));
    place.park().await;
    tokio::time::sleep(Duration::from_secs(12)).await;
    assert!(!there("ended"), "the command it was stopped in went on");
}
