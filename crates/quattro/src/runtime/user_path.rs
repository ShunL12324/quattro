//! The PATH engines are found and run with. An app started from Finder or the Dock on macOS
//! (or from a desktop launcher on Linux) inherits a minimal PATH (`/usr/bin:/bin:/usr/sbin:/sbin`),
//! not the one the user's terminal has, so the folders the codex, agy and claude installers use
//! (Homebrew, npm globals, `~/.local/bin`) are missing and the engines look "not installed".
//! On Unix the daemon asks the user's login shell for its PATH, keeps its own entries after it,
//! and adds the usual install folders. It is worked out on first use and again when an engine
//! is not found (it may have been installed since: the daemon outlives the app). On Windows the
//! daemon reads the machine's and the user's PATH from the registry (as a new terminal gets them:
//! the daemon's own may predate an install), then keeps its own entries and adds `~\.local\bin`.

use std::ffi::{OsStr, OsString};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::Stdio;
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
    tokio::task::spawn_blocking(compute).await.unwrap_or_else(|e| {
        eprintln!("quattro: working out PATH: {e}");
        std::env::var_os("PATH").unwrap_or_default()
    })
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
    let home = dirs::home_dir();
    #[cfg(windows)]
    let path = {
        let registry = registry::path();
        let extra: Vec<PathBuf> = home.iter().flat_map(|h| [h.join(".local").join("bin"), h.join("bin")]).collect();
        merge(registry.as_deref(), current.as_deref(), &extra)
    };
    #[cfg(not(windows))]
    let path = {
        let shell =
            login_shell_path().inspect_err(|e| eprintln!("quattro: reading PATH from the login shell: {e:#}")).ok();
        unix_path(shell.as_deref().map(OsStr::new), current.as_deref(), home.as_deref())
    };
    eprintln!("quattro: engines run with PATH={}", path.to_string_lossy());
    path
}

/// Git Bash (`<Git>\\bin\\bash.exe`, which puts Git's own tools on its PATH), as installed with Git for
/// Windows: found from `git.exe` on `path`, else in the usual install folders. A bare `bash` on
/// Windows is often WSL's launcher (System32, WindowsApps), where `C:/…` paths do not exist.
#[cfg(windows)]
pub fn git_bash(path: &OsStr) -> Option<PathBuf> {
    let mut roots: Vec<PathBuf> = Vec::new();
    for dir in std::env::split_paths(path) {
        // <Git>\cmd, <Git>\bin; <Git>\mingw64\bin, <Git>\usr\bin
        if dir.join("git.exe").is_file() {
            roots.extend(dir.parent().map(Path::to_path_buf));
            roots.extend(dir.parent().and_then(Path::parent).map(Path::to_path_buf));
        }
    }
    for var in ["ProgramW6432", "ProgramFiles", "ProgramFiles(x86)"] {
        roots.extend(std::env::var_os(var).map(|p| PathBuf::from(p).join("Git")));
    }
    roots.extend(std::env::var_os("LOCALAPPDATA").map(|p| PathBuf::from(p).join("Programs").join("Git")));
    roots
        .iter()
        .flat_map(|r| [r.join("bin").join("bash.exe"), r.join("usr").join("bin").join("bash.exe")])
        .find(|b| b.is_file())
}

/// The user's login shell (None on Windows, where engines are not started through one).
pub fn login_shell() -> Option<PathBuf> {
    if cfg!(windows) {
        return None;
    }
    let default = if cfg!(target_os = "macos") { "/bin/zsh" } else { "/bin/sh" };
    Some(PathBuf::from(std::env::var_os("SHELL").filter(|s| !s.is_empty()).unwrap_or_else(|| default.into())))
}

/// Whether the user's login shell can run `program` (a file on its PATH, an alias or a function).
pub async fn shell_knows(program: &str) -> bool {
    let Some(shell) = login_shell() else { return false };
    let script = format!("command -v -- {} >/dev/null 2>&1 && echo found", quote(program));
    tokio::task::spawn_blocking(move || run_shell(shell.as_os_str(), &script))
        .await
        .ok()
        .and_then(Result::ok)
        .is_some_and(|lines| lines.iter().any(|l| l == "found"))
}

/// The variables of `names` the user's login shell sets (none on Windows, or when it does not answer).
pub async fn shell_vars(names: &[&str]) -> Vec<(String, String)> {
    let Some(shell) = login_shell() else { return vec![] };
    let script: Vec<String> = names.iter().map(|n| format!("printf '%s=%s\\n' {n} \"${{{n}}}\"")).collect();
    let script = script.join("; ");
    let lines =
        tokio::task::spawn_blocking(move || run_shell(shell.as_os_str(), &script)).await.ok().and_then(Result::ok);
    lines
        .unwrap_or_default()
        .iter()
        .filter_map(|l| l.split_once('='))
        .filter(|(k, v)| names.contains(k) && !v.is_empty())
        .map(|(k, v)| (k.to_string(), v.to_string()))
        .collect()
}

