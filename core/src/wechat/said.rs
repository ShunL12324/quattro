//! What the boss writes on the phone, and where it goes.

use std::cell::Cell;
use std::sync::LazyLock;

use anyhow::Result;
use regex::Regex;

use super::ilink::{Account, Inbound, Outbound};
use super::words::Words;
use super::{entry, head, keep_file, options, receive, send, send_due};
use crate::contract::{Act, Did, Id, Post, PostState, Project, Refusal, Request};
use crate::core::Core;
use crate::flow::{self, Error};
use crate::log;
use crate::model::{Who, first_line};
use crate::store::phone::{Kept, What, remember};
use crate::store::{Tx, now};

/// What the boss sent waits so long until it is known where it belongs.
const KEPT: i64 = 10 * 60_000;
/// A picture belongs to the text so long before it.
const FOLLOWS: i64 = 2 * 60_000;
/// How many posts at work a list names.
const LISTED: usize = 8;

#[derive(Debug, PartialEq)]
enum Said<'a> {
    /// What waits is to go out.
    More,
    List,
    /// `#12`, with a text for that post or without.
    To(i64, &'a str),
    New(&'a str),
    /// `/name`, perhaps with a text.
    Project(&'a str),
    Text(&'a str),
}

fn read(text: &str) -> Said<'_> {
    let text = text.trim();
    let after = |marks: &[char]| text.strip_prefix(marks).map(str::trim_start);
    if text == "." || text == "。" {
        return Said::More;
    }
    if text == "?" || text == "？" {
        return Said::List;
    }
    if let Some(rest) = text.strip_prefix(['#', '＃']) {
        let end = rest.find(|c: char| !c.is_ascii_digit()).unwrap_or(rest.len());
        if let Ok(n) = rest[..end].parse() {
            return Said::To(n, rest[end..].trim_start_matches(separates).trim_end());
        }
    }
    if let Some(rest) = after(&['+', '＋']) {
        return Said::New(rest);
    }
    if let Some(rest) = after(&['/', '／']) {
        return Said::Project(rest);
    }
    Said::Text(text)
}

fn separates(c: char) -> bool {
    c.is_whitespace() || "：:、.,，)）".contains(c)
}

pub fn letter(option: i64) -> char {
    char::from(b'A' + u8::try_from(option).unwrap_or(25).min(25))
}

/// `B`, `b：but smaller`: the option, if there is one of that letter, and what is said besides. "A bit smaller" is
/// a sentence.
fn option(text: &str, options: usize) -> (Option<i64>, &str) {
    let mut rest = text.chars();
    let picked = rest.next().filter(char::is_ascii_alphabetic).map(|c| c.to_ascii_uppercase() as usize - 'A' as usize);
    match picked {
        Some(n) if n < options && rest.as_str().chars().next().is_none_or(separates) => {
            let more = rest.as_str().trim_start();
            if more.len() < rest.as_str().len() && more.starts_with(|c: char| c.is_ascii_alphabetic()) {
                return (None, text);
            }
            (i64::try_from(n).ok(), rest.as_str().trim_start_matches(separates))
        }
        _ => (None, text),
    }
}

/// The posts a message of ours names at the beginning of its entries: project and number.
fn heads(text: &str) -> Vec<(&str, i64)> {
    static HEAD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"【([^】]*) #(\d+)】").expect("head"));
    HEAD.captures_iter(text).filter_map(|c| Some((c.get(1)?.as_str(), c[2].parse().ok()?))).collect()
}

fn posts_in(tx: &Tx, text: &str) -> rusqlite::Result<Vec<i64>> {
    let projects = tx.projects()?;
    let mut posts = Vec::new();
    for (project, n) in heads(text) {
        for p in projects.iter().filter(|p| p.name == project) {
            if let Some(post) = tx.post_numbered(p.id.0, n)?
                && !posts.contains(&post.id.0)
            {
                posts.push(post.id.0);
            }
        }
    }
    Ok(posts)
}

/// A project by its name at the beginning of `text`, or by the only name that begins with the first word; and the
/// text after it.
fn project<'a, 'b>(projects: &'a [Project], text: &'b str) -> Option<(&'a Project, &'b str)> {
    let whole = projects.iter().filter_map(|p| {
        let rest = text.get(..p.name.len()).filter(|t| t.to_lowercase() == p.name.to_lowercase())?;
        let rest = &text[rest.len()..];
        rest.chars().next().is_none_or(separates).then(|| (p, rest.trim_start_matches(separates)))
    });
    if let Some(found) = whole.max_by_key(|(p, _)| p.name.len()) {
        return Some(found);
    }
    let (word, rest) = text.split_once(char::is_whitespace).unwrap_or((text, ""));
    let word = word.to_lowercase();
    let mut begins = projects.iter().filter(|p| !word.is_empty() && p.name.to_lowercase().starts_with(&word));
    match (begins.next(), begins.next()) {
        (Some(p), None) => Some((p, rest.trim())),
        _ => None,
    }
}

