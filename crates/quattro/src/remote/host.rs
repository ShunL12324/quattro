//! Host side: the LAN listener, the join code and the "allow?" step, the paired devices and what
//! they may do.

use std::collections::{HashMap, HashSet};
use std::net::{IpAddr, SocketAddr};
use std::sync::Arc;
use std::sync::PoisonError;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use anyhow::{Result, bail};
use axum::extract::{MatchedPath, Request, State};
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
use super::{Device, Remote, SERVICE, lan, machine_name, port};
use crate::app::App;
use crate::daemon::auth::refuse;
use crate::model::{BOSS, Event, now};

/// How long a join code works, how often a wrong one may be tried, how long the boss has to allow.
const CODE_FOR: Duration = Duration::from_secs(10 * 60);
const CODE_TRIES: u32 = 5;
const CODE_TRIES_ALL: u32 = 30;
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
    /// device ids already removed whose relay DB cleanup failed and can be retried
    pending_forget: HashSet<i64>,
}

struct On {
    cancel: CancellationToken,
    port: u16,
    fingerprint: tls::Fingerprint,
    announced: Option<Announced>,
}

struct Invite {
    code: Code,
    until: Instant,
    until_at: String,
    /// wrong tries per address, and in all (a wrong guess from one machine does not end the code
    /// for the others)
    tries: HashMap<IpAddr, u32>,
    total: u32,
}

struct Pending {
    id: i64,
    name: String,
    os: String,
    address: String,
    at: String,
    decide: Option<oneshot::Sender<bool>>,
}

/// The paired computer a request comes from (a request extension once its token is checked).
#[derive(Clone)]
pub struct FromDevice {
    pub id: i64,
    pub name: String,
}

/// One TLS connection from the LAN (a request extension on the host's remote router).
#[derive(Clone)]
pub struct Conn {
    id: u64,
    addr: SocketAddr,
    token: CancellationToken,
    /// Its place among the connections not (yet) known as a paired device's; given back on the
    /// first request with a device token.
    unauth: Arc<std::sync::Mutex<Option<(tokio::sync::OwnedSemaphorePermit, IpSlot)>>>,
}

impl Conn {
    fn known(&self) {
        self.unauth.lock().unwrap_or_else(PoisonError::into_inner).take();
    }

    fn unknown(&self) -> bool {
        self.unauth.lock().unwrap_or_else(PoisonError::into_inner).is_some()
    }
}

impl Runtime {
    /// This computer's certificate while it lets others in.
    pub fn own_fingerprint(&self) -> Option<tls::Fingerprint> {
        self.on.as_ref().map(|o| o.fingerprint)
    }
}

