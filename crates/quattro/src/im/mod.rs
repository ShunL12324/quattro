//! IM channels: the boss chats with groups from an IM app (WeChat first).
//!
//! - A group is on at most one channel (`groups.im_channel`); a channel serves any number of
//!   groups. What the boss types on a channel goes to the channel's focused group (the last one
//!   picked with `/N`); `/N text` sends to group N.
//! - From the IM the boss talks to the lead: a message goes to the lead (and to a member it
//!   names). Groups are not mirrored: the lead pushes what the boss needs (`quattro say --im`,
//!   `quattro ask --im`), every push labelled with its group.
//! - A channel may limit pushes (WeChat: about 10 per message from the boss, within 24 h). A push
//!   it does not take is held (`im_outbox`) and sent when the boss writes again ("." sends only
//!   that).
//! - The daemon polls each logged-in channel; the cursor, reply token and budget live in
//!   `im_channels`, so a restart or a handover to a newer daemon continues where it was.
//!
//! - In a project with threads the text finds its chat by itself (`threads`): a quote, `+ text`, or
//!   what the talk was about; one line back says where it went.
//!
//! The protocol of each IM lives in its driver (`Channel`); this hub is the same for all.

pub mod channel;
mod login;
mod outbox;
pub mod remote;
pub(crate) mod text;
mod threads;
pub mod wechat;

use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::AtomicUsize;
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime};

use anyhow::{Context, Result};
use serde_json::{Value, json};
use tokio_util::sync::CancellationToken;

use self::channel::{Auth, Channel, Inbound, MediaKind, PollError};
use self::login::{Login, emit_status};
pub use self::login::{begin_login, bind, cancel_login, logout, set_lang, start, status, submit_code};
use self::outbox::{can_push, flush, say};
pub use self::outbox::{Pushed, passed_on, push, settle};
use self::text::Words;
pub use self::threads::facts_text;
use crate::app::App;
use crate::model::{BOSS, Group, Message};
use crate::store::{ChannelState, MessageExtra, RemoteFocus, Who};

/// Messages the boss writes while no group is chosen are kept this long for the next `/N` (all of
/// them, in order; older ones are not sent, and the boss is told which).
const STASH_FOR: Duration = Duration::from_secs(10 * 60);
/// The ids of the boss's latest messages kept to skip a repeated delivery.
const RECENT: usize = 64;

/// The channels Quattro knows and what is going on with them.
pub struct Hub {
    channels: Vec<Arc<dyn Channel>>,
    logins: Mutex<HashMap<&'static str, Login>>,
    stash: Mutex<HashMap<&'static str, Vec<(SystemTime, Inbound)>>>,
    pollers: Mutex<HashMap<&'static str, CancellationToken>>,
    /// One push at a time per daemon (the budget is counted in order).
    send_lock: tokio::sync::Mutex<()>,
    /// One [`flush`] at a time (a login can meet a message): each held push goes out once.
    flushing: tokio::sync::Mutex<()>,
    /// Pushes going out now (a handover lets them finish).
    pub sending: AtomicUsize,
}

// Channels a test puts in place of the real ones, for the apps made on its thread.
#[cfg(test)]
thread_local! {
    pub(crate) static TEST_CHANNELS: std::cell::RefCell<Option<Vec<Arc<dyn Channel>>>> =
        const { std::cell::RefCell::new(None) };
}

impl Default for Hub {
    fn default() -> Self {
        let channels: Vec<Arc<dyn Channel>> = vec![Arc::new(wechat::WeChat::new())];
        #[cfg(test)]
        let channels = TEST_CHANNELS.with(|c| c.borrow().clone()).unwrap_or(channels);
        Self {
            channels,
            logins: Mutex::default(),
            stash: Mutex::default(),
            pollers: Mutex::default(),
            send_lock: tokio::sync::Mutex::new(()),
            flushing: tokio::sync::Mutex::new(()),
            sending: AtomicUsize::new(0),
        }
    }
}

/// Whether `id` names an IM channel Quattro has (a paired computer's claim is checked against it).
pub fn known(app: &App, id: &str) -> bool {
    app.im.channel(id).is_ok()
}