/// One message of the stream: what it says is done, the boss is told where it went, and what waits goes out.
pub async fn hear(core: &Core, account: &Account, m: Inbound) -> Result<()> {
    if m.echo {
        return Ok(core.store.write(|tx| {
            let posts = posts_in(tx, &m.text)?;
            tx.phone(|s| {
                if !posts.is_empty() {
                    remember(&mut s.echoes, (m.id.clone(), posts), 64);
                }
            })
        })?);
    }
    if core.store.phone(|s| receive(s, account, &m))?.is_none() {
        return Ok(());
    }
    let words = Words { english: core.store.phone(|s| s.english)? };
    let (mut files, mut lost) = (Vec::new(), 0);
    for media in &m.media {
        match keep_file(core, media).await {
            Ok(link) => files.push(link),
            Err(e) => {
                lost += 1;
                log(&format!("WeChat: a file of the boss's: {e:#}"));
            }
        }
    }
    let mut answer = String::new();
    if !m.text.trim().is_empty() || !files.is_empty() {
        let done = core.store.write(|tx| place(tx, words, &m, files)).map_err(anyhow::Error::from);
        let done = done.and_then(|placed| match placed {
            Placed::Told(text) => Ok(text),
            Placed::Does(what) => carry_out(core, words, &m.id, what),
        });
        answer = done.unwrap_or_else(|e| {
            log(&format!("WeChat: a message of the boss's: {e:#}"));
            words
                .pick("没有送出：电脑上出错了，请再发一次。", "Not sent: something broke, please send it again.")
                .into()
        });
    } else if m.unheard {
        answer =
            words.pick("这条语音没有转出文字，请打字。", "That voice message has no transcript, please type.").into();
    }
    if lost > 0 {
        answer = if words.english {
            format!("{answer}\n{lost} file(s) could not be fetched, please send again.")
        } else {
            format!("{answer}\n有 {lost} 个文件没收到，请重发。")
        };
    }
    // (a core that ended before this gets the message again; what it did already it does not do twice)
    core.store.phone(|s| remember(&mut s.recent, m.id.clone(), 64))?;
    let answer = answer.trim();
    if !answer.is_empty() {
        let _one = core.phone.sending.lock().await;
        if let Err(e) = send(core, Outbound::Text(answer.into())).await {
            log(&format!("WeChat: answering: {e:#}"));
        }
    }
    // (they are at the phone, whatever is in front on the computer)
    send_due(core).await.map(drop)
}

enum Placed {
    /// Nothing more to do than to say this.
    Told(String),
    Does(Does),
}

struct Does {
    act: Act,
    /// What is said of it, after the post's name.
    word: String,
}

