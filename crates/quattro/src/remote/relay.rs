//! Leads of different groups talk to each other (`quattro groups`, `quattro say --to`), also on
//! another computer.
//!
//! - A lead reaches what the boss's app on its computer shows: the groups here and the groups of
//!   the hosts this computer is paired to. On a host, also the guest groups that wrote to it (they
//!   can be answered; the host's app does not see the guest's groups otherwise).
//! - The message lands in the other group as `lead@<group>` with `meta.from` and wakes its lead
//!   only; the sender's group keeps a copy with `meta.to` (each target and what became of it).
//! - Guest → host: the guest calls the host's `POST /groups/{g}/relay` with its device token (the
//!   computer's name comes from the pairing, not from the request).
//! - Host → guest: the host cannot connect to the guest, so the message waits in `relay_out` and
//!   goes out on the guest's own event stream (a `relay` event only that computer receives, sent
//!   again on each reconnect); the guest posts it here and acknowledges it.
//! - Files: copied into the other group's attachments (links `attachment:<name>` keep working).
//!   Across computers they are uploaded (guest → host) or fetched by name (host → guest).

use futures_util::TryStreamExt;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use tokio_util::io::ReaderStream;
use tokio_util::sync::CancellationToken;

use anyhow::{Context, Result, anyhow, bail};
use axum::extract::{Path as UrlPath, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::{Extension, Json};
use serde::Deserialize;
use serde_json::{Value, json};

use super::host::FromDevice;
use super::{HostEntry, guest};
use crate::app::App;
use crate::daemon::auth::refuse;
use crate::model::{BOSS, Event, Group, Message};
use crate::store::MessageExtra;

const TRANSFER_IDLE: Duration = Duration::from_secs(150);

/// `Shun’s MacBook Pro` → `shuns-macbook-pro`: how a computer is written in an address.
pub fn slug(s: &str) -> String {
    let mut out = String::new();
    for c in s.chars().filter(|c| *c != '\'' && *c != '’') {
        if c.is_alphanumeric() {
            out.extend(c.to_lowercase());
        } else if !out.ends_with('-') {
            out.push('-');
        }
    }
    out.trim_matches('-').to_string()
}

/// `NAME` (a group here) or `NAME@COMPUTER`.
fn split(address: &str) -> (&str, Option<&str>) {
    match address.rsplit_once('@') {
        Some((name, computer)) if !name.is_empty() && !computer.is_empty() => (name, Some(computer)),
        _ => (address, None),
    }
}

fn enc(s: &str) -> String {
    form_urlencoded::byte_serialize(s.as_bytes()).collect()
}

// ---------------------------------------------------------------- what a lead can reach

/// `GET /api/reach`: the groups a lead can reach, for `quattro groups`.
pub async fn reach(app: &Arc<App>) -> Result<Vec<Value>> {
    let mut out = vec![];
    {
        let db = app.db();
        // (a project is reached at its main chat; a thread's own lead can be answered by its name)
        for g in db.projects()? {
            let lead = db.members(g.id)?.into_iter().find(|m| m.is_lead).map(|m| m.name).unwrap_or_default();
            out.push(json!({
                "address": g.name, "name": g.name, "computer": null, "folder": folder(&g.cwd),
                "lead": lead, "online": true, "wrote_to_you": false,
            }));
        }
    }
    for (h, client, online) in guest::links(app) {
        let address = |name: &str| format!("{name}@{}", slug(&h.name));
        let groups = match (&client, online) {
            (Some(c), true) => remote_groups(c, &h).await.unwrap_or_default(),
            _ => vec![],
        };
        if groups.is_empty() {
            out.push(json!({
                "address": address("*"), "name": null, "computer": h.name, "folder": null,
                "lead": null, "online": false, "wrote_to_you": false,
            }));
        }
        for (name, folder, lead) in groups {
            out.push(json!({
                "address": address(&name), "name": name, "computer": h.name, "folder": folder,
                "lead": lead, "online": true, "wrote_to_you": false,
            }));
        }
    }
    let peers = app.db().relay_peers()?;
    for (device, group, lead) in peers {
        let Some(name) = app.remote.saved().devices.iter().find(|d| d.id == device).map(|d| d.name.clone()) else {
            continue;
        };
        out.push(json!({
            "address": format!("{group}@{}", slug(&name)), "name": group, "computer": name, "folder": null,
            "lead": lead, "online": app.remote.device_online(device), "wrote_to_you": true,
        }));
    }
    Ok(out)
}

fn folder(cwd: &str) -> String {
    Path::new(cwd).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
}

/// A host's groups: (name, project folder, lead).
async fn remote_groups(c: &reqwest::Client, h: &HostEntry) -> Result<Vec<(String, String, String)>> {
    let get = |path: String| {
        c.get(format!("https://{}/api{path}", h.address)).bearer_auth(&h.token).timeout(Duration::from_secs(10)).send()
    };
    let groups: Vec<Group> = get("/groups".into()).await?.error_for_status()?.json().await?;
    let mut out = vec![];
    for g in groups {
        let members: Vec<crate::model::Member> =
            get(format!("/groups/{}/members", g.id)).await?.error_for_status()?.json().await.unwrap_or_default();
        let lead = members.into_iter().find(|m| m.is_lead).map(|m| m.name).unwrap_or_default();
        out.push((g.name.clone(), folder(&g.cwd), lead));
    }
    Ok(out)
}

// ---------------------------------------------------------------- sending

/// Where a message goes.
enum Dest {
    Here(Group),
    /// a group on a host this computer is paired to
    Host {
        entry: HostEntry,
        client: reqwest::Client,
        group: String,
    },
    /// a group on a paired guest computer that wrote here
    Guest {
        device: i64,
        group: String,
    },
}

fn resolve(app: &App, own: &Group, address: &str) -> Result<Dest> {
    let (name, computer) = split(address.trim());
    let Some(computer) = computer else {
        let g = app.db().find_group(name).map_err(|_| anyhow!("no project {name:?} here (see `quattro groups`)"))?;
        if g.id == own.id {
            bail!("{name:?} is your own project: write in the chat");
        }
        return Ok(Dest::Here(g));
    };
    let want = slug(computer);
    if let Some((entry, client, online)) = guest::links(app).into_iter().find(|(h, ..)| slug(&h.name) == want) {
        let Some(client) = client.filter(|_| online) else { bail!("{} is not reachable now", entry.name) };
        return Ok(Dest::Host { entry, client, group: name.to_string() });
    }
    let device = app.remote.saved().devices.iter().find(|d| slug(&d.name) == want).map(|d| (d.id, d.name.clone()));
    if let Some((device, computer)) = device {
        let wrote = app.db().relay_peers()?.into_iter().any(|(d, g, _)| d == device && g == name);
        if !wrote {
            bail!("{computer} is paired as a guest: you can answer its projects once they write to you");
        }
        return Ok(Dest::Guest { device, group: name.to_string() });
    }
    bail!("no paired computer {computer:?} (see `quattro groups`)")
}

#[derive(Deserialize)]
pub struct Out {
    by: String,
    #[serde(default)]
    text: String,
    /// files already in the sending group's attachments (`quattro say --attach` uploads them)
    #[serde(default)]
    attachments: Vec<String>,
    to: Vec<String>,
}

/// `POST /api/groups/{g}/relay-out`: a lead's message to other groups (`quattro say --to`).
/// Each target is tried on its own; the sending group keeps a copy listing what became of each.
pub async fn send(app: &Arc<App>, group: Group, b: Out) -> Result<Value> {
    let is_lead = app.db().members(group.id)?.iter().any(|m| m.name == b.by && m.is_lead);
    if !is_lead && b.by != BOSS {
        bail!("only the lead writes to other projects; ask your lead");
    }
    if b.to.is_empty() {
        bail!("no project to send to");
    }
    let cwd = PathBuf::from(&group.cwd);
    crate::files::attachments::check_own(&b.attachments, &cwd)?;
    // local links become attachments of this group first, so every copy can carry them
    let text = crate::files::attachments::embed(&b.text, &cwd)?;
    if text.trim().is_empty() && b.attachments.is_empty() {
        bail!("empty message");
    }
    let linked: Vec<String> = crate::files::attachments::linked_names(&text);
    let from = |computer: Option<&str>| json!({ "group": group.name, "lead": b.by, "computer": computer });
    let mut results = vec![];
    for address in &b.to {
        let state = match resolve(app, &group, address) {
            Err(e) => Err(e),
            Ok(Dest::Here(g)) => here(app, &g, &cwd, &text, &linked, &b.attachments, from(None)).map(|_| "delivered"),
            Ok(Dest::Host { entry, client, group: g }) => {
                to_host(&client, &entry, &g, &group, &b.by, &cwd, &text, &linked, &b.attachments)
                    .await
                    .map(|()| "delivered")
            }
            Ok(Dest::Guest { device, group: g }) => {
                let item = json!({
                    "to_group": g, "from_group": group.name, "lead": b.by, "text": text,
                    "attachments": b.attachments.iter().filter_map(|p| file_name(p)).collect::<Vec<_>>(),
                    "links": linked,
                });
                let id = app.db().relay_hold(device, &item)?;
                app.emit(Event::Relay { device, id, item });
                Ok(if app.remote.device_online(device) { "sent" } else { "held" })
            }
        };
        results.push(match state {
            Ok(s) => json!({ "address": address, "state": s }),
            Err(e) => json!({ "address": address, "state": "failed", "error": format!("{e:#}") }),
        });
    }
    let extra = MessageExtra {
        attachments: b.attachments.clone(),
        meta: Some(json!({ "to": results })),
        ..MessageExtra::default()
    };
    let copy = app.post(group.id, &b.by, &text, &extra)?;
    Ok(json!({ "id": copy.id, "to": results }))
}

fn file_name(p: &str) -> Option<String> {
    Path::new(p).file_name().map(|n| n.to_string_lossy().into_owned())
}

fn same_path(a: &Path, b: &Path) -> bool {
    match (a.canonicalize(), b.canonicalize()) {
        (Ok(a), Ok(b)) => a == b,
        _ => a == b,
    }
}

fn publish_copy(from: &Path, dir: &Path, preferred: &str) -> Result<PathBuf> {
    let (mut dst, mut temp) = tempfile::NamedTempFile::new_in(dir)?.into_parts();
    let mut src = std::fs::File::open(from).with_context(|| format!("opening {}", from.display()))?;
    std::io::copy(&mut src, &mut dst).with_context(|| format!("copying {}", from.display()))?;
    drop(dst);
    let shown = crate::files::attachments::display_name(Path::new(preferred));
    let mut candidate = preferred.to_owned();
    loop {
        let to = dir.join(&candidate);
        match temp.persist_noclobber(&to) {
            Ok(()) => return Ok(to),
            Err(e) if e.error.kind() == std::io::ErrorKind::AlreadyExists => {
                temp = e.path;
                let next = crate::files::attachments::stored_name(&shown);
                if next == candidate {
                    std::thread::sleep(Duration::from_millis(1));
                    candidate = crate::files::attachments::stored_name(&shown);
                } else {
                    candidate = next;
                }
            }
            Err(e) => return Err(e.error).with_context(|| format!("publishing {}", from.display())),
        }
    }
}

/// Into a group on this computer: reuses stored files when both share one attachments folder,
/// or publishes them without overwriting existing files and updates links to any renamed copy.
fn here(
    app: &App,
    g: &Group,
    own: &Path,
    text: &str,
    linked: &[String],
    files: &[String],
    from: Value,
) -> Result<Message> {
    let dir = crate::files::attachments::dir(Path::new(&g.cwd));
    std::fs::create_dir_all(&dir)?;
    let src = crate::files::attachments::dir(own);
    if same_path(&src, &dir) {
        let mut paths = Vec::with_capacity(files.len());
        for f in files {
            let name = file_name(f).context("an attachment without a name")?;
            let to = dir.join(&name);
            let kept = if same_path(Path::new(f), &to) { to } else { publish_copy(Path::new(f), &dir, &name)? };
            paths.push(kept.to_string_lossy().replace('\\', "/"));
        }
        return app.relay_in(g.id, from, text, paths, None);
    }
    let mut rollback = Vec::new();
    let mut copied: HashMap<String, PathBuf> = HashMap::new();
    for name in linked {
        if copied.contains_key(name) {
            continue;
        }
        let from_path = src.join(name);
        if from_path.is_file() {
            let to = publish_copy(&from_path, &dir, name)?;
            rollback.push(tempfile::TempPath::try_from_path(to.clone())?);
            copied.insert(name.clone(), to);
        }
    }
    let mut paths = Vec::with_capacity(files.len());
    for f in files {
        let name = file_name(f).context("an attachment without a name")?;
        let to = if same_path(&src.join(&name), Path::new(f))
            && let Some(existing) = copied.get(&name)
        {
            existing.clone()
        } else {
            let to = publish_copy(Path::new(f), &dir, &name)?;
            rollback.push(tempfile::TempPath::try_from_path(to.clone())?);
            if same_path(&src.join(&name), Path::new(f)) {
                copied.insert(name, to.clone());
            }
            to
        };
        paths.push(to.to_string_lossy().replace('\\', "/"));
    }
    let text = crate::files::attachments::rewrite_links(text, |target| {
        Ok(target
            .strip_prefix("attachment:")
            .and_then(|name| copied.get(name))
            .and_then(|p| p.file_name())
            .map(|n| format!("attachment:{}", n.to_string_lossy())))
    })?;
    let msg = app.relay_in(g.id, from, &text, paths, None)?;
    for path in rollback {
        path.keep()?;
    }
    Ok(msg)
}

/// Into a group on a host: files uploaded there first under their own names (the host stamps them
/// anew: the links follow).
#[expect(
    clippy::too_many_arguments,
    reason = "the relay needs both endpoints and distinguishes linked files from direct attachments"
)]
async fn to_host(
    c: &reqwest::Client,
    h: &HostEntry,
    group: &str,
    own: &Group,
    by: &str,
    cwd: &Path,
    text: &str,
    linked: &[String],
    files: &[String],
) -> Result<()> {
    let base = format!("https://{}/api/groups/{}", h.address, enc(group));
    let upload = |path: PathBuf, name: String| {
        let url = format!("{base}/attachments?name={}", enc(&name));
        async move {
            let file = tokio::fs::File::open(&path).await.with_context(|| format!("opening {}", path.display()))?;
            let len = file.metadata().await?.len();
            // The request may spend minutes sending before there are response headers. Reset
            // the watchdog each time the HTTP client pulls another chunk from the file.
            let (progress, mut advances) = tokio::sync::watch::channel(());
            let stream = ReaderStream::with_capacity(file, 128 * 1024).inspect_ok(move |_| {
                progress.send_replace(());
            });
            let request = c
                .post(url)
                .bearer_auth(&h.token)
                .header("content-type", "application/octet-stream")
                .header("content-length", len)
                .body(reqwest::Body::wrap_stream(stream))
                .send();
            tokio::pin!(request);
            let mut sending = true;
            let res = loop {
                tokio::select! {
                    res = &mut request => break res?,
                    next = advances.changed(), if sending => sending = next.is_ok(),
                    () = tokio::time::sleep(TRANSFER_IDLE) => bail!("upload stalled for {} seconds", TRANSFER_IDLE.as_secs()),
                }
            };
            let v: Value = tokio::time::timeout(TRANSFER_IDLE, res.error_for_status()?.json()).await??;
            v["path"].as_str().map(String::from).context("the other computer kept no path")
        }
    };
    let mut text = text.to_string();
    let src = crate::files::attachments::dir(cwd);
    for name in linked {
        let path = src.join(name);
        if path.is_file() {
            let shown = crate::files::attachments::display_name(&path);
            let there = upload(path, shown).await?;
            if let Some(new) = file_name(&there) {
                text = text.replace(&format!("attachment:{name}"), &format!("attachment:{new}"));
            }
        }
    }
    let mut paths = vec![];
    for f in files {
        let path = PathBuf::from(f);
        let shown = crate::files::attachments::display_name(&path);
        paths.push(upload(path, shown).await?);
    }
    let body = json!({ "from_group": own.name, "from_lead": by, "text": text, "attachments": paths });
    let res = c
        .post(format!("{base}/relay"))
        .bearer_auth(&h.token)
        .json(&body)
        .timeout(Duration::from_secs(30))
        .send()
        .await?;
    if !res.status().is_success() {
        let v: Value = res.json().await.unwrap_or_default();
        bail!("{}", v["error"].as_str().unwrap_or("the other computer refused it"));
    }
    Ok(())
}

