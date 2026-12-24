//! Quattro Next desktop shell (`app.quattro.forum`).
//!
//! Runs completely independently from the older Quattro app:
//! - Own identifier (`app.quattro.forum`), single-instance lock, and data folder (`~/.quattro-forum`
//!   or `QUATTRO_FORUM_HOME`: with that it runs beside the usual one, with a lock of its own).
//!   Never reads or passes on `QUATTRO_HOME`, `QUATTRO_PORT`, `QUATTRO_URL`, or `QUATTRO_TOKEN`.
//! - Finds a live `quattro core` via `<data folder>/core.json`; if missing or unresponsive, starts
//!   its own `quattro core` detached so members keep working after the window closes.
//! - When `core.json` names another version than this app, sends `POST /quit` to the old core and
//!   starts this version's core once it stops answering.

use std::io::{Read, Seek, SeekFrom, Write};
use std::net::{IpAddr, Ipv4Addr, SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use quattro_core::contract::Core;
use serde::Serialize;
use tauri::Manager;
use tauri_plugin_opener::OpenerExt;

#[cfg(any(windows, target_os = "macos"))]
mod background;
mod clipboard;
mod notify;

/// The name the boss sees (`name.json`). What the app is installed as and where its data is do not follow it.
const NAME: &str = env!("QUATTRO_SHOWN_NAME");
const APP_VERSION: &str = env!("CARGO_PKG_VERSION");
const START_WAIT: Duration = Duration::from_secs(15);
const QUIT_WAIT: Duration = Duration::from_secs(5);

/// Connection details returned to the frontend (`app/src/connection.ts`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct CoreTarget {
    pub url: String,
    pub token: String,
}

/// Data folder for Quattro Next: `QUATTRO_FORUM_HOME` when set, else `~/.quattro-forum`.
pub fn data_dir() -> Result<PathBuf, String> {
    if let Some(v) = std::env::var_os("QUATTRO_FORUM_HOME").filter(|v| !v.is_empty()) {
        return Ok(PathBuf::from(v));
    }
    usual_dir().ok_or_else(|| "no home directory".to_string())
}

fn usual_dir() -> Option<PathBuf> {
    std::env::home_dir().map(|h| h.join(".quattro-forum"))
}

/// Tells an app with a data folder of its own from the boss's: both can be open, each with its own lock on
/// being the only one and its own page data. `None`: it is the boss's.
fn apart() -> Option<String> {
    apart_at(&data_dir().ok()?, &usual_dir()?)
}

fn apart_at(dir: &Path, usual: &Path) -> Option<String> {
    use std::hash::{DefaultHasher, Hash, Hasher};
    // (the folder may not be there yet: then the one that will hold it says how it is written)
    let real = |p: &Path| {
        let p = std::path::absolute(p).unwrap_or_else(|_| p.to_path_buf());
        let whole = std::fs::canonicalize(&p);
        let above = || Some(std::fs::canonicalize(p.parent()?).ok()?.join(p.file_name()?));
        let real = whole.ok().or_else(above).unwrap_or(p);
        if cfg!(windows) { real.to_string_lossy().to_lowercase() } else { real.to_string_lossy().into_owned() }
    };
    let dir = real(dir);
    if dir == real(usual) {
        return None;
    }
    let mut hash = DefaultHasher::new();
    dir.hash(&mut hash);
    Some(format!("at{:016x}", hash.finish()))
}

fn read_core(dir: &Path) -> Option<Core> {
    let text = std::fs::read_to_string(dir.join("core.json")).ok()?;
    serde_json::from_str(&text).ok()
}

fn parse_loopback_addr(url: &str) -> Option<SocketAddr> {
    let rest = url.strip_prefix("http://")?;
    let host_port = rest.split('/').next()?;
    let (host, port_str) = host_port.rsplit_once(':')?;
    let port: u16 = port_str.parse().ok()?;
    match host {
        "127.0.0.1" | "localhost" => Some(SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), port)),
        _ => None,
    }
}

