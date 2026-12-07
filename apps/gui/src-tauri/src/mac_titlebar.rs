//! macOS title bar: the native traffic lights sit in the app's own header, centred on it.
//!
//! Tauri's `trafficLightPosition` cannot do this reliably: it sets only the height of the title bar
//! strip and the buttons' x, never their y, and re-applies it only when its view redraws, so AppKit's
//! layout passes put the buttons back at their default spot (tauri-apps/wry#1747). Here the buttons
//! are placed explicitly and placed again whenever AppKit moves them (their frame-change
//! notifications). Where the last button really ends is sent to the web UI, which starts the header
//! content after it.

#![allow(unsafe_code)]

use std::ptr::NonNull;
use std::sync::atomic::{AtomicU64, Ordering};

use block2::RcBlock;
use objc2::rc::Retained;
use objc2_app_kit::{NSView, NSViewFrameDidChangeNotification, NSWindow, NSWindowButton, NSWindowStyleMask};
use objc2_foundation::{NSNotification, NSNotificationCenter, NSPoint};
use tauri::{AppHandle, Emitter, Manager, Runtime, Window};

/// Height of the web UI's title bar (`--titlebar-h` in apps/gui/src/styles/tokens.css).
const BAR_HEIGHT: f64 = 44.0;
/// Distance from the window's left edge to the close button.
const LEFT: f64 = 16.0;
/// Event carrying the header inset (logical px) to the web UI.
const EVENT: &str = "titlebar-inset";

/// Where the traffic lights end, from the window's left edge (logical px; 0 while they are hidden,
/// as in full screen). f64 bits.
static INSET: AtomicU64 = AtomicU64::new(0);

/// The current header inset, for the web UI when it starts.
#[tauri::command]
pub fn titlebar_inset() -> f64 {
    f64::from_bits(INSET.load(Ordering::Relaxed))
}

fn ns_window<R: Runtime>(window: &Window<R>) -> Option<Retained<NSWindow>> {
    let ptr = window.ns_window().ok()?.cast::<NSWindow>();
    // SAFETY: Tauri hands out the window's live NSWindow; retaining it keeps it valid here.
    unsafe { Retained::retain(ptr) }
}

/// Places the buttons (only where they are not already) and returns where the last one ends.
fn place(window: &NSWindow) -> f64 {
    let buttons = [NSWindowButton::CloseButton, NSWindowButton::MiniaturizeButton, NSWindowButton::ZoomButton]
        .map(|b| window.standardWindowButton(b));
    let [Some(close), Some(mini), Some(zoom)] = &buttons else { return 0.0 };
    // In full screen AppKit shows the buttons in its own drop-down bar: leave them alone there.
    if window.styleMask().contains(NSWindowStyleMask::FullScreen) || close.isHiddenOrHasHiddenAncestor() {
        return 0.0;
    }
    // SAFETY: the buttons live in the title bar view, inside the title bar container.
    let Some(container) = (unsafe { close.superview().and_then(|v| v.superview()) }) else { return 0.0 };

    // the title bar strip spans the header's height, so the buttons can be centred on it
    let mut strip = container.frame();
    let top = window.frame().size.height - BAR_HEIGHT;
    if (strip.size.height - BAR_HEIGHT).abs() > 0.5 || (strip.origin.y - top).abs() > 0.5 {
        strip.size.height = BAR_HEIGHT;
        strip.origin.y = top;
        container.setFrame(strip);
    }
    let pitch = mini.frame().origin.x - close.frame().origin.x;
    for (i, button) in [close, mini, zoom].into_iter().enumerate() {
        let frame = button.frame();
        let at = NSPoint::new(LEFT + i as f64 * pitch, ((BAR_HEIGHT - frame.size.height) / 2.0).round());
        if (frame.origin.x - at.x).abs() > 0.5 || (frame.origin.y - at.y).abs() > 0.5 {
            button.setFrameOrigin(at);
        }
    }
    // where the zoom button really ends, in window coordinates
    let zoom_frame = zoom.convertRect_toView(zoom.bounds(), None);
    zoom_frame.origin.x + zoom_frame.size.width
}

/// Places the buttons and tells the web UI when their extent changed.
fn apply<R: Runtime>(app: &AppHandle<R>, window: &NSWindow) {
    let inset = place(window);
    if INSET.swap(inset.to_bits(), Ordering::Relaxed) != inset.to_bits() {
        let _ = app.emit(EVENT, inset);
    }
}

/// Puts the traffic lights in the header and keeps them there. Call once, on the main thread.
pub fn install<R: Runtime>(window: &Window<R>) {
    let Some(ns) = ns_window(window) else { return };
    apply(window.app_handle(), &ns);
    let Some(close) = ns.standardWindowButton(NSWindowButton::CloseButton) else { return };
    // SAFETY: as in `place`.
    let container = unsafe { close.superview().and_then(|v| v.superview()) };
    let app = window.app_handle().clone();
    let block = RcBlock::new(move |note: NonNull<NSNotification>| {
        // SAFETY: AppKit passes a valid notification; its object is one of the views observed below.
        let view = unsafe { note.as_ref() }.object();
        if let Some(window) = view.as_deref().and_then(|v| v.downcast_ref::<NSView>()).and_then(|v| v.window()) {
            apply(&app, &window);
        }
    });
    let center = NSNotificationCenter::defaultCenter();
    let views: Vec<Retained<NSView>> =
        [NSWindowButton::CloseButton, NSWindowButton::MiniaturizeButton, NSWindowButton::ZoomButton]
            .into_iter()
            .filter_map(|b| ns.standardWindowButton(b).map(Retained::into_super).map(Retained::into_super))
            .chain(container)
            .collect();
    for view in views {
        view.setPostsFrameChangedNotifications(true);
        // SAFETY: frame changes of these views are posted on the main thread, where the block runs
        // (no queue given); the observer lives as long as the app, so its token is leaked.
        let token = unsafe {
            center.addObserverForName_object_queue_usingBlock(
                Some(NSViewFrameDidChangeNotification),
                Some(&view),
                None,
                &block,
            )
        };
        std::mem::forget(token);
    }
}

/// Re-places the buttons after the window changed (resize, full screen on and off).
pub fn refresh<R: Runtime>(window: &Window<R>) {
    if let Some(ns) = ns_window(window) {
        apply(window.app_handle(), &ns);
    }
}
