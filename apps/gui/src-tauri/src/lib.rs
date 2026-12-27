//! Desktop shell: hosts the web UI and makes sure a quattro daemon of this app's version is
//! running. The daemon outlives the window, so agents keep working when the app is closed.
//!
//! Updates never stop the members' work:
//! - a release build runs the daemon from its own copy at `~/.quattro/bin/quattro(.exe)`, never
//!   from the app's folder, so an installer can replace the app's files while it runs. The path is
//!   the same for every version, so the firewall's answer for it (asked once the daemon hosts on
//!   the LAN) lasts across updates; an update renames the old copy aside while it still runs (see
//!   `install_daemon`). Members find `quattro` in `~/.quattro/cli/`, which the daemon keeps
//!   current, so swapping this copy leaves sessions started before the update working;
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
use tauri_plugin_opener::OpenerExt;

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

/// Where the daemon is: the port the last one wrote to `<home>/daemon.json`, else `preferred`
/// (a daemon of a version that does not write it).
fn published_port(home: &Path) -> Option<u16> {
    let text = std::fs::read_to_string(home.join("daemon.json")).ok()?;
    u16::try_from(serde_json::from_str::<Value>(&text).ok()?.get("port")?.as_u64()?).ok()
}

fn port_of(home: &Path, preferred: u16) -> u16 {
    published_port(home).unwrap_or(preferred)
}

fn port() -> u16 {
    home().ok().and_then(|h| published_port(&h)).unwrap_or_else(preferred_port)
}

/// Canonical identity of a Quattro home, matching the daemon's `home` field in `/api/health`.
fn home_id(home: &Path) -> String {
    let full = home.canonicalize().or_else(|_| std::path::absolute(home)).unwrap_or_else(|_| home.to_path_buf());
    full.to_string_lossy().into_owned()
}

fn addr(port: u16) -> SocketAddr {
    SocketAddr::from(([127, 0, 0, 1], port))
}

/// The daemon's `/api/health`, when a daemon answers (asked without the token: it is open, and
/// the token goes only to a daemon).
fn health(port: u16) -> Option<Value> {
    request_with_token(port, "GET", "/api/health", None).filter(|h| h["ok"] == true)
}

/// The daemon's `/api/health` only when the answering daemon belongs to `home`.
///
/// Current daemons publish their canonical home in `/api/health`. For older daemons that do not,
/// fall back only when `home` already has a database and the daemon accepts this home's token
/// (or answers `/api/groups` openly for a pre-token home).
fn own_health(home: &Path, port: u16) -> Option<Value> {
    let h = health(port)?;
    if let Some(daemon_home) = h["home"].as_str() {
        return (daemon_home == home_id(home)).then_some(h);
    }
    if !home.join("quattro.db").is_file() {
        return None;
    }
    let tok = token_of(home);
    request_with_token(port, "GET", "/api/groups", tok.as_deref()).map(|_| h)
}

