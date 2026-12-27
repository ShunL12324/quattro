//! Guest side: pairing with a host by its join code, one live link per paired host (its events,
//! passed on to the app), and the proxy the app reaches a host's API through.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Result, anyhow};
use axum::extract::{Path, Request, State};
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde::Serialize;
use serde_json::{Value, json};
use tokio_util::sync::CancellationToken;

use super::code::Code;
use super::tls;
use super::{DEFAULT_PORT, HostEntry, Remote, SERVICE, machine_name};
use crate::app::App;
use crate::daemon::auth::refuse;
use crate::model::{Event, now};

pub(crate) const EVENT_LINE_LIMIT: usize = 16 << 20;

#[derive(Default)]
pub struct Runtime {
    hosts: HashMap<i64, Live>,
    pub(super) receiving: std::collections::HashSet<String>,
}

/// A host as the app sees it (`GET /api/remote/hosts`).
#[derive(Serialize, Clone)]
struct View {
    id: i64,
    name: String,
    address: String,
    /// connecting · waiting_approval · online · offline · failed
    state: &'static str,
    since: String,
    /// not_found · code_wrong · code_expired · denied · revoked · unreachable
    error: Option<&'static str>,
}

struct Live {
    view: View,
    cancel: CancellationToken,
    client: Option<reqwest::Client>,
}

impl Remote {
    pub(super) fn entry(&self, id: i64) -> Option<HostEntry> {
        self.saved().hosts.iter().find(|h| h.id == id).cloned()
    }
}

/// Every paired host: its entry, a client that talks only to it, and whether it is online now.
pub(super) fn links(app: &App) -> Vec<(HostEntry, Option<reqwest::Client>, bool)> {
    let hosts = app.remote.saved().hosts.clone();
    let rt = app.remote.guest_rt();
    hosts
        .into_iter()
        .map(|h| {
            let live = rt.hosts.get(&h.id);
            let client = live.and_then(|l| l.client.clone());
            let online = live.is_some_and(|l| l.view.state == "online");
            (h, client, online)
        })
        .collect()
}

/// A paired host's API as other parts of this daemon use it (crate::im::remote): paths are under
/// its `/api`, requests go with this computer's device token over the pinned connection.
#[derive(Clone)]
pub struct HostApi {
    pub id: i64,
    pub name: String,
    entry: HostEntry,
    client: reqwest::Client,
}

/// Every paired host: (id, name, its API while it is online).
pub fn hosts(app: &App) -> Vec<(i64, String, Option<HostApi>)> {
    let mut out: Vec<_> = links(app)
        .into_iter()
        .map(|(h, client, online)| {
            let api = client.filter(|_| online).map(|client| HostApi {
                id: h.id,
                name: h.name.clone(),
                entry: h.clone(),
                client,
            });
            (h.id, h.name, api)
        })
        .collect();
    out.sort_by_key(|(id, ..)| *id);
    out
}

/// The host answered and refused (a 4xx): asking again gets the same answer.
#[derive(Debug)]
pub struct Refused(pub String);

impl std::fmt::Display for Refused {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for Refused {}

/// Marks a delivery as being taken now: false when it already is (the same item again, from a
/// reconnect, while the first is still on its way).
pub fn taking(app: &App, receipt: &str) -> bool {
    app.remote.guest_rt().receiving.insert(receipt.to_string())
}

pub fn taken(app: &App, receipt: &str) {
    app.remote.guest_rt().receiving.remove(receipt);
}

impl HostApi {
    fn url(&self, path: &str) -> String {
        format!("https://{}/api{path}", self.entry.address)
    }

    async fn answer(res: reqwest::Response) -> Result<reqwest::Response> {
        if res.status().is_success() {
            return Ok(res);
        }
        let status = res.status();
        let v: Value = res.json().await.unwrap_or_default();
        let msg = v["error"].as_str().map_or_else(|| status.to_string(), String::from);
        if status.is_client_error() {
            return Err(Refused(msg).into());
        }
        Err(anyhow!(msg))
    }

    pub async fn get<T: serde::de::DeserializeOwned>(&self, path: &str) -> Result<T> {
        let req = self.client.get(self.url(path)).bearer_auth(&self.entry.token).timeout(Duration::from_secs(15));
        Ok(Self::answer(req.send().await?).await?.json().await?)
    }

