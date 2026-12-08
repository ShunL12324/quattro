//! The PATH engines are found and run with. An app started from Finder or the Dock on macOS
//! (or from a desktop launcher on Linux) inherits a minimal PATH (`/usr/bin:/bin:/usr/sbin:/sbin`),
//! not the one the user's terminal has, so the folders the codex, agy and claude installers use
//! (Homebrew, npm globals, `~/.local/bin`) are missing and the engines look "not installed".
//! On Unix the daemon asks the user's login shell for its PATH, keeps its own entries after it,
//! and adds the usual install folders. It is worked out on first use and again when an engine
//! is not found (it may have been installed since: the daemon outlives the app). Windows apps get
//! the user's full PATH from the system, so it is used as is.

use std::ffi::{OsStr, OsString};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, Result, bail};
use tokio::sync::Mutex;

/// How long the login shell may take to start (rc files loading nvm, oh-my-zsh, ...).
const SHELL_TIMEOUT: Duration = Duration::from_secs(8);
/// Brackets the shell's output we read, so whatever its rc files print is skipped.
const MARK: &str = "__QUATTRO_ENV__";

static PATH: Slot = Slot::new();

/// The PATH for engine processes, worked out on first use.
pub async fn get() -> Arc<OsString> {
    PATH.get(compute_off_runtime).await
}

/// Works the PATH out again (an engine was not found: it may have been installed since the
/// daemon started); whether it changed.
pub async fn renew() -> bool {
    PATH.renew(compute_off_runtime).await
}

/// Asking the login shell can take seconds: not on the async runtime.
async fn compute_off_runtime() -> OsString {
    tokio::task::spawn_blocking(compute).await.expect("working out PATH")
}

/// The current PATH; callers wait while it is being worked out, so the shell runs once at a time.
struct Slot(Mutex<Option<Arc<OsString>>>);

impl Slot {
    const fn new() -> Self {
        Self(Mutex::const_new(None))
    }

    async fn get<F: Future<Output = OsString>>(&self, compute: impl FnOnce() -> F) -> Arc<OsString> {
        let mut slot = self.0.lock().await;
        if let Some(p) = slot.as_ref() {
            return p.clone();
        }
        let p = Arc::new(compute().await);
        *slot = Some(p.clone());
        p
    }

    async fn renew<F: Future<Output = OsString>>(&self, compute: impl FnOnce() -> F) -> bool {
        let mut slot = self.0.lock().await;
        let p = Arc::new(compute().await);
        let changed = slot.as_ref() != Some(&p);
        *slot = Some(p);
        changed
    }
}

fn compute() -> OsString {
    let current = std::env::var_os("PATH");
    if cfg!(windows) {
        return current.unwrap_or_default();
    }
    let shell = login_shell_path().inspect_err(|e| eprintln!("quattro: reading PATH from the login shell: {e:#}")).ok();
    let path = unix_path(shell.as_deref().map(OsStr::new), current.as_deref(), dirs::home_dir().as_deref());
    eprintln!("quattro: engines run with PATH={}", path.to_string_lossy());
    path
}

/// The shell's PATH, the daemon's own, then the install folders: also those that do not exist
/// yet, as an installer may create them later.
fn unix_path(shell: Option<&OsStr>, current: Option<&OsStr>, home: Option<&Path>) -> OsString {
    merge(shell, current, &install_dirs(home))
}

/// Entries of `shell`, then of `current`, then `extra`, each once and in that order.
fn merge(shell: Option<&OsStr>, current: Option<&OsStr>, extra: &[PathBuf]) -> OsString {
    let mut dirs: Vec<PathBuf> = Vec::new();
    let listed = [shell, current].into_iter().flatten().flat_map(std::env::split_paths);
    for d in listed.chain(extra.iter().cloned()) {
        if !d.as_os_str().is_empty() && !dirs.contains(&d) {
            dirs.push(d);
        }
    }
    std::env::join_paths(dirs).unwrap_or_else(|_| current.unwrap_or_default().to_owned())
}

