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

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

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
use crate::auth::refuse;
use crate::model::{BOSS, Event, Group, Message};
use crate::store::MessageExtra;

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
        for g in db.groups()? {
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
        let g = app.db().find_group(name).map_err(|_| anyhow!("no group {name:?} here (see `quattro groups`)"))?;
        if g.id == own.id {
            bail!("{name:?} is your own group: write in the chat");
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
            bail!("{computer} is paired as a guest: you can answer its groups once they write to you");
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
        bail!("only the lead writes to other groups; ask your lead");
    }
    if b.to.is_empty() {
        bail!("no group to send to");
    }
    let cwd = PathBuf::from(&group.cwd);
    crate::attachments::check_own(&b.attachments, &cwd)?;
    // local links become attachments of this group first, so every copy can carry them
    let text = crate::attachments::embed(&b.text, &cwd)?;
    if text.trim().is_empty() && b.attachments.is_empty() {
        bail!("empty message");
    }
    let linked: Vec<String> = crate::attachments::linked_names(&text);
    let from = |computer: Option<&str>| json!({ "group": group.name, "lead": b.by, "computer": computer });
    let mut results = vec![];
    for address in &b.to {
        let state = match resolve(app, &group, address) {
            Err(e) => Err(e),
            Ok(Dest::Here(g)) => here(app, &g, &cwd, &text, &linked, &b.attachments, from(None)).map(|_| "delivered"),
            Ok(Dest::Host { entry, client, group: g }) => {
                to_host(&client, &entry, &g, &group, &b.by, &cwd, &text, &linked, &b.attachments)
                    .await
                    .map(|_| "delivered")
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

/// Into a group on this computer: its files copied over under the same names.
fn here(
    app: &App,
    g: &Group,
    own: &Path,
    text: &str,
    linked: &[String],
    files: &[String],
    from: Value,
) -> Result<Message> {
    let dir = crate::attachments::dir(Path::new(&g.cwd));
    std::fs::create_dir_all(&dir)?;
    let src = crate::attachments::dir(own);
    for name in linked {
        let from = src.join(name);
        if from.is_file() {
            std::fs::copy(&from, dir.join(name))?;
        }
    }
    let mut paths = vec![];
    for f in files {
        let name = file_name(f).context("an attachment without a name")?;
        let to = dir.join(&name);
        std::fs::copy(f, &to)?;
        paths.push(to.to_string_lossy().replace('\\', "/"));
    }
    app.relay_in(g.id, from, text, paths)
}

/// Into a group on a host: files uploaded there first under their own names (the host stamps them
/// anew: the links follow).
#[allow(clippy::too_many_arguments)]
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
            let bytes = tokio::fs::read(&path).await.with_context(|| format!("reading {}", path.display()))?;
            let v: Value = c
                .post(url)
                .bearer_auth(&h.token)
                .header("content-type", "application/octet-stream")
                .body(bytes)
                .timeout(Duration::from_secs(120))
                .send()
                .await?
                .error_for_status()?
                .json()
                .await?;
            v["path"].as_str().map(String::from).context("the other computer kept no path")
        }
    };
    let mut text = text.to_string();
    let src = crate::attachments::dir(cwd);
    for name in linked {
        let path = src.join(name);
        if path.is_file() {
            let shown = crate::attachments::display_name(&path);
            let there = upload(path, shown).await?;
            if let Some(new) = file_name(&there) {
                text = text.replace(&format!("attachment:{name}"), &format!("attachment:{new}"));
            }
        }
    }
    let mut paths = vec![];
    for f in files {
        let path = PathBuf::from(f);
        let shown = crate::attachments::display_name(&path);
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
        crate::attachments::check_own(&b.attachments, Path::new(&g.cwd))?;
        app.db().relay_peer(dev.id, &b.from_group, &b.from_lead)?;
        let from = json!({ "group": b.from_group, "lead": b.from_lead, "computer": dev.name });
        app.relay_in(g.id, from, &b.text, b.attachments.clone())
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

/// A message a host holds for this computer (its `relay` event): posted into the group here
/// (files fetched from the host first), then acknowledged. Taken once per id.
pub(super) async fn take(app: Arc<App>, host: HostEntry, client: reqwest::Client, ev: Value) {
    static SEEN: std::sync::Mutex<Option<HashMap<(String, i64), ()>>> = std::sync::Mutex::new(None);
    let Some(id) = ev["id"].as_i64() else { return };
    let key = (host.fingerprint.clone(), id);
    {
        let mut seen = SEEN.lock().unwrap_or_else(|e| e.into_inner());
        let seen = seen.get_or_insert_with(HashMap::new);
        if seen.insert(key.clone(), ()).is_some() {
            return;
        }
    }
    let item = &ev["item"];
    let ack = || {
        client
            .post(format!("https://{}/api/relay/{id}/ack", host.address))
            .bearer_auth(&host.token)
            .timeout(Duration::from_secs(10))
            .send()
    };
    // the group it was for is gone here: taken (and dropped), not offered again and again
    let Ok(g) = app.db().find_group(item["to_group"].as_str().unwrap_or("")) else {
        eprintln!("quattro: a message from {} was for a group that is not here any more", host.name);
        let _ = ack().await;
        return;
    };
    let posted = async {
        let from_group = item["from_group"].as_str().unwrap_or("?");
        let dir = crate::attachments::dir(Path::new(&g.cwd));
        tokio::fs::create_dir_all(&dir).await?;
        let fetch = |name: String| {
            let url =
                format!("https://{}/api/groups/{}/attachments?name={}", host.address, enc(from_group), enc(&name));
            let (client, token, dir) = (client.clone(), host.token.clone(), dir.clone());
            async move {
                let bytes = client.get(url).bearer_auth(token).send().await?.error_for_status()?.bytes().await?;
                let to = dir.join(&name);
                tokio::fs::write(&to, &bytes).await?;
                anyhow::Ok(to.to_string_lossy().replace('\\', "/"))
            }
        };
        let names = |k: &str| -> Vec<String> {
            item[k]
                .as_array()
                .map(|a| a.iter().filter_map(|v| v.as_str().map(String::from)).collect())
                .unwrap_or_default()
        };
        for name in names("links") {
            fetch(name).await?;
        }
        let mut paths = vec![];
        for name in names("attachments") {
            paths.push(fetch(name).await?);
        }
        let from = json!({ "group": from_group, "lead": item["lead"], "computer": host.name });
        app.relay_in(g.id, from, item["text"].as_str().unwrap_or(""), paths)
    }
    .await;
    if let Err(e) = posted {
        eprintln!("quattro: a message from {} could not be posted here: {e:#}", host.name);
        // not acknowledged: the host offers it again on the next connection
        SEEN.lock().unwrap_or_else(|e| e.into_inner()).as_mut().map(|s| s.remove(&key));
        return;
    }
    let _ = ack().await;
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
        let att = crate::attachments::dir(&a_dir);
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

        {
            let db = app.db();
            let got = db.pending(b_lead.id).unwrap();
            assert_eq!(got.len(), 1);
            assert_eq!(got[0].sender, "lead@app");
            assert_eq!(got[0].meta.as_ref().unwrap()["from"]["group"], "app");
            assert!(Path::new(&got[0].attachments[0]).starts_with(crate::attachments::dir(&b_dir)));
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
        std::fs::remove_dir_all(&home).ok();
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
