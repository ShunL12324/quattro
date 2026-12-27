//! macOS title bar: the native traffic lights sit in the app's own header, centred on it.
//!
//! Tauri's `trafficLightPosition` cannot do this reliably: it sets only the height of the title bar
//! strip and the buttons' x, never their y, and re-applies it only when its view redraws, so AppKit's
//! layout passes put the buttons back at their default spot (tauri-apps/wry#1747). Here the buttons
//! are placed explicitly and placed again whenever AppKit moves them (their frame-change
//! notifications). Where the last button really ends is sent to the web UI, which starts the header
//! content after it.

use std::ffi::c_void;
use std::ptr::NonNull;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

use block2::RcBlock;
use objc2::rc::Retained;
use objc2_app_kit::{NSView, NSViewFrameDidChangeNotification, NSWindow, NSWindowButton, NSWindowStyleMask};
use objc2_foundation::{NSNotification, NSNotificationCenter, NSPoint, NSRect};
use tauri::{AppHandle, Emitter, Manager, Runtime, WebviewWindow, Window};

/// Height of the web UI's title bar (`--titlebar-h` in apps/gui/src/styles/tokens.css).
const BAR_HEIGHT: f64 = 44.0;
/// Distance from the window's left edge to the close button.
const LEFT: f64 = 16.0;
/// Event carrying the header inset (logical px) to the web UI.
const EVENT: &str = "titlebar-inset";

/// Where the traffic lights end, from the window's left edge (logical px; 0 while they are hidden,
/// as in full screen). f64 bits.
static INSET: AtomicU64 = AtomicU64::new(0);

/// Set while the buttons are being placed. Moving a button posts its frame-change notification
/// right away, which would place them again from inside the move; while AppKit lays the title bar
/// out (leaving full screen) a move does not stick, and that nesting never ended (stack overflow).
static PLACING: AtomicBool = AtomicBool::new(false);

/// Distance between two buttons' left edges, as AppKit first lays them out (f64 bits; 0 until
/// read). Read once: in the middle of AppKit's own layout (leaving full screen) the buttons can be
/// part moved, and a distance read then left them overlapping.
static PITCH: AtomicU64 = AtomicU64::new(0);

/// The current header inset, for the web UI when it starts.
#[tauri::command]
pub fn titlebar_inset() -> f64 {
    f64::from_bits(INSET.load(Ordering::Relaxed))
}

/// The NSWindow behind Tauri's raw handle.
#[expect(unsafe_code, reason = "Tauri supplies an unretained native window pointer")]
fn ns_window(handle: tauri::Result<*mut c_void>) -> Option<Retained<NSWindow>> {
    let ptr = handle.ok()?.cast::<NSWindow>();
    // SAFETY: Tauri hands out the window's live NSWindow; retaining it keeps it valid here.
    unsafe { Retained::retain(ptr) }
}

/// Places the buttons (only where they are not already) and returns where the last one ends.
#[expect(unsafe_code, reason = "positioning the window buttons requires traversing AppKit superviews")]
fn place(window: &NSWindow) -> f64 {
    let buttons = [NSWindowButton::CloseButton, NSWindowButton::MiniaturizeButton, NSWindowButton::ZoomButton]
        .map(|b| window.standardWindowButton(b));
    let [Some(close), Some(mini), Some(zoom)] = &buttons else { return 0.0 };
    // In full screen AppKit shows the buttons in its own drop-down bar: leave them alone there.
    if window.styleMask().contains(NSWindowStyleMask::FullScreen) || close.isHiddenOrHasHiddenAncestor() {
        return 0.0;
    }
    // SAFETY: the buttons live in the title bar view, inside the title bar container.
    let Some(bar) = (unsafe { close.superview() }) else { return 0.0 };
    // SAFETY: as above.
    let Some(container) = (unsafe { bar.superview() }) else { return 0.0 };
    let height = window.frame().size.height; // window coordinates: origin bottom left
    let size = close.frame().size;

    // the title bar strip, pinned to the top, reaches down past the centred buttons (AppKit clips
    // the buttons to it); it is only ever made taller, so it covers no more of the page than needed
    let reach = (BAR_HEIGHT / 2.0 + size.height / 2.0).ceil() + 1.0;
    let mut strip = container.frame();
    if strip.size.height < reach || (strip.origin.y + strip.size.height - height).abs() > 0.5 {
        strip.size.height = strip.size.height.max(reach);
        strip.origin.y = height - strip.size.height;
        container.setFrame(strip);
    }
    let pitch = match PITCH.load(Ordering::Relaxed) {
        0 => {
            let pitch = mini.frame().origin.x - close.frame().origin.x;
            PITCH.store(pitch.to_bits(), Ordering::Relaxed);
            pitch
        }
        bits => f64::from_bits(bits),
    };
    for (i, button) in [close, mini, zoom].into_iter().enumerate() {
        // the button's place in window coordinates, converted to its superview's (which may be
        // flipped or offset)
        let at = NSRect::new(
            NSPoint::new(LEFT + i as f64 * pitch, (height - BAR_HEIGHT / 2.0 - size.height / 2.0).round()),
            size,
        );
        let origin = bar.convertRect_fromView(at, None).origin;
        let frame = button.frame();
        if (frame.origin.x - origin.x).abs() > 0.5 || (frame.origin.y - origin.y).abs() > 0.5 {
            button.setFrameOrigin(origin);
        }
    }
    // where the zoom button really ends, in window coordinates
    let zoom_frame = zoom.convertRect_toView(zoom.bounds(), None);
    zoom_frame.origin.x + zoom_frame.size.width
}

/// Places the buttons and tells the web UI when their extent changed.
fn apply<R: Runtime>(app: &AppHandle<R>, window: &NSWindow) {
    if PLACING.swap(true, Ordering::Relaxed) {
        return;
    }
    let inset = place(window);
    PLACING.store(false, Ordering::Relaxed);
    if INSET.swap(inset.to_bits(), Ordering::Relaxed) != inset.to_bits() {
        let _ = app.emit(EVENT, inset);
    }
}

/// Puts the traffic lights in the header and keeps them there. Call once, on the main thread.
#[expect(unsafe_code, reason = "observe title bar layout changes through the native view hierarchy")]
pub fn install<R: Runtime>(window: &WebviewWindow<R>) {
    let Some(ns) = ns_window(window.ns_window()) else { return };
    apply(window.app_handle(), &ns);
    let Some(close) = ns.standardWindowButton(NSWindowButton::CloseButton) else { return };
    // SAFETY: as in `place`.
    let container = unsafe { close.superview().and_then(|v| v.superview()) };
    let app = window.app_handle().clone();
    // Always the app's window, not the window the moved button is in: in full screen AppKit shows
    // the buttons in its own title bar window, which is not in full screen itself, so placing them
    // there moved two of them out of line (they are AppKit's to place in full screen).
    let main = ns.clone();
    let block = RcBlock::new(move |_: NonNull<NSNotification>| apply(&app, &main));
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
        #[expect(clippy::mem_forget, reason = "dropped, it would stop watching; the window lives as long as the app")]
        std::mem::forget(token);
    }
}

/// Re-places the buttons after the window changed (resize, full screen on and off).
pub fn refresh<R: Runtime>(window: &Window<R>) {
    if let Some(ns) = ns_window(window.ns_window()) {
        apply(window.app_handle(), &ns);
    }
}
