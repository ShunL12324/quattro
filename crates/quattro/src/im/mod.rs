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
pub mod remote;
pub(crate) mod text;
mod threads;
pub mod wechat;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};

use anyhow::{Context, Result, bail};
use serde::Serialize;
use serde_json::{Value, json};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

use self::channel::{Auth, Channel, Inbound, LoginStep, MediaKind, Outbound, PollError, SendError};
use self::text::Words;
pub use self::threads::facts_text;
use crate::app::App;
use crate::model::{BOSS, Event, Group, Message};
use crate::store::{ChannelState, MessageExtra, RemoteFocus, Who};

/// Messages the boss writes while no group is chosen are kept this long for the next `/N` (all of
/// them, in order; older ones are not sent, and the boss is told which).
const STASH_FOR: Duration = Duration::from_secs(10 * 60);
/// The ids of the boss's latest messages kept to skip a repeated delivery.
const RECENT: usize = 64;
/// Images (and files) sent with one push at most.
const MAX_MEDIA: usize = 2;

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

/// A login in progress (shown in the app's settings).
#[derive(Default)]
struct Login {
    step: Option<LoginStep>,
    error: Option<String>,
    code: Option<mpsc::UnboundedSender<String>>,
    cancel: Option<CancellationToken>,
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

// ---------------------------------------------------------------- status

/// A channel as the app shows it.
#[derive(Serialize)]
pub struct Status {
    pub id: &'static str,
    pub name: &'static str,
    pub logged_in: bool,
    /// The login expired: scan again.
    pub stale: bool,
    /// The boss has written within the window, so pushes go out.
    pub window_open: bool,
    /// When the window closes (epoch ms).
    pub window_ends_at: Option<i64>,
    pub sent: i64,
    pub budget: Option<i64>,
    /// Pushes held until the boss writes again.
    pub held: i64,
    pub focus: Option<i64>,
    pub groups: Vec<i64>,
    pub lang: String,
    pub login: Option<Value>,
}

pub fn status(app: &App) -> Result<Vec<Status>> {
    let hub = &app.im;
    let mut out = vec![];
    for ch in &hub.channels {
        let id = ch.id();
        let (st, groups, held) = {
            let db = app.db();
            (db.channel_state(id)?, db.channel_groups(id)?, db.outbox_count(id)?)
        };
        let caps = ch.caps();
        let ends = match (st.last_inbound_at, caps.reply_window) {
            (Some(at), Some(w)) => Some(at + w.as_millis() as i64),
            _ => None,
        };
        let login = lock(&hub.logins)
            .get(id)
            .map(|l| json!({ "step": l.step, "error": l.error, "active": l.cancel.is_some() }));
        out.push(Status {
            id,
            name: ch.name(),
            logged_in: st.auth.is_some(),
            stale: st.stale,
            window_open: can_push(&st, ch.as_ref()),
            window_ends_at: ends,
            sent: st.sent,
            budget: caps.pushes_per_inbound.map(i64::from),
            held,
            focus: st.focus,
            groups: groups.iter().map(|g| g.id).collect(),
            lang: st.lang.clone(),
            login,
        });
    }
    Ok(out)
}

fn emit_status(app: &App) {
    if let Ok(s) = status(app) {
        app.emit(Event::Im { channels: serde_json::to_value(s).unwrap_or_default() });
    }
}

/// The channel takes a push now: logged in, the boss has written within the window, and the
/// pushes for that message are not used up.
fn can_push(st: &ChannelState, ch: &dyn Channel) -> bool {
    let caps = ch.caps();
    let in_window = match (st.last_inbound_at, caps.reply_window) {
        (Some(at), Some(w)) => now_ms() - at < w.as_millis() as i64,
        (None, Some(_)) => false,
        (_, None) => true,
    };
    st.auth.is_some()
        && !st.stale
        && !st.window_closed
        && st.reply_token.is_some()
        && in_window
        && caps.pushes_per_inbound.is_none_or(|b| st.sent < i64::from(b))
}

fn auth_of(st: &ChannelState) -> Option<Auth> {
    Some(Auth { data: st.auth.clone()?, owner: st.owner.clone()? })
}

// ---------------------------------------------------------------- settings from the app

/// Starts polling every logged-in channel (daemon start).
pub fn start(app: &Arc<App>) {
    for ch in &app.im.channels {
        let logged_in = app.db().channel_state(ch.id()).is_ok_and(|s| s.auth.is_some() && !s.stale);
        if logged_in {
            spawn_poller(app, ch.clone());
        }
    }
}

/// Begins a login: the app shows the QR code and the steps (`Event::Im`).
pub fn begin_login(app: &Arc<App>, id: &str) -> Result<()> {
    let ch = app.im.channel(id)?;
    let cid = ch.id();
    let (steps_tx, mut steps_rx) = mpsc::unbounded_channel();
    let (code_tx, code_rx) = mpsc::unbounded_channel();
    let cancel = CancellationToken::new();
    if let Some(old) = lock(&app.im.logins)
        .insert(cid, Login { step: None, error: None, code: Some(code_tx), cancel: Some(cancel.clone()) })
        && let Some(c) = old.cancel
    {
        c.cancel();
    }
    // the steps, as they come, to the app
    let a = app.clone();
    tokio::spawn(async move {
        while let Some(step) = steps_rx.recv().await {
            if let Some(l) = lock(&a.im.logins).get_mut(cid) {
                l.step = Some(step);
            }
            emit_status(&a);
        }
    });
    let a = app.clone();
    tokio::spawn(async move {
        let result = tokio::select! {
            r = ch.login(steps_tx, code_rx) => Some(r),
            _ = cancel.cancelled() => None,
        };
        let Some(result) = result else { return };
        let error = match result {
            Ok(auth) => match logged_in(&a, cid, auth) {
                Ok(()) => {
                    // what waited for the login (it stays held if the channel wants a message first)
                    if let Err(e) = flush(&a, ch.as_ref()).await {
                        eprintln!("quattro: {cid}: what was held for the login: {e:#}");
                    }
                    spawn_poller(&a, ch.clone());
                    None
                }
                Err(e) => Some(format!("{e:#}")),
            },
            Err(e) => Some(format!("{e:#}")),
        };
        {
            let mut logins = lock(&a.im.logins);
            match &error {
                None => {
                    logins.remove(cid);
                }
                Some(e) => {
                    let l = logins.entry(cid).or_default();
                    l.error = Some(e.clone());
                    l.cancel = None;
                    l.code = None;
                }
            }
        }
        emit_status(&a);
    });
    emit_status(app);
    Ok(())
}

fn logged_in(app: &App, id: &str, auth: Auth) -> Result<()> {
    let db = app.db();
    let mut st = db.channel_state(id)?;
    // another account starts its own stream
    if st.owner.as_deref() != Some(auth.owner.as_str()) {
        st.cursor.clear();
        st.reply_token = None;
        st.last_inbound_at = None;
        st.recent.clear();
        db.im_forget(id)?;
    }
    st.auth = Some(auth.data);
    st.owner = Some(auth.owner);
    st.stale = false;
    st.window_closed = false;
    st.sent = 0;
    db.save_channel_state(&st)
}

/// A code the channel asked for while logging in.
pub fn submit_code(app: &App, id: &str, code: &str) -> Result<()> {
    let tx = lock(&app.im.logins).get(id).and_then(|l| l.code.clone()).context("no login waits for a code")?;
    tx.send(code.to_string()).ok().context("the login has ended")
}

pub fn cancel_login(app: &App, id: &str) {
    if let Some(l) = lock(&app.im.logins).remove(id)
        && let Some(c) = l.cancel
    {
        c.cancel();
    }
    emit_status(app);
}

/// Logs out: the channel stops listening; its groups stay on it for the next login.
pub fn logout(app: &App, id: &str) -> Result<()> {
    if let Some(t) = lock(&app.im.pollers).remove(id) {
        t.cancel();
    }
    let db = app.db();
    let mut st = db.channel_state(id)?;
    st.auth = None;
    st.reply_token = None;
    st.stale = false;
    db.save_channel_state(&st)?;
    drop(db);
    emit_status(app);
    Ok(())
}

/// The language the channel speaks in (the app's).
pub fn set_lang(app: &App, id: &str, lang: &str) -> Result<()> {
    let db = app.db();
    let mut st = db.channel_state(id)?;
    if st.lang != lang {
        st.lang = lang.to_string();
        db.save_channel_state(&st)?;
    }
    Ok(())
}

/// Puts a group on a channel (or none). It leaves any other channel; a channel without a focused
/// group gets this one; a focused group that leaves hands the focus to another group still on it.
pub fn bind(app: &App, group_id: i64, channel: Option<&str>) -> Result<Group> {
    if app.project_of(group_id).is_some() {
        anyhow::bail!("a thread is on its project's channel; change it there");
    }
    if let Some(c) = channel {
        app.im.channel(c)?;
    }
    let db = app.db();
    let before = db.group(group_id)?.im_channel;
    let g = db.set_group_channel(group_id, channel)?;
    if let Some(old) = before.as_deref().filter(|o| Some(*o) != channel) {
        let mut st = db.channel_state(old)?;
        if st.focus == Some(group_id) {
            st.focus = db.channel_groups(old)?.first().map(|g| g.id);
            db.save_channel_state(&st)?;
        }
    }
    if let Some(c) = channel {
        let mut st = db.channel_state(c)?;
        if st.focus.is_none() {
            st.focus = Some(group_id);
            db.save_channel_state(&st)?;
        }
    }
    drop(db);
    app.emit(Event::Group { group: g.clone() });
    emit_status(app);
    Ok(g)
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

// ---------------------------------------------------------------- sending

/// What became of a push.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Pushed {
    /// It reached the boss.
    Sent,
    /// The channel takes no pushes until the boss writes, or logs in again after the login expired:
    /// held until then.
    Held,
    /// The group is on no channel.
    NoChannel,
    /// The boss logged the channel out: the push is not kept.
    LoggedOut,
    /// The boss writes to the group from the IM of a paired computer: the push is held for that
    /// computer, which pushes it (crate::im::remote).
    Relayed,
}

/// A group on no channel here whose boss last wrote from the IM of a paired computer: the push is
/// held for that computer (`relay_out`, sent on its event stream until it takes it).
fn relay_to_device(app: &App, g: &Group, message: &Message) -> Result<Pushed> {
    let Some((device, via)) = app.db().boss_im_device_of(g.id)? else { return Ok(Pushed::NoChannel) };
    if app.remote.device_name(device).is_none() {
        return Ok(Pushed::NoChannel); // that computer was removed since
    }
    let item = json!({ "kind": "im", "group": g.id, "message": message.id, "via": via });
    let id = app.db().relay_hold(device, &item)?;
    app.emit(Event::Relay { device, id, item });
    Ok(Pushed::Relayed)
}

/// Headquarters passed a message of the boss's on (App::move_message): where to, in one line on the
/// channel it was written on, unless that takes no more pushes now (it is not held: the answer will
/// say as much). True: the boss is told.
pub async fn passed_on(app: &Arc<App>, there: &Group, said: &Message, new: bool) -> Result<bool> {
    if let Some((device, via)) = from_device(said) {
        if app.remote.device_name(device).is_none() {
            return Ok(false);
        }
        let item = json!({ "kind": "im", "via": via, "went": { "group": there.id, "new": new } });
        let id = app.db().relay_hold(device, &item)?;
        app.emit(Event::Relay { device, id, item });
        return Ok(true);
    }
    let via = said.meta.as_ref().and_then(|v| v["via"].as_str());
    match via.and_then(|via| app.im.channel(via).ok()) {
        Some(ch) => threads::went_on(app, ch.as_ref(), &Target::Here(there.clone()), new).await,
        None => Ok(false),
    }
}

/// The channel's own words to the boss (command replies, receipts). Not counted against what an
/// agent can push: they follow the boss's own message.
async fn say(app: &App, ch: &dyn Channel, text: &str) -> Result<()> {
    let st = app.db().channel_state(ch.id())?;
    let (Some(auth), Some(token)) = (auth_of(&st), st.reply_token.clone()) else { return Ok(()) };
    let _guard = app.im.send_lock.lock().await;
    app.im.sending.fetch_add(1, Ordering::SeqCst);
    let r = ch.send(&auth, &token, Outbound::Text(text.to_string())).await;
    app.im.sending.fetch_sub(1, Ordering::SeqCst);
    let db = app.db();
    let mut st = db.channel_state(ch.id())?;
    match r {
        Ok(()) => st.sent += 1,
        Err(SendError::WindowClosed) => st.window_closed = true,
        Err(SendError::AuthStale) => st.stale = true,
        Err(SendError::Other(e)) => eprintln!("quattro: {}: replying: {e:#}", ch.id()),
    }
    db.save_channel_state(&st)
}

/// Pushes a group's message to the boss on the group's channel (the lead's `--im`).
pub async fn push(app: &Arc<App>, group_id: i64, message: &Message) -> Result<Pushed> {
    let g = app.db().group(group_id)?;
    // the boss last wrote from a paired computer's IM: that is where the push goes, whatever channel
    // the group has here (this one's window and budget were not renewed by that message)
    let Some(cid) = g.im_channel.clone().filter(|_| boss_device(app, &g).is_none()) else {
        return relay_to_device(app, &g, message);
    };
    let ch = app.im.channel(&cid)?;
    let st = app.db().channel_state(&cid)?;
    // (an expired login comes back: until then the push is held, below)
    if st.auth.is_none() {
        return Ok(Pushed::LoggedOut);
    }
    if !can_push(&st, ch.as_ref()) {
        app.db().outbox_add(&cid, group_id, message.id)?;
        emit_status(app);
        return Ok(Pushed::Held);
    }
    let w = Words::new(&st.lang);
    let files = media_of(&g, std::slice::from_ref(message));
    let from = Target::Here(g);
    let text = compose(app, &from, message, ch.as_ref(), &st, w)?;
    let sent = send_with_media(app, ch.as_ref(), files, 0, text.clone()).await?;
    if sent {
        threads::note(app, ch.as_ref(), Who::Lead, &from, Some(message.id), &text, None);
    } else {
        app.db().outbox_add(&cid, group_id, message.id)?;
    }
    emit_status(app);
    Ok(if sent { Pushed::Sent } else { Pushed::Held })
}

/// The push's text: who and where it comes from, the message as plain text when the channel needs
/// it, how to answer when it is not the focused group, and a note when pushes run low.
/// `from` is the chat it is from (`/key text` writes to its project).
fn compose(app: &App, from: &Target, m: &Message, ch: &dyn Channel, st: &ChannelState, w: Words) -> Result<String> {
    let (key, several) = match from {
        Target::Here(g) => (key(g), g.split || g.project.is_some()),
        Target::There(f) => (remote::key(f), f.split || f.project.is_some()),
    };
    let label = format!("#{key} {}", from.name(w));
    // a decision's options are marked in the boss's language here (the stored text is English)
    let text = m.ask.as_ref().map_or_else(|| m.text.clone(), |a| crate::app::ask_text(a, &w.recommended()));
    let body = if ch.caps().plain_text { text::plain(&text, w) } else { text };
    let head = if m.kind == "ask" {
        format!("❓ [{label} · {} · {} #{}]", m.sender, w.decision(), m.id)
    } else {
        format!("[{label} · {}]", m.sender)
    };
    let mut out = format!("{head}\n{body}");
    // the group the boss writes to now, when it is another one
    let focus = match &st.focus_remote {
        Some(f) => Some((remote::key(f), remote::label(f))),
        None => st.focus.and_then(|f| app.db().group(f).ok()).map(|f| (f.id.to_string(), self::label(&f))),
    };
    match focus.filter(|(k, _)| *k != key) {
        // (`/key text` or a plain one may be meant for another of the project's chats)
        other if several => {
            if m.kind == "ask" || other.is_some() {
                out.push_str(&format!("\n{}", w.quote_here()));
            }
        }
        Some((_, here)) => out.push_str(&format!("\n{}", w.elsewhere(&here, &key))),
        None if m.kind == "ask" => out.push_str(&format!("\n{}", w.reply_here())),
        None => {}
    }
    if let Some(b) = ch.caps().pushes_per_inbound
        && st.sent + 2 >= i64::from(b)
    {
        out.push_str(&format!("\n{}", w.quota_low()));
    }
    Ok(out)
}

/// Sends the text, then up to two of `files` while the budget allows; the text says how many are
/// not sent (`missing`: those not at hand). False when the channel refused the text (the push is
/// held). Once the text is out the push is sent, whatever becomes of its files: the boss is told
/// which did not come ([`tell_unsent`]).
async fn send_with_media(
    app: &App,
    ch: &dyn Channel,
    files: Vec<PathBuf>,
    missing: usize,
    mut text: String,
) -> Result<bool> {
    let cid = ch.id();
    let _guard = app.im.send_lock.lock().await;
    app.im.sending.fetch_add(1, Ordering::SeqCst);
    let result = async {
        // looked at again under the lock: a push that went out meanwhile may have used the last one
        let st = app.db().channel_state(cid)?;
        if !can_push(&st, ch) {
            return Ok(false);
        }
        let (Some(auth), Some(token)) = (auth_of(&st), st.reply_token.clone()) else { return Ok(false) };
        let mut sent = 0;
        let mut refused = false;
        // a push is kept back for the boss's next message (see `compose`), the text takes one
        let room = ch.caps().pushes_per_inbound.map(|b| (i64::from(b) - st.sent - 2).max(0) as usize);
        let (media, left) = media_to_send(files, ch.caps().max_file_bytes, room);
        let left = left + missing;
        if left > 0 {
            text.push_str(&format!("\n{}", Words::new(&st.lang).files_not_sent(left)));
        }
        let outcome = ch.send(&auth, &token, Outbound::Text(text)).await;
        match outcome {
            Ok(()) => sent += 1,
            Err(e) => {
                note_refusal(app, cid, e)?;
                refused = true;
            }
        }
        let mut unsent = vec![];
        if !refused {
            let mut closed = false;
            for path in media {
                let name = crate::attachments::display_name(&path);
                let Some(bytes) = std::fs::read(&path).ok().filter(|_| !closed) else {
                    unsent.push(name);
                    continue;
                };
                let file = name.clone();
                let item =
                    if is_image(&name) { Outbound::Image { bytes } } else { Outbound::File { name: file, bytes } };
                if let Err(e) = ch.send(&auth, &token, item).await {
                    closed = !matches!(e, SendError::Other(_));
                    if let Err(e) = note_refusal(app, cid, e) {
                        eprintln!("quattro: {cid}: sending {name}: {e:#}");
                    }
                    unsent.push(name);
                } else {
                    sent += 1;
                }
            }
        }
        let db = app.db();
        if !unsent.is_empty() {
            let mut all = db.im_unsent(cid)?;
            all.append(&mut unsent);
            db.set_im_unsent(cid, &all)?;
        }
        let mut st = db.channel_state(cid)?;
        st.sent += sent;
        db.save_channel_state(&st)?;
        anyhow::Ok(!refused)
    }
    .await;
    if matches!(result, Ok(true))
        && let Err(e) = tell_unsent(app, ch).await
    {
        eprintln!("quattro: {cid}: {e:#}");
    }
    app.im.sending.fetch_sub(1, Ordering::SeqCst);
    result
}

/// Tells the boss which files did not come with their message, as soon as the channel takes a
/// message (under the send lock). True: told.
async fn tell_unsent(app: &App, ch: &dyn Channel) -> Result<bool> {
    let cid = ch.id();
    let (st, names) = {
        let db = app.db();
        (db.channel_state(cid)?, db.im_unsent(cid)?)
    };
    if names.is_empty() || !can_push(&st, ch) {
        return Ok(false);
    }
    let (Some(auth), Some(token)) = (auth_of(&st), st.reply_token.clone()) else { return Ok(false) };
    if let Err(e) = ch.send(&auth, &token, Outbound::Text(Words::new(&st.lang).files_failed(&names))).await {
        note_refusal(app, cid, e)?;
        return Ok(false);
    }
    let db = app.db();
    db.set_im_unsent(cid, &[])?;
    let mut st = db.channel_state(cid)?;
    st.sent += 1;
    db.save_channel_state(&st)?;
    Ok(true)
}

fn note_refusal(app: &App, cid: &str, e: SendError) -> Result<()> {
    let db = app.db();
    let mut st = db.channel_state(cid)?;
    match e {
        SendError::WindowClosed => st.window_closed = true,
        SendError::AuthStale => st.stale = true,
        SendError::Other(e) => {
            db.save_channel_state(&st)?;
            bail!(e)
        }
    }
    db.save_channel_state(&st)
}

fn is_image(name: &str) -> bool {
    let ext = name.rsplit('.').next().unwrap_or("").to_lowercase();
    matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp")
}

/// Which of a push's files go with it: those the channel takes (by size), up to [`MAX_MEDIA`] and
/// the pushes left (`room`); and how many do not.
fn media_to_send(files: Vec<PathBuf>, max_bytes: u64, room: Option<usize>) -> (Vec<PathBuf>, usize) {
    let total = files.len();
    let fit = |p: &PathBuf| std::fs::metadata(p).is_ok_and(|m| m.is_file() && m.len() <= max_bytes);
    let send: Vec<PathBuf> = files.into_iter().filter(fit).take(MAX_MEDIA.min(room.unwrap_or(MAX_MEDIA))).collect();
    let left = total - send.len();
    (send, left)
}

/// The files messages carry: their attachments, and the attachments their text links to.
fn media_of(g: &Group, ms: &[Message]) -> Vec<PathBuf> {
    let cwd = Path::new(&g.cwd);
    let mut out: Vec<PathBuf> = vec![];
    for m in ms {
        let linked = crate::attachments::linked_names(&m.text);
        let files = m
            .attachments
            .iter()
            .map(PathBuf::from)
            .chain(linked.iter().filter_map(|name| crate::attachments::named(cwd, name).ok()));
        for p in files {
            if !out.contains(&p) {
                out.push(p);
            }
        }
    }
    out
}

/// Sends what was held back for the channel (decisions already answered are left out), as one
/// push per group: this computer's groups first, then those on paired computers. Returns how
/// many messages there were to send (a line about files that did not come is one too): with none,
/// the boss heard nothing.
async fn flush(app: &Arc<App>, ch: &dyn Channel) -> Result<usize> {
    let cid = ch.id();
    let _one = app.im.flushing.lock().await;
    let told = {
        let _guard = app.im.send_lock.lock().await;
        tell_unsent(app, ch).await.unwrap_or_else(|e| {
            eprintln!("quattro: {cid}: {e:#}");
            false
        })
    };
    // (a held push leaves the outbox once it went out, or is no longer to send: one the channel
    // refuses again, or a failure on the way, keeps it and every one after it for next time)
    let held = app.db().outbox(cid)?;
    let held_there = app.db().outbox_remote(cid)?;
    if held.is_empty() && held_there.is_empty() {
        return Ok(usize::from(told));
    }
    let w = Words::new(&app.db().channel_state(cid)?.lang);
    let mut by_group: Vec<(i64, Vec<(i64, Message)>)> = vec![];
    let mut gone = vec![];
    for (entry, gid, mid) in held {
        let Ok(m) = app.db().message(gid, mid) else {
            gone.push(entry);
            continue;
        };
        if m.kind == "ask" && !app.db().open_asks(gid)?.iter().any(|a| a.id == m.id) {
            gone.push(entry); // answered meanwhile
            continue;
        }
        match by_group.iter_mut().find(|(g, _)| *g == gid) {
            Some((_, list)) => list.push((entry, m)),
            None => by_group.push((gid, vec![(entry, m)])),
        }
    }
    app.db().outbox_remove(&gone)?;
    // groups on paired computers: a decision answered there meanwhile is left out (when it can tell)
    let mut there: Vec<(RemoteFocus, Vec<(i64, Message)>)> = vec![];
    let mut gone = vec![];
    for (entry, f, m) in held_there {
        if m.kind == "ask"
            && let Some(api) = remote::api(app, f.host)
            && let Ok(open) = api.get::<Vec<Message>>(&format!("/groups/{}/asks", f.group)).await
            && !open.iter().any(|a| a.id == m.id)
        {
            gone.push(entry);
            continue;
        }
        match there.iter_mut().find(|(g, _)| g.host == f.host && g.group == f.group) {
            Some((_, list)) => list.push((entry, m)),
            None => there.push((f, vec![(entry, m)])),
        }
    }
    app.db().outbox_remote_remove(&gone)?;
    let n = by_group.iter().map(|(_, l)| l.len()).sum::<usize>() + there.iter().map(|(_, l)| l.len()).sum::<usize>();
    let mut first = true;
    for (gid, list) in by_group {
        let g = app.db().group(gid)?;
        let st = app.db().channel_state(cid)?;
        let mut parts = vec![];
        if std::mem::take(&mut first) {
            parts.push(w.held(n));
        }
        let from = Target::Here(g.clone());
        for (_, m) in &list {
            parts.push(compose(app, &from, m, ch, &st, w)?);
        }
        let msgs: Vec<Message> = list.iter().map(|(_, m)| m.clone()).collect();
        // each message is cut to one push already; together they can be longer
        let text = text::capped(parts.join("\n\n"), w);
        if !send_with_media(app, ch, media_of(&g, &msgs), 0, text.clone()).await? {
            // refused again: this group's and the rest stay held
            emit_status(app);
            return Ok(n);
        }
        msgs.iter().for_each(|m| threads::note(app, ch, Who::Lead, &from, Some(m.id), &text, None));
        app.db().outbox_remove(&list.iter().map(|(entry, _)| *entry).collect::<Vec<_>>())?;
    }
    for (f, list) in there {
        let st = app.db().channel_state(cid)?;
        let mut parts = vec![];
        if std::mem::take(&mut first) {
            parts.push(w.held(n));
        }
        let from = Target::There(f.clone());
        for (_, m) in &list {
            parts.push(compose(app, &from, m, ch, &st, w)?);
        }
        let msgs: Vec<Message> = list.iter().map(|(_, m)| m.clone()).collect();
        let api = remote::api(app, f.host);
        let text = text::capped(parts.join("\n\n"), w);
        if !remote::send_remote(app, ch, api.as_ref(), &f, &msgs, text.clone()).await? {
            break;
        }
        msgs.iter().for_each(|m| threads::note(app, ch, Who::Lead, &from, Some(m.id), &text, None));
        app.db().outbox_remote_remove(&list.iter().map(|(entry, _)| *entry).collect::<Vec<_>>())?;
    }
    emit_status(app);
    Ok(n.max(usize::from(told)))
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

/// The handover waits for pushes going out (up to `wait`).
pub async fn settle(app: &App, wait: Duration) {
    let until = Instant::now() + wait;
    while app.im.sending.load(Ordering::SeqCst) > 0 && Instant::now() < until {
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use crate::app::Config;
    use crate::store::{MessageExtra, Store};
    use futures_util::future::BoxFuture;
    use std::collections::VecDeque;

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

    /// Held pushes leave the outbox only once sent: a group refused again keeps its own and every
    /// group's after it, and an answered decision is dropped.
    #[tokio::test]
    async fn held_pushes_stay_held_until_sent() {
        let home = std::env::temp_dir().join(format!("quattro-im-flush-{}", std::process::id()));
        std::fs::create_dir_all(&home).unwrap();
        let cfg = Config { home: home.clone(), port: 0, max_running: 1, bin: Default::default(), token: String::new() };
        let app = App::new(cfg, Store::memory());
        let cwd = home.to_string_lossy().into_owned();
        {
            let db = app.db();
            let mut st = db.channel_state("wechat").unwrap();
            st.auth = Some(serde_json::json!({}));
            st.owner = Some("boss".into());
            st.reply_token = Some("t".into());
            db.save_channel_state(&st).unwrap();
            for name in ["alpha", "bravo", "charlie"] {
                let g = db.create_group(name, &cwd).unwrap();
                let m = db.insert_message(
                    g.id,
                    "lead",
                    &format!("news from {name}"),
                    &[],
                    "chat",
                    &MessageExtra::default(),
                );
                db.outbox_add("wechat", g.id, m.unwrap().id).unwrap();
            }
        }
        let ch = Fake { refuse: "bravo", sent: Default::default(), files: Default::default() };
        assert_eq!(flush(&app, &ch).await.unwrap(), 3);
        let sent = ch.sent.lock().unwrap().clone();
        assert_eq!(sent.len(), 1);
        assert!(sent[0].contains("news from alpha"));
        let held: Vec<i64> = app.db().outbox("wechat").unwrap().into_iter().map(|(_, g, _)| g).collect();
        assert_eq!(held.len(), 2, "bravo's and charlie's stay held: {held:?}");
        std::fs::remove_dir_all(&home).ok();
    }

    /// A file that fails after its text went out: the text is not sent again, what is held after it
    /// goes on, and the boss is told, at once or when the channel takes something again.
    #[tokio::test]
    async fn a_failed_file_does_not_send_its_text_again() {
        let home = tempfile::tempdir().unwrap();
        let cfg =
            Config { home: home.path().into(), port: 0, max_running: 1, bin: Default::default(), token: String::new() };
        let app = App::new(cfg, Store::memory());
        let hold = |name: &str, file: bool| {
            let db = app.db();
            let g = db.create_group(name, &home.path().to_string_lossy()).unwrap();
            let path = home.path().join(format!("{name}.txt"));
            std::fs::write(&path, "x").unwrap();
            let attachments = if file { vec![path.to_string_lossy().into_owned()] } else { vec![] };
            let extra = MessageExtra { attachments, ..Default::default() };
            let m = db.insert_message(g.id, "lead", &format!("news from {name}"), &[], "chat", &extra).unwrap();
            db.outbox_add("wechat", g.id, m.id).unwrap();
        };
        {
            let db = app.db();
            let mut st = db.channel_state("wechat").unwrap();
            st.auth = Some(serde_json::json!({}));
            st.owner = Some("boss".into());
            st.reply_token = Some("t".into());
            st.lang = "en".into();
            db.save_channel_state(&st).unwrap();
        }
        let ch = Fake { refuse: "never", sent: Default::default(), files: Default::default() };
        let sent = || std::mem::take(&mut *ch.sent.lock().unwrap());
        hold("alpha", true);
        hold("bravo", false);
        ch.files.lock().unwrap().push_back(SendError::Other(anyhow::anyhow!("upload failed")));
        flush(&app, &ch).await.unwrap();
        let out = sent();
        assert_eq!(out.len(), 3, "{out:?}");
        assert!(out[0].contains("news from alpha") && out[2].contains("news from bravo"), "{out:?}");
        assert_eq!(out[1], "Could not be sent here: alpha.txt. See it in the Quattro app.");
        assert_eq!(app.db().channel_state("wechat").unwrap().sent, 3);
        flush(&app, &ch).await.unwrap();
        assert!(sent().is_empty(), "once");

        // the channel closes at the file: told when the boss writes again
        hold("charlie", true);
        ch.files.lock().unwrap().push_back(SendError::WindowClosed);
        flush(&app, &ch).await.unwrap();
        assert_eq!(sent().len(), 1);
        assert_eq!(app.db().outbox_count("wechat").unwrap(), 0);
        let mut st = app.db().channel_state("wechat").unwrap();
        st.window_closed = false;
        app.db().save_channel_state(&st).unwrap();
        flush(&app, &ch).await.unwrap();
        assert_eq!(sent(), ["Could not be sent here: charlie.txt. See it in the Quattro app."]);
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

    /// While the login is expired a push waits, and goes out once with the next login; after a
    /// logout it is not kept.
    #[tokio::test]
    async fn a_push_waits_for_an_expired_login() {
        let ch = Arc::new(Fake { refuse: "never", sent: Default::default(), files: Default::default() });
        TEST_CHANNELS.with(|c| *c.borrow_mut() = Some(vec![ch.clone() as Arc<dyn Channel>]));
        let home = tempfile::tempdir().unwrap();
        let cfg =
            Config { home: home.path().into(), port: 0, max_running: 1, bin: Default::default(), token: String::new() };
        let app = App::new(cfg, Store::memory());
        TEST_CHANNELS.with(|c| *c.borrow_mut() = None);
        let g = app.db().create_group("work", &home.path().to_string_lossy()).unwrap().id;
        let claude = crate::store::MemberConfig { engine: Some("claude".into()), ..Default::default() };
        app.db().create_member(g, "lead", true, &claude).unwrap();
        bind(&app, g, Some("wechat")).unwrap();
        {
            let db = app.db();
            let mut st = db.channel_state("wechat").unwrap();
            st.auth = Some(serde_json::json!({}));
            st.owner = Some("boss".into());
            st.reply_token = Some("t".into());
            st.stale = true;
            db.save_channel_state(&st).unwrap();
        }
        let f = RemoteFocus {
            host: 2,
            group: 5,
            name: "far".into(),
            computer: "Mac".into(),
            project: None,
            threads: false,
            split: false,
            tasks: false,
        };
        let news = |text: &str| app.post(g, "lead", text, &MessageExtra { im: true, ..Default::default() }).unwrap();
        let (here, there) = (news("from here"), news("from there"));
        assert_eq!(push(&app, g, &here).await.unwrap(), Pushed::Held);
        assert_eq!(remote::push(&app, "wechat", &f, None, &there).await.unwrap(), Pushed::Held);
        assert!(ch.sent.lock().unwrap().is_empty());

        begin_login(&app, "wechat").unwrap();
        tokio::time::timeout(Duration::from_secs(15), async {
            while app.db().outbox_count("wechat").unwrap() > 0 {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("sent with the login");
        let sent = ch.sent.lock().unwrap().join("\n");
        assert_eq!((sent.matches("from here").count(), sent.matches("from there").count()), (1, 1), "{sent}");

        logout(&app, "wechat").unwrap();
        assert_eq!(push(&app, g, &news("later")).await.unwrap(), Pushed::LoggedOut);
        assert_eq!(remote::push(&app, "wechat", &f, None, &there).await.unwrap(), Pushed::LoggedOut);
        assert_eq!(app.db().outbox_count("wechat").unwrap(), 0);
    }

    /// The files that go with a push: those the channel takes, at most two and the pushes left;
    /// the rest are counted (and said in the text).
    #[test]
    fn files_too_many_or_too_large_are_counted() {
        let dir = std::env::temp_dir().join(format!("quattro-im-media-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = |name: &str, len: usize| {
            let p = dir.join(name);
            std::fs::write(&p, vec![b'x'; len]).unwrap();
            p
        };
        let (big, a, b, c) = (file("big", 11), file("a", 3), file("b", 3), file("c", 3));
        let gone = dir.join("gone");
        let (send, left) = media_to_send(vec![big.clone(), a.clone(), gone.clone(), b.clone(), c.clone()], 10, None);
        assert_eq!((send, left), (vec![a.clone(), b.clone()], 3));
        assert_eq!(media_to_send(vec![a.clone(), b.clone()], 10, Some(1)), (vec![a.clone()], 1));
        assert_eq!(media_to_send(vec![a.clone()], 10, Some(0)), (vec![], 1));
        assert!(Words::new("zh-CN").files_not_sent(3).contains("3 个文件"));
        assert_eq!(Words::new("en").files_not_sent(1), "1 more file was not sent here; see it in the Quattro app.");
        std::fs::remove_dir_all(&dir).ok();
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

    /// Held pushes from a paired computer go out with the rest, labelled with where they come from.
    #[tokio::test]
    async fn held_pushes_from_a_paired_computer_go_out_with_the_rest() {
        let home = tempfile::tempdir().unwrap();
        let cfg =
            Config { home: home.path().into(), port: 0, max_running: 1, bin: Default::default(), token: String::new() };
        let app = App::new(cfg, Store::memory());
        let f = RemoteFocus {
            host: 2,
            group: 5,
            name: "far".into(),
            computer: "Mac".into(),
            project: None,
            threads: false,
            split: false,
            tasks: false,
        };
        let m: Message = serde_json::from_value(serde_json::json!({
            "id": 40, "group_id": 5, "sender": "lead", "text": "done over there", "mentions": [], "kind": "chat",
            "reply_to": null, "attachments": [], "created_at": "2026-12-21T12:00:00"
        }))
        .unwrap();
        {
            let db = app.db();
            let mut st = db.channel_state("wechat").unwrap();
            st.auth = Some(serde_json::json!({}));
            st.owner = Some("boss".into());
            st.reply_token = Some("t".into());
            st.lang = "en".into();
            db.save_channel_state(&st).unwrap();
            db.outbox_remote_add("wechat", &f, &m).unwrap();
            assert_eq!(db.outbox_count("wechat").unwrap(), 1);
        }
        let ch = Fake { refuse: "never", sent: Default::default(), files: Default::default() };
        assert_eq!(flush(&app, &ch).await.unwrap(), 1);
        let sent = ch.sent.lock().unwrap().clone();
        assert_eq!(sent.len(), 1);
        assert!(sent[0].contains("[#2.5 far @ Mac · lead]\ndone over there"), "{}", sent[0]);
        assert_eq!(app.db().outbox_count("wechat").unwrap(), 0);
    }
}
