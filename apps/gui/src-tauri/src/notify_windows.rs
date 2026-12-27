//! Windows hands a click to the program the app's Start menu shortcut names (its "toast activator",
//! a COM class), wherever the notification is by then, and starts the app for it when it is closed.
//! Only the installed app takes that place: a copy run from another folder shows notifications too,
//! but nothing follows a click on them.

use std::ffi::c_void;
use std::path::Path;

use tauri::AppHandle;
use windows::Data::Xml::Dom::XmlDocument;
use windows::UI::Notifications::{ToastNotification, ToastNotificationManager};
use windows::Win32::Storage::EnhancedStorage::PKEY_AppUserModel_ToastActivatorCLSID;
use windows::Win32::System::Com::StructuredStorage::InitPropVariantFromCLSID;
use windows::Win32::System::Com::{
    CLSCTX_INPROC_SERVER, CLSCTX_LOCAL_SERVER, CoCreateInstance, CoRegisterClassObject, CoTaskMemFree, IClassFactory,
    IClassFactory_Impl, IPersistFile, REGCLS_MULTIPLEUSE, STGM_READWRITE,
};
use windows::Win32::System::Registry::{HKEY_CURRENT_USER, REG_SZ, RegSetKeyValueW};
use windows::Win32::UI::Notifications::{
    INotificationActivationCallback, INotificationActivationCallback_Impl, NOTIFICATION_USER_INPUT_DATA,
};
use windows::Win32::UI::Shell::PropertiesSystem::IPropertyStore;
use windows::Win32::UI::Shell::{FOLDERID_Programs, IShellLinkW, KF_FLAG_DEFAULT, SHGetKnownFolderPath, ShellLink};
use windows::core::{BOOL, GUID, HSTRING, IUnknown, Interface, PCWSTR, Ref, Result, implement, w};

use super::Notice;

/// Quattro's activator (also in windows/hooks.nsh, which removes it).
const ACTIVATOR: GUID = GUID::from_u128(0x3b0c7f52_6d1e_4f0a_9a57_c2e84d91b6a3);

pub fn show(app: &AppHandle, notice: &Notice) -> std::result::Result<(), String> {
    let place = serde_json::to_string(&notice.place).map_err(|e| e.to_string())?;
    toast(&app.config().identifier, notice, &place).map_err(|e| e.to_string())
}

fn toast(id: &str, notice: &Notice, place: &str) -> Result<()> {
    let content = XmlDocument::new()?;
    content.LoadXml(&HSTRING::from(xml(notice, place)))?;
    let toast = ToastNotification::CreateToastNotification(&content)?;
    ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(id))?.Show(&toast)
}

fn xml(notice: &Notice, place: &str) -> String {
    let silent = if notice.sound { "" } else { r#"<audio silent="true"/>"# };
    format!(
        r#"<toast launch="{}"><visual><binding template="ToastGeneric"><text>{}</text><text>{}</text></binding></visual>{silent}</toast>"#,
        escaped(place),
        escaped(&notice.title),
        escaped(&notice.body),
    )
}

/// Text for XML, without the control characters XML cannot hold at all.
fn escaped(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\n' | '\t' => out.push(c),
            c if c.is_control() || matches!(c, '\u{fffe}' | '\u{ffff}') => {}
            c => out.push(c),
        }
    }
    out
}

/// Runs on the main thread, whose message loop then takes the clicks.
pub fn install(app: &AppHandle) {
    let name = app.config().product_name.clone().unwrap_or_default();
    let _ = std::env::current_exe().map(|exe| take_clicks(app, &name, &exe));
}

#[expect(unsafe_code, reason = "register the COM activation callback with Windows")]
fn take_clicks(app: &AppHandle, name: &str, exe: &Path) -> Result<()> {
    // SAFETY: runs on the main thread, where Tauri has set up COM; the strings and `command` live
    // through the calls they are passed to, and `size` is the size of `command` in bytes.
    unsafe {
        if !name_activator(name, exe)? {
            return Ok(());
        }
        let command: Vec<u16> = format!("\"{}\"", exe.display()).encode_utf16().chain([0]).collect();
        #[expect(clippy::cast_possible_truncation, reason = "a path is not that long")]
        let size = size_of_val(command.as_slice()) as u32;
        RegSetKeyValueW(
            HKEY_CURRENT_USER,
            &HSTRING::from(format!(r"Software\Classes\CLSID\{{{ACTIVATOR:?}}}\LocalServer32")),
            w!(""),
            REG_SZ.0,
            Some(command.as_ptr().cast()),
            size,
        )
        .ok()?;
        let factory: IClassFactory = com::Factory(app.clone()).into();
        CoRegisterClassObject(&ACTIVATOR, &factory, CLSCTX_LOCAL_SERVER, REGCLS_MULTIPLEUSE)?;
    }
    Ok(())
}

