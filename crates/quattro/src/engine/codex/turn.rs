//! Start and follow Codex turns, including handover and live messages.

use super::server::{Server, server};
use super::threads::{text_input, thread};
use crate::engine::{Activity, Mail, Outcome, Progress, TurnCtx, command_running, log, one_line, str_at};
use crate::model::{ContextUse, TokenReport, Usage};
use anyhow::{Context, Result, bail};
use serde_json::{Value, json};
use std::collections::HashSet;
use std::sync::PoisonError;
use std::sync::atomic::Ordering;
use tokio::sync::mpsc;

/// How the next daemon follows the turn on (the server outlives this one), and the messages the server
/// has not answered for: it may have them or not.
fn leave(ctx: &TurnCtx, thread: &str, turn: &str, on_the_way: &[Mail]) {
    (ctx.handoff)(json!({ "thread": thread, "turn": turn, "on_the_way": on_the_way }));
}

/// The item is this message, as the agent got it.
fn shows(item: &Value, mail: &Mail) -> bool {
    let content = item["content"].as_array().map(Vec::as_slice).unwrap_or_default();
    str_at(item, "/type") == Some("userMessage") && content.iter().any(|c| str_at(c, "/text") == Some(&mail.text))
}

async fn start_turn(srv: &Server, ctx: &TurnCtx<'_>, thread: &str, text: &str) -> Result<String> {
    let mut p = json!({ "threadId": thread, "input": text_input(text) });
    if let Some(m) = &ctx.member.model {
        p["model"] = m.clone().into();
    }
    if let Some(e) = &ctx.member.effort {
        p["effort"] = e.clone().into();
    }
    let r = srv.call("turn/start", p).await?;
    let turn = str_at(&r, "/turn/id").context("turn/start returned no turn id")?.to_string();
    // A loaded thread may change models on an accepted turn/start without another resume.
    if let Some(m) = str_at(&r, "/turn/model").or(ctx.member.model.as_deref()) {
        srv.loaded.lock().unwrap_or_else(PoisonError::into_inner).insert(thread.to_string(), Some(m.to_string()));
    }
    leave(ctx, thread, &turn, &[]);
    Ok(turn)
}

/// Runs the member's turn on its thread, or follows on the one a previous daemon left.
pub(in crate::engine) async fn run_turn(mut ctx: TurnCtx<'_>) -> Result<Outcome> {
    let path = ctx.env.iter().find(|(k, _)| k == "PATH").map(|(_, v)| v.clone()).unwrap_or_default();
    let srv = server(ctx.home, &path).await?;
    let out = match ctx.adopt {
        Some(left) => adopted(&srv, &mut ctx, left).await,
        None => turn(&srv, &mut ctx).await,
    };
    srv.turns.fetch_sub(1, Ordering::SeqCst);
    out
}

async fn turn(srv: &Server, ctx: &mut TurnCtx<'_>) -> Result<Outcome> {
    if ctx.reload {
        // the server reads its MCP servers again, for every thread it has (skills are read anew
        // each turn anyway)
        srv.call("config/mcpServer/reload", Value::Null).await?;
        log(ctx.log, "--- codex: reloaded the MCP servers ---");
    }
    let thread = thread(srv, ctx).await?;
    std::fs::write(ctx.run_dir.join("prompt.md"), ctx.prompt)?;
    let (tx, mut events) = mpsc::unbounded_channel();
    srv.threads.lock().unwrap_or_else(PoisonError::into_inner).insert(thread.clone(), tx);
    let out = follow(srv, ctx, &thread, &mut events, None, vec![]).await;
    srv.threads.lock().unwrap_or_else(PoisonError::into_inner).remove(&thread);
    let mut out = out?;
    out.session = Some(thread);
    Ok(out)
}

/// Follows on a turn a previous daemon left running on the server: rejoins its thread, then
/// follows the turn to its end, or reads how it ended if that happened in between.
async fn adopted(srv: &Server, ctx: &mut TurnCtx<'_>, left: &Value) -> Result<Outcome> {
    let thread = str_at(left, "/thread").context("the turn the previous daemon left names no thread")?.to_string();
    log(ctx.log, "--- followed on by a new daemon ---");
    // listening before rejoining: nothing the turn does from then on is missed
    let (tx, mut events) = mpsc::unbounded_channel();
    srv.threads.lock().unwrap_or_else(PoisonError::into_inner).insert(thread.clone(), tx);
    let out = rejoin(srv, ctx, &thread, &mut events, crate::engine::mail_in(left, "on_the_way")).await;
    srv.threads.lock().unwrap_or_else(PoisonError::into_inner).remove(&thread);
    let mut out = out?;
    out.session = Some(thread);
    Ok(out)
}