    pub async fn post(&self, path: &str, body: &Value) -> Result<Value> {
        let req =
            self.client.post(self.url(path)).bearer_auth(&self.entry.token).json(body).timeout(Duration::from_secs(30));
        Ok(Self::answer(req.send().await?).await?.json().await?)
    }

    /// A file into a group's attachments there: the path it got.
    pub async fn upload(&self, group: i64, name: &str, bytes: Vec<u8>) -> Result<String> {
        let q: String = form_urlencoded::byte_serialize(name.as_bytes()).collect();
        let req = self
            .client
            .post(self.url(&format!("/groups/{group}/attachments?name={q}")))
            .bearer_auth(&self.entry.token)
            .header(header::CONTENT_TYPE, "application/octet-stream")
            .body(bytes)
            .timeout(Duration::from_secs(150));
        let v: Value = Self::answer(req.send().await?).await?.json().await?;
        v["path"].as_str().map(String::from).ok_or_else(|| anyhow!("the other computer kept no path"))
    }

    /// A file's bytes (`path` with its query); `None` when it is larger than `max`.
    pub async fn bytes(&self, path: &str, max: u64) -> Result<Option<Vec<u8>>> {
        let req = self.client.get(self.url(path)).bearer_auth(&self.entry.token).timeout(Duration::from_secs(150));
        let res = Self::answer(req.send().await?).await?;
        if res.content_length().is_some_and(|l| l > max) {
            return Ok(None);
        }
        let bytes = res.bytes().await?;
        Ok((bytes.len() as u64 <= max).then(|| bytes.to_vec()))
    }

    /// Tells the host a message it held for this computer was taken (crate::remote::relay).
    pub async fn ack(&self, id: i64) -> Result<()> {
        self.post(&format!("/relay/{id}/ack"), &json!({})).await.map(|_| ())
    }

