//! A whole core on its own data folder, over HTTP, with an engine that follows a script and uses the
//! real `quattro` command as a member does.

use std::path::Path;
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use futures_util::{SinkExt, StreamExt};
use quattro_core::contract::*;
use quattro_core::core::serve;
use quattro_core::engine::fault::Fault;
use quattro_core::engine::{Boxed, Engine, Engines, Inbox, Incoming, Job, Report, Start};
use serde_json::{Value, json};
use tokio::io::AsyncWriteExt;
use tokio_tungstenite::tungstenite::Message;

/// Does what the post's text says; keeps what it was given.
#[derive(Default)]
struct Script {
    given: Mutex<Vec<String>>,
}

/// `quattro ARGS` as the job's member.
async fn quattro(job: &Job, args: &[&str], stdin: &str) -> String {
    let mut child = tokio::process::Command::new(env!("CARGO_BIN_EXE_quattro"))
        .args(args)
        .env("QUATTRO_FORUM_URL", &job.url)
        .env("QUATTRO_FORUM_SESSION", &job.token)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child.stdin.take().unwrap().write_all(stdin.as_bytes()).await.unwrap();
    let out = child.wait_with_output().await.unwrap();
    format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr))
}

/// What Claude Code posts to the core, and the answer.
async fn hook(job: &Job, event: Value) -> String {
    let (url, token) = (format!("{}/hook", job.url), format!("Bearer {}", job.token));
    let sent = move || {
        let mut answer = ureq::post(url).header("authorization", token).send_json(event).unwrap();
        answer.body_mut().read_to_string().unwrap()
    };
    tokio::task::spawn_blocking(sent).await.unwrap()
}

impl Script {
    async fn play(
        &self,
        job: &Job,
        inbox: &mut Inbox,
        report: &(dyn Fn(Report) + Send + std::marker::Sync),
    ) -> anyhow::Result<()> {
        let text = match &job.start {
            Start::Follow { engine_ref, origin, .. } => format!("follow {engine_ref} from {origin}"),
            Start::Tell { engine_ref: Some(r), news, .. } => format!("{r}: {news}"),
            Start::Tell { engine_ref: None, whole, .. } => whole.clone(),
        };
        self.given.lock().unwrap().push(text.clone());
        if text.contains("slow start") && !job.cwd.join("quick").exists() {
            inbox.stopped().await;
            report(Report::Stopped);
            while !job.cwd.join("quick").exists() {
                let answer = hook(job, json!({ "hook_event_name": "UserPromptSubmit", "session_id": "talk" })).await;
                assert!(answer.contains("block"), "{answer}");
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
            report(Report::HandedOver { engine_ref: "never".into(), origin: 1 });
            self.given.lock().unwrap().push("cleaned up".into());
            return Ok(());
        }
        // (each session has a conversation of its own)
        let talk = if job.rules.contains("You work on one post") { job.token.clone() } else { "talk".into() };
        report(Report::HandedOver { engine_ref: talk, origin: 42 });
        report(Report::Says("looking".into()));
        report(Report::Used(Tokens { input: 10, cached: 200, output: 3 }));
        if text.contains("attach the sample") {
            let sample = job.cwd.join("样本 [1]+#.png");
            std::fs::write(&sample, b"sample bytes")?;
            assert!(quattro(job, &["say", "```rust\nunclosed"], "").await.starts_with("said"));
            let sent = quattro(job, &["say", "--attach", sample.to_str().unwrap()], "").await;
            assert!(sent.starts_with("said (comment "), "{sent}");
            let read = quattro(job, &["read"], "").await;
            let (_, file) = read.lines().find(|l| l.starts_with("File ")).unwrap().split_once(": ").unwrap();
            assert_eq!(std::fs::read(file)?, b"sample bytes");
            assert!(quattro(job, &["find", "the", "sample"], "").await.contains("#1:"));
            let (url, token) = (job.url.clone(), job.token.clone());
            let status = tokio::task::spawn_blocking(move || {
                let agent = ureq::Agent::config_builder().proxy(None).http_status_as_error(false).build().new_agent();
                agent
                    .get(format!("{url}/find?project=2&q=sample"))
                    .header("authorization", format!("Bearer {token}"))
                    .call()
                    .unwrap()
                    .status()
            })
            .await?;
            assert_eq!(status.as_u16(), 403);
            assert_eq!(quattro(job, &["solve", "Attached", "--todo", "Check the sample"], "").await, "solved\n");
            return Ok(());
        }
        if text.contains("in pieces")
            || job.rules.contains("You work on one post")
            || text.contains("piece ")
            || text.contains("drop ")
        {
            return self.split(job, inbox, &text).await;
        }
        if text.contains("fork") {
            return self.fork(job, &text).await;
        }
        if text.contains("service") {
            if !job.cwd.join("there").exists() {
                return Err(anyhow::Error::from(Fault::away("API Error: Connection refused")).context("asking"));
            }
            assert_eq!(quattro(job, &["solve", "It is back"], "").await, "solved\n");
            return Ok(());
        }
        if text.contains("last command") {
            return self.last_command(job, inbox).await;
        }
        if text.contains("break") {
            quattro(job, &["read"], "").await;
            anyhow::bail!("the engine broke\nwith details");
        }
        if text.contains("wait") || text.contains("hears") || text.contains("takes") {
            loop {
                match inbox.recv().await {
                    Some(Incoming::More { wakes, text: more }) => {
                        self.given.lock().unwrap().push(format!("on the way: {more}"));
                        if !text.contains("hears") {
                            report(Report::Took(wakes));
                        }
                        break;
                    }
                    Some(Incoming::Stop) => return Ok(()),
                    _ => {}
                }
            }
        }
        if text.contains("hang") {
            std::future::pending::<()>().await;
        }
        assert_eq!(quattro(job, &["title", "Length", "--section", "Question"], "").await, "named\n");
        assert!(quattro(job, &["say", "-"], "最多 **8000** 字\n\n- one").await.starts_with("said (comment "));
        assert!(quattro(job, &["read"], "").await.contains("最多 **8000** 字"));
        if text.starts_with("follow ") && job.cwd.join("ends").exists() {
            return Ok(());
        }
        assert_eq!(quattro(job, &["solve", "8000 characters"], "").await, "solved\n");
        Ok(())
    }
}

impl Script {
    /// Which commands the run ends with: said in what it is given.
    async fn last_command(&self, job: &Job, inbox: &mut Inbox) -> anyhow::Result<()> {
        let told = async |command: &str| {
            let event =
                json!({ "hook_event_name": "PostToolUse", "tool_name": "Bash", "tool_input": { "command": command } });
            hook(job, event).await
        };
        let after = async |command: &str| told(command).await.contains("\"continue\":false");
        quattro(job, &["title", "Last"], "").await;
        assert!(!after("quattro title Last").await);
        // refused, with what was written meanwhile
        while !matches!(inbox.recv().await, Some(Incoming::More { .. })) {}
        assert!(quattro(job, &["solve", "One"], "").await.contains("not solved yet"));
        assert!(!after("quattro solve One").await);
        // written after it was solved, and not heard
        assert_eq!(quattro(job, &["solve", "One"], "").await, "solved\n");
        self.given.lock().unwrap().push("solved once".into());
        while !matches!(inbox.recv().await, Some(Incoming::More { .. })) {}
        assert!(!after("quattro solve One").await);
        assert!(quattro(job, &["solve", "Two"], "").await.contains("not solved yet"));
        assert_eq!(quattro(job, &["solve", "Two"], "").await, "solved\n");
        assert!(!after("ls").await);
        assert!(after("quattro solve Two").await);
        assert!(!after("quattro solve Two").await, "said once");
        // the step for the boss got lost: said, and named with the same once more
        assert_eq!(quattro(job, &["solve", "Three"], "").await, "solved\n");
        assert!(told("quattro solve Three\n--todo Look").await.contains("without a step for the boss"));
        assert_eq!(quattro(job, &["solve", "Three", "--todo", "Look"], "").await, "solved\n");
        assert!(after("quattro solve Three --todo Look").await);
        self.given.lock().unwrap().push("over".into());
        Ok(())
    }

