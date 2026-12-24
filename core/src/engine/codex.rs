//! Codex app-server speaks JSON over stdio. The holder records both directions so a new core
//! can follow the original turn, including a completion received while the core was down.

use std::collections::BTreeMap;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use anyhow::{Context, Result, anyhow, bail};
use serde_json::{Value, json};

use super::fault::{Fault, USED_UP};
use super::hold::{self, Held};
use super::transcript::{read_new, str_at};
use super::{Boxed, Engine, GIVEN, Inbox, Incoming, Job, Report, Sent, Start, never_given, path};
use crate::contract::Tokens;
use crate::model::plain_line;

#[derive(Default)]
pub struct Codex {
    /// The app-server command, overridden by the protocol test.
    pub command: Option<Vec<OsString>>,
}

const ANSWER: Duration = Duration::from_secs(90);
const TICK: Duration = Duration::from_millis(120);

impl Engine for Codex {
    fn run<'a>(
        &'a self,
        job: &'a Job,
        inbox: &'a mut Inbox,
        report: &'a (dyn Fn(Report) + Send + Sync),
    ) -> Boxed<'a, Result<()>> {
        Box::pin(async move {
            let mut turn = Turn::default();
            let (mut held, mut log, thread) = match &job.start {
                Start::Follow { engine_ref, origin, sent } => {
                    turn.unsure = sent.clone();
                    (Held::find(&job.dir).await, Log::new(&job.dir, *origin), engine_ref.clone())
                }
                Start::Tell { engine_ref, news, whole } => {
                    let ready = async {
                        self.park(&job.dir, "").await;
                        let mut held = self.launch(job).await?;
                        let mut log = Log::new(&job.dir, 0);
                        match open(&mut held, &mut log, job, engine_ref.as_deref()).await {
                            Ok(opened) => Ok((held, log, opened)),
                            Err(e) => {
                                held.end(&job.dir).await;
                                Err(e)
                            }
                        }
                    };
                    let Some(ready) = inbox.unless_stopped(ready).await else {
                        report(Report::Stopped);
                        self.park(&job.dir, "").await;
                        return Ok(());
                    };
                    let (mut held, log, (thread, resumed)) = ready?;
                    let text = if resumed { news } else { whole };
                    // Write the handoff first. If the core dies before giving the request, the next core
                    // sees no turn/start and returns the wake-ups for retry. No prompt is sent twice.
                    report(Report::HandedOver { engine_ref: thread.clone(), origin: log.offset });
                    // (each time: a turn's folder holds for those after it)
                    let mut start = input(&thread, text);
                    start["cwd"] = json!(job.place);
                    if let Err(e) = give(&mut held, START_ID, "turn/start", start).await {
                        held.end(&job.dir).await;
                        return Err(e);
                    }
                    (Some(held), log, thread)
                }
            };
            let result = follow(&job.start, &mut held, &mut log, &thread, turn, inbox, report).await;
            if let Some(held) = held {
                held.end(&job.dir).await;
            }
            result
        })
    }

    fn park<'a>(&'a self, dir: &'a Path, _: &'a str) -> Boxed<'a, ()> {
        Box::pin(async move {
            if let Some(held) = Held::find(dir).await {
                held.end(dir).await
            }
        })
    }
}

impl Codex {
    async fn launch(&self, job: &Job) -> Result<Held> {
        std::fs::create_dir_all(&job.dir)?;
        let shell = path::user("codex").await;
        let command = match &self.command {
            Some(cmd) => cmd.clone(),
            None => {
                let codex = path::working("codex", &shell.path).await.context("Codex is not installed")?;
                let args = shell.args.iter().map(OsString::from);
                [codex.into(), "app-server".into()].into_iter().chain(args).collect()
            }
        };
        let path = std::env::join_paths(std::iter::once(job.bin.clone()).chain(std::env::split_paths(&shell.path)))?;
        let mut env = shell.vars;
        env.extend([
            ("PATH", path),
            ("QUATTRO_FORUM_URL", job.url.clone().into()),
            ("QUATTRO_FORUM_SESSION", job.token.clone().into()),
        ]);
        Held::start(&job.bin, &job.dir, &job.cwd, &env, "codex", &command).await.context("starting Codex")
    }
}

struct Log {
    path: PathBuf,
    offset: u64,
}

impl Log {
    fn new(dir: &Path, offset: u64) -> Self {
        Self { path: hold::transcript(dir), offset }
    }

    fn read(&mut self) -> impl Iterator<Item = (bool, Value)> {
        read_new(&self.path, &mut self.offset).into_iter().filter_map(|line| {
            let (mark, text) = line.split_once(' ')?;
            if !matches!(mark, "<" | ">") {
                return None;
            }
            Some((mark == ">", serde_json::from_str(text).ok()?))
        })
    }

