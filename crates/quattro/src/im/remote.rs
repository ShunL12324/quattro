//! Groups on paired computers (remote control: this computer is their guest) on this computer's
//! IM channels, as if they were here.
//!
//! - Listed and picked as `/H.G` (the paired computer's id here, the group's id there), so they
//!   never collide with this computer's `/G`.
//! - What the boss writes goes to the group there as the boss (through the guest link), marked as
//!   from the channel (`meta.via`): the host then knows the boss is away on IM on this computer.
//! - Pushes: the host's lead pushes as usual (`--im`); a group there on no channel of its own, whose
//!   boss last wrote from this computer's IM, has the push held for this computer (`relay_out`, sent
//!   on its event stream and again on each reconnect until taken). This computer pushes it with the
//!   same budget and held rules as its own groups' (`im_outbox_remote` while the channel takes none).
//!   A group bound to the host's own channel is pushed there only: the host never relays it.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, Result};
use serde_json::{Value, json};

use super::channel::Channel;
use super::text::Words;
use super::{Pushed, can_push, compose, emit_status, send_with_media};
use crate::app::App;
use crate::model::{Member, Message};
use crate::remote::guest::{self, HostApi};
use crate::store::RemoteFocus;

/// `H.G`: what follows `/` to pick a group on a paired computer.
pub fn key(f: &RemoteFocus) -> String {
    format!("{}.{}", f.host, f.group)
}

pub fn parse_key(key: &str) -> Option<(i64, i64)> {
    let (h, g) = key.trim().trim_start_matches('#').split_once('.')?;
    Some((h.parse().ok()?, g.parse().ok()?))
}

pub fn label(f: &RemoteFocus) -> String {
    format!("#{} {} @ {}", key(f), f.name, f.computer)
}

/// The host's API while it is online.
pub fn api(app: &App, host: i64) -> Option<HostApi> {
    guest::hosts(app).into_iter().find(|(id, ..)| *id == host).and_then(|(.., api)| api)
}

/// A paired computer's groups as `/list` shows them.
pub struct Listed {
    pub computer: String,
    /// `None`: the computer cannot be reached now.
    pub groups: Option<Vec<(RemoteFocus, Option<usize>, i64)>>,
}

/// Every paired computer with its groups: (group, members working, decisions waiting).
pub async fn list(app: &App) -> Vec<Listed> {
    let mut out = vec![];
    for (host, computer, api) in guest::hosts(app) {
        let groups = match api {
            Some(api) => api.get::<Vec<Value>>("/groups").await.ok().map(|gs| {
                gs.iter()
                    .filter_map(|g| {
                        let f = RemoteFocus {
                            host,
                            group: g["id"].as_i64()?,
                            name: g["name"].as_str()?.to_string(),
                            computer: computer.clone(),
                        };
                        // (`working` is reported by versions that know this; older ones leave it out)
                        let working = g["working"].as_u64().map(|n| n as usize);
                        Some((f, working, g["waiting"].as_i64().unwrap_or(0)))
                    })
                    .collect()
            }),
            None => None,
        };
        out.push(Listed { computer, groups });
    }
    out
}

/// The group `H.G`: `Ok(None)` when the computer has no such group; an error when it cannot be
/// reached (or is not paired).
pub async fn find(app: &App, host: i64, group: i64) -> Result<Option<RemoteFocus>, String> {
    let Some((_, computer, api)) = guest::hosts(app).into_iter().find(|(id, ..)| *id == host) else {
        return Ok(None);
    };
    let Some(api) = api else { return Err(computer) };
    match api.get::<Value>(&format!("/groups/{group}")).await {
        Ok(v) => Ok(v["group"]["name"].as_str().map(|name| RemoteFocus { host, group, name: name.into(), computer })),
        Err(_) => Ok(None),
    }
}

/// The boss's message into the group there: files uploaded first, a letter answering the one
/// decision waiting there (as for groups here).
pub async fn deliver(
    api: &HostApi,
    f: &RemoteFocus,
    text: &str,
    files: Vec<(String, Vec<u8>)>,
    via: &str,
    voice: bool,
) -> Result<()> {
    let mut paths = vec![];
    for (name, bytes) in files {
        paths.push(api.upload(f.group, &name, bytes).await?);
    }
    let mut body = json!({ "text": text, "attachments": paths, "via": via, "voice": voice });
    if let Some((letter, rest)) = super::option_letter(text)
        && let [ask] = &open_asks(api, f.group).await?[..]
        && ask.ask.as_ref().is_some_and(|o| o.options.iter().any(|o| o.id.eq_ignore_ascii_case(letter)))
    {
        body["reply_to"] = json!(ask.id);
        body["choice"] = json!(letter);
        body["text"] = json!(rest);
    }
    api.post(&format!("/groups/{}/messages", f.group), &body).await.map(|_| ())
}

async fn open_asks(api: &HostApi, group: i64) -> Result<Vec<Message>> {
    api.get(&format!("/groups/{group}/asks")).await
}

/// Who is working there, and the decisions waiting.
pub async fn status(api: &HostApi, f: &RemoteFocus, w: Words) -> Result<Vec<String>> {
    let members: Vec<Member> = api.get(&format!("/groups/{}/members", f.group)).await?;
    let working: Vec<String> = members
        .iter()
        .filter(|m| m.status == "working")
        .map(|m| format!("{}（{}）", m.name, crate::engine::one_line(&m.activity, 40)))
        .collect();
    let mut lines = vec![if working.is_empty() {
        w.status_quiet()
    } else {
        format!("{}{}", w.status_working(), working.join("、"))
    }];
    for a in open_asks(api, f.group).await? {
        lines.push(format!("{}#{} {}", w.status_waiting(), a.id, crate::engine::one_line(&a.text, 80)));
    }
    Ok(lines)
}

