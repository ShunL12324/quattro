//! Chat, messaging, work-step and reading commands (`say`, `ask`, `done`, `tick`, `question`, `answer`, `problem`, `back`, `note`, `read`, `groups`).

use std::path::PathBuf;

use anyhow::{Context, Result, bail};
use serde_json::{Value, json};

use crate::model::{BOSS, Card, Member, Message};
use crate::work::kept::Own;
use crate::work::prompts::format_message;

use super::args::SaidArgs;
use super::client::{Ctx, urlencode};
use super::input::text_arg;

pub(super) fn say_relay(
    ctx: &Ctx,
    file: Option<PathBuf>,
    attach: Vec<PathBuf>,
    im: bool,
    to: Vec<String>,
    text: Vec<String>,
) -> Result<()> {
    if im {
        bail!("--im and --to go in separate messages");
    }
    let (text, attachments) = message_parts(ctx, file, text, &attach)?;
    let v: Value = ctx.client.json(
        "POST",
        &ctx.path("/relay-out"),
        Some(json!({ "by": ctx.me, "text": text, "attachments": attachments, "to": to })),
    )?;
    println!("posted #{} here", v["id"]);
    for t in v["to"].as_array().into_iter().flatten() {
        let state = t["state"].as_str().unwrap_or("?");
        let why = t["error"].as_str().map(|e| format!(": {e}")).unwrap_or_default();
        println!("  → {}: {state}{why}", t["address"].as_str().unwrap_or("?"));
    }
    Ok(())
}

pub(super) fn say(ctx: &Ctx, file: Option<PathBuf>, attach: Vec<PathBuf>, im: bool, text: Vec<String>) -> Result<()> {
    let (to_name, text) = named_first(ctx, text, file.is_some());
    let (text, attachments) = message_parts(ctx, file, text, &attach)?;
    let text = to_whom(to_name.as_deref(), text);
    let v: Value = ctx.client.json(
        "POST",
        &ctx.path("/messages"),
        Some(json!({ "sender": ctx.me, "text": text, "attachments": attachments, "im": im })),
    )?;
    println!("posted #{}{}{}", v["id"], reached(&v), pushed_note(&v));
    print!("{}", could_ask(&v));
    Ok(())
}

pub(super) struct Ask {
    pub(super) file: Option<PathBuf>,
    pub(super) attach: Vec<PathBuf>,
    pub(super) im: bool,
    pub(super) options: Vec<String>,
    pub(super) recommend: Option<String>,
    pub(super) card: Option<i64>,
    pub(super) text: Vec<String>,
}

pub(super) fn ask(ctx: &Ctx, a: Ask) -> Result<()> {
    let Ask { file, attach, im, options, recommend, card, text } = a;
    let (text, attachments) = message_parts(ctx, file, text, &attach)?;
    let v: Value = ctx.client.json(
        "POST",
        &ctx.path("/messages"),
        Some(json!({
            "sender": ctx.me, "text": text, "attachments": attachments, "ask": true, "im": im,
            "options": options, "recommend": recommend, "card": card,
        })),
    )?;
    println!("posted #{}{}", v["id"], pushed_note(&v));
    Ok(())
}

pub(super) fn done(ctx: &Ctx, said: SaidArgs, card: Option<i64>, not_tried: Option<String>) -> Result<()> {
    post_step(ctx, said, json!({ "kind": "finished", "card": card }), not_tried, None)
}

pub(super) fn tick(ctx: &Ctx, points: Vec<usize>, off: bool, add: Option<String>, card: Option<i64>) -> Result<()> {
    let tick = crate::tasks::checkpoints::Tick { points, off, add };
    if tick.is_empty() {
        bail!("which checkpoint is true now? `quattro tick 2`, or `--add \"…\"` for one more");
    }
    let body = json!({ "by": ctx.me, "card": card, "points": tick.points, "off": off, "add": tick.add });
    let card: Card = ctx.client.json("POST", &ctx.path("/tick"), Some(body))?;
    println!("#card-{} {}", card.id, card.title);
    for l in crate::tasks::checkpoints::numbered(&card.checkpoints) {
        println!("  {l}");
    }
    Ok(())
}

