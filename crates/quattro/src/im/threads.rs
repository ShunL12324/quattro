//! Which chat a text from the boss's one IM conversation belongs to. (How a project is chosen stays
//! the hub's.) While a project has only its one chat there is nothing to tell apart: no names and no
//! receipts, and all of this but `+ text` and the quotes begins with its first thread.
//!
//! The boss never chooses a thread: a project on the channel is its Headquarters (its own chat), whose
//! lead passes messages on.
//! - A quoted message goes to its thread; an option's letter, or a plain yes, to the only question
//!   that waits. Anything else goes to Headquarters, with what its lead has to know to place it
//!   ([`facts`]): the last push before it, the questions that wait, what was quoted.
//! - The boss gets a line back only for what went into a thread, or on to one ([`went_on`]).
//!
//! A project on a paired computer with an older version may not work that way ([`Target::tasks`]):
//! - A quoted message answers in its chat, whichever project that is in.
//! - Else the text goes on with the project last used: to the one chat that asked since the boss
//!   last wrote, or the one the talk was about last. Where the boss wrote in one and another spoke
//!   since, that is not plain: the hub keeps the text and asks.
//! - Each text gets one line back that says where it went.
//!
//! `+ text` begins a thread, `?` says what waits and what is at work.
//!
//! What was said on the channel is kept with its chat (`im_said`): quotes are looked up there, and
//! only questions the boss was shown count as waiting.

use std::sync::Arc;

use anyhow::Result;
use serde_json::{Value, json};

use super::channel::{Channel, Inbound};
use super::inbox::{Sent, deliver, fetch, focus, focused, keep_files, option_letter, preview, via};
use super::outbox::{can_push, say};
use super::text::Words;
use super::{Target, now_ms, remote};
use crate::app::App;
use crate::model::{BOSS, Group, Message};
use crate::store::{Asked, MessageExtra, RemoteFocus, Said, Who};

/// A text the boss has not placed yet goes with the next one for so long.
const JOINS_MS: i64 = 10 * 60_000;
/// The most chats offered to choose from.
const OFFERED: usize = 9;

/// A chat of a project that is not closed.
struct Chat {
    at: Target,
    asks: Vec<Message>,
    at_work: Vec<String>,
}

impl Target {
    /// (paired computer or 0, project, chat)
    fn place(&self) -> (i64, i64, i64) {
        match self {
            Self::Here(g) => (0, g.project_id.unwrap_or(g.id), g.id),
            Self::There(f) => (f.host, f.project_id.unwrap_or(f.group), f.group),
        }
    }

    /// A project that can have threads: not one on a paired computer with an older version.
    pub fn has_threads(&self) -> bool {
        match self {
            Self::Here(g) => g.project_id.is_none(),
            Self::There(f) => f.threads,
        }
    }

    /// A project with threads beside its main chat.
    pub fn split(&self) -> bool {
        match self {
            Self::Here(g) => g.split,
            Self::There(f) => f.split,
        }
    }

    /// The lead of its Headquarters passes messages on. True for every project here; not on every
    /// paired computer with an older version.
    pub fn tasks(&self) -> bool {
        match self {
            // (off only in the tests, which stand in for an older version that way)
            Self::Here(g) => g.thread_tasks,
            Self::There(f) => f.tasks,
        }
    }

    /// Project and thread, as the boss reads them.
    pub fn name(&self, w: Words) -> String {
        match self {
            Self::Here(g) => name(g, w),
            Self::There(f) => remote::name(f, w),
        }
    }
}

/// "project · thread"; a project's own chat has a name too once it has threads.
fn name(g: &Group, w: Words) -> String {
    if g.split { format!("{} · {}", g.name, w.main_chat(g.thread_tasks)) } else { g.name.clone() }
}

/// Keeps what was said on the channel with its chat.
pub fn note(app: &App, ch: &dyn Channel, who: Who, at: &Target, message: Option<i64>, text: &str, ext: Option<&str>) {
    let (host, project_id, group) = at.place();
    let said = Said { who, host, project_id, group, message, text: text.into(), ext: ext.map(String::from) };
    if let Err(e) = app.db().im_say(ch.id(), &said) {
        eprintln!("quattro: {}: keeping what was said: {e:#}", ch.id());
    }
}

fn unreachable() -> anyhow::Error {
    anyhow::anyhow!("the paired computer cannot be reached")
}

/// The chat as it is now; `None` when it is gone. A paired computer that cannot be reached is an
/// error.
async fn chat_at(app: &App, host: i64, group: i64) -> Result<Option<Target>> {
    if host == 0 {
        return Ok(app.db().group(group).ok().map(Target::Here));
    }
    let api = remote::api(app, host).ok_or_else(unreachable)?;
    Ok(remote::group(&api, group).await?.map(Target::There))
}

/// The project a chat belongs to, as it is now.
async fn project_of(app: &App, at: &Target) -> Result<Option<Target>> {
    let (host, project_id, _) = at.place();
    chat_at(app, host, project_id).await
}

/// The project last used, as it is now on its paired computer (as it was, while that is away).
pub async fn now(app: &App, project: Option<Target>) -> Option<Target> {
    match project {
        Some(p @ Target::There(_)) => project_of(app, &p).await.unwrap_or_default().or(Some(p)),
        here => here,
    }
}

/// Main and the threads that are not closed.
async fn chats(app: &App, project: &Target) -> Result<Vec<Chat>> {
    match project {
        Target::Here(g) => {
            let db = app.db();
            std::iter::once(g.clone())
                .chain(db.threads(g.id)?.into_iter().filter(|t| t.closed_at.is_none()))
                .map(|g| {
                    let at_work = db.members(g.id)?.into_iter().filter(|m| m.status == "working").map(|m| m.name);
                    Ok(Chat { asks: db.open_asks(g.id)?, at_work: at_work.collect(), at: Target::Here(g) })
                })
                .collect()
        }
        Target::There(f) => {
            let api = remote::api(app, f.host).ok_or_else(unreachable)?;
            let threads: Vec<Value> =
                if f.split { api.get(&format!("/groups/{}/threads", f.group)).await? } else { vec![] };
            let mut out = vec![];
            for t in std::iter::once(None).chain(threads.iter().filter(|t| t["closed_at"].is_null()).map(Some)) {
                let at = match t {
                    None => f.clone(),
                    Some(t) => match remote::focus_of(f.host, &f.computer, t) {
                        Some(at) => at,
                        None => continue,
                    },
                };
                let at_work = match t {
                    None => {
                        let all: Vec<crate::model::Member> = api.get(&format!("/groups/{}/members", at.group)).await?;
                        all.into_iter().filter(|m| m.status == "working").map(|m| m.name).collect()
                    }
                    Some(t) => serde_json::from_value(t["at_work"].clone()).unwrap_or_default(),
                };
                let asks = match t {
                    Some(t) if t["waiting"].as_i64() == Some(0) => vec![],
                    _ => api.get(&format!("/groups/{}/asks", at.group)).await?,
                };
                out.push(Chat { asks, at_work, at: Target::There(at) });
            }
            Ok(out)
        }
    }
}

// ---------------------------------------------------------------- where a text goes

