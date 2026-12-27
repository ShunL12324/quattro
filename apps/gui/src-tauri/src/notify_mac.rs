//! macOS tells the notification centre's one delegate about each click, wherever the notification is
//! by then. (The old `NSUserNotification`, as Tauri's plugin uses: the newer framework asks for
//! permission first.)

use objc2::rc::Retained;
use objc2::runtime::ProtocolObject;
use objc2::{AnyThread, msg_send};
#[expect(deprecated, reason = "use the same notification API as Tauri without an extra permission prompt")]
use objc2_foundation::{NSBundle, NSDictionary, NSString, NSUserNotification, NSUserNotificationCenter, ns_string};
use tauri::AppHandle;

use super::Notice;
use delegate::Delegate;

#[expect(deprecated, reason = "the generated delegate methods must accept the legacy AppKit notification types")]
mod delegate {
    use objc2::{DefinedClass, define_class};
    use objc2_foundation::{NSObject, NSObjectProtocol, NSUserNotificationCenterDelegate};

    use super::{AppHandle, NSString, NSUserNotification, NSUserNotificationCenter, ns_string};

    define_class!(
        #[unsafe(super(NSObject))]
        #[ivars = AppHandle]
        pub(super) struct Delegate;

        unsafe impl NSObjectProtocol for Delegate {}

        unsafe impl NSUserNotificationCenterDelegate for Delegate {
            #[unsafe(method(userNotificationCenter:didActivateNotification:))]
            fn activated(&self, center: &NSUserNotificationCenter, notification: &NSUserNotification) {
                let place = notification.userInfo().and_then(|info| info.objectForKey(ns_string!("place")));
                if let Some(place) = place.and_then(|p| p.downcast::<NSString>().ok()) {
                    super::super::clicked(self.ivars(), &place.to_string());
                }
                center.removeDeliveredNotification(notification);
            }

            // shown also while the app is in front: the page sends one only when it should be seen
            #[unsafe(method(userNotificationCenter:shouldPresentNotification:))]
            fn present(&self, _: &NSUserNotificationCenter, _: &NSUserNotification) -> bool {
                true
            }
        }
    );
}

/// The notification centre; there is none for a program outside an app bundle (`tauri dev`).
#[expect(deprecated, reason = "look up the same notification center that delivers clicks to the delegate")]
fn center() -> Option<Retained<NSUserNotificationCenter>> {
    NSBundle::mainBundle().bundleIdentifier()?;
    Some(NSUserNotificationCenter::defaultUserNotificationCenter())
}

#[expect(unsafe_code, reason = "initialise the Objective-C delegate and register its borrowed reference")]
pub fn install(app: &AppHandle) {
    let Some(center) = center() else { return };
    let this = Delegate::alloc().set_ivars(app.clone());
    // SAFETY: NSObject's `init` takes nothing and returns the object; the ivars are set.
    let delegate: Retained<Delegate> = unsafe { msg_send![super(this), init] };
    // SAFETY: the centre does not hold its delegate; this one is never freed (below).
    #[expect(deprecated, reason = "register for clicks on the notifications sent with NSUserNotification")]
    unsafe {
        center.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
    }
    #[expect(clippy::mem_forget, reason = "the centre does not hold its delegate; this one stays as long as the app")]
    std::mem::forget(delegate);
}

#[expect(unsafe_code, reason = "AppKit requires an untyped userInfo dictionary for the notification")]
pub fn show(app: &AppHandle, notice: &Notice) -> Result<(), String> {
    let place = serde_json::to_string(&notice.place).map_err(|e| e.to_string())?;
    let (title, body, sound) = (notice.title.clone(), notice.body.clone(), notice.sound);
    #[expect(deprecated, reason = "NSUserNotification displays without requesting an additional permission")]
    app.run_on_main_thread(move || {
        let Some(center) = center() else { return };
        let notification = NSUserNotification::new();
        notification.setTitle(Some(&NSString::from_str(&title)));
        notification.setInformativeText(Some(&NSString::from_str(&body)));
        if sound {
            notification.setSoundName(Some(ns_string!("Ping")));
        }
        let info = NSDictionary::from_slices(&[ns_string!("place")], &[&*NSString::from_str(&place)]);
        // SAFETY: a dictionary of strings, which is what a notification can keep.
        unsafe { notification.setUserInfo(Some(info.cast_unchecked())) };
        center.deliverNotification(&notification);
    })
    .map_err(|e| e.to_string())
}
