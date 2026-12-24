//! The boss's phone: what waits for them goes there, and they answer there. The rules are in `contract/README.md`
//! (WeChat); how WeChat is spoken to is in `ilink`.

pub mod ilink;
mod said;
mod words;

use std::collections::BTreeSet;
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

use anyhow::{Context, Result};
use axum::body::Body;
use tokio::sync::{mpsc, watch};

use self::ilink::{Account, Failed, ILink, Inbound, MAX_SENT, MAX_TEXT, NotScanned, Outbound, Step, WINDOW};
use self::words::Words;
use crate::contract::{File, Id, Refusal, WeChat, WeChatAct, WeChatState};
use crate::core::Core;
use crate::flow::{Error, refuse};
use crate::store::now;
use crate::store::phone::{Item, State, What, remember};
use crate::{file, log};

/// So many pictures and files go out after a text.
const MOST_FILES: usize = 2;
/// The next try when WeChat could not be reached.
const TRY_AGAIN: Duration = Duration::from_secs(30);

pub struct Phone {
    ilink: ILink,
    /// So long after the boss had a window in front nothing goes out.
    away: Duration,
    /// So long more is waited for.
    gather: Duration,
    login: Mutex<Option<Login>>,
    /// Windows the boss has in front now, and when the last one was.
    front: Mutex<(usize, Instant)>,
    /// Told when the account, the switch or `front` changed.
    changed: watch::Sender<()>,
    /// One message at a time: they are counted.
    sending: tokio::sync::Mutex<()>,
}

struct Login {
    state: WeChatState,
    qr: Option<String>,
    error: Option<String>,
    codes: mpsc::UnboundedSender<String>,
    task: Option<tokio::task::AbortHandle>,
}

impl Default for Phone {
    fn default() -> Self {
        Self::new(ILink::default(), Duration::from_secs(60), Duration::from_secs(5))
    }
}

/// A window the boss has in front, until it is dropped.
pub struct InFront<'a>(&'a Phone);

impl Drop for InFront<'_> {
    fn drop(&mut self) {
        let mut front = lock(&self.0.front);
        *front = (front.0.saturating_sub(1), Instant::now());
        drop(front);
        self.0.changed.send_replace(());
    }
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

impl Phone {
    pub fn new(ilink: ILink, away: Duration, gather: Duration) -> Self {
        Self {
            ilink,
            away,
            gather,
            login: Mutex::default(),
            // (a window that is open connects to a new core within that time)
            front: Mutex::new((0, Instant::now())),
            changed: watch::Sender::new(()),
            sending: tokio::sync::Mutex::default(),
        }
    }

    pub fn in_front(&self) -> InFront<'_> {
        lock(&self.front).0 += 1;
        InFront(self)
    }

    /// How long nothing may go out yet; `None`: until the boss leaves the window.
    fn quiet(&self) -> Option<Duration> {
        let (windows, last) = *lock(&self.front);
        (windows == 0).then(|| self.away.saturating_sub(last.elapsed()))
    }
}

// ---------------------------------------------------------------- settings

pub fn status(core: &Core) -> Result<WeChat> {
    let (state, waits) = core.store.write(|tx| {
        let state = tx.phone(|s| s.clone())?;
        let waits = if state.account.is_some() && state.on { tx.due(state.since)?.len() } else { 0 };
        Ok::<_, rusqlite::Error>((state, waits))
    })?;
    let login = lock(&core.phone.login);
    let stands = match (&state.account, login.as_ref().filter(|l| l.task.is_some())) {
        (_, Some(login)) => login.state,
        (None, _) => WeChatState::None,
        _ if state.expired => WeChatState::Expired,
        _ if state.on => WeChatState::On,
        _ => WeChatState::Off,
    };
    Ok(WeChat {
        state: stands,
        qr: login.as_ref().and_then(|l| l.qr.clone()).filter(|_| stands == WeChatState::Scan),
        error: login.as_ref().and_then(|l| l.error.clone()),
        waits: if can_send(&state) { 0 } else { waits as i64 },
    })
}

