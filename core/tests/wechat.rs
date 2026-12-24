//! The boss's phone against a WeChat that is made up: nothing here reaches Tencent.

use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::extract::{Query, State};
use axum::http::HeaderMap;
use axum::routing::{get, post};
use axum::{Json, Router};
use futures_util::{SinkExt, StreamExt};
use quattro_core::contract::{Core, WeChat, WeChatState};
use quattro_core::core::serve_with;
use quattro_core::engine::{Boxed, Engine, Engines, Inbox, Job, Report, Start};
use quattro_core::wechat::{Phone, ilink::ILink};
use serde_json::{Value, json};
use tokio_tungstenite::tungstenite::Message;

/// Tencent's side.
#[derive(Default)]
struct Fake {
    url: String,
    /// All the boss wrote; the cursor is how many of them were fetched.
    wrote: Vec<Value>,
    /// What arrived on the phone.
    sent: Vec<String>,
    /// It takes no more until the boss writes.
    closed: bool,
    /// It gives no QR code.
    down: bool,
    uploads: Vec<Vec<u8>>,
    /// The picture that arrived last, as WeChat names it.
    picture: Value,
}

const PICTURE: &[u8] = b"\x89PNG\r\n\x1a\n and more";

type Shared = Arc<Mutex<Fake>>;

async fn fake() -> Shared {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let shared = Arc::new(Mutex::new(Fake { url, ..Fake::default() }));
    let code = async |State(fake): State<Shared>| {
        let down = fake.lock().unwrap().down;
        let code = json!({ "qrcode": "q1", "qrcode_img_content": "https://example.invalid/q1" });
        if down { Err(axum::http::StatusCode::BAD_GATEWAY) } else { Ok(Json(code)) }
    };
    let app = Router::new()
        .route("/ilink/bot/get_bot_qrcode", post(code))
        .route("/ilink/bot/get_qrcode_status", get(scanned))
        .route("/ilink/bot/getupdates", post(updates))
        .route("/ilink/bot/sendmessage", post(message))
        .route("/ilink/bot/getuploadurl", post(async || Json(json!({ "upload_param": "u" }))))
        .route("/upload", post(upload))
        .route("/download", get(async |State(f): State<Shared>| f.lock().unwrap().uploads[0].clone()))
        .with_state(shared.clone());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    shared
}

async fn scanned(
    State(fake): State<Shared>,
    Query(q): Query<std::collections::HashMap<String, String>>,
) -> Json<Value> {
    Json(match q.get("verify_code").map(String::as_str) {
        Some("77") => json!({ "status": "confirmed", "bot_token": "secret-key", "ilink_user_id": "boss",
            "baseurl": fake.lock().unwrap().url }),
        _ => json!({ "status": "need_verifycode" }),
    })
}

