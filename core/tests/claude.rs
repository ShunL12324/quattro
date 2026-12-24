//! A whole core is killed while it starts a Claude member's first run, and the next one goes on. `claude` is a
//! stand-in that keeps what Claude Code keeps on disk.

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Arc;
use std::time::{Duration, Instant};

use quattro_core::contract::Core;
use quattro_core::engine::claude::Claude;
use quattro_core::engine::{Engines, agy, codex};
use rusqlite::Connection;
use serde_json::{Value, json};

/// Not a test: this program run again as `claude`. `--bg` stays at a moment while there is a file with its name,
/// and starts a session that works for good, in the process of the test.
#[test]
#[ignore = "the stand-in, started by the core"]
fn stand_in() {
    let Some(config) = std::env::var_os("CLAUDE_CONFIG_DIR").map(PathBuf::from) else { return };
    let args: Vec<String> = std::env::args().collect();
    let Some(bg) = args.iter().position(|a| a == "--bg") else { return };
    let stay = |moment: &str| {
        while config.join(moment).exists() {
            std::thread::sleep(Duration::from_millis(20));
        }
    };
    let mut started = fs::File::options().create(true).append(true).open(config.join("started")).unwrap();
    writeln!(started, "{}", std::process::id()).unwrap();
    stay("before its job");
    let n = fs::read_to_string(config.join("started")).unwrap().lines().count();
    let (short, session) = (format!("0000000{n}"), format!("0000000{n}-aaaa"));
    let end = args.iter().rposition(|a| a == "--").unwrap();
    let put = |file: &str, v: Value| {
        let file = config.join(file);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, format!("{v}\n")).unwrap();
    };
    let now = jiff::Timestamp::now().to_string();
    let job = json!({ "sessionId": session, "state": "working", "createdAt": now, "respawnFlags": args[bg + 1..end] });
    put(&format!("jobs/{short}/state.json"), job);
    stay("before it is up");
    put(&format!("projects/p/{session}.jsonl"), json!({ "type": "user", "message": { "content": args[end + 1] } }));
    let test: u32 = std::env::var("TEST").unwrap().parse().unwrap();
    put(&format!("sessions/{n}.json"), json!({ "sessionId": session, "pid": test, "status": "busy" }));
    println!("backgrounded · {short} · name");
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "the process that the test below kills"]
async fn core_to_kill() {
    let Some(home) = std::env::var_os("KILLED_HOME") else { return };
    let me = std::env::current_exe().unwrap();
    // (what comes after `--` is a name of a test to it, and only one is there)
    let args = ["--ignored", "--exact", "--nocapture", "stand_in", "--"];
    let command = Some(std::iter::once(me.into()).chain(args.map(Into::into)).collect());
    let engines = Engines {
        claude: Arc::new(Claude { command }),
        codex: Arc::new(codex::Codex::default()),
        agy: Arc::new(agy::Agy::default()),
    };
    quattro_core::core::serve(Path::new(&home), engines).await.unwrap();
}

fn until(what: &str, mut there: impl FnMut() -> bool) {
    let since = Instant::now();
    while !there() {
        assert!(since.elapsed() < Duration::from_secs(30), "it never came: {what}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

struct Daemon(Child, Core);

impl Daemon {
    fn start(place: &Path) -> Self {
        let home = place.join("home");
        let child = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "core_to_kill", "--ignored", "--nocapture"])
            .env("KILLED_HOME", &home)
            .env("CLAUDE_CONFIG_DIR", place.join("claude"))
            .env("TEST", std::process::id().to_string())
            .stdout(Stdio::null())
            .spawn()
            .unwrap();
        let core = || serde_json::from_slice::<Core>(&fs::read(home.join("core.json")).ok()?).ok();
        until("the core", || core().is_some_and(|c| c.pid == child.id()));
        Self(child, core().unwrap())
    }

    fn act(&self, body: Value) -> i64 {
        let agent = ureq::Agent::config_builder().proxy(None).build().new_agent();
        let to = agent.post(format!("{}/do", self.1.url)).header("authorization", format!("Bearer {}", self.1.token));
        to.send_json(body).unwrap().body_mut().read_json::<Value>().unwrap()["id"].as_i64().unwrap()
    }
}

impl Drop for Daemon {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

/// A core killed as `claude --bg` is at this moment. `with_it`: that command is, too.
fn killed(moment: &str, with_it: bool) -> Vec<String> {
    let temp = tempfile::tempdir().unwrap();
    let place = temp.path();
    let config = place.join("claude");
    for dir in ["home", "claude", "project"] {
        fs::create_dir(place.join(dir)).unwrap();
    }
    fs::write(config.join(moment), "").unwrap();
    let started = || -> Vec<String> {
        fs::read_to_string(config.join("started")).unwrap_or_default().lines().map(String::from).collect()
    };
    let first = Daemon::start(place);
    let project = first.act(json!({ "do": "project", "key": "p", "path": place.join("project") }));
    first.act(json!({ "do": "post", "key": "q", "project": project, "body": "send the letter" }));
    let has_job = || config.join("jobs/00000001/state.json").exists();
    until("it is starting", || started().len() == 1 && (moment == "before its job" || has_job()));
    drop(first);
    if with_it {
        let pid = sysinfo::Pid::from_u32(started()[0].parse().unwrap());
        let mut system = sysinfo::System::new();
        system.refresh_processes(sysinfo::ProcessesToUpdate::Some(&[pid]), true);
        assert!(system.process(pid).unwrap().kill());
    }
    let _next = Daemon::start(place);
    if !with_it {
        // long enough for a second one, if it would start
        std::thread::sleep(Duration::from_secs(3));
        assert_eq!(started().len(), 1, "another one was started beside it");
    }
    fs::remove_file(config.join(moment)).unwrap();
    let db = Connection::open(place.join("home/quattro.db")).unwrap();
    let sql = "select s.engine_ref from turn t join session s on s.id = t.session
        where t.ended_at is null and t.origin = 0 and s.told <> ''";
    let mut follows = db.prepare(sql).unwrap();
    let mut follows = || follows.query_map([], |r| r.get(0)).unwrap().map(Result::unwrap).collect::<Vec<String>>();
    until("a run is followed", || !follows().is_empty());
    let turns: i64 = db.query_row("select turns from post", [], |r| r.get(0)).unwrap();
    assert_eq!((turns, follows().len()), (1, 1));
    let jobs = fs::read_dir(config.join("jobs")).unwrap().count();
    assert_eq!(jobs, 1, "one works on it");
    follows()
}

#[test]
fn one_that_was_starting_as_the_core_was_killed_is_found_and_no_other_starts() {
    assert_eq!(killed("before its job", false), ["00000001-aaaa"]);
}

#[test]
fn one_that_was_about_to_come_up_is_found_too() {
    assert_eq!(killed("before it is up", false), ["00000001-aaaa"]);
}

#[test]
fn one_that_never_began_is_started_anew() {
    assert_eq!(killed("before its job", true), ["00000002-aaaa"]);
}
