//! macOS tells the notification centre's one delegate about each click, wherever the notification is
//! by then. (The old `NSUserNotification`, as Tauri's plugin uses: the newer framework asks for
//! permission first.)

#![allow(deprecated, unsafe_code)]

use objc2::rc::Retained;
use objc2::runtime::ProtocolObject;
use objc2::{AnyThread, DefinedClass, define_class, msg_send};
use objc2_foundation::{
    NSBundle, NSDictionary, NSObject, NSObjectProtocol, NSString, NSUserNotification, NSUserNotificationCenter,
    NSUserNotificationCenterDelegate, ns_string,
};
use tauri::AppHandle;

use super::Notice;

define_class!(
    #[unsafe(super(NSObject))]
    #[ivars = AppHandle]
    struct Delegate;

    unsafe impl NSObjectProtocol for Delegate {}

    unsafe impl NSUserNotificationCenterDelegate for Delegate {
        #[unsafe(method(userNotificationCenter:didActivateNotification:))]
        fn activated(&self, center: &NSUserNotificationCenter, notification: &NSUserNotification) {
            let place = notification.userInfo().and_then(|info| info.objectForKey(ns_string!("place")));
            if let Some(place) = place.and_then(|p| p.downcast::<NSString>().ok()) {
                super::clicked(self.ivars(), &place.to_string());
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

/// The notification centre; there is none for a program outside an app bundle (`tauri dev`).
fn center() -> Option<Retained<NSUserNotificationCenter>> {
    NSBundle::mainBundle().bundleIdentifier()?;
    Some(NSUserNotificationCenter::defaultUserNotificationCenter())
}

pub fn install(app: &AppHandle) {
    let Some(center) = center() else { return };
    let this = Delegate::alloc().set_ivars(app.clone());
    // SAFETY: NSObject's `init` takes nothing and returns the object; the ivars are set.
    let delegate: Retained<Delegate> = unsafe { msg_send![super(this), init] };
    // SAFETY: the centre does not hold its delegate; this one is never freed (below).
    unsafe { center.setDelegate(Some(ProtocolObject::from_ref(&*delegate))) };
    #[expect(clippy::mem_forget, reason = "the centre does not hold its delegate; this one stays as long as the app")]
    std::mem::forget(delegate);
}

pub fn show(app: &AppHandle, notice: &Notice) -> Result<(), String> {
    let place = serde_json::to_string(&notice.place).map_err(|e| e.to_string())?;
    let (title, body, sound) = (notice.title.clone(), notice.body.clone(), notice.sound);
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