/// A word for sh, zsh, bash and fish, in single quotes.
pub fn quote(word: &str) -> String {
    format!("'{}'", word.replace('\'', r"'\''"))
}

/// The shell's PATH, the daemon's own, then the install folders: also those that do not exist
/// yet, as an installer may create them later.
#[cfg(any(not(windows), test))]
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
#[cfg(any(not(windows), test))]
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
#[cfg(not(windows))]
fn login_shell_path() -> Result<String> {
    ask_shell(login_shell().context("no login shell")?.as_os_str())
}

#[cfg(not(windows))]
fn ask_shell(shell: &OsStr) -> Result<String> {
    let lines = run_shell(shell, "/usr/bin/env")?;
    read_path(&lines).with_context(|| format!("{} printed no PATH", shell.to_string_lossy()))
}

/// The lines `script` prints in the user's interactive login shell (what the rc files print is
/// left out).
fn run_shell(shell: &OsStr, script: &str) -> Result<Vec<String>> {
    let mut cmd = crate::daemon::start::blocking(shell);
    cmd.arg("-ilc")
        // the leading newline puts the mark on a line of its own even after rc output without one
        .arg(format!("echo; echo {MARK}; {script}; echo {MARK}"))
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
        let _ = tx.send(between_marks(BufReader::new(stdout)));
    });
    let lines = rx.recv_timeout(SHELL_TIMEOUT);
    let _ = child.kill();
    let _ = child.wait();
    match lines {
        Ok(Some(l)) => Ok(l),
        Ok(None) => bail!("{} printed no answer", shell.to_string_lossy()),
        Err(_) => bail!("{} did not answer within {}s", shell.to_string_lossy(), SHELL_TIMEOUT.as_secs()),
    }
}

/// Starts the command in its own session, without a terminal: an interactive shell takes over the
/// terminal the daemon was started from (`pnpm tauri dev`, `quattro daemon`) and, killed, leaves
/// it to a process that is gone.
#[cfg(unix)]
#[expect(unsafe_code, reason = "setsid must run in the child between fork and exec")]
fn own_session(cmd: &mut std::process::Command) {
    use std::os::unix::process::CommandExt;
    // SAFETY: only setsid runs between fork and exec, and it is async-signal-safe.
    unsafe {
        cmd.pre_exec(|| {
            libc::setsid();
            Ok(())
        });
    }
}

/// The lines between the two mark lines (whole lines only: `env` also shows `_=<mark>`, the last
/// word the shell ran); None without both.
fn between_marks(out: impl BufRead) -> Option<Vec<String>> {
    let mut inside: Option<Vec<String>> = None;
    for line in out.split(b'\n').map_while(Result::ok) {
        let line = String::from_utf8_lossy(&line);
        let line = line.trim_end_matches('\r');
        match inside.as_mut() {
            Some(_) if line == MARK => return inside,
            None if line == MARK => inside = Some(Vec::new()),
            Some(lines) => lines.push(line.to_string()),
            None => {}
        }
    }
    None
}

/// The `PATH=` line of `env` output.
#[cfg(not(windows))]
fn read_path(lines: &[String]) -> Option<String> {
    lines.iter().find_map(|l| l.strip_prefix("PATH=")).map(str::to_string)
}

/// The machine's and the user's PATH as the registry keeps them (what a new terminal starts with).
#[cfg(windows)]
mod registry {
    use std::ffi::{OsStr, OsString};
    use std::os::windows::ffi::{OsStrExt, OsStringExt};

    use windows_sys::Win32::System::Registry::{
        HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ, RegGetValueW,
    };