    /// Identifies a delivery from this host across restarts.
    pub fn receipt(&self, what: &str) -> String {
        format!("{}:{what}", self.entry.fingerprint)
    }
}

pub fn list(app: &App) -> Value {
    let mut v: Vec<View> = app.remote.guest_rt().hosts.values().map(|l| l.view.clone()).collect();
    v.sort_by_key(|h| h.id);
    json!(v)
}

fn changed(app: &App) {
    app.emit(Event::RemoteHosts { hosts: list(app) });
}

/// Changes how a host is shown; `since` moves when the state does.
fn set(app: &App, id: i64, state: &'static str, error: Option<&'static str>, f: impl FnOnce(&mut View)) {
    {
        let mut rt = app.remote.guest_rt();
        let Some(l) = rt.hosts.get_mut(&id) else { return };
        if l.view.state != state {
            l.view.since = now();
        }
        l.view.state = state;
        l.view.error = error;
        f(&mut l.view);
    }
    changed(app);
}

/// At start: a link to every paired host not already linked.
pub fn start_all(app: &Arc<App>) {
    let hosts = app.remote.saved().hosts.clone();
    for h in hosts {
        if !app.remote.guest_rt().hosts.contains_key(&h.id) {
            link(app, &h);
        }
    }
}

fn link(app: &Arc<App>, h: &HostEntry) {
    let cancel = CancellationToken::new();
    let client = tls::unhex(&h.fingerprint).and_then(|fp| tls::pinned_client(fp).ok());
    let view = View {
        id: h.id,
        name: h.name.clone(),
        address: h.address.clone(),
        state: "offline",
        since: now(),
        error: None,
    };
    if let Some(old) = app.remote.guest_rt().hosts.insert(h.id, Live { view, cancel: cancel.clone(), client }) {
        old.cancel.cancel();
    }
    changed(app);
    tokio::spawn(run(app.clone(), h.id, cancel));
}

// ---------------------------------------------------------------- pairing

/// `POST /api/remote/hosts {code, address?}`: starts pairing; progress comes as events.
pub fn add(app: &Arc<App>, code: &str, address: Option<&str>) -> Value {
    let id = {
        let mut s = app.remote.saved();
        Remote::new_id(&mut s)
    };
    let view = View {
        id,
        name: String::new(),
        address: address.map(with_port).unwrap_or_default(),
        state: "connecting",
        since: now(),
        error: None,
    };
    let cancel = CancellationToken::new();
    app.remote.guest_rt().hosts.insert(id, Live { view: view.clone(), cancel: cancel.clone(), client: None });
    changed(app);
    let (app2, code, address) = (app.clone(), code.to_string(), address.map(with_port));
    tokio::spawn(async move {
        tokio::select! {
            () = cancel.cancelled() => {}
            r = pair(&app2, id, &code, address) => if let Err(e) = r {
                set(&app2, id, "failed", Some(e), |_| {});
            },
        }
    });
    json!(view)
}

fn with_port(a: &str) -> String {
    let a = a.trim();
    if a.parse::<std::net::SocketAddr>().is_ok() {
        return a.to_string();
    }
    if let Ok(ip) = a.parse::<std::net::Ipv6Addr>() {
        return std::net::SocketAddr::new(std::net::IpAddr::V6(ip), DEFAULT_PORT).to_string();
    }
    if let Some((host, port)) = a.rsplit_once(':')
        && !host.is_empty()
        && !host.contains(':')
        && !port.is_empty()
        && port.bytes().all(|b| b.is_ascii_digit())
        && port.parse::<u16>().is_ok()
    {
        return a.to_string();
    }
    format!("{a}:{DEFAULT_PORT}")
}

async fn pair(app: &Arc<App>, id: i64, code: &str, address: Option<String>) -> Result<(), &'static str> {
    let code = Code::parse(code).ok_or("code_wrong")?;
    let typed = address.clone();
    let candidates: Vec<(String, Option<String>)> = match address {
        Some(a) => vec![(a, None)],
        None => nearby(app)
            .await
            .into_iter()
            .flat_map(|n| n.addresses.into_iter().map(move |a| (a, Some(n.name.clone()))))
            .collect(),
    };
    if candidates.is_empty() {
        return Err("not_found");
    }
    // the host is the one whose certificate the code was made for
    let mut reached = false;
    let mut found = None;
    for (addr, name) in candidates {
        if let Ok(fp) = tls::peer_fingerprint(&addr).await {
            reached = true;
            if code.matches(&fp) {
                found = Some((addr, name, fp));
                break;
            }
        }
    }
    let Some((addr, name, fp)) = found else {
        return Err(match (reached, typed) {
            (true, _) => "code_wrong",
            (false, Some(a)) => unreachable_why(&a),
            (false, None) => "unreachable",
        });
    };
    let client = tls::pinned_client(fp).map_err(|_| "unreachable")?;
    let base = format!("https://{addr}");
    let name = match name {
        Some(n) => n,
        None => async { client.get(format!("{base}/remote/hello")).send().await?.json::<Value>().await }
            .await
            .ok()
            .and_then(|v| v["name"].as_str().map(String::from))
            .unwrap_or_else(|| addr.clone()),
    };
    set(app, id, "waiting_approval", None, |v| {
        v.name = name.clone();
        v.address = addr.clone();
    });
    let body = json!({ "code": code.to_string(), "name": machine_name(), "os": super::os() });
    let res = client
        .post(format!("{base}/remote/pair"))
        .json(&body)
        .timeout(Duration::from_secs(150))
        .send()
        .await
        .map_err(|_| "unreachable")?;
    let ok = res.status().is_success();
    let v: Value = res.json().await.map_err(|_| "unreachable")?;
    if !ok {
        return Err(match v["code"].as_str() {
            Some("code_wrong") => "code_wrong",
            Some("denied") => "denied",
            _ => "code_expired",
        });
    }
    let token = v["token"].as_str().ok_or("unreachable")?.to_string();
    let name = v["name"].as_str().map(String::from).unwrap_or(name);
    let entry = HostEntry { id, name, address: addr, fingerprint: tls::hex(&fp), token };
    // paired again with the same computer: the new pairing replaces the old one
    let replaced: Vec<i64> = app
        .remote
        .update(|s| {
            let old: Vec<i64> = s.hosts.iter().filter(|h| h.fingerprint == entry.fingerprint).map(|h| h.id).collect();
            s.hosts.retain(|h| h.fingerprint != entry.fingerprint);
            s.hosts.push(entry.clone());
            old
        })
        .map_err(|_| "unreachable")?;
    for old in replaced {
        if let Some(l) = app.remote.guest_rt().hosts.remove(&old) {
            l.cancel.cancel();
        }
    }
    link(app, &entry);
    Ok(())
}

