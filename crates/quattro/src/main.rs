//! The `quattro` program: the daemon (`quattro daemon`), and the CLI that talks to it.

mod api;
mod app;
mod changes;
mod checks;
mod cli;
mod coded;
mod daemon;
mod engine;
mod files;
mod im;
mod library;
mod merge;
mod model;
mod names;
mod remote;
mod runtime;
mod scheduler;
mod store;
mod tasks;
mod text;
mod wakeups;
mod words;
mod work;

use std::path::PathBuf;

use anyhow::{Context, Result};
use clap::Parser;

use crate::cli::{Cli, Cmd};

fn main() {
    let cli = Cli::parse();
    let result = match cli.cmd {
        Cmd::Daemon { port, max_running } => daemon(port, max_running),
        Cmd::Hold { file, engine } => hold(&file, &engine),
        Cmd::CheckHost { dir, run, cwd, check } => check_host(&dir, run, &cwd, &check),
        _ => cli::run(cli),
    };
    if let Err(e) = result {
        eprintln!("quattro: {e:#}");
        std::process::exit(1);
    }
}

/// `$QUATTRO_HOME`, or `~/.quattro`.
pub(crate) fn home() -> Result<PathBuf> {
    match std::env::var_os("QUATTRO_HOME") {
        Some(h) => Ok(PathBuf::from(h)),
        None => Ok(dirs::home_dir().context("no home directory")?.join(".quattro")),
    }
}

#[tokio::main(flavor = "current_thread")]
async fn hold(file: &std::path::Path, engine: &[std::ffi::OsString]) -> Result<()> {
    engine::holder::run(file, engine).await
}

#[tokio::main(flavor = "current_thread")]
async fn check_host(dir: &std::path::Path, run: i64, cwd: &std::path::Path, check: &[String]) -> Result<()> {
    runtime::checks::host(dir, run, cwd, check).await?;
    // at once: a program the check left behind may hold its output open, and the reading of it would wait
    std::process::exit(0)
}

#[tokio::main]
async fn daemon(port: u16, max_running: usize) -> Result<()> {
    let home = home()?;
    std::fs::create_dir_all(&home)?;
    // before anything of the home is touched: a second daemon stops here (crate::daemon::address)
    let _lock = daemon::address::lock(&home)?;
    // how the engines' CLIs are started (before any turn starts one)
    engine::launch::load(&home);
    let store = store::Store::open(&home.join("quattro.db"))?;
    store::keep_on_disk(&home.join("quattro.db"))?;
    // a turn left to this daemon whose engine is gone since (the PC went down) was cut short too
    let left = store.handoffs()?;
    let there = futures_util::future::join_all(left.iter().map(|(run, h)| engine::goes_on(&run.engine, h))).await;
    for (run, _) in left.iter().zip(there).filter(|(_, there)| !there).map(|(l, _)| l) {
        store.clear_handoff(run.id)?;
    }
    store.recover_interrupted()?;
    // what members run as `quattro`: a copy in a folder every version shares (crate::daemon::cli_copy)
    let exe = std::env::current_exe()?;
    let bin = daemon::cli_copy::install(&home, &exe).unwrap_or_else(|e| {
        eprintln!("quattro: copying the binary for members: {e:#}");
        exe
    });
    // per-turn file records left by earlier versions (changes now come from git only)
    let old = home.join("snapshots");
    tokio::task::spawn_blocking(move || std::fs::remove_dir_all(old));
    // before the port opens: an answering daemon has its token in place for the app and the CLI
    let token = daemon::auth::load_or_create(&home)?;
    // the usual port, else the last daemon's, else a free one, written where the app and the CLI find it
    let listener = daemon::address::listen(port, daemon::address::published(&home)).await?;
    let port = listener.local_addr()?.port();
    daemon::address::publish(&home, port)?;
    let app = app::App::new(app::Config { home: home.clone(), port, max_running, bin, token }, store);
    eprintln!("quattro daemon on http://127.0.0.1:{port}, data in {}", home.display());
    daemon::pause::changed(&app)?;
    tokio::spawn(scheduler::run(app.clone()));
    tokio::spawn(wakeups::run(app.clone()));
    tokio::spawn(work::waiting::run(app.clone()));
    tokio::spawn(work::follow(app.clone()));
    im::start(&app);
    remote::start(&app);
    engine::catalog::start(&home);
    // (the settings are read before the engines are asked)
    engine::usage::reread(&app);
    engine::quota::start(&app);
    engine::usage::start(&app);
    engine::agy_tokens::fill(&app);
    axum::serve(listener, api::router(app)).await?;
    Ok(())
}