impl Hub {
    fn channel(&self, id: &str) -> Result<Arc<dyn Channel>> {
        self.channels.iter().find(|c| c.id() == id).cloned().with_context(|| format!("no IM channel {id:?}"))
    }
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

fn auth_of(st: &ChannelState) -> Option<Auth> {
    Some(Auth { data: st.auth.clone()?, owner: st.owner.clone()? })
}

// ---------------------------------------------------------------- receiving

/// One channel's message stream, while it is logged in and this daemon is not handing over.
/// One poller per channel and home: a second daemon sharing the home waits for the lock.
fn spawn_poller(app: &Arc<App>, ch: Arc<dyn Channel>) {
    let id = ch.id();
    let token = CancellationToken::new();
    if let Some(old) = lock(&app.im.pollers).insert(id, token.clone()) {
        old.cancel();
    }
    let app = app.clone();
    tokio::spawn(async move {
        let lock_path = app.cfg.home.join(format!("im-{id}.lock"));
        let file = loop {
            if token.is_cancelled() {
                return;
            }
            if let Ok(f) = std::fs::OpenOptions::new().create(true).truncate(false).write(true).open(&lock_path)
                && f.try_lock().is_ok()
            {
                break f;
            }
            tokio::time::sleep(Duration::from_secs(30)).await;
        };
        let mut failures = 0u32;
        while !token.is_cancelled() {
            // (an update that waits for a turn: the boss is still heard)
            if app.leaving() {
                tokio::time::sleep(Duration::from_secs(1)).await;
                continue;
            }
            let Ok(st) = app.db().channel_state(id) else { break };
            let Some(auth) = auth_of(&st).filter(|_| !st.stale) else { break };
            let polled = tokio::select! {
                r = ch.poll(&auth, &st.cursor) => r,
                _ = token.cancelled() => break,
            };
            match polled {
                Ok(batch) => {
                    failures = 0;
                    for m in batch.messages {
                        if let Err(e) = receive(&app, ch.as_ref(), m).await {
                            eprintln!("quattro: {id}: a message from the boss: {e:#}");
                        }
                    }
                    // the cursor moves once the batch is handled (a crash replays it; repeats are skipped)
                    // (one guard: a second app.db() inside an `if let` on the first would wait on itself)
                    let db = app.db();
                    if let Ok(mut st) = db.channel_state(id) {
                        st.cursor = batch.cursor;
                        let _ = db.save_channel_state(&st);
                    }
                }
                Err(PollError::AuthStale) => {
                    {
                        let db = app.db();
                        if let Ok(mut st) = db.channel_state(id) {
                            st.stale = true;
                            let _ = db.save_channel_state(&st);
                        }
                    }
                    eprintln!("quattro: {id}: the login expired; log in again");
                    emit_status(&app);
                    break;
                }
                Err(PollError::Other(e)) => {
                    failures += 1;
                    eprintln!("quattro: {id}: polling ({failures}): {e:#}");
                    let wait = if failures >= 5 { 30 } else { 2 };
                    tokio::time::sleep(Duration::from_secs(wait)).await;
                }
            }
        }
        drop(file);
    });
}

/// A message from the boss on a channel: handled once. It counts as had only once it is handled: if
/// the daemon goes down on the way (it may fetch files for minutes), the channel gives it again.
async fn receive(app: &Arc<App>, ch: &dyn Channel, m: Inbound) -> Result<()> {
    let (id, message) = (ch.id(), m.id.clone());
    let st = app.db().channel_state(id)?;
    if m.echo || st.owner.as_deref() != Some(m.from.as_str()) {
        return handle(app, ch, m).await;
    }
    if st.recent.contains(&message) {
        return Ok(());
    }
    let done = handle(app, ch, m).await;
    let db = app.db();
    let mut st = db.channel_state(id)?;
    st.recent.push(message);
    if st.recent.len() > RECENT {
        st.recent.remove(0);
    }
    db.save_channel_state(&st)?;
    done
}

async fn handle(app: &Arc<App>, ch: &dyn Channel, m: Inbound) -> Result<()> {
    let id = ch.id();
    let (words, owner_ok) = {
        let db = app.db();
        let mut st = db.channel_state(id)?;
        if m.echo {
            return db.im_echo(id, &m.text, &m.id);
        }
        if st.owner.as_deref() != Some(m.from.as_str()) {
            return Ok(());
        }
        // the boss wrote: the window opens again, with a fresh budget
        if let Some(t) = &m.reply_token {
            st.reply_token = Some(t.clone());
        }
        st.last_inbound_at = Some(now_ms());
        st.sent = 0;
        st.window_closed = false;
        db.save_channel_state(&st)?;
        (Words::new(&st.lang), true)
    };
    if !owner_ok {
        return Ok(());
    }
    emit_status(app);

    let text = m.text.trim().to_string();
    if m.voice_without_text && text.is_empty() && m.media.is_empty() {
        return say(app, ch, &words.voice_without_text()).await;
    }
    if text == "." && m.media.is_empty() {
        let held = flush(app, ch).await?;
        if held == 0 {
            say(app, ch, &words.nothing_held()).await?;
        }
        return Ok(());
    }
    if m.media.is_empty()
        && let Some(cmd) = text.strip_prefix('/').or_else(|| text.strip_prefix('／'))
    {
        command(app, ch, cmd.trim(), &m, words).await?;
        flush(app, ch).await?;
        return Ok(());
    }
    let target = focused(app, id)?;
    if threads::receive(app, ch, target.as_ref(), &m, words).await? {
        flush(app, ch).await?;
        return Ok(());
    }
    let Some(target) = target else {
        lock(&app.im.stash).entry(ch_id_static(ch)).or_default().push((SystemTime::now(), m));
        return say(app, ch, &format!("{}\n\n{}", words.no_current(), list_text(app, id, words).await?)).await;
    };
    deliver(app, ch, &target, &text, &m, None, None, words).await?;
    flush(app, ch).await?;
    Ok(())
}

fn ch_id_static(ch: &dyn Channel) -> &'static str {
    ch.id()
}

/// A chat the boss writes to from a channel: one here, or one on a paired computer.
#[derive(Clone, Debug)]
enum Target {
    Here(Group),
    There(RemoteFocus),
}

impl Target {
    fn label(&self) -> String {
        match self {
            Target::Here(g) => label(g),
            Target::There(f) => remote::label(f),
        }
    }
}

/// The group the boss writes to on a channel: the focused one (one on a paired computer first),
/// or the only one here on it, or — with one group in all and none on the channel — that one,
/// put on it.
fn focused(app: &App, id: &str) -> Result<Option<Target>> {
    let db = app.db();
    let st = db.channel_state(id)?;
    if let Some(f) = st.focus_remote {
        return Ok(Some(Target::There(f)));
    }
    if let Some(f) = st.focus
        && let Ok(g) = db.group(f)
        && g.im_channel.as_deref() == Some(id)
    {
        return Ok(Some(Target::Here(g)));
    }
    let on = db.channel_groups(id)?;
    let pick = match on.len() {
        1 => Some(on[0].clone()),
        0 => {
            let all = db.projects()?;
            (all.len() == 1 && all[0].im_channel.is_none()).then(|| all[0].clone())
        }
        _ => None,
    };
    drop(db);
    match pick {
        Some(g) => {
            focus(app, id, &Target::Here(g.clone()))?;
            Ok(Some(Target::Here(app.db().group(g.id)?)))
        }
        None => Ok(None),
    }
}

/// Makes a group the one the boss writes to (a group here is put on the channel).
fn focus(app: &App, id: &str, target: &Target) -> Result<()> {
    if let Target::Here(g) = target {
        bind(app, g.id, Some(id))?;
    }
    let db = app.db();
    let mut st = db.channel_state(id)?;
    match target {
        Target::Here(g) => {
            st.focus = Some(g.id);
            st.focus_remote = None;
        }
        Target::There(f) => st.focus_remote = Some(f.clone()),
    }
    db.save_channel_state(&st)?;
    drop(db);
    emit_status(app);
    Ok(())
}

/// What became of the boss's message in its chat.
#[derive(Debug)]
struct Sent {
    message: Option<i64>,
    /// The option its letter picked.
    choice: Option<String>,
}

