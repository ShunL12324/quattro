//! Native desktop notifications with click-to-focus and navigation on Windows and macOS.
//!
//! When the boss clicks a notification, the main window is unminimized and focused, and a
//! `"notify-open"` event `{ project, postN }` is emitted so the frontend opens that post.

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct NotifyOpen {
    project: i64,
    post_n: i64,
}

pub(super) fn activate_post(app: &AppHandle, project: i64, post_n: i64) {
    super::show_main(app);
    let _ = app.emit("notify-open", NotifyOpen { project, post_n });
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn format_notification_id(project: i64, post_n: i64, seq: u64) -> String {
    format!("quattro-post-{project}-{post_n}-{seq}")
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn parse_notification_id(id: &str) -> Option<(i64, i64)> {
    let rest = id.strip_prefix("quattro-post-")?;
    let mut parts = rest.split('-');
    let project: i64 = parts.next()?.parse().ok()?;
    let post_n: i64 = parts.next()?.parse().ok()?;
    let _seq: u64 = parts.next()?.parse().ok()?;
    if parts.next().is_some() || project <= 0 || post_n <= 0 {
        return None;
    }
    Some((project, post_n))
}

#[cfg_attr(not(windows), allow(dead_code))]
fn escape_xml(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            c if c.is_control() && c != '\n' && c != '\t' => {}
            c => out.push(c),
        }
    }
    out
}

