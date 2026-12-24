//! A stdio app-server behind the real holder. Dropping the engine task leaves only the
//! persisted handoff and transcript for the next task.

use std::io::{BufRead, Write};
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use quattro_core::contract::{Ms, Tokens};
use quattro_core::engine::fault::Fault;
use quattro_core::engine::{Engine, Inbox, Incoming, Job, Report, Sent, Start, codex::Codex, hold::Held};
use quattro_core::model::Again;
use serde_json::{Value, json};
use tokio::sync::mpsc::{UnboundedSender, unbounded_channel};

#[test]
#[ignore = "subprocess of the protocol test"]
fn stand_in() {
    let send = |v: Value| writeln!(std::io::stdout(), "{v}").unwrap();
    let note = |method: &str, params: Value| send(json!({"method":method,"params":params}));
    let mut turn = 0;
    let end =
        |id: String, status: &str| note("turn/completed", json!({"threadId":"s","turn":{"id":id,"status":status}}));
    let mut calls = std::fs::OpenOptions::new().create(true).append(true).open("calls").unwrap();
    for line in std::io::stdin().lock().lines().map_while(Result::ok) {
        let v: Value = serde_json::from_str(&line).unwrap();
        if v.get("method").is_none() {
            assert_eq!(v["error"]["code"], -32601);
            note(
                "item/completed",
                json!({"threadId":"s","item":{"type":"agentMessage","id":"news","text":"Got the news","phase":"commentary"}}),
            );
            continue;
        }
        let method = v["method"].as_str().unwrap();
        let p = &v["params"];
        let ok = |result: Value| send(json!({"id":v["id"],"result":result}));
        match method {
            "initialize" if Path::new("slow").exists() => std::thread::sleep(Duration::from_secs(60)),
            "initialize" => ok(json!({})),
            "initialized" => {}
            "thread/start" | "thread/resume" => {
                assert_eq!(p["developerInstructions"], "session rules");
                assert_eq!(p["model"], "test-model");
                assert_eq!(std::env::var("QUATTRO_FORUM_SESSION").unwrap(), "test-session");
                assert!(std::env::split_paths(&std::env::var_os("PATH").unwrap()).next().unwrap().ends_with("bin"));
                if method == "thread/resume" {
                    assert_eq!(p["threadId"], "s");
                }
                writeln!(calls, "{method}").unwrap();
                ok(json!({"thread":{"id":"s"}}));
            }
            "thread/name/set" => ok(json!({})),
            "account/rateLimits/read" => {
                ok(json!({"rateLimits":{"primary":{"usedPercent":100,"resetsAt":7},"secondary":null}}));
            }
            "turn/start" => {
                turn += 1;
                let id = format!("t{turn}");
                let text = p["input"][0]["text"].as_str().unwrap();
                // (one that starts with what came too late for the last turn has that one's folder)
                assert!(text == "raced" || p["cwd"].as_str().unwrap().ends_with("piece"), "in its piece's folder");
                writeln!(calls, "start {text}").unwrap();
                if text == "unanswered" {
                    continue;
                }
                ok(json!({"turn":{"id":id}}));
                note("turn/started", json!({"threadId":"s","turn":{"id":id}}));
                note("item/agentMessage/delta", json!({"threadId":"s","turnId":id,"itemId":id,"delta":"Working"}));
                note("item/started", json!({"threadId":"s","item":{"type":"commandExecution","id":"c"}}));
                let total =
                    json!({"inputTokens":1000+120*turn,"cachedInputTokens":500+100*turn,"outputTokens":50+2*turn});
                let last = json!({"inputTokens":120,"cachedInputTokens":100,"outputTokens":2});
                note("thread/tokenUsage/updated", json!({"threadId":"s","tokenUsage":{"total":total,"last":last}}));
                if let Some(info) = text.strip_prefix("fail ") {
                    let error =
                        json!({"message":"it failed","codexErrorInfo":serde_json::from_str::<Value>(info).unwrap()});
                    note("error", json!({"threadId":"s","error":{"message":"Reconnecting... 1/5"},"willRetry":true}));
                    note("turn/completed", json!({"threadId":"s","turn":{"id":id,"status":"failed","error":error}}));
                } else if !text.contains("wait") {
                    let last = json!({"type":"agentMessage","id":"last","text":"done","phase":"final_answer"});
                    note("item/started", json!({"threadId":"s","item":last}));
                    note("item/completed", json!({"threadId":"s","item":last}));
                    end(id, "completed");
                }
            }
            "turn/steer" => {
                assert_eq!(p["expectedTurnId"], format!("t{turn}"));
                let text = p["input"][0]["text"].as_str().unwrap();
                writeln!(calls, "steer {text}").unwrap();
                if text == "unanswered" {
                    continue;
                } else if text == "raced" {
                    end(format!("t{turn}"), "completed");
                    send(json!({"id":v["id"],"error":{"code":-32600,"message":"no active turn to steer"}}));
                } else {
                    ok(json!({}));
                    // Request and response ids belong to separate directions.
                    send(json!({"id":10,"method":"item/tool/requestUserInput","params":{}}));
                }
            }
            "turn/interrupt" => {
                ok(json!({}));
                end(format!("t{turn}"), "interrupted");
            }
            _ => panic!("{method}"),
        }
    }
}