/// Where CLIs are commonly installed on macOS and Linux, for when the login shell does not tell.
fn install_dirs(home: Option<&Path>) -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> =
        ["/opt/homebrew/bin", "/opt/homebrew/sbin", "/usr/local/bin", "/home/linuxbrew/.linuxbrew/bin"]
            .into_iter()
            .map(PathBuf::from)
            .collect();
    if let Some(home) = home {
        // ~/.local/bin: the codex, agy and claude installers; then npm, bun, volta, cargo
        for d in [".local/bin", ".npm-global/bin", ".bun/bin", ".volta/bin", ".cargo/bin", "bin"] {
            dirs.push(home.join(d));
        }
    }
    dirs
}

/// PATH as the user's interactive login shell sets it (`.zprofile`, `.zshrc`, `.bash_profile`, ...).
fn login_shell_path() -> Result<String> {
    let default = if cfg!(target_os = "macos") { "/bin/zsh" } else { "/bin/sh" };
    ask_shell(&std::env::var_os("SHELL").filter(|s| !s.is_empty()).unwrap_or_else(|| default.into()))
}

fn ask_shell(shell: &OsStr) -> Result<String> {
    let mut cmd = Command::new(shell);
    cmd.arg("-ilc")
        // the leading newline puts the mark on a line of its own even after rc output without one
        .arg(format!("echo; echo {MARK}; /usr/bin/env; echo {MARK}"))
        // oh-my-zsh: no update prompt, no tmux taking over the shell
        .env("DISABLE_AUTO_UPDATE", "true")
        .env("ZSH_TMUX_AUTOSTART", "false")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(unix)]
    own_session(&mut cmd);
    let mut child = cmd.spawn().with_context(|| format!("starting {}", shell.to_string_lossy()))?;
    let stdout = child.stdout.take().context("no stdout")?;
    let (tx, rx) = std::sync::mpsc::channel();
    // answers at the closing mark: a process the rc files started may keep stdout open
    std::thread::spawn(move || {
        let _ = tx.send(read_path(BufReader::new(stdout)));
    });
    let path = rx.recv_timeout(SHELL_TIMEOUT);
    let _ = child.kill();
    let _ = child.wait();
    match path {
        Ok(Some(p)) => Ok(p),
        Ok(None) => bail!("{} printed no PATH", shell.to_string_lossy()),
        Err(_) => bail!("{} did not answer within {}s", shell.to_string_lossy(), SHELL_TIMEOUT.as_secs()),
    }
}

/// Starts the command in its own session, without a terminal: an interactive shell takes over the
/// terminal the daemon was started from (`pnpm tauri dev`, `quattro daemon`) and, killed, leaves
/// it to a process that is gone.
#[cfg(unix)]
#[allow(unsafe_code)]
fn own_session(cmd: &mut Command) {
    use std::os::unix::process::CommandExt;
    // SAFETY: only setsid runs between fork and exec, and it is async-signal-safe.
    unsafe {
        cmd.pre_exec(|| {
            libc::setsid();
            Ok(())
        });
    }
}

