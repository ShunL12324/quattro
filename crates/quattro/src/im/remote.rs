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

use anyhow::Result;
use serde_json::{Value, json};

use super::Target;
use super::channel::Channel;
use super::inbox::{Sent, option_letter, picks};
use super::login::emit_status;
use super::outbox::{MAX_MEDIA, Pushed, can_push, compose, send_with_media};
use super::text::Words;
use super::threads::{note, went_on};
use crate::app::App;
use crate::model::{Member, Message};
use crate::remote::guest::{self, HostApi};
use crate::store::{RemoteFocus, Who};

/// `H.G`: what follows `/` to pick a group on a paired computer.
pub fn key(f: &RemoteFocus) -> String {
    format!("{}.{}", f.host, f.project_id.unwrap_or(f.group))
}

pub fn parse_key(key: &str) -> Option<(i64, i64)> {
    let (h, g) = key.trim().trim_start_matches('#').split_once('.')?;
    Some((h.parse().ok()?, g.parse().ok()?))
}

pub fn label(f: &RemoteFocus) -> String {
    format!("#{} {} @ {}", key(f), f.name, f.computer)
}

/// "project · thread @ computer"; a project's own chat has a name too once it has threads.
pub fn name(f: &RemoteFocus, w: Words) -> String {
    let main = if f.split { format!(" · {}", w.main_chat(f.tasks)) } else { String::new() };
    format!("{}{main} @ {}", f.name, f.computer)
}

/// A group or a thread there, as that computer's API gives it.
pub(super) fn focus_of(host: i64, computer: &str, g: &Value) -> Option<RemoteFocus> {
    Some(RemoteFocus {
        host,
        group: g["id"].as_i64()?,
        name: g["name"].as_str()?.to_string(),
        computer: computer.to_string(),
        project_id: g["project"].as_i64(),
        threads: g["threads"] == true,
        // (0.1.81 has threads and does not tell: main is called that there whenever they are on)
        split: g["split"].as_bool().unwrap_or(g["threads"] == true),
        // (an older version there may say false, or nothing)
        tasks: g["thread_tasks"] == true,
    })
}

/// A group or a thread there as it is now; `None` when it is gone.
pub(super) async fn group(api: &HostApi, id: i64) -> Result<Option<RemoteFocus>> {
    match api.get::<Value>(&format!("/groups/{id}")).await {
        Ok(detail) => Ok(focus_of(api.id, &api.name, &detail["group"])),
        Err(e) if e.is::<guest::Refused>() => Ok(None),
        Err(e) => Err(e),
    }
}

/// The host's API while it is online.
pub fn api(app: &App, host: i64) -> Option<HostApi> {
    guest::hosts(app).into_iter().find(|(id, ..)| *id == host).and_then(|(.., api)| api)
}

/// How long `/list` waits for a paired computer: a slow one is shown as not reachable.
const LIST_WAIT: Duration = Duration::from_secs(5);

/// A paired computer's groups as `/list` shows them.
pub struct Listed {
    pub computer: String,
    /// `None`: the computer cannot be reached now.
    pub groups: Option<Vec<(RemoteFocus, Option<usize>, i64)>>,
}

/// A computer's groups as its `GET /groups` gives them: (group, members working, decisions waiting).
pub(super) fn groups_of(host: i64, computer: &str, gs: &[Value]) -> Vec<(RemoteFocus, Option<usize>, i64)> {
    gs.iter()
        .filter_map(|g| {
            let f = focus_of(host, computer, g)?;
            let working = g["working"].as_u64().and_then(|n| usize::try_from(n).ok());
            Some((f, working, g["waiting"].as_i64().unwrap_or(0)))
        })
        .collect()
}

/// A computer running a version from before groups were used from another computer's IM (its
/// `GET /groups` has no `working`): it takes the boss's messages, but its lead's pushes do not
/// come back here.
pub(super) fn outdated(gs: &[Value]) -> bool {
    gs.first().is_some_and(|g| g.get("working").is_none())
}

/// Every paired computer with its groups, asked all at once.
pub async fn list(app: &App) -> Vec<Listed> {
    let ask = guest::hosts(app).into_iter().map(|(host, computer, api)| async move {
        let groups = match api {
            Some(api) => tokio::time::timeout(LIST_WAIT, api.get::<Vec<Value>>("/groups"))
                .await
                .ok()
                .and_then(Result::ok)
                .map(|gs| groups_of(host, &computer, &gs)),
            None => None,
        };
        Listed { computer, groups }
    });
    futures_util::future::join_all(ask).await
}

/// The group `H.G`, and whether that computer runs an outdated version (see [`outdated`]).
/// `Ok(None)` when the computer has no such group; the computer's name when it cannot be reached.
pub async fn find(app: &App, host: i64, group: i64) -> Result<Option<(RemoteFocus, bool)>, String> {
    let Some((_, computer, api)) = guest::hosts(app).into_iter().find(|(id, ..)| *id == host) else {
        return Ok(None);
    };
    let Some(api) = api else { return Err(computer) };
    let Ok(gs) = api.get::<Vec<Value>>("/groups").await else { return Err(computer) };
    let found = groups_of(host, &computer, &gs).into_iter().find(|(f, ..)| f.group == group);
    Ok(found.map(|(f, ..)| (f, outdated(&gs))))
}