    /// The moderator gives kai and rex a piece each and mia one after both, and solves the post after that; whoever
    /// is told to `hold` does so until it is stopped, or its core is.
    async fn split(&self, job: &Job, inbox: &mut Inbox, text: &str) -> anyhow::Result<()> {
        if job.rules.contains("You work on one post") {
            if text.contains("hold") || text.starts_with("follow ") {
                while !matches!(inbox.recv().await, Some(Incoming::Stop) | None) {}
                return Ok(());
            }
            let folder = quattro(job, &["branch"], "").await;
            let folder = Path::new(folder.trim());
            std::fs::write(folder.join(format!("{}.txt", text.len())), text)?;
            git(folder, &["add", "-A"]);
            git(folder, &["-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "work"]);
            assert_eq!(quattro(job, &["done", "It works"], "").await, "done\n");
            return Ok(());
        }
        if text.contains("in pieces") {
            let hold = if text.contains("hold") { "hold" } else { "go" };
            for name in ["kai", "rex", "mia"] {
                assert_eq!(quattro(job, &["hire", name, "helps"], "").await, format!("{name} is here\n"));
            }
            let one = quattro(job, &["start", "One", "--to", "kai", "-"], hold).await;
            let two = quattro(job, &["start", "Two", "--to", "@rex", "-"], hold).await;
            let after = format!("{},{}", number(&one), number(&two));
            quattro(job, &["start", "Three", "--to", "mia", "--with", "kai", "--after", &after, "-"], "go").await;
            return Ok(());
        }
        if text.contains("said that piece ") {
            assert!(text.contains("All pieces are done.") && text.contains("together on post-1/all"), "{text}");
            quattro(job, &["solve", "All there"], "").await;
        } else if text.contains("drop") {
            for piece in text.split("drop ").nth(1).unwrap().split_whitespace() {
                assert_eq!(quattro(job, &["drop", piece, "Not needed"], "").await, "dropped\n");
            }
        }
        Ok(())
    }
}

impl Script {
    /// The first moderator splits something off and asks; the second finds that its post is the first one's.
    async fn fork(&self, job: &Job, text: &str) -> anyhow::Result<()> {
        if text.contains("# Where it came from: post #2") {
            assert!(text.contains("- #1 fork hub. Solved: Here"), "it hears of the other posts: {text}");
            assert!(quattro(job, &["read", "#1"], "").await.starts_with("# Post #1: "));
            assert!(quattro(job, &["join", "#9"], "").await.contains("no post #9"));
            assert!(quattro(job, &["join", "#2"], "").await.contains("split off from #2"));
            assert_eq!(quattro(job, &["join", "#1"], "").await, "joined\n");
        } else if text.contains("# Post #1") || text.contains("fork the links\n") {
            assert_eq!(quattro(job, &["solve", "Here"], "").await, "solved\n");
        } else if text.contains("# Post #2") {
            assert_eq!(quattro(job, &["post", "-"], "fork the links").await, "#3\n");
            let ask = ["ask", "--option", "Bytes", "--option", "Characters", "--best", "2", "-"];
            assert!(quattro(job, &ask, "fork how?").await.starts_with("asked (comment "));
        } else if text.contains("It takes the option: Characters") {
            assert!(text.contains("- #3 fork the links. Joined to another post"), "{text}");
            quattro(job, &["solve", "In characters", "--replaces", "#1"], "").await;
        }
        Ok(())
    }
}

fn number(said: &str) -> &str {
    said.trim().strip_prefix("piece ").unwrap_or_else(|| panic!("{said}"))
}

fn git(dir: &Path, args: &[&str]) {
    let out = std::process::Command::new("git").arg("-C").arg(dir).args(args).output().unwrap();
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
}

/// A repository with one commit.
fn repository(dir: &Path) {
    git(dir, &["init", "-q", "-b", "main"]);
    std::fs::write(dir.join("a.txt"), "a").unwrap();
    git(dir, &["add", "-A"]);
    git(dir, &["-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "first"]);
}

impl Engine for Script {
    fn run<'a>(
        &'a self,
        job: &'a Job,
        inbox: &'a mut Inbox,
        report: &'a (dyn Fn(Report) + Send + std::marker::Sync),
    ) -> Boxed<'a, anyhow::Result<()>> {
        Box::pin(self.play(job, inbox, report))
    }

    fn park<'a>(&'a self, _: &'a Path, _: &'a str) -> Boxed<'a, ()> {
        Box::pin(async {})
    }
}

/// Nothing written for this long: it is stuck, not slow. (Longer than a folder in use waits for its next try.)
const STILL: Duration = Duration::from_secs(45);

struct Client {
    core: Core,
}

impl Client {
    async fn find(home: &Path) -> Self {
        for _ in 0..200 {
            if let Ok(core) = std::fs::read(home.join("core.json")).map(|t| serde_json::from_slice(&t).unwrap()) {
                return Self { core };
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        panic!("no core.json");
    }

    async fn ask(&self, method: &str, path: &str, token: &str, body: Option<Value>) -> (u16, Value) {
        let (url, auth, get) = (format!("{}{path}", self.core.url), format!("Bearer {token}"), method == "GET");
        tokio::task::spawn_blocking(move || {
            let agent = ureq::Agent::config_builder().http_status_as_error(false).proxy(None).build().new_agent();
            let mut answer = match body {
                _ if get => agent.get(url).header("authorization", auth).call(),
                Some(b) => agent.post(url).header("authorization", auth).send_json(b),
                None => agent.post(url).header("authorization", auth).send_empty(),
            }
            .unwrap();
            let text = answer.body_mut().read_to_string().unwrap();
            (answer.status().as_u16(), serde_json::from_str(&text).unwrap_or(Value::Null))
        })
        .await
        .unwrap()
    }

    async fn send(&self, body: Value) -> (u16, Value) {
        self.ask("POST", "/do", &self.core.token, Some(body)).await
    }

    async fn did(&self, body: Value) -> i64 {
        let (status, answer) = self.send(body).await;
        assert_eq!(status, 200, "{answer}");
        answer["id"].as_i64().unwrap()
    }

    async fn sync(&self, query: &str) -> Sync {
        let (status, answer) = self.ask("GET", &format!("/sync?{query}"), &self.core.token, None).await;
        assert_eq!(status, 200, "{answer}");
        serde_json::from_value(answer).unwrap()
    }

    /// A post in a project at `home`.
    async fn post(&self, home: &Path, key: &str, body: &str) -> i64 {
        let project = self.did(json!({ "key": "project", "do": "project", "path": home })).await;
        self.did(json!({ "key": key, "do": "post", "project": project, "body": body })).await
    }

    /// However long it takes on a busy computer, as long as things go on: it gives up when nothing was written
    /// for `STILL`.
    async fn until(&self, post: i64, what: impl Fn(&Sync) -> bool) -> Sync {
        let (mut rev, mut since) = (None, Instant::now());
        loop {
            let all = self.sync(&format!("post={post}")).await;
            if what(&all) {
                return all;
            }
            if rev != Some(all.rev) {
                (rev, since) = (Some(all.rev), Instant::now());
            }
            assert!(since.elapsed() < STILL, "it never came: {all:?}");
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }
}

fn start(home: &Path) -> (Arc<Script>, tokio::task::JoinHandle<anyhow::Result<bool>>) {
    let engine = Arc::new(Script::default());
    let (home, e) = (home.to_path_buf(), engine.clone());
    (engine, tokio::spawn(async move { serve(&home, Engines { claude: e.clone(), codex: e.clone(), agy: e }).await }))
}

#[tokio::test(flavor = "multi_thread")]
async fn a_post_is_answered_and_solved_over_live() {
    let home = tempfile::tempdir().unwrap();
    let (engine, _core) = start(home.path());
    let c = Client::find(home.path()).await;
    let post = c.post(home.path(), "k", "How long? wait").await;

    let live = format!("{}/live?token={}", c.core.url.replace("http", "ws"), c.core.token);
    let (mut socket, _) = tokio_tungstenite::connect_async(live).await.unwrap();
    let watch = json!({ "db": null, "since": 0, "post": post, "post_since": 0 });
    socket.send(Message::text(watch.to_string())).await.unwrap();
    let (mut lines, mut since, mut told) = (Vec::new(), Rev(0), false);
    let last = loop {
        let message = tokio::time::timeout(Duration::from_secs(20), socket.next()).await.unwrap().unwrap().unwrap();
        let Message::Text(text) = message else { continue };
        match serde_json::from_str(&text).unwrap() {
            Push::Now(now) => lines.push(now.text),
            Push::Sync(sync) => {
                assert!(sync.rev >= since && (sync.reset == (since == Rev(0))));
                since = sync.rev;
                if sync.rows.post.iter().any(|p| p.state == PostState::Done && p.working.is_empty()) {
                    break sync;
                }
            }
        }
        // said while the run goes on: it hears it on the way
        if !told && lines.contains(&Some("looking".into())) {
            told = true;
            c.did(json!({ "key": "more", "do": "say", "post": post, "parent": null, "body": "and a title?" })).await;
        }
    };
    let p = &last.rows.post[0];
    assert_eq!((p.title.as_str(), p.section.as_deref()), ("Length", Some("Question")));
    assert_eq!(p.result.as_deref(), Some("8000 characters"));
    assert_eq!(p.last.as_ref().unwrap().text, "最多 8000 字");
    let all = c.sync(&format!("post={post}")).await.rows;
    let [asked, said] = &all.comment[..] else { panic!("{:?}", all.comment) };
    assert_eq!((said.parent, said.author), (Some(asked.id), Some(p.moderator)), "it answers what came last");
    assert_eq!(all.session[0].state, SessionState::Resting);
    assert_eq!(all.session[0].tokens, Tokens { input: 10, cached: 200, output: 3 });
    {
        let given = engine.given.lock().unwrap();
        assert_eq!(given.len(), 2, "one run: {given:?}");
        assert!(given[1].starts_with("on the way: New in post #1:") && given[1].contains("and a title?"));
    }

    // the wire itself
    let boss = c.core.token.clone();
    assert_eq!(c.ask("GET", "/health", &boss, None).await.0, 200);
    assert_eq!(
        c.ask("GET", "/health", "wrong", None).await,
        (401, json!({ "code": "unknown", "message": "no such token" }))
    );
    let no_post = json!({ "key": "x", "do": "say", "post": 99, "parent": null, "body": "hi" });
    let (status, refused) = c.send(no_post).await;
    assert_eq!((status, &refused["code"]), (404, &json!("not_found")));
    assert_eq!(c.send(json!({ "key": "x", "do": "nothing" })).await.0, 400);
    let nothing_new =
        c.sync(&format!("db={}&since={since}&post={post}&post_since={since}", last.db, since = since.0)).await;
    assert_eq!((nothing_new.reset, nothing_new.rows), (false, Rows::default()));
}

#[tokio::test(flavor = "multi_thread")]
async fn remove_project_stops_confirmed_work_and_restores_history_with_the_folder() {
    let home = tempfile::tempdir().unwrap();
    let dir = tempfile::tempdir().unwrap();
    repository(dir.path());
    git(dir.path(), &["branch", "keep"]);
    std::fs::write(dir.path().join("a.txt"), "unfinished edits").unwrap();
    let (engine, _core) = start(home.path());
    let c = Client::find(home.path()).await;
    let running = c.post(dir.path(), "first", "wait here").await;
    let first = c.until(running, |s| s.rows.session[0].tokens.input > 0).await;
    let id = first.rows.project[0].id;
    let another = c.did(json!({"do":"project", "key":"other", "path":home.path()})).await;
    let queued = c.did(json!({"do":"post", "key":"queued", "project":id, "body":"ask the service"})).await;
    let before =
        c.until(queued, |s| s.rows.session[0].state == SessionState::Queued && s.rows.post[1].retry_at.is_some()).await;
    let remove = |stop| json!({"do":"remove", "key":"remove", "project":id, "stop":stop});
    let db = rusqlite::Connection::open(home.path().join("quattro.db")).unwrap();
    let member: String = db.query_row("select token from session where post = ?1", [running], |r| r.get(0)).unwrap();
    assert_eq!(c.ask("POST", "/do", &member, Some(remove(true))).await.0, 403);
    let (status, error) = c.send(remove(false)).await;
    assert_eq!((status, error), (409, json!({"code":"conflict","message":"2 members working or queued"})));
    assert_eq!(c.sync("").await.rev, before.rev);

    assert_eq!(c.did(remove(true)).await, id.0);
    assert_eq!(c.did(remove(true)).await, id.0);
    let open: i64 = db.query_row("select count(*) from turn where ended_at is null", [], |r| r.get(0)).unwrap();
    assert_eq!(open, 0);
    let hidden = c.sync(&format!("db={}&since={}&post={queued}", before.db, before.rev.0)).await;
    assert!(hidden.reset);
    assert_eq!(hidden.post, None);
    assert_eq!(
        hidden.rows,
        Rows {
            project: vec![before.rows.project.iter().find(|p| p.id.0 == another).unwrap().clone()],
            ..Rows::default()
        }
    );
    let hits = c.ask("GET", &format!("/find?project={}&q=service", id.0), &c.core.token, None).await;
    assert_eq!(hits, (200, json!({"hits":[],"more":false,"near":false})));
    assert_eq!(c.send(json!({"do":"say","key":"late","post":running,"body":"hello"})).await.0, 404);
    assert_eq!(std::fs::read(dir.path().join("a.txt")).unwrap(), b"unfinished edits");
    git(dir.path(), &["show-ref", "--verify", "refs/heads/keep"]);

    assert_eq!(c.did(json!({"do":"project","key":"restore","path":dir.path()})).await, id.0);
    let restored = c.sync(&format!("db={}&since={}&post={queued}", hidden.db, hidden.rev.0)).await;
    assert!(restored.reset);
    assert_eq!(restored.rows.post.iter().map(|p| p.id.0).collect::<Vec<_>>(), [running, queued]);
    assert_eq!(restored.rows.session[0].state, SessionState::Halted);
    assert_eq!(engine.given.lock().unwrap().len(), 2);
    assert_eq!(c.did(json!({"do":"remove","key":"quiet","project":id,"stop":false})).await, id.0);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_missing_folder_pauses_only_its_work_until_it_returns_or_is_reselected() {
    let home = tempfile::tempdir().unwrap();
    let dir = home.path().join("old");
    let moved = home.path().join("new");
    std::fs::create_dir(&dir).unwrap();
    let (_engine, _core) = start(home.path());
    let c = Client::find(home.path()).await;
    let post = c.post(&dir, "wait", "wait here").await;
    c.until(post, |s| s.rows.session[0].tokens.input > 0).await;
    let project = c.sync("").await.rows.project[0].id;

    std::fs::rename(&dir, &moved).unwrap();
    let blocked = c.until(post, |s| s.rows.project[0].missing && s.rows.session[0].state == SessionState::Halted).await;
    assert_eq!(blocked.rows.post[0].state, PostState::Halted);
    let wrong = home.path().join("unrelated");
    std::fs::create_dir(&wrong).unwrap();
    let (status, error) = c.send(json!({"do":"move", "key":"wrong", "project":project, "path":wrong})).await;
    assert_eq!(status, 409);
    assert!(error["message"].as_str().unwrap().contains("original project"));
    let kept = c.did(json!({"do":"post", "key":"keep", "project":project, "body":"hold"})).await;
    c.did(json!({"do":"stop", "key":"stop", "post":kept})).await;
    std::fs::rename(&moved, &dir).unwrap();
    c.until(post, |s| !s.rows.project[0].missing && !s.rows.post[0].working.is_empty()).await;

    std::fs::rename(&dir, &moved).unwrap();
    c.until(post, |s| s.rows.project[0].missing && s.rows.post[0].working.is_empty()).await;
    let request = json!({"do":"move", "key":"move", "project":project, "path":moved});
    assert_eq!(c.did(request.clone()).await, project.0);
    assert_eq!(c.did(request).await, project.0);
    c.until(post, |s| !s.rows.project[0].missing && !s.rows.post[0].working.is_empty()).await;
    c.did(json!({"do":"say", "key":"finish", "post":post, "body":"finish"})).await;
    let done = c.until(post, |s| s.rows.post[0].state == PostState::Done).await;
    assert_eq!(done.rows.project[0].name, "new");
    assert_eq!(done.rows.post[1].state, PostState::Halted);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_run_ends_with_its_last_command() {
    let home = tempfile::tempdir().unwrap();
    let (engine, _core) = start(home.path());
    let c = Client::find(home.path()).await;
    let post = c.post(home.path(), "k", "last command").await;
    let say = async |key: &str| {
        c.did(json!({ "key": key, "do": "say", "post": post, "parent": null, "body": key })).await;
    };
    c.until(post, |s| s.rows.post.iter().any(|p| p.title == "Last")).await;
    say("one more").await;
    c.until(post, |_| engine.given.lock().unwrap().iter().any(|g| g == "solved once")).await;
    say("and another").await;
    let resting = |s: &Sync| s.rows.session.iter().all(|s| s.state == SessionState::Resting);
    let end = c.until(post, |s| resting(s) && engine.given.lock().unwrap().iter().any(|g| g == "over")).await;
    let row = &end.rows.post[0];
    assert_eq!((row.state, row.result.as_deref(), row.todo.as_deref()), (PostState::Done, Some("Three"), Some("Look")));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_run_that_breaks_twice_says_so_and_loses_nothing() {
    let home = tempfile::tempdir().unwrap();
    let (engine, _core) = start(home.path());
    let c = Client::find(home.path()).await;
    let post = c.post(home.path(), "k", "break").await;
    let failed = |s: &Sync| s.rows.session[0].state == SessionState::Failed;
    let all = c.until(post, failed).await;
    assert_eq!(all.rows.session[0].error.as_deref(), Some("the engine broke"));
    assert_eq!(engine.given.lock().unwrap().len(), 2);
    c.did(json!({ "key": "s", "do": "say", "post": post, "parent": null, "body": "again" })).await;
    c.until(post, |s| failed(s) && engine.given.lock().unwrap().len() == 4).await;
    let given = engine.given.lock().unwrap().clone();
    assert!(given[1].contains("Your last turn broke off."), "{given:?}");
    // what it had read before it broke is given again, with the new comment
    assert!(given[2].contains("break") && given[2].contains("again"), "{given:?}");
}

#[tokio::test(flavor = "multi_thread")]
async fn while_the_service_is_away_it_is_tried_again_also_by_the_next_core() {
    let home = tempfile::tempdir().unwrap();
    let (engine, first) = start(home.path());
    let c = Client::find(home.path()).await;
    let post = c.post(home.path(), "k", "ask the service").await;
    let waits = |s: &Sync| s.rows.post[0].retry_at.is_some();
    let all = c.until(post, waits).await;
    let row = &all.rows.post[0];
    assert_eq!((row.state, row.error.as_deref()), (PostState::Doing, Some("asking: API Error: Connection refused")));
    assert_eq!(all.rows.session[0].state, SessionState::Queued);
    // the boss does not want to wait, twice; that is more than an error of the work gets
    for key in ["now", "and now"] {
        let before = engine.given.lock().unwrap().len();
        c.did(json!({ "key": key, "do": "resume", "post": post, "work": null })).await;
        c.until(post, |s| waits(s) && engine.given.lock().unwrap().len() == before + 1).await;
    }
    assert_eq!(c.ask("POST", "/quit", &c.core.token, None).await.0, 204);
    first.await.unwrap().unwrap();

    std::fs::write(home.path().join("there"), "").unwrap();
    let (engine, _core) = start(home.path());
    let next = Client::find(home.path()).await;
    let all = next.until(post, |s| s.rows.post[0].state == PostState::Done).await;
    assert_eq!((all.rows.post[0].retry_at, all.rows.post[0].error.as_deref()), (None, None));
    let given = engine.given.lock().unwrap().clone();
    assert!(given.len() == 1 && given[0].contains("Your last turn broke off."), "{given:?}");
}

#[tokio::test(flavor = "multi_thread")]
async fn the_next_core_follows_the_run_on() {
    let home = tempfile::tempdir().unwrap();
    let (_engine, first) = start(home.path());
    let c = Client::find(home.path()).await;
    let post = c.post(home.path(), "k", "hang").await;
    c.until(post, |s| s.rows.session[0].tokens.output == 3).await;
    // one core for each folder
    let (_, second) = start(home.path());
    assert!(!second.await.unwrap().unwrap());

    assert_eq!(c.ask("POST", "/quit", &c.core.token, None).await.0, 204);
    assert!(first.await.unwrap().unwrap());
    assert!(!home.path().join("core.json").exists());

    let (engine, _core) = start(home.path());
    let next = Client::find(home.path()).await;
    assert_eq!((&next.core.token, &next.core.url), (&c.core.token, &c.core.url), "members still reach it");
    next.until(post, |s| s.rows.post[0].state == PostState::Done).await;
    assert_eq!(engine.given.lock().unwrap()[..], ["follow talk from 42"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn the_boss_stops_it_and_the_next_core_tells_the_work_again() {
    let home = tempfile::tempdir().unwrap();
    let (_engine, first) = start(home.path());
    let c = Client::find(home.path()).await;
    let (status, about) = c.ask("GET", "/about", &c.core.token, None).await;
    let about: About = serde_json::from_value(about).unwrap();
    assert_eq!((status, &about.version), (200, &c.core.version));
    assert_eq!(Path::new(&about.home), std::path::absolute(home.path()).unwrap());
    assert!(about.started_at.0 > 0);
    assert_eq!(c.ask("POST", "/stop", "wrong", None).await.0, 401);

    let post = c.post(home.path(), "k", "wait").await;
    c.until(post, |s| s.rows.session[0].tokens.output == 3).await;
    assert_eq!(c.ask("POST", "/stop", &c.core.token, None).await.0, 204);
    assert!(tokio::time::timeout(Duration::from_secs(10), first).await.unwrap().unwrap().unwrap());
    assert!(!home.path().join("core.json").exists());
    let db = rusqlite::Connection::open(home.path().join("quattro.db")).unwrap();
    let open: i64 = db.query_row("select count(*) from turn where ended_at is null", [], |r| r.get(0)).unwrap();
    assert_eq!(open, 0, "nothing runs any more");
    drop(db);

    let (engine, _core) = start(home.path());
    let next = Client::find(home.path()).await;
    next.until(post, |s| s.rows.session[0].tokens.output == 6).await;
    let given = engine.given.lock().unwrap().clone();
    assert!(given.len() == 1 && given[0].contains("Your last turn broke off."), "{given:?}");
}

/// It is over at once, though its engine still has something to end; the next run waits for that.
#[tokio::test(flavor = "multi_thread")]
async fn a_run_stopped_while_it_starts_is_over_at_once() {
    let home = tempfile::tempdir().unwrap();
    let (engine, _core) = start(home.path());
    let c = Client::find(home.path()).await;
    let post = c.post(home.path(), "k", "slow start").await;
    while engine.given.lock().unwrap().is_empty() {
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let stop = async |key: &str| {
        let asked = Instant::now();
        c.did(json!({ "key": key, "do": "stop", "post": post, "work": null })).await;
        c.until(post, |s| s.rows.post[0].state == PostState::Halted).await;
        assert!(asked.elapsed() < Duration::from_secs(2), "{:?}", asked.elapsed());
    };
    stop("s1").await;
    // the next one, stopped while it waits, and one more
    c.did(json!({ "key": "m1", "do": "say", "post": post, "parent": null, "body": "one" })).await;
    c.until(post, |s| s.rows.post[0].state == PostState::Doing).await;
    stop("s2").await;
    c.did(json!({ "key": "m2", "do": "say", "post": post, "parent": null, "body": "two" })).await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(engine.given.lock().unwrap().len(), 1, "the last one is not gone yet");
    let project = home.path().join("project");
    std::fs::write(if project.is_dir() { project } else { home.path().into() }.join("quick"), "").unwrap();
    c.until(post, |s| s.rows.post[0].state == PostState::Done).await;
    let given = engine.given.lock().unwrap().clone();
    assert_eq!((given.len(), &*given[1]), (3, "cleaned up"), "{given:?}");
    // (a new conversation, told everything)
    assert!(["slow start", "one", "two"].iter().all(|t| given[2].contains(t)), "{given:?}");
    assert!(!given[2].starts_with("never"), "{given:?}");
}

/// The first core ends right after it wrote down that the run has the comment, after the engine got it but
/// did not say so, and after it said so.
#[tokio::test(flavor = "multi_thread")]
async fn a_comment_on_the_way_is_not_lost_with_the_core() {
    for (body, before, after) in [("hang", 0, 1), ("hang, it hears", 1, 1), ("hang, it takes", 1, 0)] {
        let home = tempfile::tempdir().unwrap();
        let (one, first) = start(home.path());
        let c = Client::find(home.path()).await;
        let post = c.post(home.path(), "k", body).await;
        c.until(post, |s| s.rows.session[0].tokens.output == 3).await;
        c.did(json!({ "key": "more", "do": "say", "post": post, "parent": null, "body": "in bytes?" })).await;
        // (the comment's wake-up is the second)
        let is = |what: &str| {
            let db = rusqlite::Connection::open(home.path().join("quattro.db")).unwrap();
            db.busy_timeout(Duration::from_secs(5)).unwrap();
            db.query_row(&format!("select {what} from wake where id = 2"), [], |r| r.get::<_, bool>(0)).unwrap()
        };
        let until = async |what: &str| {
            for _ in 0..200 {
                if is(what) {
                    return;
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
            panic!("{body}: never {what}");
        };
        let given = |e: &Script| e.given.lock().unwrap().iter().filter(|g| g.contains("in bytes?")).count();
        until(if after == 0 { "turn is not null and before is null" } else { "before is not null" }).await;
        while given(&one) < before {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert_eq!(c.ask("POST", "/quit", &c.core.token, None).await.0, 204);
        first.await.unwrap().unwrap();
        assert_eq!(given(&one), before, "{body}");

        // the next follows the run, which ends without a look at its inbox (and without solving the post: that
        // would be refused with the comment)
        if after == 1 {
            std::fs::write(home.path().join("ends"), "").unwrap();
        }
        let (two, _core) = start(home.path());
        let next = Client::find(home.path()).await;
        until("done").await;
        next.until(post, |s| s.rows.post[0].working.is_empty()).await;
        assert_eq!(given(&two), after, "{body}: {:?}", two.given.lock().unwrap());
        assert_eq!(two.given.lock().unwrap().len(), 1 + after);
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_post_is_split_done_side_by_side_and_brought_together() {
    let (home, project) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    repository(project.path());
    let (engine, _core) = start(home.path());
    let c = Client::find(home.path()).await;
    let post = c.post(project.path(), "k", "Do it in pieces").await;
    let all = c.until(post, |s| s.rows.post[0].state == PostState::Done && s.rows.post[0].working.is_empty()).await;
    assert_eq!(all.rows.work.len(), 3);
    assert!(all.rows.work.iter().all(|w| w.state == WorkState::Done && w.branch.as_ref().unwrap().merged));
    assert_eq!(all.rows.work[2].after, [all.rows.work[0].id, all.rows.work[1].id]);
    // a file of each owner's and the first one
    let files = std::fs::read_dir(project.path()).unwrap().filter(|f| f.as_ref().unwrap().path().is_file()).count();
    assert_eq!(files, 4, "{:?}", engine.given.lock().unwrap());
    c.until(post, |s| s.rows.work.iter().all(|w| w.branch.as_ref().unwrap().folder.is_none())).await;
    // (the post's own goes after those of its pieces)
    let left = || std::fs::read_dir(home.path().join("work")).unwrap().count();
    let since = Instant::now();
    while left() > 0 {
        assert!(since.elapsed() < STILL, "{} folders are left", left());
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn runs_side_by_side_go_on_with_the_next_core_and_end_when_dropped() {
    let (home, project) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    repository(project.path());
    let (_engine, first) = start(home.path());
    let c = Client::find(home.path()).await;
    let post = c.post(project.path(), "k", "Do it in pieces, and hold").await;
    let handed = |s: &Sync| s.rows.session.iter().filter(|x| x.tokens.output > 0 && x.work.is_some()).count() == 2;
    c.until(post, |s| handed(s) && s.rows.post[0].working.len() == 2).await;
    assert_eq!(c.ask("POST", "/quit", &c.core.token, None).await.0, 204);
    first.await.unwrap().unwrap();

    let (engine, _core) = start(home.path());
    let next = Client::find(home.path()).await;
    let all = next.until(post, |_| engine.given.lock().unwrap().len() == 2).await;
    assert!(engine.given.lock().unwrap().iter().all(|g| g.starts_with("follow ")));
    let pieces: Vec<String> = all.rows.work[..2].iter().map(|w| w.id.0.to_string()).collect();
    // (the scripted followers stand still: only a stop ends them)
    let body = format!("drop {}", pieces.join(" "));
    next.did(json!({ "key": "d", "do": "say", "post": post, "parent": null, "body": body })).await;
    let all = next
        .until(post, |s| s.rows.work[1].state == WorkState::Done && s.rows.work[2].state != WorkState::Waiting)
        .await;
    assert_eq!(all.rows.work[0].result.as_deref(), Some("Not needed"));
    next.until(post, |s| {
        s.rows.session.iter().filter(|x| x.work.is_some_and(|w| w.0 <= all.rows.work[1].id.0)).count() == 0
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn members_attach_find_and_read_through_the_cli() {
    let home = tempfile::tempdir().unwrap();
    let (_engine, _core) = start(home.path());
    let c = Client::find(home.path()).await;
    let post = c.post(home.path(), "attach", "attach the sample").await;
    let done = c.until(post, |s| s.rows.post[0].result.as_deref() == Some("Attached")).await;
    assert_eq!(done.rows.post[0].todo.as_deref(), Some("Check the sample"));
    assert_eq!(c.did(json!({ "key": "tick", "do": "ticked", "post": post })).await, post);
    let home = c.sync("").await;
    let row = &home.rows.post[0];
    assert_eq!((row.state, row.result.as_deref(), row.todo.as_deref()), (PostState::Done, Some("Attached"), None));
    let link = &done.rows.comment.last().unwrap().body;
    assert!(link.starts_with("!["), "{link}");
    let (_, id) = link.trim_end_matches(')').rsplit_once("quattro:file/").unwrap();
    let path = format!("/file/{id}");
    assert_eq!(c.ask("GET", &path, "wrong", None).await.0, 401);
    assert_eq!(c.ask("GET", "/file/0", &c.core.token, None).await.0, 404);
    let url = format!("{}{path}", c.core.url);
    let boss = c.core.token.clone();
    tokio::task::spawn_blocking(move || {
        let mut response = ureq::get(url).query("token", boss).call().unwrap();
        assert_eq!(response.headers()["content-type"], "image/png");
        assert_eq!(response.body_mut().read_to_vec().unwrap(), b"sample bytes");
    })
    .await
    .unwrap();
    let (status, found) = c.ask("GET", "/find?project=1&q=%231", &c.core.token, None).await;
    assert_eq!(status, 200);
    assert_eq!(found["hits"][0]["post"], post);
    assert_eq!(found["more"], false);
}

/// Records which engine owned each side of a switch. A fresh Claude turn stays in progress
/// until the test replaces its core.
struct SwitchEngine {
    name: &'static str,
    events: Arc<Mutex<Vec<String>>>,
}

impl Engine for SwitchEngine {
    fn run<'a>(
        &'a self,
        job: &'a Job,
        _: &'a mut Inbox,
        report: &'a (dyn Fn(Report) + Send + std::marker::Sync),
    ) -> Boxed<'a, anyhow::Result<()>> {
        Box::pin(async move {
            if !job.name.ends_with("· tester") {
                quattro(job, &["solve", "ready"], "").await;
                return Ok(());
            }
            let event = match &job.start {
                Start::Tell { engine_ref, .. } => format!("{} new {engine_ref:?}", self.name),
                Start::Follow { engine_ref, origin, .. } => format!("{} follow {engine_ref} {origin}", self.name),
            };
            self.events.lock().unwrap().push(event);
            if matches!(job.start, Start::Tell { .. }) {
                report(Report::HandedOver { engine_ref: format!("{}-thread", self.name), origin: 42 });
                report(Report::Used(Tokens { input: 1, cached: 0, output: 1 }));
                if self.name == "claude" {
                    std::future::pending::<()>().await;
                }
            }
            Ok(())
        })
    }

    fn park<'a>(&'a self, _: &'a Path, engine_ref: &'a str) -> Boxed<'a, ()> {
        Box::pin(async move {
            self.events.lock().unwrap().push(format!("{} park {engine_ref}", self.name));
        })
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn switching_engines_follows_and_parks_the_old_conversation() {
    let home = tempfile::tempdir().unwrap();
    let events = Arc::new(Mutex::new(Vec::new()));
    let start = || {
        let engine = |name| Arc::new(SwitchEngine { name, events: events.clone() });
        let engines = Engines { claude: engine("claude"), codex: engine("codex"), agy: engine("agy") };
        let path = home.path().to_path_buf();
        // Ending this core drops its run tasks as a process exit would.
        tokio::task::spawn_blocking(move || {
            tokio::runtime::Builder::new_current_thread().enable_all().build()?.block_on(serve(&path, engines))
        })
    };
    let first = start();
    let c = Client::find(home.path()).await;
    let post = c.post(home.path(), "switch", "Prepare the project").await;
    let sync = c.until(post, |s| s.rows.post[0].state == PostState::Done).await;
    let project = sync.rows.post[0].project;
    let member = |id: Option<i64>, kind: &str| {
        json!({"do":"member","project":project,"member":id,
        "key":kind,"name":"tester","role":"test the engine switch","engine":kind,"model":null})
    };
    let tester = c.did(member(None, "claude")).await;
    let say = |key: &str| json!({"key":key,"do":"say","post":post,"parent":null,"body":"@tester go"});
    c.did(say("first")).await;
    c.until(post, |s| s.rows.session.iter().any(|s| s.member == Id(tester) && s.tokens.output == 1)).await;
    c.did(member(Some(tester), "codex")).await;
    assert_eq!(c.ask("POST", "/quit", &c.core.token, None).await.0, 204);
    first.await.unwrap().unwrap();

    let second = start();
    let c = Client::find(home.path()).await;
    c.until(post, |s| s.rows.session.iter().any(|s| s.member == Id(tester) && s.state == SessionState::Resting)).await;
    c.did(say("second")).await;
    c.until(post, |s| s.rows.session.iter().any(|s| s.member == Id(tester) && s.tokens.output == 2)).await;
    assert_eq!(
        *events.lock().unwrap(),
        ["claude new None", "claude follow claude-thread 42", "claude park claude-thread", "codex new None"]
    );
    assert_eq!(c.ask("POST", "/quit", &c.core.token, None).await.0, 204);
    second.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn a_post_forks_comes_together_and_is_answered() {
    let home = tempfile::tempdir().unwrap();
    let (engine, _core) = start(home.path());
    let c = Client::find(home.path()).await;
    let hub = c.post(home.path(), "hub", "fork hub").await;
    c.until(hub, |s| s.rows.post[0].state == PostState::Done).await;
    let post = c.post(home.path(), "k", "fork this").await;
    let joined = |s: &Sync| s.rows.post.iter().any(|p| p.joined == Some(Id(hub))) && s.rows.question.len() == 1;
    let all = c.until(post, |s| joined(s) && s.rows.post.iter().all(|p| p.working.is_empty())).await;
    let mine = all.rows.post.iter().find(|p| p.id.0 == post).unwrap();
    assert_eq!((mine.state, mine.news), (PostState::Asking, true));
    let asked = &all.rows.question[0];
    assert_eq!((asked.options.len(), asked.best), (2, Some(1)));
    let answer = json!({ "key": "a", "do": "answer", "question": asked.id, "option": 1, "body": "fork, as you say" });
    c.did(answer).await;
    let all = c.until(post, |s| s.rows.post.iter().all(|p| p.state == PostState::Done)).await;
    assert_eq!(all.rows.post.len(), 3, "{:?}", engine.given.lock().unwrap());
    assert_eq!(all.rows.post.iter().find(|p| p.id.0 == hub).unwrap().newer, Some(Id(post)));
}