async fn rejoin(
    srv: &Server,
    ctx: &mut TurnCtx<'_>,
    thread: &str,
    events: &mut mpsc::UnboundedReceiver<Value>,
    mut on_the_way: Vec<Mail>,
) -> Result<Outcome> {
    let response = srv.call("thread/resume", json!({ "threadId": thread, "excludeTurns": true })).await?;
    srv.loaded_thread(thread, &response);
    // the thread's latest turn: the one left running (or the one late messages started)
    let mut p = json!({ "threadId": thread, "limit": 1 });
    if !on_the_way.is_empty() {
        p["itemsView"] = "full".into();
    }
    let r = srv.call("thread/turns/list", p).await?;
    let last = r.pointer("/data/0").context("the thread the previous daemon left has no turn")?;
    let turn = str_at(last, "/id").context("a turn without an id")?.to_string();
    let items = last["items"].as_array().map(Vec::as_slice).unwrap_or_default();
    on_the_way.extract_if(.., |m| items.iter().any(|i| shows(i, m))).for_each(|m| (ctx.taken)(&m));
    if str_at(last, "/status") == Some("inProgress") {
        leave(ctx, thread, &turn, &on_the_way);
        return follow(srv, ctx, thread, events, Some(turn), on_the_way).await;
    }
    log(ctx.log, &format!("--- the turn ended in between: {last} ---"));
    Ok(ended(last, false, None))
}

/// How a turn ended, from the turn `turn/completed` or `thread/turns/list` gives.
fn ended(turn: &Value, stopping: bool, last_error: Option<String>) -> Outcome {
    let mut out =
        Outcome { passing: crate::engine::passing::codex(&turn["error"]["codexErrorInfo"]), ..Default::default() };
    match str_at(turn, "/status") {
        Some("completed") => {
            out.ok = last_error.is_none();
            out.error = last_error;
        }
        Some("interrupted") if stopping => out.stopped = true,
        other => {
            out.error = Some(
                str_at(turn, "/error/message")
                    .map(|m| one_line(m, 300))
                    .or(last_error)
                    .unwrap_or_else(|| format!("the turn ended {}", other.unwrap_or("unexpectedly"))),
            );
        }
    }
    out
}

/// Recognize a failed posting command only when the shell or CLI reports that it failed.
fn failed_post(item: &Value) -> bool {
    if str_at(item, "/type") != Some("commandExecution")
        || !(str_at(item, "/status") == Some("failed") || item["exitCode"].as_i64().is_some_and(|n| n != 0))
    {
        return false;
    }
    let cmd = str_at(item, "/command").unwrap_or("").to_ascii_lowercase();
    let output = str_at(item, "/aggregatedOutput").unwrap_or("").to_ascii_lowercase();
    let cmd = cmd.replace("quattro.exe", "quattro");
    ["quattro say", "quattro ask"].iter().any(|s| cmd.contains(s))
        && (output.contains("nothing was posted")
            || (cmd.contains("<<") && (output.contains("parsererror") || output.contains("redirection operator"))))
}

/// A failed steer or a late message can start another turn in the same run.
#[derive(Default)]
struct Run<'a> {
    thread: &'a str,
    turn: String,
    on_the_way: Vec<Mail>,
    // A turn adopted mid-step may have no corresponding item/started event.
    unseen_step: bool,
    open_steps: HashSet<String>,
    stopping: bool,
    posting_failed: bool,
    reminded: bool,
    last_error: Option<String>,
    /// Whether that passes by itself, when Codex says so.
    passing: Option<bool>,
    rerouted: Option<(String, String)>,
    out: Outcome,
}

/// Follows a turn on the thread to its end: `turn` when it runs already, else one started with
/// the prompt.
async fn follow(
    srv: &Server,
    ctx: &mut TurnCtx<'_>,
    thread: &str,
    events: &mut mpsc::UnboundedReceiver<Value>,
    turn: Option<String>,
    // messages the server has not answered for: the turn shows them if it has them
    on_the_way: Vec<Mail>,
) -> Result<Outcome> {
    // a turn followed on from another daemon may be inside a step this one did not see start
    let unseen_step = turn.is_some();
    let turn = match turn {
        Some(t) => t,
        None => {
            let turn = start_turn(srv, ctx, thread, ctx.prompt).await?;
            (ctx.started)(thread);
            turn
        }
    };
    let mut progress = Progress::new();
    let mut run = Run { thread, turn, unseen_step, on_the_way, ..Run::default() };
    loop {
        let incoming = async {
            match ctx.live.as_mut() {
                Some(rx) => rx.recv().await,
                None => std::future::pending().await,
            }
        };
        tokio::select! {
            () = ctx.stop.notified(), if !run.stopping => {
                run.stopping = true;
                if srv.call("turn/interrupt", json!({ "threadId": thread, "turnId": run.turn })).await.is_err() {
                    run.out.stopped = true;
                    return Ok(run.out);
                }
            }
            // (once it is being stopped, what comes waits for the next turn)
            Some(mail) = incoming, if !run.stopping => {
                log(ctx.log, &format!("--- live input ---\n{}", mail.text));
                progress.saw();
                run.steer(srv, ctx, mail).await?;
            }
            ev = events.recv() => {
                let Some(v) = ev else {
                    if run.stopping || crate::engine::stop_asked(ctx.stop) {
                        return Ok(Outcome { stopped: true, session: Some(thread.to_string()), ..Default::default() });
                    }
                    bail!("codex app-server stopped during the turn")
                };
                log(ctx.log, &v.to_string());
                progress.saw();
                if let Some(end) = run.event(srv, ctx, &v).await? {
                    return Ok(end);
                }
            }
            () = tokio::time::sleep_until(progress.deadline()) => {
                // quiet, but a step still runs a command of the member: it goes on
                if (run.unseen_step || !run.open_steps.is_empty()) && command_running(ctx.home, ctx.member, None).await {
                    progress.saw();
                    continue;
                }
                let _ = srv.call("turn/interrupt", json!({ "threadId": thread, "turnId": run.turn })).await;
                run.out.error = Some(Progress::error());
                return Ok(run.out);
            }
        }
    }
}

