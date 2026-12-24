//! A whole core on its own data folder, with members that follow a script, while git is halfway through a merge:
//! the boss writes, or removes the project.

use std::path::Path;
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use quattro_core::contract::*;
use quattro_core::core::serve;
use quattro_core::engine::{Boxed, Engine, Engines, Inbox, Incoming, Job, Report, Start};
use serde_json::{Value, json};

/// The moderator gives kai a piece, and solves the post when it is done; what `quattro solve` answered is kept.
#[derive(Default)]
struct Script {
    solves: Mutex<Vec<String>>,
}

async fn quattro(job: &Job, args: &[&str]) -> String {
    let out = tokio::process::Command::new(env!("CARGO_BIN_EXE_quattro"))
        .args(args)
        .env("QUATTRO_FORUM_URL", &job.url)
        .env("QUATTRO_FORUM_SESSION", &job.token)
        .stdin(Stdio::null())
        .output()
        .await
        .unwrap();
    format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr))
}

fn git(dir: &Path, args: &[&str]) {
    let id = ["-c", "user.name=t", "-c", "user.email=t@example.invalid"];
    let out = std::process::Command::new("git").arg("-C").arg(dir).args(id).args(args).output().unwrap();
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
}

impl Script {
    async fn play(&self, job: &Job) {
        if job.rules.contains("You work on one post") {
            let folder = quattro(job, &["branch"]).await;
            let folder = Path::new(folder.trim());
            std::fs::write(folder.join("b.txt"), "b").unwrap();
            git(folder, &["add", "-A"]);
            git(folder, &["commit", "-qm", "work"]);
            assert_eq!(quattro(job, &["done", "It works"]).await, "done\n");
            return;
        }
        let Start::Tell { news, .. } = &job.start else { return };
        if news.contains("Do it in a piece") && !news.contains("Piece ") {
            quattro(job, &["hire", "kai", "helps"]).await;
            quattro(job, &["start", "One", "--to", "kai", "go"]).await;
            return;
        }
        for _ in 0..2 {
            let answer = quattro(job, &["solve", "All there"]).await;
            self.solves.lock().unwrap().push(answer.clone());
            if answer == "solved\n" {
                return;
            }
        }
    }
}

impl Engine for Script {
    fn run<'a>(
        &'a self,
        job: &'a Job,
        inbox: &'a mut Inbox,
        report: &'a (dyn Fn(Report) + Send + std::marker::Sync),
    ) -> Boxed<'a, anyhow::Result<()>> {
        Box::pin(async move {
            report(Report::HandedOver { engine_ref: job.token.clone(), origin: 42 });
            let mut play = std::pin::pin!(self.play(job));
            loop {
                tokio::select! {
                    () = &mut play => return Ok(()),
                    // (what comes on the way is never taken: a run that is busy with a command)
                    more = inbox.recv() => if !matches!(more, Some(Incoming::More { .. })) { return Ok(()) },
                }
            }
        })
    }

    fn park<'a>(&'a self, _: &'a Path, _: &'a str) -> Boxed<'a, ()> {
        Box::pin(async {})
    }
}

async fn ask(core: &Core, body: Option<Value>, path: &str) -> (u16, Value) {
    let (url, auth) = (format!("{}{path}", core.url), format!("Bearer {}", core.token));
    tokio::task::spawn_blocking(move || {
        let agent = ureq::Agent::config_builder().http_status_as_error(false).proxy(None).build().new_agent();
        let mut answer = match body {
            Some(b) => agent.post(url).header("authorization", auth).send_json(b),
            None => agent.get(url).header("authorization", auth).call(),
        }
        .unwrap();
        let text = answer.body_mut().read_to_string().unwrap();
        (answer.status().as_u16(), serde_json::from_str(&text).unwrap_or(Value::Null))
    })
    .await
    .unwrap()
}

