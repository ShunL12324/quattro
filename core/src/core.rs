//! The core as a process: one for each data folder, found through its `core.json`.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use anyhow::{Context, Result};
use tokio::net::TcpListener;
use tokio::sync::{Notify, broadcast};

use crate::contract::{Core as CoreFile, Id, Ms, Now};
use crate::engine::Engines;
use crate::pieces::Pieces;
use crate::run::{self, Runs};
use crate::store::{Store, now};
use crate::wechat::{self, Phone};
use crate::{api, schedule};

pub const VERSION: &str = env!("CARGO_PKG_VERSION");

pub struct Core {
    pub store: Store,
    pub engines: Engines,
    pub home: PathBuf,
    /// `http://127.0.0.1:PORT`
    pub url: String,
    pub max_running: usize,
    pub runs: Runs,
    pub pieces: Pieces,
    pub now: Lines,
    pub phone: Phone,
    pub started_at: Ms,
    /// Ends the core; its members work on.
    pub quit: Notify,
    /// Ends the core and what its members do.
    pub stop: Notify,
}

/// What members are doing this moment, by session; never stored.
pub struct Lines {
    all: Mutex<HashMap<Id, (i64, Now)>>,
    /// With the post it is in.
    pub told: broadcast::Sender<(i64, Now)>,
}

impl Default for Lines {
    fn default() -> Self {
        Self { all: Mutex::default(), told: broadcast::Sender::new(256) }
    }
}

impl Lines {
    pub fn set(&self, post: i64, now: Now) {
        let mut all = self.all.lock().unwrap_or_else(|e| e.into_inner());
        let before =
            if now.text.is_some() { all.insert(now.session, (post, now.clone())) } else { all.remove(&now.session) };
        let news = before.as_ref().map(|(_, n)| &n.text) != Some(&now.text);
        if news && (before.is_some() || now.text.is_some()) {
            let _ = self.told.send((post, now));
        }
    }

    pub fn of(&self, post: i64) -> Vec<Now> {
        let all = self.all.lock().unwrap_or_else(|e| e.into_inner());
        all.values().filter(|(p, _)| *p == post).map(|(_, n)| n.clone()).collect()
    }
}

/// Where Quattro keeps everything.
pub fn home() -> PathBuf {
    match std::env::var_os("QUATTRO_FORUM_HOME").filter(|h| !h.is_empty()) {
        Some(h) => h.into(),
        None => dirs::home_dir().unwrap_or_default().join(".quattro-forum"),
    }
}

/// Runs a core on `home` until it is told to quit or to stop. `Ok(false)`: there is one already.
pub async fn serve(home: &Path, engines: Engines) -> Result<bool> {
    serve_with(home, engines, Phone::default()).await
}

/// With a phone of its own, for tests.
pub async fn serve_with(home: &Path, engines: Engines, phone: Phone) -> Result<bool> {
    std::fs::create_dir_all(home).with_context(|| format!("making {}", home.display()))?;
    // (given back by the system when the process ends, however it ends)
    let only = std::fs::File::options().create(true).truncate(false).write(true).open(home.join("core.lock"))?;
    match only.try_lock() {
        Ok(()) => {}
        Err(std::fs::TryLockError::WouldBlock) => return Ok(false),
        Err(std::fs::TryLockError::Error(e)) => return Err(e.into()),
    }
    let _ = crate::LOG.set(home.join("core.log"));
    put_command(home).context("putting the members' command in place")?;
    let store = Store::open(&home.join("quattro.db"))?;
    store.write(|tx| tx.refresh_folders())?;
    let listener = match TcpListener::bind(("127.0.0.1", store.port()?)).await {
        Ok(l) => l,
        // another program has it now
        Err(_) => TcpListener::bind(("127.0.0.1", 0)).await?,
    };
    let port = listener.local_addr()?.port();
    store.set_port(port)?;
    let core = Arc::new(Core {
        store,
        engines,
        home: std::path::absolute(home)?,
        url: format!("http://127.0.0.1:{port}"),
        max_running: schedule::max_running(),
        runs: Runs::default(),
        pieces: Pieces::new(home),
        now: Lines::default(),
        phone,
        started_at: now(),
        quit: Notify::new(),
        stop: Notify::new(),
    });

    let token = core.store.token.clone();
    let me = CoreFile { url: core.url.clone(), token, version: VERSION.into(), pid: std::process::id() };
    let file = home.join("core.json");
    write_private(&home.join("core.json.new"), &serde_json::to_vec_pretty(&me)?)?;
    std::fs::rename(home.join("core.json.new"), &file)?;

    let server = axum::serve(listener, api::router(core.clone()));
    tokio::select! {
        done = server => done?,
        () = run::work(core.clone()) => {}
        () = watch_folders(&core.store) => {}
        () = wechat::work(&core) => {}
        () = core.quit.notified() => {}
    }
    let _ = std::fs::remove_file(&file);
    Ok(true)
}

/// Folder availability can change while every client and worker is idle.
async fn watch_folders(store: &Store) {
    loop {
        tokio::time::sleep(std::time::Duration::from_secs(2)).await;
        if let Err(e) = store.write(|tx| tx.refresh_folders()) {
            crate::log(&format!("checking project folders: {e}"));
        }
    }
}

/// Readable by this user only (on Windows the home folder is already).
fn write_private(file: &Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let mut options = std::fs::File::options();
    options.create(true).truncate(true).write(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options.open(file)?.write_all(bytes)
}

/// This program as `<home>/bin/quattro`, the one members find on their PATH.
fn put_command(home: &Path) -> Result<()> {
    let bin = home.join("bin");
    std::fs::create_dir_all(&bin)?;
    let me = std::env::current_exe()?;
    let there = bin.join(format!("quattro{}", std::env::consts::EXE_SUFFIX));
    if me == there || same(&me, &there) {
        return Ok(());
    }
    let new = bin.join("quattro.new");
    std::fs::copy(&me, &new)?;
    // Windows replaces no program that runs, but lets it be moved aside. Several may still run: each
    // holds a member's process (`engine/hold.rs`) for as long as that is needed.
    let aside = |name: &str| name.starts_with("quattro.old");
    for old in std::fs::read_dir(&bin)?.flatten().filter(|f| f.file_name().to_str().is_some_and(aside)) {
        let _ = std::fs::remove_file(old.path());
    }
    let old = bin.join(format!("quattro.old-{}", crate::store::random()));
    if there.exists() {
        std::fs::rename(&there, &old)?;
    }
    std::fs::rename(&new, &there)?;
    let _ = std::fs::remove_file(&old);
    Ok(())
}

fn same(a: &Path, b: &Path) -> bool {
    let size = |p: &Path| std::fs::metadata(p).map(|m| m.len()).ok();
    size(a).is_some() && size(a) == size(b) && std::fs::read(a).ok() == std::fs::read(b).ok()
}