pub(super) fn question(ctx: &Ctx, mut said: SaidArgs, card: Option<i64>) -> Result<()> {
    let (to, words) = named_first(ctx, std::mem::take(&mut said.text), said.file.is_some());
    said.text = words;
    post_step(ctx, said, json!({ "kind": "question", "card": card }), None, to.as_deref())
}

pub(super) fn answer(ctx: &Ctx, message: i64, said: SaidArgs) -> Result<()> {
    say_step(ctx, said, json!({ "kind": "answer", "answers": message }))
}

pub(super) fn problem(ctx: &Ctx, said: SaidArgs, card: Option<i64>) -> Result<()> {
    say_step(ctx, said, json!({ "kind": "problem", "card": card }))
}

pub(super) fn back(ctx: &Ctx, card: i64, said: SaidArgs) -> Result<()> {
    say_step(ctx, said, json!({ "kind": "sent_back", "card": card }))
}

pub(super) fn note(ctx: &Ctx, own: Own, said: SaidArgs) -> Result<()> {
    if own.kept {
        let v: Value = ctx.client.json("GET", &ctx.path(&format!("/kept?member={}", urlencode(&ctx.me))), None)?;
        if let Some(text) = v["text"].as_str() {
            print!("{text}");
        }
        return Ok(());
    }
    if own.keep {
        let body = json!({ "by": ctx.me, "card": own.card, "text": text_arg(said.file, said.text)? });
        let card: Card = ctx.client.json("POST", &ctx.path("/kept"), Some(body))?;
        println!("kept on #card-{} {}", card.id, card.title);
        return Ok(());
    }
    say_step(ctx, said, json!({ "kind": "note" }))
}

pub(super) fn read(ctx: &Ctx, before: Option<i64>, limit: i64) -> Result<()> {
    let c = &ctx.client;
    if let Some(before) = before {
        let msgs: Vec<Message> = c.json("GET", &ctx.path(&format!("/messages?before={before}&limit={limit}")), None)?;
        print_messages(&msgs, &ctx.me);
        return Ok(());
    }
    if ctx.me == BOSS {
        let msgs: Vec<Message> = c.json("GET", &ctx.path(&format!("/messages?limit={limit}")), None)?;
        print_messages(&msgs, &ctx.me);
        return Ok(());
    }
    let v: Value = c.json("POST", &ctx.path("/read"), Some(json!({ "member": ctx.me, "limit": limit })))?;
    let msgs: Vec<Message> = serde_json::from_value(v["messages"].clone())?;
    if msgs.is_empty() {
        println!("no new messages");
    }
    print_messages(&msgs, &ctx.me);
    let omitted = v["omitted"].as_i64().unwrap_or(0);
    if let (true, Some(first)) = (omitted > 0, msgs.first()) {
        println!("({omitted} older unseen messages; `quattro read --before {}` shows them)", first.id);
    }
    Ok(())
}

pub(super) fn groups(ctx: &Ctx) -> Result<()> {
    let all: Vec<Value> = ctx.client.json("GET", "/api/reach", None)?;
    for g in all {
        let s = |k: &str| g[k].as_str().unwrap_or("").to_string();
        let state = match (g["online"].as_bool() == Some(true), g["name"].is_null()) {
            (_, true) => "offline: its groups are not listed".to_string(),
            (true, _) => format!("lead {} · folder {}", s("lead"), s("folder")),
            (false, _) => format!("lead {} · offline", s("lead")),
        };
        let wrote = if g["wrote_to_you"] == true { " · wrote to you (answer only)" } else { "" };
        println!("{} · {state}{wrote}", s("address"));
    }
    Ok(())
}