impl Run<'_> {
    async fn steer(&mut self, srv: &Server, ctx: &TurnCtx<'_>, mail: Mail) -> Result<()> {
        let thread = self.thread;
        let steer = json!({ "threadId": thread, "expectedTurnId": self.turn, "input": text_input(&mail.text) });
        self.on_the_way.push(mail.clone());
        leave(ctx, thread, &self.turn, &self.on_the_way);
        if srv.call("turn/steer", steer).await.is_err() {
            // the turn ended just now: the message starts the next one, which this run follows
            self.turn = start_turn(srv, ctx, thread, &mail.text).await?;
        }
        self.on_the_way.pop();
        leave(ctx, thread, &self.turn, &self.on_the_way);
        (ctx.taken)(&mail);
        Ok(())
    }

    async fn event(&mut self, srv: &Server, ctx: &mut TurnCtx<'_>, v: &Value) -> Result<Option<Outcome>> {
        let thread = self.thread;
        let method = str_at(v, "/method").unwrap_or("");
        let p = &v["params"];
        match method {
            "item/started" | "item/completed" => {
                self.item(srv, ctx, &p["item"], method == "item/completed").await;
            }
            "model/rerouted" if str_at(p, "/turnId").is_none_or(|t| t == self.turn) => {
                self.rerouted = str_at(p, "/toModel").map(|model| (self.turn.clone(), model.to_owned()));
            }
            "thread/tokenUsage/updated"
                if str_at(p, "/threadId").is_none_or(|t| t == thread)
                    && str_at(p, "/turnId").is_none_or(|t| t == self.turn) =>
            {
                if let Some((total, last, context)) = token_usage(&p["tokenUsage"]) {
                    let model =
                        self.rerouted.as_ref().filter(|(id, _)| *id == self.turn).map(|(_, m)| m.clone()).or_else(
                            || srv.loaded.lock().unwrap_or_else(PoisonError::into_inner).get(thread).cloned().flatten(),
                        );
                    let report = TokenReport { counter: thread, total, first: last, model: model.as_deref() };
                    (ctx.usage)(Some(report), context);
                }
            }
            "account/rateLimits/updated" => (ctx.quota)(crate::engine::quota::codex(&[&p["rateLimits"]], None)),
            "error" if p.get("willRetry").and_then(Value::as_bool) == Some(true) => {
                (ctx.retried)(&one_line(str_at(p, "/error/message").unwrap_or("API error"), 200));
            }
            "error" => {
                self.last_error = str_at(p, "/error/message").map(|m| one_line(m, 300));
                self.passing = crate::engine::passing::codex(&p["error"]["codexErrorInfo"]);
            }
            "turn/completed" if str_at(p, "/turn/id") == Some(self.turn.as_str()) => {
                return self.complete(srv, ctx, &p["turn"]).await;
            }
            _ => {}
        }
        Ok(None)
    }

    async fn item(&mut self, srv: &Server, ctx: &TurnCtx<'_>, item: &Value, completed: bool) {
        let thread = self.thread;
        let came: Vec<Mail> = self.on_the_way.extract_if(.., |m| shows(item, m)).collect();
        if !came.is_empty() {
            leave(ctx, thread, &self.turn, &self.on_the_way);
            came.iter().for_each(ctx.taken);
        }
        // its memory was shortened: what the member kept goes on with the turn
        if completed
            && str_at(item, "/type") == Some("contextCompaction")
            && !self.stopping
            && let Some(note) = (ctx.kept)()
        {
            log(ctx.log, &format!("--- kept note ---\n{note}"));
            let input = text_input(&note);
            let steer = json!({ "threadId": thread, "expectedTurnId": self.turn, "input": input });
            // (refused: the turn is over, and nothing needs it now)
            let _ = srv.call("turn/steer", steer).await;
        }
        if completed && failed_post(item) {
            self.posting_failed = true;
        }
        if let Some(id) = str_at(item, "/id") {
            if completed {
                self.unseen_step = false;
                self.open_steps.remove(id);
            } else if step(item).is_some() {
                self.open_steps.insert(id.to_string());
            }
        }
        if !completed && let Some(files) = step(item) {
            (ctx.step)(files);
        }
        if let Some(text) = said(item, completed) {
            (ctx.said)(text);
        }
        if let Some(a) = activity(item, completed) {
            self.out.did_work = true;
            (ctx.activity)(a);
        }
    }

    async fn complete(&mut self, srv: &Server, ctx: &mut TurnCtx<'_>, finished: &Value) -> Result<Option<Outcome>> {
        let thread = self.thread;
        if self.posting_failed
            && !self.stopping
            && self.last_error.is_none()
            && str_at(finished, "/status") == Some("completed")
            && !(ctx.posted)()?
        {
            if !self.reminded {
                self.reminded = true;
                let note = "Your posting command failed. Quattro received no message from this run. Send just the missing message using the UTF-8 file and --file PATH from your instructions.";
                log(ctx.log, note);
                self.turn = start_turn(srv, ctx, thread, note).await?;
                return Ok(None);
            }
            self.last_error = Some("The posting command failed and no message reached the chat.".into());
        }
        // over, unless messages arrived just now: then a turn goes on with them
        if let Some(rx) = ctx.live.as_mut() {
            rx.close();
            let queued: Vec<Mail> = std::iter::from_fn(|| rx.try_recv().ok()).collect();
            if !queued.is_empty() && !self.stopping {
                let mail = Mail {
                    text: queued.iter().map(|m| m.text.as_str()).collect::<Vec<_>>().join("\n\n"),
                    ids: queued.iter().flat_map(|m| m.ids.clone()).collect(),
                    upto: queued.iter().map(|m| m.upto).max().unwrap_or(0),
                };
                log(ctx.log, &format!("--- live input ---\n{}", mail.text));
                self.on_the_way.push(mail.clone());
                leave(ctx, thread, &self.turn, &self.on_the_way);
                self.turn = start_turn(srv, ctx, thread, &mail.text).await?;
                self.on_the_way.pop();
                leave(ctx, thread, &self.turn, &self.on_the_way);
                (ctx.taken)(&mail);
                return Ok(None);
            }
        }
        let end = ended(finished, self.stopping, self.last_error.take());
        Ok(Some(Outcome { did_work: self.out.did_work, passing: end.passing.or(self.passing.take()), ..end }))
    }
}

