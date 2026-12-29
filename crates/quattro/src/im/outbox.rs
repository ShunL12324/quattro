//! Outbound IM pushes, push-budget accounting, send locking and held-outbox flushing.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use anyhow::{Result, bail};
use serde::Serialize;
use serde_json::json;

use super::channel::{Channel, Outbound, SendError};
use super::login::emit_status;
use super::text::{self, Words};
use super::{Target, auth_of, boss_device, from_device, key, label, ms, now_ms, remote, threads};
use crate::app::App;
use crate::model::{Event, Group, Message, MessageKind};
use crate::store::{ChannelState, RemoteFocus, Who};

/// Images (and files) sent with one push at most.
pub(super) const MAX_MEDIA: usize = 2;

/// The channel takes a push now: logged in, the boss has written within the window, and the
/// pushes for that message are not used up.
pub(super) fn can_push(st: &ChannelState, ch: &dyn Channel) -> bool {
    let caps = ch.caps();
    let in_window = match (st.last_inbound_at, caps.reply_window) {
        (Some(at), Some(w)) => now_ms() - at < ms(w),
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
pub(super) async fn say(app: &App, ch: &dyn Channel, text: &str) -> Result<()> {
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
    let text = compose(app, &from, message, ch.as_ref(), &st, w);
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
pub(super) fn compose(app: &App, from: &Target, m: &Message, ch: &dyn Channel, st: &ChannelState, w: Words) -> String {
    let (key, several) = match from {
        Target::Here(g) => (key(g), g.split || g.project_id.is_some()),
        Target::There(f) => (remote::key(f), f.split || f.project_id.is_some()),
    };
    let label = format!("#{key} {}", from.name(w));
    // a decision's options are marked in the boss's language here (the stored text is English)
    let text = m.ask.as_ref().map_or_else(|| m.text.clone(), |a| crate::app::ask_text(a, &w.recommended()));
    let body = if ch.caps().plain_text { text::plain(&text, w) } else { text };
    let head = if m.kind == MessageKind::Ask {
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
            if m.kind == MessageKind::Ask || other.is_some() {
                out.push_str(&format!("\n{}", w.quote_here()));
            }
        }
        Some((_, here)) => out.push_str(&format!("\n{}", w.elsewhere(&here, &key))),
        None if m.kind == MessageKind::Ask => out.push_str(&format!("\n{}", w.reply_here())),
        None => {}
    }
    if let Some(b) = ch.caps().pushes_per_inbound
        && st.sent + 2 >= i64::from(b)
    {
        out.push_str(&format!("\n{}", w.quota_low()));
    }
    out
}

/// Sends the text, then up to two of `files` while the budget allows; the text says how many are
/// not sent (`missing`: those not at hand). False when the channel refused the text (the push is
/// held). Once the text is out the push is sent, whatever becomes of its files: the boss is told
/// which did not come ([`tell_unsent`]).
pub(super) async fn send_with_media(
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
        let room = ch.caps().pushes_per_inbound.map(|b| usize::try_from(i64::from(b) - st.sent - 2).unwrap_or(0));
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
                let name = crate::files::attachments::display_name(&path);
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
        let linked = crate::files::attachments::linked_names(&m.text);
        let files = m
            .attachments
            .iter()
            .map(PathBuf::from)
            .chain(linked.iter().filter_map(|name| crate::files::attachments::named(cwd, name).ok()));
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
pub(super) async fn flush(app: &Arc<App>, ch: &dyn Channel) -> Result<usize> {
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
        if m.kind == MessageKind::Ask && !app.db().open_asks(gid)?.iter().any(|a| a.id == m.id) {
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
        if m.kind == MessageKind::Ask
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
            parts.push(compose(app, &from, m, ch, &st, w));
        }
        let msgs: Vec<Message> = list.iter().map(|(_, m)| m.clone()).collect();
        // each message is cut to one push already; together they can be longer
        let text = text::capped(parts.join("\n\n"), w);
        if !send_with_media(app, ch, media_of(&g, &msgs), 0, text.clone()).await? {
            // refused again: this group's and the rest stay held
            emit_status(app);
            return Ok(n);
        }
        for m in &msgs {
            threads::note(app, ch, Who::Lead, &from, Some(m.id), &text, None);
        }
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
            parts.push(compose(app, &from, m, ch, &st, w));
        }
        let msgs: Vec<Message> = list.iter().map(|(_, m)| m.clone()).collect();
        let api = remote::api(app, f.host);
        let text = text::capped(parts.join("\n\n"), w);
        if !remote::send_remote(app, ch, api.as_ref(), &f, &msgs, text.clone()).await? {
            break;
        }
        for m in &msgs {
            threads::note(app, ch, Who::Lead, &from, Some(m.id), &text, None);
        }
        app.db().outbox_remote_remove(&list.iter().map(|(entry, _)| *entry).collect::<Vec<_>>())?;
    }
    emit_status(app);
    Ok(n.max(usize::from(told)))
}

/// The handover waits for pushes going out (up to `wait`).
pub async fn settle(app: &App, wait: Duration) {
    let until = Instant::now() + wait;
    while app.im.sending.load(Ordering::SeqCst) > 0 && Instant::now() < until {
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app::Config;
    use crate::im::tests::Fake;
    use crate::store::{MessageExtra, Store};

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
                    MessageKind::Chat,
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
        let _ = std::fs::remove_dir_all(&home);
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
            let m =
                db.insert_message(g.id, "lead", &format!("news from {name}"), &[], MessageKind::Chat, &extra).unwrap();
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
        let (send, left) = media_to_send(vec![big, a.clone(), gone, b.clone(), c], 10, None);
        assert_eq!((send, left), (vec![a.clone(), b.clone()], 3));
        assert_eq!(media_to_send(vec![a.clone(), b], 10, Some(1)), (vec![a.clone()], 1));
        assert_eq!(media_to_send(vec![a], 10, Some(0)), (vec![], 1));
        assert!(Words::new("zh-CN").files_not_sent(3).contains("3 个文件"));
        assert_eq!(Words::new("en").files_not_sent(1), "1 more file was not sent here; see it in the Quattro app.");
        let _ = std::fs::remove_dir_all(&dir);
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
            project_id: None,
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