// ---------------------------------------------------------------- the host side

#[derive(Deserialize)]
pub struct In {
    from_group: String,
    from_lead: String,
    #[serde(default)]
    text: String,
    #[serde(default)]
    attachments: Vec<String>,
}

/// `POST /api/groups/{g}/relay` (paired computers only): a guest group's lead writes to a group
/// here. The computer it comes from is the paired device, whatever the request says.
pub async fn from_device(
    State(app): State<Arc<App>>,
    UrlPath(key): UrlPath<String>,
    device: Option<Extension<FromDevice>>,
    Json(b): Json<In>,
) -> Response {
    let Some(Extension(dev)) = device else {
        return refuse(StatusCode::FORBIDDEN, "remote_only", "only for paired computers");
    };
    let result = (|| -> Result<Message> {
        let g = app.db().find_group(&key)?;
        crate::files::attachments::check_own(&b.attachments, Path::new(&g.cwd))?;
        app.db().relay_peer(dev.id, &b.from_group, &b.from_lead)?;
        let from = json!({ "group": b.from_group, "lead": b.from_lead, "computer": dev.name });
        app.relay_in(g.id, from, &b.text, b.attachments.clone(), None)
    })();
    match result {
        Ok(m) => Json(json!({ "id": m.id })).into_response(),
        Err(e) => refuse(StatusCode::BAD_REQUEST, "relay_failed", &format!("{e:#}")),
    }
}

