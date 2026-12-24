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
    app.opener().open_path(file.to_string_lossy(), None::<&str>).map_err(|e| e.to_string())
}
