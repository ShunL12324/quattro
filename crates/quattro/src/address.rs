//! Where the daemon listens. It prefers its usual port (`--port`, 47821), but a taken port never
//! keeps it from starting: something else may hold it (on Windows with WSL's mirrored networking,
//! WSL reserves a block of ports at each start, somewhere around 37000-48700, that `netstat`
//! does not show). It then listens on a free port. Either way it writes the port it got to
//! `<home>/daemon.json`, where the app and the CLI look first; members are given the address.
//!
//! One daemon per home: it holds `<home>/daemon.lock` while it runs, so a second one started at
//! the same time stops there instead of taking another port.

use std::fs::{File, TryLockError};
use std::path::{Path, PathBuf};

use anyhow::{Result, bail};
use serde_json::json;
use tokio::net::TcpListener;

fn file(home: &Path) -> PathBuf {
    home.join("daemon.json")
}

/// Held while the daemon runs (released when its process ends).
pub fn lock(home: &Path) -> Result<File> {
    let f = File::options().create(true).truncate(false).write(true).open(home.join("daemon.lock"))?;
    match f.try_lock() {
        Ok(()) => Ok(f),
        Err(TryLockError::WouldBlock) => bail!("a quattro daemon is already running (data in {})", home.display()),
        Err(TryLockError::Error(e)) => Err(e.into()),
    }
}

/// The daemon's listener on 127.0.0.1: on `port`, else on a free one.
pub async fn listen(port: u16) -> Result<TcpListener> {
    match TcpListener::bind(("127.0.0.1", port)).await {
        Ok(l) => Ok(l),
        Err(e) => {
            eprintln!("quattro: port {port} is not available ({e}); listening on a free port instead");
            Ok(TcpListener::bind(("127.0.0.1", 0)).await?)
        }
    }
}

/// Writes the port the daemon listens on, for the app and the CLI.
pub fn publish(home: &Path, port: u16) -> Result<()> {
    let partial = home.join("daemon.json.partial");
    std::fs::write(&partial, json!({ "port": port }).to_string())?;
    std::fs::rename(&partial, file(home))?;
    Ok(())
}

/// The port the daemon of `home` wrote (the last one that ran: it may have stopped since).
pub fn published(home: &Path) -> Option<u16> {
    let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(file(home)).ok()?).ok()?;
    u16::try_from(v.get("port")?.as_u64()?).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_taken_port_gives_a_free_one() {
        // a listener that is not a quattro daemon holds the port
        let foreign = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let taken = foreign.local_addr().unwrap().port();
        let l = listen(taken).await.unwrap();
        let got = l.local_addr().unwrap().port();
        assert_ne!(got, taken);
        assert!(got != 0);
    }

    #[test]
    fn one_daemon_per_home_and_its_port_published() {
        let home = std::env::temp_dir().join(format!("quattro-address-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&home);
        std::fs::create_dir_all(&home).unwrap();
        assert_eq!(published(&home), None);
        let held = lock(&home).unwrap();
        assert!(lock(&home).is_err());
        drop(held);
        let _again = lock(&home).unwrap();
        publish(&home, 51234).unwrap();
        publish(&home, 51235).unwrap();
        assert_eq!(published(&home), Some(51235));
        drop(_again);
        let _ = std::fs::remove_dir_all(&home);
    }
}
