//! Remote control on the home network: the boss uses this computer's groups from another computer
//! (this one is the host), or another computer's groups from here (this one is a guest).
//!
//! - Off by default. While off, nothing listens beyond 127.0.0.1 and nothing is announced.
//! - On: a TLS listener on the LAN (self-signed certificate, only private addresses served) and an
//!   mDNS announcement (`_quattro._tcp`). The host shows a one-time join code (`code`); a guest that
//!   enters it is checked, the boss allows it on the host, and it gets a device token.
//! - A device is the boss on the host's groups, minus what stays with the host's owner
//!   (`host::forbidden`).
//! - The app talks only to its own daemon: the guest daemon proxies `/api/r/{host}/…` to the host
//!   and passes the host's events on (`guest`).
//!
//! State kept across restarts and handovers: `<home>/remote/state.json` (owner-only: it holds the
//! guest's device tokens) and the host certificate.

#[cfg(target_os = "macos")]
mod bonjour;
pub mod code;
pub mod guest;
pub mod host;
pub mod relay;
pub mod tls;
#[cfg(windows)]
mod windns;

use std::net::IpAddr;
use std::ops::{Deref, DerefMut};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError};

use anyhow::Result;
use serde::{Deserialize, Serialize};

use crate::app::App;

/// The port a host listens on (another one when it is taken). `$QUATTRO_REMOTE_PORT` changes it
/// (several daemons on one machine, tests).
pub fn port() -> u16 {
    std::env::var("QUATTRO_REMOTE_PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(DEFAULT_PORT)
}

/// Where a host listens unless told otherwise (an address typed without a port means this one).
pub const DEFAULT_PORT: u16 = 47822;
pub const SERVICE: &str = "_quattro._tcp.local.";

/// What is kept in `state.json`.
#[derive(Serialize, Deserialize, Default, Clone)]
struct Saved {
    /// This computer lets others in (host).
    enabled: bool,
    next_id: i64,
    /// Computers allowed in here.
    devices: Vec<Device>,
    /// Computers this one is paired with (guest).
    hosts: Vec<HostEntry>,
}

#[derive(Serialize, Deserialize, Clone)]
struct Device {
    id: i64,
    name: String,
    os: String,
    /// SHA-256 of its token (hex); the token itself is only on the device.
    token_hash: String,
    paired_at: String,
    last_seen: Option<String>,
}

#[derive(Serialize, Deserialize, Clone)]
struct HostEntry {
    id: i64,
    name: String,
    /// `ip:port` where it was last reached.
    address: String,
    /// Its certificate (hex SHA-256), the only one accepted from it.
    fingerprint: String,
    token: String,
}

struct State {
    saved: Saved,
    /// Set when `state.json` existed on startup (or retry) but could not be read or parsed;
    /// blocks writes until the file is readable again or removed.
    load_error: Option<String>,
}

impl Deref for State {
    type Target = Saved;
    fn deref(&self) -> &Saved {
        &self.saved
    }
}

impl DerefMut for State {
    fn deref_mut(&mut self) -> &mut Saved {
        &mut self.saved
    }
}

fn load_state(path: &Path) -> std::result::Result<Saved, String> {
    match std::fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map_err(|e| format!("could not read remote pairing file {}: {e}", path.display())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Saved::default()),
        Err(e) => Err(format!("could not read remote pairing file {}: {e}", path.display())),
    }
}

pub struct Remote {
    dir: PathBuf,
    saved: Mutex<State>,
    host: Mutex<host::Runtime>,
    guest: Mutex<guest::Runtime>,
    /// Turning the host on or off, one at a time (starting waits for the port).
    toggle: tokio::sync::Mutex<()>,
}

impl Remote {
    pub fn new(home: &Path) -> Self {
        let dir = home.join("remote");
        let state = match load_state(&dir.join("state.json")) {
            Ok(saved) => State { saved, load_error: None },
            Err(err) => {
                eprintln!("quattro: {err}");
                State { saved: Saved::default(), load_error: Some(err) }
            }
        };
        Self {
            dir,
            saved: Mutex::new(state),
            host: Default::default(),
            guest: Default::default(),
            toggle: Default::default(),
        }
    }

    /// The name of a computer allowed in here (host side), while it still is.
    pub fn device_name(&self, id: i64) -> Option<String> {
        self.saved().devices.iter().find(|d| d.id == id).map(|d| d.name.clone())
    }

    fn saved(&self) -> MutexGuard<'_, State> {
        self.saved.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Retries loading `state.json` if an earlier load failed. Returns `Ok(true)` when a failed
    /// load just recovered from disk, `Ok(false)` when already loaded, or `Err` while still broken.
    fn ensure_loaded_locked(&self, st: &mut State) -> Result<bool> {
        if st.load_error.is_none() {
            return Ok(false);
        }
        match load_state(&self.dir.join("state.json")) {
            Ok(saved) => {
                st.saved = saved;
                st.load_error = None;
                Ok(true)
            }
            Err(err) => {
                st.load_error = Some(err.clone());
                Err(anyhow::anyhow!("{err}"))
            }
        }
    }

