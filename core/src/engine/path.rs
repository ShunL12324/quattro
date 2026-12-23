//! Where the engines' programs are. An app started from Finder or the Dock has a minimal PATH, not the
//! one the user's terminal has, so on Unix the user's login shell is asked for its PATH; on Windows the
//! registry is read (the core's own PATH may be older than an install). Then come the core's own
//! entries and the folders installers use.

use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};
use std::time::Duration;

#[cfg(not(windows))]
use std::{
    io::{BufRead, BufReader},
    process::{Command, Stdio},
};
use tokio::sync::Mutex;
use tokio::time::Instant;

#[cfg(not(windows))]
use anyhow::{Context, Result, bail};

/// How long the login shell may take to start (rc files loading nvm, oh-my-zsh, ...).
#[cfg(not(windows))]
const SHELL_TIMEOUT: Duration = Duration::from_secs(8);
/// Brackets the shell's output we read, so whatever its rc files print is skipped.
#[cfg(not(windows))]
const MARK: &str = "__QUATTRO_ENV__";

/// A short grace period lets simultaneous engine checks share one shell or registry read.
const FRESH: Duration = Duration::from_secs(10);

pub async fn user(program: &str) -> OsString {
    static PATH: Mutex<Option<(Instant, OsString)>> = Mutex::const_new(None);
    user_path(&PATH, program, || async { tokio::task::spawn_blocking(compute).await.unwrap_or_default() }).await
}

async fn user_path(
    cache: &Mutex<Option<(Instant, OsString)>>,
    program: &str,
    compute: impl AsyncFnOnce() -> OsString,
) -> OsString {
    let mut cached = cache.lock().await;
    if let Some((at, path)) = &*cached
        && (at.elapsed() < FRESH || find(program, path).is_some())
    {
        return path.clone();
    }
    let path = compute().await;
    *cached = Some((Instant::now(), path.clone()));
    path
}

/// Can take seconds: not on the async runtime.
fn compute() -> OsString {
    let current = std::env::var_os("PATH");
    let home = dirs::home_dir();
    #[cfg(windows)]
    {
        let extra: Vec<PathBuf> = home.iter().flat_map(|h| [h.join(".local").join("bin"), h.join("bin")]).collect();
        merge(registry::path().as_deref(), current.as_deref(), &extra)
    }
    #[cfg(not(windows))]
    {
        let shell = login_shell_path().inspect_err(|e| eprintln!("reading PATH from the login shell: {e:#}")).ok();
        merge(shell.as_deref().map(OsStr::new), current.as_deref(), &install_dirs(home.as_deref()))
    }
}

/// The program as the user's terminal would find it.
pub fn find(program: &str, path: &OsStr) -> Option<PathBuf> {
    let names = file_names(Path::new(program));
    std::env::split_paths(path).find_map(|dir| names.iter().map(|n| dir.join(n)).find(|c| c.is_file()))
}

/// The names a program may have on disk: on Windows with each of PATHEXT's (`.exe`, `.cmd`, …).
fn file_names(p: &Path) -> Vec<PathBuf> {
    if !cfg!(windows) || p.extension().is_some() {
        return vec![p.to_path_buf()];
    }
    let pathext = std::env::var("PATHEXT").unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD".into());
    let with = |e: &str| PathBuf::from(format!("{}{}", p.display(), e.to_ascii_lowercase()));
    pathext.split(';').filter(|e| e.starts_with('.')).map(with).collect()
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
        for d in [".local/bin", ".npm-global/bin", ".bun/bin", ".volta/bin", ".cargo/bin", "bin", ".claude/local"] {
            dirs.push(home.join(d));
        }
        let env_dir = |key| std::env::var_os(key).map(PathBuf::from).filter(|dir| dir.is_absolute());
        let data = env_dir("XDG_DATA_HOME").unwrap_or_else(|| home.join(".local/share"));
        for root in env_dir("PNPM_HOME").into_iter().chain([home.join("Library/pnpm"), data.join("pnpm")]) {
            dirs.extend([root.join("bin"), root]);
        }
        for root in env_dir("NVM_DIR")
            .into_iter()
            .chain(env_dir("XDG_CONFIG_HOME").map(|dir| dir.join("nvm")))
            .chain([home.join(".nvm")])
        {
            version_bins(&mut dirs, &root.join("versions/node"), "bin");
        }
        for root in env_dir("FNM_DIR").into_iter().chain([
            data.join("fnm"),
            home.join(".fnm"),
            home.join("Library/Application Support/fnm"),
        ]) {
            version_bins(&mut dirs, &root.join("node-versions"), "installation/bin");
        }
    }
    dirs
}

/// Only inspect the version directories immediately below a manager's root.
#[cfg(any(not(windows), test))]
fn version_bins(dirs: &mut Vec<PathBuf>, versions: &Path, suffix: &str) {
    let Ok(entries) = std::fs::read_dir(versions) else { return };
    let mut bins: Vec<_> =
        entries.flatten().map(|entry| entry.path().join(suffix)).filter(|bin| bin.is_dir()).collect();
    bins.sort();
    dirs.extend(bins);
}