/// The files of the boss's message; the boss is told of one that could not be had.
async fn fetch(app: &App, ch: &dyn Channel, m: &Inbound, w: Words) -> Result<Vec<(String, Vec<u8>)>> {
    let mut files = vec![];
    if !m.media.is_empty() {
        let auth = auth_of(&app.db().channel_state(ch.id())?).context("logged out")?;
        for (i, media) in m.media.iter().enumerate() {
            match ch.fetch(&auth, media).await {
                Ok(bytes) => {
                    let name = media.name.clone().unwrap_or_else(|| {
                        let ext = match media.kind {
                            MediaKind::Image => "jpg",
                            MediaKind::Video => "mp4",
                            MediaKind::File => "bin",
                        };
                        format!("{}-{}.{ext}", ch.id(), i + 1)
                    });
                    files.push((name, bytes));
                }
                Err(e) => say(app, ch, &w.attach_failed(&format!("{e:#}"))).await?,
            }
        }
    }
    Ok(files)
}

/// Files kept with the group: their paths.
fn keep_files(g: &Group, files: Vec<(String, Vec<u8>)>) -> Result<Vec<String>> {
    let mut paths = vec![];
    if !files.is_empty() {
        let dir = crate::attachments::dir(Path::new(&g.cwd));
        std::fs::create_dir_all(&dir)?;
        for (name, bytes) in files {
            let path = dir.join(crate::attachments::stored_name(&name));
            std::fs::write(&path, bytes)?;
            paths.push(path.to_string_lossy().into_owned());
        }
    }
    Ok(paths)
}

/// The mark of a message written on the channel.
fn via(ch: &dyn Channel, m: &Inbound) -> Value {
    let mut meta = json!({ "via": ch.id() });
    if m.voice {
        meta["voice"] = json!(true);
    }
    meta
}

/// The question a letter answers, the option and what is said besides: the one replied to, else the
/// only one waiting (with several, a stray letter could answer the wrong one: it stays text).
fn picks(open: &[Message], reply: Option<i64>, text: &str) -> Option<(i64, String, String)> {
    let (letter, rest) = option_letter(text)?;
    let ask = match (reply, open) {
        (Some(r), _) => open.iter().find(|a| a.id == r)?,
        (None, [one]) => one,
        _ => return None,
    };
    let has = ask.ask.as_ref().is_some_and(|o| o.options.iter().any(|o| o.id.eq_ignore_ascii_case(letter)));
    has.then(|| (ask.id, letter.to_uppercase(), rest.to_string()))
}

/// The boss's message into a group: as the boss, marked as from the channel (it reaches the lead,
/// and a member it names), files kept with the group. A group on a paired computer gets it through
/// the link to that computer; when that fails the boss is told it was not delivered (`None`).
/// `reply`: the message there it answers. `about`: what the lead has to know to place it
/// (threads::facts); then it is known to answer no question, and a letter in it picks no option.
#[allow(clippy::too_many_arguments)]
async fn deliver(
    app: &Arc<App>,
    ch: &dyn Channel,
    target: &Target,
    text: &str,
    m: &Inbound,
    reply: Option<i64>,
    about: Option<&Value>,
    w: Words,
) -> Result<Option<Sent>> {
    let files = fetch(app, ch, m, w).await?;
    if text.is_empty() && files.is_empty() {
        return Ok(None);
    }
    let said = |sent: Sent| {
        threads::note(app, ch, Who::Boss, target, sent.message, text, Some(&m.id));
        Some(sent)
    };
    let g = match target {
        Target::Here(g) => g,
        Target::There(f) => {
            let sent = match remote::api(app, f.host) {
                Some(api) => remote::deliver(&api, f, text, files, ch.id(), m.voice, reply, about)
                    .await
                    .map_err(|e| format!("{e:#}")),
                None => Err(w.offline(&f.computer)),
            };
            return match sent {
                Ok((sent, outdated)) => {
                    if outdated {
                        say(app, ch, &w.outdated(&f.computer)).await?;
                    }
                    Ok(said(sent))
                }
                Err(why) => say(app, ch, &w.not_delivered(&remote::label(f), &why)).await.map(|()| None),
            };
        }
    };
    let mut extra = MessageExtra {
        attachments: keep_files(g, files)?,
        meta: Some(via(ch, m)),
        reply_to: reply.filter(|r| app.db().message(g.id, *r).is_ok()),
        ..MessageExtra::default()
    };
    if let (Some(about), Some(meta)) = (about, &mut extra.meta) {
        meta["im_facts"] = about.clone();
    }
    let open = if about.is_some() { vec![] } else { app.db().open_asks(g.id)? };
    let picked = picks(&open, extra.reply_to, text);
    let mut words = text;
    if let Some((ask, letter, rest)) = &picked {
        extra.reply_to = Some(*ask);
        extra.choice = Some(letter.clone());
        words = rest;
    }
    // no receipt here: with one chat the boss knows where it went, and a push is worth more for
    // the lead's answer
    let sent = app.post(g.id, BOSS, words, &extra)?;
    Ok(said(Sent { message: Some(sent.id), choice: picked.map(|p| p.1) }))
}

/// `A`, `b`, `A：…`, `A …`: an option's letter and what follows it.
fn option_letter(text: &str) -> Option<(&str, &str)> {
    let t = text.trim();
    if !t.chars().next()?.is_ascii_alphabetic() {
        return None;
    }
    let rest = &t[1..];
    let separated = rest.chars().next().is_none_or(|n| n.is_whitespace() || "：:、.,，)）".contains(n));
    separated.then(|| (&t[..1], rest.trim_start_matches(|n: char| n.is_whitespace() || "：:、.,，)）".contains(n))))
}

/// A message's start, to tell the boss which one is meant.
fn preview(m: &Inbound, w: Words) -> String {
    let text = m.text.split_whitespace().collect::<Vec<_>>().join(" ");
    if text.is_empty() {
        return w.media_only();
    }
    if text.chars().count() > 20 { text.chars().take(20).collect::<String>() + "…" } else { text }
}

/// What the boss writes to a group with: a thread's push is answered in its project's main chat.
fn key(g: &Group) -> String {
    g.project.unwrap_or(g.id).to_string()
}

fn label(g: &Group) -> String {
    format!("#{} {}", key(g), g.name)
}

/// A group by `#id`, id or exact name; one on a paired computer by `H.G` (and whether that
/// computer is outdated, `remote::find`). `Err` (the computer's name) when that computer cannot be
/// reached.
async fn find_target(app: &App, key: &str) -> Result<Option<(Target, bool)>, String> {
    if let Some((host, group)) = remote::parse_key(key) {
        return remote::find(app, host, group).await.map(|f| f.map(|(f, old)| (Target::There(f), old)));
    }
    let key = key.trim().trim_start_matches('#');
    let db = app.db();
    let found = match key.parse::<i64>() {
        Ok(id) => db.group(id).ok().filter(|g| g.project.is_none()),
        Err(_) => db.projects().unwrap_or_default().into_iter().find(|g| g.name == key),
    };
    Ok(found.map(|g| (Target::Here(g), false)))
}