    pub(crate) fn ensure_loaded(&self) -> Result<bool> {
        let mut st = self.saved();
        self.ensure_loaded_locked(&mut st)
    }

    fn host_rt(&self) -> MutexGuard<'_, host::Runtime> {
        self.host.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn guest_rt(&self) -> MutexGuard<'_, guest::Runtime> {
        self.guest.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Changes what is kept and writes it.
    fn update<T>(&self, f: impl FnOnce(&mut Saved) -> T) -> Result<T> {
        self.update_where(f, |_| true)
    }

    /// Changes what is kept and writes it when `f` returns `Some`; leaves memory unchanged on error.
    fn update_if<T>(&self, f: impl FnOnce(&mut Saved) -> Option<T>) -> Result<Option<T>> {
        self.update_where(f, Option::is_some)
    }

    fn update_where<T>(&self, f: impl FnOnce(&mut Saved) -> T, changed: impl FnOnce(&T) -> bool) -> Result<T> {
        let mut st = self.saved();
        self.ensure_loaded_locked(&mut st)?;
        let mut next = st.saved.clone();
        let out = f(&mut next);
        if !changed(&out) {
            return Ok(out);
        }
        let bytes = serde_json::to_vec_pretty(&next)?;
        std::fs::create_dir_all(&self.dir)?;
        crate::daemon::auth::write_private(&self.dir.join("state.json"), &bytes)?;
        st.saved = next;
        Ok(out)
    }

    fn new_id(s: &mut Saved) -> i64 {
        s.next_id += 1;
        s.next_id
    }
}

/// Ensures `state.json` was loaded cleanly; if a startup load error just recovered, starts the
/// host listener (if enabled) and guest links that were skipped at startup.
pub fn ready(app: &Arc<App>) -> Result<()> {
    if app.remote.ensure_loaded()? {
        start(app);
    }
    Ok(())
}

/// Whether remote control may listen on the home network: only the boss's own daemon (a release
/// build on the usual home). A test daemon (its own `$QUATTRO_HOME`) or a debug build hosts on
/// 127.0.0.1 and is not announced: pairing two of them on one computer still works, and Windows
/// Firewall is not asked about every test build's quattro.exe.
pub fn lan_hosting() -> bool {
    hosting_on_lan(cfg!(debug_assertions), std::env::var_os("QUATTRO_HOME").is_some())
}

fn hosting_on_lan(debug_build: bool, own_home: bool) -> bool {
    !debug_build && !own_home
}

/// At daemon start: the host listener when it was on, and the links to paired hosts.
pub fn start(app: &Arc<App>) {
    if app.remote.saved().enabled {
        let app = app.clone();
        tokio::spawn(async move {
            if let Err(e) = host::resume(&app).await {
                eprintln!("quattro: remote control could not start: {e:#}");
            }
        });
    }
    guest::start_all(app);
}

/// A private address of the home network (or this computer).
pub fn lan(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => v4.is_private() || v4.is_link_local() || v4.is_loopback(),
        IpAddr::V6(v6) => match v6.to_ipv4_mapped() {
            Some(v4) => lan(IpAddr::V4(v4)),
            None => v6.is_loopback() || v6.is_unique_local() || v6.is_unicast_link_local(),
        },
    }
}

/// The name this computer shows to others ("Shun-MacBook").
pub fn machine_name() -> &'static str {
    static NAME: OnceLock<String> = OnceLock::new();
    NAME.get_or_init(|| {
        let from_cmd = |cmd: &str, args: &[&str]| {
            crate::daemon::start::blocking(cmd)
                .args(args)
                .output()
                .ok()
                .filter(|o| o.status.success())
                .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        };
        let name = if cfg!(windows) {
            std::env::var("COMPUTERNAME").ok()
        } else if cfg!(target_os = "macos") {
            from_cmd("scutil", &["--get", "ComputerName"])
        } else {
            std::fs::read_to_string("/etc/hostname").ok().map(|s| s.trim().to_string())
        };
        name.filter(|n| !n.is_empty()).or_else(|| from_cmd("hostname", &[])).unwrap_or_else(|| "quattro".into())
    })
}

pub fn os() -> &'static str {
    std::env::consts::OS
}

fn hash(token: &str) -> String {
    use sha2::Digest;
    tls::hex(&sha2::Sha256::digest(token.as_bytes()).into())
}