pub fn act(core: &std::sync::Arc<Core>, act: WeChatAct) -> Result<(), Error> {
    let phone = &core.phone;
    match act {
        WeChatAct::Connect { lang } => {
            let english = english(&lang)?;
            let (codes, typed) = mpsc::unbounded_channel();
            let begun = Login { state: WeChatState::Starting, qr: None, error: None, codes, task: None };
            let mut login = lock(&phone.login);
            if let Some(task) = login.replace(begun).and_then(|l| l.task) {
                task.abort();
            }
            let task = tokio::spawn(connect(core.clone(), typed, english)).abort_handle();
            if let Some(login) = &mut *login {
                login.task = Some(task);
            }
        }
        WeChatAct::Code { code } => {
            let sent = lock(&phone.login)
                .as_ref()
                .is_some_and(|l| l.state == WeChatState::Code && l.codes.send(code.trim().into()).is_ok());
            if !sent {
                return Err(refuse(Refusal::Conflict, "no code is wanted now"));
            }
        }
        WeChatAct::Cancel => {
            if let Some(task) = lock(&phone.login).take().and_then(|l| l.task) {
                task.abort();
            }
        }
        WeChatAct::On { lang } => {
            let english = english(&lang)?;
            core.store.write(|tx| {
                let there = tx.phone(|s| {
                    s.english = english;
                    s.account.is_some().then_some(s.on)
                })?;
                match there {
                    None => Err(refuse(Refusal::Conflict, "no account is connected")),
                    Some(true) => Ok(()),
                    Some(false) => Ok(begin(tx)?),
                }
            })?;
        }
        WeChatAct::Off => core.store.phone(|s| s.on = false)?,
        WeChatAct::Disconnect => {
            if let Some(task) = lock(&phone.login).take().and_then(|l| l.task) {
                task.abort();
            }
            core.store.phone(|s| *s = State { english: s.english, ..State::default() })?;
        }
    }
    phone.changed.send_replace(());
    Ok(())
}

fn english(lang: &str) -> Result<bool, Error> {
    match lang {
        "zh" => Ok(false),
        "en" => Ok(true),
        _ => Err(refuse(Refusal::Invalid, "lang is zh or en")),
    }
}

/// On from now: what is there already is no news.
fn begin(tx: &crate::store::Tx) -> rusqlite::Result<()> {
    for item in tx.due(tx.now.0)? {
        tx.tell_phone(&item.key, false)?;
    }
    tx.phone(|s| (s.on, s.since) = (true, tx.now.0))
}

async fn connect(core: std::sync::Arc<Core>, typed: mpsc::UnboundedReceiver<String>, english: bool) {
    let phone = &core.phone;
    let step = |step: Step| {
        if let Some(login) = &mut *lock(&phone.login) {
            (login.state, login.qr) = match step {
                Step::Qr(svg) => (WeChatState::Scan, Some(svg)),
                Step::Scanned => (WeChatState::Confirm, None),
                Step::NeedCode => (WeChatState::Code, None),
            };
        }
    };
    let connected = match phone.ilink.login(step, typed).await {
        Ok(account) => core.store.write(|tx| enter(tx, account, english)).context("keeping the account"),
        Err(e) => Err(e),
    };
    let mut login = lock(&phone.login);
    match connected {
        Ok(()) => *login = None,
        Err(e) => {
            log(&format!("connecting WeChat: {e:#}"));
            if let Some(login) = &mut *login {
                (login.task, login.error) = (None, Some(why_not(Words { english }, &e).into()));
            }
        }
    }
    drop(login);
    phone.changed.send_replace(());
}