/// Minimal HTTP/1.1 request over loopback to probe `/sync` or request `/quit`.
fn http_status(addr: SocketAddr, method: &str, path: &str, token: &str) -> Option<u16> {
    let mut stream = TcpStream::connect_timeout(&addr, Duration::from_millis(500)).ok()?;
    let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(2)));
    // (whole, in one write: `write!` on the stream sends it in pieces)
    let request = format!(
        "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nAuthorization: Bearer {token}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
        addr.port()
    );
    stream.write_all(request.as_bytes()).ok()?;
    let mut buf = [0u8; 256];
    let n = stream.read(&mut buf).ok()?;
    let head = std::str::from_utf8(&buf[..n]).ok()?;
    let first_line = head.lines().next()?;
    let mut parts = first_line.split_whitespace();
    let _http = parts.next()?;
    parts.next()?.parse().ok()
}

fn probe(core: &Core) -> bool {
    let Some(addr) = parse_loopback_addr(&core.url) else {
        return false;
    };
    http_status(addr, "GET", "/health", &core.token) == Some(200)
}

fn request_quit(core: &Core) {
    if let Some(addr) = parse_loopback_addr(&core.url) {
        let _ = http_status(addr, "POST", "/quit", &core.token);
    }
}

/// Locates this app's `quattro` core binary (`QUATTRO_FORUM_BIN` override, else beside the app
/// executable). Never searches system `PATH`, so the older Quattro daemon is never launched.
fn find_shipped_core() -> Option<PathBuf> {
    if let Some(explicit) = std::env::var_os("QUATTRO_FORUM_BIN").filter(|v| !v.is_empty()) {
        let p = PathBuf::from(explicit);
        if p.is_file() {
            return Some(p);
        }
    }
    let exe = if cfg!(windows) { "quattro.exe" } else { "quattro" };
    let beside = std::env::current_exe().ok()?.parent()?.join(exe);
    beside.is_file().then_some(beside)
}

/// Copies the shipped `quattro` binary into `<dir>/bin/` for release builds so updates can replace
/// app files while a running core stays alive. On Windows, renames a running copy aside first.
fn install_core_binary(bin_dir: &Path, shipped: &Path) -> std::io::Result<PathBuf> {
    std::fs::create_dir_all(bin_dir)?;
    let name = shipped.file_name().ok_or_else(|| std::io::Error::other("missing core binary filename"))?;
    let copy = bin_dir.join(name);

    for entry in std::fs::read_dir(bin_dir)?.flatten() {
        let path = entry.path();
        if path.extension().is_some_and(|e| e == "old") {
            let _ = std::fs::remove_file(&path);
        }
    }

    if same_bytes(shipped, &copy) {
        return Ok(copy);
    }

    let partial = bin_dir.join("quattro.partial");
    std::fs::copy(shipped, &partial)?;
    if cfg!(windows) && copy.exists() {
        let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_nanos();
        std::fs::rename(&copy, bin_dir.join(format!("quattro-{nanos}.old")))?;
    }
    std::fs::rename(&partial, &copy)?;
    Ok(copy)
}

fn same_bytes(a: &Path, b: &Path) -> bool {
    let len = |p: &Path| p.metadata().map(|m| m.len()).ok();
    len(a).is_some() && len(a) == len(b) && matches!((std::fs::read(a), std::fs::read(b)), (Ok(x), Ok(y)) if x == y)
}

fn resolve_core_binary(dir: &Path) -> Result<PathBuf, String> {
    let shipped = find_shipped_core().ok_or_else(|| {
        "quattro core binary not found next to quattro-next (set QUATTRO_FORUM_BIN for tests)".to_string()
    })?;
    if cfg!(debug_assertions) {
        return Ok(shipped);
    }
    install_core_binary(&dir.join("bin"), &shipped).map_err(|e| format!("installing core binary: {e}"))
}

/// Whether an environment variable belongs to the older Quattro app (`QUATTRO_*`, excluding
/// `QUATTRO_FORUM_*`) and must be stripped before spawning the Next core.
fn is_legacy_quattro_env(name: &str) -> bool {
    let upper = name.to_ascii_uppercase();
    upper.starts_with("QUATTRO_") && !upper.starts_with("QUATTRO_FORUM_")
}

fn spawn_core(dir: &Path, bin: &Path) -> Result<Child, String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("creating data folder: {e}"))?;
    let log = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join("core.log"))
        .map_err(|e| format!("opening core.log: {e}"))?;
    let log_err = log.try_clone().map_err(|e| format!("cloning core.log handle: {e}"))?;

    let mut cmd = Command::new(bin);
    cmd.arg("core");
    for (k, _) in std::env::vars_os() {
        if k.to_str().is_some_and(is_legacy_quattro_env) {
            cmd.env_remove(&k);
        }
    }
    cmd.env("QUATTRO_FORUM_HOME", dir).stdin(Stdio::null()).stdout(log).stderr(log_err);

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP: detached from the app, no console window.
        cmd.creation_flags(0x0800_0000 | 0x0000_0200);
    }

    cmd.spawn().map_err(|e| format!("starting quattro core: {e}"))
}