/// `POST /api/relay/{id}/ack` (paired computers only): the guest has posted a held message.
pub async fn ack(
    State(app): State<Arc<App>>,
    UrlPath(id): UrlPath<i64>,
    device: Option<Extension<FromDevice>>,
) -> Response {
    let Some(Extension(dev)) = device else {
        return refuse(StatusCode::FORBIDDEN, "remote_only", "only for paired computers");
    };
    match app.db().relay_delivered(dev.id, id) {
        Ok(()) => Json(json!({ "ok": true })).into_response(),
        Err(e) => refuse(StatusCode::BAD_REQUEST, "relay_failed", &format!("{e:#}")),
    }
}

/// A held payload too large for one SSE line, scoped to the authenticated device.
pub async fn payload(
    State(app): State<Arc<App>>,
    UrlPath(id): UrlPath<i64>,
    device: Option<Extension<FromDevice>>,
) -> Response {
    let Some(Extension(dev)) = device else {
        return refuse(StatusCode::FORBIDDEN, "remote_only", "only for paired computers");
    };
    match app.db().held_payload(dev.id, id) {
        Ok(body) => ([(axum::http::header::CONTENT_TYPE, "application/json")], body).into_response(),
        Err(_) => refuse(StatusCode::NOT_FOUND, "not_found", "no such queued message"),
    }
}

