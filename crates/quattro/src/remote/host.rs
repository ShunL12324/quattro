//! Host side: the LAN listener, the join code and the "allow?" step, the paired devices and what
//! they may do.

use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use anyhow::{Result, bail};
use axum::extract::{Request, State};
use axum::http::{Method, StatusCode, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Extension, Json, Router};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::oneshot;
use tokio_util::sync::CancellationToken;

use super::code::Code;
use super::tls::{self, Identity};
use super::{Device, PORT, Remote, SERVICE, lan, machine_name};
use crate::app::App;
use crate::auth::refuse;
use crate::model::{BOSS, Event, now};

/// How long a join code works, how often a wrong one may be tried, how long the boss has to allow.
const CODE_FOR: Duration = Duration::from_secs(10 * 60);
const CODE_TRIES: u32 = 5;
const DECIDE_FOR: Duration = Duration::from_secs(120);

#[derive(Default)]
pub struct Runtime {
    /// The listener is running: cancelling it closes it and every connection.
    on: Option<On>,
    invite: Option<Invite>,
    requests: Vec<Pending>,
    next_request: i64,
    /// device id -> its open connections (by connection id)
    conns: HashMap<i64, HashMap<u64, CancellationToken>>,
}

struct On {
    cancel: CancellationToken,
    port: u16,
    fingerprint: tls::Fingerprint,
    mdns: Option<mdns_sd::ServiceDaemon>,
}

struct Invite {
    code: Code,
    until: Instant,
    until_at: String,
    tries: u32,
}

struct Pending {
    id: i64,
    name: String,
    os: String,
    address: String,
    at: String,
    decide: Option<oneshot::Sender<bool>>,
}

/// One TLS connection from the LAN (a request extension on the host's remote router).
#[derive(Clone)]
pub struct Conn {
    id: u64,
    addr: SocketAddr,
    token: CancellationToken,
}

impl Runtime {
    /// This computer's certificate while it lets others in.
    pub fn own_fingerprint(&self) -> Option<tls::Fingerprint> {
        self.on.as_ref().map(|o| o.fingerprint)
    }
}

impl Remote {
    fn device_online(&self, id: i64) -> bool {
        self.host_rt().conns.get(&id).is_some_and(|c| c.values().any(|t| !t.is_cancelled()))
    }
}

// ---------------------------------------------------------------- status (local API, events)

/// `GET /api/remote/host`.
pub fn status(app: &App) -> Value {
    let r = &app.remote;
    let devices: Vec<Value> = r
        .saved()
        .devices
        .iter()
        .map(|d| {
            json!({ "id": d.id, "name": d.name, "os": d.os, "paired_at": d.paired_at,
                    "last_seen": d.last_seen, "online": r.device_online(d.id) })
        })
        .collect();
    let rt = r.host_rt();
    let port = rt.on.as_ref().map(|o| o.port);
    let invite = rt
        .invite
        .as_ref()
        .filter(|i| i.until > Instant::now())
        .map(|i| json!({ "code": i.code.to_string(), "expires_at": i.until_at }));
    let requests: Vec<Value> = rt
        .requests
        .iter()
        .map(|p| json!({ "id": p.id, "name": p.name, "os": p.os, "address": p.address, "at": p.at }))
        .collect();
    let addresses: Vec<String> =
        port.map(|p| lan_addresses().iter().map(|ip| format!("{ip}:{p}")).collect()).unwrap_or_default();
    json!({
        "enabled": rt.on.is_some(),
        "port": port,
        "addresses": addresses,
        "name": machine_name(),
        "invite": invite,
        "requests": requests,
        "devices": devices,
    })
}

fn changed(app: &App) {
    app.emit(Event::RemoteHost { host: status(app) });
}

/// This computer's IPv4 addresses on the home network.
fn lan_addresses() -> Vec<IpAddr> {
    let mut out: Vec<IpAddr> = if_addrs::get_if_addrs()
        .unwrap_or_default()
        .into_iter()
        .map(|i| i.ip())
        .filter(|ip| ip.is_ipv4() && lan(*ip) && !ip.is_loopback())
        .collect();
    out.sort_by_key(|ip| (super::guest::rank(*ip), *ip));
    out.dedup();
    out
}

// ---------------------------------------------------------------- on / off