/// A command (the text after `/`).
async fn command(app: &Arc<App>, ch: &dyn Channel, cmd: &str, m: &Inbound, w: Words) -> Result<()> {
    let id = ch.id();
    let channel = w.channel(id, ch.name());
    let (verb, rest) = cmd.split_once(char::is_whitespace).map_or((cmd, ""), |(v, r)| (v, r.trim()));
    let verb = verb.to_lowercase();
    // `/N` and `/N text`: switch to group N (sending the text there)
    let picks = verb.parse::<i64>().is_ok() || remote::parse_key(&verb).is_some();
    if picks || ["bind", "b", "g", "群"].contains(&verb.as_str()) && !rest.is_empty() {
        let (key, text) = if picks {
            (verb.as_str(), rest)
        } else {
            rest.split_once(char::is_whitespace).map_or((rest, ""), |(k, t)| (k, t.trim()))
        };
        let (g, outdated) = match find_target(app, key).await {
            Ok(Some(g)) => g,
            Ok(None) => return say(app, ch, &w.no_such_group(key)).await,
            Err(computer) => return say(app, ch, &w.offline(&computer)).await,
        };
        focus(app, id, &g)?;
        // what was written before a group was chosen goes first, in order; too old, the boss is told
        let held = lock(&app.im.stash).remove(id).unwrap_or_default();
        let (fresh, stale): (Vec<_>, Vec<_>) =
            held.into_iter().partition(|(at, _)| at.elapsed().unwrap_or_default() < STASH_FOR);
        let sent_any = !fresh.is_empty() || !text.is_empty();
        if g.split() {
            let own = (!text.is_empty()).then(|| Inbound { text: text.into(), ..m.clone() });
            let items: Vec<Inbound> = fresh.into_iter().map(|(_, m)| m).chain(own).collect();
            let stale: Vec<String> = stale.iter().map(|(_, s)| preview(s, w)).collect();
            let notes: Vec<String> =
                (!stale.is_empty()).then(|| w.stash_expired(&stale, STASH_FOR.as_secs() / 60)).into_iter().collect();
            if sent_any {
                return match threads::place(app, ch, &g, items, notes, w).await {
                    Ok(()) => Ok(()),
                    Err(e) => say(app, ch, &w.not_delivered(&g.label(), &format!("{e:#}"))).await,
                };
            }
            let head = notes.into_iter().chain([w.switched(&g.label())]).collect::<Vec<_>>().join("\n");
            return threads::overview(app, ch, &g, Some(head), w).await;
        }
        for (_, held) in fresh {
            deliver(app, ch, &g, held.text.trim(), &held, None, None, w).await?;
        }
        if !text.is_empty() {
            deliver(app, ch, &g, text, m, None, None, w).await?;
        }
        let stale: Vec<String> = stale.iter().map(|(_, s)| preview(s, w)).collect();
        let note = (!stale.is_empty()).then(|| w.stash_expired(&stale, STASH_FOR.as_secs() / 60));
        return match (sent_any, note) {
            (true, None) => Ok(()),
            (true, Some(note)) => say(app, ch, &note).await,
            (false, note) => {
                let mut reply = format!("{}\n{}", w.switched(&g.label()), group_status(app, &g, ch, w).await?);
                if let Some(note) = note {
                    reply = format!("{note}\n\n{reply}");
                }
                if let (true, Target::There(f)) = (outdated, &g) {
                    reply = format!("{reply}\n\n{}", w.outdated(&f.computer));
                }
                say(app, ch, &reply).await
            }
        };
    }
    match verb.as_str() {
        "list" | "ls" | "l" | "g" | "群" => say(app, ch, &list_text(app, id, w).await?).await,
        "unbind" | "u" | "解绑" => {
            let target = if rest.is_empty() {
                focused(app, id)?
            } else {
                find_target(app, rest).await.ok().flatten().map(|(g, _)| g)
            };
            let Some(g) = target else { return say(app, ch, &w.no_such_group(rest)).await };
            match &g {
                Target::Here(g) => {
                    bind(app, g.id, None)?;
                }
                // a group there is on no channel here: it only stops being the one written to
                Target::There(f) => {
                    let db = app.db();
                    let mut st = db.channel_state(id)?;
                    if st.focus_remote.as_ref().is_some_and(|c| c.host == f.host && c.group == f.group) {
                        st.focus_remote = None;
                        db.save_channel_state(&st)?;
                    }
                }
            }
            say(app, ch, &w.unbound(&g.label(), &channel)).await
        }
        "status" | "s" | "now" | "状态" => match threads::now(app, focused(app, id)?).await {
            Some(g) if g.split() => threads::overview(app, ch, &g, Some(g.label()), w).await,
            Some(g) => say(app, ch, &format!("{}\n{}", g.label(), group_status(app, &g, ch, w).await?)).await,
            None => say(app, ch, &w.no_current()).await,
        },
        _ => {
            let current = threads::now(app, focused(app, id)?).await;
            if current.as_ref().is_some_and(Target::tasks) {
                return say(app, ch, &w.help_headquarters(&channel)).await;
            }
            let mut help = w.help(&channel);
            if let Some(g) = current.filter(Target::has_threads) {
                help = format!("{help}\n\n{}", if g.split() { w.help_threads() } else { w.help_begin() });
            }
            say(app, ch, &help).await
        }
    }
}

