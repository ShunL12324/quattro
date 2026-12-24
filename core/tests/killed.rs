//! A whole core is killed at one moment of a merge, and the next one goes on. It runs as a process of its own, with
//! members that follow a script; git stops where a test wants it to, through hooks of the repository.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Arc;
use std::time::{Duration, Instant};

use quattro_core::contract::*;
use quattro_core::engine::{Boxed, Engine, Engines, Inbox, Job, Report, Start};
use serde_json::{Value, json};

/// The moderator gives kai a piece, and solves the post after it. Kai and others change the same file, each at its
/// own end. One that is followed says again what it was saying.
struct Script;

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

fn git(dir: &Path, args: &[&str]) -> String {
    let id = ["-c", "user.name=t", "-c", "user.email=t@example.invalid"];
    let out = Command::new("git").arg("-C").arg(dir).args(id).args(args).output().unwrap();
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    String::from_utf8_lossy(&out.stdout).trim().into()
}

fn commit(dir: &Path, file: &str, text: &str) {
    fs::write(dir.join(file), text).unwrap();
    git(dir, &["add", "-A"]);
    git(dir, &["commit", "-qm", "work"]);
}

/// Stays here when the test wants the core killed at this moment.
async fn moment(control: &Path, name: &str) {
    if fs::read_to_string(control.join("pause")).unwrap() == name && !control.join("at").exists() {
        fs::write(control.join("at"), "").unwrap();
        std::future::pending::<()>().await;
    }
}

impl Script {
    async fn play(&self, job: &Job) {
        let control = PathBuf::from(std::env::var_os("KILLED_CONTROL").unwrap());
        let follows = matches!(job.start, Start::Follow { .. });
        if job.rules.contains("You work on one post") {
            if !follows {
                let folder = PathBuf::from(quattro(job, &["branch"]).await.trim());
                fs::write(folder.join("b.txt"), "b\n").unwrap();
                commit(&folder, "a.txt", "1\n2\n3\n4\nfive\n");
                let together = fs::read_dir(folder.parent().unwrap()).unwrap().flatten().map(|e| e.path());
                let together = together.into_iter().find(|p| *p != folder).unwrap();
                commit(&together, "a.txt", "one\n2\n3\n4\n5\n");
                let project = PathBuf::from(fs::read_to_string(control.join("project")).unwrap());
                commit(&project, "a.txt", "1\n2\nthree\n4\n5\n");
            }
            quattro(job, &["done", "It works"]).await;
            moment(&control, "recorded piece").await;
        } else if !control.join("split").exists() {
            fs::write(control.join("split"), "").unwrap();
            quattro(job, &["hire", "kai", "helps"]).await;
            quattro(job, &["start", "One", "--to", "kai", "go"]).await;
        } else {
            quattro(job, &["solve", "All there"]).await;
            moment(&control, "recorded post").await;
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
            tokio::select! {
                () = self.play(job) => {}
                () = inbox.stopped() => {}
            }
            Ok(())
        })
    }

    fn park<'a>(&'a self, _: &'a Path, _: &'a str) -> Boxed<'a, ()> {
        Box::pin(async {})
    }
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "the process that the other tests kill"]
async fn core_to_kill() {
    let Some(home) = std::env::var_os("KILLED_HOME") else { return };
    let e = Arc::new(Script);
    quattro_core::core::serve(Path::new(&home), Engines { claude: e.clone(), codex: e.clone(), agy: e }).await.unwrap();
}

fn until<T>(what: &str, mut there: impl FnMut() -> Option<T>) -> T {
    let since = Instant::now();
    loop {
        if let Some(t) = there() {
            return t;
        }
        // (a folder in use is tried again after half a minute, and git takes its time on a busy computer)
        assert!(since.elapsed() < Duration::from_secs(180), "it never came: {what}");
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// With one client for all it is asked: a connection for each would use up the computer's ports.
struct Daemon(Child, Core, ureq::Agent);

impl Daemon {
    fn start(home: &Path, control: &Path) -> Self {
        let child = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "core_to_kill", "--ignored", "--nocapture"])
            .env("KILLED_HOME", home)
            .env("KILLED_CONTROL", control)
            .stdout(Stdio::null())
            .spawn()
            .unwrap();
        let id = child.id();
        let read = || serde_json::from_slice(&fs::read(home.join("core.json")).ok()?).ok();
        let core = until("the core", || read().filter(|c: &Core| c.pid == id));
        let agent = ureq::Agent::config_builder().http_status_as_error(false).proxy(None).build().new_agent();
        Self(child, core, agent)
    }

    fn ask(&self, path: &str, body: Option<Value>) -> Value {
        let agent = &self.2;
        let (url, auth) = (format!("{}{path}", self.1.url), format!("Bearer {}", self.1.token));
        let mut answer = match body {
            Some(b) => agent.post(url).header("authorization", auth).send_json(b),
            None => agent.get(url).header("authorization", auth).call(),
        }
        .unwrap();
        let text = answer.body_mut().read_to_string().unwrap();
        assert!(answer.status().is_success(), "{path}: {text}");
        serde_json::from_str(&text).unwrap()
    }

    fn rows(&self, post: i64) -> Sync {
        serde_json::from_value(self.ask(&format!("/sync?post={post}"), None)).unwrap()
    }

    /// Paths of the files under "Changes", with lines added and removed.
    fn changes(&self, query: &str) -> Vec<(String, u64, u64)> {
        let list = self.ask(&format!("/changes?{query}"), None);
        let number = |f: &Value, key: &str| f[key].as_u64().unwrap();
        let files = list["files"].as_array().unwrap().iter();
        files.map(|f| (f["path"].as_str().unwrap().into(), number(f, "added"), number(f, "removed"))).collect()
    }
}