/// `DELETE /api/remote/hosts/{id}`: forgets the host (its token too).
pub fn forget(app: &App, id: i64) -> Result<()> {
    app.remote.update(|s| s.hosts.retain(|h| h.id != id))?;
    let live = app.remote.guest_rt().hosts.remove(&id);
    let Some(l) = live else { return Err(anyhow!("no such computer")) };
    l.cancel.cancel();
    changed(app);
    Ok(())
}

// ---------------------------------------------------------------- the link

enum Down {
    /// Not reachable now (asleep, off, another network, remote control turned off).
    Gone,
    /// The host no longer knows this computer.
    Revoked,
}

/// Keeps the host's events coming while it can be reached; waits and retries while it cannot.
async fn run(app: Arc<App>, id: i64, cancel: CancellationToken) {
    let mut wait = Duration::from_secs(2);
    // the last look on the network for where the host went (not more often than every 5 minutes)
    let mut looked: Option<tokio::time::Instant> = None;
    loop {
        let Some(h) = app.remote.entry(id) else { return };
        let client = app.remote.guest_rt().hosts.get(&id).and_then(|l| l.client.clone());
        let Some(client) = client else {
            set(&app, id, "failed", Some("unreachable"), |_| {});
            return;
        };
        let started = tokio::time::Instant::now();
        match events(&app, &h, &client, &cancel).await {
            Ok(()) => return,
            Err(Down::Revoked) => {
                set(&app, id, "failed", Some("revoked"), |_| {});
                return;
            }
            Err(Down::Gone) => {
                let was_online = app.remote.guest_rt().hosts.get(&id).is_some_and(|l| l.view.state == "online");
                set(&app, id, "offline", Some(unreachable_why(&h.address)), |_| {});
                if was_online {
                    // the link just broke: ask again at once (the host may have removed this
                    // computer, or be restarting), then back off as usual
                    wait = Duration::from_secs(2);
                    tokio::select! {
                        () = cancel.cancelled() => return,
                        () = tokio::time::sleep(Duration::from_millis(300)) => continue,
                    }
                }
            }
        }
        if started.elapsed() > Duration::from_secs(60) {
            wait = Duration::from_secs(2);
        }
        // a new address (the router gave it another one), or another port after a handover
        let look = looked.is_none_or(|t| t.elapsed() >= Duration::from_secs(300));
        if look {
            looked = Some(tokio::time::Instant::now());
        }
        if look
            && let Some(n) = nearby(&app).await.into_iter().find(|n| n.fingerprint == h.fingerprint)
            && let Some(address) = alternative_address(&n.addresses, &h.address, &h.fingerprint).await
        {
            let _ = app.remote.update(|s| {
                if let Some(x) = s.hosts.iter_mut().find(|x| x.id == id) {
                    x.address = address;
                }
            });
            continue;
        }
        tokio::select! {
            () = cancel.cancelled() => return,
            () = tokio::time::sleep(wait) => {}
        }
        wait = (wait * 2).min(Duration::from_secs(30));
    }
}

