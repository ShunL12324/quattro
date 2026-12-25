//! The settings file people edit by hand, `<home>/settings.json`. The daemon only reads it and has
//! no route that writes it (crates/quattro/src/usage.rs); the app writes it here, as
//! `quattro usage set` does.

use serde_json::json;
use tauri_plugin_opener::OpenerExt;

use crate::{coded, home};

#[path = "../../../../crates/quattro/src/settings_file.rs"]
mod settings_file;

const FILE: &str = "settings.json";

/// Names the script that reports an engine's usage, or (None) takes it out.
#[tauri::command]
pub fn set_usage_script(engine: String, script: Option<String>) -> Result<(), String> {
    settings_file::set_usage_script(&home()?.join(FILE), &engine, script.as_deref())
        .map_err(|e| coded("settings_json", json!({ "error": e }), &format!("settings.json was not changed: {e}")))
}

/// Opens the file in the system's editor, made first when there is none.
#[tauri::command]
pub fn open_settings_file(app: tauri::AppHandle) -> Result<(), String> {
    let file = home()?.join(FILE);
    if !file.exists() {
        std::fs::write(&file, "{\n  \"usage\": {}\n}\n").map_err(|e| e.to_string())?;
    }
    let open = |with: Option<&str>| app.opener().open_path(file.to_string_lossy(), with).map_err(|e| e.to_string());
    // Windows asks which program to use when none is set for `.json`, and again after another editor
    // was installed. Naming the program never asks.
    #[cfg(windows)]
    return match program_for(".json") {
        Some(program) => open(Some(&program)).or_else(|_| open(Some(NOTEPAD))),
        None => open(Some(NOTEPAD)),
    };
    #[cfg(not(windows))]
    open(None)
}

#[cfg(windows)]
const NOTEPAD: &str = "notepad.exe";

/// The program Windows has for files with this extension.
#[cfg(windows)]
#[allow(unsafe_code)]
fn program_for(extension: &str) -> Option<String> {
    use windows_sys::Win32::UI::Shell::{ASSOCF_INIT_IGNOREUNKNOWN, ASSOCSTR_EXECUTABLE, AssocQueryStringW};
    let extension: Vec<u16> = extension.encode_utf16().chain([0]).collect();
    let mut path = [0u16; 1024];
    let mut len = path.len() as u32;
    // (without the flag, an unknown extension answers with the program that asks)
    let result = unsafe {
        AssocQueryStringW(
            ASSOCF_INIT_IGNOREUNKNOWN,
            ASSOCSTR_EXECUTABLE,
            extension.as_ptr(),
            std::ptr::null(),
            path.as_mut_ptr(),
            &mut len,
        )
    };
    let end = path.iter().position(|c| *c == 0)?;
    (result == 0 && end > 0).then(|| String::from_utf16_lossy(&path[..end]))
}

#[cfg(all(test, windows))]
mod tests {
    #[test]
    fn a_file_nothing_opens_has_no_program() {
        assert_eq!(super::program_for(".quattro-nothing-opens-this"), None);
    }
}
