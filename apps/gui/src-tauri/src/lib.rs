//! Desktop shell: hosts the web UI and makes sure a quattro daemon of this app's version is
//! running. The daemon outlives the window, so agents keep working when the app is closed.
//!
//! Updates never stop the members' work:
//! - a release build runs the daemon from its own copy under `~/.quattro/bin/<version>/`, never
//!   from the app's folder, so an installer can replace the app's files while it runs (members
//!   find `quattro` in `~/.quattro/cli/`, which the daemon keeps current, so removing an older
//!   version's folder leaves sessions started before the update working);
//! - an app that finds an older daemon running asks it to hand over (`POST /api/handover`): it
//!   starts no new turns, leaves the running ones to the new daemon (one that cannot go on there
//!   finishes first) and exits; the app then starts its own daemon, which follows those turns on
//!   and picks the members' sessions up by id. The UI reconnects by itself.
//!
//! The daemon prefers port 47821 but takes a free one when that is not available (WSL's mirrored
//! networking reserves ports Windows does not show). It writes the port it got to
//! `~/.quattro/daemon.json`, where the app looks first.

use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use serde_json::{Value, json};

mod clipboard;
#[cfg(target_os = "macos")]
mod mac_titlebar;

const DEFAULT_PORT: u16 = 47821;
const APP_VERSION: &str = env!("CARGO_PKG_VERSION");

/// An error the app shows in its own language: its code and values beside the English text (read
/// by ApiError in apps/gui/src/lib/api.ts, translated from the errors namespace).
fn coded(code: &str, params: Value, message: &str) -> String {
    json!({ "error": message, "code": code, "params": params }).to_string()
}

