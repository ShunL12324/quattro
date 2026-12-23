//! Run explicitly after a protocol change, against the installed Codex and a disposable forum.
//! The database and command markers, rather than the model's recap, tell what happened.

use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use anyhow::{Context, Result, ensure};
use quattro_core::contract::{Core, Engine, EngineInfo};
use quattro_core::store::Store;
use serde_json::{Value, json};

struct Process(Child);
impl Drop for Process {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn until<T>(what: &str, check: impl Fn() -> Option<T>) -> Result<T> {
    let start = Instant::now();
    loop {
        if let Some(value) = check() {
            return Ok(value);
        }
        ensure!(start.elapsed() < Duration::from_secs(180), "did not see {what}");
        std::thread::sleep(Duration::from_millis(140));
    }
}

fn start(home: &Path, exe: &Path) -> Result<(Process, Core)> {
    let process = Process(Command::new(exe).arg("core").env("QUATTRO_FORUM_HOME", home).stdin(Stdio::null()).spawn()?);
    let descriptor = until("the core", || {
        let core: Core = serde_json::from_slice(&std::fs::read(home.join("core.json")).ok()?).ok()?;
        (core.pid == process.0.id()).then_some(core)
    })?;
    Ok((process, descriptor))
}

fn action(core: &Core, token: &str, value: Value) -> Result<i64> {
    let mut reply =
        ureq::post(format!("{}/do", core.url)).header("authorization", format!("Bearer {token}")).send_json(value)?;
    reply.body_mut().read_json::<Value>()?["id"].as_i64().context("action returned no id")
}

#[test]
#[ignore = "real Codex: starts a member, kills and replaces the core, steers and interrupts"]
fn a_codex_member_outlives_the_core() -> Result<()> {
    let home = tempfile::tempdir()?;
    let binary = Path::new(env!("CARGO_BIN_EXE_quattro"));
    let exe = home.path().join(binary.file_name().context("no executable name")?);
    std::fs::copy(binary, &exe)?;
    let project = home.path().join("project");
    std::fs::create_dir(&project)?;
    std::fs::write(
        project.join("first.cjs"),
        "const fs=require('node:fs'); fs.appendFileSync('started','once\\n'); setTimeout(()=>console.log('ready'),25000);",
    )?;
    std::fs::write(
        project.join("second.cjs"),
        "const fs=require('node:fs'); fs.writeFileSync('second',String(process.pid)); setTimeout(()=>fs.writeFileSync('expired','x'),60000);",
    )?;

    let db = home.path().join("quattro.db");
    let store = Store::open(&db)?;
    let (post, moderator, project_id) = store.write(|tx| -> rusqlite::Result<_> {
        let project = tx.add_project("Codex check", project.to_str().unwrap(), &[])?;
        let (post, moderator) =
            tx.add_post("p", project, ("Run the two test commands", "Protocol smoke test."), None, None)?;
        let session = tx.session_in(post, moderator)?;
        Ok((post, tx.session(session)?.unwrap().token, project))
    })?;
    let conn = rusqlite::Connection::open(&db)?;
    let (first, core) = start(home.path(), &exe)?;
    let engines: Vec<EngineInfo> = ureq::get(format!("{}/engines", core.url))
        .header("authorization", format!("Bearer {}", core.token))
        .call()?
        .body_mut()
        .read_json()?;
    for e in &engines {
        eprintln!("{:?}: {:?}, {} models", e.engine, e.missing, e.models.len());
    }
    ensure!(
        engines.iter().any(|e| e.engine == Engine::Codex && e.missing.is_none() && !e.models.is_empty()),
        "Codex unavailable"
    );
    let owner = action(
        &core,
        &core.token,
        json!({
            "key":"member", "do":"member", "project":project_id, "member":null, "name":"tester",
            "role":"Run exactly the requested commands", "engine":"codex", "model":null
        }),
    )?;
    let instruction = "Do not edit files or use a branch. Run exactly these commands in this project in sequence: quattro say BEGIN, then node first.cjs. Run the node program only once. Wait for it to finish. Read any further instructions before marking the piece done.";
    let work = action(
        &core,
        &moderator,
        json!({"key":"work","do":"start","post":post,"title":"Two commands",
        "body":instruction,"owner":"tester","helpers":[],"after":[]}),
    )?;
    let session: i64 = conn.query_row("select id from session where member=?1", [owner], |r| r.get(0))?;
    // Explicitly stop the detached holder too if an assertion or command fails.
    let session_dir = home.path().join("sessions").join(session.to_string());
    let run = (|| -> Result<()> {
        until("the first command", || project.join("started").exists().then_some(()))?;
        eprintln!("first command started, killing core {}", core.pid);
        drop(first);
        let (_second, core) = start(home.path(), &exe)?;
        let steer =
            "After first.cjs, run quattro say KIWI, then node second.cjs and wait. Do not start first.cjs again.";
        action(
            &core,
            &core.token,
            json!({"key":"more","do":"say","post":post,"parent":work,"body":format!("@tester {steer}")}),
        )?;
        until("the command requested while working", || project.join("second").exists().then_some(()))?;
        action(&core, &core.token, json!({"do":"stop","key":"stop","post":post,"work":null}))?;
        until("the interrupted turn to end", || {
            conn.query_row("select ended_at from turn where session=?1 order by id desc limit 1", [session], |r| {
                r.get::<_, Option<i64>>(0)
            })
            .ok()
            .flatten()
        })?;
        let turns: (i64, i64, i64, i64) = conn.query_row(
            "select count(*),count(error),sum(input),sum(output) from turn where session=?1",
            [session],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )?;
        ensure!(turns.0 == 1 && turns.1 == 0 && turns.2 + turns.3 > 0, "turns, errors, input, output = {turns:?}");
        for marker in ["BEGIN", "KIWI"] {
            let count: i64 = conn.query_row(
                "select count(*) from comment where author=?1 and trim(body)=?2",
                rusqlite::params![owner, marker],
                |r| r.get(0),
            )?;
            ensure!(count == 1, "{marker} posted {count} times");
        }
        ensure!(std::fs::read_to_string(project.join("started"))?.lines().count() == 1, "repeated command");
        let pid = sysinfo::Pid::from_u32(std::fs::read_to_string(project.join("second"))?.parse()?);
        until("the interrupted command to exit", || {
            let mut sys = sysinfo::System::new();
            sys.refresh_processes(sysinfo::ProcessesToUpdate::Some(&[pid]), true);
            sys.process(pid).is_none().then_some(())
        })?;
        ensure!(!project.join("expired").exists(), "command ran to its end");
        eprintln!(
            "one turn, zero errors, tokens {}/{}; both comments and the first command occurred once",
            turns.2, turns.3
        );
        Ok(())
    })();
    stop_holder(session_dir);
    run
}

fn stop_holder(dir: PathBuf) {
    let rt = tokio::runtime::Runtime::new().unwrap();
    rt.block_on(async {
        if let Some(h) = quattro_core::engine::hold::Held::find(&dir).await {
            h.end(&dir).await;
        }
    });
}