/// Writes the activator into the app's Start menu shortcut (the installer leaves it out). False when
/// there is no shortcut to this very program.
#[expect(unsafe_code, reason = "the shell needs a registered COM server for toast clicks")]
unsafe fn name_activator(name: &str, exe: &Path) -> Result<bool> {
    // SAFETY: COM is set up on this thread (see the caller). `folder` is read before it is freed, once;
    // `target` is passed with its length, and every other argument lives through its call.
    unsafe {
        let folder = SHGetKnownFolderPath(&FOLDERID_Programs, KF_FLAG_DEFAULT, None)?;
        let file = HSTRING::from(Path::new(&folder.to_hstring().to_os_string()).join(format!("{name}.lnk")).as_path());
        CoTaskMemFree(Some(folder.0.cast()));
        let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
        let on_disk: IPersistFile = link.cast()?;
        if on_disk.Load(&file, STGM_READWRITE).is_err() {
            return Ok(false);
        }
        let mut target = [0u16; 1024];
        link.GetPath(&mut target, std::ptr::null_mut(), 0)?;
        let end = target.iter().position(|c| *c == 0).unwrap_or(target.len());
        if !String::from_utf16_lossy(&target[..end]).eq_ignore_ascii_case(&exe.to_string_lossy()) {
            return Ok(false);
        }
        let store: IPropertyStore = link.cast()?;
        let ours = InitPropVariantFromCLSID(&ACTIVATOR)?;
        if store.GetValue(&PKEY_AppUserModel_ToastActivatorCLSID)? != ours {
            store.SetValue(&PKEY_AppUserModel_ToastActivatorCLSID, &ours)?;
            store.Commit()?;
            on_disk.Save(&file, true)?;
        }
        Ok(true)
    }
}

#[expect(unsafe_code, reason = "implement generates the raw COM vtables and pointer conversions")]
mod com {
    use super::{AppHandle, IClassFactory, INotificationActivationCallback, implement};

    #[implement(IClassFactory)]
    pub(super) struct Factory(pub(super) AppHandle);

    #[implement(INotificationActivationCallback)]
    pub(super) struct Activator(pub(super) AppHandle);
}

impl IClassFactory_Impl for com::Factory_Impl {
    #[expect(unsafe_code, reason = "COM supplies the interface ID and receives a raw interface pointer")]
    fn CreateInstance(&self, _: Ref<IUnknown>, wanted: *const GUID, out: *mut *mut c_void) -> Result<()> {
        let activator: IUnknown = com::Activator(self.0.clone()).into();
        // SAFETY: COM passes a valid id and a place for the pointer.
        unsafe { activator.query(wanted, out).ok() }
    }

    fn LockServer(&self, _: BOOL) -> Result<()> {
        Ok(())
    }
}

impl INotificationActivationCallback_Impl for com::Activator_Impl {
    #[expect(unsafe_code, reason = "the toast callback receives a borrowed UTF-16 launch string")]
    fn Activate(&self, _: &PCWSTR, launch: &PCWSTR, _: *const NOTIFICATION_USER_INPUT_DATA, _: u32) -> Result<()> {
        // SAFETY: Windows passes the `launch` text of the notification, valid during this call.
        let launch = unsafe { launch.to_string() };
        super::clicked(&self.0, &launch.unwrap_or_default());
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::super::Place;
    use super::*;

    #[test]
    fn any_text_makes_a_valid_notification() {
        let place = Place { group: 7, message: 42 };
        let launch = serde_json::to_string(&place).unwrap();
        let notice =
            Notice {
                title: "a & b".into(), body: "<b>\"x\"\u{1b}[0m\u{0}\nnext 你好 🎉".into(), sound: true, place
            };
        let content = XmlDocument::new().unwrap();
        content.LoadXml(&HSTRING::from(xml(&notice, &launch))).unwrap();
        let toast = content.DocumentElement().unwrap();
        // the place comes back as it was sent
        let back = toast.GetAttribute(&HSTRING::from("launch")).unwrap().to_string();
        assert_eq!(serde_json::from_str::<Place>(&back).unwrap(), place);
        assert_eq!(toast.InnerText().unwrap().to_string(), "a & b<b>\"x\"[0m\nnext 你好 🎉");
    }
}