/// The groups, numbered by id, with what is going on in each; then each paired computer's
/// (`/H.G`), or that it cannot be reached.
async fn list_text(app: &App, id: &str, w: Words) -> Result<String> {
    let there = remote::list(app).await;
    let db = app.db();
    let groups = db.projects()?;
    if groups.is_empty() && there.is_empty() {
        return Ok(w.no_groups());
    }
    let st = db.channel_state(id)?;
    let line = |key: &str, name: &str, working: Option<usize>, waiting: i64| {
        let mut line = format!("/{key} {name}");
        if let Some(n) = working {
            line.push_str(&format!(" · {}", if n > 0 { w.working(n) } else { w.idle() }));
        }
        if waiting > 0 {
            line.push_str(&format!(" · {}", w.waiting(waiting as usize)));
        }
        line
    };
    let mut lines = vec![w.list_head()];
    for g in &groups {
        let (working, waiting) = threads::counts(&db, g)?;
        let mut line = line(&g.id.to_string(), &g.name, Some(working), waiting);
        match g.im_channel.as_deref() {
            Some(c) if c == id => line.push_str(&format!(" {}", w.on_this(&w.channel(c, c)))),
            Some(c) => line.push_str(&format!(" {}", w.on_other(&w.channel(c, c)))),
            None => {}
        }
        if st.focus_remote.is_none() && st.focus == Some(g.id) {
            line.push_str(&format!(" {}", w.current()));
        }
        lines.push(line);
    }
    for computer in there {
        let Some(groups) = computer.groups else {
            lines.push(w.offline(&computer.computer));
            continue;
        };
        for (f, working, waiting) in groups {
            let mut line = line(&remote::key(&f), &format!("{} @ {}", f.name, f.computer), working, waiting);
            if st.focus_remote.as_ref().is_some_and(|c| c.host == f.host && c.group == f.group) {
                line.push_str(&format!(" {}", w.current()));
            }
            lines.push(line);
        }
    }
    Ok(lines.join("\n"))
}

/// Who is working on what, the decisions waiting, and the channel's pushes.
async fn group_status(app: &App, target: &Target, ch: &dyn Channel, w: Words) -> Result<String> {
    let g = match target {
        Target::Here(g) => g,
        Target::There(f) => {
            let mut lines = match remote::api(app, f.host) {
                Some(api) => remote::status(&api, f, w).await.unwrap_or_else(|e| vec![format!("{e:#}")]),
                None => vec![w.offline(&f.computer)],
            };
            lines.extend(pushes_line(app, ch, w)?);
            return Ok(lines.join("\n"));
        }
    };
    let db = app.db();
    let members = db.members(g.id)?;
    let working: Vec<String> = members
        .iter()
        .filter(|m| m.status == "working")
        .map(|m| format!("{}（{}）", m.name, crate::engine::one_line(&m.activity, 40)))
        .collect();
    let mut lines = vec![];
    lines.push(if working.is_empty() {
        w.status_quiet()
    } else {
        format!("{}{}", w.status_working(), working.join("、"))
    });
    for a in db.open_asks(g.id)? {
        lines.push(format!("{}#{} {}", w.status_waiting(), a.id, crate::engine::one_line(&a.text, 80)));
    }
    drop(db);
    lines.extend(pushes_line(app, ch, w)?);
    Ok(lines.join("\n"))
}

/// The pushes used, and the hours left, for the boss's latest message.
fn pushes_line(app: &App, ch: &dyn Channel, w: Words) -> Result<Option<String>> {
    let st = app.db().channel_state(ch.id())?;
    Ok(match (ch.caps().pushes_per_inbound, ch.caps().reply_window, st.last_inbound_at) {
        (Some(b), Some(win), Some(at)) => {
            let hours = ((at + win.as_millis() as i64 - now_ms()) / 3_600_000).max(0);
            Some(w.pushes(st.sent, i64::from(b), hours))
        }
        _ => None,
    })
}

// ---------------------------------------------------------------- for the lead's prompt

/// The boss is away on IM: the boss's latest message in the group (in any chat of its project, with
/// threads) came from the group's channel,
/// or from the IM of a paired computer (crate::im::remote).
pub fn boss_away(app: &App, g: &Group) -> bool {
    let Ok(Some(m)) = app.db().last_boss_word(g.id) else { return false };
    if from_device(&m).is_some() {
        return true;
    }
    let via = m.meta.as_ref().and_then(|v| v["via"].as_str());
    g.im_channel.as_deref().is_some_and(|cid| via == Some(cid))
}

/// The paired computer and channel a boss's message was written on (crate::im::remote).
pub fn from_device(m: &Message) -> Option<(i64, String)> {
    let meta = m.meta.as_ref()?;
    Some((meta["device_id"].as_i64()?, meta["via"].as_str()?.to_string()))
}

/// The paired computer and channel the boss's latest message in the group was written on.
fn boss_device(app: &App, g: &Group) -> Option<(i64, String)> {
    app.db().last_boss_word(g.id).ok().flatten().as_ref().and_then(from_device)
}

/// The channel block of the lead's wake prompt: where the boss is reachable, and whether the
/// boss is away on it (then the boss sees only what is pushed).
pub fn prompt_block(app: &App, g: &Group) -> Option<String> {
    let Some(cid) = g.im_channel.as_deref().filter(|_| boss_device(app, g).is_none()) else {
        return device_block(app, g);
    };
    let ch = app.im.channel(cid).ok()?;
    let away = boss_away(app, g);
    let db = app.db();
    let st = db.channel_state(cid).ok()?;
    let reachable = if st.auth.is_none() {
        "logged out (pushes blocked)"
    } else if st.stale {
        "login expired; pushes held until boss logs in again"
    } else if can_push(&st, ch.as_ref()) {
        "pushes go out"
    } else {
        "pushes held until boss writes on IM"
    };
    let budget = ch
        .caps()
        .pushes_per_inbound
        .map(|b| format!(", {}/{b} pushes left for the boss's last message", (i64::from(b) - st.sent).max(0)))
        .unwrap_or_default();
    let boss = if away {
        format!(
            "AWAY ON {} → answers/reports to boss MUST use `--im` (plain `say` is unseen)",
            ch.name().to_uppercase()
        )
    } else {
        "at desktop app (see `## Boss` if remote)".to_string()
    };
    Some(format!(
        "## IM\n- {}: {reachable}{budget}; plain text{}\n- boss: {boss}\n",
        ch.name(),
        if ch.caps().plain_text { "" } else { " or markdown" }
    ))
}

/// The IM block for a group on no channel here whose boss writes from a paired computer's IM: the
/// lead's pushes go there (crate::im::remote).
fn device_block(app: &App, g: &Group) -> Option<String> {
    let (device, via) = app.db().boss_im_device_of(g.id).ok()??;
    let computer = app.remote.device_name(device)?;
    let channel = app.im.channel(&via).ok()?.name();
    let boss = if boss_away(app, g) {
        format!("AWAY ON {} → answers/reports to boss MUST use `--im` (plain `say` is unseen)", channel.to_uppercase())
    } else {
        "at a desktop app".to_string()
    };
    Some(format!(
        "## IM
- {channel} on the paired computer {computer}: `--im` pushes are relayed there (its push limits apply; held while it is offline); plain text
- boss: {boss}
"
    ))
}