/// The chat a plain text goes on with, by its place in `chats`; or those it may be meant for, the
/// likely ones first. `said`: this project's, the newest first. `last`: the chat of the boss's
/// latest message there wherever they wrote it, and that message.
fn goes_on(
    chats: &[(i64, &[Message])],
    said: &[&Said],
    last: Option<(i64, i64)>,
    text: &str,
) -> Result<usize, Vec<usize>> {
    let find = |group: i64| chats.iter().position(|(g, _)| *g == group);
    let asked = |s: &Said, option: Option<&str>| {
        let i = find(s.group).filter(|_| s.who == Who::Lead)?;
        let ask = chats[i].1.iter().find(|a| Some(a.id) == s.message)?;
        let has = |o: &str| ask.ask.as_ref().is_some_and(|a| a.options.iter().any(|x| x.id.eq_ignore_ascii_case(o)));
        option.is_none_or(has).then_some(i)
    };
    let mine = said.iter().position(|s| s.who == Who::Boss);
    let since = &said[..mine.unwrap_or(said.len())];
    let unique = |mut v: Vec<usize>| {
        let mut seen = std::collections::HashSet::new();
        v.retain(|i| seen.insert(*i));
        v
    };
    let waiting = unique(since.iter().filter_map(|s| asked(s, None)).collect());
    if let [one] = waiting[..] {
        return Ok(one);
    }
    // an option's letter: the question it answers may be older
    if let Some((letter, _)) = option_letter(text)
        && let [one] = unique(said.iter().filter_map(|s| asked(s, Some(letter))).collect())[..]
    {
        return Ok(one);
    }
    let boss = mine.map(|i| said[i]);
    let elsewhere = last.filter(|(_, m)| boss.and_then(|b| b.message).is_none_or(|b| *m > b)).map(|(g, _)| g);
    let spoke =
        since.iter().filter(|s| s.who == Who::Lead).map(|s| s.group).chain(elsewhere).chain(boss.map(|b| b.group));
    let likely = unique(waiting.iter().copied().chain(spoke.filter_map(find)).collect());
    match likely[..] {
        [one] => Ok(one),
        [] if chats.len() == 1 => Ok(0),
        // then the others, the newest first
        _ => Err(unique(likely.into_iter().chain((0..chats.len()).rev()).collect())),
    }
}

/// What the boss quoted: the chats it was said in, and the message when it is one lead's. (The
/// same words may have been said in several.)
fn quoted(said: &[Said], m: &Inbound) -> Vec<(i64, i64, Option<i64>)> {
    fn words(t: &str) -> String {
        t.split_whitespace().collect::<Vec<_>>().join(" ")
    }
    let by_id: Vec<&Said> =
        m.quoted_id.iter().flat_map(|id| said.iter().filter(move |s| s.ext.as_ref() == Some(id))).collect();
    let found = if by_id.is_empty() {
        let q = words(m.quoted.as_deref().unwrap_or("").trim().trim_end_matches(['…', '.']));
        let by = |same: &dyn Fn(&str) -> bool| -> Vec<&Said> {
            said.iter().filter(|s| !q.is_empty() && same(words(&s.text).trim_end_matches(['…', '.']))).collect()
        };
        let exact = by(&|t| t == q);
        // a channel may cut what it quotes, or put a name before it
        if exact.is_empty() { by(&|t| t.starts_with(&q) || t.chars().count() >= 8 && q.contains(t)) } else { exact }
    } else {
        by_id
    };
    let mut out: Vec<(i64, i64, Option<i64>)> = vec![];
    for s in found {
        let message = s.message.filter(|_| s.who == Who::Lead);
        match out.iter_mut().find(|(h, g, _)| (*h, *g) == (s.host, s.group)) {
            Some((.., m)) if *m != message => *m = None,
            Some(_) => {}
            None => out.push((s.host, s.group, message)),
        }
    }
    out
}

/// A message from the boss, `project` being the one last used. False: nothing in it has to do with
/// threads, and it goes where it would without them.
pub async fn receive(
    app: &Arc<App>,
    ch: &dyn Channel,
    project: Option<&Target>,
    m: &Inbound,
    w: Words,
) -> Result<bool> {
    match take(app, ch, project, m, w).await {
        Ok(taken) => Ok(taken),
        // the boss sees no error of ours: what was not sent is said
        Err(e) => {
            let to = project.map_or(String::new(), |p| p.name(w));
            say(app, ch, &w.not_delivered(&to, &format!("{e:#}"))).await.map(|()| true)
        }
    }
}

async fn take(app: &Arc<App>, ch: &dyn Channel, project: Option<&Target>, m: &Inbound, w: Words) -> Result<bool> {
    let text = m.text.trim();
    let asked = app.db().im_asked(ch.id())?;
    if choose_chat(app, ch, asked.as_ref(), m, text, w).await? {
        return Ok(true);
    }
    let project = now(app, project.cloned()).await;
    let split = project.as_ref().is_some_and(Target::split);
    let quote = quoted_chat(app, ch, m).await?;
    if let Some(p) = project.as_ref().filter(|p| p.has_threads()) {
        if (split || p.tasks()) && m.media.is_empty() && matches!(text, "?" | "？") {
            overview(app, ch, p, None, w).await?;
            return Ok(true);
        }
        // ("+1" is a yes)
        if let Some(rest) = text.strip_prefix(['+', '＋'])
            && (rest.is_empty() || rest.parse::<u64>().is_err())
        {
            return begin(app, ch, p, rest.trim(), m, asked, w).await.map(|()| true);
        }
    }
    // nothing to tell apart, and nothing kept
    if !split && quote.is_none() && asked.is_none() {
        return Ok(false);
    }
    let (kept, old) = joined(asked)?;
    let (items, mut notes) = (kept.into_iter().chain([m.clone()]).collect::<Vec<_>>(), expired(&old, w));
    match (quote, project) {
        (Some((at, of, message)), _) => {
            let open = chats(app, &of).await?;
            if open.iter().any(|c| c.at.place() == at.place()) {
                go(app, ch, &at, items, message, None, notes, w).await?;
            } else if of.tasks() {
                notes.push(w.chat_closed(&at.name(w)));
                headquarters(app, ch, &of, items, notes, w).await?;
            } else {
                notes.push(w.chat_closed(&at.name(w)));
                let all = (0..open.len()).rev().collect();
                ask(app, ch, &open, all, &items, notes, w).await?;
            }
        }
        (None, Some(p)) if split && !p.tasks() && is_quote(m) => {
            let open = chats(app, &p).await?;
            notes.push(w.quote_unknown());
            let all = (0..open.len()).rev().collect();
            ask(app, ch, &open, all, &items, notes, w).await?;
        }
        (None, Some(p)) => place(app, ch, &p, items, notes, w).await?,
        (None, None) => return Ok(false),
    }
    Ok(true)
}