/// Copies files into the group's attachments (as the boss's uploads are) and returns their paths.
fn upload(ctx: &Ctx, files: &[PathBuf]) -> Result<Vec<String>> {
    files
        .iter()
        .map(|f| {
            let file = std::fs::File::open(f).with_context(|| format!("reading {}", f.display()))?;
            let name = f.file_name().map_or_else(|| "file".into(), |n| n.to_string_lossy().into_owned());
            let v = ctx.client.upload(&ctx.path(&format!("/attachments?name={}", urlencode(&name))), file)?;
            v["path"].as_str().map(String::from).context("the daemon kept no path for the attachment")
        })
        .collect()
}

/// `--attach` as given: a folder means every file in it, `*`/`?` in the last part pick files.
fn expand(paths: &[PathBuf]) -> Result<Vec<PathBuf>> {
    let mut out = vec![];
    for p in paths {
        if p.is_dir() {
            let mut files: Vec<PathBuf> =
                std::fs::read_dir(p)?.flatten().map(|e| e.path()).filter(|f| f.is_file()).collect();
            files.sort();
            out.extend(files);
            continue;
        }
        let name = p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        if !name.contains(['*', '?']) {
            out.push(p.clone());
            continue;
        }
        let dir = p.parent().filter(|d| !d.as_os_str().is_empty()).unwrap_or(std::path::Path::new("."));
        let mut files: Vec<PathBuf> = std::fs::read_dir(dir)?
            .flatten()
            .filter(|e| e.path().is_file() && wildcard(&name, &e.file_name().to_string_lossy()))
            .map(|e| e.path())
            .collect();
        if files.is_empty() {
            bail!("no file matches {}", p.display());
        }
        files.sort();
        out.extend(files);
    }
    Ok(out)
}

/// `*` (any run) and `?` (one character) against a whole name.
fn wildcard(pattern: &str, name: &str) -> bool {
    let (p, n): (Vec<char>, Vec<char>) = (pattern.chars().collect(), name.chars().collect());
    let (mut i, mut j, mut star, mut mark) = (0, 0, None, 0);
    while j < n.len() {
        if i < p.len() && (p[i] == '?' || p[i] == n[j]) {
            i += 1;
            j += 1;
        } else if i < p.len() && p[i] == '*' {
            star = Some(i);
            mark = j;
            i += 1;
        } else if let Some(s) = star {
            i = s + 1;
            mark += 1;
            j = mark;
        } else {
            return false;
        }
    }
    p[i..].iter().all(|c| *c == '*')
}

/// Resolve all inline files before uploading attachments or posting to any destination.
fn message_parts(
    ctx: &Ctx,
    file: Option<PathBuf>,
    words: Vec<String>,
    attach: &[PathBuf],
) -> Result<(String, Vec<String>)> {
    let files = expand(attach)?;
    let text = if !files.is_empty() && file.is_none() && words.is_empty() {
        String::new() // attachment-only message: do not wait on stdin
    } else {
        let text = text_arg(file, words)?;
        crate::files::attachments::caller_links(&text, std::path::Path::new("."))?
    };
    Ok((text, upload(ctx, &files)?))
}

/// Says something about the work (crate::work).
fn say_step(ctx: &Ctx, said: SaidArgs, step: Value) -> Result<()> {
    post_step(ctx, said, step, None, None)
}