/// The host's event stream, each event passed on as `remote_event`. Ok when cancelled.
async fn events(
    app: &Arc<App>,
    h: &HostEntry,
    client: &reqwest::Client,
    cancel: &CancellationToken,
) -> Result<(), Down> {
    let req =
        client.get(format!("https://{}/api/events?relay_refs=1&threads=1", h.address)).bearer_auth(&h.token).send();
    let mut res = tokio::select! {
        () = cancel.cancelled() => return Ok(()),
        r = tokio::time::timeout(Duration::from_secs(8), req) => match r {
            Ok(Ok(res)) => res,
            _ => return Err(Down::Gone),
        },
    };
    if res.status() == StatusCode::UNAUTHORIZED {
        return Err(Down::Revoked);
    }
    if !res.status().is_success() {
        return Err(Down::Gone);
    }
    set(app, h.id, "online", None, |v| {
        v.name = h.name.clone();
        v.address = h.address.clone();
    });
    let mut buf: Vec<u8> = Vec::new();
    loop {
        // the host sends a keep-alive every 15 s: silence for longer means the link is gone
        let chunk = tokio::select! {
            () = cancel.cancelled() => return Ok(()),
            c = tokio::time::timeout(Duration::from_secs(40), res.chunk()) => c,
        };
        let Ok(Ok(Some(bytes))) = chunk else { return Err(Down::Gone) };
        // Check each wire line independently, including its envelope and JSON escaping.
        for part in bytes.split_inclusive(|b| *b == b'\n') {
            if buf.len() + part.len() > EVENT_LINE_LIMIT {
                return Err(Down::Gone);
            }
            buf.extend_from_slice(part);
            if !part.ends_with(b"\n") {
                continue;
            }
            let line = std::mem::take(&mut buf);
            let line = String::from_utf8_lossy(&line);
            if let Some(data) = line.trim_end().strip_prefix("data:")
                && let Ok(event) = serde_json::from_str::<Value>(data.trim_start())
            {
                if event["kind"] == "relay" && event["item"]["kind"] == "im" {
                    // a push for the boss on this computer's IM channel (crate::im::remote)
                    let api = HostApi { id: h.id, name: h.name.clone(), entry: h.clone(), client: client.clone() };
                    crate::im::remote::relayed(app.clone(), api, event);
                } else if event["kind"] == "relay" {
                    // a message from a group there for a group here (crate::remote::relay)
                    super::relay::receive(app.clone(), h.clone(), client.clone(), event, cancel.clone());
                } else {
                    app.emit(Event::Relayed { host: h.id, event });
                }
            }
        }
    }
}

/// Why a computer cannot be reached: `other_network` when its address is on none of this
/// computer's networks (probably another Wi-Fi or router; a routed home network may still reach
/// it, so it is a hint), else `unreachable`.
fn unreachable_why(address: &str) -> &'static str {
    let local = address.parse::<std::net::SocketAddr>().map(|a| on_local_network(a.ip(), &local_v4()));
    if local == Ok(false) { "other_network" } else { "unreachable" }
}

/// This computer's IPv4 networks: (address, netmask).
fn local_v4() -> Vec<(std::net::Ipv4Addr, std::net::Ipv4Addr)> {
    if_addrs::get_if_addrs()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|i| match i.addr {
            if_addrs::IfAddr::V4(a) => Some((a.ip, a.netmask)),
            _ => None,
        })
        .collect()
}

fn on_local_network(ip: std::net::IpAddr, nets: &[(std::net::Ipv4Addr, std::net::Ipv4Addr)]) -> bool {
    let std::net::IpAddr::V4(v4) = ip else { return true };
    v4.is_loopback() || nets.iter().any(|(a, m)| u32::from(*a) & u32::from(*m) == u32::from(v4) & u32::from(*m))
}

// ---------------------------------------------------------------- the proxy

/// `ANY /api/r/{host}/{*rest}` → the host's `/api/{rest}` with this computer's device token.
pub async fn proxy(State(app): State<Arc<App>>, Path((id, rest)): Path<(i64, String)>, req: Request) -> Response {
    let (Some(h), Some(client)) =
        (app.remote.entry(id), app.remote.guest_rt().hosts.get(&id).and_then(|l| l.client.clone()))
    else {
        return refuse(StatusCode::NOT_FOUND, "not_found", "no such computer");
    };
    let (parts, body) = req.into_parts();
    let url = proxy_url(&h.address, &rest, parts.uri.query());
    let make_req = || proxy_request(&client, &parts.method, &url, &h.token, &parts.headers);
    let group_post = rest
        .strip_prefix("groups/")
        .and_then(|s| s.split_once('/'))
        .filter(|_| parts.method == axum::http::Method::POST)
        .map(|(_, tail)| tail);
    let forwarded = if matches!(group_post, Some("attachments" | "library/doc")) {
        forward_upload(make_req(), parts.headers.get(header::CONTENT_LENGTH), body, group_post == Some("library/doc"))
            .await
    } else {
        forward_buffered(make_req, body, group_post == Some("messages")).await
    };
    match forwarded {
        Ok(res) => proxy_response(&app, id, res),
        Err(resp) => resp,
    }
}