async fn choose_chat(
    app: &Arc<App>,
    ch: &dyn Channel,
    asked: Option<&Asked>,
    m: &Inbound,
    text: &str,
    w: Words,
) -> Result<bool> {
    // the answer to "which one?"
    if let Some(a) = asked
        && m.media.is_empty()
        && !is_quote(m)
        && let Ok(n) = text.parse::<usize>()
        && let Some(&(host, group)) = n.checked_sub(1).and_then(|n| a.offered.get(n))
    {
        let items = serde_json::from_str(&a.items)?;
        let open = match chat_at(app, host, group).await? {
            Some(at) => match project_of(app, &at).await? {
                Some(of) => chats(app, &of).await?.into_iter().map(|c| c.at).find(|c| c.place() == at.place()),
                None => None,
            },
            None => None,
        };
        match open {
            Some(at) => go(app, ch, &at, items, None, None, vec![], w).await?,
            None => say(app, ch, &w.chat_gone()).await?,
        }
        return Ok(true);
    }
    Ok(false)
}

async fn quoted_chat(app: &App, ch: &dyn Channel, m: &Inbound) -> Result<Option<(Target, Target, Option<i64>)>> {
    // a quote may be of another project's
    let mut quote = None;
    if is_quote(m) {
        let found = { quoted(&app.db().im_said(ch.id())?, m) };
        if let [(host, group, message)] = found[..]
            && let Ok(Some(at)) = chat_at(app, host, group).await
            && let Ok(Some(of)) = project_of(app, &at).await
        {
            quote = Some((at, of, message));
        }
    }
    Ok(quote)
}

fn is_quote(m: &Inbound) -> bool {
    m.quoted.is_some() || m.quoted_id.is_some()
}

/// What was kept: what goes with the next text, and what is too old for that.
fn joined(asked: Option<Asked>) -> Result<(Vec<Inbound>, Vec<Inbound>)> {
    let Some(a) = asked else { return Ok((vec![], vec![])) };
    let items = serde_json::from_str(&a.items)?;
    Ok(if now_ms() - a.at_ms < JOINS_MS { (items, vec![]) } else { (vec![], items) })
}

fn expired(old: &[Inbound], w: Words) -> Vec<String> {
    let old: Vec<String> = old.iter().map(|m| preview(m, w)).collect();
    if old.is_empty() { vec![] } else { vec![w.not_placed(&old)] }
}

/// Plain texts for a project: into the chat they go on with, or kept until the boss says which.
pub async fn place(
    app: &Arc<App>,
    ch: &dyn Channel,
    project: &Target,
    items: Vec<Inbound>,
    notes: Vec<String>,
    w: Words,
) -> Result<()> {
    if project.tasks() {
        return headquarters(app, ch, project, items, notes, w).await;
    }
    let open = chats(app, project).await?;
    let (host, project_id, _) = project.place();
    let found = {
        let db = app.db();
        let said = db.im_said(ch.id())?;
        let said: Vec<&Said> = said.iter().filter(|s| s.host == host && s.project_id == project_id).collect();
        let last = if host == 0 { db.last_boss_word(project_id)?.map(|m| (m.group_id, m.id)) } else { None };
        let all: Vec<(i64, &[Message])> = open.iter().map(|c| (c.at.place().2, &c.asks[..])).collect();
        goes_on(&all, &said, last, items.last().map_or("", |m| m.text.trim()))
    };
    match found {
        Ok(i) => go(app, ch, &open[i].at, items, None, None, notes, w).await,
        Err(order) => ask(app, ch, &open, order, &items, notes, w).await,
    }
}

// ---------------------------------------------------------------- Headquarters

/// Texts for a project whose Headquarters passes them on: the answer to the only question that waits
/// goes to its chat, all else to Headquarters.
async fn headquarters(
    app: &Arc<App>,
    ch: &dyn Channel,
    project: &Target,
    mut items: Vec<Inbound>,
    notes: Vec<String>,
    w: Words,
) -> Result<()> {
    let open = chats(app, project).await?;
    let asks: Vec<(&Chat, &Message)> = open.iter().flat_map(|c| c.asks.iter().map(move |a| (c, a))).collect();
    let pushes: Vec<Said> = { app.db().im_said(ch.id())?.into_iter().filter(|s| s.who == Who::Lead).collect() };
    let push = pushes.first();
    if let ([(c, a)], [m]) = (&asks[..], &mut items[..])
        && m.media.is_empty()
        && !is_quote(m)
        && let Some(answer) = answers(a, c.at.place(), &pushes, &m.text)
    {
        m.text = answer;
        return go(app, ch, &c.at, items, Some(a.id), None, notes, w).await;
    }
    let quote = items.iter().rev().find(|m| is_quote(m)).cloned();
    let facts = facts(app, ch, project, &asks, push, quote.as_ref()).await;
    go(app, ch, project, items, None, Some(&facts), notes, w).await
}

/// The text as the answer to the only question that waits, when it is plainly one: an option (by its
/// letter or its words), or a yes or no while no lead has pushed something else since the question.
/// A yes or no, also as an option's words, only answers a question the boss was shown on the channel:
/// said about anything else, it would answer one they never saw. `pushes`: the newest first.
fn answers(ask: &Message, (host, _, group): (i64, i64, i64), pushes: &[Said], text: &str) -> Option<String> {
    let bare =
        |t: &str| t.trim().trim_end_matches(|c: char| c.is_whitespace() || "。.!！~,，".contains(c)).to_lowercase();
    let text = text.trim();
    let options = ask.ask.as_ref().map_or(&[][..], |a| &a.options[..]);
    if let Some((letter, rest)) = option_letter(text)
        && options.iter().any(|o| o.id.eq_ignore_ascii_case(letter))
        // ("A new logo, please" is none)
        && (rest.is_empty() || text.chars().nth(1).is_none_or(|c| !c.is_whitespace()) || !rest.starts_with(|c: char| c.is_ascii_alphabetic()))
    {
        return Some(text.into());
    }
    const PLAIN: &[&str] = &[
        "yes",
        "y",
        "yep",
        "yeah",
        "ok",
        "okay",
        "sure",
        "go ahead",
        "fine",
        "agreed",
        "+1",
        "👍",
        "no",
        "n",
        "nope",
        "好",
        "好的",
        "可以",
        "行",
        "是",
        "是的",
        "对",
        "嗯",
        "同意",
        "没问题",
        "要",
        "不",
        "不行",
        "不用",
        "不要",
        "不是",
        "不可以",
    ];
    let plain = PLAIN.contains(&bare(text).as_str());
    let shown = pushes.iter().find(|p| p.host == host && p.group == group && p.message == Some(ask.id));
    if let Some(o) = options.iter().find(|o| bare(&o.label) == bare(text))
        && (!plain || shown.is_some())
    {
        return Some(o.id.clone());
    }
    // (several can be shown in one text: then the newest of them decides)
    let last = shown.zip(pushes.first()).is_some_and(|(shown, last)| {
        last.host == host && last.text == shown.text && last.message.is_some_and(|m| m <= ask.id)
    });
    (plain && last).then(|| text.into())
}