/// The messages held for a guest computer, as the events its stream starts with.
pub fn held(app: &App, device: i64) -> Vec<Event> {
    app.db()
        .relay_held(device)
        .unwrap_or_default()
        .into_iter()
        .map(|(id, item)| Event::Relay { device, id, item })
        .collect()
}

// ---------------------------------------------------------------- the guest side

/// Deduplicate concurrent deliveries; the database receipt survives daemon restarts and lost ACKs.
pub(super) fn receive(app: Arc<App>, host: HostEntry, client: reqwest::Client, ev: Value, cancel: CancellationToken) {
    let Some(id) = ev["id"].as_i64() else { return };
    let key = format!("{}:{id}:{}", host.fingerprint, super::hash(&ev["item"].to_string()));
    if !app.remote.guest_rt().receiving.insert(key.clone()) {
        return;
    }
    tokio::spawn(async move {
        tokio::select! {
            () = cancel.cancelled() => {}
            () = take(&app, &host, &client, id, &ev, &key) => {}
        }
        app.remote.guest_rt().receiving.remove(&key);
    });
}

async fn take(app: &App, host: &HostEntry, client: &reqwest::Client, id: i64, ev: &Value, key: &str) {
    let item = &ev["item"];
    let mut delay = Duration::from_secs(2);
    let mut reported = false;
    loop {
        // Discovery can update the address while a queued file waits for a connection.
        let Some(h) = app.remote.entry(host.id) else { return };
        let group_name = item["to_group"].as_str().unwrap_or("");
        let group = app.db().find_group(group_name);
        if let Err(e) = &group
            && e.downcast_ref::<rusqlite::Error>().is_some()
        {
            // A failed lookup is not a deleted destination: keep this delivery queued.
            tokio::time::sleep(delay).await;
            delay = (delay * 2).min(Duration::from_secs(60));
            continue;
        }
        let attempt = async {
            let received = app.db().relay_received(key)?;
            if let Ok(g) = &group
                && !received
            {
                let full;
                let item = if ev["ref"] == true {
                    let req = client.get(format!("https://{}/api/relay/{id}", h.address)).bearer_auth(&h.token);
                    full = tokio::time::timeout(TRANSFER_IDLE, async {
                        req.send().await?.error_for_status()?.json::<Value>().await
                    })
                    .await??;
                    &full
                } else {
                    item
                };
                receive_files(app, &h, client, g, item, key).await?;
            }
            client
                .post(format!("https://{}/api/relay/{id}/ack", h.address))
                .bearer_auth(&h.token)
                .timeout(Duration::from_secs(10))
                .send()
                .await?
                .error_for_status()?;
            anyhow::Ok(())
        }
        .await;
        match attempt {
            Ok(()) => return,
            Err(e) => {
                let received = app.db().relay_received(key).unwrap_or(false);
                if !reported
                    && !received
                    && let Ok(g) = group
                {
                    app.system_message(
                        g.id,
                        crate::coded::Notice::relay_failed(
                            item["from_group"].as_str().unwrap_or("?"),
                            &h.name,
                            &format!("{e:#}"),
                        ),
                    );
                    reported = true;
                }
                tokio::time::sleep(delay).await;
                delay = (delay * 2).min(Duration::from_secs(60));
            }
        }
    }
}

