//! Crash a separate core process at known points in a fake engine's delivery.
use std::io::Write;
use std::path::Path;
use std::process::{Child, Command};
use std::sync::Arc;
use std::time::{Duration, Instant};

use quattro_core::contract::Core;
use quattro_core::engine::{Boxed, Engine, Engines, Inbox, Incoming, Job, Report, Start};
use rusqlite::Connection;
use serde_json::{Value, json};
use std::fs;

struct Member;

impl Engine for Member {
    fn run<'a>(
        &'a self,
        job: &'a Job,
        inbox: &'a mut Inbox,
        report: &'a (dyn Fn(Report) + Send + Sync),
    ) -> Boxed<'a, anyhow::Result<()>> {
        Box::pin(async move {
            let mut log = fs::OpenOptions::new().append(true).create(true).open(job.cwd.join("deliveries"))?;
            match &job.start {
                Start::Tell { whole, .. } => {
                    writeln!(log, "starting {}", std::process::id())?;
                    if job.cwd.join("delay-start").exists() {
                        inbox.stopped().await;
                        return Ok(());
                    }
                    assert!(whole.contains("count the boxes"));
                    report(Report::HandedOver { engine_ref: "boxes".into(), origin: 42 });
                }
                Start::Follow { engine_ref, origin, .. } => {
                    assert_eq!((&**engine_ref, *origin), ("boxes", 42));
                    writeln!(log, "following {}", std::process::id())?;
                }
            }
            fs::write(job.cwd.join("member"), &job.token)?;
            while let Some(message) = inbox.recv().await {
                match message {
                    Incoming::More { wakes, text } => {
                        if job.cwd.join("delay-receipt").exists() {
                            inbox.stopped().await;
                            return Ok(());
                        }
                        writeln!(log, "{}", json!(text))?;
                        report(Report::Took(wakes));
                    }
                    Incoming::Stop => break,
                    Incoming::Hook(_) => {}
                }
            }
            Ok(())
        })
    }

    fn park<'a>(&'a self, _: &'a Path, _: &'a str) -> Boxed<'a, ()> {
        Box::pin(async {})
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "child process of the interruption tests"]
async fn fake_core() {
    let member = Arc::new(Member);
    let engines = Engines { claude: member.clone(), codex: member.clone(), agy: member };
    quattro_core::core::serve(Path::new("."), engines).await.unwrap();
}

fn until(what: &str, mut condition: impl FnMut() -> bool) {
    let start = Instant::now();
    while !condition() {
        assert!(start.elapsed() < Duration::from_secs(8), "{what}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

struct Daemon(Child);

impl Drop for Daemon {
    fn drop(&mut self) {
        let _ = self.0.kill();
        self.0.wait().unwrap();
    }
}

fn start(home: &Path) -> (Daemon, Core) {
    let child = Command::new(std::env::current_exe().unwrap())
        .current_dir(home)
        .args(["--exact", "fake_core", "--ignored", "--nocapture"])
        .spawn()
        .unwrap();
    let daemon = Daemon(child);
    let file = || fs::read(home.join("core.json")).ok().and_then(|v| serde_json::from_slice::<Core>(&v).ok());
    until("new core starts", || file().is_some_and(|c| c.pid == daemon.0.id()));
    (daemon, file().unwrap())
}

fn act(core: &Core, token: &str, body: Value) -> i64 {
    let agent =
        ureq::Agent::config_builder().proxy(None).timeout_global(Some(Duration::from_secs(5))).build().new_agent();
    let answer: Value = agent
        .post(format!("{}/do", core.url))
        .header("authorization", format!("Bearer {token}"))
        .send_json(body)
        .unwrap()
        .body_mut()
        .read_json()
        .unwrap();
    answer["id"].as_i64().unwrap()
}

fn post(core: &Core, home: &Path) -> i64 {
    let project = act(core, &core.token, json!({"do":"project","key":"project","path":home}));
    act(core, &core.token, json!({"do":"post","key":"post","project":project,"body":"count the boxes"}))
}

fn number(home: &Path, sql: &str) -> i64 {
    Connection::open(home.join("quattro.db")).unwrap().query_row(sql, [], |r| r.get(0)).unwrap()
}

fn deliveries(home: &Path) -> String {
    fs::read_to_string(home.join("deliveries")).unwrap_or_default()
}

#[test]
fn repeated_core_crashes_before_handoff_do_not_use_up_the_members_tries() {
    let temp = tempfile::tempdir().unwrap();
    let home = temp.path();
    fs::write(home.join("delay-start"), "").unwrap();
    for attempt in 0..2 {
        let (daemon, core) = start(home);
        if attempt == 0 {
            post(&core, home);
        }
        until("engine reached startup", || deliveries(home).contains(&format!("starting {}", core.pid)));
        drop(daemon);
    }
    fs::remove_file(home.join("delay-start")).unwrap();
    let (_daemon, _) = start(home);
    until("member starts the interrupted work", || home.join("member").exists());
    assert_eq!(number(home, "select count(*) from turn where origin is not null"), 1);
    assert_eq!(number(home, "select turns from post"), 1);
}

#[test]
fn replies_follow_received_comments_across_a_crash_and_an_immediate_resume() {
    let temp = tempfile::tempdir().unwrap();
    let home = temp.path();
    let (first, core) = start(home);
    let post = post(&core, home);
    until("member started", || home.join("member").exists());
    let say = |core: &Core, key: &str| act(core, &core.token, json!({"do":"say","key":key,"post":post,"body":key}));
    let messages = ["box-alpha", "box-beta", "box-gamma"];
    let ids = messages.map(|m| say(&core, m));
    assert_eq!(say(&core, messages[1]), ids[1]);
    until("all three received", || {
        number(home, "select count(*) from wake where comment is not null and turn is not null and before is null") == 3
    });
    drop(first);
    let (_second, core) = start(home);
    until("same turn followed", || deliveries(home).contains(&format!("following {}", core.pid)));
    let log = deliveries(home);
    for m in messages {
        assert_eq!(log.matches(m).count(), 1, "{log}");
    }
    fs::write(home.join("delay-receipt"), "").unwrap();
    let pending = say(&core, "box-delta");
    until("fourth comment is still on the way", || {
        number(home, "select count(*) from wake where before is not null") == 1
    });
    let member = fs::read_to_string(home.join("member")).unwrap();
    let reply = act(&core, &member, json!({"do":"say","key":"reply","post":post,"body":"the third box is packed"}));
    let parent = number(home, &format!("select parent from comment where id = {reply}"));
    act(&core, &core.token, json!({"do":"stop","key":"stop","post":post}));
    fs::remove_file(home.join("delay-receipt")).unwrap();
    act(&core, &core.token, json!({"do":"resume","key":"resume","post":post}));
    until("next turn has the outstanding comment", || {
        number(
            home,
            &format!(
                "select count(*) from wake join turn on turn.id = wake.turn where wake.comment = {pending} and turn.id > 1 and turn.origin = 42 and turn.ended_at is null"
            ),
        ) == 1
    });
    assert_eq!(number(home, "select count(*) from turn"), 2);
    assert_eq!(parent, ids[2], "reply belongs to the last comment the engine received");
}