/// What the lead at Headquarters has to know to place a text (kept with it as `meta.im_facts`): the
/// last push before it, the questions that wait, and a quote that names no open thread.
async fn facts(
    app: &App,
    ch: &dyn Channel,
    project: &Target,
    asks: &[(&Chat, &Message)],
    push: Option<&Said>,
    quote: Option<&Inbound>,
) -> Value {
    let en = Words::new("en");
    let line = |t: &str| crate::engine::one_line(&t.split_whitespace().collect::<Vec<_>>().join(" "), 100);
    let chat = |at: &Target| {
        let thread = Some(at.place().2).filter(|g| *g != at.place().1);
        json!({ "thread": thread, "name": at.name(en) })
    };
    let mut out = json!({});
    if let Some(p) = push
        && let Ok(Some(at)) = chat_at(app, p.host, p.group).await
    {
        out["push"] = chat(&at);
        if at.place().1 == project.place().1 && p.host == project.place().0 {
            out["push"]["message"] = json!(p.message);
        }
        // (its first line says who and where; one that was held goes out with others)
        let words = p.text.split_once('\n').map_or("", |(_, t)| t);
        out["push"]["text"] = json!(line(if p.text.starts_with('📬') { "" } else { words }));
    }
    let waiting = asks.iter().map(|(c, a)| {
        let mut ask = chat(&c.at);
        ask["message"] = json!(a.id);
        ask["text"] = json!(line(a.ask.as_ref().map_or(&a.text, |x| &x.prompt)));
        ask
    });
    out["asks"] = waiting.collect();
    if let Some(q) = quote {
        let known = || {
            let said = app.db().im_said(ch.id()).unwrap_or_default();
            said.into_iter().find(|s| s.ext.is_some() && s.ext == q.quoted_id).map(|s| s.text)
        };
        out["quoted"] = json!(line(&q.quoted.clone().or_else(known).unwrap_or_default()));
    }
    out
}

/// [`facts`] as the lead reads them, before the message (prompts::format_message). A thread it went
/// on to does not need them.
pub fn facts_text(meta: &Value) -> String {
    let f = &meta["im_facts"];
    if !f.is_object() || meta["moved_from"].is_object() {
        return String::new();
    }
    let say = |v: &Value| crate::engine::one_line(v.as_str().unwrap_or_default(), 100);
    let one = |v: &Value| {
        let id = v["message"].as_i64().map(|m| format!("#{m} ")).unwrap_or_default();
        let place = match v["thread"].as_i64() {
            Some(t) => format!("in thread #{t} ({})", say(&v["name"])),
            None => format!("in {}", say(&v["name"])),
        };
        let text = Some(say(&v["text"])).filter(|t| !t.is_empty()).map(|t| format!(": “{t}”")).unwrap_or_default();
        format!("{id}{place}{text}")
    };
    let mut s = String::new();
    if f["quoted"].is_string() {
        s.push_str(&format!("[quotes, from no open thread: “{}”] ", say(&f["quoted"])));
    }
    if f["push"].is_object() {
        s.push_str(&format!("[the last push to the boss before this: {}] ", one(&f["push"])));
    }
    let asks: Vec<String> = f["asks"].as_array().into_iter().flatten().take(OFFERED).map(one).collect();
    if !asks.is_empty() {
        s.push_str(&format!("[questions waiting for the boss: {}] ", asks.join("; ")));
    }
    s
}

/// Headquarters passed a message of the boss's on to `at`: told in one line, while the channel takes
/// one. True: it was sent.
pub async fn went_on(app: &App, ch: &dyn Channel, at: &Target, new: bool) -> Result<bool> {
    let st = app.db().channel_state(ch.id())?;
    if !can_push(&st, ch) {
        return Ok(false);
    }
    let w = Words::new(&st.lang);
    receipt(app, ch, at, &w.went(&at.name(w), 1, None, new)).await.map(|()| true)
}

// ---------------------------------------------------------------- sending it there

/// Sends them into a chat and says so in one line, unless that is plain (the one chat of the project
/// last used, or its Headquarters); `about`: see [`deliver`]. Its project is the one last used from now on.
#[expect(
    clippy::too_many_arguments,
    reason = "one routing decision carries the inbound batch, reply context and pending notices"
)]
async fn go(
    app: &Arc<App>,
    ch: &dyn Channel,
    at: &Target,
    items: Vec<Inbound>,
    reply: Option<i64>,
    about: Option<&Value>,
    mut notes: Vec<String>,
    w: Words,
) -> Result<()> {
    app.db().im_ask(ch.id(), None)?;
    let (mut sent, mut choice) = (0, None);
    let last = items.len().saturating_sub(1);
    for (i, m) in items.iter().enumerate() {
        if let Some(Sent { choice: c, .. }) =
            deliver(app, ch, at, m.text.trim(), m, reply.filter(|_| i == last), about, w).await?
        {
            sent += 1;
            choice = c.or(choice);
        }
    }
    if sent == 0 {
        // (why is said already)
        return if notes.is_empty() { Ok(()) } else { say(app, ch, &notes.join("\n")).await };
    }
    let was = focused(app, ch.id())?.map(|p| p.place());
    let project = project_of(app, at).await.unwrap_or_default();
    if let Some(project) = &project {
        focus(app, ch.id(), project)?;
    }
    let plain = |p: &Target| was == Some(p.place()) && (!p.split() || p.tasks() && p.place() == at.place());
    if project.as_ref().is_some_and(plain) {
        return if notes.is_empty() { Ok(()) } else { say(app, ch, &notes.join("\n")).await };
    }
    notes.push(w.went(&at.name(w), sent, choice.as_deref(), false));
    receipt(app, ch, at, &notes.join("\n")).await
}

async fn receipt(app: &App, ch: &dyn Channel, at: &Target, text: &str) -> Result<()> {
    note(app, ch, Who::Hub, at, None, text, None);
    say(app, ch, text).await
}

/// Keeps the texts and asks which chat they are for.
async fn ask(
    app: &App,
    ch: &dyn Channel,
    open: &[Chat],
    order: Vec<usize>,
    items: &[Inbound],
    mut notes: Vec<String>,
    w: Words,
) -> Result<()> {
    let offered: Vec<&Chat> = order.iter().take(OFFERED).filter_map(|i| open.get(*i)).collect();
    let places = offered.iter().map(|c| (c.at.place().0, c.at.place().2)).collect();
    let asked = Asked { at_ms: now_ms(), items: serde_json::to_string(items)?, offered: places };
    app.db().im_ask(ch.id(), Some(&asked))?;
    notes.push(w.which_chat());
    for (i, c) in offered.iter().enumerate() {
        let question = c.asks.last().map(|a| format!(" · ❓ {}", crate::engine::one_line(&a.text, 40)));
        notes.push(format!("{} {}{}", i + 1, c.at.name(w), question.unwrap_or_default()));
    }
    notes.push(w.or_new());
    say(app, ch, &notes.join("\n")).await
}

