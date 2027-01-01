//! Thread commands (`thread`, `title`, `open`, `pass`, `which`, `goal`, `owner`, `after`, `merge`, `close`).

use anyhow::Result;
use serde_json::{Value, json};

use crate::model::Group;

use super::args::{ThreadCmd, message_id};
use super::cards::{before_closing, say_left};
use super::client::{Client, Ctx};

pub(super) fn thread(ctx: &Ctx, cmd: Option<ThreadCmd>) -> Result<()> {
    let c = &ctx.client;
    match cmd {
        None => {
            let threads: Vec<Value> = c.json("GET", &ctx.path("/threads"), None)?;
            if threads.is_empty() {
                println!("(no threads)");
            }
            for t in threads {
                println!("{}", format_thread(&t));
            }
        }
        Some(ThreadCmd::Title { title }) => {
            let g: Group = c.json("PATCH", &ctx.path(""), Some(json!({ "by": ctx.me, "title": title.join(" ") })))?;
            println!("this thread is now {:?}", g.title.unwrap_or_default());
        }
        Some(ThreadCmd::Open { mut what, goal, owner, after, cards }) => {
            let from = (what.len() > 1).then(|| message_id(&what[0]).ok()).flatten();
            if from.is_some() {
                what.remove(0);
            }
            let body = json!({
                "by": ctx.me, "title": what.join(" "), "goal": goal, "owner": owner, "after": after, "cards": cards,
            });
            let path = from.map_or_else(|| ctx.path("/threads"), |m| ctx.path(&format!("/messages/{m}/move")));
            let v: Value = c.json("POST", &path, Some(body))?;
            let title = v["group"]["title"].as_str().unwrap_or_default();
            println!("opened thread #{} {title}{}", v["group"]["id"], told(&v));
            say_beside(c, &format!("/api/groups/{}/beside", v["group"]["id"]));
        }
        Some(ThreadCmd::Pass { message, thread }) => {
            let body = json!({ "by": ctx.me, "thread": thread });
            let v: Value = c.json("POST", &ctx.path(&format!("/messages/{message}/move")), Some(body))?;
            let title = v["group"]["title"].as_str().unwrap_or_default();
            println!("#{message} went to thread #{thread} {title}{}", told(&v));
        }
        Some(ThreadCmd::Which { message, threads, title, goal, owner }) => {
            let body = json!({ "by": ctx.me, "threads": threads, "title": title, "goal": goal, "owner": owner });
            let v: Value = c.json("POST", &ctx.path(&format!("/messages/{message}/where")), Some(body))?;
            println!("the boss is asked under #{message}; nothing more to do for it until you are woken");
            if let Some(via) = v["meta"]["via"].as_str() {
                println!(
                    "(they wrote it on {via}, where this question does not show: `quattro ask --im` reaches them there)"
                );
            }
        }
        Some(ThreadCmd::Goal { goal, thread }) => thread_work(ctx, thread, json!({ "goal": goal.join(" ") }))?,
        Some(ThreadCmd::Owner { name, thread }) => {
            thread_work(ctx, thread, json!({ "owner": name.trim_start_matches('@') }))?;
        }
        Some(ThreadCmd::After { after, thread }) => thread_work(ctx, thread, json!({ "after": after }))?,
        Some(ThreadCmd::Merge { thread, into, goal, summary, file, stop }) => {
            let path = format!("/api/groups/{thread}/merge");
            if stop {
                c.send("POST", &path, Some(json!({ "by": ctx.me, "into": into, "stop": true })))?;
                println!("called off: #{thread} and #{into} go on as they are, and both owners are told");
                return Ok(());
            }
            let Some(goal) = goal else {
                let v: Value = c.json("POST", &path, Some(json!({ "by": ctx.me, "into": into })))?;
                println!(
                    "{} first write down what they know in #{thread}; then the owner of #{into} is woken by itself, reads it \
                     and brings the two together. Nothing more to do",
                    listed(&v["asked"])
                );
                return Ok(());
            };
            let summary = super::input::text_arg(file, summary)?;
            let body = json!({ "by": ctx.me, "into": into, "goal": goal, "summary": summary });
            let v: Value = c.json("POST", &path, Some(body))?;
            let busy = listed(&v["waits_for"]);
            if busy.is_empty() {
                println!(
                    "merged: thread #{thread} is closed, and all of it is in #{into} now: make one plan of the tasks"
                );
            } else {
                println!(
                    "thread #{thread} goes into #{into} by itself as soon as the turn of {busy} ends; no new turn begins \
                     there until then. Its owner is woken then: end your turn"
                );
            }
        }
        Some(ThreadCmd::Close { result, force }) => {
            let body = json!({ "by": ctx.me, "closed": true, "result": result.join(" "), "force": force });
            let left = before_closing(ctx, None, "this thread", force)?;
            let wakes: Vec<Value> = c.json("GET", &ctx.path("/wakeups"), None).unwrap_or_default();
            c.send("POST", &ctx.path("/closed"), Some(body))?;
            say_left(&left);
            for w in wakes.iter().filter(|w| w["watch"] == true) {
                println!("ended with it: {}", super::wake::wake_line(w));
            }
            println!("closed; end your turn");
        }
    }
    Ok(())
}