fn proxy_url(address: &str, rest: &str, query: Option<&str>) -> String {
    // the local token is for this daemon only
    let params: Vec<&str> =
        query.unwrap_or("").split('&').filter(|kv| !kv.is_empty() && !kv.starts_with("token=")).collect();
    let url = format!("https://{address}/api/{rest}");
    if params.is_empty() { url } else { format!("{url}?{}", params.join("&")) }
}

fn proxy_request(
    client: &reqwest::Client,
    method: &axum::http::Method,
    url: &str,
    token: &str,
    headers: &axum::http::HeaderMap,
) -> reqwest::RequestBuilder {
    let mut req = client.request(method.clone(), url).bearer_auth(token);
    // (a range: a video or audio element seeking in a file on the other computer)
    for name in [header::CONTENT_TYPE, header::RANGE] {
        if let Some(v) = headers.get(&name) {
            req = req.header(name, v);
        }
    }
    req
}

/// The host turns away connections over its quotas without a word: it may be busy.
fn offline_response() -> Response {
    refuse(
        StatusCode::BAD_GATEWAY,
        "remote_offline",
        "the other computer cannot be reached right now (it may be off, or busy); try again in a moment",
    )
}

/// Uploads may run longer than the ordinary header timeout. Backpressure from the host reaches the
/// webview, and a consumed stream cannot be replayed.
async fn forward_upload(
    mut req: reqwest::RequestBuilder,
    content_length: Option<&axum::http::HeaderValue>,
    body: axum::body::Body,
    library: bool,
) -> Result<reqwest::Response, Response> {
    use axum::body::HttpBody;
    use futures_util::StreamExt;
    use std::sync::atomic::{AtomicBool, Ordering};

    let too_large = || crate::api::ApiError::from(crate::library::too_large()).into_response();
    if library && body.size_hint().lower() > crate::library::MAX_WRITE {
        crate::files::uploads::discard_rejected_body(body.into_data_stream()).await;
        return Err(too_large());
    }
    let exceeded = Arc::new(AtomicBool::new(false));
    let stream = futures_util::stream::try_unfold(
        (body.into_data_stream(), 0u64, exceeded.clone()),
        move |(mut incoming, size, exceeded)| async move {
            let Some(chunk) = incoming.next().await.transpose()? else { return Ok(None) };
            let size = size + chunk.len() as u64;
            if library && size > crate::library::MAX_WRITE {
                crate::files::uploads::discard_rejected_body(incoming).await;
                exceeded.store(true, Ordering::Relaxed);
                return Err(axum::Error::new(crate::library::too_large()));
            }
            Ok(Some((chunk, (incoming, size, exceeded))))
        },
    );
    req = req.body(reqwest::Body::wrap_stream(stream));
    if let Some(len) = content_length {
        req = req.header(header::CONTENT_LENGTH, len);
    }
    let res = req.send().await;
    if exceeded.load(Ordering::Relaxed) {
        return Err(too_large());
    }
    res.map_err(|_| offline_response())
}

async fn forward_buffered(
    make_req: impl Fn() -> reqwest::RequestBuilder,
    body: axum::body::Body,
    message: bool,
) -> Result<reqwest::Response, Response> {
    let limit = if message { crate::api::MESSAGE_LIMIT } else { 64 << 20 };
    let Ok(bytes) = axum::body::to_bytes(body, limit).await else {
        if message {
            return Err(crate::api::message_too_large());
        }
        return Err(refuse(StatusCode::PAYLOAD_TOO_LARGE, "too_large", "request too large"));
    };
    // The host may turn away a burst of connections before a request was sent.
    let mut tries = 0;
    loop {
        match tokio::time::timeout(Duration::from_secs(120), make_req().body(bytes.clone()).send()).await {
            Ok(Ok(r)) => return Ok(r),
            Ok(Err(e)) if e.is_connect() && tries < 4 => {
                tries += 1;
                tokio::time::sleep(Duration::from_millis(100 << tries)).await;
            }
            _ => return Err(offline_response()),
        }
    }
}