#[cfg(test)]
pub(super) mod tests {
    use super::channel::{LoginStep, Outbound, SendError};
    use super::*;
    use crate::app::Config;
    use crate::store::{MessageExtra, Store};
    use futures_util::future::BoxFuture;
    use std::collections::VecDeque;
    use tokio::sync::mpsc;

    /// A channel that takes every push except those for one group (its window closed for it).
    pub(in crate::im) struct Fake {
        pub refuse: &'static str,
        pub sent: Mutex<Vec<String>>,
        /// What becomes of the next files; those after them arrive.
        pub files: Mutex<VecDeque<SendError>>,
    }

    impl Channel for Fake {
        fn id(&self) -> &'static str {
            "wechat"
        }
        fn name(&self) -> &'static str {
            "Fake"
        }
        fn caps(&self) -> channel::Caps {
            channel::Caps {
                plain_text: true,
                max_text: 4000,
                pushes_per_inbound: None,
                reply_window: None,
                max_file_bytes: 10,
            }
        }
        fn login(
            &self,
            _: mpsc::UnboundedSender<LoginStep>,
            _: mpsc::UnboundedReceiver<String>,
        ) -> BoxFuture<'_, Result<Auth>> {
            Box::pin(async { Ok(Auth { data: serde_json::json!({}), owner: "boss".into() }) })
        }
        fn poll<'a>(&'a self, _: &'a Auth, _: &'a str) -> BoxFuture<'a, Result<channel::Batch, PollError>> {
            Box::pin(std::future::pending())
        }
        fn send<'a>(&'a self, _: &'a Auth, _: &'a str, item: Outbound) -> BoxFuture<'a, Result<(), SendError>> {
            Box::pin(async move {
                let Outbound::Text(t) = item else {
                    return self.files.lock().unwrap().pop_front().map_or(Ok(()), Err);
                };
                if t.contains(self.refuse) {
                    return Err(SendError::WindowClosed);
                }
                self.sent.lock().unwrap().push(t);
                Ok(())
            })
        }
        fn fetch<'a>(&'a self, _: &'a Auth, _: &'a channel::MediaRef) -> BoxFuture<'a, Result<Vec<u8>>> {
            Box::pin(std::future::pending())
        }
    }

    /// "." counts what goes out, not a question answered meanwhile; with nothing else held, it says so.
    #[tokio::test]
    async fn a_dot_counts_what_goes_out() {
        let home = tempfile::tempdir().unwrap();
        let cfg =
            Config { home: home.path().into(), port: 0, max_running: 1, bin: Default::default(), token: String::new() };
        let app = App::new(cfg, Store::memory());
        let hold = |g: i64, ask: bool| {
            let db = app.db();
            let extra = MessageExtra { ask, ..Default::default() };
            let kind = if ask { "ask" } else { "chat" };
            let m = db.insert_message(g, "lead", "held", &[], kind, &extra).unwrap();
            db.outbox_add("wechat", g, m.id).unwrap();
            m.id
        };
        let g = {
            let db = app.db();
            let mut st = db.channel_state("wechat").unwrap();
            st.auth = Some(serde_json::json!({}));
            st.owner = Some("boss".into());
            st.reply_token = Some("t".into());
            st.lang = "en".into();
            db.save_channel_state(&st).unwrap();
            db.create_group("work", &home.path().to_string_lossy()).unwrap().id
        };
        let answered = || {
            let ask = hold(g, true);
            app.post(g, BOSS, "yes", &MessageExtra { reply_to: Some(ask), ..Default::default() }).unwrap();
            assert!(app.db().open_asks(g).unwrap().is_empty());
        };
        let ch = Fake { refuse: "never", sent: Default::default(), files: Default::default() };
        let dot = async |id: &str| {
            let m = Inbound { id: id.into(), from: "boss".into(), text: ".".into(), ..Default::default() };
            receive(&app, &ch, m).await.unwrap();
            std::mem::take(&mut *ch.sent.lock().unwrap())
        };
        answered();
        assert_eq!(dot("1").await, ["Nothing held back."]);
        answered();
        hold(g, false);
        let sent = dot("2").await;
        assert!(sent.len() == 1 && sent[0].starts_with("📬 1 held message(s)"), "{sent:?}");
        // files that did not come: that line is the answer
        app.db().set_im_unsent("wechat", &["a.txt".into()]).unwrap();
        assert_eq!(dot("3").await, ["Could not be sent here: a.txt. See it in the Quattro app."]);
    }

    /// The daemon goes down while it fetches a message's file: given again, the message arrives; once.
    #[tokio::test]
    async fn a_message_cut_off_on_the_way_is_taken_when_it_comes_again() {
        let home = tempfile::tempdir().unwrap();
        let cfg =
            Config { home: home.path().into(), port: 0, max_running: 1, bin: Default::default(), token: String::new() };
        let app = App::new(cfg, Store::memory());
        let g = {
            let db = app.db();
            let mut st = db.channel_state("wechat").unwrap();
            st.auth = Some(serde_json::json!({}));
            st.owner = Some("boss".into());
            st.reply_token = Some("t".into());
            db.save_channel_state(&st).unwrap();
            db.create_group("work", &home.path().to_string_lossy()).unwrap()
        };
        let ch = Fake { refuse: "never", sent: Default::default(), files: Default::default() };
        let m = Inbound { id: "1".into(), from: "boss".into(), text: "look at this".into(), ..Default::default() };
        let file = channel::MediaRef { kind: MediaKind::File, name: None, data: serde_json::json!({}) };
        let cut = receive(&app, &ch, Inbound { media: vec![file], ..m.clone() });
        assert!(tokio::time::timeout(Duration::from_millis(100), cut).await.is_err());
        let posted = || app.db().messages(g.id, 0, None, 10).unwrap().len();
        assert_eq!(posted(), 0);
        receive(&app, &ch, m.clone()).await.unwrap();
        receive(&app, &ch, m).await.unwrap();
        assert_eq!(posted(), 1);
    }

    /// Messages written before a group is chosen all go to it, in order, before the text sent with
    /// `/N`; one kept too long is not sent, and the boss is told which.
    #[tokio::test]
    async fn messages_before_a_group_is_chosen_all_go_or_are_named() {
        let home = std::env::temp_dir().join(format!("quattro-im-stash-{}", std::process::id()));
        std::fs::create_dir_all(&home).unwrap();
        let cfg = Config { home: home.clone(), port: 0, max_running: 1, bin: Default::default(), token: String::new() };
        let app = App::new(cfg, Store::memory());
        let cwd = home.to_string_lossy().into_owned();
        let g = {
            let db = app.db();
            let mut st = db.channel_state("wechat").unwrap();
            st.auth = Some(serde_json::json!({}));
            st.owner = Some("boss".into());
            st.reply_token = Some("t".into());
            st.lang = "en".into();
            db.save_channel_state(&st).unwrap();
            db.create_group("other", &cwd).unwrap();
            db.create_group("work", &cwd).unwrap()
        };
        let ch = Fake { refuse: "never", sent: Default::default(), files: Default::default() };
        let inbound = |id: &str, text: &str| Inbound {
            id: id.into(),
            from: "boss".into(),
            text: text.into(),
            ..Default::default()
        };
        receive(&app, &ch, inbound("1", "first thing")).await.unwrap();
        receive(&app, &ch, inbound("2", "second thing")).await.unwrap();
        let long_ago = SystemTime::now() - STASH_FOR - Duration::from_secs(60);
        lock(&app.im.stash)
            .get_mut("wechat")
            .unwrap()
            .insert(0, (long_ago, inbound("0", "an old request from before lunch")));
        receive(&app, &ch, inbound("3", &format!("/{} and this", g.id))).await.unwrap();
        let posted: Vec<String> = app.db().messages(g.id, 0, None, 10).unwrap().into_iter().map(|m| m.text).collect();
        assert_eq!(posted, ["first thing", "second thing", "and this"]);
        let sent = ch.sent.lock().unwrap().clone();
        let last = sent.last().unwrap();
        assert!(last.contains("1 message") && last.contains("“an old request from …”"), "{last}");
        std::fs::remove_dir_all(&home).ok();
    }

    /// On IM, a letter answers the decision a plain message answers, when it has that option;
    /// anything else stays text.
    #[tokio::test]
    async fn a_letter_on_im_picks_an_option() {
        assert_eq!(option_letter("b"), Some(("b", "")));
        assert_eq!(option_letter(" A：就这样 "), Some(("A", "就这样")));
        assert_eq!(option_letter("A 先发"), Some(("A", "先发")));
        assert_eq!(option_letter("Also fine"), None);
        assert_eq!(option_letter("好的"), None);
        let home = std::env::temp_dir().join(format!("quattro-im-letter-{}", std::process::id()));
        std::fs::create_dir_all(&home).unwrap();
        let cfg = Config { home: home.clone(), port: 0, max_running: 1, bin: Default::default(), token: String::new() };
        let app = App::new(cfg, Store::memory());
        let g = {
            let db = app.db();
            let mut st = db.channel_state("wechat").unwrap();
            st.auth = Some(serde_json::json!({}));
            st.owner = Some("boss".into());
            st.reply_token = Some("t".into());
            db.save_channel_state(&st).unwrap();
            let g = db.create_group("work", &home.to_string_lossy()).unwrap();
            let claude = crate::store::MemberConfig { engine: Some("claude".into()), ..Default::default() };
            db.create_member(g.id, "lead", true, &claude).unwrap();
            g
        };
        let ask = MessageExtra {
            ask: true,
            options: vec!["发".into(), "不发".into()],
            recommend: Some("A".into()),
            ..Default::default()
        };
        let asked = app.post(g.id, "lead", "发吗？", &ask).unwrap();
        let ch = Fake { refuse: "never", sent: Default::default(), files: Default::default() };
        let inbound = |id: &str, text: &str| Inbound {
            id: id.into(),
            from: "boss".into(),
            text: text.into(),
            ..Default::default()
        };
        receive(&app, &ch, inbound("1", "Also, one thing first")).await.unwrap();
        let last = |app: &App| app.db().messages(g.id, 0, None, 1).unwrap().pop().unwrap();
        assert_eq!(last(&app).answer, None, "not a letter");
        let asked = app.post(g.id, "lead", "那发吗？", &ask).unwrap_or(asked);
        // two waiting: a letter could mean either, so it stays text
        let other = app.post(g.id, "lead", "另一件事？", &ask).unwrap();
        receive(&app, &ch, inbound("3", "a")).await.unwrap();
        assert_eq!((last(&app).answer, last(&app).text), (None, "a".to_string()));
        let reply = MessageExtra { reply_to: Some(other.id), ..Default::default() };
        app.post(g.id, BOSS, "later", &reply).unwrap();
        receive(&app, &ch, inbound("2", "b 先不发")).await.unwrap();
        let answer = last(&app);
        assert_eq!(answer.answer, Some(crate::model::Answer { ask: asked.id, choice: "B".into() }));
        assert_eq!((answer.text.as_str(), answer.reply_to), ("先不发", Some(asked.id)));
        std::fs::remove_dir_all(&home).ok();
    }

    /// The boss on this computer's IM uses a group on a paired computer as one here: listed as
    /// `/H.G`, picked, written to (a letter answers its decision), and the lead's `--im` there is
    /// relayed back and pushed here, then taken off the host's queue.
    #[test]
    fn groups_on_a_paired_computer() {
        let fake = Arc::new(Fake { refuse: "never", sent: Default::default(), files: Default::default() });
        TEST_CHANNELS.with(|c| *c.borrow_mut() = Some(vec![fake.clone() as Arc<dyn Channel>]));
        crate::remote::host::tests::with_pair(async |pair| {
            let (host, guest) = (pair.host.clone(), pair.guest.clone());
            {
                let db = guest.db();
                let mut st = db.channel_state("wechat").unwrap();
                st.auth = Some(serde_json::json!({}));
                st.owner = Some("boss".into());
                st.reply_token = Some("t".into());
                st.lang = "en".into();
                db.save_channel_state(&st).unwrap();
            }
            let ch = guest.im.channel("wechat").unwrap();
            let mut n = 0;
            let mut say = async |text: &str| {
                n += 1;
                let m = Inbound { id: n.to_string(), from: "boss".into(), text: text.into(), ..Default::default() };
                receive(&guest, ch.as_ref(), m).await.unwrap();
            };
            let last = || fake.sent.lock().unwrap().last().cloned().unwrap_or_default();
            let until = async |what: &dyn Fn() -> bool| {
                tokio::time::timeout(Duration::from_secs(15), async {
                    while !what() {
                        tokio::time::sleep(Duration::from_millis(20)).await;
                    }
                })
                .await
                .is_ok()
            };

            say("/list").await;
            assert!(last().contains("/1 g · idle"), "{}", last());
            assert!(last().contains("/1.1 g @ host · idle"), "{}", last());
            say("/1.1").await;
            assert!(last().starts_with("Now in #1.1 g @ host"), "{}", last());

            // written there as the boss, from this computer's channel
            say("hello there").await;
            let m = host.db().last_boss_message(1).unwrap().expect("delivered");
            assert_eq!(m.text, "hello there");
            let meta = m.meta.unwrap();
            assert_eq!((meta["via"].as_str(), meta["device_id"].as_i64()), (Some("wechat"), Some(1)));
            let g = host.db().group(1).unwrap();
            assert!(boss_away(&host, &g));
            assert!(prompt_block(&host, &g).unwrap().contains("AWAY ON FAKE"), "{:?}", prompt_block(&host, &g));

            // the lead's push there comes here
            let report = MessageExtra { im: true, ..MessageExtra::default() };
            let m = host.post(1, "lead", "the report", &report).unwrap();
            assert_eq!(m.meta.as_ref().unwrap()["im"], "wechat");
            assert_eq!(push(&host, 1, &m).await.unwrap(), Pushed::Relayed);
            assert!(until(&|| last().contains("the report")).await, "pushed here");
            assert!(last().starts_with("[#1.1 g @ host · lead]"), "{}", last());
            assert!(until(&|| host.db().relay_held(1).unwrap().is_empty()).await, "taken off the host's queue");

            // a decision there, answered with its letter here
            let ask = MessageExtra {
                ask: true,
                im: true,
                options: vec!["ship".into(), "wait".into()],
                ..MessageExtra::default()
            };
            let asked = host.post(1, "lead", "Release now?", &ask).unwrap();
            assert_eq!(push(&host, 1, &asked).await.unwrap(), Pushed::Relayed);
            assert!(until(&|| last().contains("Release now?")).await);
            say("b").await;
            assert!(host.db().open_asks(1).unwrap().is_empty(), "answered");
            let answer = host.db().last_boss_message(1).unwrap().unwrap();
            assert_eq!(answer.answer.map(|a| (a.ask, a.choice)), Some((asked.id, "B".into())));

            // held here, but answered there: nothing to send, and "." says so
            {
                let db = guest.db();
                let f = db.channel_state("wechat").unwrap().focus_remote.unwrap();
                db.outbox_remote_add("wechat", &f, &asked).unwrap();
            }
            say(".").await;
            assert_eq!(last(), "Nothing held back.");

            // the same held push coming twice while the first is on its way is pushed once
            let api = crate::remote::guest::hosts(&guest).into_iter().find_map(|(_, _, a)| a).unwrap();
            let m = host.post(1, "lead", "pushed once", &report).unwrap();
            let item = serde_json::json!({ "kind": "im", "group": 1, "message": m.id, "via": "wechat" });
            let id = host.db().relay_hold(1, &item).unwrap();
            let ev = serde_json::json!({ "kind": "relay", "id": id, "item": item });
            remote::relayed(guest.clone(), api.clone(), ev.clone());
            remote::relayed(guest.clone(), api.clone(), ev.clone());
            assert!(until(&|| host.db().relay_held(1).unwrap().is_empty()).await);
            remote::relayed(guest.clone(), api.clone(), ev);
            tokio::time::sleep(Duration::from_millis(300)).await;
            let times = fake.sent.lock().unwrap().iter().filter(|t| t.contains("pushed once")).count();
            assert_eq!(times, 1, "pushed once");

            // one that can never be pushed (the message is gone there) is taken off, not retried
            let item = serde_json::json!({ "kind": "im", "group": 1, "message": 99_999, "via": "wechat" });
            let id = host.db().relay_hold(1, &item).unwrap();
            remote::relayed(guest.clone(), api.clone(), serde_json::json!({ "kind": "relay", "id": id, "item": item }));
            assert!(until(&|| host.db().relay_held(1).unwrap().is_empty()).await, "dropped");

            // a group on the host's own channel: the boss's latest message (from here) decides
            host.db().set_group_channel(1, Some("wechat")).unwrap();
            say("from here again").await;
            let g = host.db().group(1).unwrap();
            assert!(boss_away(&host, &g));
            assert!(
                prompt_block(&host, &g).unwrap().contains("on the paired computer guest"),
                "{:?}",
                prompt_block(&host, &g)
            );
            let m = host.post(1, "lead", "back to you", &report).unwrap();
            assert_eq!(m.meta.as_ref().unwrap()["im_device"], 1);
            assert_eq!(push(&host, 1, &m).await.unwrap(), Pushed::Relayed, "not the host's own channel");
            assert!(until(&|| last().contains("back to you")).await);

            // a computer that is not reachable: the boss is told, nothing is sent
            {
                let db = guest.db();
                let mut st = db.channel_state("wechat").unwrap();
                st.focus_remote = Some(RemoteFocus {
                    host: 7,
                    group: 3,
                    name: "far".into(),
                    computer: "Mac".into(),
                    project: None,
                    threads: false,
                    split: false,
                    tasks: false,
                });
                db.save_channel_state(&st).unwrap();
            }
            say("anyone?").await;
            assert_eq!(last(), "Not delivered to #7.3 far @ Mac: Mac: not reachable now");
            say("/7.3").await;
            assert_eq!(last(), "No project \"7.3\".");
        });
        TEST_CHANNELS.with(|c| *c.borrow_mut() = None);
    }

    /// A paired computer from before this (its `GET /groups` has no `working`) is told apart.
    #[test]
    fn an_outdated_paired_computer_is_known() {
        let new = vec![serde_json::json!({ "id": 3, "name": "app", "waiting": 1, "working": 2 })];
        let old = vec![serde_json::json!({ "id": 3, "name": "app", "waiting": 1 })];
        assert!(!remote::outdated(&new) && remote::outdated(&old) && !remote::outdated(&[]));
        let (f, working, waiting) = remote::groups_of(2, "Mac", &new).remove(0);
        assert_eq!((remote::label(&f), working, waiting), ("#2.3 app @ Mac".to_string(), Some(2), 1));
        assert_eq!(remote::groups_of(2, "Mac", &old)[0].1, None);
        assert_eq!(remote::parse_key("2.3"), Some((2, 3)));
        assert_eq!(remote::parse_key("23"), None);
    }
}
