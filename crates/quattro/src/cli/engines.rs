//! Engine-level commands that do not belong to a group (`models`, `usage`).

use std::path::PathBuf;

use anyhow::{Context, Result, bail};
use serde_json::Value;

use crate::engine::Engine;

use super::args::UsageCmd;
use super::client::Client;

pub(super) fn models(engine: &str, refresh: bool) -> Result<()> {
    let c = Client::new();
    let list: Vec<Value> =
        c.json("GET", &format!("/api/engines/{engine}/models{}", if refresh { "?refresh=true" } else { "" }), None)?;
    for m in list {
        let efforts: Vec<&str> =
            m["efforts"].as_array().map(|a| a.iter().filter_map(Value::as_str).collect()).unwrap_or_default();
        println!(
            "{}{}\t{}\tefforts: {}",
            m["id"].as_str().unwrap_or_default(),
            if m["default"] == true { " (default)" } else { "" },
            m["label"].as_str().unwrap_or_default(),
            if efforts.is_empty() { "-".to_string() } else { efforts.join(" ") },
        );
    }
    Ok(())
}

pub(super) fn usage(c: &Client, cmd: &UsageCmd) -> Result<()> {
    let (UsageCmd::Set { engine, .. } | UsageCmd::Check { engine } | UsageCmd::Unset { engine }) = cmd;
    if Engine::parse(engine).is_none() {
        bail!("unknown engine {engine} (use {})", Engine::choices());
    }
    let settings: Value = c.json("GET", "/api/usage", None)?;
    let file = PathBuf::from(settings["path"].as_str().context("the daemon is older than this command")?);
    let write = |script: Option<&str>| {
        crate::daemon::settings_file::set_usage_script(&file, engine, script)
            .map_err(|e| anyhow::anyhow!("{} was not changed: {e}", file.display()))
    };
    match cmd {
        UsageCmd::Set { script, .. } => {
            let script = std::path::absolute(script)?;
            if !script.is_file() {
                bail!("{} was not found", script.display());
            }
            write(Some(&script.to_string_lossy()))?;
            println!("{} now names it", file.display());
        }
        UsageCmd::Unset { .. } => {
            write(None)?;
            println!("{engine}: no usage script any more");
            return Ok(());
        }
        UsageCmd::Check { .. } => {}
    }
    // (read again: it may have been written just now)
    let settings: Value = c.json("GET", "/api/usage", None)?;
    if let Some(e) = settings["error"]["error"].as_str() {
        bail!("{e}\n(the file: {})", settings["path"].as_str().unwrap_or("settings.json"));
    }
    let q: Value = c.json("POST", &format!("/api/usage/{engine}/check"), None)?;
    if let Some(e) = q["error"]["error"].as_str() {
        bail!("{e}");
    }
    for line in usage_lines(&q) {
        println!("{line}");
    }
    Ok(())
}

/// An engine's usage as `quattro usage check` prints it.
fn usage_lines(q: &Value) -> Vec<String> {
    let plan = q["plan"].as_str().map(|p| format!(" · plan {p}")).unwrap_or_default();
    let mut lines = vec![format!("{}{plan}: the script works", q["engine"].as_str().unwrap_or("?"))];
    let windows = q["windows"].as_array().cloned().unwrap_or_default();
    for w in &windows {
        let unit = w["unit"].as_str().unwrap_or("");
        let mut parts: Vec<String> = w["used_pct"].as_i64().map(|p| format!("{p}% used")).into_iter().collect();
        if unit != "percent" {
            let amounts = ["used", "limit", "remaining"];
            let said = amounts.iter().filter_map(|k| Some(format!("{k} {}", w[*k].as_f64()?)));
            parts.push(format!("{} ({unit})", said.collect::<Vec<_>>().join(", ")));
        }
        parts.extend(w["resets_at"].as_str().map(|t| format!("resets {t}")));
        let model = w["group"].as_str().map(|m| format!("{m}, ")).unwrap_or_default();
        lines.push(format!("  {model}{}: {}", w["window"].as_str().unwrap_or("?"), parts.join(" · ")));
    }
    if windows.is_empty() {
        lines.push("  it names no limits: nothing is shown".into());
    }
    if q["limited"] == true {
        lines.push("  used up: members on it are shown as such, and their lead is told".into());
    }
    lines
}