fn proxy_response(app: &App, id: i64, res: reqwest::Response) -> Response {
    let status = res.status();
    if status == StatusCode::UNAUTHORIZED {
        // the host removed this computer (a 401 here would read as the local token being wrong)
        set(app, id, "failed", Some("revoked"), |_| {});
        return refuse(StatusCode::FORBIDDEN, "revoked", "the other computer removed this one; pair again");
    }
    let ct = res.headers().get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or("");
    let mut resp = status.into_response();
    crate::files::served::safe_headers(resp.headers_mut(), ct);
    if let Some(len) = res.content_length() {
        resp.headers_mut().insert(header::CONTENT_LENGTH, len.into());
    }
    for name in [header::ACCEPT_RANGES, header::CONTENT_RANGE] {
        if let Some(v) = res.headers().get(&name) {
            resp.headers_mut().insert(name, v.clone());
        }
    }
    *resp.body_mut() = axum::body::Body::from_stream(res.bytes_stream());
    resp
}

// ---------------------------------------------------------------- discovery

#[derive(Serialize)]
pub struct Nearby {
    pub name: String,
    /// The address most likely to work (`addresses[0]`).
    pub address: String,
    #[serde(skip)]
    addresses: Vec<String>,
    #[serde(skip)]
    fingerprint: String,
}

/// Computers on this network with remote control on (mDNS; this one left out), within ~1.5 s.
pub async fn nearby(app: &App) -> Vec<Nearby> {
    let own = app.remote.host_rt().own_fingerprint().map(|f| tls::hex(&f));
    let found = tokio::task::spawn_blocking(|| browse(Duration::from_millis(1500))).await.unwrap_or_default();
    found.into_iter().filter(|n| Some(&n.fingerprint) != own.as_ref()).collect()
}

/// The first advertised address other than `current` that shows the certificate `fp` (hex).
async fn alternative_address(addresses: &[String], current: &str, fp: &str) -> Option<String> {
    for a in addresses.iter().filter(|a| a.as_str() != current) {
        if tls::peer_fingerprint(a).await.is_ok_and(|f| tls::hex(&f) == fp) {
            return Some(a.clone());
        }
    }
    None
}

/// A computer announcing remote control: its certificate (hex), name, port and addresses.
pub(super) struct Found {
    pub fingerprint: String,
    pub name: String,
    pub port: u16,
    pub ips: Vec<std::net::IpAddr>,
}

fn browse(within: Duration) -> Vec<Nearby> {
    // macOS: through the system's Bonjour (crate::remote::bonjour says why)
    #[cfg(target_os = "macos")]
    let found = super::bonjour::browse(SERVICE.trim_end_matches(".local."), within);
    // Windows: through the system's DNS Client, so this process binds no LAN socket (and Windows
    // Firewall does not ask about every quattro.exe that looks for computers: crate::remote::windns)
    #[cfg(windows)]
    let found = super::windns::browse(SERVICE, within);
    #[cfg(not(any(target_os = "macos", windows)))]
    let found = browse_mdns(within);
    found
        .into_iter()
        .filter_map(|Found { fingerprint, name, port, mut ips }| {
            ips.retain(|ip| rank(*ip).is_some());
            ips.sort_by_key(|ip| rank(*ip));
            ips.dedup();
            let addresses: Vec<String> =
                ips.iter().map(|ip| std::net::SocketAddr::new(*ip, port).to_string()).collect();
            let address = addresses.first()?.clone();
            let name = if name.is_empty() { address.clone() } else { name };
            Some(Nearby { name, address, addresses, fingerprint })
        })
        .collect()
}