    pub fn path() -> Option<OsString> {
        let machine = value(HKEY_LOCAL_MACHINE, r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment");
        let user = value(HKEY_CURRENT_USER, "Environment");
        let both: Vec<OsString> = [machine, user].into_iter().flatten().filter(|p| !p.is_empty()).collect();
        (!both.is_empty()).then(|| both.join(OsStr::new(";")))
    }

    /// `Path` under `key\sub`, its %VARIABLES% expanded.
    #[expect(unsafe_code, reason = "the Windows registry API fills caller-provided buffers")]
    fn value(key: HKEY, sub: &str) -> Option<OsString> {
        let wide = |s: &str| OsStr::new(s).encode_wide().chain([0]).collect::<Vec<u16>>();
        let (sub, name) = (wide(sub), wide("Path"));
        let mut buf = vec![0u16; 8192];
        loop {
            let mut bytes = u32::try_from(buf.len() * 2).ok()?;
            // SAFETY: both strings end in NUL; `bytes` is the size of `buf`, which the call fills.
            let status = unsafe {
                RegGetValueW(
                    key,
                    sub.as_ptr(),
                    name.as_ptr(),
                    RRF_RT_REG_SZ,
                    std::ptr::null_mut(),
                    buf.as_mut_ptr().cast(),
                    &mut bytes,
                )
            };
            match status {
                0 => return Some(text(&buf, bytes as usize)),
                234 if buf.len() < 1 << 20 => buf.resize(buf.len() * 4, 0), // ERROR_MORE_DATA
                _ => return None,
            }
        }
    }

    /// The text in `buf`, of which the registry says it filled `bytes`: up to the first NUL. Where
    /// the expanded text is shorter than the raw one, `bytes` can be the raw length, and leftovers of
    /// the raw text follow the NUL.
    pub(super) fn text(buf: &[u16], bytes: usize) -> OsString {
        let filled = &buf[..(bytes / 2).min(buf.len())];
        let len = filled.iter().position(|&c| c == 0).unwrap_or(filled.len());
        OsString::from_wide(&filled[..len])
    }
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
    fn reads_between_the_marks_and_skips_rc_output() {
        let out = format!(
            "Welcome!\nPATH=/not/this\nno newline\n{MARK}\nHOME=/Users/b\n_={MARK}\nPATH=/opt/homebrew/bin:/usr/bin\nX=1\n{MARK}\nPATH=/after\n"
        );
        let lines = between_marks(out.as_bytes()).unwrap();
        assert_eq!(lines, ["HOME=/Users/b", &format!("_={MARK}"), "PATH=/opt/homebrew/bin:/usr/bin", "X=1"]);
        #[cfg(not(windows))]
        assert_eq!(read_path(&lines).as_deref(), Some("/opt/homebrew/bin:/usr/bin"));
    }

    #[cfg(windows)]
    #[test]
    fn git_bash_is_found_not_wsl() {
        let dir = tempfile::tempdir().unwrap();
        let git = dir.path().join("Git");
        for d in ["cmd", "bin"] {
            std::fs::create_dir_all(git.join(d)).unwrap();
        }
        std::fs::write(git.join("cmd").join("git.exe"), "").unwrap();
        std::fs::write(git.join("bin").join("bash.exe"), "").unwrap();
        let path = joined(&[r"C:\Windows\System32", &git.join("cmd").to_string_lossy()]);
        assert_eq!(git_bash(&path), Some(git.join("bin").join("bash.exe")));
    }

    #[test]
    fn quoted_for_the_shell() {
        assert_eq!(quote("cfuse"), "'cfuse'");
        assert_eq!(quote("it's"), r"'it'\''s'");
    }

    #[cfg(windows)]
    #[test]
    fn the_registry_has_a_path() {
        let path = registry::path().expect("a PATH in the registry");
        assert!(split(&path).iter().any(|d| d.to_ascii_lowercase().contains("windows")), "{path:?}");
    }

    #[cfg(windows)]
    #[test]
    fn a_registry_value_ends_at_its_nul() {
        let wide = |s: &str| s.encode_utf16().collect::<Vec<u16>>();
        let left_over = wide("C:\\WINDOWS;C:\\Go\\bin\0es\\Go\\bin\0");
        assert_eq!(registry::text(&left_over, left_over.len() * 2), r"C:\WINDOWS;C:\Go\bin");
        let plain = wide("C:\\WINDOWS\0\0\0");
        assert_eq!(registry::text(&plain, 22), r"C:\WINDOWS");
        assert_eq!(registry::text(&wide("\0"), 2), "");
    }

    #[cfg(unix)]
    #[test]
    fn asks_a_real_login_shell() {
        let path = ask_shell(OsStr::new("/bin/sh")).unwrap();
        assert!(split(OsStr::new(&path)).iter().any(|d| d == "/usr/bin" || d == "/bin"), "{path}");
        assert!(ask_shell(OsStr::new("/no/such/shell")).is_err());
    }

    #[test]
    fn nothing_without_both_marks() {
        assert_eq!(between_marks("PATH=/usr/bin\n".as_bytes()), None);
        assert_eq!(between_marks(format!("{MARK}\nPATH=/usr/bin\n").as_bytes()), None);
    }
}