/// `+ text`: a new thread. `+` alone: one with what was kept.
async fn begin(
    app: &Arc<App>,
    ch: &dyn Channel,
    project: &Target,
    text: &str,
    m: &Inbound,
    asked: Option<Asked>,
    w: Words,
) -> Result<()> {
    let own = !text.is_empty() || !m.media.is_empty();
    let mut items: Vec<Inbound> = match (own, &asked) {
        (true, _) => vec![Inbound { text: text.into(), ..m.clone() }],
        (false, Some(a)) => serde_json::from_str(&a.items)?,
        (false, None) => return say(app, ch, &w.new_what()).await,
    };
    let rest = items.split_off(1);
    let Some(first) = items.first() else { return Ok(()) };
    let files = fetch(app, ch, first, w).await?;
    let words = first.text.trim();
    if words.is_empty() && files.is_empty() {
        return Ok(()); // (that its files could not be had is said)
    }
    let begun: Result<(Target, Option<i64>)> = match project {
        Target::Here(g) => {
            let extra = MessageExtra {
                attachments: keep_files(g, files)?,
                meta: Some(via(ch, first)),
                ..MessageExtra::default()
            };
            app.begin_thread(g.id, "", None, words, &extra).map(|(g, m)| (Target::Here(g), m.map(|m| m.id)))
        }
        Target::There(f) => begin_there(app, ch, f, words, files, first.voice).await,
    };
    let (at, message) = match begun {
        Ok(b) => b,
        Err(e) => return say(app, ch, &w.not_delivered(&project.name(w), &format!("{e:#}"))).await,
    };
    note(app, ch, Who::Boss, &at, message, &first.text, Some(&first.id));
    for m in &rest {
        deliver(app, ch, &at, m.text.trim(), m, None, None, w).await?;
    }
    let mut lines = vec![w.went(&at.name(w), 1 + rest.len(), None, true)];
    if own && asked.is_some() {
        lines.push(w.still_kept());
    } else {
        app.db().im_ask(ch.id(), None)?;
    }
    receipt(app, ch, &at, &lines.join("\n")).await
}

async fn begin_there(
    app: &App,
    ch: &dyn Channel,
    f: &RemoteFocus,
    text: &str,
    files: Vec<(String, Vec<u8>)>,
    voice: bool,
) -> Result<(Target, Option<i64>)> {
    let api = remote::api(app, f.host).ok_or_else(unreachable)?;
    let mut paths = vec![];
    for (name, bytes) in files {
        paths.push(api.upload(f.group, &name, bytes).await?);
    }
    let body = json!({ "sender": BOSS, "text": text, "attachments": paths, "via": ch.id(), "voice": voice });
    let r = api.post(&format!("/groups/{}/threads", f.group), &body).await?;
    let at =
        remote::focus_of(f.host, &f.computer, &r["group"]).ok_or_else(|| anyhow::anyhow!("no thread came back"))?;
    Ok((Target::There(at), r["message"]["id"].as_i64()))
}

// ---------------------------------------------------------------- what waits, what is at work

/// What waits for the boss and what is at work: in this project, and in the others here on the
/// channel. `head`: said before it (then this project's alone).
pub async fn overview(app: &App, ch: &dyn Channel, project: &Target, head: Option<String>, w: Words) -> Result<()> {
    let mut open = chats(app, project).await?;
    if head.is_none() {
        let others = { app.db().channel_groups(ch.id())? };
        for g in others.into_iter().map(Target::Here).filter(|g| g.place() != project.place()) {
            open.extend(chats(app, &g).await?);
        }
    }
    let waiting: Vec<(&Chat, &Message)> = open.iter().flat_map(|c| c.asks.iter().map(move |a| (c, a))).collect();
    let mut lines: Vec<String> = head.into_iter().collect();
    if !waiting.is_empty() {
        lines.push(w.waits_for_you());
        lines.extend(
            waiting.iter().map(|(c, a)| format!("❓ {}：{}", c.at.name(w), crate::engine::one_line(&a.text, 80))),
        );
    }
    let working: Vec<&Chat> = open.iter().filter(|c| !c.at_work.is_empty()).collect();
    if !working.is_empty() {
        lines.push(w.is_at_work());
        lines.extend(working.iter().map(|c| format!("· {}：{}", c.at.name(w), c.at_work.join("、"))));
    }
    if waiting.is_empty() && working.is_empty() {
        lines.push(w.all_quiet());
    }
    let text = super::text::capped(lines.join("\n"), w);
    // the boss sees these questions now, wherever they were asked
    for (c, a) in &waiting {
        note(app, ch, Who::Lead, &c.at, Some(a.id), &text, None);
    }
    say(app, ch, &text).await
}

/// What is going on in a project's chats, for the list of projects: at work, and waiting.
pub fn counts(db: &crate::store::Store, g: &Group) -> Result<(usize, i64)> {
    let mut all = vec![g.id];
    all.extend(db.threads(g.id)?.into_iter().filter(|t| t.closed_at.is_none()).map(|t| t.id));
    let (mut working, mut waiting) = (0, 0);
    for id in all {
        working += db.members(id)?.iter().filter(|m| m.status == "working").count();
        waiting += db.boss_waiting(id)?;
    }
    Ok((working, waiting))
}

#[cfg(test)]
mod tests {
    use super::super::inbox::receive;
    use super::super::tests::Fake;
    use super::super::{TEST_CHANNELS, bind, boss_away, prompt_block, push};
    use super::*;
    use crate::app::Config;
    use crate::store::{ChannelState, MemberConfig, Store};

    fn ready(app: &App) {
        let db = app.db();
        let mut st = db.channel_state("wechat").unwrap();
        st.auth = Some(json!({}));
        st.owner = Some("boss".into());
        st.reply_token = Some("t".into());
        st.lang = "en".into();
        db.save_channel_state(&st).unwrap();
    }

    struct Phone {
        app: Arc<App>,
        ch: Arc<Fake>,
        n: std::cell::Cell<usize>,
        _home: tempfile::TempDir,
    }

    impl Phone {
        /// A project with a lead on the channel; `split`: it has begun a thread already, done since.
        fn new(split: bool) -> (Self, i64) {
            let ch = Arc::new(Fake { refuse: "never", sent: Default::default(), files: Default::default() });
            TEST_CHANNELS.with(|c| *c.borrow_mut() = Some(vec![ch.clone() as Arc<dyn Channel>]));
            let home = tempfile::tempdir().unwrap();
            let cfg = Config {
                home: home.path().into(),
                port: 0,
                max_running: 1,
                bin: Default::default(),
                token: String::new(),
            };
            let app = App::new(cfg, Store::memory());
            TEST_CHANNELS.with(|c| *c.borrow_mut() = None);
            ready(&app);
            let phone = Self { app, ch, n: Default::default(), _home: home };
            let g = phone.project("work", split);
            (phone, g)
        }

        fn project(&self, name: &str, split: bool) -> i64 {
            let g = {
                let db = self.app.db();
                let g = db.create_group(name, &self._home.path().to_string_lossy()).unwrap().id;
                let claude = MemberConfig { engine: Some("claude".into()), ..Default::default() };
                db.create_member(g, "lead", true, &claude).unwrap();
                g
            };
            bind(&self.app, g, Some("wechat")).unwrap();
            if split {
                let t = self.app.begin_thread(g, "Earlier", None, "", &MessageExtra::default()).unwrap().0.id;
                self.app.close_thread(t, BOSS, "", true).unwrap();
            }
            g
        }

        /// The boss writes; what the hub says back at once.
        async fn hear(&self, m: Inbound) -> String {
            self.n.set(self.n.get() + 1);
            let before = self.ch.sent.lock().unwrap().len();
            let m = Inbound { id: format!("in-{}", self.n.get()), from: "boss".into(), ..m };
            receive(&self.app, self.ch.as_ref(), m).await.unwrap();
            self.ch.sent.lock().unwrap()[before..].join("\n---\n")
        }