/// Why connecting did not work, for the boss; the log has the rest.
fn why_not(words: Words, e: &anyhow::Error) -> &'static str {
    if e.is::<NotScanned>() {
        return words
            .pick("没有在手机上及时确认，请重新扫码。", "It was not confirmed on the phone in time. Scan again.");
    }
    if e.chain().any(|e| e.is::<reqwest::Error>()) {
        return words
            .pick("连不上微信，请检查网络后重试。", "WeChat cannot be reached. Check the network and try again.");
    }
    words.pick("微信没有接受这次连接，请重试。", "WeChat did not accept the connection. Try again.")
}

/// The account is there. The same one again goes on where it was.
fn enter(tx: &crate::store::Tx, account: Account, english: bool) -> rusqlite::Result<()> {
    let goes_on = tx.phone(|s| {
        let same = s.account.as_ref().is_some_and(|a| a.owner == account.owner);
        if !same {
            *s = State::default();
        }
        // (the stream and the right to send are the new login's)
        (s.cursor, s.reply_token) = (String::new(), None);
        (s.account, s.english, s.expired) = (Some(account), english, false);
        same && s.on
    })?;
    if goes_on { Ok(()) } else { begin(tx) }
}

// ---------------------------------------------------------------- both ways, for as long as the core runs

pub async fn work(core: &Core) {
    tokio::join!(listen(core), tell(core));
}

async fn listen(core: &Core) {
    let mut changed = core.phone.changed.subscribe();
    let mut failed = 0;
    loop {
        changed.borrow_and_update();
        let state = core.store.phone(|s| s.clone()).unwrap_or_default();
        let Some(account) = state.account.filter(|_| state.on && !state.expired) else {
            let _ = changed.changed().await;
            continue;
        };
        let polled = tokio::select! {
            polled = core.phone.ilink.poll(&account, &state.cursor) => polled,
            _ = changed.changed() => continue,
        };
        // (only if it is still that account's)
        let keep = |f: &dyn Fn(&mut State)| {
            let kept = core.store.phone(|s| {
                if s.account.as_ref() == Some(&account) {
                    f(s);
                }
            });
            if let Err(e) = kept {
                log(&format!("WeChat: {e}"));
            }
        };
        let wait = match polled {
            Ok(batch) => {
                failed = 0;
                for message in batch.messages {
                    if let Err(e) = said::hear(core, &account, message).await {
                        log(&format!("WeChat: a message of the boss's: {e:#}"));
                    }
                }
                // (after what it brought: a core that ends here gets it again, and knows it)
                keep(&|s| s.cursor.clone_from(&batch.cursor));
                continue;
            }
            Err(Failed::Expired) => {
                log("WeChat: the login ran out");
                keep(&|s| s.expired = true);
                continue;
            }
            Err(Failed::WindowClosed) => TRY_AGAIN,
            Err(Failed::Other(e)) => {
                failed += 1;
                if failed == 1 {
                    log(&format!("WeChat cannot be reached: {e:#}"));
                }
                if failed < 5 { Duration::from_secs(2) } else { TRY_AGAIN }
            }
        };
        tokio::select! {
            () = tokio::time::sleep(wait) => {}
            _ = changed.changed() => {}
        }
    }
}

async fn tell(core: &Core) {
    let (mut written, mut changed) = (core.store.changed(), core.phone.changed.subscribe());
    loop {
        // (what is due is worked out after it: nothing that is taken back at once goes out)
        tokio::time::sleep(core.phone.gather).await;
        written.borrow_and_update();
        changed.borrow_and_update();
        let again = match core.phone.quiet() {
            None => None,
            Some(quiet) if !quiet.is_zero() => Some(quiet),
            Some(_) => send_due(core).await.unwrap_or_else(|e| {
                log(&format!("WeChat: sending: {e:#}"));
                Some(TRY_AGAIN)
            }),
        };
        let paused = async {
            match again {
                Some(wait) => tokio::time::sleep(wait).await,
                None => std::future::pending().await,
            }
        };
        tokio::select! {
            () = paused => {}
            _ = written.changed() => {}
            _ = changed.changed() => {}
        }
    }
}