/// Where it goes.
fn place(tx: &Tx, words: Words, m: &Inbound, files: Vec<String>) -> rusqlite::Result<Placed> {
    let state = tx.phone(|s| s.clone())?;
    let kept = state.kept.clone().filter(|k| now().0 - k.at < KEPT).unwrap_or_default();
    let projects = tx.projects()?;
    let current = match state.project.filter(|id| projects.iter().any(|p| p.id.0 == *id)) {
        Some(id) => Some(id),
        None => tx.last_used_project()?.or(projects.first().map(|p| p.id.0)),
    };
    // everything there is: what was kept, then this; `own`: this text goes where it says, a kept one does not
    let passed_over = Cell::new(false);
    let whole = |text: &str, own: bool| {
        passed_over.set(own && !text.is_empty() && !kept.text.is_empty());
        let before = if passed_over.get() { "" } else { &*kept.text };
        let lines = [before, text].into_iter().map(String::from).chain(kept.files.clone()).chain(files.clone());
        lines.filter(|l| !l.is_empty()).collect::<Vec<_>>().join("\n")
    };
    let new = |project: i64, body: String| {
        let act = Act::Post { project: Id(project), body, origin: None };
        Ok(Placed::Does(Does { act, word: words.pick("开了新帖", "new").into() }))
    };
    let keep = |text: &str| {
        let text = [&*kept.text, text].into_iter().filter(|t| !t.is_empty()).collect::<Vec<_>>().join("\n");
        let files = kept.files.iter().chain(&files).cloned().collect();
        tx.phone(|s| s.kept = Some(Kept { at: now().0, text, files }))
    };

    let mut quoted = m.quoted.as_deref().map_or(Ok(Vec::new()), |t| posts_in(tx, t))?;
    if quoted.is_empty()
        && let Some(id) = &m.quoted_id
    {
        quoted = state.echoes.iter().find(|(echo, _)| echo == id).map(|e| e.1.clone()).unwrap_or_default();
    }

    let mut placed = match read(&m.text) {
        // (pictures alone)
        Said::Text("") => {
            if let Some((at, post)) = state.went
                && now().0 - at < FOLLOWS
                && let Some(post) = tx.post(post)?
            {
                return Ok(Placed::Does(into_post(tx, words, &post, whole("", true))?));
            }
            keep("")?;
            let got = words.pick("收到，等您下一句话再一起送出。", "Got it; it goes with your next text.");
            Ok(Placed::Told(got.into()))
        }
        Said::More if files.is_empty() => {
            let due = tx.due(state.since)?;
            let none = words.pick("没有在等您的新内容。", "Nothing new waits for you.");
            Ok(Placed::Told(if due.is_empty() { none.into() } else { String::new() }))
        }
        Said::List if files.is_empty() => list(tx, words, &projects, current).map(Placed::Told),
        Said::To(n, text) => {
            // the one of that number the conversation was about last, else the project's
            let mut found = None;
            for id in state.named.iter().rev() {
                found = tx.post(*id)?.filter(|p| p.n == n && projects.iter().any(|x| x.id == p.project));
                if found.is_some() {
                    break;
                }
            }
            if let (None, Some(project)) = (&found, current) {
                found = tx.post_numbered(project, n)?;
            }
            let Some(post) = found else {
                let none =
                    if words.english { format!("There is no #{n}.") } else { format!("没有 #{n} 这一帖。") };
                return Ok(Placed::Told(none));
            };
            let whole = whole(text, true);
            if whole.is_empty() {
                return show(tx, words, &post).map(Placed::Told);
            }
            Ok(Placed::Does(into_post(tx, words, &post, whole)?))
        }
        Said::Project(_) if projects.is_empty() => Ok(Placed::Told(no_project(words))),
        Said::Project(rest) => {
            let Some((project, text)) = project(&projects, rest) else {
                let names: Vec<String> = projects.iter().map(|p| format!("/{}", p.name)).collect();
                return Ok(Placed::Told(format!("{}\n{}", words.pick("项目：", "Projects:"), names.join("\n"))));
            };
            tx.phone(|s| s.project = Some(project.id.0))?;
            if text.is_empty() && files.is_empty() {
                let now_in = words.pick("新帖开在", "New posts go to ");
                return Ok(Placed::Told(format!("{now_in} {}", project.name)));
            }
            new(project.id.0, whole(text, true))
        }
        Said::New(text) => match current {
            Some(project) if !whole(text, true).is_empty() => new(project, whole(text, true)),
            Some(_) => Ok(Placed::Told(words.pick("+ 后面写新帖的内容。", "Write the new post after the +.").into())),
            None => Ok(Placed::Told(no_project(words))),
        },
        Said::Text(_) | Said::More | Said::List => {
            let text = m.text.trim();
            let waiting = tx.shown_waiting()?;
            let mut into = quoted;
            if into.is_empty() {
                into = waiting.iter().filter(|i| !matches!(i.what, What::Missing(_))).map(|i| i.post.id.0).collect();
                into.sort_unstable();
                into.dedup();
            }
            match (&into[..], current) {
                ([one], _) => match tx.post(*one)? {
                    Some(post) => Ok(Placed::Does(into_post(tx, words, &post, whole(text, false))?)),
                    None => Ok(Placed::Told(words.pick("那一帖不在了。", "That post is gone.").into())),
                },
                ([], Some(project)) => new(project, whole(text, false)),
                ([], None) => Ok(Placed::Told(no_project(words))),
                _ => {
                    keep(text)?;
                    let ask = words.pick(
                        "还没送出。是给哪一帖的？回「#号码」就送过去，回「+」开新帖：",
                        "Not sent yet. Which post is it for? \"#number\" sends it there, \"+\" makes a new post:",
                    );
                    let mut lines = vec![ask.to_string()];
                    for id in into {
                        let Some(post) = tx.post(id)? else { continue };
                        tx.phone(|s| remember(&mut s.named, id, 50))?;
                        let project = projects.iter().find(|p| p.id == post.project).map_or("", |p| &p.name);
                        lines.push(format!("{}{}", head(project, post.n), post.title));
                    }
                    Ok(Placed::Told(lines.join("\n")))
                }
            }
        }
    }?;
    if let Placed::Does(does) = &mut placed
        && passed_over.get()
    {
        let not_sent = words.pick("前面留着的那句没有送出：", "What you wrote before was not sent: ");
        does.word.push_str(&format!("\n{not_sent}{}", first_line(&kept.text, 80)));
    }
    Ok(placed)
}