async fn receive_files(
    app: &App,
    host: &HostEntry,
    client: &reqwest::Client,
    group: &Group,
    item: &Value,
    key: &str,
) -> Result<()> {
    let from_group = item["from_group"].as_str().context("missing source project")?;
    let dir = crate::files::attachments::dir(Path::new(&group.cwd));
    let names = |k: &str| item[k].as_array().into_iter().flatten().filter_map(Value::as_str);
    let mut stored = HashMap::new();
    for name in names("links").chain(names("attachments")) {
        if stored.contains_key(name) {
            continue;
        }
        let url = format!("https://{}/api/groups/{}/attachments?name={}", host.address, enc(from_group), enc(name));
        let res = tokio::time::timeout(TRANSFER_IDLE, client.get(url).bearer_auth(&host.token).send())
            .await??
            .error_for_status()?;
        let body = futures_util::stream::try_unfold(res, |mut res| async move {
            let chunk = tokio::time::timeout(TRANSFER_IDLE, res.chunk()).await.context("download stalled")??;
            anyhow::Ok(chunk.map(|chunk| (chunk, res)))
        });
        let shown = crate::files::attachments::display_name(Path::new(name));
        let (path, _) = crate::files::uploads::save_upload(&dir, &shown, body).await?;
        // Roll back completed files too if another file fails or the task is cancelled.
        stored.insert(name, tempfile::TempPath::try_from_path(path)?);
    }
    let paths = names("attachments").map(|name| stored[name].to_string_lossy().replace('\\', "/")).collect();
    let text = crate::files::attachments::rewrite_links(item["text"].as_str().unwrap_or(""), |target| {
        Ok(target
            .strip_prefix("attachment:")
            .and_then(|name| stored.get(name))
            .and_then(|p| p.file_name())
            .map(|n| format!("attachment:{}", n.to_string_lossy())))
    })?;
    let from = json!({ "group": from_group, "lead": item["lead"], "computer": host.name });
    app.relay_in(group.id, from, &text, paths, Some(key))?;
    for path in stored.into_values() {
        path.keep()?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Two groups on this computer: the message lands in the other group from `lead@<group>`,
    /// wakes only its lead, carries its files; the copy here lists where it went.
    #[tokio::test]
    async fn between_groups_here() {
        use crate::app::Config;
        use crate::store::{MemberConfig, Store};
        let home = std::env::temp_dir().join(format!("quattro-relay-{}", std::process::id()));
        let (a_dir, b_dir) = (home.join("a"), home.join("b"));
        std::fs::create_dir_all(&a_dir).unwrap();
        std::fs::create_dir_all(&b_dir).unwrap();
        let cfg = Config { home: home.clone(), port: 0, max_running: 1, bin: PathBuf::new(), token: String::new() };
        let app = App::new(cfg, Store::memory());
        let (a, b, b_lead, b_kai) = {
            let db = app.db();
            let claude = MemberConfig { engine: Some("claude".into()), ..Default::default() };
            let a = db.create_group("app", &a_dir.to_string_lossy()).unwrap();
            let b = db.create_group("web", &b_dir.to_string_lossy()).unwrap();
            db.create_member(a.id, "lead", true, &claude).unwrap();
            db.create_member(a.id, "kai", false, &claude).unwrap();
            let bl = db.create_member(b.id, "lead", true, &claude).unwrap();
            let bk = db.create_member(b.id, "kai", false, &claude).unwrap();
            (a, b, bl, bk)
        };
        // a file of group app, as `quattro say --attach` leaves it
        let att = crate::files::attachments::dir(&a_dir);
        std::fs::create_dir_all(&att).unwrap();
        let file = att.join("20260101-000000000-spec.md");
        std::fs::write(&file, "spec").unwrap();
        let out = Out {
            by: "lead".into(),
            text: "need your API @kai".into(),
            attachments: vec![file.to_string_lossy().into_owned()],
            to: vec!["web".into(), "nowhere".into(), "app".into()],
        };
        let v = send(&app, a.clone(), out).await.unwrap();
        let states: Vec<&str> = v["to"].as_array().unwrap().iter().map(|t| t["state"].as_str().unwrap()).collect();
        assert_eq!(states, ["delivered", "failed", "failed"]);
        assert!(v["to"][1]["error"].as_str().unwrap().starts_with("no project \"nowhere\" here"));
        assert_eq!(v["to"][2]["error"].as_str().unwrap(), "\"app\" is your own project: write in the chat");

        {
            let db = app.db();
            let got = db.pending(b_lead.id).unwrap();
            assert_eq!(got.len(), 1);
            assert_eq!(got[0].sender, "lead@app");
            assert_eq!(got[0].meta.as_ref().unwrap()["from"]["group"], "app");
            assert!(Path::new(&got[0].attachments[0]).starts_with(crate::files::attachments::dir(&b_dir)));
            // the other group's members are not woken, even when named
            assert!(db.pending(b_kai.id).unwrap().is_empty());
            // the copy here: where it went, and it routes its own mentions as usual
            let copy = db.message(a.id, v["id"].as_i64().unwrap()).unwrap();
            assert_eq!(copy.meta.as_ref().unwrap()["to"][0]["address"], "web");
            let a_kai = db.members(a.id).unwrap().into_iter().find(|m| m.name == "kai").unwrap();
            assert_eq!(db.pending(a_kai.id).unwrap().len(), 1);
        }
        // only the lead writes to other groups
        let member = Out { by: "kai".into(), text: "hi".into(), attachments: vec![], to: vec!["web".into()] };
        assert!(send(&app, a, member).await.is_err());
        let _ = b;
        let _ = std::fs::remove_dir_all(&home);
    }

    #[tokio::test]
    async fn same_folder_and_colliding_names_keep_files_whole() {
        use crate::app::Config;
        use crate::store::{MemberConfig, Store};
        let home = std::env::temp_dir().join(format!("quattro-relay-same-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&home);
        let (a_dir, b_dir) = (home.join("a"), home.join("b"));
        std::fs::create_dir_all(&a_dir).unwrap();
        std::fs::create_dir_all(&b_dir).unwrap();
        let cfg = Config { home: home.clone(), port: 0, max_running: 1, bin: PathBuf::new(), token: String::new() };
        let app = App::new(cfg, Store::memory());
        let (a, thread, a_lead, b_lead) = {
            let db = app.db();
            let claude = MemberConfig { engine: Some("claude".into()), ..Default::default() };
            let a = db.create_group("app", &a_dir.to_string_lossy()).unwrap();
            let b = db.create_group("web", &b_dir.to_string_lossy()).unwrap();
            let al = db.create_member(a.id, "lead", true, &claude).unwrap();
            let bl = db.create_member(b.id, "lead", true, &claude).unwrap();
            let thread = db.begin_thread(a.id, "lint", true, None).unwrap();
            (a, thread, al, bl)
        };

        let att_a = crate::files::attachments::dir(&a_dir);
        std::fs::create_dir_all(&att_a).unwrap();
        std::fs::write(a_dir.join("note.txt"), "full note contents").unwrap();
        let spec_a = att_a.join("20260101-000000000-spec.md");
        std::fs::write(&spec_a, "full spec contents").unwrap();

        // A thread shares `cwd` with its parent project: relaying reuses the stored files intact.
        let v = send(
            &app,
            thread,
            Out {
                by: "lead".into(),
                text: "See [note](note.txt)".into(),
                attachments: vec![spec_a.to_string_lossy().into_owned()],
                to: vec!["app".into()],
            },
        )
        .await
        .unwrap();
        assert_eq!(v["to"][0]["state"], "delivered", "{v}");
        assert_eq!(std::fs::read_to_string(&spec_a).unwrap(), "full spec contents");
        let got_a = app.db().pending(a_lead.id).unwrap();
        assert_eq!(got_a.len(), 1);
        assert_eq!(std::fs::read_to_string(&got_a[0].attachments[0]).unwrap(), "full spec contents");
        let linked_a = crate::files::attachments::linked_names(&got_a[0].text);
        assert_eq!(linked_a.len(), 1);
        assert_eq!(
            std::fs::read_to_string(crate::files::attachments::named(&a_dir, &linked_a[0]).unwrap()).unwrap(),
            "full note contents"
        );

        // Between distinct folders: an existing file with the same stored name is not overwritten.
        let chart_a = att_a.join("20260101-000000000-chart.png");
        std::fs::write(&chart_a, "app chart").unwrap();
        let att_b = crate::files::attachments::dir(&b_dir);
        std::fs::create_dir_all(&att_b).unwrap();
        let spec_b = att_b.join("20260101-000000000-spec.md");
        let chart_b = att_b.join("20260101-000000000-chart.png");
        std::fs::write(&spec_b, "existing web spec").unwrap();
        std::fs::write(&chart_b, "existing web chart").unwrap();

        let v = send(
            &app,
            a,
            Out {
                by: "lead".into(),
                text: "![chart](attachment:20260101-000000000-chart.png) `![code](attachment:20260101-000000000-chart.png)`"
                    .into(),
                attachments: vec![spec_a.to_string_lossy().into_owned()],
                to: vec!["web".into()],
            },
        )
        .await
        .unwrap();
        assert_eq!(v["to"][0]["state"], "delivered", "{v}");
        assert_eq!(std::fs::read_to_string(&spec_b).unwrap(), "existing web spec");
        assert_eq!(std::fs::read_to_string(&chart_b).unwrap(), "existing web chart");
        let got_b = app.db().pending(b_lead.id).unwrap();
        assert_eq!(got_b.len(), 1);
        assert_ne!(Path::new(&got_b[0].attachments[0]), spec_b);
        assert_eq!(std::fs::read_to_string(&got_b[0].attachments[0]).unwrap(), "full spec contents");
        let linked_b = crate::files::attachments::linked_names(&got_b[0].text);
        assert_eq!(linked_b.len(), 1);
        assert_ne!(linked_b[0], "20260101-000000000-chart.png");
        assert_eq!(
            std::fs::read_to_string(crate::files::attachments::named(&b_dir, &linked_b[0]).unwrap()).unwrap(),
            "app chart"
        );
        assert!(got_b[0].text.contains("`![code](attachment:20260101-000000000-chart.png)`"));
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn addresses() {
        assert_eq!(slug("Shun’s MacBook Pro"), "shuns-macbook-pro");
        assert_eq!(slug("SHUN-NUC"), "shun-nuc");
        assert_eq!(split("app@shuns-macbook-pro"), ("app", Some("shuns-macbook-pro")));
        assert_eq!(split("app"), ("app", None));
        assert_eq!(split("a@b@pc"), ("a@b", Some("pc")));
        assert_eq!(split("@pc"), ("@pc", None));
    }
}