        async fn says(&self, text: &str) -> String {
            self.hear(Inbound { text: text.into(), ..Default::default() }).await
        }

        async fn quotes(&self, quoted: &str, text: &str) -> String {
            self.hear(Inbound { text: text.into(), quoted: Some(quoted.into()), ..Default::default() }).await
        }

        /// A lead pushes; how it stands on the phone.
        async fn pushes(&self, g: i64, text: &str, options: &[&str]) -> String {
            let options: Vec<String> = options.iter().map(ToString::to_string).collect();
            let extra = MessageExtra { im: true, ask: !options.is_empty(), options, ..Default::default() };
            let m = self.app.post(g, "lead", text, &extra).unwrap();
            push(&self.app, g, &m).await.unwrap();
            self.ch.sent.lock().unwrap().last().unwrap().clone()
        }

        /// As on a computer with an older version, where the boss's words may go to any chat.
        fn older(&self) {
            self.app.db().sql("UPDATE groups SET thread_tasks = 0");
        }

        fn last(&self, g: i64) -> Message {
            self.app.db().last_boss_message(g).unwrap().unwrap()
        }

        fn thread(&self, g: i64) -> i64 {
            self.app.db().threads(g).unwrap().last().unwrap().id
        }
    }

    #[tokio::test]
    async fn plain_text_goes_on_with_the_talk_or_is_asked_about() {
        let (p, main) = Phone::new(true);
        p.older();
        assert_eq!(p.says("hello").await, "→ work · main");
        assert_eq!(p.says("+ Fix the footer. It is grey").await, "→ work · Fix the footer (new)");
        let footer = p.thread(main);
        assert_eq!(p.last(footer).text, "Fix the footer. It is grey");
        assert_eq!(p.says("make it blue").await, "→ work · Fix the footer");
        assert_eq!(p.says("+1").await, "→ work · Fix the footer");
        assert_eq!(p.last(footer).text, "+1");

        // its lead away on the phone too: also in the chat the boss did not write in
        let g = |id: i64| p.app.db().group(id).unwrap();
        p.app.post(main, BOSS, "at the computer", &MessageExtra::default()).unwrap();
        assert!(!boss_away(&p.app, &g(footer)) && !boss_away(&p.app, &g(main)));
        let prompt = prompt_block(&p.app, &g(footer)).unwrap();
        assert!(prompt.contains("last wrote in the app less than a minute ago"), "{prompt}");
        assert!(prompt.contains("Reply in the app without `--im`"), "{prompt}");
        assert!(prompt.contains("one push for a result or problem the boss is waiting for"), "{prompt}");
        // the boss wrote in main there, in the footer here: not plain
        let asked = p.says("go on").await;
        assert!(
            asked.contains("Not sent yet") && asked.contains("1 work · main\n2 work · Fix the footer\n+ a new"),
            "{asked}"
        );
        assert_eq!(p.last(footer).text, "+1");
        assert_eq!(p.says("2").await, "→ work · Fix the footer");
        assert_eq!(p.last(footer).text, "go on");
        assert!(boss_away(&p.app, &g(footer)) && boss_away(&p.app, &g(main)));

        // the one the boss wrote in answers: still plain; another speaks: not any more
        let blue = p.pushes(footer, "It is blue now", &[]).await;
        assert!(blue.starts_with("[#1 work · Fix the footer · lead]\nIt is blue now"), "{blue}");
        assert_eq!(p.says("darker").await, "→ work · Fix the footer");
        let red = p.pushes(main, "The header is red", &[]).await;
        assert!(red.starts_with("[#1 work · main · lead]"), "{red}");
        assert!(p.says("fine").await.contains("1 work · main"));
        // it is kept, and the next one with it, until a quote says where they go
        assert!(p.says("really").await.contains("Not sent yet"));
        assert_eq!(p.quotes("[#1 work · main · lead] The header…", "I mean this").await, "→ work · main (3 messages)");
        let texts: Vec<String> = p.app.db().messages(main, 0, None, 3).unwrap().into_iter().map(|m| m.text).collect();
        assert_eq!(texts, ["fine", "really", "I mean this"]);
        assert!(p.app.db().im_asked("wechat").unwrap().is_none());

        // kept ones can begin a thread as well; a new one of its own leaves them
        p.pushes(footer, "Done", &[]).await;
        assert!(p.says("the logo is too big").await.contains("Not sent yet"));
        assert!(p.says("+ Icons").await.starts_with("→ work · Icons (new)\nYour earlier message is still not sent"));
        assert_eq!(p.says("+").await, "→ work · the logo is too big (new)");
        assert_eq!(p.says("+").await, "Write what it is about after the +, and a new thread begins.");
    }

    #[tokio::test]
    async fn questions_and_quotes_find_their_chat() {
        let (p, main) = Phone::new(true);
        p.older();
        p.says("+ Footer").await;
        let footer = p.thread(main);
        p.says("+ Header").await;
        let header = p.thread(main);

        // the one that asks is answered, though the boss wrote elsewhere last
        let q = p.pushes(footer, "Which colour?", &["Blue", "Green"]).await;
        assert!(q.contains("quote this message"), "{q}");
        assert_eq!(p.says("b").await, "→ work · Footer (picked B)");
        assert!(p.app.db().open_asks(footer).unwrap().is_empty());
        // two ask: which one is not guessed, a quote says it, by its text or its id
        let one = p.pushes(footer, "How wide?", &["Narrow", "Wide"]).await;
        let two = p.pushes(header, "How high?", &["Low", "High"]).await;
        let asked = p.says("the second").await;
        assert!(
            asked.contains("1 work · Header · ❓ How high?") && asked.contains("2 work · Footer · ❓ How wide?"),
            "{asked}"
        );
        p.app.db().im_ask("wechat", None).unwrap();
        assert_eq!(p.quotes(&one, "A").await, "→ work · Footer (picked A)");
        assert!(p.app.db().open_asks(footer).unwrap().is_empty());
        let echo = Inbound { text: two, echo: true, ..Default::default() };
        receive(&p.app, p.ch.as_ref(), Inbound { id: "987".into(), ..echo }).await.unwrap();
        let by_id =
            Inbound { text: "neither, make it round".into(), quoted_id: Some("987".into()), ..Default::default() };
        assert_eq!(p.hear(by_id).await, "→ work · Header");
        assert!(p.app.db().open_asks(header).unwrap().is_empty());

        // a receipt and the boss's own words can be quoted too
        assert_eq!(p.quotes("→ work · Footer (picked A)", "wait").await, "→ work · Footer");
        assert_eq!(p.quotes("neither, make it round", "or oval").await, "→ work · Header");
        // one that cannot be found, or whose thread is done: asked, never guessed
        assert!(p.quotes("something else", "yes").await.contains("can't tell where"));
        p.app.db().im_ask("wechat", None).unwrap();
        p.app.close_thread(footer, BOSS, "", true).unwrap();
        let done = p.quotes(&one, "one more thing").await;
        assert!(
            done.starts_with("work · Footer is closed.\nNot sent yet") && !done.contains(" work · Footer\n"),
            "{done}"
        );

        // the list, with other projects'; a question seen there counts as seen
        let shop = p.project("shop", true);
        p.older();
        let ask = MessageExtra { ask: true, options: vec!["Yes".into(), "No".into()], ..Default::default() };
        p.app.post(main, "lead", "Release?", &ask).unwrap();
        p.app.post(shop, "lead", "Open?", &ask).unwrap();
        let list = p.says("？").await;
        assert!(list.contains("❓ work · main：Release?") && list.contains("❓ shop · main：Open?"), "{list}");
        p.app.db().im_ask("wechat", None).unwrap();
        assert_eq!(p.says("a").await, "→ work · main (picked A)");

        // a quote of another project's goes there, and that is the project from then on
        let open = p.pushes(shop, "The door is open", &[]).await;
        assert!(open.contains("quote this message"), "{open}");
        assert_eq!(p.quotes(&open, "close it").await, "→ shop · main");
        assert_eq!(p.says("now").await, "→ shop · main");
        assert_eq!(p.says("/1 back here").await, "→ work · main");
    }