struct Going {
    inbox: UnboundedSender<Incoming>,
    task: tokio::task::JoinHandle<anyhow::Result<()>>,
    reports: Arc<Mutex<Vec<Report>>>,
}

#[path = "codex/interrupt.rs"]
mod interrupt;

fn run(home: &Path, start: Start) -> Going {
    let args = ["--ignored", "--exact", "stand_in", "--nocapture"];
    let command = std::iter::once(std::env::current_exe().unwrap().into()).chain(args.map(Into::into)).collect();
    let engine = Codex { command: Some(command) };
    let job = Job {
        dir: home.join("session"),
        cwd: home.join("project"),
        place: home.join("piece"),
        work: home.join("work"),
        bin: home.join("bin"),
        name: "test".into(),
        model: Some("test-model".into()),
        rules: "session rules".into(),
        url: "http://127.0.0.1:1".into(),
        token: "test-session".into(),
        start,
    };
    let (inbox, incoming) = unbounded_channel();
    let mut incoming = Inbox::from(incoming);
    let reports = Arc::new(Mutex::new(Vec::new()));
    let seen = reports.clone();
    let task = tokio::spawn(async move { engine.run(&job, &mut incoming, &|r| seen.lock().unwrap().push(r)).await });
    Going { inbox, task, reports }
}

impl Going {
    async fn hear(&self, expected: Report) {
        tokio::time::timeout(Duration::from_secs(20), async {
            while !self.reports.lock().unwrap().contains(&expected) {
                assert!(!self.task.is_finished(), "engine ended early");
                tokio::time::sleep(Duration::from_millis(40)).await;
            }
        })
        .await
        .unwrap();
    }
    fn news(&self, text: &str) {
        self.inbox.send(Incoming::More { wakes: vec![1], text: text.into() }).unwrap();
    }
    async fn finish(self) -> Vec<Report> {
        tokio::time::timeout(Duration::from_secs(20), self.task).await.unwrap().unwrap().unwrap();
        self.reports.lock().unwrap().clone()
    }
}

fn home() -> tempfile::TempDir {
    let temp = tempfile::tempdir().unwrap();
    for dir in ["bin", "project", "session"] {
        std::fs::create_dir(temp.path().join(dir)).unwrap();
    }
    let exe = Path::new(env!("CARGO_BIN_EXE_quattro"));
    std::fs::copy(exe, temp.path().join("bin").join(exe.file_name().unwrap())).unwrap();
    temp
}

