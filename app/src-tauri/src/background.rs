//! Keep the main webview and its post subscription alive when the window closes.

use std::path::PathBuf;
use std::sync::Mutex;

use tauri::{AppHandle, Manager, Window, WindowEvent};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

use super::{NAME, data_dir};

enum Hint {
    First,
    Showing,
    Seen,
}

struct CloseHint {
    marker: Option<PathBuf>,
    state: Mutex<Hint>,
}

impl CloseHint {
    fn load(dir: Option<PathBuf>) -> Self {
        let marker = dir.map(|d| d.join("window-close-hint-seen"));
        let seen = marker.as_ref().is_some_and(|p| p.is_file());
        Self { marker, state: Mutex::new(if seen { Hint::Seen } else { Hint::First }) }
    }

    fn acknowledge(&self) {
        if let Some(path) = &self.marker
            && let Some(dir) = path.parent()
            && std::fs::create_dir_all(dir).is_ok()
        {
            let _ = std::fs::write(path, []);
        }
        *self.state.lock().unwrap() = Hint::Seen;
    }
}

fn chinese() -> bool {
    sys_locale::get_locale().is_some_and(|l| l.to_ascii_lowercase().starts_with("zh"))
}

pub fn install(app: &AppHandle) -> tauri::Result<()> {
    #[cfg(windows)]
    install_tray(app)?;
    #[cfg(target_os = "macos")]
    mac::hide_after_full_screen(app);
    #[cfg(target_os = "macos")]
    app.on_menu_event(|app, event| {
        if matches!(event.id().as_ref(), "settings" | "new-post") {
            super::show_main(app);
        }
    });
    app.manage(CloseHint::load(data_dir().ok()));
    Ok(())
}

#[cfg(windows)]
fn install_tray(app: &AppHandle) -> tauri::Result<()> {
    use tauri::menu::{Menu, MenuItem};
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};

    let (open, quit) = if chinese() {
        (format!("打开 {NAME}"), format!("退出 {NAME}（成员继续工作）"))
    } else {
        (format!("Open {NAME}"), format!("Quit {NAME} (members keep working)"))
    };
    let open = MenuItem::with_id(app, "tray-open", open, true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "tray-quit", quit, true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &quit])?;
    TrayIconBuilder::new()
        .icon(app.default_window_icon().expect("bundled app icon").clone())
        .tooltip(NAME)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "tray-open" => super::show_main(app),
            "tray-quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|icon, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                super::show_main(icon.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}

/// Tells the page whether it can be seen. WebView2 does not find out by itself that its window is hidden or
/// minimised: the page went on drawing, and took what came for seen.
#[cfg(windows)]
pub fn set_page_visible(app: &AppHandle, visible: bool) {
    let Some(main) = app.get_webview_window("main") else { return };
    let page: &tauri::Webview = main.as_ref();
    let _ = if visible { page.show() } else { page.hide() };
    // (hidden, it lost the keyboard)
    if visible && main.is_focused().unwrap_or(false) {
        let _ = page.set_focus();
    }
}

fn hide(window: &Window) {
    #[cfg(target_os = "macos")]
    mac::hide(window);
    #[cfg(not(target_os = "macos"))]
    let _ = window.hide();
    #[cfg(windows)]
    set_page_visible(window.app_handle(), false);
}

#[cfg(target_os = "macos")]
mod mac {
    #![allow(unsafe_code)]

    use std::ptr::NonNull;
    use std::sync::atomic::{AtomicBool, Ordering};

    use block2::RcBlock;
    use objc2_app_kit::NSWindowDidExitFullScreenNotification;
    use objc2_foundation::{NSNotification, NSNotificationCenter};

    use super::*;

    static HIDE_NEXT: AtomicBool = AtomicBool::new(false);

    /// Hides the whole app, as ⌘H does: macOS 27 was seen to quit an app whose last window is hidden by itself.
    /// A hidden full-screen window leaves a black screen behind, so it leaves full screen first.
    pub fn hide(window: &Window) {
        if window.is_fullscreen().unwrap_or(false) {
            HIDE_NEXT.store(true, Ordering::Relaxed);
            let _ = window.set_fullscreen(false);
        } else {
            let _ = window.app_handle().hide();
        }
    }

    /// Leaving full screen is animated; only this notification tells when it is over.
    pub fn hide_after_full_screen(app: &AppHandle) {
        let app = app.clone();
        let left = RcBlock::new(move |_: NonNull<NSNotification>| {
            if HIDE_NEXT.swap(false, Ordering::Relaxed) {
                let _ = app.hide();
            }
        });
        // SAFETY: AppKit posts it on the main thread, and the block only holds the `Send` app handle.
        // The center keeps the block until process exit.
        unsafe {
            NSNotificationCenter::defaultCenter().addObserverForName_object_queue_usingBlock(
                Some(NSWindowDidExitFullScreenNotification),
                None,
                None,
                &left,
            );
        }
    }
}

pub fn on_window_event(window: &Window, event: &WindowEvent) {
    #[cfg(windows)]
    if let WindowEvent::Resized(_) = event {
        use std::sync::atomic::{AtomicBool, Ordering};
        static MINIMIZED: AtomicBool = AtomicBool::new(false);
        let minimized = window.is_minimized().unwrap_or(false);
        if window.label() == "main" && MINIMIZED.swap(minimized, Ordering::Relaxed) != minimized {
            set_page_visible(window.app_handle(), !minimized);
        }
    }
    let WindowEvent::CloseRequested { api, .. } = event else { return };
    if window.label() != "main" {
        return;
    }
    api.prevent_close();
    let hint = window.state::<CloseHint>();
    let mut state = hint.state.lock().unwrap();
    match *state {
        Hint::Seen => {
            drop(state);
            hide(window);
        }
        Hint::Showing => {}
        Hint::First => {
            *state = Hint::Showing;
            drop(state);
            let message = match (cfg!(windows), chinese()) {
                (true, true) => {
                    "窗口将收进系统托盘。成员会继续工作，你仍会收到已开启的通知。点击托盘图标可重新打开窗口。"
                        .to_string()
                }
                (true, false) => {
                    format!(
                        "{NAME} will stay in the system tray. Members keep working and your enabled notifications continue. Click the tray icon to reopen the window."
                    )
                }
                (false, true) => {
                    format!("关窗后，成员会继续工作，你仍会收到已开启的通知。点击程序坞中的 {NAME} 可重新打开窗口。")
                }
                (false, false) => {
                    format!(
                        "Members keep working and your enabled notifications continue after you close the window. Click {NAME} in the Dock to reopen it."
                    )
                }
            };
            let main = window.clone();
            let ok = MessageDialogButtons::OkCustom(if chinese() { "好" } else { "OK" }.into());
            window.dialog().message(message).title(NAME).buttons(ok).parent(window).show(move |_| {
                main.state::<CloseHint>().acknowledge();
                hide(&main);
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn first_close_hint_is_remembered_across_launches() {
        let dir = tempfile::tempdir().unwrap();
        let load = || CloseHint::load(Some(dir.path().join("profile")));
        let first = load();
        assert!(matches!(*first.state.lock().unwrap(), Hint::First));
        first.acknowledge();
        assert!(matches!(*first.state.lock().unwrap(), Hint::Seen));
        assert!(matches!(*load().state.lock().unwrap(), Hint::Seen));
    }
}
