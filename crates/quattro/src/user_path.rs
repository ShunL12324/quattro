//! The PATH engines are found and run with. An app started from Finder or the Dock on macOS
//! (or from a desktop launcher on Linux) inherits a minimal PATH (`/usr/bin:/bin:/usr/sbin:/sbin`),
//! not the one the user's terminal has, so the folders the codex, agy and claude installers use
//! (Homebrew, npm globals, `~/.local/bin`) are missing and the engines look "not installed".
//! On Unix the daemon asks the user's login shell for its PATH once, keeps its own entries after
//! it, and adds the usual install folders that exist. Windows apps get the user's full PATH from
//! the system, so it is used as is.

use std::ffi::{OsStr, OsString};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::OnceLock;
use std::time::Duration;

use anyhow::{Context, Result, bail};

/// How long the login shell may take to start (rc files loading nvm, oh-my-zsh, ...).
const SHELL_TIMEOUT: Duration = Duration::from_secs(8);
/// Brackets the shell's output we read, so whatever its rc files print is skipped.
const MARK: &str = "__QUATTRO_ENV__";

static PATH: OnceLock<OsString> = OnceLock::new();

/// The PATH for engine processes, worked out on first use (off the async runtime: asking the
/// login shell can take seconds).
pub async fn get() -> &'static OsStr {
    if let Some(p) = PATH.get() {
        return p;
    }
    tokio::task::spawn_blocking(|| PATH.get_or_init(compute).as_os_str()).await.expect("working out PATH")
}

fn compute() -> OsString {
    let current = std::env::var_os("PATH");
    if cfg!(windows) {
        return current.unwrap_or_default();
    }
    let shell = login_shell_path().inspect_err(|e| eprintln!("quattro: reading PATH from the login shell: {e:#}")).ok();
    let extra: Vec<PathBuf> = install_dirs(dirs::home_dir().as_deref()).into_iter().filter(|d| d.is_dir()).collect();
    let path = merge(shell.as_deref().map(OsStr::new), current.as_deref(), &extra);
    eprintln!("quattro: engines run with PATH={}", path.to_string_lossy());
    path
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
    let mut child = Command::new(shell)
        .arg("-ilc")
        // the leading newline puts the mark on a line of its own even after rc output without one
        .arg(format!("echo; echo {MARK}; /usr/bin/env; echo {MARK}"))
        // oh-my-zsh: no update prompt, no tmux taking over the shell
        .env("DISABLE_AUTO_UPDATE", "true")
        .env("ZSH_TMUX_AUTOSTART", "false")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .with_context(|| format!("starting {}", shell.to_string_lossy()))?;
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