/// A `thread/tokenUsage/updated` report: the thread's total, its last model call, and how full
/// the context is. Codex counts cached input inside `inputTokens`; here it is apart.
pub(in crate::engine) fn token_usage(u: &Value) -> Option<(Usage, Usage, Option<ContextUse>)> {
    let read = |b: &Value| -> Option<Usage> {
        let n = |k: &str| b.get(k).and_then(Value::as_i64).unwrap_or(0);
        let (cache_read, cache_write) = (n("cachedInputTokens"), n("cacheWriteInputTokens"));
        b.is_object().then(|| Usage {
            input: (n("inputTokens") - cache_read - cache_write).max(0),
            cache_read,
            cache_write,
            output: n("outputTokens"),
        })
    };
    let (total, last) = (read(&u["total"])?, read(&u["last"])?);
    let used = u["last"]["totalTokens"].as_i64();
    let context = used.map(|used| ContextUse { used, size: u["modelContextWindow"].as_i64() });
    Some((total, last, context))
}

/// A thread item that is a step of the agent (a command, an edit, a tool call), with the files it
/// changes.
fn step(item: &Value) -> Option<Vec<String>> {
    match str_at(item, "/type")? {
        "fileChange" => Some(
            item.get("changes")
                .and_then(Value::as_array)
                .map(|c| c.iter().filter_map(|x| str_at(x, "/path")).map(String::from).collect())
                .unwrap_or_default(),
        ),
        "commandExecution" | "mcpToolCall" | "webSearch" => Some(vec![]),
        _ => None,
    }
}

/// What the model wrote, once it is whole.
fn said(item: &Value, completed: bool) -> Option<&str> {
    str_at(item, "/text").filter(|_| completed && str_at(item, "/type") == Some("agentMessage"))
}