/// Turns remote control on (kept across restarts).
pub async fn start(app: &Arc<App>) -> Result<()> {
    if app.remote.host_rt().on.is_some() {
        return Ok(());
    }
    let identity = Identity::load_or_create(&app.remote.dir)?;
    let acceptor = tokio_rustls::TlsAcceptor::from(identity.server_config()?);
    let listener = bind().await?;
    let port = listener.local_addr()?.port();
    let cancel = CancellationToken::new();
    let mdns = advertise(port, &identity.fingerprint);
    {
        let mut rt = app.remote.host_rt();
        if rt.on.is_some() {
            return Ok(()); // started meanwhile
        }
        rt.on = Some(On { cancel: cancel.clone(), port, fingerprint: identity.fingerprint, mdns });
    }
    app.remote.update(|s| s.enabled = true)?;
    tokio::spawn(serve(app.clone(), listener, acceptor, cancel));
    changed(app);
    Ok(())
}

/// The usual port; while a daemon handing over still holds it, wait a little, then any port (the
/// announcement tells guests where).
async fn bind() -> Result<tokio::net::TcpListener> {
    for _ in 0..20 {
        if let Ok(l) = tokio::net::TcpListener::bind(("0.0.0.0", PORT)).await {
            return Ok(l);
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    Ok(tokio::net::TcpListener::bind(("0.0.0.0", 0)).await?)
}

/// Turns it off: the listener and every connection close, the announcement stops, a pending code
/// and requests are dropped. Paired devices stay paired.
pub fn stop(app: &App) -> Result<()> {
    let on = {
        let mut rt = app.remote.host_rt();
        rt.invite = None;
        rt.requests.clear(); // their waiting pair requests get "denied"
        rt.on.take()
    };
    if let Some(on) = on {
        on.cancel.cancel();
        if let Some(d) = on.mdns {
            let _ = d.shutdown();
        }
    }
    app.remote.update(|s| s.enabled = false)?;
    changed(app);
    Ok(())
}

fn advertise(port: u16, fp: &tls::Fingerprint) -> Option<mdns_sd::ServiceDaemon> {
    let name = machine_name();
    let host: String = name.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect();
    let props = [("name", name), ("fp", &tls::hex(fp)), ("v", env!("CARGO_PKG_VERSION"))];
    let d = mdns_sd::ServiceDaemon::new().ok()?;
    let info = mdns_sd::ServiceInfo::new(SERVICE, name, &format!("{host}.local."), "", port, &props[..])
        .ok()?
        .enable_addr_auto();
    d.register(info).ok()?;
    Some(d)
}

// ---------------------------------------------------------------- the listener

async fn serve(
    app: Arc<App>,
    listener: tokio::net::TcpListener,
    acceptor: tokio_rustls::TlsAcceptor,
    cancel: CancellationToken,
) {
    static IDS: AtomicU64 = AtomicU64::new(1);
    let router = router(app.clone());
    loop {
        let (tcp, addr) = tokio::select! {
            _ = cancel.cancelled() => return,
            r = listener.accept() => match r {
                Ok(v) => v,
                Err(_) => {
                    tokio::time::sleep(Duration::from_millis(100)).await;
                    continue;
                }
            },
        };
        if !lan(addr.ip()) {
            continue; // not from the home network: closed without a word
        }
        let conn = Conn { id: IDS.fetch_add(1, Ordering::Relaxed), addr, token: cancel.child_token() };
        let (app, acceptor, router) = (app.clone(), acceptor.clone(), router.clone());
        tokio::spawn(async move {
            let Ok(Ok(tls)) = tokio::time::timeout(Duration::from_secs(10), acceptor.accept(tcp)).await else {
                return;
            };
            let svc = hyper_util::service::TowerToHyperService::new(router.layer(Extension(conn.clone())));
            let http =
                hyper::server::conn::http1::Builder::new().serve_connection(hyper_util::rt::TokioIo::new(tls), svc);
            tokio::select! {
                _ = http => {}
                _ = conn.token.cancelled() => {}
            }
            conn.token.cancel();
            let device = {
                let mut rt = app.remote.host_rt();
                let found = rt.conns.iter_mut().find_map(|(d, c)| c.remove(&conn.id).map(|_| *d));
                rt.conns.retain(|_, c| !c.is_empty());
                found
            };
            if let Some(d) = device {
                let _ = app.remote.update(|s| {
                    if let Some(x) = s.devices.iter_mut().find(|x| x.id == d) {
                        x.last_seen = Some(now());
                    }
                });
                changed(&app);
            }
        });
    }
}

/// What a device reaches: the daemon's API behind the device check, plus pairing.
fn router(app: Arc<App>) -> Router {
    crate::api::routes()
        .layer(axum::middleware::from_fn_with_state(app.clone(), require_device))
        .route("/remote/hello", get(hello))
        .route("/remote/pair", post(pair))
        .with_state(app)
}

async fn hello() -> Json<Value> {
    Json(json!({ "name": machine_name(), "os": super::os(), "version": env!("CARGO_PKG_VERSION") }))
}

// ---------------------------------------------------------------- pairing

/// `POST /api/remote/host/invite`: a new join code (the previous one stops working).
pub fn invite(app: &App) -> Result<Value> {
    {
        let mut rt = app.remote.host_rt();
        let Some(on) = &rt.on else { bail!("remote control is off") };
        let code = Code::new(&on.fingerprint)?;
        let until_at = (chrono::Local::now() + CODE_FOR).to_rfc3339_opts(chrono::SecondsFormat::Millis, false);
        rt.invite = Some(Invite { code, until: Instant::now() + CODE_FOR, until_at, tries: 0 });
    }
    changed(app);
    let s = status(app);
    Ok(s["invite"].clone())
}

#[derive(Deserialize)]
struct PairReq {
    code: String,
    name: String,
    os: String,
}

/// A guest that passed the code check: the code is used up, the boss is asked, and on "allow" the
/// guest gets its device token.
async fn pair(State(app): State<Arc<App>>, Extension(conn): Extension<Conn>, Json(b): Json<PairReq>) -> Response {
    let (id, decided) = {
        let mut rt = app.remote.host_rt();
        let Some(inv) = rt.invite.as_mut().filter(|i| i.until > Instant::now()) else {
            return refuse(StatusCode::GONE, "code_expired", "the join code has expired; show a new one");
        };
        if Code::parse(&b.code).map(|c| c.secret) != Some(inv.code.secret) {
            inv.tries += 1;
            if inv.tries >= CODE_TRIES {
                rt.invite = None;
            }
            return refuse(StatusCode::FORBIDDEN, "code_wrong", "wrong join code");
        }
        rt.invite = None;
        rt.next_request += 1;
        let (tx, rx) = oneshot::channel();
        let id = rt.next_request;
        let name: String = b.name.chars().take(64).collect();
        let os: String = b.os.chars().take(16).collect();
        rt.requests.push(Pending { id, name, os, address: conn.addr.ip().to_string(), at: now(), decide: Some(tx) });
        (id, rx)
    };
    changed(&app);
    let decision = tokio::time::timeout(DECIDE_FOR, decided).await;
    let pending = {
        let mut rt = app.remote.host_rt();
        let i = rt.requests.iter().position(|p| p.id == id);
        i.map(|i| rt.requests.remove(i))
    };
    changed(&app);
    match (decision, pending) {
        (Ok(Ok(true)), Some(p)) => match add_device(&app, &p) {
            Ok((device_id, token)) => {
                Json(json!({ "device_id": device_id, "token": token, "name": machine_name() })).into_response()
            }
            Err(e) => refuse(StatusCode::INTERNAL_SERVER_ERROR, "error", &format!("{e:#}")),
        },
        (Err(_), _) => refuse(StatusCode::REQUEST_TIMEOUT, "code_expired", "nobody allowed it in time"),
        _ => refuse(StatusCode::FORBIDDEN, "denied", "the other computer said no"),
    }
}

fn add_device(app: &App, p: &Pending) -> Result<(i64, String)> {
    let token = super::random_token()?;
    let id = app.remote.update(|s| {
        let id = Remote::new_id(s);
        s.devices.push(Device {
            id,
            name: p.name.clone(),
            os: p.os.clone(),
            token_hash: super::hash(&token),
            paired_at: now(),
            last_seen: None,
        });
        id
    })?;
    changed(app);
    Ok((id, token))
}

/// `POST /api/remote/host/requests/{id}/allow|deny`.
pub fn decide(app: &App, id: i64, allow: bool) -> Result<()> {
    let mut rt = app.remote.host_rt();
    let Some(p) = rt.requests.iter_mut().find(|p| p.id == id) else { bail!("no such request (it may have expired)") };
    if let Some(tx) = p.decide.take() {
        let _ = tx.send(allow);
    }
    Ok(())
}

/// `DELETE /api/remote/host/devices/{id}`: its token stops working and its connections close now.
pub fn revoke(app: &App, id: i64) -> Result<()> {
    let found = app.remote.update(|s| {
        let n = s.devices.len();
        s.devices.retain(|d| d.id != id);
        n != s.devices.len()
    })?;
    if !found {
        bail!("no such device");
    }
    if let Some(conns) = app.remote.host_rt().conns.remove(&id) {
        conns.values().for_each(CancellationToken::cancel);
    }
    changed(app);
    Ok(())
}

// ---------------------------------------------------------------- what a device may do

/// Every request from a device: its token, then the things only the host's owner does.
async fn require_device(
    State(app): State<Arc<App>>,
    Extension(conn): Extension<Conn>,
    req: Request,
    next: Next,
) -> Response {
    let token = req
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .unwrap_or("");
    let hashed = super::hash(token);
    let Some(device) = app.remote.saved().devices.iter().find(|d| d.token_hash == hashed).map(|d| d.id) else {
        return refuse(StatusCode::UNAUTHORIZED, "unauthorized", "this computer is not paired (or was removed)");
    };
    let first = {
        let mut rt = app.remote.host_rt();
        let conns = rt.conns.entry(device).or_default();
        let first = conns.is_empty();
        conns.insert(conn.id, conn.token.clone());
        first
    };
    if first {
        changed(&app);
    }
    let req = match body_checked(req).await {
        Ok(req) => req,
        Err(resp) => return resp,
    };
    next.run(req).await
}

/// Refuses what a device may not do; a JSON body is read to check who it claims to be.
async fn body_checked(req: Request) -> Result<Request, Response> {
    let (parts, body) = req.into_parts();
    let query = parts.uri.query().unwrap_or("");
    let by_other = query.split('&').filter_map(|kv| kv.split_once('=')).any(|(k, v)| k == "by" && v != BOSS);
    if forbidden(&parts.method, parts.uri.path()) || by_other {
        return Err(no());
    }
    let json = parts
        .headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.starts_with("application/json"));
    if !json {
        return Ok(Request::from_parts(parts, body));
    }
    let Ok(bytes) = axum::body::to_bytes(body, 2 << 20).await else {
        return Err(refuse(StatusCode::PAYLOAD_TOO_LARGE, "too_large", "request too large"));
    };
    if let Ok(Value::Object(m)) = serde_json::from_slice::<Value>(&bytes) {
        let not_boss = |k: &str| m.get(k).is_some_and(|v| !v.is_null() && v != BOSS);
        if not_boss("sender") || not_boss("by") || m.contains_key("im_channel") {
            return Err(no());
        }
    }
    Ok(Request::from_parts(parts, axum::body::Body::from(bytes)))
}

fn no() -> Response {
    refuse(StatusCode::FORBIDDEN, "remote_forbidden", "only on the computer itself")
}

/// What stays with the host's owner: deleting a group, IM, handing over, hooks, remote control
/// itself (and reaching further computers through it), marking a member's messages read.
pub fn forbidden(method: &Method, path: &str) -> bool {
    let p: Vec<&str> = path.trim_end_matches('/').split('/').skip(1).collect();
    match p.as_slice() {
        ["api", "im", ..] | ["api", "handover"] | ["api", "hooks", ..] | ["api", "remote", ..] | ["api", "r", ..] => {
            true
        }
        ["api", "groups", _] => method == Method::DELETE,
        ["api", "groups", _, "read"] => true,
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_devices_may_not_do() {
        let (get, post, del, patch) = (Method::GET, Method::POST, Method::DELETE, Method::PATCH);
        for (m, p) in [
            (&del, "/api/groups/3"),
            (&get, "/api/im"),
            (&post, "/api/im/wechat/login"),
            (&post, "/api/handover"),
            (&post, "/api/hooks/claude"),
            (&get, "/api/remote/host"),
            (&post, "/api/remote/hosts"),
            (&get, "/api/r/1/groups"),
            (&post, "/api/groups/3/read"),
        ] {
            assert!(forbidden(m, p), "{m} {p}");
        }
        for (m, p) in [
            (&get, "/api/groups"),
            (&get, "/api/groups/3"),
            (&patch, "/api/groups/3"),
            (&post, "/api/groups/3/messages"),
            (&patch, "/api/groups/3/cards/7"),
            (&del, "/api/groups/3/members/kai"),
            (&get, "/api/events"),
            (&get, "/api/runs/4/log"),
        ] {
            assert!(!forbidden(m, p), "{m} {p}");
        }
    }
}