fn log_tail(path: &Path, lines: usize) -> String {
    let mut bytes = Vec::new();
    if let Ok(mut f) = std::fs::File::open(path) {
        let len = f.metadata().map(|m| m.len()).unwrap_or(0);
        let _ = f.seek(SeekFrom::Start(len.saturating_sub(16 * 1024)));
        let _ = f.read_to_end(&mut bytes);
    }
    let text = String::from_utf8_lossy(&bytes);
    let kept: Vec<&str> = text.lines().filter(|l| !l.trim().is_empty()).collect();
    kept[kept.len().saturating_sub(lines)..].join("\n")
}

/// Ensures a live core of `expected_version` is running for `dir` and returns its URL + token.
pub fn ensure_core_in<F>(dir: &Path, expected_version: &str, spawn: F) -> Result<CoreTarget, String>
where
    F: FnOnce(&Path) -> Result<Child, String>,
{
    ensure_core_with_timeouts(dir, expected_version, QUIT_WAIT, START_WAIT, spawn)
}

fn ensure_core_with_timeouts<F>(
    dir: &Path,
    expected_version: &str,
    quit_wait: Duration,
    start_wait: Duration,
    spawn: F,
) -> Result<CoreTarget, String>
where
    F: FnOnce(&Path) -> Result<Child, String>,
{
    if let Some(existing) = read_core(dir)
        && probe(&existing)
    {
        if existing.version == expected_version {
            return Ok(CoreTarget { url: existing.url, token: existing.token });
        }
        request_quit(&existing);
        let quit_deadline = Instant::now() + quit_wait;
        while Instant::now() < quit_deadline && probe(&existing) {
            std::thread::sleep(Duration::from_millis(50));
        }
        if probe(&existing) {
            return Err(format!(
                "previous quattro core ({}) did not exit within {}s",
                existing.version,
                quit_wait.as_secs()
            ));
        }
    }

    let mut child = spawn(dir)?;
    let deadline = Instant::now() + start_wait;
    while Instant::now() < deadline {
        if let Some(core) = read_core(dir)
            && core.version == expected_version
            && probe(&core)
        {
            return Ok(CoreTarget { url: core.url, token: core.token });
        }
        // (one for a folder that has a core already ends with 0: that one may still be starting)
        if let Ok(Some(status)) = child.try_wait()
            && !status.success()
        {
            let tail = log_tail(&dir.join("core.log"), 8);
            return Err(format!("quattro core exited while starting ({status})\n{tail}"));
        }
        std::thread::sleep(Duration::from_millis(100));
    }

    Err(format!("quattro core did not answer within {}s; see {}", start_wait.as_secs(), dir.join("core.log").display()))
}

