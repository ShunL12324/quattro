//! The settings file people edit by hand, `<home>/settings.json`. The daemon only reads it and has
//! no route that writes it (crates/quattro/src/engine/usage.rs); the app writes it here, as
//! `quattro usage set` does.

use std::io::Write;
use std::path::Path;

use serde_json::json;
use tauri_plugin_opener::OpenerExt;

use crate::{coded, home};

#[path = "../../../../crates/quattro/src/daemon/settings_file.rs"]
mod settings_file;

const FILE: &str = "settings.json";

/// Creates the default settings file only if it does not already exist, under the same lock
/// `set_usage_script` uses so an initial open never overwrites a concurrent save.
fn ensure_default_file(file: &Path) -> std::io::Result<()> {
    let _guard = settings_file::lock(file)?;
    let parent = file.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or_else(|| Path::new("."));
    let mut tmp = tempfile::NamedTempFile::new_in(parent)?;
    tmp.write_all(b"{\n  \"usage\": {}\n}\n")?;
    tmp.as_file().sync_all()?;
    match tmp.persist_noclobber(file) {
        Ok(_) => Ok(()),
        Err(e) if e.error.kind() == std::io::ErrorKind::AlreadyExists => Ok(()),
        Err(e) => Err(e.error),
    }
}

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
    ensure_default_file(&file).map_err(|e| e.to_string())?;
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
#[expect(unsafe_code, reason = "Windows file associations are queried through the shell API")]
fn program_for(extension: &str) -> Option<String> {
    use windows_sys::Win32::UI::Shell::{ASSOCF_INIT_IGNOREUNKNOWN, ASSOCSTR_EXECUTABLE, AssocQueryStringW};
    let extension: Vec<u16> = extension.encode_utf16().chain([0]).collect();
    const LONGEST: u32 = 1024;
    let mut path = [0u16; LONGEST as usize];
    let mut len = LONGEST;
    // (without the flag, an unknown extension answers with the program that asks)
    // SAFETY: `extension` ends with a zero, `len` is the length of `path`; both live through the call.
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

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn a_file_nothing_opens_has_no_program() {
        assert_eq!(program_for(".quattro-nothing-opens-this"), None);
    }

    #[test]
    fn ensure_default_file_creates_once_and_never_clobbers_existing() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("settings.json");
        ensure_default_file(&file).unwrap();
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "{\n  \"usage\": {}\n}\n");

        settings_file::set_usage_script(&file, "claude", Some("u.py")).unwrap();
        ensure_default_file(&file).unwrap();
        let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
        assert_eq!(v["usage"]["claude"]["script"], "u.py");
    }
}
