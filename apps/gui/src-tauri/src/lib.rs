//! Desktop shell: hosts the web UI and makes sure a quattro daemon is
//! running. The daemon outlives the window, so agents keep working when
//! the app is closed.

use std::net::{SocketAddr, TcpStream};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use serde_json::json;

const DEFAULT_PORT: u16 = 47821;

/// An error the app shows in its own language: its code and values beside the English text (read
/// by ApiError in apps/gui/src/lib/api.ts, translated from the errors namespace).
fn coded(code: &str, params: serde_json::Value, message: &str) -> String {
    json!({ "error": message, "code": code, "params": params }).to_string()
}

fn port() -> u16 {
    std::env::var("QUATTRO_PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(DEFAULT_PORT)
}

fn alive(port: u16) -> bool {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    TcpStream::connect_timeout(&addr, Duration::from_millis(300)).is_ok()
}

/// The `quattro` binary: next to this app first, then on PATH.
fn find_quattro() -> Option<PathBuf> {
    let exe = if cfg!(windows) { "quattro.exe" } else { "quattro" };
    let beside = std::env::current_exe().ok()?.parent()?.join(exe);
    if beside.is_file() {
        return Some(beside);
    }
    std::env::split_paths(&std::env::var_os("PATH")?).map(|d| d.join(exe)).find(|p| p.is_file())
}

fn spawn_daemon(port: u16) -> Result<(), String> {
    let bin = find_quattro().ok_or_else(|| {
        coded("daemon_bin_missing", json!({}), "the quattro binary was not found next to the app or on PATH")
    })?;
    let home = std::env::var_os("QUATTRO_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::home_dir().map(|h| h.join(".quattro")))
        .ok_or("no home directory")?;
    std::fs::create_dir_all(&home).map_err(|e| e.to_string())?;
    let log = std::fs::File::create(home.join("daemon.log")).map_err(|e| e.to_string())?;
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
    })?;
    Ok(())
}

/// Returns the daemon's URL, starting the daemon if it is not running.
#[tauri::command]
async fn ensure_daemon() -> Result<String, String> {
    let port = port();
    let url = format!("http://127.0.0.1:{port}");
    if alive(port) {
        return Ok(url);
    }
    spawn_daemon(port)?;
    let deadline = Instant::now() + Duration::from_secs(8);
    while Instant::now() < deadline {
        if alive(port) {
            return Ok(url);
        }
        std::thread::sleep(Duration::from_millis(150));
    }
    Err(coded(
        "daemon_timeout",
        json!({ "port": port }),
        &format!("the daemon did not come up on port {port}; see ~/.quattro/daemon.log"),
    ))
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
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![ensure_daemon])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
