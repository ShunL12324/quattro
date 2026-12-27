//! The `quattro` program: the daemon (`quattro daemon`), and the CLI that talks to it.

mod address;
mod alerts;
mod api;
mod app;
mod asides;
mod attachments;
mod auth;
mod branch;
mod changes;
mod circles;
mod cli;
mod cli_copy;
mod coded;
mod console;
mod desk;
mod engine;
mod facts;
mod files;
mod fork;
mod handover;
mod heavy;
mod im;
mod kept;
mod leftovers;
mod library;
mod lock;
mod memory;
mod merge;
mod model;
mod names;
mod passed;
mod pause;
mod places;
mod plan;
mod project;
mod prompts;
mod quota;
mod remote;
mod right_now;
mod scheduler;
mod served;
mod settings_file;
mod start;
mod store;
mod tasks;
mod text;
mod uploads;
mod usage;
mod user_path;
mod waiting;
mod wakeups;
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

#[tokio::main]
async fn daemon(port: u16, max_running: usize) -> Result<()> {
    let home = home()?;
    std::fs::create_dir_all(&home)?;
    // before anything of the home is touched: a second daemon stops here (crate::address)
    let _lock = address::lock(&home)?;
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
    // what members run as `quattro`: a copy in a folder every version shares (crate::cli_copy)
    let exe = std::env::current_exe()?;
    let bin = cli_copy::install(&home, &exe).unwrap_or_else(|e| {
        eprintln!("quattro: copying the binary for members: {e:#}");
        exe
    });
    // per-turn file records left by earlier versions (changes now come from git only)
    let old = home.join("snapshots");
    tokio::task::spawn_blocking(move || std::fs::remove_dir_all(old));
    // before the port opens: an answering daemon has its token in place for the app and the CLI
    let token = auth::load_or_create(&home)?;
    // the usual port, else the last daemon's, else a free one, written where the app and the CLI find it
    let listener = address::listen(port, address::published(&home)).await?;
    let port = listener.local_addr()?.port();
    address::publish(&home, port)?;
    let app = app::App::new(app::Config { home: home.clone(), port, max_running, bin, token }, store);
    eprintln!("quattro daemon on http://127.0.0.1:{port}, data in {}", home.display());
    pause::changed(&app)?;
    tokio::spawn(scheduler::run(app.clone()));
    tokio::spawn(wakeups::run(app.clone()));
    tokio::spawn(waiting::run(app.clone()));
    tokio::spawn(work::follow(app.clone()));
    im::start(&app);
    remote::start(&app);
    engine::catalog::start(&home);
    // (the settings are read before the engines are asked)
    usage::reread(&app);
    quota::start(&app);
    usage::start(&app);
    axum::serve(listener, api::router(app)).await?;
    Ok(())
}