/// PATH as the user's interactive login shell sets it (`.zprofile`, `.zshrc`, `.bash_profile`, ...).
#[cfg(not(windows))]
fn login_shell_path() -> Result<String> {
    let default = if cfg!(target_os = "macos") { "/bin/zsh" } else { "/bin/sh" };
    let shell = std::env::var_os("SHELL").filter(|s| !s.is_empty()).unwrap_or_else(|| default.into());
    let lines = run_shell(&shell, "/usr/bin/env")?;
    let path = lines.iter().find_map(|l| l.strip_prefix("PATH=")).map(str::to_string);
    path.with_context(|| format!("{} printed no PATH", shell.to_string_lossy()))
}

/// The lines `script` prints in the user's interactive login shell (what the rc files print is
/// left out).
#[cfg(not(windows))]
fn run_shell(shell: &OsStr, script: &str) -> Result<Vec<String>> {
    let mut cmd = Command::new(shell);
    cmd.arg("-ilc")
        // the leading newline puts the mark on a line of its own even after rc output without one
        .arg(format!("echo; echo {MARK}; {script}; echo {MARK}"))
        // oh-my-zsh: no update prompt, no tmux taking over the shell
        .env("DISABLE_AUTO_UPDATE", "true")
        .env("ZSH_TMUX_AUTOSTART", "false")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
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
/// terminal the core was started from and, killed, leaves
/// it to a process that is gone.
#[cfg(not(windows))]
#[allow(unsafe_code)]
pub fn own_session(cmd: &mut Command) {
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
#[cfg(not(windows))]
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
    #[allow(unsafe_code)]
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
                0 => {
                    let len = (bytes as usize / 2).saturating_sub(1).min(buf.len());
                    return Some(OsString::from_wide(&buf[..len]));
                }
                234 if buf.len() < 1 << 20 => buf.resize(buf.len() * 4, 0), // ERROR_MORE_DATA
                _ => return None,
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn listed_first_then_own_then_install_folders_without_repeats() {
        let joined = |dirs: &[&str]| std::env::join_paths(dirs).unwrap();
        let path = merge(Some(&joined(&["/a", "/b"])), Some(&joined(&["/b", "/c"])), &["/a".into(), "/d".into()]);
        assert_eq!(std::env::split_paths(&path).collect::<Vec<_>>(), ["/a", "/b", "/c", "/d"].map(PathBuf::from));
    }

    #[test]
    fn a_program_is_found_on_the_path() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join(if cfg!(windows) { "tool.cmd" } else { "tool" });
        std::fs::write(&file, "").unwrap();
        assert_eq!(find("tool", dir.path().as_os_str()), Some(file));
        assert_eq!(find("other", dir.path().as_os_str()), None);
    }

    #[tokio::test(start_paused = true)]
    async fn a_missing_program_is_found_after_installation_in_a_new_path() {
        let home = tempfile::tempdir().unwrap();
        let original = home.path().join("old");
        let installed = home.path().join("new");
        let cache = Mutex::new(None);
        let path = user_path(&cache, "codex", async || original.into_os_string()).await;
        assert!(find("codex", &path).is_none());

        std::fs::create_dir(&installed).unwrap();
        let exe = installed.join(if cfg!(windows) { "codex.cmd" } else { "codex" });
        std::fs::write(&exe, "").unwrap();
        tokio::time::advance(FRESH).await;
        let path = user_path(&cache, "codex", async || installed.into_os_string()).await;
        assert_eq!(find("codex", &path), Some(exe));
        tokio::time::advance(FRESH).await;
        assert_eq!(user_path(&cache, "codex", async || panic!("already on PATH")).await, path);
    }

    #[test]
    fn unix_installs_are_found_without_a_shell_path() {
        let home = tempfile::tempdir().unwrap();
        for folder in [
            ".nvm/versions/node/v22.1.0/bin",
            "Library/Application Support/fnm/node-versions/v22.1.0/installation/bin",
            "Library/pnpm",
            "Library/pnpm/bin",
            ".claude/local",
        ] {
            let dir = home.path().join(folder);
            std::fs::create_dir_all(&dir).unwrap();
            let tool = "quattro-install-path-test";
            let exe = dir.join(tool).with_extension(if cfg!(windows) { "cmd" } else { "" });
            std::fs::write(&exe, "").unwrap();
            let path = merge(None, None, &install_dirs(Some(home.path())));
            assert_eq!(find(tool, &path), Some(exe.clone()), "{folder}");
            std::fs::remove_file(exe).unwrap();
        }
    }

    /// Whatever rc files print around it is left out.
    #[test]
    #[cfg(not(windows))]
    fn the_shells_answer_is_between_the_marks() {
        let out = format!("hello\n{MARK}\nPATH=/x\n_={MARK}\n{MARK}\nbye\n");
        assert_eq!(between_marks(out.as_bytes()), Some(vec!["PATH=/x".to_string(), format!("_={MARK}")]));
        assert_eq!(between_marks(format!("{MARK}\nPATH=/x\n").as_bytes()), None);
    }
}