fn post_step(ctx: &Ctx, said: SaidArgs, step: Value, not_tried: Option<String>, to: Option<&str>) -> Result<()> {
    let note = step["kind"] == "note";
    let (text, attachments) = message_parts(ctx, said.file, said.text, &said.attach)?;
    let text = to_whom(to, text);
    let body =
        json!({ "sender": ctx.me, "text": text, "attachments": attachments, "step": step, "not_tried": not_tried });
    let v: Value = ctx.client.json("POST", &ctx.path("/messages"), Some(body))?;
    let done = &v["meta"]["step"];
    if done["kind"] == "finished" && done["card"].is_null() && v["wakes"].as_array().is_some_and(Vec::is_empty) {
        println!("posted #{}: the result of this thread, for the boss, who decides when it is closed", v["id"]);
        return Ok(());
    }
    let card = v["meta"]["step"]["card"].as_i64().map(|c| format!(" on #card-{c}")).unwrap_or_default();
    println!("posted #{}{card}{}", v["id"], if note { String::new() } else { reached(&v) });
    print!("{}{}{}", could_ask(&v), known(&v), not_ticked(&v));
    Ok(())
}

/// What Quattro added to a task handed in, as its owner reads it.
fn known(v: &Value) -> String {
    let lines: Vec<&str> = v["meta"]["facts"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
    if lines.is_empty() { String::new() } else { format!("the owner also reads:\n  - {}\n", lines.join("\n  - ")) }
}

/// The checkpoints not ticked of a task handed in: said, not refused.
fn not_ticked(v: &Value) -> String {
    let lines: Vec<&str> = v["not_ticked"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
    if lines.is_empty() {
        return String::new();
    }
    let tick = format!("quattro tick N --card {}", v["meta"]["step"]["card"]);
    format!("not ticked (`{tick}` for what is true):\n  {}\n", lines.join("\n  "))
}

/// Whom a message reaches, in the words of its receipt. A shell can take a name away (PowerShell
/// reads a bare `@name` as a variable), and only the sender can tell that somebody is missing.
fn reached(v: &Value) -> String {
    let names =
        |key: &str| -> Vec<&str> { v[key].as_array().into_iter().flatten().filter_map(Value::as_str).collect() };
    let (now, later) = (names("wakes"), names("later"));
    let mut out = String::new();
    if !now.is_empty() {
        out += &format!(", wakes {}", now.join(", "));
    }
    if !later.is_empty() {
        out += &format!(", reaches {} when next woken, in 10 minutes at the latest", later.join(", "));
    }
    if out.is_empty() {
        out += ", wakes nobody";
        // (one for the boss is read in the app)
        if !v["mentions"].as_array().is_some_and(|m| m.iter().any(|n| n == BOSS)) {
            out += " (name somebody with \"@name\" inside the quotes)";
        }
    }
    out
}

/// What the boss gets when the one who answers for a thread names them in a plain message.
fn could_ask(v: &Value) -> &'static str {
    if v["could_ask"] == true {
        "this reaches the boss as an ordinary message; a question with choices to click is `quattro ask`\n"
    } else {
        ""
    }
}

/// `quattro question NAME "TEXT"`: a member's name as an argument of its own, before the text.
fn named_first(ctx: &Ctx, words: Vec<String>, file: bool) -> (Option<String>, Vec<String>) {
    if words.len() != if file { 1 } else { 2 } {
        return (None, words);
    }
    let team: Vec<Member> = ctx.client.json("GET", &ctx.path("/members"), None).unwrap_or_default();
    let names: Vec<&str> = team.iter().map(|m| m.name.as_str()).collect();
    split_name(&names, words, file)
}

fn split_name(names: &[&str], mut words: Vec<String>, file: bool) -> (Option<String>, Vec<String>) {
    let is_name = words.first().is_some_and(|w| names.contains(&w.trim_start_matches('@')));
    // (two words of a sentence without quotes stay one: "ada agrees")
    let text = file || words.get(1).is_some_and(|t| t == "-" || t.trim().contains(char::is_whitespace));
    if !is_name || !text {
        return (None, words);
    }
    let name = words.remove(0);
    (Some(name.trim_start_matches('@').to_string()), words)
}

fn to_whom(name: Option<&str>, text: String) -> String {
    match name {
        Some(n) if !crate::model::parse_mentions(&text).iter().any(|m| m == n) => format!("@{n} {text}"),
        _ => text,
    }
}

fn print_messages(msgs: &[Message], me: &str) {
    for m in msgs {
        println!("{}", format_message(m, m.mentions.iter().any(|x| x == me)));
    }
}

/// What became of an `--im` push, for the agent.
fn pushed_note(v: &Value) -> &'static str {
    if v["im_hint"] == true {
        return "
note: the boss is away on IM and sees only pushes; this was not pushed. if it is for the boss,                 post it again with --im";
    }
    match v["pushed"].as_str() {
        Some("sent") => " (pushed to the boss on IM)",
        Some("held") => {
            " (held: the boss's IM takes pushes again once the boss writes there, or logs in again if the login expired; it goes out then)"
        }
        Some("no_channel") => " (this group is on no IM channel: shown in the app only)",
        Some("logged_out") => " (the IM channel is logged out: shown in the app only)",
        Some("relayed") => " (sent to the paired computer the boss uses IM on; it pushes it to the boss)",
        _ => "",
    }
}