impl Drop for Daemon {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

/// `pause NAME`: waits there once, when the test wants the core killed at this moment.
const PAUSE: &str = r#"#!/bin/sh
c='CONTROL'
pause() {
    [ "$(cat "$c/pause")" = "$1" ] && [ ! -e "$c/at" ] || return 0
    : > "$c/at"
    n=0
    while [ ! -e "$c/go" ] && [ $n -lt 300 ]; do sleep 0.1; n=$((n+1)); done
}
"#;

fn script(file: &Path, control: &Path, text: &str) {
    let control = control.to_string_lossy().replace('\\', "/");
    fs::write(file, PAUSE.replace("CONTROL", &control) + text).unwrap();
    #[cfg(unix)]
    fs::set_permissions(file, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
}

/// The core is killed at the moment and started again: the post is solved, everything is in, once, and seen.
fn killed(moment: &str) {
    let temp = tempfile::tempdir().unwrap();
    let [home, dir, control] = ["home", "app", "control"].map(|n| temp.path().join(n));
    for d in [&home, &dir, &control] {
        fs::create_dir(d).unwrap();
    }
    fs::write(control.join("pause"), moment).unwrap();
    fs::write(control.join("project"), dir.to_str().unwrap()).unwrap();
    git(&dir, &["init", "-q", "-b", "main"]);
    git(&dir, &["config", "core.autocrlf", "false"]);
    fs::write(dir.join(".gitattributes"), "a.txt merge=slow\n").unwrap();
    commit(&dir, "a.txt", "1\n2\n3\n4\n5\n");
    let hooks = dir.join(".git/hooks");
    fs::create_dir_all(&hooks).unwrap();
    // (what comes from the project has its line in it)
    let before = "grep -q three \"$1\" && pause 'before post' || pause 'before piece'\n\
        git merge-file \"$1\" \"$2\" \"$3\"\n";
    script(&hooks.join("driver"), &control, before);
    let driver = format!("sh '{}' %A %O %B", hooks.join("driver").to_string_lossy().replace('\\', "/"));
    git(&dir, &["config", "merge.slow.driver", &driver]);
    script(&hooks.join("post-merge"), &control, "[ -d .git ] && pause 'merged post' || pause 'merged piece'\n");
    let gone = r#"[ "$1" = committed ] || exit 0
while read -r old new ref; do
    case "$new $ref" in
        *[1-9a-f]*" refs/"*) ;;
        *" refs/heads/post-1/all") pause 'gone post' ;;
        *" refs/heads/post-1/"*) pause 'gone piece' ;;
    esac
done
"#;
    script(&hooks.join("reference-transaction"), &control, gone);

    let first = Daemon::start(&home, &control);
    let did = |body| first.ask("/do", Some(body))["id"].as_i64().unwrap();
    let project = did(json!({ "key": "project", "do": "project", "path": dir }));
    let post = did(json!({ "key": "post", "do": "post", "project": project, "body": "Do it" }));
    until(moment, || control.join("at").exists().then_some(()));
    drop(first);
    fs::write(control.join("go"), "").unwrap();

    let next = Daemon::start(&home, &control);
    let all = until("solved, and put away", || {
        let all = next.rows(post);
        let solved = all.rows.post.iter().any(|p| p.id.0 == post && p.state == PostState::Done);
        let away = fs::read_dir(home.join("work")).unwrap().count() == 0;
        (solved && away && git(&dir, &["branch", "--format=%(refname:short)"]) == "main").then_some(all)
    });
    assert_eq!(fs::read_to_string(dir.join("a.txt")).unwrap(), "one\n2\nthree\n4\nfive\n", "{moment}");
    assert!(dir.join("b.txt").exists(), "{moment}");
    assert_eq!(git(&dir, &["status", "--porcelain"]), "", "{moment}");
    let merges = git(&dir, &["log", "--merges", "--format=%s"]);
    let count = |what: &str| merges.lines().filter(|l| l.starts_with(what)).count();
    assert_eq!((merges.lines().count(), count("Merge post-1/all: ")), (2, 1), "{moment}: {merges}");
    let its = all.rows.work[0].branch.as_ref().unwrap_or_else(|| panic!("{moment}: the piece has no branch"));
    assert!(its.merged, "{moment}");
    assert_eq!((its.files, its.added, its.removed), (2, 2, 1), "{moment}");
    let of_piece = [("a.txt".into(), 1, 1), ("b.txt".into(), 1, 0)];
    assert_eq!(next.changes(&format!("work={}", all.rows.work[0].id.0)), of_piece, "{moment}");
    let of_post = [("a.txt".into(), 2, 2), ("b.txt".into(), 1, 0)];
    assert_eq!(next.changes(&format!("post={post}")), of_post, "{moment}");
}

#[test]
fn before_a_piece_goes_in() {
    killed("before piece");
}

#[test]
fn before_a_post_goes_in() {
    killed("before post");
}

#[test]
fn a_piece_is_in_and_that_is_not_written_down() {
    killed("merged piece");
}

#[test]
fn a_post_is_in_and_that_is_not_written_down() {
    killed("merged post");
}

#[test]
fn a_piece_is_done_and_its_folder_still_there() {
    killed("recorded piece");
}

#[test]
fn a_post_is_solved_and_its_folder_still_there() {
    killed("recorded post");
}

#[test]
fn while_a_pieces_branch_is_put_away() {
    killed("gone piece");
}

#[test]
fn while_a_posts_branch_is_put_away() {
    killed("gone post");
}