    async fn call(&mut self, held: &mut Held, id: i64, method: &str, params: Value) -> Result<Result<Value, String>> {
        give(held, id, method, params).await?;
        tokio::time::timeout(ANSWER, async {
            loop {
                for (sent, v) in self.read() {
                    if !sent && v.get("id").is_some() && v.get("method").is_some() {
                        held.give(&unsupported(&v)).await?;
                    } else if !sent && v["id"] == id {
                        if let Some(err) = v.get("error") {
                            return Ok(Err(error(err)));
                        }
                        return Ok(Ok(v["result"].clone()));
                    }
                }
                tokio::select! {
                    () = held.gone() => bail!("Codex ended during {method}"),
                    () = tokio::time::sleep(Duration::from_millis(25)) => {}
                }
            }
        })
        .await
        .map_err(|_| Fault::away(format!("Codex did not answer {method}")))?
    }
}

fn unsupported(request: &Value) -> String {
    json!({"id":request["id"],"error":{"code":-32601,"message":"This member command is unavailable"}}).to_string()
}

fn error(err: &Value) -> String {
    err["message"].as_str().map(|s| plain_line(s, 300)).unwrap_or_else(|| "Codex refused the request".into())
}

async fn give(held: &mut Held, id: i64, method: &str, params: Value) -> Result<()> {
    Ok(held.give(&json!({"id":id,"method":method,"params":params}).to_string()).await?)
}

pub(super) fn hello() -> Value {
    json!({"clientInfo":{"name":"quattro","version":env!("CARGO_PKG_VERSION")}})
}