    #[tokio::test]
    async fn a_project_with_one_chat_stays_quiet_until_its_first_thread() {
        let (p, main) = Phone::new(false);
        p.older();
        let news = p.pushes(main, "news", &[]).await;
        assert_eq!(news, "[#1 work · lead]\nnews");
        for text in ["+1", "?", "3", "hello"] {
            assert_eq!(p.says(text).await, "");
            assert_eq!(p.last(main).text, text);
        }
        let other = p.project("other", false);
        p.older();
        let push = p.pushes(other, "from there", &[]).await;
        assert!(push.ends_with(&format!("you're in #1 work; reply with /{other} text to answer here")), "{push}");
        // a quote goes where it is from: told only when that is another project
        assert_eq!(p.quotes("something else", "to the one chosen").await, "");
        assert_eq!((p.last(main).text.as_str(), p.last(main).reply_to), ("to the one chosen", None));
        assert_eq!(p.quotes(&news, "good").await, "");
        assert!(p.last(main).text == "good" && p.last(main).reply_to.is_some());
        assert_eq!(p.quotes(&push, "over there").await, "→ other");
        assert_eq!((p.last(other).text.as_str(), p.says("and on").await.as_str()), ("over there", ""));
        assert_eq!(p.last(other).text, "and on");
        assert!(
            p.says("/help")
                .await
                .ends_with("+ text begins a new thread: another matter, apart from this conversation.")
        );

        // the first thread: from now on the two are told apart
        assert_eq!(p.app.db().threads(other).unwrap().len(), 0);
        assert_eq!(p.says("+ Footer").await, "→ other · Footer (new)");
        assert_eq!(p.says("blue").await, "→ other · Footer");
        assert!(p.pushes(other, "more", &[]).await.starts_with(&format!("[#{other} other · main · lead]")));
        assert!(p.says("/help").await.contains("This project has threads"));
    }

    /// The boss never chooses a thread.
    #[tokio::test]
    async fn headquarters_gets_what_is_not_plainly_for_a_thread() {
        let (p, main) = Phone::new(true);
        let read = |m: &Message| crate::work::prompts::format_message(m, true);
        assert_eq!(p.says("+ Footer").await, "→ work · Footer (new)");
        let footer = p.thread(main);
        p.says("+ Header").await;
        let header = p.thread(main);

        // plain text: Headquarters, whoever spoke last, and nothing to say about it
        let blue = p.pushes(footer, "It is blue.\nShall I go on?", &[]).await;
        assert_eq!(p.says("ok do that").await, "");
        let m = p.last(main);
        assert_eq!((m.text.as_str(), m.reply_to), ("ok do that", None));
        let told = format!("in thread #{footer} (work · Footer): “It is blue. Shall I go on?”] ok do that");
        assert!(read(&m).contains("[via wechat] [the last push to the boss before this: #"), "{}", read(&m));
        assert!(read(&m).contains(&told), "{}", read(&m));
        // its lead passes it on: the boss hears where to, and can quote that
        let to = crate::work::To { thread: Some(footer), ..Default::default() };
        let (there, said) = p.app.move_message(main, m.id, "lead", &to).unwrap();
        assert!(!read(&said).contains("last push"), "{}", read(&said));
        assert!(super::super::passed_on(&p.app, &there, &said, false).await.unwrap());
        assert_eq!(p.ch.sent.lock().unwrap().last().unwrap(), "→ work · Footer");
        assert_eq!(p.quotes("→ work · Footer", "and bigger").await, "→ work · Footer");
        assert_eq!(p.last(footer).text, "and bigger");
        let window = |closed: bool| {
            let now = state(&p.app);
            p.app.db().save_channel_state(&ChannelState { window_closed: closed, ..now }).unwrap();
        };
        // no line while the channel takes none, and none for what was written in the app
        window(true);
        assert!(!super::super::passed_on(&p.app, &there, &said, false).await.unwrap());
        window(false);
        let own = p.app.post(main, BOSS, "from the app", &MessageExtra::default()).unwrap();
        assert!(!super::super::passed_on(&p.app, &there, &own, false).await.unwrap());

        // a quote: straight to its thread
        assert_eq!(p.quotes(&blue, "yes, go on").await, "→ work · Footer");
        assert!(p.last(footer).reply_to.is_some());

        // one question waits: its letter, its words or a yes answer it, nothing else does
        let ask = async |g: i64, text: &str| p.pushes(g, text, &["Blue", "A green one"]).await;
        ask(footer, "Which colour?").await;
        assert_eq!(p.says("a new logo please").await, "");
        assert_eq!(p.last(main).text, "a new logo please");
        assert!(read(&p.last(main)).contains("[questions waiting for the boss: #"), "{}", read(&p.last(main)));
        assert_eq!(p.app.db().open_asks(footer).unwrap().len(), 1);
        assert_eq!(p.says("b").await, "→ work · Footer (picked B)");
        ask(footer, "Which now?").await;
        assert_eq!(p.says("a green one.").await, "→ work · Footer (picked B)");
        ask(header, "Go?").await;
        assert_eq!(p.says("好的").await, "→ work · Header");
        assert!(p.app.db().open_asks(header).unwrap().is_empty() && p.last(header).reply_to.is_some());
        // a yes after another push may be for that one
        ask(header, "Still?").await;
        p.pushes(footer, "Shall I delete it?", &[]).await;
        assert_eq!(p.says("yes").await, "");
        assert_eq!((p.last(main).text.as_str(), p.app.db().open_asks(header).unwrap().len()), ("yes", 1));

        // several wait: Headquarters with the list, no number to choose
        ask(footer, "How wide?").await;
        assert_eq!(p.says("A").await, "");
        let m = p.last(main);
        assert!(m.text == "A" && read(&m).contains(": “Still?”") && read(&m).contains(": “How wide?”"), "{m:?}");
        assert_eq!(p.says("2").await, "");
        assert_eq!(p.last(main).text, "2");
        assert!(p.app.db().im_asked("wechat").unwrap().is_none());
        assert!(p.says("?").await.contains("❓ work · Header：Still?"));

        // a quote nobody knows, or of a thread that is done: Headquarters, with what was quoted
        assert_eq!(p.quotes("something else", "why?").await, "");
        assert!(read(&p.last(main)).contains("[quotes, from no open thread: “something else”]"));
        p.app.close_thread(footer, BOSS, "", true).unwrap();
        assert_eq!(p.quotes(&blue, "one more").await, "work · Footer is closed.");
        assert_eq!(p.last(main).text, "one more");
        assert!(read(&p.last(main)).contains("It is blue. Shall I go on?"));

        // Headquarters' own push says so, and is answered there without a line
        let report = p.pushes(main, "All done", &[]).await;
        assert!(report.starts_with("[#1 work · Main thread · lead]"), "{report}");
        assert_eq!(p.quotes(&report, "thanks").await, "");
        assert!(p.last(main).reply_to.is_some());

        // another project is chosen as before, and is its Headquarters too
        let shop = p.project("shop", true);
        assert_eq!(p.says(&format!("/{shop} open up")).await, "");
        assert_eq!(p.last(shop).text, "open up");
        assert_eq!(p.quotes(&report, "well done").await, "→ work · Main thread");
        let help = p.says("/help").await;
        assert!(help.contains("goes to the current project's main thread") && !help.contains("conversation"), "{help}");
    }