async fn updates(State(fake): State<Shared>, headers: HeaderMap, Json(body): Json<Value>) -> Json<Value> {
    assert_eq!(headers["authorization"], "Bearer secret-key");
    let from: usize = body["get_updates_buf"].as_str().unwrap().parse().unwrap_or(0);
    for _ in 0..100 {
        let wrote = fake.lock().unwrap().wrote.clone();
        if wrote.len() > from {
            return Json(json!({ "ret": 0, "msgs": wrote[from..], "get_updates_buf": wrote.len().to_string() }));
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    Json(json!({ "ret": 0, "get_updates_buf": from.to_string() }))
}

async fn message(State(fake): State<Shared>, Json(body): Json<Value>) -> Json<Value> {
    let mut fake = fake.lock().unwrap();
    if fake.closed {
        return Json(json!({ "ret": -2 }));
    }
    assert_eq!(body["msg"]["context_token"], format!("ct{}", fake.wrote.len()), "of the boss's last message");
    let item = &body["msg"]["item_list"][0];
    let sent = match item["type"].as_i64() {
        Some(1) => item["text_item"]["text"].as_str().unwrap().into(),
        Some(2) => {
            fake.picture = item.clone();
            "a picture".into()
        }
        _ => format!("the file {}", item["file_item"]["file_name"].as_str().unwrap()),
    };
    fake.sent.push(sent);
    Json(json!({}))
}

async fn upload(State(fake): State<Shared>, body: axum::body::Bytes) -> ([(&'static str, &'static str); 1], ()) {
    fake.lock().unwrap().uploads.push(body.to_vec());
    ([("x-encrypted-param", "there")], ())
}

/// The boss writes; gives how many messages had arrived before.
fn write(fake: &Shared, from: &str, items: Value) -> usize {
    let mut fake = fake.lock().unwrap();
    fake.closed = false;
    let n = fake.wrote.len() + 1;
    fake.wrote.push(json!({ "message_id": 9_000_000_000_000_000_000_u64 + n as u64, "from_user_id": from,
        "message_type": 1, "context_token": format!("ct{n}"), "item_list": items }));
    fake.sent.len()
}

fn text(fake: &Shared, text: &str) -> usize {
    write(fake, "boss", json!([{ "type": 1, "text_item": { "text": text } }]))
}

/// The message number `n` on the phone.
async fn arrives(fake: &Shared, n: usize) -> String {
    for _ in 0..600 {
        if let Some(text) = fake.lock().unwrap().sent.get(n) {
            return text.clone();
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("message {n} never came: {:#?}", fake.lock().unwrap().sent);
}

/// Asks, solves or breaks, as the words that woke it say.
struct Script;

async fn quattro(job: &Job, args: &[&str]) {
    let out = tokio::process::Command::new(env!("CARGO_BIN_EXE_quattro"))
        .args(args)
        .env("QUATTRO_FORUM_URL", &job.url)
        .env("QUATTRO_FORUM_SESSION", &job.token)
        .output()
        .await
        .unwrap();
    assert!(out.status.success(), "{args:?}: {}", String::from_utf8_lossy(&out.stderr));
}

impl Engine for Script {
    fn run<'a>(
        &'a self,
        job: &'a Job,
        _: &'a mut Inbox,
        report: &'a (dyn Fn(Report) + Send + Sync),
    ) -> Boxed<'a, anyhow::Result<()>> {
        Box::pin(async move {
            let news = match &job.start {
                Start::Tell { engine_ref: Some(_), news, .. } => news,
                Start::Tell { whole, .. } => whole,
                Start::Follow { .. } => return Ok(()),
            };
            // (not the other posts)
            let news = news.split("# Other posts").next().unwrap_or_default();
            report(Report::HandedOver { engine_ref: job.token.clone(), origin: 1 });
            if news.contains(".jpg") {
                quattro(job, &["solve", "Seen"]).await;
            } else if news.contains("broken") {
                anyhow::bail!("the engine broke");
            } else if news.contains("which") {
                quattro(job, &["ask", "**Which** one?", "--option", "Round", "--option", "Square", "--best", "2"])
                    .await;
            } else if news.contains("draw") {
                let (url, auth) = (format!("{}/file?name=drawn.png", job.url), format!("Bearer {}", job.token));
                let file: Value = tokio::task::spawn_blocking(move || {
                    let agent = ureq::Agent::config_builder().proxy(None).build().new_agent();
                    let mut sent = agent.post(url).header("authorization", auth).send(PICTURE).unwrap();
                    serde_json::from_str(&sent.body_mut().read_to_string().unwrap()).unwrap()
                })
                .await?;
                quattro(job, &["solve", &format!("Drawn: ![drawn.png](quattro:file/{})", file["id"])]).await;
            } else {
                quattro(job, &["solve", "It is **done**"]).await;
            }
            Ok(())
        })
    }

    fn park<'a>(&'a self, _: &'a Path, _: &'a str) -> Boxed<'a, ()> {
        Box::pin(async {})
    }
}

struct Client(Core);

