//! Files copied in Explorer or Finder, as paths. The web view hands a paste over as `File`
//! objects without their location, so the composer asks here what the clipboard holds: when it is
//! files, it writes their paths instead of uploading copies. An image without a file behind it (a
//! screenshot, an image copied from a page) has none, and is uploaded as before.

/// The absolute paths of the files and folders on the clipboard (empty when it holds none).
#[tauri::command]
pub fn clipboard_files() -> Vec<String> {
    files()
}

#[cfg(windows)]
#[expect(unsafe_code, reason = "the Windows clipboard exposes a borrowed file drop handle")]
fn files() -> Vec<String> {
    use windows_sys::Win32::System::DataExchange::{
        CloseClipboard, GetClipboardData, IsClipboardFormatAvailable, OpenClipboard,
    };
    use windows_sys::Win32::System::Ole::CF_HDROP;
    use windows_sys::Win32::UI::Shell::DragQueryFileW;

    let format = u32::from(CF_HDROP);
    // SAFETY: the clipboard is opened, read and closed on this thread; the drop handle stays valid
    // while it is open, and every buffer is as long as DragQueryFileW is told.
    unsafe {
        if IsClipboardFormatAvailable(format) == 0 {
            return Vec::new();
        }
        // the app that just copied can still hold the clipboard for a moment
        let mut opened = false;
        for _ in 0..10 {
            if OpenClipboard(std::ptr::null_mut()) != 0 {
                opened = true;
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        if !opened {
            return Vec::new();
        }
        let drop = GetClipboardData(format);
        let mut paths = Vec::new();
        if !drop.is_null() {
            let count = DragQueryFileW(drop, u32::MAX, std::ptr::null_mut(), 0);
            for i in 0..count {
                let len = DragQueryFileW(drop, i, std::ptr::null_mut(), 0);
                let mut buf = vec![0u16; len as usize + 1];
                let got = DragQueryFileW(drop, i, buf.as_mut_ptr(), len + 1);
                paths.push(String::from_utf16_lossy(&buf[..got as usize]));
            }
        }
        CloseClipboard();
        paths
    }
}

#[cfg(target_os = "macos")]
#[expect(unsafe_code, reason = "AppKit requires a class filter and pasteboard reading options")]
fn files() -> Vec<String> {
    use objc2::ClassType;
    use objc2::runtime::AnyObject;
    use objc2_app_kit::{NSPasteboard, NSPasteboardURLReadingFileURLsOnlyKey};
    use objc2_foundation::{NSArray, NSDictionary, NSNumber, NSURL};

    let board = NSPasteboard::generalPasteboard();
    let classes = NSArray::from_slice(&[NSURL::class()]);
    let yes = NSNumber::new_bool(true);
    let yes: &AnyObject = &yes;
    // SAFETY: a static AppKit constant, always initialised.
    let file_urls_only = unsafe { NSPasteboardURLReadingFileURLsOnlyKey };
    let options = NSDictionary::from_slices(&[file_urls_only], &[yes]);
    // SAFETY: the class list holds NSURL only and the option is the documented NSNumber flag.
    let Some(objects) = (unsafe { board.readObjectsForClasses_options(&classes, Some(&options)) }) else {
        return Vec::new();
    };
    objects
        .iter()
        .filter_map(|o| o.downcast::<NSURL>().ok())
        .filter_map(|url| url.path())
        .map(|p| p.to_string())
        .collect()
}

#[cfg(not(any(windows, target_os = "macos")))]
fn files() -> Vec<String> {
    Vec::new()
}
