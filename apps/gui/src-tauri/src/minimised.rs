//! A minimised window draws nothing (Windows). WebView2 is not told by the system that its window is
//! minimised: the page still counts as visible and goes on drawing at the full rate of the screen.
//! Microsoft asks the app to say so itself (`ICoreWebView2Controller::IsVisible`), and wry does not.
//!
//! Only that property is set. Tauri's own `Webview::hide` and `show` also hide and show the child
//! window, which flickers when the window comes back (tauri#9465).

use std::sync::atomic::{AtomicBool, Ordering};

use tauri::{Manager, Window, WindowEvent};

/// What WebView2 was told last: a window being resized by hand does not tell it again each time.
static SHOWN: AtomicBool = AtomicBool::new(true);

pub fn follow(window: &Window, event: &WindowEvent) {
    // minimising and coming back both arrive as a new size; the focus is a second chance to come back
    if !matches!(event, WindowEvent::Resized(_) | WindowEvent::Focused(true)) {
        return;
    }
    // a window that cannot answer stays visible: drawing for nothing is better than an empty window
    let shown = !window.is_minimized().unwrap_or(false);
    if SHOWN.swap(shown, Ordering::Relaxed) == shown {
        return;
    }
    if let Some(webview) = window.get_webview_window(window.label()) {
        let _ = webview.with_webview(move |w| {
            // SAFETY: the controller is this window's own, used on the main thread, where this runs.
            #[expect(unsafe_code, reason = "WebView2 only exposes visibility through its COM controller")]
            let _ = unsafe { w.controller().SetIsVisible(shown) };
        });
    }
}