fn no_project(words: Words) -> String {
    words.pick("还没有项目，请先在电脑上加一个。", "There is no project yet: add one on the computer.").into()
}

/// The text goes into the post, as the answer if one question is open there.
fn into_post(tx: &Tx, words: Words, post: &Post, text: String) -> rusqlite::Result<Does> {
    let open = tx.open_questions(post.id.0)?;
    let [asked] = &open[..] else {
        let act = Act::Say { post: post.id, parent: None, body: text };
        return Ok(Does { act, word: words.pick("写进去了", "said").into() });
    };
    let (picked, rest) = option(&text, asked.options.len());
    let body = Some(rest.to_string()).filter(|r| !r.is_empty());
    let mut word = words.pick("算作回答", "taken as the answer").to_string();
    if let Some(n) = picked {
        let taken = usize::try_from(n).ok().and_then(|n| asked.options.get(n)).map_or("", |o| o);
        word = format!("{word}{}{}. {taken}", words.pick("：", ": "), letter(n));
    }
    Ok(Does { act: Act::Answer { question: asked.id, option: picked, body }, word })
}

/// Does it, once for each message, and says where it went.
fn carry_out(core: &Core, words: Words, message: &str, does: Does) -> Result<String> {
    let new = matches!(does.act, Act::Post { .. });
    let into = match &does.act {
        Act::Say { post, .. } => Some(*post),
        Act::Answer { question, .. } => core.store.write(|tx| tx.question(question.0))?.map(|q| q.post),
        _ => None,
    };
    let request = Request { key: format!("wechat-{message}"), act: does.act };
    let did: Did = match flow::act(&core.store, Who::Boss, &request) {
        Ok(did) => did,
        Err(Error::Refused(r)) => {
            core.store.phone(|s| s.kept = None)?;
            log(&format!("WeChat: a message of the boss's was refused: {}", r.message));
            let why = match r.code {
                Refusal::NotFound | Refusal::Gone => words.pick("那边已经不在了。", "it is gone."),
                Refusal::Conflict => words.pick(
                    "那边刚刚变了。发「?」看现在的情况。",
                    "it changed just now. Send \"?\" to see how things stand.",
                ),
                _ => words.pick("后台没有收下，请在电脑上写。", "the core did not take it. Write it on the computer."),
            };
            return Ok(format!("{}{}", words.pick("没有送出：", "Not sent: "), why));
        }
        Err(Error::Broken(e)) => return Err(e),
    };
    let post = into.filter(|_| !new).unwrap_or(did.id).0;
    Ok(core.store.write(|tx| {
        tx.phone(|s| {
            s.kept = None;
            s.went = Some((now().0, post));
            remember(&mut s.named, post, 50);
        })?;
        let Some(post) = tx.post(post)? else { return Ok::<_, rusqlite::Error>(String::new()) };
        tx.phone(|s| s.project = Some(post.project.0))?;
        let project = tx.project(post.project.0)?.map(|p| p.name).unwrap_or_default();
        Ok(format!("→ {}{}", head(&project, post.n), does.word))
    })?)
}

/// How a post stands.
fn show(tx: &Tx, words: Words, post: &Post) -> rusqlite::Result<String> {
    tx.phone(|s| remember(&mut s.named, post.id.0, 50))?;
    let project = tx.project(post.project.0)?.map(|p| p.name).unwrap_or_default();
    let mut out = String::new();
    for item in tx.waits_for_boss()?.iter().filter(|i| i.post.id == post.id) {
        tx.tell_phone(&item.key, true)?;
        out.push_str(&format!("{}\n\n", entry(words, item)));
    }
    if !out.is_empty() {
        return Ok(out.trim_end().into());
    }
    let state = match post.state {
        PostState::Done => words.pick("✅ 已解决", "✅ Solved"),
        PostState::Halted => words.pick("⏸ 停着", "⏸ Stopped"),
        _ => words.pick("在做", "At work"),
    };
    let last = match (&post.result, &post.last) {
        (Some(result), _) => words.plain(result),
        (None, Some(last)) => last.text.clone(),
        _ => String::new(),
    };
    Ok(format!("{}{}\n{state}\n{last}", head(&project, post.n), post.title).trim_end().into())
}