#[cfg_attr(not(windows), allow(dead_code))]
fn toast_xml(title: &str, body: &str, destination: Option<(i64, i64)>) -> String {
    let title = escape_xml(title);
    let body = escape_xml(body);
    let activation = destination.map_or_else(String::new, |(project, post_n)| {
        format!(r#" activationType="protocol" launch="quattro-forum://post/{project}/{post_n}""#)
    });
    format!(
        "<toast{activation}><visual><binding template=\"ToastGeneric\"><text>{title}</text><text>{body}</text></binding></visual></toast>"
    )
}

/// Accept only the numeric post addresses emitted by installed Windows builds.
#[cfg(any(windows, test))]
pub fn linked_post(arg: &str) -> Option<(i64, i64)> {
    let (project, post) = arg.strip_prefix("quattro-forum://post/")?.split_once('/')?;
    let (project, post) = (project.parse().ok()?, post.parse().ok()?);
    (project > 0 && post > 0).then_some((project, post))
}

/// Registers any platform notification click handler during app setup.
pub fn install(app: &AppHandle) {
    platform::install(app);
}

#[tauri::command]
pub fn send_notification(app: AppHandle, title: String, body: String, project: i64, post_n: i64) -> Result<(), String> {
    if let Some(window) = app.get_webview_window("main")
        && window.is_visible().unwrap_or(false)
        && !window.is_minimized().unwrap_or(false)
        && window.is_focused().unwrap_or(false)
    {
        return Ok(());
    }
    platform::send(&app, &title, &body, project, post_n)
}

#[cfg(windows)]
mod platform {
    use windows::Data::Xml::Dom::XmlDocument;
    use windows::Foundation::TypedEventHandler;
    use windows::UI::Notifications::{ToastNotification, ToastNotificationManager};
    use windows::core::{HSTRING, h};

    use super::*;

    const APP_AUMID: &HSTRING = h!("app.quattro.forum");
    // Dev fallback when running unbundled (`cargo run` / `pnpm tauri dev`) without an installed Start Menu shortcut.
    const DEV_AUMID: &HSTRING = h!("{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe");

    pub fn install(_app: &AppHandle) {}

    pub fn send(app: &AppHandle, title: &str, body: &str, project: i64, post_n: i64) -> Result<(), String> {
        let doc = XmlDocument::new().map_err(|e| e.to_string())?;
        // Installed builds register the protocol with Windows, so history entries keep their target.
        // Unbundled development builds use the in-process click handler.
        let destination = (!tauri::is_dev()).then_some((project, post_n));
        let xml = HSTRING::from(toast_xml(title, body, destination));
        doc.LoadXml(&xml).map_err(|e| e.to_string())?;
        let toast = ToastNotification::CreateToastNotification(&doc).map_err(|e| e.to_string())?;

        if destination.is_none() {
            let app_clone = app.clone();
            toast
                .Activated(&TypedEventHandler::new(move |_, _| {
                    activate_post(&app_clone, project, post_n);
                    Ok(())
                }))
                .map_err(|e| e.to_string())?;
        }

        let show = |aumid: &HSTRING| -> windows::core::Result<()> {
            let notifier = ToastNotificationManager::CreateToastNotifierWithId(aumid)?;
            notifier.Show(&toast)
        };
        show(APP_AUMID).or_else(|_| show(DEV_AUMID)).map_err(|e| e.to_string())?;
        Ok(())
    }
}

#[cfg(target_os = "macos")]
mod platform {
    #![allow(unsafe_code)]

    use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

    use block2::RcBlock;
    use objc2::rc::Retained;
    use objc2::runtime::{Bool, ProtocolObject};
    use objc2::{AnyThread, DefinedClass, MainThreadMarker, define_class, msg_send};
    use objc2_app_kit::NSApplication;
    use objc2_foundation::{NSBundle, NSError, NSObject, NSObjectProtocol, NSString};
    use objc2_user_notifications::{
        UNAuthorizationOptions, UNMutableNotificationContent, UNNotification, UNNotificationPresentationOptions,
        UNNotificationRequest, UNNotificationResponse, UNNotificationSound, UNUserNotificationCenter,
        UNUserNotificationCenterDelegate,
    };

    use super::*;

    struct DelegateIvars {
        app: AppHandle,
    }

    define_class!(
        #[unsafe(super(NSObject))]
        #[name = "QuattroNextNotificationDelegate"]
        #[ivars = DelegateIvars]
        struct NotificationDelegate;

        unsafe impl NSObjectProtocol for NotificationDelegate {}

        unsafe impl UNUserNotificationCenterDelegate for NotificationDelegate {
            #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
            fn will_present(
                &self,
                _center: &UNUserNotificationCenter,
                _notification: &UNNotification,
                completion_handler: &block2::DynBlock<dyn Fn(UNNotificationPresentationOptions)>,
            ) {
                completion_handler
                    .call((UNNotificationPresentationOptions::Banner | UNNotificationPresentationOptions::Sound,));
            }

            #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
            fn did_receive_response(
                &self,
                _center: &UNUserNotificationCenter,
                response: &UNNotificationResponse,
                completion_handler: &block2::DynBlock<dyn Fn()>,
            ) {
                let id = response.notification().request().identifier().to_string();
                if let Some((project, post_n)) = parse_notification_id(&id) {
                    let app = self.ivars().app.clone();
                    let _ = self.ivars().app.run_on_main_thread(move || {
                        if let Some(mtm) = MainThreadMarker::new() {
                            #[allow(deprecated)]
                            NSApplication::sharedApplication(mtm).activateIgnoringOtherApps(true);
                        }
                        activate_post(&app, project, post_n);
                    });
                }
                completion_handler.call(());
            }
        }
    );

    impl NotificationDelegate {
        fn new(app: AppHandle) -> Retained<Self> {
            let this = Self::alloc().set_ivars(DelegateIvars { app });
            // SAFETY: super is `NSObject`, standard `init`.
            unsafe { msg_send![super(this), init] }
        }
    }

    static AUTH_REQUESTED: AtomicBool = AtomicBool::new(false);
    static SEQ: AtomicU64 = AtomicU64::new(1);

    fn has_bundle_id() -> bool {
        NSBundle::mainBundle().bundleIdentifier().is_some()
    }

    pub fn install(app: &AppHandle) {
        if !has_bundle_id() {
            return;
        }
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            let delegate = NotificationDelegate::new(handle);
            let center = UNUserNotificationCenter::currentNotificationCenter();
            let proto = ProtocolObject::from_ref(&*delegate);
            center.setDelegate(Some(proto));
            // The center has only a weak reference. Keep its delegate until process exit.
            let _ = Retained::into_raw(delegate);
        });
    }

    fn post_request(center: &UNUserNotificationCenter, title: &str, body: &str, project: i64, post_n: i64) {
        let content = UNMutableNotificationContent::new();
        content.setTitle(&NSString::from_str(title));
        content.setBody(&NSString::from_str(body));
        content.setSound(Some(&UNNotificationSound::defaultSound()));

        let seq = SEQ.fetch_add(1, Ordering::Relaxed);
        let id = NSString::from_str(&format_notification_id(project, post_n, seq));
        let request = UNNotificationRequest::requestWithIdentifier_content_trigger(&id, &content, None);
        center.addNotificationRequest_withCompletionHandler(&request, None);
    }

    pub fn send(_app: &AppHandle, title: &str, body: &str, project: i64, post_n: i64) -> Result<(), String> {
        if !has_bundle_id() {
            return Ok(());
        }
        let center = UNUserNotificationCenter::currentNotificationCenter();
        if !AUTH_REQUESTED.swap(true, Ordering::SeqCst) {
            let title = title.to_string();
            let body = body.to_string();
            let block = RcBlock::new(move |granted: Bool, _err: *mut NSError| {
                if granted.as_bool() {
                    let center = UNUserNotificationCenter::currentNotificationCenter();
                    post_request(&center, &title, &body, project, post_n);
                }
            });
            center.requestAuthorizationWithOptions_completionHandler(
                UNAuthorizationOptions::Alert | UNAuthorizationOptions::Sound,
                &block,
            );
            return Ok(());
        }

        post_request(&center, title, body, project, post_n);
        Ok(())
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
mod platform {
    use super::*;

    pub fn install(_app: &AppHandle) {}

    pub fn send(_app: &AppHandle, _title: &str, _body: &str, _project: i64, _post_n: i64) -> Result<(), String> {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_and_parses_notification_ids() {
        let id = format_notification_id(3, 112, 7);
        assert_eq!(parse_notification_id(&id), Some((3, 112)));
        assert_eq!(parse_notification_id("other-1-2-3"), None);
        assert_eq!(parse_notification_id("quattro-post-0-1-1"), None);
        assert_eq!(parse_notification_id("quattro-post-1-2-3-extra"), None);
    }

    #[test]
    fn escapes_xml_special_characters_in_toast() {
        let xml = toast_xml("A <B> & \"C\"", "it's ok\x07", None);
        assert!(xml.contains("A &lt;B&gt; &amp; &quot;C&quot;"));
        assert!(xml.contains("it&apos;s ok"));
        assert!(!xml.contains('\x07'));
    }

    #[test]
    fn installed_toasts_link_to_the_number_within_the_project() {
        let xml = toast_xml("Review", "Which option?", Some((3, 12)));
        let link = xml.split("launch=\"").nth(1).unwrap().split('"').next().unwrap();
        assert_eq!(linked_post(link), Some((3, 12)));
        for invalid in ["https://post/3/12", "quattro-forum://post/0/12", "quattro-forum://post/3/12/else"] {
            assert_eq!(linked_post(invalid), None);
        }
    }
}