/// What a thread item shows the agent doing.
fn activity(item: &Value, completed: bool) -> Option<Activity> {
    match str_at(item, "/type")? {
        "commandExecution" if !completed => Some(Activity::tool("shell", Some(item))),
        "fileChange" if !completed => {
            let path = item.pointer("/changes/0/path").and_then(Value::as_str);
            Some(path.map_or_else(
                || Activity { line: "editing files".into(), action: crate::model::Action::new("edit", "") },
                Activity::edit,
            ))
        }
        "mcpToolCall" if !completed => {
            Some(Activity::tool(&format!("mcp: {}", str_at(item, "/tool").unwrap_or("tool")), None))
        }
        "webSearch" if !completed => Some(Activity::tool("web search", Some(item))),
        "reasoning" if !completed => Some(Activity::thinking()),
        "agentMessage" if completed => str_at(item, "/text").filter(|t| !t.trim().is_empty()).map(Activity::text),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::super::server::tests::asked;
    use super::super::server::tests::{answer_request, by_hand};
    use super::*;
    use crate::engine::parse_json;
    use std::sync::Mutex;
    use std::sync::atomic::AtomicBool;
    use std::time::Duration;

    #[test]
    fn only_a_failed_post_with_a_delivery_error_needs_a_reminder() {
        let item = |cmd: &str, status: &str, output: &str| json!({"type":"commandExecution", "command":cmd, "status":status, "aggregatedOutput":output});
        assert!(failed_post(&item("pwsh -c \"quattro say - <<'EOF'\"", "failed", "ParserError")));
        assert!(failed_post(&item("quattro.exe ask -", "failed", "nothing was posted: no input arrived")));
        assert!(!failed_post(&item("quattro say -", "completed", "posted #17")));
        assert!(!failed_post(&item("git diff", "failed", "ParserError")));
    }

    /// A real report (codex app-server 0.x, a run of this team): cached input apart, the last call
    /// as the first count of a run, the growth of the thread total after that.
    /// Notifications as the app-server sent them (the words changed).
    #[tokio::test]
    async fn what_it_says_between_its_steps_is_kept() {
        let kept = crate::engine::asides::tests::replay("codex", async |mut ctx| {
            let (srv, _requests) = by_hand();
            let (tx, mut rx) = mpsc::unbounded_channel();
            let item = |method: &str, item: Value| {
                let params = json!({ "threadId": "th", "turnId": "t", "item": item });
                tx.send(json!({ "method": method, "params": params })).unwrap();
            };
            let message = |id: &str, phase: &str, text: &str| {
                item("item/started", json!({ "type": "agentMessage", "id": id, "text": "", "phase": phase }));
                item("item/completed", json!({ "type": "agentMessage", "id": id, "text": text, "phase": phase }));
            };
            let command = |id: &str| {
                let it = |status: &str, out: Value| {
                    json!({ "type": "commandExecution", "id": id, "command": "pwsh -Command 'git status'",
                        "status": status, "aggregatedOutput": out })
                };
                item("item/started", it("inProgress", Value::Null));
                item("item/completed", it("completed", json!("On branch main")));
            };
            item(
                "item/started",
                json!({ "type": "userMessage", "id": "u", "content": [{ "type": "text", "text": "go" }] }),
            );
            message("m1", "commentary", "I read the card first.\nThen the parser.");
            command("c1");
            item("item/started", json!({ "type": "reasoning", "id": "r1", "summary": [], "content": [] }));
            message("m2", "commentary", "The last line is dropped.");
            item("item/started", json!({ "type": "reasoning", "id": "r2", "summary": [], "content": [] }));
            command("c2");
            message("m3", "final_answer", "Fixed and reported.");
            let turn = json!({ "id": "t", "status": "completed", "error": null });
            tx.send(json!({ "method": "turn/completed", "params": { "threadId": "th", "turn": turn } })).unwrap();
            let out = follow(&srv, &mut ctx, "th", &mut rx, Some("t".into()), vec![]).await.unwrap();
            assert!(out.ok);
        })
        .await;
        assert_eq!(kept, ["I read the card first.\nThen the parser.", "The last line is dropped."]);
    }

    #[tokio::test]
    async fn a_failed_post_gets_one_chance_and_only_without_a_receipt() {
        for (posted_before, posted_after) in [(true, true), (false, true), (false, false)] {
            crate::engine::asides::tests::replay("codex", async |ctx| {
                let (srv, mut requests) = by_hand();
                let posted = AtomicBool::new(posted_before);
                let mut ctx = TurnCtx { posted: &|| Ok(posted.load(Ordering::SeqCst)), ..ctx };
                let (tx, mut events) = mpsc::unbounded_channel();
                let complete = |id: &str| json!({"method":"turn/completed","params":{"turn":{"id":id,"status":"completed"}}});
                tx.send(json!({"method":"item/completed","params":{"item":{
                    "type":"commandExecution","command":"quattro say -","status":"failed","aggregatedOutput":"nothing was posted"
                }}})).unwrap();
                tx.send(complete("t")).unwrap();
                let reply = async {
                    if posted_before { return; }
                    let r = parse_json(&requests.recv().await.unwrap()).unwrap();
                    assert_eq!(r["method"], "turn/start");
                    assert!(r["params"]["input"][0]["text"].as_str().unwrap().contains("no message"));
                    posted.store(posted_after, Ordering::SeqCst);
                    answer_request(&srv, &r, Ok(json!({"turn":{"id":"retry"}})));
                    tx.send(complete("retry")).unwrap();
                };
                let (result, ()) = tokio::time::timeout(Duration::from_secs(5), async {
                    tokio::join!(follow(&srv, &mut ctx, "th", &mut events, Some("t".into()), vec![]), reply)
                }).await.unwrap();
                assert_eq!(result.unwrap().ok, posted_after);
                assert!(requests.try_recv().is_err());
            }).await;
        }
    }

    /// A message that comes while the turn is being stopped starts nothing: it waits.
    #[tokio::test]
    async fn a_turn_being_stopped_takes_no_message() {
        crate::engine::asides::tests::replay("codex", async |ctx| {
            let (srv, mut requests) = by_hand();
            let (say, mut live) = mpsc::unbounded_channel();
            let (tx, mut events) = mpsc::unbounded_channel();
            let stop = tokio::sync::Notify::new();
            let mut ctx = TurnCtx { live: Some(&mut live), stop: &stop, ..ctx };
            stop.notify_one();
            let server = async {
                let r = asked(&srv, &mut requests, json!({})).await;
                assert_eq!(r["method"], "turn/interrupt");
                say.send("one more".into()).unwrap();
                tokio::time::sleep(Duration::from_millis(100)).await;
                assert!(requests.try_recv().is_err(), "given to a turn being stopped");
                let over = json!({ "id": "t", "status": "interrupted" });
                tx.send(json!({ "method": "turn/completed", "params": { "turn": over } })).unwrap();
            };
            let turn = follow(&srv, &mut ctx, "th", &mut events, Some("t".into()), vec![]);
            let both = async { tokio::join!(turn, server) };
            let (out, ()) = tokio::time::timeout(Duration::from_secs(5), both).await.unwrap();
            assert!(out.unwrap().stopped);
            assert!(requests.try_recv().is_err());
        })
        .await;
    }

    /// The daemon went before the server answered for a message. The next one takes it as the member's
    /// when the turn shows it, and never sends it again; not shown, it is not taken.
    #[tokio::test]
    async fn a_message_unanswered_at_a_switch_is_taken_when_the_turn_shows_it() {
        let mail = |id: i64| Mail { text: format!("message {id}"), ids: vec![id], upto: id };
        let item =
            |id: i64| json!({ "type": "userMessage", "id": id.to_string(), "content": text_input(&mail(id).text) });
        for status in ["inProgress", "completed"] {
            crate::engine::asides::tests::replay("codex", async |ctx| {
                let (srv, mut requests) = by_hand();
                let (tx, mut events) = mpsc::unbounded_channel();
                let (taken, left) = (Mutex::new(vec![]), Mutex::new(Value::Null));
                let took = |m: &Mail| taken.lock().unwrap().extend(m.ids.clone());
                let keep = |state: Value| *left.lock().unwrap() = state;
                let mut ctx = TurnCtx { taken: &took, handoff: &keep, ..ctx };
                let server = async {
                    assert_eq!(asked(&srv, &mut requests, json!({})).await["method"], "thread/resume");
                    let last = json!({ "id": "t", "status": status, "items": [item(1)] });
                    let r = asked(&srv, &mut requests, json!({ "data": [last] })).await;
                    assert_eq!(r["params"]["itemsView"], "full");
                    if status == "inProgress" {
                        tokio::time::sleep(Duration::from_millis(50)).await;
                        assert_eq!(*taken.lock().unwrap(), [1]);
                        assert_eq!(crate::engine::carries(&left.lock().unwrap()), [2, 3]);
                        for method in ["item/started", "item/completed"] {
                            tx.send(json!({ "method": method, "params": { "item": item(2) } })).unwrap();
                        }
                        let over = json!({ "id": "t", "status": "completed" });
                        tx.send(json!({ "method": "turn/completed", "params": { "turn": over } })).unwrap();
                    }
                };
                let turn = rejoin(&srv, &mut ctx, "th", &mut events, vec![mail(1), mail(2), mail(3)]);
                let both = async { tokio::join!(turn, server) };
                let (out, ()) = tokio::time::timeout(Duration::from_secs(5), both).await.unwrap();
                assert!(out.unwrap().ok);
                let shown: &[i64] = if status == "inProgress" { &[1, 2] } else { &[1] };
                assert_eq!(*taken.lock().unwrap(), shown);
                assert!(requests.try_recv().is_err(), "sent again");
            })
            .await;
        }
    }

    /// A message is taken once the server has answered for it, not when it was sent: added to the turn,
    /// or as the start of the next when the turn ended just then.
    #[tokio::test]
    async fn a_message_is_taken_when_the_server_answers() {
        crate::engine::asides::tests::replay("codex", async |ctx| {
            let (srv, mut requests) = by_hand();
            let (say, mut live) = mpsc::unbounded_channel();
            let (tx, mut events) = mpsc::unbounded_channel();
            let taken = Mutex::new(vec![]);
            let took = |m: &Mail| taken.lock().unwrap().extend(m.ids.clone());
            let mail = |id: i64| Mail { text: format!("message {id}"), ids: vec![id], upto: id };
            let mut ctx = TurnCtx { live: Some(&mut live), taken: &took, ..ctx };
            let complete = |id: &str| {
                let over = json!({ "id": id, "status": "completed" });
                tx.send(json!({ "method": "turn/completed", "params": { "turn": over } })).unwrap();
            };
            let server = async {
                say.send(mail(1)).unwrap();
                let r = parse_json(&requests.recv().await.unwrap()).unwrap();
                assert_eq!(r["method"], "turn/steer");
                tokio::time::sleep(Duration::from_millis(50)).await;
                assert!(taken.lock().unwrap().is_empty(), "sent, not taken");
                answer_request(&srv, &r, Err("the turn is over".into()));
                let r = asked(&srv, &mut requests, json!({ "turn": { "id": "next" } })).await;
                assert_eq!((r["method"].as_str(), taken.lock().unwrap().len()), (Some("turn/start"), 0));
                say.send(mail(2)).unwrap();
                assert_eq!(asked(&srv, &mut requests, json!({})).await["method"], "turn/steer");
                tokio::time::sleep(Duration::from_millis(50)).await;
                assert_eq!(*taken.lock().unwrap(), [1, 2]);
                complete("next");
            };
            let turn = follow(&srv, &mut ctx, "th", &mut events, Some("t".into()), vec![]);
            let both = async { tokio::join!(turn, server) };
            let (out, ()) = tokio::time::timeout(Duration::from_secs(5), both).await.unwrap();
            assert!(out.unwrap().ok);
            assert_eq!(*taken.lock().unwrap(), [1, 2], "each once");
            assert!(requests.try_recv().is_err());
        })
        .await;
    }

    /// Its memory shortened in the middle of a turn, the member gets what it kept, in the same turn.
    #[tokio::test]
    async fn a_kept_note_follows_a_shortening() {
        crate::engine::asides::tests::replay("codex", async |ctx| {
            let (srv, mut requests) = by_hand();
            let (tx, mut events) = mpsc::unbounded_channel();
            let mut ctx = TurnCtx { kept: &|| Some("next: the list".into()), ..ctx };
            let server = async {
                for method in ["item/started", "item/completed"] {
                    let item = json!({ "type": "contextCompaction", "id": "c1" });
                    tx.send(json!({ "method": method, "params": { "item": item } })).unwrap();
                }
                let r = asked(&srv, &mut requests, json!({})).await;
                assert_eq!((&r["method"], &r["params"]["expectedTurnId"]), (&json!("turn/steer"), &json!("t")));
                assert_eq!(r["params"]["input"], text_input("next: the list"));
                let over = json!({ "id": "t", "status": "completed" });
                tx.send(json!({ "method": "turn/completed", "params": { "turn": over } })).unwrap();
            };
            let turn = follow(&srv, &mut ctx, "th", &mut events, Some("t".into()), vec![]);
            let both = async { tokio::join!(turn, server) };
            let (out, ()) = tokio::time::timeout(Duration::from_secs(5), both).await.unwrap();
            assert!(out.unwrap().ok);
            assert!(requests.try_recv().is_err(), "once");
        })
        .await;
    }

    /// A new thread is the member's once it has the message, while the turn still runs.
    #[tokio::test]
    async fn a_new_thread_is_reported_with_its_first_turn() {
        crate::engine::asides::tests::replay("codex", async |ctx| {
            let (srv, mut requests) = by_hand();
            let reported = Mutex::new(vec![]);
            let started = |id: &str| {
                let state = std::fs::read_to_string(ctx.home.join("members/1/codex.json")).unwrap();
                assert_eq!(str_at(&parse_json(&state).unwrap(), "/thread"), Some(id), "else a retry would not take it");
                reported.lock().unwrap().push(id.to_string());
            };
            assert_eq!(ctx.member.id, 1);
            let reports = Mutex::new(vec![]);
            let usage = |r: Option<TokenReport<'_>>, _: Option<ContextUse>| {
                let r = r.unwrap();
                reports.lock().unwrap().push((r.model.map(String::from), r.first.input, r.total.input));
            };
            let mut turn_ctx = TurnCtx { started: &started, usage: &usage, ..ctx };
            let server = async {
                while let Some(r) = requests.recv().await {
                    let r = parse_json(&r).unwrap();
                    let method = str_at(&r, "/method").unwrap();
                    let answer = match method {
                        "thread/start" => json!({ "thread": { "id": "th" }, "model": "server-model" }),
                        "turn/start" => json!({ "turn": { "id": "t" } }),
                        _ => json!({}),
                    };
                    assert!(reported.lock().unwrap().is_empty(), "before it has the message");
                    answer_request(&srv, &r, Ok(answer));
                    if method == "turn/start" {
                        break;
                    }
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
                assert_eq!(*reported.lock().unwrap(), ["th"], "at once, not at the turn's end");
                let report = |turn: &str| json!({"method":"thread/tokenUsage/updated","params":{
                    "threadId":"th","turnId":turn,"tokenUsage":{"last":{"inputTokens":3},"total":{"inputTokens":103}}
                }});
                srv.dispatch(json!({"method":"model/rerouted","params":{"threadId":"th","turnId":"previous","toModel":"old"}}));
                srv.dispatch(report("previous"));
                srv.dispatch(report("t"));
                srv.dispatch(json!({"method":"model/rerouted","params":{"threadId":"th","turnId":"t","toModel":"other"}}));
                srv.dispatch(report("t"));
                let done = json!({ "id": "t", "status": "completed", "error": null });
                let done = json!({ "method": "turn/completed", "params": { "threadId": "th", "turn": done } });
                srv.threads.lock().unwrap()["th"].send(done).unwrap();
            };
            let (out, ()) = tokio::join!(turn(&srv, &mut turn_ctx), server);
            assert_eq!(out.unwrap().session.as_deref(), Some("th"));
            assert_eq!(*reports.lock().unwrap(), [(Some("server-model".into()), 3, 103), (Some("other".into()), 3, 103)]);
        })
        .await;
    }

    #[test]
    fn token_reports() {
        let report = |input: i64, cached: i64, output: i64| {
            json!({"last":{"cacheWriteInputTokens":0,"cachedInputTokens":81280,"inputTokens":81402,"outputTokens":194,
                "reasoningOutputTokens":38,"totalTokens":81596},"modelContextWindow":258400,
                "total":{"cacheWriteInputTokens":0,"cachedInputTokens":cached,"inputTokens":input,"outputTokens":output,
                "reasoningOutputTokens":212,"totalTokens":input + output}})
        };
        let (total, last, context) = token_usage(&report(1502370, 1395456, 4851)).unwrap();
        assert_eq!(last, Usage { input: 122, cache_read: 81280, cache_write: 0, output: 194 });
        assert_eq!(total, Usage { input: 106914, cache_read: 1395456, cache_write: 0, output: 4851 });
        assert_eq!(context, Some(ContextUse { used: 81596, size: Some(258400) }));
        let (later, _, _) = token_usage(&report(1590000, 1480000, 5000)).unwrap();
        assert_eq!(later.since(&total), Usage { input: 3086, cache_read: 84544, cache_write: 0, output: 149 });
        assert!(token_usage(&json!({})).is_none());
    }

    #[test]
    fn what_items_show() {
        let cmd = json!({"type":"commandExecution","command":"cargo test --all\nmore"});
        assert_eq!(activity(&cmd, false).map(|a| a.line).as_deref(), Some("shell: cargo test --all"));
        assert_eq!(activity(&cmd, false).unwrap().action, crate::model::Action::new("run", "cargo test --all"));
        assert_eq!(activity(&cmd, true), None);
        let msg = json!({"type":"agentMessage","text":"done.\nmore"});
        assert_eq!(activity(&msg, true).map(|a| a.line).as_deref(), Some("done."));
        let edit = json!({"type":"fileChange","changes":[{"path":"src/a.rs"}]});
        assert_eq!(activity(&edit, false).map(|a| a.line).as_deref(), Some("edit: src/a.rs"));
    }

    #[test]
    fn how_turns_ended() {
        // as turn/completed and thread/turns/list give them
        let done = json!({"id":"t1","status":"completed"});
        assert!(ended(&done, false, None).ok);
        assert_eq!(ended(&done, false, Some("rate limited".into())).error.as_deref(), Some("rate limited"));
        let cut = json!({"id":"t1","status":"interrupted"});
        assert!(ended(&cut, true, None).stopped);
        assert_eq!(ended(&cut, false, None).error.as_deref(), Some("the turn ended interrupted"));
        let failed = json!({"id":"t1","status":"failed","error":{"message":"model overloaded\nretry later"}});
        assert_eq!(ended(&failed, false, None).error.as_deref(), Some("model overloaded"));
    }
}