fn can_send(s: &State) -> bool {
    s.account.is_some()
        && s.on
        && !s.expired
        && !s.closed
        && s.reply_token.is_some()
        && s.sent < MAX_SENT
        && now().0 - s.heard_at < i64::try_from(WINDOW.as_millis()).unwrap_or(i64::MAX)
}

/// One message with what is due, as far as WeChat takes it. When to try again, if it is not enough to wait for a
/// change.
async fn send_due(core: &Core) -> Result<Option<Duration>> {
    let _one = core.phone.sending.lock().await;
    loop {
        let (state, due) = core.store.write(|tx| {
            let state = tx.phone(|s| s.clone())?;
            let due = if can_send(&state) { tx.due(state.since)? } else { Vec::new() };
            Ok::<_, rusqlite::Error>((state, due))
        })?;
        if due.is_empty() {
            return Ok(None);
        }
        let words = Words { english: state.english };
        let (text, taken) = message(words, &due, state.sent + 2 >= MAX_SENT);
        let taken = &due[..taken];
        if !send(core, Outbound::Text(text)).await? {
            return Ok(None);
        }
        core.store.write(|tx| {
            for item in taken {
                tx.tell_phone(&item.key, true)?;
            }
            tx.phone(|s| {
                for item in taken {
                    remember(&mut s.named, item.post.id.0, 50);
                }
            })
        })?;
        send_files(core, words, taken).await?;
    }
}

/// Pictures and files of questions and results, while there is room: the last message is left for a text.
async fn send_files(core: &Core, words: Words, items: &[Item]) -> Result<()> {
    let mut ids = BTreeSet::new();
    for item in items {
        match &item.what {
            What::Asks(_, body) => ids.extend(file::named(body)),
            What::Solved => ids.extend(file::named(item.post.result.as_deref().unwrap_or_default())),
            _ => {}
        }
    }
    let files: Vec<(File, String)> = core.store.write(|tx| {
        let files = ids.iter().filter_map(|id| tx.file(Id(*id)).transpose());
        files.collect::<rusqlite::Result<_>>()
    })?;
    let mut left = files.len();
    for (kept, leaf) in files.into_iter().take(MOST_FILES) {
        if core.store.phone(|s| s.sent + 1 >= MAX_SENT)? {
            break;
        }
        let bytes = tokio::fs::read(file::path(&core.home, &leaf)).await?;
        let what = match file::image_type(&kept.name) {
            Some(_) => Outbound::Image(bytes),
            None => Outbound::File { name: kept.name, bytes },
        };
        match send(core, what).await {
            Ok(true) => left -= 1,
            Ok(false) => break,
            Err(e) => log(&format!("WeChat: a file did not go out: {e:#}")),
        }
    }
    if left > 0 {
        let more = if words.english {
            format!("{left} more file(s): see them on the computer.")
        } else {
            format!("还有 {left} 个文件，在电脑上看。")
        };
        send(core, Outbound::Text(more)).await?;
    }
    Ok(())
}

/// Sends one message and counts it; `false`: WeChat takes none now. The caller holds `sending`.
async fn send(core: &Core, what: Outbound) -> Result<bool> {
    let state = core.store.phone(|s| s.clone())?;
    let (true, Some(account), Some(token)) = (can_send(&state), &state.account, &state.reply_token) else {
        return Ok(false);
    };
    let sent = core.phone.ilink.send(account, token, what).await;
    core.store.phone(|s| match &sent {
        Ok(()) => s.sent += 1,
        // (unless the boss wrote meanwhile)
        Err(Failed::WindowClosed) => s.closed = s.reply_token == state.reply_token,
        Err(Failed::Expired) => s.expired = s.account == state.account,
        Err(Failed::Other(_)) => {}
    })?;
    match sent {
        Ok(()) => Ok(true),
        Err(Failed::Other(e)) => Err(e),
        Err(_) => Ok(false),
    }
}