async fn open(held: &mut Held, log: &mut Log, job: &Job, thread: Option<&str>) -> Result<(String, bool)> {
    log.call(held, 1, "initialize", hello()).await?.map_err(|e| anyhow!(e))?;
    held.give(r#"{"method":"initialized"}"#).await?;
    let path = std::env::join_paths(
        std::iter::once(job.bin.clone()).chain(std::env::split_paths(&path::user("codex").await.path)),
    )?;
    let mut params = json!({"cwd":job.cwd,"developerInstructions":job.rules, "approvalPolicy":"never","sandbox":"danger-full-access",
        "config":{"shell_environment_policy":{"set":{"PATH":path.to_string_lossy(),"QUATTRO_FORUM_URL":job.url,"QUATTRO_FORUM_SESSION":job.token}}}});
    if let Some(model) = &job.model {
        params["model"] = model.clone().into();
    }
    if let Some(thread) = thread {
        let mut resume = params.clone();
        resume["threadId"] = thread.into();
        resume["excludeTurns"] = true.into();
        match log.call(held, 2, "thread/resume", resume).await? {
            Ok(_) => return Ok((thread.to_string(), true)),
            Err(e) if e.contains("not found") || e.contains("no rollout") => {}
            Err(e) => bail!("resuming Codex: {e}"),
        }
    }
    let result = log.call(held, 3, "thread/start", params).await?.map_err(|e| anyhow!(e))?;
    let thread = str_at(&result, "/thread/id").context("Codex returned no thread")?.to_string();
    let _ = log.call(held, 4, "thread/name/set", json!({"threadId":thread,"name":job.name})).await?;
    Ok((thread, false))
}

const START_ID: i64 = 10;
const NOT_GIVEN: &str = "Quattro stopped before sending the Codex turn";
fn input(thread: &str, text: &str) -> Value {
    json!({"threadId":thread,"input":[{"type":"text","text":text,"text_elements":[]}]})
}

/// Reconstructed from the run's offset, including requests sent by the preceding core.
#[derive(Default)]
struct Turn {
    next: i64,
    requests: BTreeMap<String, String>,
    start: i64,
    id: Option<String>,
    steer: Option<(i64, Value)>,
    late: Option<Value>,
    /// What an earlier core gave during the run, until its request shows here; then the wake-ups in the last such
    /// request, and those in the ones before it: the next was only sent once they were accepted.
    unsure: Vec<Sent>,
    found: Vec<i64>,
    taken: Vec<i64>,
    stopped: bool,
    /// With an error's kind, as Codex calls it.
    ended: Option<Result<(), (String, Value)>>,
    /// The last text and its item, and whether it is known not to be the turn's last.
    said: String,
    item: String,
    on_the_way: bool,
    baseline: Option<Tokens>,
    used: Tokens,
}

impl Turn {
    /// The text that is written now.
    fn text(&mut self, item: &Value) {
        let id = item["id"].as_str().unwrap_or_default();
        if self.item != id {
            self.item = id.into();
            self.said.clear();
            self.on_the_way = false;
        }
        self.on_the_way |= item["phase"] == "commentary";
    }

    fn line(&mut self, sent: bool, v: &Value, thread: &str) {
        let p = &v["params"];
        let method = v["method"].as_str().unwrap_or("");
        if v.get("id").is_some() {
            let key = v["id"].to_string();
            if !sent && !method.is_empty() {
                self.requests.insert(key, unsupported(v));
                return;
            }
            if sent && method.is_empty() {
                self.requests.remove(&key);
                return;
            }
        }
        if sent {
            let Some(id) = v["id"].as_i64() else { return };
            self.next = self.next.max(id + 1);
            let text = str_at(p, "/input/0/text").unwrap_or_default();
            if let Some(i) = self.unsure.iter().position(|s| text.contains(&s.text)) {
                let wakes = self.unsure.remove(i).wakes;
                self.taken.extend(std::mem::replace(&mut self.found, wakes));
            }
            match method {
                "turn/start" => {
                    self.id = None;
                    self.ended = None;
                    self.start = id;
                    self.late = None;
                }
                "turn/steer" => self.steer = Some((id, p.clone())),
                "turn/interrupt" => self.stopped = true,
                _ => {}
            }
            return;
        }
        if let Some(id) = v["id"].as_i64() {
            if id == self.start {
                if let Some(e) = v.get("error") {
                    self.ended = Some(Err((error(e), Value::Null)));
                }
                if let Some(turn) = str_at(v, "/result/turn/id") {
                    self.id = Some(turn.to_string());
                }
            }
            if self.steer.as_ref().is_some_and(|(s, _)| *s == id) {
                let (_, mut p) = self.steer.take().unwrap();
                if v.get("error").is_some() {
                    // It ended between receiving news and steering. Start another turn with that news.
                    p.as_object_mut().unwrap().remove("expectedTurnId");
                    self.late = Some(p);
                }
            }
            return;
        }
        if p["threadId"].as_str() != Some(thread) {
            return;
        }
        match method {
            "turn/started" => self.id = str_at(p, "/turn/id").map(String::from),
            "turn/completed" if str_at(p, "/turn/id") == self.id.as_deref() => {
                self.ended = Some(match str_at(p, "/turn/status") {
                    Some("completed") => Ok(()),
                    Some("interrupted") if self.stopped => Ok(()),
                    _ => {
                        let why = str_at(p, "/turn/error/message").unwrap_or("Codex did not complete the turn");
                        Err((why.to_string(), p["turn"]["error"]["codexErrorInfo"].clone()))
                    }
                });
            }
            // (it waits for the network by itself)
            "error" if p["willRetry"] == true => {
                self.said = str_at(p, "/error/message").unwrap_or_default().into();
                (self.item, self.on_the_way) = (String::new(), true);
            }
            // (what follows a text tells it too: Codex may leave the phase out)
            "item/started" if !matches!(p["item"]["type"].as_str(), Some("agentMessage" | "userMessage")) => {
                self.on_the_way = true;
            }
            "item/started" if p["item"]["type"] == "agentMessage" => self.text(&p["item"]),
            "item/agentMessage/delta" => {
                self.text(&json!({ "id": p["itemId"] }));
                if let Some(delta) = p["delta"].as_str() {
                    self.said.push_str(delta);
                }
            }
            "item/completed" if p["item"]["type"] == "agentMessage" => {
                self.text(&p["item"]);
                if let Some(text) = str_at(p, "/item/text") {
                    self.said = text.into();
                }
            }
            "thread/tokenUsage/updated" => {
                let u = &p["tokenUsage"];
                if u["total"].is_object() && u["last"].is_object() {
                    let total = tokens(&u["total"]);
                    let baseline = self.baseline.get_or_insert_with(|| difference(total, tokens(&u["last"])));
                    self.used = difference(total, *baseline);
                }
            }
            _ => {}
        }
    }
}

fn tokens(v: &Value) -> Tokens {
    let get = |k: &str| v[k].as_i64().unwrap_or(0);
    let cached = get("cachedInputTokens");
    Tokens { input: (get("inputTokens") - cached).max(0), cached, output: get("outputTokens") }
}
fn difference(a: Tokens, b: Tokens) -> Tokens {
    Tokens {
        input: (a.input - b.input).max(0),
        cached: (a.cached - b.cached).max(0),
        output: (a.output - b.output).max(0),
    }
}

async fn follow(
    start: &Start,
    held: &mut Option<Held>,
    log: &mut Log,
    thread: &str,
    mut turn: Turn,
    inbox: &mut Inbox,
    report: &(dyn Fn(Report) + Send + Sync),
) -> Result<()> {
    let started = Instant::now();
    let (mut said, mut used) = (String::new(), Tokens::default());
    let mut heard = false;
    let mut sent_id = None; // a pipe write is observed in the log a moment later
    let mut sent_at = Instant::now();
    // the wake-ups in the last steer, or in the start that made up for it, until one of them is accepted
    let mut on_the_way = Vec::new();
    let mut stopped = None;
    let mut tick = tokio::time::interval(TICK);
    loop {
        for (sent, v) in log.read() {
            if sent && v.get("method").is_some() && sent_id.is_some() && sent_id == v["id"].as_i64() {
                sent_id = None;
            }
            turn.line(sent, &v, thread);
        }
        if !heard && turn.id.is_some() {
            heard = true;
            report(Report::Heard);
        }
        let line = plain_line(&turn.said, 200);
        if turn.on_the_way && !line.is_empty() && line != said {
            report(Report::Says(line.clone()));
            said = line;
        }
        if turn.used != used {
            used = turn.used;
            report(Report::Used(used));
        }
        if turn.stopped && turn.ended.is_some() {
            return Ok(());
        }
        let ready = sent_id.is_none() && turn.steer.is_none();
        if !turn.taken.is_empty() {
            report(Report::Took(std::mem::take(&mut turn.taken)));
        }
        if !turn.found.is_empty() {
            on_the_way = std::mem::take(&mut turn.found);
        }
        if held.is_none() && turn.late.is_some() {
            // (nobody is there to start with it: it waits for the next run)
            on_the_way.clear();
        }
        if on_the_way.is_empty() {
            turn.late = None;
        } else if ready && turn.late.is_none() && turn.id.is_some() {
            report(Report::Took(std::mem::take(&mut on_the_way)));
        }
        if ready
            && turn.late.is_none()
            && let Some(end) = turn.ended.take()
        {
            let Err((why, kind)) = end else { return Ok(()) };
            let limits = match held.as_mut().filter(|_| kind == USED_UP) {
                Some(h) => {
                    log.call(h, turn.next, "account/rateLimits/read", Value::Null).await.ok().and_then(Result::ok)
                }
                None => None,
            };
            return Err(Fault::codex(&kind, &why, limits.as_ref()).into());
        }
        let Some(h) = held.as_mut() else {
            if turn.start == 0 {
                return Err(never_given(start, NOT_GIVEN));
            }
            bail!("Codex ended before the turn completed");
        };
        for (_, answer) in std::mem::take(&mut turn.requests) {
            h.give(&answer).await?;
        }
        if ready
            && !turn.stopped
            && let Some(params) = turn.late.take()
        {
            give(h, turn.next, "turn/start", params).await?;
            sent_id = Some(turn.next);
            sent_at = Instant::now();
        }
        if turn.stopped && stopped.is_none() {
            stopped = Some(Instant::now());
        }
        if stopped.is_some_and(|t: Instant| t.elapsed() > Duration::from_secs(10)) {
            return Ok(());
        }
        if turn.start == 0 && sent_at.elapsed() > GIVEN {
            return Err(never_given(start, NOT_GIVEN));
        }
        if (turn.id.is_none() || sent_id.is_some() || turn.steer.is_some()) && sent_at.elapsed() > ANSWER {
            return Err(Fault::away("Codex did not acknowledge the turn request").into());
        }
        let begun = turn.id.is_some();
        tokio::select! {
            // (without a turn there is nothing to interrupt: its process ends)
            Some(msg) = async {
                match begun && ready && sent_id.is_none() {
                    true if turn.unsure.is_empty() => inbox.recv().await,
                    true if started.elapsed() > GIVEN => {
                        let Sent { wakes, text } = turn.unsure.remove(0).again();
                        Some(Incoming::More { wakes, text })
                    }
                    _ => {
                        inbox.stopped().await;
                        Some(Incoming::Stop)
                    }
                }
            }, if stopped.is_none() => {
                if !begun {
                    if turn.start <= START_ID {
                        report(Report::Stopped);
                    }
                    return Ok(());
                }
                // A stop can overtake a steer that the holder has not written to its log yet.
                let id = sent_id.map_or(turn.next, |sent| turn.next.max(sent + 1));
                let turn_id = turn.id.as_deref().unwrap_or_default();
                match msg {
                    Incoming::More { wakes, text } => {
                        let mut p = input(thread,&text);
                        p["expectedTurnId"] = turn_id.into();
                        give(h,id,"turn/steer",p).await?;
                        on_the_way = wakes;
                    }
                    Incoming::Stop => {
                        stopped = Some(Instant::now());
                        give(h,id,"turn/interrupt",json!({"threadId":thread,"turnId":turn_id})).await?;
                    }
                    Incoming::Hook(_) => continue,
                }
                sent_id = Some(id);
                sent_at = Instant::now();
            }
            () = h.gone() => *held = None,
            _ = tick.tick() => {}
        }
    }
}