    /// A yes is no answer to a question the phone has not shown: one asked in the app only, or held.
    #[tokio::test]
    async fn a_yes_answers_only_a_question_shown_there() {
        let (p, main) = Phone::new(true);
        p.says("+ Footer").await;
        let footer = p.thread(main);
        let open = || p.app.db().open_asks(footer).unwrap().len();
        let ask = |options: &[&str]| MessageExtra {
            ask: true,
            options: options.iter().map(ToString::to_string).collect(),
            ..Default::default()
        };

        // nothing was pushed at all, then an older push of something else
        p.app.post(footer, "lead", "Delete it?", &ask(&["OK", "No"])).unwrap();
        assert_eq!(p.says("ok").await, "");
        assert_eq!((p.last(main).text.as_str(), open()), ("ok", 1));
        let app_only = p.app.db().open_asks(footer).unwrap()[0].id;
        let reply = MessageExtra { reply_to: Some(app_only), ..Default::default() };
        p.app.post(footer, BOSS, "no", &reply).unwrap();
        p.pushes(footer, "The footer is ready. Good?", &[]).await;
        let asked = p.app.post(footer, "lead", "Delete that too?", &ask(&["Now", "Later"])).unwrap();
        assert_eq!(p.says("ok").await, "");
        assert_eq!((p.last(main).text.as_str(), open()), ("ok", 1));

        // held: the yes comes before it is shown, and answers it only after
        p.app.db().outbox_add("wechat", footer, asked.id).unwrap();
        assert!(p.says("yes").await.contains("Delete that too?"));
        assert_eq!((p.last(main).text.as_str(), open()), ("yes", 1));
        assert_eq!(p.says("yes").await, "→ work · Footer");
        assert_eq!(open(), 0);
    }

    fn state(app: &App) -> ChannelState {
        app.db().channel_state("wechat").unwrap()
    }

    /// The same with the project on a paired computer.
    #[test]
    fn threads_on_a_paired_computer() {
        let ch = Arc::new(Fake { refuse: "never", sent: Default::default(), files: Default::default() });
        TEST_CHANNELS.with(|c| *c.borrow_mut() = Some(vec![ch.clone() as Arc<dyn Channel>]));
        crate::remote::host::tests::with_pair(async |pair| {
            let (host, guest) = (pair.host.clone(), pair.guest.clone());
            ready(&guest);
            // (with an older version there, first)
            host.db().sql("UPDATE groups SET thread_tasks = 0");
            let n = std::cell::Cell::new(0);
            let say = async |text: &str, quoted: Option<String>| {
                n.set(n.get() + 1);
                let m = Inbound {
                    id: n.get().to_string(),
                    from: "boss".into(),
                    text: text.into(),
                    quoted,
                    ..Default::default()
                };
                receive(&guest, ch.as_ref(), m).await.unwrap();
                ch.sent.lock().unwrap().last().cloned().unwrap_or_default()
            };
            say("/1.1", None).await;
            let quiet = ch.sent.lock().unwrap().len();
            say("hello", None).await;
            assert_eq!(ch.sent.lock().unwrap().len(), quiet, "one chat: nothing to tell");
            assert_eq!(host.db().last_boss_message(1).unwrap().unwrap().text, "hello");
            assert_eq!(say("+ Footer", None).await, "→ g · Footer @ host (new)");
            assert_eq!(say("blue", None).await, "→ g · Footer @ host");
            let t = host.db().threads(1).unwrap()[0].id;
            assert_eq!(host.db().last_boss_message(t).unwrap().unwrap().text, "blue");

            // main never had the boss write from there with a push due: it goes there all the same
            let report = MessageExtra { im: true, ..Default::default() };
            let m = host.post(1, "lead", "the report", &report).unwrap();
            push(&host, 1, &m).await.unwrap();
            let seen = || ch.sent.lock().unwrap().iter().find(|t| t.contains("the report")).cloned();
            for _ in 0..500 {
                if seen().is_some() && host.db().relay_held(1).unwrap().is_empty() {
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            }
            let push = seen().expect("pushed here");
            assert!(push.starts_with("[#1.1 g · main @ host · lead]"), "{push}");
            assert!(say("good", None).await.contains("Not sent yet"));
            assert_eq!(say("this", Some(push)).await, "→ g · main @ host (2 messages)");
            assert_eq!(host.db().last_boss_message(1).unwrap().unwrap().reply_to, Some(m.id));

            // updated: Headquarters, with the same facts
            host.db().sql("UPDATE groups SET thread_tasks = 1");
            let quiet = ch.sent.lock().unwrap().len();
            say("a new logo", None).await;
            assert_eq!(ch.sent.lock().unwrap().len(), quiet, "Headquarters: nothing to tell");
            let logo = host.db().last_boss_message(1).unwrap().unwrap();
            let read = crate::work::prompts::format_message(&logo, true);
            let push =
                format!("[the last push to the boss before this: #{} in g · Main thread @ host: “the report", m.id);
            assert!(logo.text == "a new logo" && read.contains(&push), "{read}");
            // passed on there: told here
            let to = crate::work::To { thread: Some(t), ..Default::default() };
            let (there, said) = host.move_message(1, logo.id, "lead", &to).unwrap();
            assert!(super::super::passed_on(&host, &there, &said, false).await.unwrap());
            for _ in 0..500 {
                if ch.sent.lock().unwrap().len() > quiet && host.db().relay_held(1).unwrap().is_empty() {
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            }
            assert_eq!(ch.sent.lock().unwrap()[quiet..], ["→ g · Footer @ host"]);
            // the only question that waits is answered in its thread
            let ask = MessageExtra { ask: true, options: vec!["Blue".into(), "Red".into()], ..Default::default() };
            host.post(t, "lead", "Which?", &ask).unwrap();
            assert_eq!(say("b", None).await, "→ g · Footer @ host (picked B)");
            assert!(host.db().open_asks(t).unwrap().is_empty());
        });
        TEST_CHANNELS.with(|c| *c.borrow_mut() = None);
    }
}