/// The port a daemon this app starts asks for (it takes a free one when this is not available).
fn preferred_port() -> u16 {
    std::env::var("QUATTRO_PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(DEFAULT_PORT)
}

/// Where the daemon is: the port the last one wrote to `<home>/daemon.json`, else the preferred
/// one (a daemon of a version that does not write it).
fn port() -> u16 {
    let published = || -> Option<u16> {
        let text = std::fs::read_to_string(home().ok()?.join("daemon.json")).ok()?;
        u16::try_from(serde_json::from_str::<Value>(&text).ok()?.get("port")?.as_u64()?).ok()
    };
    published().unwrap_or_else(preferred_port)
}

fn addr(port: u16) -> SocketAddr {
    SocketAddr::from(([127, 0, 0, 1], port))
}

/// Whether a quattro daemon answers on the port (not just anything listening there).
fn alive(port: u16) -> bool {
    health(port).is_some()
}

/// The daemon's `/api/health`, when a daemon answers (asked without the token: it is open, and
/// the token goes only to a daemon).
fn health(port: u16) -> Option<Value> {
    request(port, "GET", "/api/health", false).filter(|h| h["ok"] == true)
}

/// A bodiless request to the local daemon, with its API token when asked and there is one (older
/// daemons ignore it); its JSON answer (None when it does not answer, or with something that is
/// not JSON, such as an older daemon's 404).
fn request(port: u16, method: &str, path: &str, with_token: bool) -> Option<Value> {
    let mut s = TcpStream::connect_timeout(&addr(port), Duration::from_millis(500)).ok()?;
    s.set_read_timeout(Some(Duration::from_secs(3))).ok()?;
    let auth = token().filter(|_| with_token).map(|t| format!("Authorization: Bearer {t}\r\n")).unwrap_or_default();
    write!(s, "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1\r\n{auth}Content-Length: 0\r\nConnection: close\r\n\r\n")
        .ok()?;
    let mut raw = String::new();
    s.read_to_string(&mut raw).ok()?;
    let (head, body) = raw.split_once("\r\n\r\n")?;
    if !head.starts_with("HTTP/1.1 200") {
        return None;
    }
    serde_json::from_str(body).ok()
}

fn home() -> Result<PathBuf, String> {
    std::env::var_os("QUATTRO_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::home_dir().map(|h| h.join(".quattro")))
        .ok_or_else(|| "no home directory".to_string())
}

/// The local API token the daemon keeps in `<home>/token` (it writes it before its port opens and
/// keeps it across restarts and handovers). None while only an older daemon, which has none, ran.
fn token() -> Option<String> {
    let t = std::fs::read_to_string(home().ok()?.join("token")).ok()?;
    let t = t.trim();
    (!t.is_empty()).then(|| t.to_string())
}

/// The token as it is now: the app asks again when the daemon refuses the one it has (a daemon
/// of this version took over from one without a token).
#[tauri::command]
fn daemon_token() -> Option<String> {
    token()
}

/// The `quattro` binary that ships with the app: next to it first, then on PATH.
fn find_quattro() -> Option<PathBuf> {
    let exe = if cfg!(windows) { "quattro.exe" } else { "quattro" };
    let beside = std::env::current_exe().ok()?.parent()?.join(exe);
    if beside.is_file() {
        return Some(beside);
    }
    std::env::split_paths(&std::env::var_os("PATH")?).map(|d| d.join(exe)).find(|p| p.is_file())
}

/// What the daemon runs from. A release build: this version's copy under `<home>/bin/<version>/`
/// (made when missing or different), so the app's own files are never in use by it; copies of
/// other versions are removed once nothing runs them. A debug build: the binary just built.
fn daemon_binary(home: &Path) -> Result<PathBuf, String> {
    let shipped = find_quattro().ok_or_else(|| {
        coded("daemon_bin_missing", json!({}), "the quattro binary was not found next to the app or on PATH")
    })?;
    if cfg!(debug_assertions) {
        return Ok(shipped);
    }
    let bin = home.join("bin");
    let dir = bin.join(APP_VERSION);
    let name = shipped.file_name().ok_or("no file name")?;
    let copy = dir.join(name);
    let size = |p: &Path| p.metadata().map(|m| m.len()).ok();
    if size(&copy) != size(&shipped) {
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let partial = dir.join("quattro.partial");
        std::fs::copy(&shipped, &partial).map_err(|e| e.to_string())?;
        std::fs::rename(&partial, &copy).map_err(|e| e.to_string())?;
    }
    // older versions: a copy still running (an old daemon finishing its turns) stays until next time
    for entry in std::fs::read_dir(&bin).into_iter().flatten().flatten() {
        if entry.file_name() != APP_VERSION {
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
    Ok(copy)
}

/// Starts the daemon; the process, so a start that fails is seen at once.
fn spawn_daemon(port: u16) -> Result<std::process::Child, String> {
    let home = home()?;
    std::fs::create_dir_all(&home).map_err(|e| e.to_string())?;
    let bin = daemon_binary(&home)?;
    // appended to, so a start that finds the port taken does not wipe the running daemon's log
    let log = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(home.join("daemon.log"))
        .map_err(|e| e.to_string())?;
    let mut cmd = Command::new(bin);
    cmd.args(["daemon", "--port", &port.to_string()])
        .stdin(Stdio::null())
        .stdout(log.try_clone().map_err(|e| e.to_string())?)
        .stderr(log);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP: no console, independent of the app.
        cmd.creation_flags(0x0800_0000 | 0x0000_0200);
    }
    cmd.spawn().map_err(|e| {
        coded("daemon_start_failed", json!({ "detail": e.to_string() }), &format!("starting the daemon: {e}"))
    })
}

/// Asks an older daemon to hand over, then starts this version's once it has gone (at once, or
/// once a turn that cannot be followed on elsewhere has finished). Once per app run.
fn hand_over(port: u16) {
    static ASKED: AtomicBool = AtomicBool::new(false);
    if ASKED.swap(true, Ordering::SeqCst) || request(port, "POST", "/api/handover", true).is_none() {
        return;
    }
    std::thread::spawn(move || {
        while alive(port) {
            std::thread::sleep(Duration::from_millis(500));
        }
        if let Err(e) = spawn_daemon(preferred_port()) {
            eprintln!("quattro: starting the new daemon: {e}");
        }
    });
}

/// Where the app reaches the daemon: its URL and API token.
#[derive(serde::Serialize)]
struct Daemon {
    url: String,
    token: Option<String>,
}

fn daemon(port: u16) -> Daemon {
    Daemon { url: format!("http://127.0.0.1:{port}"), token: token() }
}

/// Returns the daemon's URL and token, starting the daemon if it is not running. An older daemon
/// keeps serving until it has handed over (see the module docs).
#[tauri::command]
async fn ensure_daemon() -> Result<Daemon, String> {
    let found = port();
    if let Some(running) = health(found) {
        if running["version"].as_str().is_some_and(|v| v != APP_VERSION) {
            hand_over(found);
        }
        return Ok(daemon(found));
    }
    let child = spawn_daemon(preferred_port())?;
    // waited for off the async runtime: the checks block
    tauri::async_runtime::spawn_blocking(move || wait_for_daemon(child)).await.map_err(|e| e.to_string())?
}

/// How long a daemon that is still starting is waited for: the first start after an update can be
/// slow while antivirus software scans the new binary.
const START_WAIT: Duration = Duration::from_secs(20);

/// Waits until the daemon just started answers; a daemon that exits first is reported at once,
/// with the end of its log (another one may have taken over meanwhile: that one is used).
fn wait_for_daemon(mut child: std::process::Child) -> Result<Daemon, String> {
    let deadline = Instant::now() + START_WAIT;
    while Instant::now() < deadline {
        // read anew each time: the new daemon writes the port it got
        let found = port();
        if health(found).is_some() {
            return Ok(daemon(found));
        }
        if let Ok(Some(status)) = child.try_wait() {
            let found = port();
            if health(found).is_some() {
                return Ok(daemon(found));
            }
            let log = home().map(|h| log_tail(&h.join("daemon.log"), 8)).unwrap_or_default();
            return Err(coded(
                "daemon_exited",
                json!({ "status": status.to_string(), "log": log }),
                &format!("the daemon stopped while starting ({status}):\n{log}"),
            ));
        }
        std::thread::sleep(Duration::from_millis(150));
    }
    let port = preferred_port();
    Err(coded(
        "daemon_timeout",
        json!({ "port": port, "seconds": START_WAIT.as_secs() }),
        &format!(
            "the daemon did not come up on port {port} within {}s; see ~/.quattro/daemon.log",
            START_WAIT.as_secs()
        ),
    ))
}

/// The last `n` lines of a log that are not empty, from its last 16 KiB (none when it cannot be read).
fn log_tail(path: &Path, n: usize) -> String {
    use std::io::{Seek, SeekFrom};
    let mut bytes = Vec::new();
    if let Ok(mut f) = std::fs::File::open(path) {
        let len = f.metadata().map(|m| m.len()).unwrap_or(0);
        let _ = f.seek(SeekFrom::Start(len.saturating_sub(16 * 1024)));
        let _ = f.read_to_end(&mut bytes);
    }
    let text = String::from_utf8_lossy(&bytes);
    let lines: Vec<&str> = text.lines().filter(|l| !l.trim().is_empty()).collect();
    lines[lines.len().saturating_sub(n)..].join("\n")
}

/// Where the daemon is now, without starting one: the UI asks when its connection is lost (a
/// daemon that took over may have had to take another port).
#[tauri::command]
fn daemon_address() -> Daemon {
    daemon(port())
}

/// A file of a paired computer's group (remote control), fetched by the UI through the local
/// daemon: saved to this computer's Downloads folder (never over a file there) and opened with the
/// system's app. The body is the file, the `x-name` header its name (URI-encoded). Returns where
/// it was saved.
#[tauri::command]
fn open_download(app: tauri::AppHandle, request: tauri::ipc::Request<'_>) -> Result<String, String> {
    use tauri::Manager;
    use tauri_plugin_opener::OpenerExt;
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("no file in the request".into());
    };
    let name = request.headers().get("x-name").and_then(|v| v.to_str().ok()).map(uri_decode).unwrap_or_default();
    let dir = app.path().download_dir().map_err(|e| e.to_string())?;
    let path = free_path(&dir, &safe_name(&name));
    std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
    let shown = path.to_string_lossy().into_owned();
    app.opener().open_path(&shown, None::<&str>).map_err(|e| e.to_string())?;
    Ok(shown)
}

/// `%XX` sequences decoded (encodeURIComponent's output); bad ones are kept as they are.
fn uri_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        let hex = |c: u8| (c as char).to_digit(16);
        if b[i] == b'%'
            && i + 2 < b.len()
            && let (Some(h), Some(l)) = (hex(b[i + 1]), hex(b[i + 2]))
        {
            out.push((h * 16 + l) as u8);
            i += 3;
            continue;
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// A file name that is only a name (no folders) and valid on every system.
fn safe_name(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or("");
    let clean: String = base.chars().map(|c| if c.is_control() || "<>:\"|?*".contains(c) { '_' } else { c }).collect();
    let clean = clean.trim().trim_matches('.').to_string();
    if clean.is_empty() { "download".into() } else { clean }
}

/// `dir/name`, or `dir/stem (2).ext` and so on when that is taken.
fn free_path(dir: &Path, name: &str) -> PathBuf {
    let first = dir.join(name);
    if !first.exists() {
        return first;
    }
    let p = Path::new(name);
    let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or(name);
    let ext = p.extension().and_then(|e| e.to_str()).map(|e| format!(".{e}")).unwrap_or_default();
    (2..).map(|n| dir.join(format!("{stem} ({n}){ext}"))).find(|p| !p.exists()).expect("a free name")
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_os::init())
        .setup(|app| {
            #[cfg(desktop)]
            app.handle().plugin(tauri_plugin_updater::Builder::new().build())?;
            #[cfg(target_os = "macos")]
            if let Some(window) = tauri::Manager::get_webview_window(app, "main") {
                mac_titlebar::install(&window);
            }
            Ok(())
        })
        .on_window_event(|_window, _event| {
            #[cfg(target_os = "macos")]
            if let tauri::WindowEvent::Resized(_) = _event {
                mac_titlebar::refresh(_window);
            }
        })
        .invoke_handler(tauri::generate_handler![
            ensure_daemon,
            daemon_address,
            daemon_token,
            open_download,
            clipboard::clipboard_files,
            #[cfg(target_os = "macos")]
            mac_titlebar::titlebar_inset
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