#[cfg(test)]
mod tests {
    use super::{could_ask, known, reached, split_name, to_whom, wildcard};
    use serde_json::json;

    #[test]
    fn a_receipt_says_whom_the_message_reaches() {
        let said = |v| reached(&v);
        assert_eq!(said(json!({ "wakes": ["petra", "omar"], "later": [] })), ", wakes petra, omar");
        assert!(said(json!({ "wakes": [], "later": ["petra"] })).starts_with(", reaches petra when next woken"));
        let nobody = said(json!({ "wakes": [], "later": [], "mentions": [] }));
        assert_eq!(nobody, ", wakes nobody (name somebody with \"@name\" inside the quotes)");
        assert_eq!(said(json!({ "wakes": [], "later": [], "mentions": ["boss"] })), ", wakes nobody");
    }

    #[test]
    fn a_receipt_says_what_a_plain_message_to_the_boss_is() {
        assert!(could_ask(&json!({ "could_ask": true })).contains("`quattro ask`"));
        for v in [json!({ "could_ask": false }), json!({})] {
            assert_eq!(could_ask(&v), "");
        }
    }

    #[test]
    fn whoever_hands_in_reads_the_facts_too() {
        let v = json!({ "meta": { "facts": ["branch q/5: 1 commit, not merged into main", "NOT COMMITTED: 1 file"] } });
        let told = known(&v);
        assert!(told.contains("\n  - branch q/5") && told.contains("\n  - NOT COMMITTED: 1 file\n"), "{told}");
        assert_eq!(known(&json!({ "meta": null })), "");
    }

    #[test]
    fn a_name_before_the_text_needs_no_at_sign() {
        let split = |words: &[&str], file| {
            split_name(&["petra", "will"], words.iter().map(ToString::to_string).collect(), file)
        };
        assert_eq!(split(&["petra", "Which colour?"], false), (Some("petra".into()), vec!["Which colour?".into()]));
        assert_eq!(split(&["@petra", "Which colour?"], false).0.as_deref(), Some("petra"));
        assert_eq!(split(&["petra"], true), (Some("petra".into()), vec![]));
        // a sentence is one
        assert_eq!(split(&["will", "work"], false), (None, vec!["will".into(), "work".into()]));
        assert_eq!(split(&["Which", "petra or omar?"], false).0, None);
        assert_eq!(to_whom(Some("petra"), "Which?".into()), "@petra Which?");
        assert_eq!(to_whom(Some("petra"), "Is it ok, @petra?".into()), "Is it ok, @petra?");
    }

    #[test]
    fn attach_wildcards() {
        assert!(wildcard("*.png", "shot.png"));
        assert!(wildcard("s?ot*.png", "shot-2.png"));
        assert!(!wildcard("*.png", "shot.png.txt"));
        assert!(wildcard("*", "anything"));
        assert!(!wildcard("a?", "a"));
    }
}