/// How a post is named, so that a quote of it is understood: see `said::heads`.
fn head(project: &str, n: i64) -> String {
    format!("【{project} #{n}】")
}

fn options(words: Words, options: &[String], best: Option<i64>) -> String {
    let mut out = String::new();
    for (i, option) in (0..).zip(options) {
        let best = if best == Some(i) { words.pick("（建议）", " (recommended)") } else { "" };
        out.push_str(&format!("\n{}. {option}{best}", said::letter(i)));
    }
    out
}

fn entry(words: Words, item: &Item) -> String {
    let (post, head) = (&item.post, head(&item.project, item.post.n));
    match &item.what {
        What::Asks(q, body) => {
            format!("❓{head}{}\n{}{}", post.title, words.plain(body), options(words, &q.options, q.best))
        }
        What::Solved => {
            format!("✅{head}{}\n{}", post.title, words.plain(post.result.as_deref().unwrap_or_default()))
        }
        What::Stopped => {
            let why = post.error.as_deref().unwrap_or(words.pick("没人知道怎么接着做", "nobody knew how to go on"));
            let stopped = words.pick("停下了，您写一句才会继续：", "Stopped until you write: ");
            format!("⏸{head}{}\n{stopped}{}", post.title, words.plain(why))
        }
        What::Missing(n) => {
            let project = &item.project;
            if words.english {
                format!("⏸{project}: its folder is gone, {n} post(s) stand still. Choose the folder on the computer.")
            } else {
                format!("⏸{project}：文件夹不见了，{n} 帖停着。请在电脑上重新选文件夹。")
            }
        }
    }
}

/// As many of them as one message holds, and how many that is.
fn message(words: Words, due: &[Item], nearly_all: bool) -> (String, usize) {
    let mut text = String::new();
    let mut taken = 0;
    for item in due {
        let entry = entry(words, item);
        // (room for the lines below)
        if taken > 0 && text.chars().count() + entry.chars().count() > MAX_TEXT - 400 {
            break;
        }
        if taken > 0 {
            text.push_str("\n\n");
        }
        text.push_str(&entry);
        taken += 1;
    }
    let asked = due[..taken].iter().filter(|i| matches!(i.what, What::Asks(..) | What::Stopped)).count();
    if asked > 1 {
        text.push_str(words.pick("\n\n回哪一帖：#号码 内容，或引用那条", "\n\nTo answer one: #number text"));
    }
    if nearly_all {
        let note = "\n\n—— 微信快不让再发了，回「.」可以接着收";
        text.push_str(words.pick(note, "\n\n— WeChat takes hardly any more; send \".\" to go on"));
    }
    (text, taken)
}

/// The file as a link for a text.
async fn keep_file(core: &Core, media: &ilink::Media) -> Result<String> {
    let bytes = core.phone.ilink.fetch(media).await?;
    let name = media.name.clone().unwrap_or_else(|| format!("wechat.{}", media.ext));
    let name: String = name.chars().map(|c| if c.is_control() || "/\\".contains(c) { '_' } else { c }).collect();
    match file::save(&core.store, &core.home, name, Body::from(bytes)).await {
        Ok(file) => Ok(file::link(&file)),
        Err(Error::Refused(r)) => anyhow::bail!(r.message),
        Err(Error::Broken(e)) => Err(e),
    }
}

/// Takes the boss's message in; `None`: not theirs, or known already.
fn receive(state: &mut State, account: &Account, m: &Inbound) -> Option<()> {
    if state.account.as_ref() != Some(account) || m.from != account.owner || state.recent.contains(&m.id) {
        return None;
    }
    if let Some(token) = &m.reply_token {
        state.reply_token = Some(token.clone());
    }
    (state.heard_at, state.sent, state.closed) = (now().0, 0, false);
    // (written while it was off)
    (m.at == 0 || m.at >= state.since).then_some(())
}
