//! Desktop notifications that lead somewhere: a click brings the window up and opens the thread at
//! the message. Our own instead of Tauri's plugin, which on Windows no longer hears a click once the
//! notification has moved to the notification centre (after about five seconds), and on macOS holds a
//! thread and a timer for each notification nobody has dismissed.

use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

#[cfg(target_os = "macos")]
#[path = "notify_mac.rs"]
mod system;
#[cfg(windows)]
#[path = "notify_windows.rs"]
mod system;
#[cfg(not(any(windows, target_os = "macos")))]
mod system {
    pub fn install(_: &tauri::AppHandle) {}
    pub fn show(_: &tauri::AppHandle, _: &super::Notice) -> Result<(), String> {
        Ok(())
    }
}

/// Tells the page that a notification was clicked; it then asks which (`clicked_notification`).
const EVENT: &str = "notification-clicked";

/// The message a notification is about. It travels with the notification as text, and comes back
/// with the click, also in a later run of the app.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Place {
    group: i64,
    message: i64,
}

#[derive(Deserialize)]
pub struct Notice {
    title: String,
    body: String,
    sound: bool,
    place: Place,
}

/// The last click the page has not followed yet: one that started the app comes before the page.
static CLICKED: Mutex<Option<Place>> = Mutex::new(None);

pub fn install(app: &AppHandle) {
    system::install(app);
}

#[tauri::command(async)]
pub fn notify(app: AppHandle, notice: Notice) -> Result<(), String> {
    system::show(&app, &notice)
}

#[tauri::command]
pub fn clicked_notification() -> Option<Place> {
    CLICKED.lock().ok()?.take()
}

/// `place`: the text that travelled with the notification.
fn clicked(app: &AppHandle, place: &str) {
    if let (Ok(place), Ok(mut clicked)) = (serde_json::from_str(place), CLICKED.lock()) {
        *clicked = Some(place);
    }
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
    let _ = app.emit(EVENT, ());
}