/// A bodiless request to the local daemon, with its API token when given (older daemons ignore
/// it); its JSON answer (None when it does not answer, or with something that is not JSON, such
/// as an older daemon's 404).
fn request_with_token(port: u16, method: &str, path: &str, token: Option<&str>) -> Option<Value> {
    let mut s = TcpStream::connect_timeout(&addr(port), Duration::from_millis(500)).ok()?;
    s.set_read_timeout(Some(Duration::from_secs(3))).ok()?;
    let auth = token.map(|t| format!("Authorization: Bearer {t}\r\n")).unwrap_or_default();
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
fn token_of(home: &Path) -> Option<String> {
    let t = std::fs::read_to_string(home.join("token")).ok()?;
    let t = t.trim();
    (!t.is_empty()).then(|| t.to_string())
}

fn token() -> Option<String> {
    token_of(&home().ok()?)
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

/// What the daemon runs from. A release build: the copy at `<home>/bin/` (see `install_daemon`),
/// so the app's own files are never in use by it. A debug build: the binary just built.
fn daemon_binary(home: &Path) -> Result<PathBuf, String> {
    let shipped = find_quattro().ok_or_else(|| {
        coded("daemon_bin_missing", json!({}), "the quattro binary was not found next to the app or on PATH")
    })?;
    if cfg!(debug_assertions) {
        return Ok(shipped);
    }
    install_daemon(&home.join("bin"), &shipped).map_err(|e| e.to_string())
}

/// Makes `<bin>/<name of shipped>` a copy of `shipped` (when missing or different) and returns it:
/// one path for every version, so a firewall rule for it survives updates. The copy in place may
/// still run (an older daemon that handed over and is exiting): on Windows it is renamed aside (a
/// running executable can be renamed, not replaced) and removed at a later start, as are the
/// `<bin>/<version>/` folders of versions that ran from one of those.
fn install_daemon(bin: &Path, shipped: &Path) -> std::io::Result<PathBuf> {
    std::fs::create_dir_all(bin)?;
    let name = shipped.file_name().ok_or_else(|| std::io::Error::other("no file name"))?;
    let copy = bin.join(name);
    // left by earlier starts and versions; one still running stays until next time
    for entry in std::fs::read_dir(bin)?.flatten() {
        let path = entry.path();
        if path.is_dir() {
            let _ = std::fs::remove_dir_all(&path);
        } else if path.extension().is_some_and(|e| e == "old") {
            let _ = std::fs::remove_file(&path);
        }
    }
    if same(shipped, &copy) {
        return Ok(copy);
    }
    let partial = bin.join("quattro.partial");
    std::fs::copy(shipped, &partial)?;
    if cfg!(windows) && copy.exists() {
        let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_nanos();
        std::fs::rename(&copy, bin.join(format!("quattro-{nanos}.old")))?;
    }
    std::fs::rename(&partial, &copy)?;
    Ok(copy)
}

/// Whether both files hold the same bytes (two versions' binaries may have the same size).
fn same(a: &Path, b: &Path) -> bool {
    let len = |p: &Path| p.metadata().map(|m| m.len()).ok();
    len(a).is_some() && len(a) == len(b) && matches!((std::fs::read(a), std::fs::read(b)), (Ok(x), Ok(y)) if x == y)
}

/// Starts the daemon; the process, so a start that fails is seen at once.
fn spawn_daemon(home: &Path, port: u16) -> Result<std::process::Child, String> {
    std::fs::create_dir_all(home).map_err(|e| e.to_string())?;
    let bin = daemon_binary(home)?;
    // appended to, so a start that finds the port taken does not wipe the running daemon's log
    let log = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(home.join("daemon.log"))
        .map_err(|e| e.to_string())?;
    #[expect(clippy::disallowed_methods, reason = "the only program the app starts itself, with the flag below")]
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
/// once a turn that cannot be followed on elsewhere has finished). Transient failures retry with
/// backoff and reset the in-flight flag if all attempts fail so later `ensure_daemon` calls can
/// try again; an accepted handover keeps the flag set for this app run.
fn hand_over(home: PathBuf, port: u16) {
    static ASKED: AtomicBool = AtomicBool::new(false);
    if ASKED.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst).is_err() {
        return;
    }
    std::thread::spawn(move || {
        if !request_handover_with_backoff(&ASKED, &home, port, &[Duration::from_secs(1), Duration::from_secs(3)]) {
            return;
        }
        while own_health(&home, port).is_some() {
            std::thread::sleep(Duration::from_millis(500));
        }
        if let Err(e) = spawn_daemon(&home, preferred_port()) {
            eprintln!("quattro: starting the new daemon: {e}");
        }
    });
}

/// Sends `POST /api/handover`, retrying transient failures across `backoff`. Keeps `active` set
/// once the handover is accepted; clears `active` and logs if all attempts fail or the older
/// daemon is no longer there so a later call can retry.
fn request_handover_with_backoff(active: &AtomicBool, home: &Path, port: u16, backoff: &[Duration]) -> bool {
    let tok = token_of(home);
    for attempt in 0..=backoff.len() {
        if attempt > 0 {
            std::thread::sleep(backoff[attempt - 1]);
            let Some(running) = own_health(home, port) else {
                active.store(false, Ordering::SeqCst);
                return false;
            };
            if running["version"].as_str() == Some(APP_VERSION) {
                active.store(false, Ordering::SeqCst);
                return false;
            }
        }
        if request_with_token(port, "POST", "/api/handover", tok.as_deref()).is_some() {
            return true;
        }
        eprintln!("quattro: handover request to daemon on port {port} failed (attempt {})", attempt + 1);
    }
    active.store(false, Ordering::SeqCst);
    false
}

/// Where the app reaches the daemon: its URL and API token.
#[derive(serde::Serialize)]
struct Daemon {
    url: String,
    token: Option<String>,
}

fn daemon_for(home: &Path, port: u16) -> Daemon {
    Daemon { url: format!("http://127.0.0.1:{port}"), token: token_of(home) }
}

fn daemon(port: u16) -> Daemon {
    Daemon { url: format!("http://127.0.0.1:{port}"), token: token() }
}

/// Returns the daemon's URL and token, starting the daemon if it is not running. An older daemon
/// keeps serving until it has handed over (see the module docs).
#[tauri::command]
async fn ensure_daemon() -> Result<Daemon, String> {
    let home = home()?;
    let preferred = preferred_port();
    let found = port_of(&home, preferred);
    if let Some(running) = own_health(&home, found) {
        if running["version"].as_str().is_some_and(|v| v != APP_VERSION) {
            hand_over(home.clone(), found);
        }
        return Ok(daemon_for(&home, found));
    }
    let mut child = spawn_daemon(&home, preferred)?;
    // waited for off the async runtime: the checks block
    tauri::async_runtime::spawn_blocking(move || wait_for_daemon(&home, preferred, &mut child, START_WAIT))
        .await
        .map_err(|e| e.to_string())?
}

/// How long a daemon that is still starting is waited for: the first start after an update can be
/// slow while antivirus software scans the new binary.
const START_WAIT: Duration = Duration::from_secs(20);

/// Waits until the daemon just started answers; a daemon that exits first is reported at once,
/// with the end of its log (another one may have taken over meanwhile: that one is used).
fn wait_for_daemon(
    home: &Path,
    preferred: u16,
    child: &mut std::process::Child,
    wait: Duration,
) -> Result<Daemon, String> {
    let deadline = Instant::now() + wait;
    while Instant::now() < deadline {
        // read anew each time: the new daemon writes the port it got
        let found = port_of(home, preferred);
        if own_health(home, found).is_some() {
            return Ok(daemon_for(home, found));
        }
        if let Ok(Some(status)) = child.try_wait() {
            let found = port_of(home, preferred);
            if own_health(home, found).is_some() {
                return Ok(daemon_for(home, found));
            }
            let log = log_tail(&home.join("daemon.log"), 8);
            return Err(coded(
                "daemon_exited",
                json!({ "status": status.to_string(), "log": log }),
                &format!("the daemon stopped while starting ({status}):\n{log}"),
            ));
        }
        std::thread::sleep(Duration::from_millis(150));
    }
    Err(coded(
        "daemon_timeout",
        json!({ "port": preferred, "seconds": wait.as_secs() }),
        &format!(
            "the daemon did not come up on port {preferred} within {}s; see ~/.quattro/daemon.log",
            wait.as_secs()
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

fn validate_folder(path: &str) -> Result<&Path, String> {
    let dir = Path::new(path);
    let meta = std::fs::metadata(dir).map_err(|e| e.to_string())?;
    if !meta.is_dir() {
        return Err("Not a directory".into());
    }
    Ok(dir)
}

/// Opens a local directory itself in Explorer / Finder (unlike `revealItemInDir`, which opens its
/// parent with the folder selected). Rejects non-directories so this command never executes files.
#[tauri::command]
fn open_folder(app: tauri::AppHandle, path: String) -> Result<(), String> {
    validate_folder(&path)?;
    app.opener().open_path(&path, None::<&str>).map_err(|e| e.to_string())
}

/// The types that open with their default app: ones that app only shows or plays. A member may have
/// written the file, so everything else is shown in its folder; a list of the dangerous types
/// instead would miss some. Left out on purpose: `svg` and `html` (a browser runs their scripts),
/// `doc`, `xls`, `ppt` and OpenDocument (can hold macros), `rtf` (can hold embedded programs).
const HARMLESS: &[&str] = &[
    "pdf", // documents
    "txt", "log", "md", "markdown", "csv", // text
    "docx", "xlsx", "pptx", // office; with macros these are `docm`, `xlsm`, `pptm`
    "png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "avif", "heic", "tif", "tiff", // pictures
    "mp3", "wav", "m4a", "aac", "flac", "ogg", "oga", "opus", // sound
    "mp4", "m4v", "mov", "webm", "mkv", "avi", "ogv", // video
];

/// The full path of the ordinary file at `path`, and whether it may be opened with its default app
/// (else: only shown in its folder).
fn judge_file(path: &Path) -> Result<(PathBuf, bool), String> {
    if !path.is_absolute() {
        return Err("Not a full path".into());
    }
    // As Windows itself reads the name: backslashes, no dots or spaces at the end.
    let path = std::path::absolute(path).map_err(|e| e.to_string())?;
    if !std::fs::metadata(&path).map_err(|e| e.to_string())?.is_file() {
        return Err("Not a file".into());
    }
    let harmless = |p: &Path| {
        // `tool.bat:x.pdf` names a stream inside `tool.bat` on Windows.
        !p.file_name().is_some_and(|n| n.to_string_lossy().contains(':'))
            && p.extension().is_some_and(|e| HARMLESS.iter().any(|h| e.eq_ignore_ascii_case(h)))
    };
    // A link is judged by the file it leads to as well.
    let opens = harmless(&path) && harmless(&path.canonicalize().map_err(|e| e.to_string())?);
    Ok((path, opens))
}

/// Opens a harmless file with its default app and shows any other in its folder.
fn open_or_show(app: &tauri::AppHandle, path: &Path) -> Result<(), String> {
    let (path, opens) = judge_file(path)?;
    if opens {
        app.opener().open_path(path.to_string_lossy(), None::<&str>)
    } else {
        app.opener().reveal_item_in_dir(&path)
    }
    .map_err(|e| e.to_string())
}

/// Opens a file of this computer, see `open_or_show`.
#[tauri::command]
fn open_file(app: tauri::AppHandle, path: String) -> Result<(), String> {
    open_or_show(&app, Path::new(&path))
}

mod download;
#[cfg(windows)]
mod minimised;
mod notify;
mod settings;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
#[expect(clippy::expect_used, reason = "there is no app without its window")]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_os::init())
        .setup(|app| {
            #[cfg(desktop)]
            app.handle().plugin(tauri_plugin_updater::Builder::new().build())?;
            notify::install(app.handle());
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
            #[cfg(windows)]
            minimised::follow(_window, _event);
        })
        .invoke_handler(tauri::generate_handler![
            ensure_daemon,
            daemon_address,
            daemon_token,
            open_file,
            open_folder,
            clipboard::clipboard_files,
            download::open_download,
            notify::notify,
            notify::clicked_notification,
            settings::set_usage_script,
            settings::open_settings_file,
            #[cfg(target_os = "macos")]
            mac_titlebar::titlebar_inset
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
#[expect(clippy::disallowed_methods, reason = "the console a test runs in is there already")]
mod tests {
    use super::*;

    fn olds(bin: &Path) -> usize {
        std::fs::read_dir(bin).unwrap().flatten().filter(|e| e.path().extension().is_some_and(|x| x == "old")).count()
    }

    #[test]
    fn open_folder_only_accepts_directories() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("note.txt");
        std::fs::write(&file, "hi").unwrap();
        assert!(validate_folder(&dir.path().to_string_lossy()).is_ok());
        assert!(validate_folder(&file.to_string_lossy()).is_err());
        assert!(validate_folder(&dir.path().join("missing").to_string_lossy()).is_err());
    }

    #[test]
    fn only_harmless_files_open_with_their_app() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("Mes été 项目");
        std::fs::create_dir(&folder).unwrap();
        let file = |name: &str| {
            let path = folder.join(name);
            std::fs::write(&path, "x").unwrap();
            path
        };
        let opens = |path: &Path| judge_file(path).map(|(_, opens)| opens);
        for name in ["Bericht für März 报告.pdf", "SCAN.PDF", "a.Jpg", "b.mp3", "c.mp4", "d.txt", "README.md", "e.docx"]
        {
            assert_eq!(opens(&file(name)), Ok(true), "{name}");
        }
        for name in [
            "a.bat",
            "a.js",
            "a.lnk",
            "noending",
            "a.exe",
            "A.CMD",
            "a.ps1",
            "a.vbs",
            "a.url",
            "a.html",
            "a.svg",
            "a.docm",
            "a.doc",
            "a.sh",
            "a.command",
            "a.pdf.exe",
            "a.unknown",
            ".pdf",
        ] {
            assert_eq!(opens(&file(name)), Ok(false), "{name}");
        }
        assert!(opens(&folder).is_err());
        std::fs::create_dir(folder.join("folder.pdf")).unwrap();
        assert!(opens(&folder.join("folder.pdf")).is_err());
        assert!(opens(&folder.join("missing.pdf")).is_err());
        assert!(opens(Path::new("a.pdf")).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn a_program_under_another_name_does_not_open() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.bat"), "x").unwrap();
        let stream = dir.path().join("a.bat:x.pdf");
        std::fs::write(&stream, "x").unwrap();
        assert!(!judge_file(&stream).unwrap().1);
        // Windows drops the dot: this is `a.bat` itself.
        let (path, opens) = judge_file(&dir.path().join("a.bat.")).unwrap();
        assert!(path.ends_with("a.bat") && !opens);
    }

    #[cfg(unix)]
    #[test]
    fn a_link_is_judged_by_the_file_it_leads_to() {
        let dir = tempfile::tempdir().unwrap();
        for (target, link, harmless) in [("a.sh", "a.pdf", false), ("b.pdf", "c.pdf", true)] {
            std::fs::write(dir.path().join(target), "x").unwrap();
            let link = dir.path().join(link);
            std::os::unix::fs::symlink(dir.path().join(target), &link).unwrap();
            assert_eq!(judge_file(&link).unwrap().1, harmless);
        }
    }

    #[test]
    fn installs_one_copy_for_every_version() {
        let home = tempfile::tempdir().unwrap();
        let bin = home.path().join("bin");
        // what an earlier version left: its own folder
        std::fs::create_dir_all(bin.join("0.1.20")).unwrap();
        std::fs::write(bin.join("0.1.20/quattro.exe"), "old version").unwrap();
        let (v1, v2) = (home.path().join("v1/quattro.exe"), home.path().join("v2/quattro.exe"));
        for (p, text) in [(&v1, "one"), (&v2, "two")] {
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, text).unwrap();
        }

        let copy = install_daemon(&bin, &v1).unwrap();
        assert_eq!(copy, bin.join("quattro.exe"));
        assert_eq!(std::fs::read_to_string(&copy).unwrap(), "one");
        assert!(!bin.join("0.1.20").exists());
        // unchanged: nothing is set aside
        install_daemon(&bin, &v1).unwrap();
        assert_eq!(olds(&bin), 0);

        // another version of the same size: the same path holds the new one
        assert_eq!(install_daemon(&bin, &v2).unwrap(), copy);
        assert_eq!(std::fs::read_to_string(&copy).unwrap(), "two");
        // what was set aside is removed at the next start
        install_daemon(&bin, &v2).unwrap();
        assert_eq!(olds(&bin), 0);
        assert_eq!(std::fs::read_dir(&bin).unwrap().count(), 1);
    }

    /// An update while the old daemon still runs from the copy (it handed over and is exiting).
    #[cfg(windows)]
    #[test]
    fn swaps_a_running_copy() {
        let home = tempfile::tempdir().unwrap();
        let bin = home.path().join("bin");
        let system = PathBuf::from(std::env::var_os("SystemRoot").unwrap()).join("System32");
        // stand-ins for two versions: any two different executables, one that keeps running
        let (v1, v2) = (home.path().join("v1/quattro.exe"), home.path().join("v2/quattro.exe"));
        for (p, src) in [(&v1, "PING.EXE"), (&v2, "WHERE.EXE")] {
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::copy(system.join(src), p).unwrap();
        }
        let copy = install_daemon(&bin, &v1).unwrap();
        let mut old = Command::new(&copy).args(["-n", "30", "127.0.0.1"]).stdout(Stdio::null()).spawn().unwrap();

        assert_eq!(install_daemon(&bin, &v2).unwrap(), copy);
        assert!(same(&copy, &v2));
        assert!(old.try_wait().unwrap().is_none(), "the old copy keeps running");
        assert_eq!(olds(&bin), 1);
        // still running: what was set aside stays
        install_daemon(&bin, &v2).unwrap();
        assert_eq!(olds(&bin), 1);

        old.kill().unwrap();
        old.wait().unwrap();
        install_daemon(&bin, &v2).unwrap();
        assert_eq!(olds(&bin), 0);
    }

    /// Minimal HTTP/1.1 test server that answers `/api/health`, `/api/groups` and `/api/handover`.
    struct FakeDaemon {
        port: u16,
        handover_calls: std::sync::Arc<std::sync::atomic::AtomicUsize>,
        stop: std::sync::Arc<AtomicBool>,
        handle: Option<std::thread::JoinHandle<()>>,
    }

    impl FakeDaemon {
        fn start(home_field: Option<String>, token: Option<String>) -> Self {
            Self::start_with(home_field, token, APP_VERSION, 0)
        }

        fn start_with(home_field: Option<String>, token: Option<String>, version: &str, fail_handovers: usize) -> Self {
            let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
            let port = listener.local_addr().unwrap().port();
            listener.set_nonblocking(true).unwrap();
            let stop = std::sync::Arc::new(AtomicBool::new(false));
            let handover_calls = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
            let flag = stop.clone();
            let calls = handover_calls.clone();
            let version = version.to_string();
            let handle = std::thread::spawn(move || {
                while !flag.load(Ordering::SeqCst) {
                    let Ok((mut stream, _)) = listener.accept() else {
                        std::thread::sleep(Duration::from_millis(10));
                        continue;
                    };
                    // On Windows, accepted sockets inherit non-blocking mode from the listener.
                    let _ = stream.set_nonblocking(false);
                    let _ = stream.set_read_timeout(Some(Duration::from_secs(1)));
                    let mut buf = [0u8; 2048];
                    let mut n = 0;
                    while n < buf.len() {
                        match stream.read(&mut buf[n..]) {
                            Ok(0) | Err(_) => break,
                            Ok(k) => {
                                n += k;
                                if buf[..n].windows(4).any(|w| w == b"\r\n\r\n") {
                                    break;
                                }
                            }
                        }
                    }
                    let req = String::from_utf8_lossy(&buf[..n]);
                    let first = req.lines().next().unwrap_or("");
                    let auth_ok = match token {
                        Some(ref t) => req.lines().any(|l| l == format!("Authorization: Bearer {t}")),
                        None => true,
                    };
                    let (status, body) = if first.starts_with("GET /api/health ") {
                        let mut v = json!({ "ok": true, "version": version });
                        if let Some(ref h) = home_field {
                            v["home"] = json!(h);
                        }
                        ("200 OK", v.to_string())
                    } else if first.starts_with("GET /api/groups ") {
                        if auth_ok { ("200 OK", "[]".to_string()) } else { ("401 Unauthorized", "{}".to_string()) }
                    } else if first.starts_with("POST /api/handover ") {
                        let seen = calls.fetch_add(1, Ordering::SeqCst);
                        if !auth_ok {
                            ("401 Unauthorized", "{}".to_string())
                        } else if seen < fail_handovers {
                            ("500 Internal Server Error", "{}".to_string())
                        } else {
                            ("200 OK", r#"{"ok":true}"#.to_string())
                        }
                    } else {
                        ("404 Not Found", "{}".to_string())
                    };
                    let _ = write!(
                        stream,
                        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    );
                }
            });
            Self { port, handover_calls, stop, handle: Some(handle) }
        }
    }

    impl Drop for FakeDaemon {
        fn drop(&mut self) {
            self.stop.store(true, Ordering::SeqCst);
            if let Some(h) = self.handle.take() {
                let _ = h.join();
            }
        }
    }

    #[test]
    fn own_health_rejects_foreign_daemon_and_accepts_own_and_legacy() {
        let home_a = tempfile::tempdir().unwrap();
        let home_b = tempfile::tempdir().unwrap();

        // Modern daemon of home_a: rejected for home_b, accepted for home_a.
        let daemon_a = FakeDaemon::start(Some(home_id(home_a.path())), Some("tok-a".into()));
        assert!(own_health(home_b.path(), daemon_a.port).is_none());
        assert!(own_health(home_a.path(), daemon_a.port).is_some());

        // Legacy daemon (no `home` field) with token "tok-a":
        // rejected for an empty home_b and for a home_b with a different token, accepted for home_a.
        let legacy = FakeDaemon::start(None, Some("tok-a".into()));
        assert!(own_health(home_b.path(), legacy.port).is_none());
        std::fs::write(home_b.path().join("quattro.db"), "").unwrap();
        std::fs::write(home_b.path().join("token"), "tok-b").unwrap();
        assert!(own_health(home_b.path(), legacy.port).is_none());

        std::fs::write(home_a.path().join("quattro.db"), "").unwrap();
        std::fs::write(home_a.path().join("token"), "tok-a").unwrap();
        assert!(own_health(home_a.path(), legacy.port).is_some());
    }

    #[test]
    fn wait_for_daemon_ignores_foreign_daemon_until_own_publishes_port() {
        let home_a = tempfile::tempdir().unwrap();
        let home_b = tempfile::tempdir().unwrap();
        let foreign = FakeDaemon::start(Some(home_id(home_a.path())), Some("tok-a".into()));
        // Even if home_b's stale daemon.json points at the foreign port, wait_for_daemon must not accept it.
        std::fs::write(home_b.path().join("daemon.json"), json!({ "port": foreign.port }).to_string()).unwrap();

        // Spawn a short-lived dummy child process that stays alive while we wait.
        let mut child = if cfg!(windows) {
            Command::new("ping").args(["-n", "10", "127.0.0.1"]).stdout(Stdio::null()).spawn().unwrap()
        } else {
            Command::new("sleep").arg("10").spawn().unwrap()
        };

        let home_b_path = home_b.path().to_path_buf();
        let own = FakeDaemon::start(Some(home_id(&home_b_path)), Some("tok-b".into()));
        let own_port = own.port;
        let publisher = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(250));
            std::fs::write(home_b_path.join("token"), "tok-b").unwrap();
            std::fs::write(home_b_path.join("daemon.json"), json!({ "port": own_port }).to_string()).unwrap();
        });

        let result = wait_for_daemon(home_b.path(), foreign.port, &mut child, Duration::from_secs(5));
        publisher.join().unwrap();
        let _ = child.kill();
        let _ = child.wait();
        let got = result.unwrap();
        assert_eq!(got.url, format!("http://127.0.0.1:{own_port}"));
        assert_eq!(got.token.as_deref(), Some("tok-b"));
    }

    #[test]
    fn failed_handover_resets_flag_and_accepted_handover_stays_set() {
        let home = tempfile::tempdir().unwrap();
        std::fs::write(home.path().join("token"), "tok-h").unwrap();
        let older = FakeDaemon::start_with(Some(home_id(home.path())), Some("tok-h".into()), "0.0.1", 1);
        let asked = AtomicBool::new(false);

        // First attempt fails (HTTP 500): flag resets so a later call can retry.
        assert!(asked.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst).is_ok());
        assert!(!request_handover_with_backoff(&asked, home.path(), older.port, &[]));
        assert!(!asked.load(Ordering::SeqCst));
        assert_eq!(older.handover_calls.load(Ordering::SeqCst), 1);

        // Second attempt succeeds (HTTP 200): flag stays set, blocking duplicate requests.
        assert!(asked.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst).is_ok());
        assert!(request_handover_with_backoff(&asked, home.path(), older.port, &[]));
        assert!(asked.load(Ordering::SeqCst));
        assert_eq!(older.handover_calls.load(Ordering::SeqCst), 2);
        assert!(asked.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst).is_err());
    }

    #[test]
    fn transient_handover_failure_retries_with_backoff() {
        let home = tempfile::tempdir().unwrap();
        std::fs::write(home.path().join("token"), "tok-r").unwrap();
        let older = FakeDaemon::start_with(Some(home_id(home.path())), Some("tok-r".into()), "0.0.1", 1);
        let asked = AtomicBool::new(true);

        assert!(request_handover_with_backoff(&asked, home.path(), older.port, &[Duration::from_millis(20)]));
        assert!(asked.load(Ordering::SeqCst));
        assert_eq!(older.handover_calls.load(Ordering::SeqCst), 2);
    }
}