/// What waits for the boss, what is at work, and the projects.
fn list(tx: &Tx, words: Words, projects: &[Project], current: Option<i64>) -> rusqlite::Result<String> {
    let name = |p: &Post| projects.iter().find(|x| x.id == p.project).map_or("", |x| &x.name);
    let mut lines = Vec::new();
    let waiting = tx.waits_for_boss()?;
    if waiting.is_empty() {
        lines.push(words.pick("没有在等您的。", "Nothing waits for you.").to_string());
    } else {
        lines.push(words.pick("等您：", "Waiting for you:").into());
    }
    for item in waiting.iter().take(LISTED) {
        let post = &item.post;
        tx.phone(|s| remember(&mut s.named, post.id.0, 50))?;
        // (in full only what was not on the phone yet would be long: its first line, and what there is to choose)
        let more = match &item.what {
            What::Asks(q, body) => {
                tx.tell_phone(&item.key, true)?;
                format!("{}{}", first_line(&words.plain(body), 80), options(words, &q.options, q.best))
            }
            What::Missing(_) => {
                lines.push(entry(words, item));
                continue;
            }
            _ => {
                tx.tell_phone(&item.key, true)?;
                words.pick("停下了", "stopped").into()
            }
        };
        lines.push(format!("{}{}\n{more}", head(&item.project, post.n), post.title));
    }
    let more = |all: usize| {
        let left = all.saturating_sub(LISTED);
        (left > 0).then(|| if words.english { format!("… {left} more") } else { format!("…还有 {left} 帖") })
    };
    lines.extend(more(waiting.len()));
    let at_work = tx.at_work()?;
    if !at_work.is_empty() {
        lines.push(words.pick("\n在做：", "\nAt work:").into());
        lines.extend(at_work.iter().take(LISTED).map(|p| format!("{}{}", head(name(p), p.n), p.title)));
        lines.extend(more(at_work.len()));
    }
    if projects.len() > 1 {
        lines.push(words.pick("\n项目（/名字 切换）：", "\nProjects (/name to change):").into());
        for p in projects {
            let here = if current == Some(p.id.0) {
                words.pick(" ← 新帖开在这里", " ← new posts go here")
            } else {
                ""
            };
            lines.push(format!("/{}{here}", p.name));
        }
    }
    Ok(lines.join("\n"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_the_boss_means() {
        assert_eq!(read(" 。"), Said::More);
        assert_eq!(read("？"), Said::List);
        assert_eq!(read("#12"), Said::To(12, ""));
        assert_eq!(read("＃12好的"), Said::To(12, "好的"));
        assert_eq!(read("#12：a\nb "), Said::To(12, "a\nb"));
        assert_eq!(read("+ 图标糊了"), Said::New("图标糊了"));
        assert_eq!(read("／forum 图标"), Said::Project("forum 图标"));
        for text in ["# heading", "?what", "...", "C++"] {
            assert_eq!(read(text), Said::Text(text));
        }
    }

    #[test]
    fn an_option_is_a_letter_that_stands_alone() {
        assert_eq!(option("b", 2), (Some(1), ""));
        assert_eq!(option("B：但小一点", 2), (Some(1), "但小一点"));
        assert_eq!(option("b 但小一点", 2), (Some(1), "但小一点"));
        assert_eq!(option("b, but smaller", 2), (Some(1), "but smaller"));
        assert_eq!(option("a\n![x](quattro:file/1)", 2), (Some(0), "![x](quattro:file/1)"));
        for text in ["C", "Both", "好", "b2", "A bit smaller please"] {
            assert_eq!(option(text, 2), (None, text));
        }
    }

    #[test]
    fn projects_by_name() {
        let named = |id, name: &str| Project {
            id: Id(id),
            rev: crate::contract::Rev(0),
            name: name.into(),
            path: String::new(),
            missing: false,
            sections: vec![],
        };
        let projects = [named(1, "my app"), named(2, "my"), named(3, "论坛"), named(4, "quattro")];
        let found = |text| project(&projects, text).map(|(p, rest)| (p.id.0, rest));
        assert_eq!(found("my app fix it"), Some((1, "fix it")));
        assert_eq!(found("MY fix it"), Some((2, "fix it")));
        assert_eq!(found("论坛"), Some((3, "")));
        assert_eq!(found("qua 图标"), Some((4, "图标")));
        assert_eq!((found("m x"), found("论"), found("")), (None, Some((3, "")), None));
        assert_eq!(heads("❓【my app #3】A #4\n\n✅【论坛 #12】B"), [("my app", 3), ("论坛", 12)]);
    }
}
