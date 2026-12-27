//! Changes one line of the settings file people edit by hand (`<home>/settings.json`): which script
//! reports an engine's usage. For `quattro usage set` and the desktop app, which has this same file
//! as a module (apps/gui/src-tauri/src/settings.rs); the daemon only reads it (crate::engine::usage).

use std::io::Write;
use std::path::{Path, PathBuf};

use serde_json::{Map, Value, json};

/// Exclusive cross-process lock guarding reads, merges and replacements of `file`.
pub fn lock(file: &Path) -> std::io::Result<std::fs::File> {
    let parent = parent_dir(file);
    std::fs::create_dir_all(parent)?;
    let lock_file = std::fs::OpenOptions::new().create(true).write(true).truncate(false).open(lock_path(file))?;
    lock_file.lock()?;
    Ok(lock_file)
}

fn parent_dir(file: &Path) -> &Path {
    file.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or_else(|| Path::new("."))
}

fn lock_path(file: &Path) -> PathBuf {
    let mut name = file.as_os_str().to_os_string();
    name.push(".lock");
    PathBuf::from(name)
}

/// Names the engine's script, or (None) takes it out. A file with a mistake is left as it is, and
/// the error says which.
pub fn set_usage_script(file: &Path, engine: &str, script: Option<&str>) -> Result<(), String> {
    let _guard = lock(file).map_err(|e| e.to_string())?;
    let text = match std::fs::read_to_string(file) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(e) => return Err(e.to_string()),
    };
    let text = text.trim_start_matches('\u{feff}').trim();
    let mut all: Value =
        if text.is_empty() { json!({}) } else { serde_json::from_str(text).map_err(|e| e.to_string())? };
    let usage = object(&mut all, "usage").ok_or("usage must be an object")?;
    if let Some(path) = script {
        let entry = usage.entry(engine).or_insert_with(|| json!({}));
        let entry = entry.as_object_mut().ok_or_else(|| format!("usage.{engine} must be an object"))?;
        entry.insert("script".into(), path.replace('\\', "/").into());
    } else {
        usage.remove(engine);
    }
    let text = serde_json::to_string_pretty(&all).map_err(|e| e.to_string())? + "\n";
    let mut tmp = tempfile::NamedTempFile::new_in(parent_dir(file)).map_err(|e| e.to_string())?;
    tmp.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
    tmp.as_file().sync_all().map_err(|e| e.to_string())?;
    tmp.persist(file).map_err(|e| e.error.to_string())?;
    Ok(())
}

/// The object under `key`, made when there is none.
fn object<'a>(v: &'a mut Value, key: &str) -> Option<&'a mut Map<String, Value>> {
    let entry = v.as_object_mut()?.entry(key).or_insert(Value::Null);
    if entry.is_null() {
        *entry = json!({});
    }
    entry.as_object_mut()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn changes_one_script_and_nothing_else() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("settings.json");
        let read = || serde_json::from_str::<Value>(&std::fs::read_to_string(&file).unwrap()).unwrap();
        set_usage_script(&file, "claude", Some("C:\\me\\u.py")).unwrap();
        assert_eq!(read(), json!({ "usage": { "claude": { "script": "C:/me/u.py" } } }));

        let own = |claude: Value| json!({ "zoom": 1, "usage": { "codex": { "script": "x.ts" }, "claude": claude } });
        std::fs::write(&file, own(json!({ "every": 30, "script": "u.py" })).to_string()).unwrap();
        set_usage_script(&file, "claude", Some("v.py")).unwrap();
        assert_eq!(read(), own(json!({ "every": 30, "script": "v.py" })));
        set_usage_script(&file, "claude", None).unwrap();
        assert_eq!(read(), json!({ "zoom": 1, "usage": { "codex": { "script": "x.ts" } } }));

        for bad in ["{ \"usage\": ", "[]", "{\"usage\": 3}", "{\"usage\": {\"claude\": 1}}"] {
            std::fs::write(&file, bad).unwrap();
            assert!(set_usage_script(&file, "claude", Some("v.py")).is_err());
            assert_eq!(std::fs::read_to_string(&file).unwrap(), bad);
        }
    }

    #[test]
    fn concurrent_saves_preserve_every_engine_edit() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("settings.json");
        let n = 8usize;
        let barrier = std::sync::Arc::new(std::sync::Barrier::new(n));
        let mut handles = Vec::new();
        for i in 0..n {
            let file = file.clone();
            let barrier = barrier.clone();
            handles.push(std::thread::spawn(move || {
                let engine = format!("engine-{i}");
                barrier.wait();
                for round in 0..5 {
                    let script = format!("scripts/{engine}-r{round}.py");
                    set_usage_script(&file, &engine, Some(&script)).unwrap();
                }
            }));
        }
        for h in handles {
            h.join().unwrap();
        }
        let saved: Value = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
        for i in 0..n {
            let engine = format!("engine-{i}");
            assert_eq!(saved["usage"][&engine]["script"], json!(format!("scripts/{engine}-r4.py")));
        }
        let leftover_partials = std::fs::read_dir(dir.path())
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().contains("partial"))
            .count();
        assert_eq!(leftover_partials, 0);
    }
}