async fn until<T>(what: &str, mut there: impl AsyncFnMut() -> Option<T>) -> T {
    let since = Instant::now();
    loop {
        if let Some(t) = there().await {
            return t;
        }
        assert!(since.elapsed() < Duration::from_secs(45), "it never came: {what}");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

struct Bench {
    core: Core,
    script: Arc<Script>,
    dir: tempfile::TempDir,
    _home: tempfile::TempDir,
}

impl Bench {
    async fn did(&self, body: Value) -> i64 {
        let (status, answer) = ask(&self.core, Some(body), "/do").await;
        assert_eq!(status, 200, "{answer}");
        answer["id"].as_i64().unwrap()
    }

    async fn state(&self, post: i64) -> Option<PostState> {
        let all: Sync = serde_json::from_value(ask(&self.core, None, &format!("/sync?post={post}")).await.1).unwrap();
        all.rows.post.iter().find(|p| p.id.0 == post).map(|p| p.state)
    }
}

/// A post whose work is just going into the project's branch: git waits there for the file `go`.
async fn merging() -> (Bench, i64, i64) {
    let (home, dir) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let root = dir.path();
    git(root, &["init", "-q", "-b", "main"]);
    std::fs::write(root.join("a.txt"), "a").unwrap();
    git(root, &["add", "-A"]);
    git(root, &["commit", "-qm", "first"]);
    // (only in the project's own folder, where `.git` is a folder)
    let hook = "#!/bin/sh\n[ -d .git ] || exit 0\n: > .git/at\nn=0\n\
        while [ ! -e .git/go ] && [ $n -lt 200 ]; do sleep 0.1; n=$((n+1)); done\n";
    std::fs::create_dir_all(root.join(".git/hooks")).unwrap();
    std::fs::write(root.join(".git/hooks/post-merge"), hook).unwrap();
    #[cfg(unix)]
    std::fs::set_permissions(root.join(".git/hooks/post-merge"), std::os::unix::fs::PermissionsExt::from_mode(0o755))
        .unwrap();

    let script = Arc::new(Script::default());
    let (at, e) = (home.path().to_path_buf(), script.clone());
    tokio::spawn(async move { serve(&at, Engines { claude: e.clone(), codex: e.clone(), agy: e }).await });
    let file = home.path().join("core.json");
    let core = until("the core", async || serde_json::from_slice(&std::fs::read(&file).ok()?).ok()).await;
    let b = Bench { core, script, dir, _home: home };
    let project = b.did(json!({ "key": "project", "do": "project", "path": b.dir.path() })).await;
    let post = b.did(json!({ "key": "post", "do": "post", "project": project, "body": "Do it in a piece" })).await;
    until("the merge", async || b.dir.path().join(".git/at").exists().then_some(())).await;
    (b, project, post)
}

#[tokio::test(flavor = "multi_thread")]
async fn the_boss_writes_while_the_post_goes_in() {
    let (b, _, post) = merging().await;
    b.did(json!({ "key": "more", "do": "say", "post": post, "body": "And in blue" })).await;
    std::fs::write(b.dir.path().join(".git/go"), "").unwrap();
    until("solved", async || (b.state(post).await? == PostState::Done).then_some(())).await;
    // (the post is solved a moment before the command that did it has answered)
    let solves =
        until("both answers", async || Some(b.script.solves.lock().unwrap().clone()).filter(|s| s.len() > 1)).await;
    assert!(solves[0].contains("And in blue") && solves[1] == "solved\n", "{solves:?}");
    assert!(b.dir.path().join("b.txt").exists());
}

#[tokio::test(flavor = "multi_thread")]
async fn the_project_is_removed_while_a_post_goes_in() {
    let (b, project, post) = merging().await;
    let core = b.core.clone();
    let remove = json!({ "key": "remove", "do": "remove", "project": project, "stop": true });
    let removing = tokio::spawn(async move { ask(&core, Some(remove), "/do").await });
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert!(!removing.is_finished(), "git is still at it");
    std::fs::write(b.dir.path().join(".git/go"), "").unwrap();
    assert_eq!(removing.await.unwrap().0, 200);
    assert_eq!(b.state(post).await, None);
    // added again, everything is there, and the post is solved or goes on
    assert_eq!(b.did(json!({ "key": "back", "do": "project", "path": b.dir.path() })).await, project);
    if b.state(post).await != Some(PostState::Done) {
        b.did(json!({ "key": "on", "do": "resume", "post": post })).await;
    }
    until("solved", async || (b.state(post).await? == PostState::Done).then_some(())).await;
    assert!(b.dir.path().join("b.txt").exists());
}