#[tokio::test(flavor = "multi_thread")]
async fn a_failed_turn_says_what_it_waits_for() {
    let temp = home();
    for (info, again) in [
        (r#"{"responseStreamDisconnected":{"httpStatusCode":null}}"#, Again::Away),
        (r#""usageLimitExceeded""#, Again::Quota(Ms(7000))),
        (r#""unauthorized""#, Again::Once),
    ] {
        let run =
            run(temp.path(), Start::Tell { engine_ref: None, news: String::new(), whole: format!("fail {info}") });
        let over = tokio::time::timeout(Duration::from_secs(20), run.task).await.unwrap().unwrap();
        assert_eq!(over.unwrap_err().downcast::<Fault>().unwrap(), Fault { why: "it failed".into(), again });
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn one_that_is_stopped_while_it_starts_does_not_work() {
    let temp = home();
    let (slow, calls) = (temp.path().join("project/slow"), temp.path().join("project/calls"));
    std::fs::write(&slow, "").unwrap();
    // before the conversation is open, and before Codex says that the turn began
    for text in ["work", "unanswered"] {
        let run = run(temp.path(), Start::Tell { engine_ref: None, news: String::new(), whole: text.into() });
        let there = || std::fs::read_to_string(&calls).is_ok_and(|c| text == "work" || c.contains("start unanswered"));
        while !there() {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        run.inbox.send(Incoming::Stop).unwrap();
        let asked = std::time::Instant::now();
        run.hear(Report::Stopped).await;
        assert!(asked.elapsed() < Duration::from_secs(5), "{:?}", asked.elapsed());
        run.finish().await;
        assert!(Held::find(&temp.path().join("session")).await.is_none());
        let _ = std::fs::remove_file(&slow);
    }
    assert_eq!(std::fs::read_to_string(&calls).unwrap(), "thread/start\nstart unanswered\n");
}

/// A core that ended between writing down that it hands the message over and doing so.
#[tokio::test(flavor = "multi_thread")]
async fn what_came_later_is_not_given_without_the_first_message() {
    let temp = home();
    let first = run(temp.path(), Start::Tell { engine_ref: None, news: String::new(), whole: "wait".into() });
    first.hear(Report::Says("Working".into())).await;
    let Report::HandedOver { engine_ref, .. } = first.reports.lock().unwrap()[0].clone() else { panic!() };
    let origin = std::fs::metadata(temp.path().join("session/held.log")).unwrap().len();
    first.task.abort();
    let next = run(temp.path(), Start::Follow { engine_ref, origin, sent: vec![] });
    next.inbox.send(Incoming::More { wakes: vec![2], text: "second".into() }).unwrap();
    let over = tokio::time::timeout(Duration::from_secs(20), next.task).await.unwrap().unwrap();
    assert_eq!(over.unwrap_err().downcast::<Fault>().unwrap().again, Again::Unstarted, "both are told again");
    assert_eq!(std::fs::read_to_string(temp.path().join("project/calls")).unwrap(), "thread/start\nstart wait\n");
}

#[tokio::test(flavor = "multi_thread")]
async fn only_what_never_came_is_given_again() {
    let temp = home();
    let home = temp.path();
    let first = run(home, Start::Tell { engine_ref: None, news: String::new(), whole: "wait".into() });
    first.hear(Report::Says("Working".into())).await;
    first.news("one");
    first.hear(Report::Took(vec![1])).await;
    let Report::HandedOver { engine_ref, origin } = first.reports.lock().unwrap()[0].clone() else { panic!() };
    first.task.abort();
    let sent = |wake, text: &str| Sent { wakes: vec![wake], text: text.into() };
    let sent = vec![sent(1, "one"), sent(2, "two")];
    let next = run(home, Start::Follow { engine_ref, origin, sent });
    next.inbox.send(Incoming::More { wakes: vec![3], text: "three".into() }).unwrap();
    next.hear(Report::Heard).await;
    next.hear(Report::Took(vec![3])).await;
    next.inbox.send(Incoming::Stop).unwrap();
    let reports = next.finish().await;
    let took: Vec<_> = reports.into_iter().filter(|r| matches!(r, Report::Took(_))).collect();
    assert_eq!(took, [1, 2, 3].map(|w| Report::Took(vec![w])));
    let calls = std::fs::read_to_string(home.join("project/calls")).unwrap();
    let calls: Vec<_> = calls.lines().collect();
    assert_eq!(calls[..3], ["thread/start", "start wait", "steer one"]);
    assert!(calls[3].starts_with("steer You may have seen this already"), "{calls:?}");
    assert_eq!(calls[4..], ["", "two", "steer three"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn the_same_turn_is_steered_adopted_and_stopped() {
    let temp = home();
    let home = temp.path();
    let first = run(home, Start::Tell { engine_ref: None, news: "new".into(), whole: "wait".into() });
    first.hear(Report::Says("Working".into())).await;
    let reports = first.reports.lock().unwrap().clone();
    let Report::HandedOver { engine_ref, origin } = &reports[0] else { panic!("no handoff") };
    first.task.abort();
    let follow = || Start::Follow { engine_ref: engine_ref.clone(), origin: *origin, sent: vec![] };
    let next = run(home, follow());
    next.news("more");
    next.hear(Report::Says("Got the news".into())).await;
    next.inbox.send(Incoming::Stop).unwrap();
    let reports = next.finish().await;
    assert!(reports.contains(&Report::Used(Tokens { input: 20, cached: 100, output: 2 })));
    assert!(reports.contains(&Report::Took(vec![1])));
    assert!(Held::find(&home.join("session")).await.is_none());

    // A core that missed the last response can read it even after the holder is gone.
    run(home, follow()).finish().await;
    let next = run(
        home,
        Start::Tell { engine_ref: Some(engine_ref.clone()), news: "wait again".into(), whole: "wrong".into() },
    );
    next.hear(Report::Says("Working".into())).await;
    next.news("raced");
    let reports = next.finish().await;
    assert!(reports.contains(&Report::Used(Tokens { input: 40, cached: 200, output: 4 })));
    assert_eq!(reports.iter().filter(|r| **r == Report::Took(vec![1])).count(), 1, "by the start instead");
    assert!(!reports.contains(&Report::Says("done".into())), "its last word is not progress: {reports:?}");
    let calls = std::fs::read_to_string(home.join("project/calls")).unwrap();
    assert_eq!(
        calls.lines().collect::<Vec<_>>(),
        ["thread/start", "start wait", "steer more", "thread/resume", "start wait again", "steer raced", "start raced"]
    );
    assert!(Held::find(&home.join("session")).await.is_none());
}