#[tauri::command]
async fn ensure_core() -> Result<CoreTarget, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let dir = data_dir()?;
        ensure_core_in(&dir, APP_VERSION, |d| {
            let bin = resolve_core_binary(d)?;
            spawn_core(d, &bin)
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

fn sanitize_filename(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or("");
    let clean: String = base.chars().map(|c| if c.is_control() || "<>:\"|?*".contains(c) { '_' } else { c }).collect();
    let clean = clean.trim().trim_matches('.');
    if clean.is_empty() { "file".to_string() } else { clean.to_string() }
}

/// Downloads `/file/<file_id>` from the active local core into `dir` using a free sanitized name.
fn fetch_core_file(core: &Core, file_id: u64, name: &str, dir: &Path) -> Result<PathBuf, String> {
    if file_id == 0 {
        return Err("invalid file id".into());
    }
    if parse_loopback_addr(&core.url).is_none() {
        return Err("refusing non-loopback core URL".into());
    }
    std::fs::create_dir_all(dir).map_err(|e| format!("creating download folder: {e}"))?;

    let url = format!("{}/file/{file_id}?token={}", core.url.trim_end_matches('/'), core.token);
    let agent: ureq::Agent = ureq::Agent::config_builder().proxy(None).build().into();
    let mut response = agent
        .get(&url)
        .header("Authorization", &format!("Bearer {}", core.token))
        .call()
        .map_err(|e| format!("fetching file: {e}"))?;

    let (mut file, mut temp) =
        tempfile::NamedTempFile::new_in(dir).map_err(|e| format!("creating temp file: {e}"))?.into_parts();
    std::io::copy(&mut response.body_mut().as_reader(), &mut file).map_err(|e| format!("saving file: {e}"))?;
    file.flush().map_err(|e| format!("flushing file: {e}"))?;
    drop(file);

    let safe = sanitize_filename(name);
    let safe_path = Path::new(&safe);
    let stem = safe_path.file_stem().unwrap_or_default().to_string_lossy();
    let ext = safe_path.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    for n in 1u32.. {
        let candidate = if n == 1 { dir.join(&safe) } else { dir.join(format!("{stem} ({n}){ext}")) };
        match temp.persist_noclobber(&candidate) {
            Ok(()) => return Ok(candidate),
            // Opened before and not changed since: that copy will do, or every click would leave another.
            Err(e) if e.error.kind() == std::io::ErrorKind::AlreadyExists => {
                if same_content(&e.path, &candidate) {
                    return Ok(candidate);
                }
                temp = e.path;
            }
            Err(e) => return Err(format!("saving file: {}", e.error)),
        }
    }
    unreachable!()
}

fn same_content(a: &Path, b: &Path) -> bool {
    let len = |p: &Path| p.metadata().map(|m| m.len()).ok();
    len(a).is_some() && len(a) == len(b) && matches!((std::fs::read(a), std::fs::read(b)), (Ok(a), Ok(b)) if a == b)
}

/// Whether the saved attachment's extension marks an executable, installer, script, or shortcut
/// that must be revealed in its folder instead of launched directly when clicked.
fn is_executable_attachment(path: &Path) -> bool {
    let Some(ext) = path.extension().and_then(|e| e.to_str()) else {
        return false;
    };
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "exe"
            | "msi"
            | "msp"
            | "msu"
            | "com"
            | "scr"
            | "pif"
            | "cpl"
            | "dll"
            | "bat"
            | "cmd"
            | "ps1"
            | "psm1"
            | "psd1"
            | "vbs"
            | "vbe"
            | "js"
            | "jse"
            | "wsf"
            | "wsh"
            | "hta"
            | "lnk"
            | "url"
            | "reg"
            | "inf"
            | "msc"
            | "jar"
            | "appx"
            | "msix"
            | "app"
            | "command"
            | "pkg"
            | "mpkg"
            | "dmg"
            | "action"
            | "workflow"
            | "scpt"
            | "applescript"
            | "terminal"
            | "tool"
            | "osx"
            | "webloc"
            | "fileloc"
            | "inetloc"
            | "mobileconfig"
            | "sh"
            | "bash"
            | "zsh"
            | "csh"
            | "ksh"
            | "fish"
            | "py"
            | "pyw"
            | "rb"
            | "pl"
            | "php"
            | "run"
            | "bin"
            | "elf"
            | "appimage"
            | "desktop"
    )
}

/// Fetches a non-image attachment from the active local core and opens it with the computer's default
/// app — or reveals it in its folder without running it when the final filename is a program/script.
#[tauri::command]
async fn open_file(app: tauri::AppHandle, file_id: u64, name: String) -> Result<String, String> {
    let path = tauri::async_runtime::spawn_blocking(move || {
        let dir = data_dir()?;
        let core = read_core(&dir).ok_or_else(|| "no running core".to_string())?;
        let dest = std::env::temp_dir().join("quattro-forum-files");
        fetch_core_file(&core, file_id, &name, &dest)
    })
    .await
    .map_err(|e| e.to_string())??;
    let shown = path.to_string_lossy().into_owned();
    if is_executable_attachment(&path) {
        app.opener().reveal_item_in_dir(&path).map_err(|e| e.to_string())?;
    } else {
        app.opener().open_path(&shown, None::<&str>).map_err(|e| e.to_string())?;
    }
    Ok(shown)
}

fn show_main(app: &tauri::AppHandle) {
    #[cfg(target_os = "macos")]
    let _ = app.show();
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
        #[cfg(windows)]
        background::set_page_visible(app, true);
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut context = tauri::generate_context!();
    for window in &mut context.config_mut().app.windows {
        window.title = NAME.into();
    }
    if let Some(which) = apart() {
        let identifier = &mut context.config_mut().identifier;
        *identifier = format!("{identifier}.{which}");
    }
    #[cfg(windows)]
    {
        if let Some((project, post)) = std::env::args_os().nth(1).and_then(|a| notify::linked_post(a.to_str()?))
            && let Some(main) = context.config_mut().app.windows.iter_mut().find(|w| w.label == "main")
        {
            main.url = tauri::WebviewUrl::App(format!("{project}/{post}").into());
        }
    }
    let builder = tauri::Builder::default();
    #[cfg(any(windows, target_os = "macos"))]
    let builder = builder.on_window_event(background::on_window_event);
    builder
        .setup(|app| {
            #[cfg(any(windows, target_os = "macos"))]
            background::install(app.handle())?;
            notify::install(app.handle());
            Ok(())
        })
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            #[cfg(windows)]
            if let Some((project, post)) = _args.get(1).and_then(|arg| notify::linked_post(arg)) {
                return notify::activate_post(app, project, post);
            }
            show_main(app);
        }))
        .plugin(tauri_plugin_dialog::init())
        // (links in texts open in the browser: its script takes clicks on `target="_blank"`)
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .invoke_handler(tauri::generate_handler![
            ensure_core,
            clipboard::clipboard_files,
            notify::send_notification,
            notify::take_clicked_post,
            notify::allow_notifications,
            open_file,
        ])
        .build(context)
        .expect("error while building Quattro Next")
        .run(|_app, _event| {
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { has_visible_windows: false, .. } = _event {
                show_main(_app);
            }
        });
}