/// Changes what a thread is for, who answers for it or what it waits on.
fn thread_work(ctx: &Ctx, thread: Option<i64>, mut body: Value) -> Result<()> {
    body["by"] = json!(ctx.me);
    let path = thread.map_or_else(|| ctx.path("/work"), |t| format!("/api/groups/{t}/work"));
    let w: Value = ctx.client.json("PATCH", &path, Some(body))?;
    println!(
        "owner {} · {} · goal: {}",
        w["owner"].as_str().unwrap_or("?"),
        w["state"].as_str().unwrap_or("?"),
        w["goal"]
    );
    Ok(())
}

fn listed(names: &Value) -> String {
    names.as_array().into_iter().flatten().filter_map(Value::as_str).collect::<Vec<_>>().join(", ")
}

/// A thread in one line: its number, title and where it stands.
fn format_thread(t: &Value) -> String {
    let names = |k: &str| -> Vec<&str> { t[k].as_array().into_iter().flatten().filter_map(Value::as_str).collect() };
    let state = if let Some(into) = t["merged_into"].as_i64() {
        format!("merged into #{into}")
    } else if t["closed_at"].is_string() {
        format!("closed{}", t["result"].as_str().map(|r| format!(": {r}")).unwrap_or_default())
    } else {
        let mut parts = vec![];
        parts.extend(t["work"]["owner"].as_str().map(|o| format!("owner {o}")));
        parts.extend(t["work"]["state"].as_str().map(str::to_string));
        parts.extend(t["merging_into"].as_i64().map(|into| format!("is to go on in #{into}")));
        parts.extend((!names("at_work").is_empty()).then(|| format!("at work: {}", names("at_work").join(", "))));
        parts.extend((!names("waited_for").is_empty()).then(|| format!("waiting: {}", names("waited_for").join(", "))));
        let again: Vec<&str> =
            t["retrying"].as_array().into_iter().flatten().filter_map(|r| r["name"].as_str()).collect();
        parts.extend((!again.is_empty()).then(|| format!("connection failed, tried again: {}", again.join(", "))));
        parts.extend(t["waiting"].as_i64().filter(|n| *n > 0).map(|n| format!("{n} open questions to the boss")));
        if parts.is_empty() { "at rest".into() } else { parts.join(" · ") }
    };
    format!("#{} {} · {state}", t["id"], t["title"].as_str().unwrap_or_default())
}

/// The threads opened in the same turn as the one asked about: known where a thread is opened or a
/// step added, so that nothing is done in two of them.
pub(super) fn say_beside(c: &Client, path: &str) {
    let beside: Vec<String> = c.json("GET", path, None).unwrap_or_default();
    if !beside.is_empty() {
        println!("{}\n{}", crate::work::prompts::BESIDE, beside.join("\n"));
    }
}

/// Whether the boss, who wrote the message on an IM channel, is told there where it went.
fn told(v: &Value) -> &'static str {
    if v["told"] == true { " (the boss is told so on IM)" } else { "" }
}
