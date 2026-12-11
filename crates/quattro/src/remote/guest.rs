//! Guest side: pairing with a host by its join code, one live link per paired host (its events,
//! passed on to the app), and the proxy the app reaches a host's API through.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Result, anyhow};
use axum::extract::{Path, Request, State};
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde::Serialize;
use serde_json::{Value, json};
use tokio_util::sync::CancellationToken;

use super::code::Code;
use super::tls;
use super::{HostEntry, PORT, Remote, SERVICE, machine_name};
use crate::app::App;
use crate::auth::refuse;
use crate::model::{Event, now};

#[derive(Default)]
pub struct Runtime {
    hosts: HashMap<i64, Live>,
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
    fn entry(&self, id: i64) -> Option<HostEntry> {
        self.saved().hosts.iter().find(|h| h.id == id).cloned()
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

/// At start: a link to every paired host.
pub fn start_all(app: &Arc<App>) {
    let hosts = app.remote.saved().hosts.clone();
    for h in hosts {
        link(app, &h);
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
            _ = cancel.cancelled() => {}
            r = pair(&app2, id, &code, address) => if let Err(e) = r {
                set(&app2, id, "failed", Some(e), |_| {});
            },
        }
    });
    json!(view)
}

fn with_port(a: &str) -> String {
    let a = a.trim();
    if a.parse::<std::net::SocketAddr>().is_ok() { a.to_string() } else { format!("{a}:{PORT}") }
}

async fn pair(app: &Arc<App>, id: i64, code: &str, address: Option<String>) -> Result<(), &'static str> {
    let code = Code::parse(code).ok_or("code_wrong")?;
    let candidates: Vec<(String, Option<String>)> = match address {
        Some(a) => vec![(a, None)],
        None => nearby(app).await.into_iter().map(|n| (n.address, Some(n.name))).collect(),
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
    let Some((addr, name, fp)) = found else { return Err(if reached { "code_wrong" } else { "unreachable" }) };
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
            Err(Down::Gone) => set(&app, id, "offline", Some("unreachable"), |_| {}),
        }
        if started.elapsed() > Duration::from_secs(60) {
            wait = Duration::from_secs(2);
        }
        // a new address (the router gave it another one), or another port after a handover
        if let Some(n) = nearby(&app).await.into_iter().find(|n| n.fingerprint == h.fingerprint)
            && n.address != h.address
        {
            let _ = app.remote.update(|s| {
                if let Some(x) = s.hosts.iter_mut().find(|x| x.id == id) {
                    x.address = n.address.clone();
                }
            });
            continue;
        }
        tokio::select! {
            _ = cancel.cancelled() => return,
            _ = tokio::time::sleep(wait) => {}
        }
        wait = (wait * 2).min(Duration::from_secs(30));
    }
}

/// The host's event stream, each event passed on as `remote_event`. Ok when cancelled.
async fn events(app: &App, h: &HostEntry, client: &reqwest::Client, cancel: &CancellationToken) -> Result<(), Down> {
    let req = client.get(format!("https://{}/api/events", h.address)).bearer_auth(&h.token).send();
    let mut res = tokio::select! {
        _ = cancel.cancelled() => return Ok(()),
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
            _ = cancel.cancelled() => return Ok(()),
            c = tokio::time::timeout(Duration::from_secs(40), res.chunk()) => c,
        };
        let Ok(Ok(Some(bytes))) = chunk else { return Err(Down::Gone) };
        buf.extend_from_slice(&bytes);
        while let Some(end) = buf.iter().position(|&b| b == b'\n') {
            let line: Vec<u8> = buf.drain(..=end).collect();
            let line = String::from_utf8_lossy(&line);
            if let Some(data) = line.trim_end().strip_prefix("data:")
                && let Ok(event) = serde_json::from_str::<Value>(data.trim_start())
            {
                app.emit(Event::Relayed { host: h.id, event });
            }
        }
    }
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
    // the local token is for this daemon only
    let query: Vec<&str> =
        parts.uri.query().unwrap_or("").split('&').filter(|kv| !kv.is_empty() && !kv.starts_with("token=")).collect();
    let mut url = format!("https://{}/api/{rest}", h.address);
    if !query.is_empty() {
        url = format!("{url}?{}", query.join("&"));
    }
    let Ok(bytes) = axum::body::to_bytes(body, 64 << 20).await else {
        return refuse(StatusCode::PAYLOAD_TOO_LARGE, "too_large", "request too large");
    };
    let mut req = client.request(parts.method, url).bearer_auth(&h.token).timeout(Duration::from_secs(120)).body(bytes);
    if let Some(ct) = parts.headers.get(header::CONTENT_TYPE) {
        req = req.header(header::CONTENT_TYPE, ct.clone());
    }
    let res = match req.send().await {
        Ok(r) => r,
        Err(_) => return refuse(StatusCode::BAD_GATEWAY, "remote_offline", "the other computer cannot be reached"),
    };
    let status = res.status();
    let ct = res.headers().get(header::CONTENT_TYPE).cloned().unwrap_or(HeaderValue::from_static("application/json"));
    match res.bytes().await {
        Ok(b) => (status, [(header::CONTENT_TYPE, ct)], b).into_response(),
        Err(_) => refuse(StatusCode::BAD_GATEWAY, "remote_offline", "the other computer cannot be reached"),
    }
}

// ---------------------------------------------------------------- discovery

#[derive(Serialize)]
pub struct Nearby {
    pub name: String,
    pub address: String,
    #[serde(skip)]
    fingerprint: String,
}

/// Computers on this network with remote control on (mDNS; this one left out), within ~1.5 s.
pub async fn nearby(app: &App) -> Vec<Nearby> {
    let own = app.remote.host_rt().own_fingerprint().map(|f| tls::hex(&f));
    let found = tokio::task::spawn_blocking(|| browse(Duration::from_millis(1500))).await.unwrap_or_default();
    found.into_iter().filter(|n| Some(&n.fingerprint) != own.as_ref()).collect()
}

fn browse(within: Duration) -> Vec<Nearby> {
    let Ok(d) = mdns_sd::ServiceDaemon::new() else { return vec![] };
    let Ok(rx) = d.browse(SERVICE) else { return vec![] };
    let deadline = std::time::Instant::now() + within;
    let mut out: Vec<Nearby> = vec![];
    while let Ok(ev) = rx.recv_deadline(deadline) {
        let mdns_sd::ServiceEvent::ServiceResolved(s) = ev else { continue };
        let fp = s.get_property_val_str("fp").unwrap_or("").to_string();
        if fp.is_empty() || out.iter().any(|n| n.fingerprint == fp) {
            continue;
        }
        let mut ips: Vec<std::net::IpAddr> =
            s.get_addresses().iter().map(|a| a.to_ip_addr()).filter(|ip| super::lan(*ip)).collect();
        ips.sort_by_key(|ip| (!ip.is_ipv4(), ip.is_loopback()));
        let Some(ip) = ips.first() else { continue };
        let address = std::net::SocketAddr::new(*ip, s.get_port()).to_string();
        let name = s.get_property_val_str("name").unwrap_or(&address).to_string();
        out.push(Nearby { name, address, fingerprint: fp });
    }
    let _ = d.shutdown();
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_port() {
        assert_eq!(with_port("192.168.1.5"), "192.168.1.5:47822");
        assert_eq!(with_port(" 192.168.1.5:5000 "), "192.168.1.5:5000");
    }
}
