//! Quattro's core: posts, their members' work and everything that must go on while no window is open.
//! Dependencies only point down: entries (api, cli, wechat) → run → schedule, pieces → flow → engine, prompt, git →
//! store → model.

pub mod api;
mod changes;
pub mod cli;
pub mod contract;
pub mod core;
pub mod engine;
mod file;
pub mod flow;
mod folder;
mod forward;
pub mod git;
mod left;
pub mod model;
pub mod pieces;
pub mod prompt;
pub mod run;
pub mod schedule;
pub mod store;
pub mod wechat;

static LOG: std::sync::OnceLock<std::path::PathBuf> = std::sync::OnceLock::new();

/// Quattro's own trouble, for whoever looks into it: `<home>/core.log` of the core this process runs,
/// started anew at 4 MB.
pub fn log(line: &str) {
    use std::io::Write;
    let Some(file) = LOG.get() else { return eprintln!("{line}") };
    let long = std::fs::metadata(file).is_ok_and(|m| m.len() > 4 << 20);
    let since = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default();
    if let Ok(mut f) = std::fs::File::options().create(true).append(!long).write(true).truncate(long).open(file) {
        let _ = writeln!(f, "{} {line}", since.as_secs());
    }
}