#[cfg(test)]
mod tests {
    use std::net::TcpListener;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicBool, Ordering};

    use super::*;

    fn start_mock_core(token: &str) -> (u16, Arc<AtomicBool>, std::thread::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let quit_called = Arc::new(AtomicBool::new(false));
        let stop = Arc::clone(&quit_called);
        let expected_auth = format!("authorization: bearer {token}");
        let handle = std::thread::spawn(move || {
            listener.set_nonblocking(true).unwrap();
            let deadline = Instant::now() + Duration::from_secs(10);
            while !stop.load(Ordering::SeqCst) && Instant::now() < deadline {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        // (on Windows it is non-blocking like its listener: the request may not be there yet)
                        let _ = stream.set_nonblocking(false);
                        let _ = stream.set_read_timeout(Some(Duration::from_secs(1)));
                        let mut buf = [0u8; 1024];
                        let n = stream.read(&mut buf).unwrap_or(0);
                        let req = String::from_utf8_lossy(&buf[..n]);
                        let authorized = req.lines().any(|l| l.trim().eq_ignore_ascii_case(&expected_auth));
                        let first = req.lines().next().unwrap_or("");
                        if !authorized {
                            let _ = stream.write_all(b"HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n");
                        } else if first.starts_with("POST /quit ") {
                            stop.store(true, Ordering::SeqCst);
                            let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}");
                        } else if first.starts_with("GET /health ") {
                            let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n");
                        } else {
                            let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n");
                        }
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        std::thread::sleep(Duration::from_millis(10));
                    }
                    Err(_) => break,
                }
            }
        });
        (port, quit_called, handle)
    }

    fn write_core_json(dir: &Path, port: u16, token: &str, version: &str) {
        let core = Core {
            url: format!("http://127.0.0.1:{port}"),
            token: token.to_string(),
            version: version.to_string(),
            pid: 1,
        };
        std::fs::write(dir.join("core.json"), serde_json::to_string(&core).unwrap()).unwrap();
    }

    #[test]
    fn an_app_with_its_own_data_folder_is_apart() {
        let dir = tempfile::tempdir().unwrap();
        let usual = dir.path().join(".quattro-forum");
        assert_eq!(apart_at(&usual, &usual), None);
        let own = dir.path().join("Own");
        let before = apart_at(&own, &usual);
        std::fs::create_dir(&own).unwrap();
        assert!(before.is_some());
        assert_eq!(apart_at(&own, &usual), before, "the same once the folder is there");
        assert_eq!(apart_at(&dir.path().join("Own").join("..").join("Own"), &usual), before);
        assert_ne!(apart_at(&dir.path().join("other"), &usual), before);
    }

    #[test]
    fn reuses_running_core_of_same_version() {
        let dir = tempfile::tempdir().unwrap();
        let (port, quit_called, handle) = start_mock_core("tok-1");
        write_core_json(dir.path(), port, "tok-1", "0.2.0");

        let spawned = AtomicBool::new(false);
        let target = ensure_core_in(dir.path(), "0.2.0", |_| {
            spawned.store(true, Ordering::SeqCst);
            Err("should not spawn".into())
        })
        .unwrap();

        assert_eq!(target, CoreTarget { url: format!("http://127.0.0.1:{port}"), token: "tok-1".into() });
        assert!(!spawned.load(Ordering::SeqCst));
        assert!(!quit_called.load(Ordering::SeqCst));

        quit_called.store(true, Ordering::SeqCst);
        let _ = handle.join();
    }

    #[test]
    fn quits_old_version_and_starts_new_core() {
        let dir = tempfile::tempdir().unwrap();
        let (old_port, old_quit, old_handle) = start_mock_core("old-tok");
        write_core_json(dir.path(), old_port, "old-tok", "0.1.99");

        let (new_port, new_quit, new_handle) = start_mock_core("new-tok");
        let target = ensure_core_in(dir.path(), "0.2.0", |d| {
            // Simulate the newly spawned core publishing its core.json.
            write_core_json(d, new_port, "new-tok", "0.2.0");
            // Return a quick-exiting benign child (exits 0).
            if cfg!(windows) {
                Command::new("cmd").args(["/C", "exit", "0"]).spawn().map_err(|e| e.to_string())
            } else {
                Command::new("true").spawn().map_err(|e| e.to_string())
            }
        })
        .unwrap();

        assert!(old_quit.load(Ordering::SeqCst), "old core must receive POST /quit");
        assert_eq!(target, CoreTarget { url: format!("http://127.0.0.1:{new_port}"), token: "new-tok".into() });

        new_quit.store(true, Ordering::SeqCst);
        let _ = old_handle.join();
        let _ = new_handle.join();
    }

    #[test]
    fn installs_and_replaces_core_binary_copy() {
        let dir = tempfile::tempdir().unwrap();
        let bin = dir.path().join("bin");
        let v1 = dir.path().join("v1/quattro.exe");
        let v2 = dir.path().join("v2/quattro.exe");
        std::fs::create_dir_all(v1.parent().unwrap()).unwrap();
        std::fs::create_dir_all(v2.parent().unwrap()).unwrap();
        std::fs::write(&v1, b"core-v1").unwrap();
        std::fs::write(&v2, b"core-v2").unwrap();

        let copy = install_core_binary(&bin, &v1).unwrap();
        assert_eq!(std::fs::read(&copy).unwrap(), b"core-v1");

        let copy2 = install_core_binary(&bin, &v2).unwrap();
        assert_eq!(copy2, copy);
        assert_eq!(std::fs::read(&copy2).unwrap(), b"core-v2");
    }

    #[test]
    fn strips_all_legacy_quattro_env_vars_except_forum() {
        assert!(is_legacy_quattro_env("QUATTRO_HOME"));
        assert!(is_legacy_quattro_env("QUATTRO_GROUP"));
        assert!(is_legacy_quattro_env("QUATTRO_MEMBER"));
        assert!(is_legacy_quattro_env("quattro_token"));
        assert!(!is_legacy_quattro_env("QUATTRO_FORUM_HOME"));
        assert!(!is_legacy_quattro_env("QUATTRO_FORUM_URL"));
        assert!(!is_legacy_quattro_env("QUATTRO_FORUM_SESSION"));
        assert!(!is_legacy_quattro_env("PATH"));
    }

    #[test]
    fn errors_when_old_version_does_not_quit_in_time() {
        let dir = tempfile::tempdir().unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let stop = Arc::new(AtomicBool::new(false));
        let stop_flag = Arc::clone(&stop);
        // Stubborn old core: answers /health with 200 even after /quit.
        let handle = std::thread::spawn(move || {
            listener.set_nonblocking(true).unwrap();
            let deadline = Instant::now() + Duration::from_secs(5);
            while !stop_flag.load(Ordering::SeqCst) && Instant::now() < deadline {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        // (on Windows it is non-blocking like its listener: the request may not be there yet)
                        let _ = stream.set_nonblocking(false);
                        let _ = stream.set_read_timeout(Some(Duration::from_secs(1)));
                        let mut buf = [0u8; 512];
                        let _ = stream.read(&mut buf);
                        let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n");
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        std::thread::sleep(Duration::from_millis(10));
                    }
                    Err(_) => break,
                }
            }
        });
        write_core_json(dir.path(), port, "stuck-tok", "0.1.99");

        let spawned = AtomicBool::new(false);
        let res =
            ensure_core_with_timeouts(dir.path(), "0.2.0", Duration::from_millis(150), Duration::from_secs(1), |_| {
                spawned.store(true, Ordering::SeqCst);
                Err("should not spawn while old core is still alive".into())
            });
        assert!(res.is_err());
        assert!(!spawned.load(Ordering::SeqCst));

        stop.store(true, Ordering::SeqCst);
        let _ = handle.join();
    }

    #[test]
    fn refuses_old_version_when_spawned_child_exits_zero() {
        let dir = tempfile::tempdir().unwrap();
        let (stale_port, stale_stop, stale_handle) = start_mock_core("stale-tok");

        let res =
            ensure_core_with_timeouts(dir.path(), "0.2.0", Duration::from_millis(200), Duration::from_secs(2), |d| {
                // Simulate a stale old-version core.json still present when child exits 0.
                write_core_json(d, stale_port, "stale-tok", "0.1.99");
                if cfg!(windows) {
                    Command::new("cmd").args(["/C", "exit", "0"]).spawn().map_err(|e| e.to_string())
                } else {
                    Command::new("true").spawn().map_err(|e| e.to_string())
                }
            });
        assert!(res.is_err(), "must never silently return a core of another version");

        stale_stop.store(true, Ordering::SeqCst);
        let _ = stale_handle.join();
    }

    #[test]
    fn fetches_core_file_with_sanitized_unique_name_and_rejects_remote_host() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = std::thread::spawn(move || {
            for _ in 0..3 {
                let (mut stream, _) = listener.accept().unwrap();
                let mut buf = [0u8; 1024];
                let n = stream.read(&mut buf).unwrap();
                let req = String::from_utf8_lossy(&buf[..n]);
                assert!(req.starts_with("GET /file/7?token=tok-f "));
                assert!(req.to_ascii_lowercase().contains("authorization: bearer tok-f"));
                let body = b"hello attachment";
                let resp = format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len());
                stream.write_all(resp.as_bytes()).unwrap();
                stream.write_all(body).unwrap();
            }
        });

        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("report_1.pdf"), b"existing").unwrap();
        let core =
            Core { url: format!("http://127.0.0.1:{port}"), token: "tok-f".into(), version: "0.2.0".into(), pid: 1 };
        let saved = fetch_core_file(&core, 7, "../../report:1.pdf", dir.path()).unwrap();
        assert_eq!(saved.file_name().unwrap(), "report_1 (2).pdf");
        assert_eq!(std::fs::read(&saved).unwrap(), b"hello attachment");
        // Opened again: the same copy. Changed by the boss meanwhile: that one is left alone.
        assert_eq!(fetch_core_file(&core, 7, "../../report:1.pdf", dir.path()).unwrap(), saved);
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 2);
        std::fs::write(&saved, b"edited").unwrap();
        let third = fetch_core_file(&core, 7, "../../report:1.pdf", dir.path()).unwrap();
        assert_eq!(third.file_name().unwrap(), "report_1 (3).pdf");
        assert_eq!(std::fs::read(&saved).unwrap(), b"edited");
        server.join().unwrap();

        let bad =
            Core { url: "http://example.com:8080".into(), token: "tok-f".into(), version: "0.2.0".into(), pid: 1 };
        assert!(fetch_core_file(&bad, 7, "a.txt", dir.path()).is_err());
    }

    #[test]
    fn executable_attachments_are_revealed_not_run() {
        for risky in [
            "setup.exe",
            "SETUP.EXE",
            "setup (2).exe",
            "installer.msi",
            "run.bat",
            "run.cmd",
            "script.ps1",
            "macro.vbs",
            "app.js",
            "shortcut.lnk",
            "tweaks.reg",
            "Quattro.app",
            "start.command",
            "install.pkg",
            "disk.dmg",
            "site.webloc",
            "place.fileloc",
            "server.inetloc",
            "Wi-Fi.MOBILECONFIG",
            "deploy.sh",
            "tool.py",
        ] {
            assert!(is_executable_attachment(Path::new(risky)), "expected {risky} to be revealed, not run");
        }

        for safe in ["report.pdf", "photo.png", "notes.txt", "README", "spec.md", "data.json", "archive.zip"] {
            assert!(!is_executable_attachment(Path::new(safe)), "expected {safe} to open directly");
        }
    }
}