#[cfg(not(any(target_os = "macos", windows)))]
fn browse_mdns(within: Duration) -> Vec<Found> {
    let Ok(d) = mdns_sd::ServiceDaemon::new() else { return vec![] };
    let Ok(rx) = d.browse(SERVICE) else { return vec![] };
    let deadline = std::time::Instant::now() + within;
    // a computer is resolved more than once as its addresses come in
    let mut seen: Vec<Found> = vec![];
    while let Ok(ev) = rx.recv_deadline(deadline) {
        let mdns_sd::ServiceEvent::ServiceResolved(s) = ev else { continue };
        let Some(fp) = s.get_property_val_str("fp").filter(|f| !f.is_empty()) else { continue };
        let ips = s.get_addresses().iter().map(|a| a.to_ip_addr());
        match seen.iter_mut().find(|x| x.fingerprint == fp) {
            Some(x) => x.ips.extend(ips),
            None => seen.push(Found {
                fingerprint: fp.to_string(),
                name: s.get_property_val_str("name").unwrap_or("").to_string(),
                port: s.get_port(),
                ips: ips.collect(),
            }),
        }
    }
    let _ = d.shutdown();
    seen
}

/// Which addresses to try first: a home router's (192.168/16), then other private IPv4, then
/// IPv6 unique-local. `None`: not usable (public, loopback, IPv6 link-local without its scope).
pub(super) fn rank(ip: std::net::IpAddr) -> Option<u8> {
    use std::net::IpAddr;
    match ip {
        IpAddr::V4(v4) if v4.octets()[..2] == [192, 168] => Some(0),
        IpAddr::V4(v4) if v4.is_private() => Some(1),
        IpAddr::V4(v4) if v4.is_link_local() => Some(2),
        IpAddr::V6(v6) if v6.is_unique_local() => Some(3),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn address_order() {
        let r = |s: &str| rank(s.parse().unwrap());
        assert!(r("192.168.0.101") < r("172.19.0.1"));
        assert!(r("10.0.0.2") < r("fd00::1"));
        assert_eq!(r("fe80::1"), None);
        assert_eq!(r("127.0.0.1"), None);
        assert_eq!(r("8.8.8.8"), None);
    }

    #[test]
    fn another_network() {
        let nets = [("192.168.0.101".parse().unwrap(), "255.255.255.0".parse().unwrap())];
        let on = |s: &str| on_local_network(s.parse().unwrap(), &nets);
        assert!(on("192.168.0.7"));
        assert!(on("127.0.0.1"));
        assert!(on("fe80::1"));
        assert!(!on("192.168.18.119"));
        assert!(!on("192.168.1.5"));
    }

    #[test]
    fn default_port() {
        assert_eq!(with_port("192.168.1.5"), "192.168.1.5:47822");
        assert_eq!(with_port(" 192.168.1.5:5000 "), "192.168.1.5:5000");
        assert_eq!(with_port("studio.local"), "studio.local:47822");
        assert_eq!(with_port("studio.local:5000"), "studio.local:5000");
        assert_eq!(with_port(" studio.local:5000 "), "studio.local:5000");
        assert_eq!(with_port("fd00::1"), "[fd00::1]:47822");
        assert_eq!(with_port("::1"), "[::1]:47822");
        assert_eq!(with_port("[fd00::1]"), "[fd00::1]:47822");
        assert_eq!(with_port("[fd00::1]:5000"), "[fd00::1]:5000");
    }

    #[tokio::test]
    async fn probes_other_advertised_addresses_even_when_current_is_still_listed() {
        let dir = tempfile::tempdir().unwrap();
        let identity = tls::Identity::load_or_create(dir.path()).unwrap();
        let fp = tls::hex(&identity.fingerprint);
        let acceptor = tokio_rustls::TlsAcceptor::from(identity.server_config().unwrap());
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let live_addr = listener.local_addr().unwrap().to_string();
        let server = tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                let acceptor = acceptor.clone();
                tokio::spawn(async move {
                    let _ = acceptor.accept(stream).await;
                });
            }
        });

        let dead_listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let dead_addr = dead_listener.local_addr().unwrap().to_string();
        drop(dead_listener);

        let advertised = vec![dead_addr.clone(), live_addr.clone()];
        assert_eq!(alternative_address(&advertised, &dead_addr, &fp).await, Some(live_addr.clone()));
        // A different certificate is rejected.
        assert_eq!(alternative_address(&advertised, &dead_addr, &"00".repeat(32)).await, None);
        // The already-failing current address is not probed again when it is the only one.
        assert_eq!(alternative_address(std::slice::from_ref(&live_addr), &live_addr, &fp).await, None);

        server.abort();
    }
}