/// The boss's message into the group there: files uploaded first, a letter answering the one
/// decision waiting there, or the one it replies to (as for groups here). `about`: see `im::deliver`.
/// True when that computer is outdated (its lead's pushes will not come back here).
#[expect(
    clippy::too_many_arguments,
    reason = "the paired API takes the message, attachments and reply context as separate fields"
)]
pub(super) async fn deliver(
    api: &HostApi,
    f: &RemoteFocus,
    text: &str,
    files: Vec<(String, Vec<u8>)>,
    via: &str,
    voice: bool,
    reply: Option<i64>,
    about: Option<&Value>,
) -> Result<(Sent, bool)> {
    let mut paths = vec![];
    for (name, bytes) in files {
        paths.push(api.upload(f.group, &name, bytes).await?);
    }
    let mut body = json!({ "text": text, "attachments": paths, "via": via, "voice": voice });
    if let Some(r) = reply {
        body["reply_to"] = json!(r);
    }
    if let Some(about) = about {
        body["about"] = about.clone();
    }
    let mut choice = None;
    if about.is_none()
        && option_letter(text).is_some()
        && let Some((ask, letter, rest)) = picks(&open_asks(api, f.group).await?, reply, text)
    {
        body["reply_to"] = json!(ask);
        body["choice"] = json!(letter);
        body["text"] = json!(rest);
        choice = Some(letter);
    }
    let m = api.post(&format!("/groups/{}/messages", f.group), &body).await?;
    let old = api.get::<Vec<Value>>("/groups").await.is_ok_and(|gs| outdated(&gs));
    Ok((Sent { message: m["id"].as_i64(), choice }, old))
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
/// stream): pushed (or held here), then taken off the host's queue. The same item coming again
/// while it is on its way (a reconnect sends what is not taken yet) is skipped. One that can never
/// be pushed (its group or message is gone there, no such channel here) is taken off too; any other
/// failure leaves it there, to come again when the link reconnects.
pub fn relayed(app: Arc<App>, api: HostApi, ev: Value) {
    let Some(id) = ev["id"].as_i64() else { return };
    let receipt = api.receipt(&format!("im:{id}:{}", ev["item"]["message"]));
    if !guest::taking(&app, &receipt) {
        return;
    }
    tokio::spawn(async move {
        let item = &ev["item"];
        for attempt in 0..3 {
            match take(&app, &api, item, &receipt).await {
                Ok(()) => {
                    let _ = api.ack(id).await;
                    break;
                }
                Err(e) if never(&e) => {
                    eprintln!("quattro: a push from {} cannot be pushed: {e:#}", api.name);
                    let _ = api.ack(id).await;
                    break;
                }
                Err(e) if attempt == 2 => eprintln!("quattro: a push from {}: {e:#}", api.name),
                Err(_) => tokio::time::sleep(Duration::from_secs(5 << attempt)).await,
            }
        }
        guest::taken(&app, &receipt);
    });
}

/// Why a held push can never be pushed: asking again gives the same answer.
#[derive(Debug)]
struct Never(&'static str);

impl std::fmt::Display for Never {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.0)
    }
}

impl std::error::Error for Never {}

fn never(e: &anyhow::Error) -> bool {
    e.is::<Never>() || e.is::<guest::Refused>()
}

async fn take(app: &Arc<App>, api: &HostApi, item: &Value, receipt: &str) -> Result<()> {
    if app.db().relay_received(receipt)? {
        return Ok(());
    }
    // (a computer from before this takes it for a broken push, and drops it)
    if let (Some(went), Some(via)) = (item.get("went"), item["via"].as_str()) {
        let detail: Value = api.get(&format!("/groups/{}", went["group"])).await?;
        if let (Ok(ch), Some(f)) = (app.im.channel(via), focus_of(api.id, &api.name, &detail["group"])) {
            went_on(app, ch.as_ref(), &Target::There(f), went["new"] == true).await?;
        }
        return app.db().mark_relay_received(receipt);
    }
    let (Some(group), Some(message), Some(via)) =
        (item["group"].as_i64(), item["message"].as_i64(), item["via"].as_str())
    else {
        return Err(Never("not a push").into());
    };
    if app.im.channel(via).is_err() {
        return Err(Never("no such channel here").into());
    }
    let detail: Value = api.get(&format!("/groups/{group}")).await?;
    let f = focus_of(api.id, &api.name, &detail["group"]).ok_or(Never("no such project there"))?;
    let page: Vec<Message> = api.get(&format!("/groups/{group}/messages?before={}&limit=1", message + 1)).await?;
    let m = page.into_iter().find(|m| m.id == message).ok_or(Never("the message is gone there"))?;
    push(app, via, &f, Some(api), &m).await?;
    app.db().mark_relay_received(receipt)
}

/// Pushes a message from a group there to the boss on this computer's channel `via`, as `im::push`
/// does for groups here (held while the channel takes none).
pub async fn push(app: &Arc<App>, via: &str, f: &RemoteFocus, api: Option<&HostApi>, m: &Message) -> Result<Pushed> {
    let ch = app.im.channel(via)?;
    let st = app.db().channel_state(via)?;
    if st.auth.is_none() {
        return Ok(Pushed::LoggedOut);
    }
    if !can_push(&st, ch.as_ref()) {
        app.db().outbox_remote_add(via, f, m)?;
        emit_status(app);
        return Ok(Pushed::Held);
    }
    let w = Words::new(&st.lang);
    let from = Target::There(f.clone());
    let text = compose(app, &from, m, ch.as_ref(), &st, w);
    let sent = send_remote(app, ch.as_ref(), api, f, std::slice::from_ref(m), text.clone()).await?;
    if sent {
        note(app, ch.as_ref(), Who::Lead, &from, Some(m.id), &text, None);
    } else {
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
    out.extend(crate::files::attachments::linked_names(&m.text).into_iter().map(|n| (format!("name={}", enc(&n)), n)));
    out
}

/// The messages' files fetched into a folder of their own (up to [`MAX_MEDIA`] that fit the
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
        if files.len() == MAX_MEDIA {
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
