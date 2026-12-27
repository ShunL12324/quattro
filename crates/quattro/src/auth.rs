//! The daemon's local API is locked: a request needs the token in `<home>/token` (readable by the
//! user only), so a web page open in a browser cannot drive the daemon (it cannot read the file).
//!
//! - header `Authorization: Bearer <token>` on every request; a GET may carry it as `?token=`
//!   instead (an `EventSource` or an `<img src>` cannot set headers)
//! - `/api/health` stays open (it tells only the version; the app and scripts probe it)
//! - the Host must be the loopback address (a page that rebinds its own name to 127.0.0.1 is
//!   refused even before the token)
//! - the token stays the same across restarts and handovers: sessions that outlive a daemon
//!   (Claude Code, Codex, Antigravity) keep the one they were given

use std::path::{Path, PathBuf};
use std::sync::Arc;

use anyhow::{Context, Result, anyhow};
use axum::Json;
use axum::extract::{Request, State};
use axum::http::{HeaderValue, Method, StatusCode, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use serde_json::json;
use tower_http::cors::{AllowOrigin, CorsLayer};

use crate::app::App;

/// Environment variable that gives the token to the CLI (agents get it from the daemon).
pub const ENV: &str = "QUATTRO_TOKEN";

pub fn token_file(home: &Path) -> PathBuf {
    home.join("token")
}

/// The token in `<home>/token`; a new one is made when there is none.
pub fn load_or_create(home: &Path) -> Result<String> {
    if let Some(t) = read(home) {
        return Ok(t);
    }
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|e| anyhow!("no randomness for the API token: {e}"))?;
    let token: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    write_private(&token_file(home), token.as_bytes()).context("writing the API token")?;
    Ok(token)
}

/// The token kept in `<home>/token`, if there is one.
pub fn read(home: &Path) -> Option<String> {
    let t = std::fs::read_to_string(token_file(home)).ok()?;
    let t = t.trim();
    (!t.is_empty()).then(|| t.to_string())
}

/// Written next to the file and renamed in place, readable by the user only.
pub(crate) fn write_private(file: &Path, text: &[u8]) -> Result<()> {
    let tmp = file.with_extension("tmp");
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut opts, 0o600);
    std::io::Write::write_all(&mut opts.open(&tmp)?, text)?;
    std::fs::rename(&tmp, file)?;
    Ok(())
}

/// Refuses a request without the token, or addressed to a name other than the loopback.
pub async fn require(State(app): State<Arc<App>>, req: Request, next: Next) -> Response {
    if !loopback_host(&req) {
        return refuse(StatusCode::FORBIDDEN, "forbidden_host", "the daemon answers only on 127.0.0.1");
    }
    if req.uri().path() == "/api/health" || given(&req).is_some_and(|t| same(t.as_bytes(), app.cfg.token.as_bytes())) {
        return next.run(req).await;
    }
    refuse(StatusCode::UNAUTHORIZED, "unauthorized", "missing or wrong API token (see ~/.quattro/token)")
}

pub(crate) fn refuse(status: StatusCode, code: &str, msg: &str) -> Response {
    (status, Json(json!({ "error": msg, "code": code, "params": {} }))).into_response()
}

/// The token the request carries: the bearer header, or `?token=` on a GET.
fn given(req: &Request) -> Option<&str> {
    let bearer =
        req.headers().get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()).and_then(|v| v.strip_prefix("Bearer "));
    bearer.or_else(|| {
        (req.method() == Method::GET)
            .then(|| req.uri().query())
            .flatten()
            .and_then(|q| q.split('&').find_map(|kv| kv.strip_prefix("token=")))
    })
}

