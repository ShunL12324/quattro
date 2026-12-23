//! A whole core on its own data folder, over HTTP, with an engine that follows a script and uses the
//! real `quattro` command as a member does.

use std::path::Path;
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use quattro_core::contract::*;
use quattro_core::core::serve;
use quattro_core::engine::{Boxed, Engine, Incoming, Job, Report, Start};
use serde_json::{Value, json};
use tokio::io::AsyncWriteExt;
use tokio::sync::mpsc::UnboundedReceiver;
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

impl Script {
    async fn play(
        &self,
        job: &Job,
        inbox: &mut UnboundedReceiver<Incoming>,
        report: &(dyn Fn(Report) + Send + std::marker::Sync),
    ) -> anyhow::Result<()> {
        let text = match &job.start {
            Start::Follow { engine_ref, origin } => format!("follow {engine_ref} from {origin}"),
            Start::Tell { engine_ref: Some(r), news, .. } => format!("{r}: {news}"),
            Start::Tell { engine_ref: None, whole, .. } => whole.clone(),
        };
        self.given.lock().unwrap().push(text.clone());
        report(Report::HandedOver { engine_ref: "talk".into(), origin: 42 });
        report(Report::Says("looking".into()));
        report(Report::Used(Tokens { input: 10, cached: 200, output: 3 }));
        if text.contains("break") {
            quattro(job, &["read"], "").await;
            anyhow::bail!("the engine broke\nwith details");
        }
        if text.contains("wait") {
            loop {
                if let Some(Incoming::More { text, .. }) = inbox.recv().await {
                    self.given.lock().unwrap().push(format!("on the way: {text}"));
                    break;
                }
            }
        }
        if text.contains("hang") {
            std::future::pending::<()>().await;
        }
        assert_eq!(quattro(job, &["title", "Length", "--section", "Question"], "").await, "named\n");
        assert!(quattro(job, &["say", "-"], "最多 **8000** 字\n\n- one").await.starts_with("said (comment "));
        assert!(quattro(job, &["read"], "").await.contains("最多 **8000** 字"));
        assert_eq!(quattro(job, &["solve", "8000 characters"], "").await, "solved\n");
        Ok(())
    }
}

impl Engine for Script {
    fn run<'a>(
        &'a self,
        job: &'a Job,
        inbox: &'a mut UnboundedReceiver<Incoming>,
        report: &'a (dyn Fn(Report) + Send + std::marker::Sync),
    ) -> Boxed<'a, anyhow::Result<()>> {
        Box::pin(self.play(job, inbox, report))
    }

    fn park<'a>(&'a self, _: &'a str) -> Boxed<'a, ()> {
        Box::pin(async {})
    }
}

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

    async fn until(&self, post: i64, what: impl Fn(&Sync) -> bool) -> Sync {
        for _ in 0..200 {
            let all = self.sync(&format!("post={post}")).await;
            if what(&all) {
                return all;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        panic!("it never came: {:?}", self.sync(&format!("post={post}")).await);
    }
}

fn start(home: &Path) -> (Arc<Script>, tokio::task::JoinHandle<anyhow::Result<bool>>) {
    let engine = Arc::new(Script::default());
    let (home, e) = (home.to_path_buf(), engine.clone());
    (engine, tokio::spawn(async move { serve(&home, e).await }))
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