/// The `PATH=` line of `env` output between the two mark lines (whole lines only: `env` also
/// shows `_=<mark>`, the last word the shell ran).
fn read_path(out: impl BufRead) -> Option<String> {
    let mut inside = false;
    let mut path = None;
    for line in out.split(b'\n').map_while(Result::ok) {
        let line = String::from_utf8_lossy(&line);
        let line = line.trim_end_matches('\r');
        if line == MARK {
            if inside {
                return path;
            }
            inside = true;
        } else if inside
            && path.is_none()
            && let Some(p) = line.strip_prefix("PATH=")
        {
            path = Some(p.to_string());
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn joined(dirs: &[&str]) -> OsString {
        std::env::join_paths(dirs).unwrap()
    }

    fn split(path: &OsStr) -> Vec<String> {
        std::env::split_paths(path).map(|p| p.to_string_lossy().into_owned()).collect()
    }

    #[test]
    fn shell_path_first_then_own_then_install_dirs_without_repeats() {
        let shell = joined(&["/opt/homebrew/bin", "/Users/b/.local/bin", "/usr/bin"]);
        let current = joined(&["/usr/bin", "/bin", "/usr/sbin"]);
        let extra = [PathBuf::from("/opt/homebrew/bin"), PathBuf::from("/Users/b/.bun/bin")];
        let path = merge(Some(&shell), Some(&current), &extra);
        assert_eq!(
            split(&path),
            ["/opt/homebrew/bin", "/Users/b/.local/bin", "/usr/bin", "/bin", "/usr/sbin", "/Users/b/.bun/bin"]
        );
    }

    #[test]
    fn without_a_shell_answer_the_minimal_path_still_gets_install_dirs() {
        let current = joined(&["/usr/bin", "/bin"]);
        let path = merge(None, Some(&current), &install_dirs(Some(Path::new("/Users/b"))));
        let dirs = split(&path);
        assert_eq!(&dirs[..2], ["/usr/bin", "/bin"]);
        for want in ["/opt/homebrew/bin", "/usr/local/bin"] {
            assert!(dirs.iter().any(|d| d == want), "{want} missing from {dirs:?}");
        }
        let local = Path::new("/Users/b").join(".local/bin").to_string_lossy().into_owned();
        assert!(dirs.contains(&local), "{local} missing from {dirs:?}");
    }

    #[test]
    fn install_dirs_that_do_not_exist_yet_are_kept() {
        let home = Path::new("/no/such/home");
        let path = unix_path(None, Some(&joined(&["/usr/bin"])), Some(home));
        let local = home.join(".local/bin").to_string_lossy().into_owned();
        assert!(split(&path).contains(&local), "{local} missing from {path:?}");
    }

    #[tokio::test]
    async fn worked_out_once_then_again_on_renew() {
        let slot = Slot::new();
        let runs = std::sync::atomic::AtomicUsize::new(0);
        let answer = |p: &'static str| {
            runs.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            async move { OsString::from(p) }
        };
        assert_eq!(*slot.get(|| answer("/a")).await, "/a");
        assert_eq!(*slot.get(|| answer("/b")).await, "/a", "kept, not worked out again");
        assert!(!slot.renew(|| answer("/a")).await, "same PATH: unchanged");
        assert!(slot.renew(|| answer("/a:/new")).await, "new PATH: changed");
        assert_eq!(*slot.get(|| answer("/c")).await, "/a:/new");
        assert_eq!(runs.load(std::sync::atomic::Ordering::SeqCst), 3);
    }

    #[test]
    fn reads_path_between_the_marks_and_skips_rc_output() {
        let out = format!(
            "Welcome!\nPATH=/not/this\nno newline\n{MARK}\nHOME=/Users/b\n_={MARK}\nPATH=/opt/homebrew/bin:/usr/bin\nX=1\n{MARK}\nPATH=/after\n"
        );
        assert_eq!(read_path(out.as_bytes()).as_deref(), Some("/opt/homebrew/bin:/usr/bin"));
    }

    #[cfg(unix)]
    #[test]
    fn asks_a_real_login_shell() {
        let path = ask_shell(OsStr::new("/bin/sh")).unwrap();
        assert!(split(OsStr::new(&path)).iter().any(|d| d == "/usr/bin" || d == "/bin"), "{path}");
        assert!(ask_shell(OsStr::new("/no/such/shell")).is_err());
    }

    #[test]
    fn no_path_without_both_marks() {
        assert_eq!(read_path("PATH=/usr/bin\n".as_bytes()), None);
        assert_eq!(read_path(format!("{MARK}\nPATH=/usr/bin\n").as_bytes()), None);
    }
}