// ---------------------------------------------------------------- pushes held for this computer

/// A push the host held for this computer (`{kind: "im", group, message, via}` on its event
/// stream): pushed (or held here), then taken off the host's queue. A failure leaves it there; it
/// comes again when the link reconnects.
pub fn relayed(app: Arc<App>, api: HostApi, ev: Value) {
    let Some(id) = ev["id"].as_i64() else { return };
    let receipt = api.receipt(&format!("im:{id}:{}", ev["item"]["message"]));
    tokio::spawn(async move {
        let item = &ev["item"];
        for attempt in 0..3 {
            match take(&app, &api, item, &receipt).await {
                Ok(()) => {
                    let _ = api.ack(id).await;
                    return;
                }
                Err(e) if attempt == 2 => eprintln!("quattro: a push from {}: {e:#}", api.name),
                Err(_) => tokio::time::sleep(Duration::from_secs(5 << attempt)).await,
            }
        }
    });
}

async fn take(app: &Arc<App>, api: &HostApi, item: &Value, receipt: &str) -> Result<()> {
    if app.db().relay_received(receipt)? {
        return Ok(());
    }
    let group = item["group"].as_i64().context("no group")?;
    let message = item["message"].as_i64().context("no message")?;
    let via = item["via"].as_str().context("no channel")?;
    let detail: Value = api.get(&format!("/groups/{group}")).await?;
    let name = detail["group"]["name"].as_str().context("no such group there")?.to_string();
    let f = RemoteFocus { host: api.id, group, name, computer: api.name.clone() };
    let page: Vec<Message> = api.get(&format!("/groups/{group}/messages?before={}&limit=1", message + 1)).await?;
    let m = page.into_iter().find(|m| m.id == message).context("the message is gone there")?;
    push(app, via, &f, Some(api), &m).await?;
    app.db().mark_relay_received(receipt)
}

/// Pushes a message from a group there to the boss on this computer's channel `via`, as `im::push`
/// does for groups here (held while the channel takes none).
pub async fn push(app: &Arc<App>, via: &str, f: &RemoteFocus, api: Option<&HostApi>, m: &Message) -> Result<Pushed> {
    let ch = app.im.channel(via)?;
    let st = app.db().channel_state(via)?;
    if st.auth.is_none() || st.stale {
        return Ok(Pushed::LoggedOut);
    }
    if !can_push(&st, ch.as_ref()) {
        app.db().outbox_remote_add(via, f, m)?;
        emit_status(app);
        return Ok(Pushed::Held);
    }
    let w = Words::new(&st.lang);
    let text = compose(app, &label(f), &key(f), m, ch.as_ref(), &st, w)?;
    let sent = send_remote(app, ch.as_ref(), api, f, std::slice::from_ref(m), text).await?;
    if !sent {
        app.db().outbox_remote_add(via, f, m)?;
    }
    emit_status(app);
    Ok(if sent { Pushed::Sent } else { Pushed::Held })
}

/// Sends a push from a group there with what it can of the messages' files (fetched from the host
/// when it is online).
pub(super) async fn send_remote(
    app: &App,
    ch: &dyn Channel,
    api: Option<&HostApi>,
    f: &RemoteFocus,
    ms: &[Message],
    text: String,
) -> Result<bool> {
    let (files, missing, dir) = match api {
        Some(api) => fetch_media(app, api, f, ms, ch.caps().max_file_bytes).await,
        None => (vec![], ms.iter().map(|m| refs(m).len()).sum(), None),
    };
    let sent = send_with_media(app, ch, files, missing, text).await;
    if let Some(dir) = dir {
        let _ = std::fs::remove_dir_all(dir);
    }
    sent
}

/// A message's files there: (the query that fetches it, its name). `?path=` for its attachments,
/// `?name=` for the attachments its text links to.
fn refs(m: &Message) -> Vec<(String, String)> {
    let enc = |s: &str| form_urlencoded::byte_serialize(s.as_bytes()).collect::<String>();
    let base = |p: &str| std::path::Path::new(p).file_name().map(|n| n.to_string_lossy().into_owned());
    let mut out: Vec<(String, String)> =
        m.attachments.iter().filter_map(|p| Some((format!("path={}", enc(p)), base(p)?))).collect();
    out.extend(crate::attachments::linked_names(&m.text).into_iter().map(|n| (format!("name={}", enc(&n)), n)));
    out
}

/// The messages' files fetched into a folder of their own (up to [`super::MAX_MEDIA`] that fit the
/// channel): the files, how many were left out, and the folder to remove after.
async fn fetch_media(
    app: &App,
    api: &HostApi,
    f: &RemoteFocus,
    ms: &[Message],
    max: u64,
) -> (Vec<PathBuf>, usize, Option<PathBuf>) {
    let all: Vec<(String, String)> = ms.iter().flat_map(refs).collect();
    if all.is_empty() {
        return (vec![], 0, None);
    }
    let dir = app.cfg.home.join("im-media").join(format!("{}-{}", f.host, super::now_ms()));
    let mut files = vec![];
    for (i, (query, name)) in all.iter().enumerate() {
        if files.len() == super::MAX_MEDIA {
            break;
        }
        let Ok(Some(bytes)) = api.bytes(&format!("/groups/{}/attachments?{query}", f.group), max).await else {
            continue;
        };
        // one folder each: the file keeps its own name (shown without the stamp)
        let path = dir.join(i.to_string()).join(name);
        if std::fs::create_dir_all(path.parent().unwrap_or(&dir)).is_ok() && std::fs::write(&path, bytes).is_ok() {
            files.push(path);
        }
    }
    let missing = all.len() - files.len();
    (files, missing, Some(dir))
}