/// Compares in constant time (the length is not secret).
pub(crate) fn same(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

fn loopback_host(req: &Request) -> bool {
    let Some(host) = req.headers().get(header::HOST).and_then(|h| h.to_str().ok()) else {
        // HTTP/1.0 without Host: only a local client gets here (the socket is on loopback)
        return true;
    };
    let name = match host.strip_prefix('[') {
        Some(v6) => v6.split(']').next().unwrap_or(""),
        None => host.split(':').next().unwrap_or(""),
    };
    matches!(name, "127.0.0.1" | "localhost" | "::1")
}

/// Cross-origin calls only from the desktop app (`tauri://localhost` on macOS/Linux,
/// `http(s)://tauri.localhost` on Windows) and from pages served on this machine (the dev server,
/// the UX test servers). The token is still required from all of them.
pub fn cors() -> CorsLayer {
    CorsLayer::new()
        .allow_origin(AllowOrigin::predicate(|origin: &HeaderValue, _| allowed_origin(origin.as_bytes())))
        .max_age(std::time::Duration::from_secs(2 * 60 * 60))
        .allow_methods([Method::GET, Method::POST, Method::PUT, Method::PATCH, Method::DELETE])
        .allow_headers([header::AUTHORIZATION, header::CONTENT_TYPE])
}

fn allowed_origin(origin: &[u8]) -> bool {
    let Ok(o) = std::str::from_utf8(origin) else { return false };
    if matches!(o, "tauri://localhost" | "http://tauri.localhost" | "https://tauri.localhost") {
        return true;
    }
    let Some(rest) = o.strip_prefix("http://") else { return false };
    let (name, port) = rest.split_once(':').map_or((rest, None), |(name, port)| (name, Some(port)));
    let port_ok = port.is_none_or(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()));
    matches!(name, "localhost" | "127.0.0.1") && port_ok
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn origins() {
        for ok in [
            "tauri://localhost",
            "http://tauri.localhost",
            "https://tauri.localhost",
            "http://localhost:1420",
            "http://127.0.0.1:1430",
            "http://localhost",
        ] {
            assert!(allowed_origin(ok.as_bytes()), "{ok}");
        }
        for bad in [
            "https://evil.example",
            "http://localhost.evil.example",
            "http://localhost:1420.evil.example",
            "http://127.0.0.1.nip.io",
            "null",
            "https://localhost:1420",
        ] {
            assert!(!allowed_origin(bad.as_bytes()), "{bad}");
        }
    }

    #[test]
    fn token_kept_across_starts() {
        let dir = std::env::temp_dir().join(format!("quattro-auth-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let a = load_or_create(&dir).unwrap();
        assert_eq!(a.len(), 64);
        assert_eq!(load_or_create(&dir).unwrap(), a);
        assert_eq!(read(&dir).as_deref(), Some(a.as_str()));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(token_file(&dir)).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// The real router on a local port: what is refused and what gets through.
    #[tokio::test]
    async fn api_is_locked() {
        use crate::app::{App, Config};
        let home = std::env::temp_dir().join(format!("quattro-auth-api-{}", std::process::id()));
        std::fs::create_dir_all(&home).unwrap();
        let token = "t0k3n".to_string();
        let cfg = Config { home: home.clone(), port: 0, max_running: 1, bin: PathBuf::new(), token: token.clone() };
        let app = App::new(cfg, crate::store::Store::memory());
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, crate::api::router(app)).await });

        let c = reqwest::Client::new();
        let status = |r: reqwest::RequestBuilder| async move { r.send().await.unwrap().status().as_u16() };
        let bearer = format!("Bearer {token}");
        // open: health only, publishing this daemon's canonical home
        let health = c.get(format!("{base}/api/health")).send().await.unwrap();
        assert_eq!(health.status().as_u16(), 200);
        let health: serde_json::Value = health.json().await.unwrap();
        assert_eq!(health["ok"], true);
        assert_eq!(health["home"].as_str(), Some(crate::leftovers::owner(&home).as_str()));
        // no token, wrong token, token on a POST query: refused
        assert_eq!(status(c.get(format!("{base}/api/groups"))).await, 401);
        assert_eq!(status(c.get(format!("{base}/api/groups")).header("authorization", "Bearer nope")).await, 401);
        let body = serde_json::json!({ "name": "g", "cwd": home.to_string_lossy() });
        assert_eq!(status(c.post(format!("{base}/api/groups?token={token}")).json(&body)).await, 401);
        assert_eq!(status(c.post(format!("{base}/api/hooks/claude?member=1")).body("{}")).await, 401);
        // with the token: header on any method, query on a GET
        assert_eq!(status(c.get(format!("{base}/api/groups")).header("authorization", &bearer)).await, 200);
        assert_eq!(status(c.get(format!("{base}/api/groups?token={token}"))).await, 200);
        assert_eq!(
            status(c.post(format!("{base}/api/hooks/claude?member=1")).header("authorization", &bearer).body("{}"))
                .await,
            200
        );
        // another host name (DNS rebinding): refused even with the token
        let rebound =
            c.get(format!("{base}/api/groups")).header("authorization", &bearer).header("host", "evil.example");
        assert_eq!(status(rebound).await, 403);
        // CORS: the app's origin is allowed, a web page's is not
        let preflight = |origin: &str| {
            c.request(Method::OPTIONS, format!("{base}/api/groups"))
                .header("origin", origin)
                .header("access-control-request-method", "POST")
                .header("access-control-request-headers", "authorization,content-type")
        };
        let app_origin = preflight("http://tauri.localhost").send().await.unwrap();
        assert_eq!(app_origin.headers().get("access-control-allow-origin").unwrap(), "http://tauri.localhost");
        assert_eq!(app_origin.headers().get("access-control-max-age").unwrap(), "7200");
        let page = preflight("https://evil.example").send().await.unwrap();
        assert!(page.headers().get("access-control-allow-origin").is_none());
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn constant_time_eq() {
        assert!(same(b"abc", b"abc"));
        assert!(!same(b"abc", b"abd"));
        assert!(!same(b"abc", b"abcd"));
    }
}