fn random_token() -> Result<String> {
    let mut b = [0u8; 32];
    getrandom::fill(&mut b).map_err(|e| anyhow::anyhow!("no randomness for a device token: {e}"))?;
    Ok(tls::hex(&b))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_boss_daemon_hosts_on_the_lan() {
        assert!(hosting_on_lan(false, false));
        assert!(!hosting_on_lan(true, false));
        assert!(!hosting_on_lan(false, true));
        assert!(!hosting_on_lan(true, true));
    }

    #[test]
    fn lan_addresses() {
        for ok in [
            "192.168.1.5",
            "10.0.0.2",
            "172.16.4.1",
            "169.254.1.1",
            "127.0.0.1",
            "::1",
            "fe80::1",
            "fd00::1",
            "::ffff:192.168.1.5",
        ] {
            assert!(lan(ok.parse().unwrap()), "{ok}");
        }
        for bad in ["8.8.8.8", "100.85.238.49", "172.32.0.1", "2001:db8::1", "::ffff:8.8.8.8"] {
            assert!(!lan(bad.parse().unwrap()), "{bad}");
        }
    }

    #[test]
    fn failed_save_leaves_in_memory_state_unchanged() {
        let home = tempfile::tempdir().unwrap();
        let remote = Remote::new(home.path());
        remote
            .update(|s| {
                s.hosts.push(HostEntry {
                    id: 1,
                    name: "studio".into(),
                    address: "192.168.1.10:47822".into(),
                    fingerprint: "aa".repeat(32),
                    token: "tok".into(),
                });
            })
            .unwrap();

        // Block state.tmp so write_private fails cleanly on every OS.
        let blocker = home.path().join("remote").join("state.tmp");
        std::fs::create_dir(&blocker).unwrap();

        assert!(remote.update(|s| s.hosts.retain(|h| h.id != 1)).is_err());
        assert_eq!(remote.saved().hosts.len(), 1);
        assert_eq!(remote.saved().hosts[0].id, 1);

        // Once saving works again, an unrelated update must not persist the failed removal.
        std::fs::remove_dir(&blocker).unwrap();
        remote.update(|s| s.enabled = true).unwrap();

        let reloaded = Remote::new(home.path());
        assert!(reloaded.saved().enabled);
        assert_eq!(reloaded.saved().hosts.len(), 1);
        assert_eq!(reloaded.saved().hosts[0].id, 1);
    }

    #[tokio::test]
    async fn broken_state_file_is_kept_and_blocks_overwrite_until_recovered() {
        let home = tempfile::tempdir().unwrap();
        let dir = home.path().join("remote");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("state.json");
        std::fs::write(&path, "{not valid json").unwrap();

        let cfg = crate::app::Config {
            home: home.path().to_path_buf(),
            port: 0,
            max_running: 1,
            bin: Default::default(),
            token: "local".into(),
        };
        let app = App::new(cfg, crate::store::Store::memory());
        assert!(ready(&app).is_err());
        assert!(host::start(&app).await.is_err());
        // The malformed file stays intact on disk for recovery.
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "{not valid json");

        // Replacing it with valid pairings lets retry recover without wiping saved entries.
        let valid = Saved {
            enabled: false,
            next_id: 2,
            devices: vec![Device {
                id: 1,
                name: "laptop".into(),
                os: "macos".into(),
                token_hash: hash("tok"),
                paired_at: "2026-01-01T00:00:00Z".into(),
                last_seen: None,
            }],
            hosts: vec![HostEntry {
                id: 2,
                name: "studio".into(),
                address: "127.0.0.1:1".into(),
                fingerprint: "aa".repeat(32),
                token: "tok2".into(),
            }],
        };
        std::fs::write(&path, serde_json::to_vec_pretty(&valid).unwrap()).unwrap();

        ready(&app).unwrap();
        app.remote.update(|s| s.enabled = true).unwrap();
        assert!(app.remote.saved().enabled);
        assert_eq!(app.remote.saved().devices.len(), 1);
        assert_eq!(app.remote.saved().hosts.len(), 1);

        let reloaded = Remote::new(home.path());
        assert!(reloaded.ensure_loaded().is_ok());
        assert!(reloaded.saved().enabled);
        assert_eq!(reloaded.saved().devices[0].name, "laptop");
        assert_eq!(reloaded.saved().hosts[0].name, "studio");
    }

    #[test]
    fn unreadable_state_file_is_not_treated_as_missing() {
        let home = tempfile::tempdir().unwrap();
        let path = home.path().join("remote").join("state.json");
        // A directory at state.json makes std::fs::read fail with a non-NotFound error on every OS.
        std::fs::create_dir_all(&path).unwrap();

        let remote = Remote::new(home.path());
        assert!(remote.ensure_loaded().is_err());
        assert!(remote.update(|s| s.enabled = true).is_err());
        assert!(path.is_dir());

        // Removing the broken path lets it initialize cleanly as NotFound on retry.
        std::fs::remove_dir(&path).unwrap();
        assert!(remote.ensure_loaded().unwrap());
        assert!(!remote.saved().enabled);
        remote.update(|s| s.enabled = true).unwrap();
        assert!(path.is_file());
    }
}