impl Client {
    async fn find(home: &Path) -> Self {
        for _ in 0..400 {
            if let Ok(core) = std::fs::read(home.join("core.json")) {
                return Self(serde_json::from_slice(&core).unwrap());
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        panic!("no core.json");
    }

    async fn ask(&self, path: &str, body: Option<Value>) -> Value {
        let (url, auth) = (format!("{}{path}", self.0.url), format!("Bearer {}", self.0.token));
        tokio::task::spawn_blocking(move || {
            let agent = ureq::Agent::config_builder().http_status_as_error(false).proxy(None).build().new_agent();
            let mut answer = match body {
                Some(b) => agent.post(url).header("authorization", auth).send_json(b),
                None => agent.get(url).header("authorization", auth).call(),
            }
            .unwrap();
            let text = answer.body_mut().read_to_string().unwrap();
            assert!(!text.contains("secret-key"));
            serde_json::from_str(&text).unwrap_or(Value::Null)
        })
        .await
        .unwrap()
    }

    async fn post(&self, project: i64, body: &str) -> i64 {
        let post = json!({ "key": body, "do": "post", "project": project, "body": body });
        self.ask("/do", Some(post)).await["id"].as_i64().unwrap()
    }

    async fn wechat(&self) -> WeChat {
        serde_json::from_value(self.ask("/wechat", None).await).unwrap()
    }

    async fn waits(&self, n: i64) {
        for _ in 0..400 {
            if self.wechat().await.waits == n {
                return;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        panic!("not {n}: {:?}", self.wechat().await);
    }

    /// The posts of these numbers are in these states.
    async fn posts(&self, states: &[(i64, &str)]) {
        let mut all = Value::Null;
        for _ in 0..400 {
            all = self.ask("/sync", None).await;
            let posts = all["rows"]["post"].as_array().unwrap();
            if states.iter().all(|(n, state)| posts.iter().any(|p| p["n"] == *n && p["state"] == *state)) {
                return;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        panic!("{all}");
    }

    async fn stands(&self, state: WeChatState) -> WeChat {
        for _ in 0..400 {
            let now = self.wechat().await;
            if now.state == state {
                return now;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        panic!("not {state:?}: {:?}", self.wechat().await);
    }
}

fn start(home: &Path, fake: &Shared) -> tokio::task::JoinHandle<anyhow::Result<bool>> {
    let url = fake.lock().unwrap().url.clone();
    let phone = Phone::new(ILink::at(&url, &url), Duration::from_millis(300), Duration::from_millis(300));
    let (home, e) = (home.to_path_buf(), Arc::new(Script));
    let engines = Engines { claude: e.clone(), codex: e.clone(), agy: e };
    tokio::spawn(async move { serve_with(&home, engines, phone).await })
}

#[tokio::test(flavor = "multi_thread")]
async fn the_boss_goes_on_from_the_phone() {
    let (home, folder, fake) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap(), fake().await);
    let mut core = start(home.path(), &fake);
    let mut c = Client::find(home.path()).await;
    let forum = folder.path().join("forum");
    std::fs::create_dir(&forum).unwrap();
    let project =
        c.ask("/do", Some(json!({ "key": "p", "do": "project", "path": forum }))).await["id"].as_i64().unwrap();
    // solved before the phone was there: no news
    c.post(project, "early").await;
    c.posts(&[(1, "done")]).await;

    assert_eq!(c.wechat().await.state, WeChatState::None);
    fake.lock().unwrap().down = true;
    c.ask("/wechat", Some(json!({ "do": "connect", "lang": "zh" }))).await;
    while c.wechat().await.state == WeChatState::Starting {
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let failed = c.wechat().await;
    assert_eq!((failed.state, failed.error.as_deref()), (WeChatState::None, Some("微信没有接受这次连接，请重试。")));
    fake.lock().unwrap().down = false;
    c.ask("/wechat", Some(json!({ "do": "connect", "lang": "en" }))).await;
    c.stands(WeChatState::Code).await;
    c.ask("/wechat", Some(json!({ "do": "code", "code": " 77 " }))).await;
    c.stands(WeChatState::On).await;

    // nothing may be sent before the boss wrote once; that much is told on the page
    let icon = c.post(project, "which icon").await;
    c.waits(1).await;
    text(&fake, ".");
    let asked = arrives(&fake, 0).await;
    assert_eq!(asked, "❓【forum #2】which icon\nWhich one?\nA. Round\nB. Square (recommended)");

    // the letter answers, and the post solved by it is told; a stranger is not listened to
    write(&fake, "stranger", json!([{ "type": 1, "text_item": { "text": "a" } }]));
    let n = text(&fake, "b：but smaller");
    assert_eq!(arrives(&fake, n).await, "→ 【forum #2】taken as the answer: B. Square");
    assert_eq!(arrives(&fake, n + 1).await, "✅【forum #2】which icon\nIt is done");
    let rows = c.ask(&format!("/sync?post={icon}"), None).await;
    let answer = rows["rows"]["comment"].as_array().unwrap().iter().find(|c| c["body"] == "but smaller");
    assert!(answer.is_some_and(|a| a["author"].is_null()), "{rows}");

    // a quote takes it back up, and it is told again once it is solved again
    let quote = json!([{ "type": 1, "text_item": { "text": "still blurred" },
        "ref_msg": { "message_item": { "text_item": { "text": "✅【forum #2】which icon\nIt is done" } } } }]);
    let n = write(&fake, "boss", quote);
    assert_eq!(arrives(&fake, n).await, "→ 【forum #2】said");
    assert_eq!(arrives(&fake, n + 1).await, "✅【forum #2】which icon\nIt is done");

    // the window in front: quiet, until it is left
    let live = format!("{}/live?token={}", c.0.url.replace("http", "ws"), c.0.token);
    let (mut socket, _) = tokio_tungstenite::connect_async(live).await.unwrap();
    let watch = |front| {
        let watch = json!({ "db": null, "since": 0, "post": null, "post_since": 0, "front": front });
        Message::text(watch.to_string())
    };
    socket.send(watch(true)).await.unwrap();
    socket.next().await.unwrap().unwrap();
    let n = fake.lock().unwrap().sent.len();
    c.post(project, "broken pipe").await;
    c.post(project, "which colour").await;
    c.posts(&[(3, "halted"), (4, "asking")]).await;
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert_eq!(fake.lock().unwrap().sent.len(), n);
    socket.send(watch(false)).await.unwrap();
    let both = arrives(&fake, n).await;
    assert!(both.starts_with("❓【forum #4】which colour") && both.contains("⏸【forum #3】broken pipe"), "{both}");

    // two wait: the text is kept until its post is named
    let n = text(&fake, "A");
    let which = arrives(&fake, n).await;
    assert!(which.starts_with("Not sent yet") && which.contains("【forum #3】broken pipe"), "{which}");
    let n = text(&fake, "#4 B");
    let word = "→ 【forum #4】taken as the answer: B. Square\nWhat you wrote before was not sent: A";
    assert_eq!(arrives(&fake, n).await, word);
    assert_eq!(arrives(&fake, n + 1).await, "✅【forum #4】which colour\nIt is done");

    // WeChat takes no more: it waits for the boss, also through a new core, and nothing comes twice
    fake.lock().unwrap().closed = true;
    let n = fake.lock().unwrap().sent.len();
    c.post(project, "draw it").await;
    c.waits(1).await;
    c.ask("/quit", Some(json!({}))).await;
    core.await.unwrap().unwrap();
    let _ = std::fs::remove_file(home.path().join("core.json"));
    core = start(home.path(), &fake);
    c = Client::find(home.path()).await;
    text(&fake, "。");
    assert_eq!(arrives(&fake, n).await, "✅【forum #5】draw it\nDrawn: [picture: drawn.png]");
    assert_eq!(arrives(&fake, n + 1).await, "a picture");
    assert_eq!(fake.lock().unwrap().uploads.len(), 1);

    // sent back alone it goes where the boss wrote last, and is the same picture
    let picture = fake.lock().unwrap().picture.clone();
    let n = write(&fake, "boss", json!([picture]));
    assert_eq!(arrives(&fake, n).await, "→ 【forum #4】said");
    assert_eq!(arrives(&fake, n + 1).await, "✅【forum #4】which colour\nSeen");
    let mut files = std::fs::read_dir(home.path().join("files")).unwrap().map(|f| f.unwrap().path());
    let jpg = files.find(|f| f.extension().is_some_and(|e| e == "jpg")).unwrap();
    assert_eq!(std::fs::read(jpg).unwrap(), PICTURE);

    // the short list
    let n = text(&fake, "?");
    let list = arrives(&fake, n).await;
    assert!(list.starts_with("Waiting for you:\n【forum #3】broken pipe\nstopped"), "{list}");

    // off: what is written meanwhile is not carried out later
    c.ask("/wechat", Some(json!({ "do": "off" }))).await;
    let n = fake.lock().unwrap().sent.len();
    write_at(&fake, "+ too late", 5);
    c.ask("/wechat", Some(json!({ "do": "on", "lang": "zh" }))).await;
    text(&fake, "+ 新的一帖");
    assert_eq!(arrives(&fake, n).await, "→ 【forum #6】开了新帖");
    assert_eq!(arrives(&fake, n + 1).await, "✅【forum #6】新的一帖\nIt is done");

    // a removed project is out of it: not listed, not found, and nothing new goes there
    let n = fake.lock().unwrap().sent.len();
    c.ask("/do", Some(json!({ "key": "gone", "do": "remove", "project": project, "stop": true }))).await;
    text(&fake, "?");
    assert_eq!(arrives(&fake, n).await, "没有在等您的。");
    text(&fake, "/forum 再来");
    assert_eq!(arrives(&fake, n + 1).await, "还没有项目，请先在电脑上加一个。");
    text(&fake, "再来");
    assert_eq!(arrives(&fake, n + 2).await, "还没有项目，请先在电脑上加一个。");

    c.ask("/wechat", Some(json!({ "do": "disconnect" }))).await;
    assert_eq!(c.wechat().await.state, WeChatState::None);
    core.abort();
}

fn write_at(fake: &Shared, words: &str, at: i64) {
    text(fake, words);
    fake.lock().unwrap().wrote.last_mut().unwrap()["create_time_ms"] = json!(at);
}