impl Remote {
    pub(super) fn device_online(&self, id: i64) -> bool {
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
        port.map(|p| reachable().iter().map(|ip| format!("{ip}:{p}")).collect()).unwrap_or_default();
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

/// Where guests reach this host: its home-network addresses, or 127.0.0.1 for a daemon that
/// hosts on this computer only (super::lan_hosting).
fn reachable() -> Vec<IpAddr> {
    if super::lan_hosting() { lan_addresses() } else { vec![IpAddr::from([127, 0, 0, 1])] }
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
    let _one = app.remote.toggle.lock().await;
    start_locked(app).await
}

/// At daemon start: on again when it was on (and still is once it is this one's turn: an "off"
/// that came first wins).
pub async fn resume(app: &Arc<App>) -> Result<()> {
    let _one = app.remote.toggle.lock().await;
    if !app.remote.saved().enabled {
        return Ok(());
    }
    start_locked(app).await
}

async fn start_locked(app: &Arc<App>) -> Result<()> {
    if app.remote.host_rt().on.is_some() {
        return Ok(());
    }
    if app.remote.ensure_loaded()? {
        super::guest::start_all(app);
    }
    let identity = Identity::load_or_create(&app.remote.dir)?;
    let acceptor = tokio_rustls::TlsAcceptor::from(identity.server_config()?);
    let listener = bind().await?;
    let port = listener.local_addr()?.port();
    app.remote.update(|s| s.enabled = true)?;
    let cancel = CancellationToken::new();
    let announced = super::lan_hosting().then(|| announce(port, &identity.fingerprint)).flatten();
    app.remote.host_rt().on = Some(On { cancel: cancel.clone(), port, fingerprint: identity.fingerprint, announced });
    tokio::spawn(serve(app.clone(), listener, acceptor, cancel));
    changed(app);
    Ok(())
}

/// The usual port; while a daemon handing over still holds it, wait a little, then any port (the
/// announcement tells guests where).
async fn bind() -> Result<tokio::net::TcpListener> {
    let ip = if super::lan_hosting() { "0.0.0.0" } else { "127.0.0.1" };
    for _ in 0..20 {
        if let Ok(l) = tokio::net::TcpListener::bind((ip, port())).await {
            return Ok(l);
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    Ok(tokio::net::TcpListener::bind((ip, 0)).await?)
}

/// Turns it off: the listener and every connection close, the announcement stops, a pending code
/// and requests are dropped. Paired devices stay paired.
pub async fn stop(app: &Arc<App>) -> Result<()> {
    let _one = app.remote.toggle.lock().await;
    if app.remote.ensure_loaded()? {
        super::guest::start_all(app);
    }
    let on = {
        let mut rt = app.remote.host_rt();
        rt.invite = None;
        rt.requests.clear(); // their waiting pair requests get "denied"
        rt.on.take()
    };
    if let Some(on) = on {
        on.cancel.cancel();
        if let Some(a) = on.announced {
            a.end();
        }
    }
    app.remote.update(|s| s.enabled = false)?;
    changed(app);
    Ok(())
}

/// This computer announced on the network (`_quattro._tcp`, TXT name · fp · v) while on.
enum Announced {
    /// macOS: through the system's Bonjour (crate::remote::bonjour says why)
    #[cfg(target_os = "macos")]
    Bonjour(super::bonjour::Registration),
    #[cfg(not(target_os = "macos"))]
    Mdns(mdns_sd::ServiceDaemon),
}

impl Announced {
    fn end(self) {
        match self {
            #[cfg(target_os = "macos")]
            Self::Bonjour(r) => drop(r),
            #[cfg(not(target_os = "macos"))]
            Self::Mdns(d) => {
                let _ = d.shutdown();
            }
        }
    }
}

fn announce(port: u16, fp: &tls::Fingerprint) -> Option<Announced> {
    let name = machine_name();
    let fp = tls::hex(fp);
    let props = [("name", name), ("fp", fp.as_str()), ("v", env!("CARGO_PKG_VERSION"))];
    #[cfg(target_os = "macos")]
    {
        let regtype = SERVICE.trim_end_matches(".local.");
        match super::bonjour::register(name, regtype, port, &props) {
            Ok(r) => Some(Announced::Bonjour(r)),
            Err(e) => {
                eprintln!("quattro: remote control is not announced on the network: {e:#}");
                None
            }
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let host: String = name.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect();
        let d = mdns_sd::ServiceDaemon::new().ok()?;
        let info = mdns_sd::ServiceInfo::new(SERVICE, name, &format!("{host}.local."), "", port, &props[..])
            .ok()?
            .enable_addr_auto();
        d.register(info).ok()?;
        Some(Announced::Mdns(d))
    }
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
    // connections from the LAN at once: in all, and from one address
    let slots = Arc::new(tokio::sync::Semaphore::new(MAX_CONNS));
    let unauth_slots = Arc::new(tokio::sync::Semaphore::new(MAX_UNKNOWN));
    let unauth_per_ip: Arc<std::sync::Mutex<HashMap<IpAddr, usize>>> = Arc::default();
    let per_ip: Arc<std::sync::Mutex<HashMap<IpAddr, usize>>> = Arc::default();
    loop {
        let (tcp, addr) = tokio::select! {
            () = cancel.cancelled() => return,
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
        let Ok(slot) = slots.clone().try_acquire_owned() else { continue };
        let Some(unknown_ip) = IpSlot::take(&unauth_per_ip, addr.ip(), MAX_UNKNOWN_PER_IP) else { continue };
        let Ok(unauth) = unauth_slots.clone().try_acquire_owned() else { continue };
        let ip_slot = IpSlot::take(&per_ip, addr.ip(), MAX_CONNS_PER_IP);
        let Some(ip_slot) = ip_slot else { continue };
        let conn = Conn {
            id: IDS.fetch_add(1, Ordering::Relaxed),
            addr,
            token: cancel.child_token(),
            unauth: Arc::new(std::sync::Mutex::new(Some((unauth, unknown_ip)))),
        };
        // a connection that never shows a device token does not stay (pairing included)
        let watch = conn.clone();
        tokio::spawn(async move {
            tokio::select! {
                () = watch.token.cancelled() => {}
                () = tokio::time::sleep(UNKNOWN_FOR) => if watch.unknown() {
                    watch.token.cancel();
                },
            }
        });
        let (app, acceptor, router) = (app.clone(), acceptor.clone(), router.clone());
        tokio::spawn(async move {
            let _held = (slot, ip_slot);
            let Ok(Ok(tls)) = tokio::time::timeout(Duration::from_secs(10), acceptor.accept(tcp)).await else {
                return;
            };
            let svc = hyper_util::service::TowerToHyperService::new(router.layer(Extension(conn.clone())));
            let http = hyper::server::conn::http1::Builder::new()
                .timer(hyper_util::rt::TokioTimer::new())
                .header_read_timeout(Duration::from_secs(10))
                .serve_connection(hyper_util::rt::TokioIo::new(tls), svc);
            tokio::select! {
                _ = http => {}
                () = conn.token.cancelled() => {}
            }
            conn.token.cancel();
            conn.known(); // its place is free again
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

/// Connections served at once, in all and from one address.
const MAX_CONNS: usize = 64;
const MAX_CONNS_PER_IP: usize = 16;
/// Connections without a device token yet (pairing, strangers): few, and short-lived.
const MAX_UNKNOWN: usize = 8;
const MAX_UNKNOWN_PER_IP: usize = 2;
const UNKNOWN_FOR: Duration = Duration::from_secs(150);
/// A request body arrives within this.
const BODY_FOR: Duration = Duration::from_secs(30);

/// A place among the connections of one address, given back when dropped.
struct IpSlot(Arc<std::sync::Mutex<HashMap<IpAddr, usize>>>, IpAddr);

impl IpSlot {
    fn take(map: &Arc<std::sync::Mutex<HashMap<IpAddr, usize>>>, ip: IpAddr, cap: usize) -> Option<Self> {
        let mut m = map.lock().unwrap_or_else(PoisonError::into_inner);
        let n = m.entry(ip).or_default();
        if *n >= cap {
            return None;
        }
        *n += 1;
        Some(Self(map.clone(), ip))
    }
}

impl Drop for IpSlot {
    fn drop(&mut self) {
        let mut m = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(n) = m.get_mut(&self.1) {
            *n -= 1;
            if *n == 0 {
                m.remove(&self.1);
            }
        }
    }
}

/// What a device reaches: the daemon's API behind the device check, plus pairing.
fn router(app: Arc<App>) -> Router {
    crate::api::routes(&app)
        .layer(axum::middleware::from_fn_with_state(app.clone(), require_device))
        .route("/remote/hello", get(hello))
        .route("/remote/pair", post(pair))
        .with_state(app)
}

async fn hello() -> Response {
    closing(
        Json(json!({ "name": machine_name(), "os": super::os(), "version": env!("CARGO_PKG_VERSION") }))
            .into_response(),
    )
}

/// The connection ends with this answer (one that showed no device token does not stay open).
fn closing(mut r: Response) -> Response {
    r.headers_mut().insert(header::CONNECTION, axum::http::HeaderValue::from_static("close"));
    r
}

// ---------------------------------------------------------------- pairing

/// `POST /api/remote/host/invite`: a new join code (the previous one stops working).
pub fn invite(app: &App) -> Result<Value> {
    {
        let mut rt = app.remote.host_rt();
        let Some(on) = &rt.on else { bail!("remote control is off") };
        let code = Code::new(&on.fingerprint)?;
        let until_at = (chrono::Local::now() + CODE_FOR).to_rfc3339_opts(chrono::SecondsFormat::Millis, false);
        rt.invite = Some(Invite { code, until: Instant::now() + CODE_FOR, until_at, tries: HashMap::new(), total: 0 });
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
async fn pair(State(app): State<Arc<App>>, Extension(conn): Extension<Conn>, body: axum::body::Body) -> Response {
    closing(pair_inner(&app, &conn, body).await)
}

async fn pair_inner(app: &Arc<App>, conn: &Conn, body: axum::body::Body) -> Response {
    let Ok(Ok(bytes)) = tokio::time::timeout(Duration::from_secs(10), axum::body::to_bytes(body, 4096)).await else {
        return refuse(StatusCode::PAYLOAD_TOO_LARGE, "too_large", "request too large or too slow");
    };
    let Ok(b) = serde_json::from_slice::<PairReq>(&bytes) else {
        return refuse(StatusCode::BAD_REQUEST, "bad_request", "code, name and os");
    };
    let app = app.clone();
    let (id, decided) = {
        let mut rt = app.remote.host_rt();
        let Some(inv) = rt.invite.as_mut().filter(|i| i.until > Instant::now()) else {
            return refuse(StatusCode::GONE, "code_expired", "the join code has expired; show a new one");
        };
        let tries = inv.tries.entry(conn.addr.ip()).or_default();
        if *tries >= CODE_TRIES {
            return refuse(StatusCode::FORBIDDEN, "code_wrong", "too many wrong codes from this computer");
        }
        if Code::parse(&b.code).map(|c| c.secret) != Some(inv.code.secret) {
            *tries += 1;
            inv.total += 1;
            if inv.total >= CODE_TRIES_ALL {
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
    let found = app
        .remote
        .update_if(|s| {
            let n = s.devices.len();
            s.devices.retain(|d| d.id != id);
            (n != s.devices.len()).then_some(())
        })?
        .is_some();
    let (retry, conns) = {
        let mut rt = app.remote.host_rt();
        let conns = rt.conns.remove(&id);
        let retry = rt.pending_forget.contains(&id);
        if found {
            rt.pending_forget.insert(id);
        }
        (retry, conns)
    };
    if let Some(conns) = conns {
        conns.values().for_each(CancellationToken::cancel);
    }
    if found {
        changed(app);
    } else if !retry {
        bail!("no such device");
    }
    app.db().relay_forget(id)?;
    app.remote.host_rt().pending_forget.remove(&id);
    Ok(())
}

/// Checks a device token and registers the connection under one `saved` -> `host_rt` lock
/// sequence so `revoke` cannot miss a connection that is just opening.
fn admit_device(remote: &Remote, hashed: &str, conn: &Conn) -> Option<(i64, String, bool)> {
    let saved = remote.saved();
    let d = saved.devices.iter().find(|d| d.token_hash == hashed)?;
    let mut rt = remote.host_rt();
    if conn.token.is_cancelled() {
        return None;
    }
    let conns = rt.conns.entry(d.id).or_default();
    let first = conns.is_empty();
    conns.insert(conn.id, conn.token.clone());
    Some((d.id, d.name.clone(), first))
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
    let unauth =
        || closing(refuse(StatusCode::UNAUTHORIZED, "unauthorized", "this computer is not paired (or was removed)"));
    let Some((device, name, first)) = admit_device(&app.remote, &hashed, &conn) else {
        return unauth();
    };
    conn.known();
    if first {
        changed(&app);
    }
    let mut req = req;
    req.extensions_mut().insert(FromDevice { id: device, name });
    let req = match as_boss(req).await {
        Ok(req) => req,
        Err(resp) => return resp,
    };
    if conn.token.is_cancelled() {
        return unauth();
    }
    next.run(req).await
}

/// What a paired computer may do: (method, route) of the daemon's API. Everything else is refused,
/// including what is added to the API later, until it is put here.
const ALLOWED: &[(&str, &str)] = &[
    ("GET", "/api/health"),
    ("GET", "/api/events"),
    ("GET", "/api/engines"),
    ("GET", "/api/quota"),
    ("GET", "/api/engines/{engine}/models"),
    ("GET", "/api/groups"),
    ("GET", "/api/groups/{g}"),
    ("PATCH", "/api/groups/{g}"),
    ("GET", "/api/groups/{g}/threads"),
    ("POST", "/api/groups/{g}/threads"),
    ("GET", "/api/groups/{g}/office"),
    ("POST", "/api/groups/{g}/closed"),
    ("PATCH", "/api/groups/{g}/work"),
    ("POST", "/api/groups/{g}/messages/{id}/move"),
    ("DELETE", "/api/groups/{g}/messages/{id}/move"),
    ("DELETE", "/api/groups/{g}/messages/{id}/where"),
    ("GET", "/api/groups/{g}/messages"),
    ("POST", "/api/groups/{g}/messages"),
    ("GET", "/api/groups/{g}/attachments"),
    ("POST", "/api/groups/{g}/attachments"),
    ("GET", "/api/groups/{g}/asks"),
    ("GET", "/api/groups/{g}/changes"),
    ("GET", "/api/groups/{g}/diff"),
    ("GET", "/api/groups/{g}/graph"),
    ("GET", "/api/groups/{g}/tree"),
    ("GET", "/api/groups/{g}/file"),
    ("GET", "/api/groups/{g}/leftovers"),
    ("POST", "/api/groups/{g}/leftovers"),
    ("POST", "/api/groups/{g}/leftovers/{id}/{action}"),
    ("GET", "/api/groups/{g}/library"),
    ("GET", "/api/groups/{g}/library/doc"),
    ("POST", "/api/groups/{g}/library/doc"),
    ("DELETE", "/api/groups/{g}/library/doc"),
    ("POST", "/api/groups/{g}/library/batch"),
    ("GET", "/api/groups/{g}/library/versions"),
    ("POST", "/api/groups/{g}/library/restore"),
    ("GET", "/api/groups/{g}/library/search"),
    ("GET", "/api/groups/{g}/members"),
    ("POST", "/api/groups/{g}/members"),
    ("GET", "/api/groups/{g}/former"),
    ("GET", "/api/groups/{g}/names"),
    ("POST", "/api/groups/{g}/former/{id}/rejoin"),
    ("GET", "/api/groups/{g}/members/{name}"),
    ("PATCH", "/api/groups/{g}/members/{name}"),
    ("DELETE", "/api/groups/{g}/members/{name}"),
    ("POST", "/api/groups/{g}/members/{name}/{action}"),
    ("POST", "/api/groups/{g}/reload"),
    ("GET", "/api/groups/{g}/cards"),
    ("POST", "/api/groups/{g}/cards"),
    ("GET", "/api/groups/{g}/cards/{id}"),
    ("PATCH", "/api/groups/{g}/cards/{id}"),
    ("GET", "/api/groups/{g}/runs"),
    ("GET", "/api/groups/{g}/guide/{topic}"),
    ("GET", "/api/runs/{id}"),
    ("GET", "/api/runs/{id}/log"),
    // members' wake-ups: seen and cancelled (setting one runs a command here: members only)
    ("GET", "/api/wakeups"),
    ("GET", "/api/groups/{g}/wakeups"),
    ("DELETE", "/api/groups/{g}/wakeups/{id}"),
    // a guest group's lead writes to a group here; a held message for the guest is taken
    ("POST", "/api/groups/{g}/relay"),
    ("GET", "/api/relay/{id}"),
    ("POST", "/api/relay/{id}/ack"),
];

/// What a group edit from a paired computer may change (not its folder, not its IM channel).
/// (`thread_tasks`: a switch of older versions, let through so that they get no error; ignored)
const GROUP_FIELDS: &[&str] = &["name", "chain_budget", "title", "thread_tasks"];

pub fn allowed(method: &Method, route: &str) -> bool {
    ALLOWED.iter().any(|(m, r)| *m == method.as_str() && *r == route)
}

/// Lets through only what a paired computer may do, as the boss whatever it says: `sender` and
/// `by` (body or query) become `boss`, an IM push and a model-list refresh are dropped.
async fn as_boss(req: Request) -> Result<Request, Response> {
    let route = req.extensions().get::<MatchedPath>().map(|m| m.as_str().to_string());
    let Some(route) = route.filter(|r| allowed(req.method(), r)) else { return Err(no()) };
    let (mut parts, body) = req.into_parts();
    if let Some(q) = parts.uri.query() {
        let mut by = false;
        let pairs: Vec<(String, String)> = form_urlencoded::parse(q.as_bytes())
            .filter(|(k, _)| {
                by |= k == "by";
                !matches!(k.as_ref(), "by" | "refresh" | "token")
            })
            .map(|(k, v)| (k.into_owned(), v.into_owned()))
            .collect();
        let mut q = form_urlencoded::Serializer::new(String::new());
        q.extend_pairs(&pairs);
        if by {
            q.append_pair("by", BOSS);
        }
        let q = q.finish();
        let path = parts.uri.path();
        let uri = if q.is_empty() { path.to_string() } else { format!("{path}?{q}") };
        parts.uri = uri.parse().map_err(|_| no())?;
    }
    // an upload is the file itself; any other body is JSON, read whatever its declared type
    if route == "/api/groups/{g}/attachments" || route == "/api/groups/{g}/library/doc" {
        return Ok(Request::from_parts(parts, body));
    }
    let bytes = match tokio::time::timeout(BODY_FOR, axum::body::to_bytes(body, crate::api::MESSAGE_LIMIT)).await {
        Ok(Ok(bytes)) => bytes,
        Ok(Err(_)) if route == "/api/groups/{g}/messages" => return Err(crate::api::message_too_large()),
        Ok(Err(_)) => return Err(refuse(StatusCode::PAYLOAD_TOO_LARGE, "too_large", "request too large")),
        Err(_) => return Err(refuse(StatusCode::REQUEST_TIMEOUT, "timeout", "request timed out")),
    };
    let bytes = match serde_json::from_slice::<Value>(&bytes) {
        Ok(Value::Object(mut m)) => {
            if route == "/api/groups/{g}" && m.keys().any(|k| !GROUP_FIELDS.contains(&k.as_str())) {
                return Err(no());
            }
            for k in ["sender", "by"] {
                if m.contains_key(k) {
                    m.insert(k.into(), BOSS.into());
                }
            }
            m.remove("im");
            axum::body::Bytes::from(serde_json::to_vec(&m).map_err(|_| no())?)
        }
        // nothing, or a JSON object: serde would fill a request from an array by field order
        // (`[null, "C:\\"]` as a group edit), and anything else is no request of the app
        _ if bytes.iter().all(u8::is_ascii_whitespace) => bytes,
        _ => return Err(no()),
    };
    Ok(Request::from_parts(parts, axum::body::Body::from(bytes)))
}

fn no() -> Response {
    refuse(StatusCode::FORBIDDEN, "remote_forbidden", "only on the computer itself")
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// A host and a guest paired over a real TLS link (each with a group `g` and its lead), and
    /// the guest's local API at `base`.
    pub(crate) struct Pair {
        pub(crate) host: Arc<App>,
        pub(crate) guest: Arc<App>,
        pub(crate) base: String,
        cancel: CancellationToken,
    }

    impl Drop for Pair {
        fn drop(&mut self) {
            self.cancel.cancel();
        }
    }

    // Drop the runtime (all listeners, SSE tasks, and their SQLite handles) before
    // removing the test directory. Windows refuses to delete an open database.
    pub(crate) fn with_pair<F: Future<Output = ()>>(test: impl FnOnce(Pair) -> F) {
        let home = tempfile::tempdir().unwrap();
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        rt.block_on(async { test(paired(home.path()).await).await });
        drop(rt);
        home.close().unwrap();
    }

    async fn paired(home: &std::path::Path) -> Pair {
        use super::super::{HostEntry, guest};
        use crate::app::Config;
        use crate::store::Store;

        let make = |name: &str| {
            let root = home.join(name);
            std::fs::create_dir_all(&root).unwrap();
            let cfg =
                Config { home: root.clone(), port: 0, max_running: 1, bin: Default::default(), token: "local".into() };
            let app = App::new(cfg, Store::open(&root.join("db")).unwrap());
            let g = app.db().create_group("g", root.to_str().unwrap()).unwrap();
            app.db()
                .create_member(
                    g.id,
                    "lead",
                    true,
                    &crate::store::MemberConfig { engine: Some("claude".into()), ..Default::default() },
                )
                .unwrap();
            app
        };
        let (host, guest) = (make("host"), make("guest"));
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let id = Identity::load_or_create(&home.join("remote")).unwrap();
        host.remote.saved().devices.push(Device {
            id: 1,
            name: "guest".into(),
            os: "test".into(),
            token_hash: super::super::hash("paired"),
            paired_at: now(),
            last_seen: None,
        });
        guest.remote.saved().hosts.push(HostEntry {
            id: 1,
            name: "host".into(),
            address: listener.local_addr().unwrap().to_string(),
            fingerprint: tls::hex(&id.fingerprint),
            token: "paired".into(),
        });
        let cancel = CancellationToken::new();
        tokio::spawn(serve(host.clone(), listener, id.server_config().unwrap().into(), cancel.clone()));
        guest::start_all(&guest);
        let local = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let base = format!("http://{}/api", local.local_addr().unwrap());
        let app = crate::api::router(guest.clone());
        tokio::spawn(async move { axum::serve(local, app).await });
        tokio::time::timeout(Duration::from_secs(15), async {
            while !guest::links(&guest).iter().any(|(_, _, online)| *online) {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        Pair { host, guest, base, cancel }
    }

    #[test]
    fn large_upload_streams_through_paired_proxy() {
        with_pair(async |pair| {
            use tokio::io::AsyncReadExt;
            let url = format!("{}/r/1/groups/g/attachments?name=large.mp4", pair.base);

            // Exceed both the old 2 MiB handler limit and the old 64 MiB proxy limit.
            const CHUNK: usize = 1 << 20;
            let stream = futures_util::stream::iter((0..65u8).map(|i| Ok::<_, std::io::Error>(vec![i; CHUNK])));
            let response = reqwest::Client::new()
                .post(url)
                .bearer_auth("local")
                .body(reqwest::Body::wrap_stream(stream))
                .send()
                .await
                .unwrap();
            let status = response.status();
            let saved = response.text().await.unwrap();
            assert_eq!(status, StatusCode::OK, "{saved}");
            let saved: Value = serde_json::from_str(&saved).unwrap();
            assert_eq!(saved["size"], 65 * CHUNK);
            let mut file = tokio::fs::File::open(saved["path"].as_str().unwrap()).await.unwrap();
            let mut chunk = vec![0; CHUNK];
            for i in 0..65 {
                file.read_exact(&mut chunk).await.unwrap();
                assert!(chunk.iter().all(|b| *b == i));
            }
            assert_eq!(file.read(&mut chunk).await.unwrap(), 0);
        });
    }

    #[test]
    fn paired_library_limit_and_json_errors() {
        with_pair(async |pair| {
            let client = reqwest::Client::new();
            let base = format!("{}/r/1/groups/g", pair.base);
            let url = format!("{base}/library/doc?name=manual.pdf");
            let chunks = |count| {
                reqwest::Body::wrap_stream(futures_util::stream::iter(
                    (0..count).map(|i| Ok::<_, std::io::Error>(vec![i; 1 << 20])),
                ))
            };
            let send = |url: String, body| client.post(url).bearer_auth("local").body(body).send();
            assert_eq!(send(url.clone(), chunks(64)).await.unwrap().status(), StatusCode::OK);
            let res = send(url.clone(), chunks(65)).await.unwrap();
            assert_eq!(res.status(), StatusCode::PAYLOAD_TOO_LARGE);
            assert_eq!(res.json::<Value>().await.unwrap()["code"], "library_too_large");
            let root = pair.host.library_dir(1);
            assert_eq!(root.join("manual.pdf").metadata().unwrap().len(), 64 << 20);
            assert!(crate::library::versions(&root, "manual.pdf").unwrap().is_empty());
            for base in [base, format!("{}/groups/g", pair.base)] {
                let r = client
                    .post(format!("{base}/library/doc?name=known.pdf"))
                    .bearer_auth("local")
                    .header("content-length", 65 << 20)
                    .body(chunks(65))
                    .send()
                    .await
                    .unwrap();
                assert_eq!(r.status(), StatusCode::PAYLOAD_TOO_LARGE);
                assert_eq!(r.json::<Value>().await.unwrap()["code"], "library_too_large");
                let r = client
                    .post(format!("{base}/messages"))
                    .bearer_auth("local")
                    .json(&json!({"text":"x".repeat(2<<20)}))
                    .send()
                    .await
                    .unwrap();
                assert_eq!(r.status(), StatusCode::PAYLOAD_TOO_LARGE);
                assert_eq!(r.json::<Value>().await.unwrap()["code"], "message_too_large");
            }
        });
    }

    #[test]
    fn relay_roundtrip_retries_failed_files_and_acks_replays_once() {
        with_pair(async |pair| {
            use crate::remote::relay;
            let (guest, host) = (&pair.guest, &pair.host);
            let group = guest.db().find_group("g").unwrap();
            let dir = crate::files::attachments::dir(std::path::Path::new(&group.cwd));
            std::fs::create_dir_all(&dir).unwrap();
            let path = dir.join("20260101-000000000-large.mp4");
            use std::io::{Seek, Write};
            const LENGTH: u64 = 65 << 20;
            let mut f = std::fs::File::create(&path).unwrap();
            f.seek(std::io::SeekFrom::Start(LENGTH - 4)).unwrap();
            f.write_all(b"tail").unwrap();
            drop(f);
            let out = serde_json::from_value(json!({"by":"lead","to":["g@host"],"text":"file","attachments":[path]}))
                .unwrap();
            let result = relay::send(guest, group, out).await.unwrap();
            assert_eq!(result["to"][0]["state"], "delivered", "{result}");
            let remote = host.db().messages(1, 0, None, 10).unwrap().pop().unwrap();
            let source = std::path::Path::new(&remote.attachments[0]);
            assert_eq!(source.metadata().unwrap().len(), LENGTH);
            let missing = source.with_file_name("retry.mp4");
            let text = "x".repeat((1 << 20) + 100);
            let item = json!({"from_group":"g","to_group":"g","lead":"lead","text":text,"attachments":["retry.mp4"]});
            let id = host.db().relay_hold(1, &item).unwrap();
            let emit = || host.emit(Event::Relay { device: 1, id, item: item.clone() });
            emit();
            let wait_for = |failure: bool| async move {
                tokio::time::timeout(Duration::from_secs(30), async {
                    loop {
                        let found = if failure {
                            guest
                                .db()
                                .messages(1, 0, None, 10)
                                .unwrap()
                                .iter()
                                .any(|m| m.meta.as_ref().is_some_and(|m| m["code"] == "relay_failed"))
                        } else {
                            host.db().relay_held(1).unwrap().is_empty()
                        };
                        if found {
                            break;
                        }
                        tokio::time::sleep(Duration::from_millis(25)).await;
                    }
                })
                .await
                .unwrap();
            };
            wait_for(true).await;
            std::fs::rename(source, &missing).unwrap();
            wait_for(false).await;
            // Restore the host queue entry as if the ACK was lost. Wait for the new ACK
            // before counting messages so this assertion actually observes the replay.
            let db = rusqlite::Connection::open(host.cfg.home.join("db")).unwrap();
            db.execute(
                "INSERT INTO relay_out(id,device_id,payload,created_at) VALUES (?,1,?,?)",
                rusqlite::params![id, item.to_string(), now()],
            )
            .unwrap();
            emit();
            wait_for(false).await;
            let receipt =
                format!("{}:{id}:{}", guest.remote.saved().hosts[0].fingerprint, super::super::hash(&item.to_string()));
            let reopened = crate::store::Store::open(&guest.cfg.home.join("db")).unwrap();
            assert!(reopened.relay_received(&receipt).unwrap());
            let received: Vec<_> =
                reopened.messages(1, 0, None, 10).unwrap().into_iter().filter(|m| m.sender == "lead@g").collect();
            assert_eq!(received.len(), 1);
            assert_eq!(received[0].text.len(), text.len());
            let mut copy = std::fs::File::open(&received[0].attachments[0]).unwrap();
            assert_eq!(copy.metadata().unwrap().len(), LENGTH);
            copy.seek(std::io::SeekFrom::End(-4)).unwrap();
            let mut marker = [0; 4];
            std::io::Read::read_exact(&mut copy, &mut marker).unwrap();
            assert_eq!(&marker, b"tail");
            assert!(host.db().relay_hold(1, &item).unwrap() > id);
        });
    }

    #[test]
    fn large_relay_reference_preserves_the_event_stream() {
        with_pair(async |pair| {
            for text in ["large", "next"] {
                let mut item = json!({"from_group":"g", "to_group":"g", "lead":"lead", "text":text});
                if text == "large" {
                    item["padding"] = Value::String("x".repeat(crate::remote::guest::EVENT_LINE_LIMIT));
                }
                let id = pair.host.db().relay_hold(1, &item).unwrap();
                pair.host.emit(Event::Relay { device: 1, id, item });
                tokio::time::timeout(Duration::from_secs(30), async {
                    while !pair.host.db().relay_held(1).unwrap().is_empty() {
                        tokio::time::sleep(Duration::from_millis(50)).await;
                    }
                })
                .await
                .unwrap();
            }
            let rows = pair.guest.db().messages(1, 0, None, 10).unwrap();
            let texts: Vec<_> = rows.iter().filter(|m| m.sender == "lead@g").map(|m| m.text.as_str()).collect();
            assert_eq!(texts, ["large", "next"]);
        });
    }

    /// The device router on a local port, with one paired device: what it may do, and that it is
    /// the boss whatever it claims.
    #[tokio::test]
    #[expect(clippy::too_many_lines, reason = "compare permitted and denied requests under the same paired identity")]
    async fn a_device_is_the_boss_and_no_more() {
        use crate::app::Config;
        use crate::store::{MemberConfig, Store};
        let home = std::env::temp_dir().join(format!("quattro-remote-dev-{}", std::process::id()));
        let cwd = home.join("project");
        std::fs::create_dir_all(&cwd).unwrap();
        let secret = home.join("secret.txt");
        std::fs::write(&secret, "do not leak").unwrap();
        let cfg =
            Config { home: home.clone(), port: 0, max_running: 1, bin: Default::default(), token: "local".into() };
        let app = App::new(cfg, Store::memory());
        {
            let db = app.db();
            let g = db.create_group("g", &cwd.to_string_lossy()).unwrap();
            let claude = MemberConfig { engine: Some("claude".into()), ..Default::default() };
            db.create_member(g.id, "lead", true, &claude).unwrap();
            db.create_member(g.id, "kai", false, &claude).unwrap();
        }
        app.remote
            .update(|s| {
                s.devices.push(Device {
                    id: 1,
                    name: "pc".into(),
                    os: "windows".into(),
                    token_hash: super::super::hash("devtok"),
                    paired_at: now(),
                    last_seen: None,
                });
            })
            .unwrap();
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let addr = listener.local_addr().unwrap();
        let conn = Conn { id: 1, addr, token: CancellationToken::new(), unauth: Arc::default() };
        tokio::spawn(async move { axum::serve(listener, router(app).layer(Extension(conn))).await });
        let base = format!("http://{addr}");
        let c = reqwest::Client::new();
        let send = |r: reqwest::RequestBuilder| async move {
            let r = r.bearer_auth("devtok").send().await.unwrap();
            (r.status().as_u16(), r.json::<Value>().await.unwrap_or(Value::Null))
        };
        let json_as = |r: reqwest::RequestBuilder, ct: &str, v: Value| r.header("content-type", ct).body(v.to_string());

        // not paired
        assert_eq!(c.get(format!("{base}/api/groups")).send().await.unwrap().status(), 401);
        // not on the list
        assert_eq!(send(c.post(format!("{base}/api/groups")).json(&json!({"name": "x", "cwd": "C:/"}))).await.0, 403);
        assert_eq!(send(c.delete(format!("{base}/api/groups/g"))).await.0, 403);
        assert_eq!(send(c.get(format!("{base}/api/im"))).await.0, 403);
        assert_eq!(send(c.get(format!("{base}/api/remote/host"))).await.0, 403);
        assert_eq!(send(c.post(format!("{base}/api/groups/g/read")).json(&json!({"member": "kai"}))).await.0, 403);
        // a group's folder and IM channel stay; its name may change
        assert_eq!(send(c.patch(format!("{base}/api/groups/g")).json(&json!({"cwd": "C:/"}))).await.0, 403);
        assert_eq!(send(c.patch(format!("{base}/api/groups/g")).json(&json!({"im_channel": "wechat"}))).await.0, 403);
        assert_eq!(send(c.patch(format!("{base}/api/groups/g")).json(&json!({"name": "g2"}))).await.0, 200);
        // only an object or nothing: serde would read an array by field order
        let raw = |m: Method, path: &str, body: &str| {
            c.request(m, format!("{base}{path}")).header("content-type", "application/json").body(body.to_string())
        };
        for (m, path, body) in [
            (Method::PATCH, "/api/groups/g2", r#"[null, "C:\\", null, null]"#),
            (Method::PATCH, "/api/groups/g2", r#"[null, null, null, "wechat"]"#),
            (Method::POST, "/api/groups/g2/cards", r#"["lead", "t"]"#),
            (Method::POST, "/api/groups/g2/reload", r#"["lead", "kai"]"#),
            (Method::POST, "/api/groups/g2/messages", r#""text""#),
            (Method::POST, "/api/groups/g2/messages", "not json"),
        ] {
            assert_eq!(send(raw(m.clone(), path, body)).await.0, 403, "{m} {path} {body}");
        }
        let (_, group) = send(c.get(format!("{base}/api/groups/g2"))).await;
        assert_eq!(group["group"]["cwd"].as_str().or(group["cwd"].as_str()), Some(&*cwd.to_string_lossy()));
        // the boss, whatever the body says and however its type is written
        for ct in ["APPLICATION/JSON", "application/x+json", "application/json; charset=utf-8"] {
            let (s, m) = send(json_as(
                c.post(format!("{base}/api/groups/g2/messages")),
                ct,
                json!({"sender": "kai", "text": "hi"}),
            ))
            .await;
            assert_eq!(s, 200, "{ct}");
            assert_eq!(m["sender"], "boss", "{ct}");
            // members are told the boss wrote from that computer
            assert_eq!(m["meta"]["device"], "pc", "{ct}");
        }
        // ... and whatever the query says (`b%79` is `by`)
        assert_eq!(send(c.delete(format!("{base}/api/groups/g2/members/kai?b%79=lead"))).await.0, 200);
        let (_, former) = send(c.get(format!("{base}/api/groups/g2/former"))).await;
        assert_eq!(former[0]["removed_by"], "boss");
        // a link to a file here stays a link; a file here is no attachment
        let link = format!("see [it]({})", secret.to_string_lossy().replace('\\', "/"));
        let (s, m) = send(c.post(format!("{base}/api/groups/g2/messages")).json(&json!({"text": link}))).await;
        assert_eq!(s, 200);
        assert_eq!(m["text"], link);
        let att = json!({"text": "x", "attachments": [secret.to_string_lossy()]});
        assert_eq!(send(c.post(format!("{base}/api/groups/g2/messages")).json(&att)).await.0, 400);
        // never a path on another machine
        assert_eq!(send(c.get(format!("{base}/api/groups/g2/attachments?path=//10.0.0.1/share/x"))).await.0, 400);
        // the library: a document is its own bytes (no JSON), written as the boss whoever the query names
        let doc = c.post(format!("{base}/api/groups/g2/library/doc?name=rules/taste&summary=flat&by=lead&mode=add"));
        let (s, d) = send(doc.body("soft, flat")).await;
        assert_eq!((s, d["by"].as_str()), (200, Some("boss")), "{d}");
        let (s, d) = send(c.get(format!("{base}/api/groups/g2/library/doc?name=rules/taste.md"))).await;
        assert_eq!((s, d["text"].as_str()), (200, Some("soft, flat")));
        let raw = c.get(format!("{base}/api/groups/g2/library/doc?name=rules/taste.md&raw=1")).bearer_auth("devtok");
        let raw = raw.send().await.unwrap().text().await.unwrap();
        assert_eq!(
            raw,
            "---
summary: flat
by: boss
---
soft, flat"
        );
        let url = format!("{base}/api/groups/g2/library/batch?by=unknown");
        let (s, result) =
            send(c.post(&url).json(&json!({"ops":[{"op":"move","from":"rules/taste","to":"archive/taste"}]}))).await;
        assert_eq!(s, 200, "{result}");
        let (status, restored) = send(c.post(&url).json(&result["undo"])).await;
        assert_eq!(status, 200);
        let (status, result) = send(c.post(&url).json(&restored["undo"])).await;
        assert_eq!(status, 200);
        let second = c.post(format!("{base}/api/groups/g2/library/doc?name=rules/taste&summary=other"));
        assert_eq!(send(second.body("new")).await.0, 200);
        let (status, error) = send(c.post(&url).json(&result["undo"])).await;
        assert_eq!(status, 400);
        assert_eq!(error["code"], "library_destination_exists");
        assert_eq!(error["params"]["name"], "rules/taste.md");
        assert_eq!(send(c.get(format!("{base}/api/groups/g2/library/doc?name=../../token&raw=1"))).await.0, 400);
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn what_devices_may_do() {
        let (get, post, del, patch) = (Method::GET, Method::POST, Method::DELETE, Method::PATCH);
        for (m, r) in [
            (&post, "/api/groups"),
            (&del, "/api/groups/{g}"),
            (&get, "/api/im"),
            (&post, "/api/handover"),
            (&post, "/api/hooks/claude"),
            (&get, "/api/remote/host"),
            (&post, "/api/remote/hosts"),
            (&get, "/api/r/{host}/{*rest}"),
            (&post, "/api/groups/{g}/read"),
            (&patch, "/api/groups/{g}/messages"),
        ] {
            assert!(!allowed(m, r), "{m} {r}");
        }
        for (m, r) in [(&get, "/api/groups"), (&patch, "/api/groups/{g}"), (&post, "/api/groups/{g}/messages")] {
            assert!(allowed(m, r), "{m} {r}");
        }
    }

    #[test]
    fn revoke_closes_live_stream_even_if_relay_cleanup_fails_and_allows_retry() {
        with_pair(async |pair| {
            let item = json!({"from_group": "g", "to_group": "g", "lead": "lead", "text": "held"});
            pair.host.db().relay_hold(1, &item).unwrap();
            assert!(pair.host.remote.device_online(1));

            // Simulate a database failure during relay_forget.
            let db = rusqlite::Connection::open(pair.host.cfg.home.join("db")).unwrap();
            db.execute(
                "CREATE TRIGGER fail_relay_delete BEFORE DELETE ON relay_out \
                 BEGIN SELECT RAISE(ABORT, 'simulated db failure'); END",
                [],
            )
            .unwrap();

            let err = revoke(&pair.host, 1).unwrap_err();
            assert!(format!("{err:#}").contains("simulated db failure"), "{err:#}");

            // Despite the cleanup error, the active event stream is closed right away.
            assert!(!pair.host.remote.device_online(1));
            tokio::time::timeout(Duration::from_secs(10), async {
                loop {
                    let hosts = super::super::guest::list(&pair.guest);
                    if hosts[0]["state"] == "failed" && hosts[0]["error"] == "revoked" {
                        break;
                    }
                    tokio::time::sleep(Duration::from_millis(20)).await;
                }
            })
            .await
            .unwrap();
            assert!(!pair.host.db().relay_held(1).unwrap().is_empty());

            // Clearing the DB error allows retrying revoke to finish relay cleanup.
            db.execute("DROP TRIGGER fail_relay_delete", []).unwrap();
            revoke(&pair.host, 1).unwrap();
            assert!(pair.host.db().relay_held(1).unwrap().is_empty());
            assert!(revoke(&pair.host, 1).is_err());
        });
    }

    #[test]
    fn revoke_cancels_connection_being_admitted_concurrently() {
        use crate::app::Config;
        use crate::store::Store;

        let home = tempfile::tempdir().unwrap();
        let cfg = Config {
            home: home.path().to_path_buf(),
            port: 0,
            max_running: 1,
            bin: Default::default(),
            token: "local".into(),
        };
        let app = App::new(cfg, Store::memory());
        let hashed = super::super::hash("tok");
        app.remote
            .update(|s| {
                s.devices.push(Device {
                    id: 1,
                    name: "pc".into(),
                    os: "windows".into(),
                    token_hash: hashed.clone(),
                    paired_at: now(),
                    last_seen: None,
                });
            })
            .unwrap();

        let conn = Conn {
            id: 42,
            addr: "127.0.0.1:12345".parse().unwrap(),
            token: CancellationToken::new(),
            unauth: Arc::default(),
        };

        // Hold host_rt while a connection is mid-admission; revoke must wait and cancel it.
        let hold_rt = app.remote.host_rt();
        std::thread::scope(|s| {
            let app_a = app.clone();
            let hashed_a = hashed.clone();
            let conn_a = conn.clone();
            let admit = s.spawn(move || admit_device(&app_a.remote, &hashed_a, &conn_a));

            while app.remote.saved.try_lock().is_ok() {
                std::thread::yield_now();
            }

            let app_b = app.clone();
            let rev = s.spawn(move || revoke(&app_b, 1));
            std::thread::sleep(Duration::from_millis(15));
            drop(hold_rt);

            assert!(admit.join().unwrap().is_some());
            rev.join().unwrap().unwrap();
        });

        assert!(conn.token.is_cancelled());
        assert!(!app.remote.device_online(1));
        assert!(admit_device(&app.remote, &hashed, &conn).is_none());
    }
}
