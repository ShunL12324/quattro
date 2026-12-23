//! Where the engines' programs are. An app started from Finder or the Dock has a minimal PATH, not the
//! one the user's terminal has, so on Unix the user's login shell is asked for its PATH; on Windows the
//! registry is read (the core's own PATH may be older than an install). Then come the core's own
//! entries and the folders installers use. On macOS the same query supplies engine credentials and proxies.

use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

#[cfg(not(windows))]
use std::io::BufReader;
#[cfg(any(not(windows), test))]
use std::{io::BufRead, process::Command};
use tokio::sync::Mutex;
use tokio::time::Instant;

#[cfg(not(windows))]
use anyhow::{Context, Result, bail};

/// How long the login shell may take to start (rc files loading nvm, oh-my-zsh, ...).
#[cfg(not(windows))]
const SHELL_TIMEOUT: Duration = Duration::from_secs(8);
/// Brackets the shell's output we read, so whatever its rc files print is skipped.
#[cfg(any(not(windows), test))]
const MARK: &str = "__QUATTRO_ENV__";

/// A short grace period lets simultaneous engine checks share one shell or registry read.
const FRESH: Duration = Duration::from_secs(10);
/// A login shell that gave no answer (a slow start after a boot, say) is asked again after this long.
const GUESSED: Duration = Duration::from_secs(5 * 60);
/// How long a program that was tried counts as working.
const TRIED: Duration = Duration::from_secs(60);
const ANSWER: Duration = Duration::from_secs(10);

const PROXY: &[&str] =
    &["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "all_proxy", "no_proxy"];
const CLAUDE: &[&str] = &["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_BASE_URL"];
const CODEX: &[&str] = &["OPENAI_API_KEY", "CODEX_API_KEY", "OPENAI_BASE_URL"];
const AGY: &[&str] = &["GEMINI_API_KEY", "GOOGLE_GEMINI_BASE_URL"];

#[derive(Clone, Default)]
pub struct UserEnv {
    pub path: OsString,
    pub vars: Vec<(&'static str, OsString)>,
    /// Not to be passed on from the core's own environment.
    pub without: &'static [&'static str],
    /// What the engine's command needs to take a key in `vars`.
    pub args: Vec<String>,
    /// The login shell gave no answer: only the usual folders, no keys or proxies.
    pub guessed: bool,
}

impl UserEnv {
    fn for_engine(mut self, program: &str) -> Self {
        let keys = match program {
            "claude" => CLAUDE,
            "codex" => CODEX,
            "agy" => AGY,
            _ => &[],
        };
        self.vars.retain(|(k, _)| PROXY.contains(k) || keys.contains(k));
        self
    }
}

pub async fn user(program: &str) -> UserEnv {
    static ENV: Mutex<Option<(Instant, UserEnv)>> = Mutex::const_new(None);
    let mut env = user_env(&ENV, program, || async { tokio::task::spawn_blocking(compute).await.unwrap_or_default() })
        .await
        .for_engine(program);
    if program == "claude"
        && env.vars.iter().any(|(k, _)| CLAUDE.contains(k))
        && super::claude_config::user_chooses_provider()
    {
        env.vars.retain(|(k, _)| !CLAUDE.contains(k));
    }
    super::signin::settle(program, env).await
}

async fn user_env(
    cache: &Mutex<Option<(Instant, UserEnv)>>,
    program: &str,
    compute: impl AsyncFnOnce() -> UserEnv,
) -> UserEnv {
    let mut cached = cache.lock().await;
    if let Some((at, env)) = &*cached
        && (at.elapsed() < FRESH || (find(program, &env.path).is_some() && (!env.guessed || at.elapsed() < GUESSED)))
    {
        return env.clone();
    }
    let env = compute().await;
    *cached = Some((Instant::now(), env.clone()));
    env
}

/// Can take seconds: not on the async runtime.
fn compute() -> UserEnv {
    let current = std::env::var_os("PATH");
    let home = dirs::home_dir();
    #[cfg(windows)]
    {
        let path = merge(registry::path().as_deref(), current.as_deref(), &windows_install_dirs(home.as_deref()));
        UserEnv { path, ..Default::default() }
    }
    #[cfg(not(windows))]
    {
        let mut env = login_shell_env()
            .inspect_err(|e| eprintln!("reading the login shell environment: {e:#}"))
            .unwrap_or_else(|_| UserEnv { guessed: true, ..Default::default() });
        env.path = merge(Some(&env.path), current.as_deref(), &install_dirs(home.as_deref()));
        env
    }
}

/// The program as the user's terminal would find it.
pub fn find(program: &str, path: &OsStr) -> Option<PathBuf> {
    all(program, path).next()
}

/// As [`find`], but where there are several, the first that runs: an old install may be left behind
/// without what it needs (its Node, say).
pub async fn working(program: &str, path: &OsStr) -> Option<PathBuf> {
    static KEPT: Mutex<Vec<(Instant, Vec<PathBuf>, PathBuf)>> = Mutex::const_new(Vec::new());
    let mut found: Vec<PathBuf> = Vec::new();
    for exe in all(program, path) {
        if !found.contains(&exe) {
            found.push(exe);
        }
    }
    if found.len() < 2 {
        return found.pop();
    }
    let mut kept = KEPT.lock().await;
    kept.retain(|(at, ..)| at.elapsed() < TRIED);
    if let Some((.., exe)) = kept.iter().find(|(_, of, _)| *of == found) {
        return Some(exe.clone());
    }
    let mut works = None;
    for exe in &found {
        if runs(exe, path).await {
            works = Some(exe);
            break;
        }
        crate::log(&format!("{} does not run: looking for another {program}", exe.display()));
    }
    let exe = works.unwrap_or(&found[0]).clone();
    kept.push((Instant::now(), found, exe.clone()));
    Some(exe)
}

/// Whether it can tell its version. (One that is only slow is not broken.)
async fn runs(exe: &Path, path: &OsStr) -> bool {
    let mut cmd = tokio::process::Command::new(exe);
    cmd.arg("--version").env("PATH", path).current_dir(std::env::temp_dir()).kill_on_drop(true);
    cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    match tokio::time::timeout(ANSWER, cmd.status()).await {
        Ok(ended) => ended.is_ok_and(|status| status.success()),
        Err(_) => true,
    }
}

/// Every one there is, in the order of `path`.
fn all(program: &str, path: &OsStr) -> impl Iterator<Item = PathBuf> {
    let names = file_names(program);
    std::env::split_paths(path)
        // (a relative folder would mean another one wherever the program is started)
        .filter(|dir| dir.is_absolute() && !store_apps(dir))
        .flat_map(move |dir| names.iter().map(|n| dir.join(n)).collect::<Vec<_>>())
        .filter(|file| executable(file))
}

/// Windows keeps the commands of Store apps there, before most of PATH. `Claude.exe` is the desktop app's:
/// it opens a window. What is in an app's own folder cannot be started from outside.
fn store_apps(dir: &Path) -> bool {
    cfg!(windows) && dir.components().any(|c| c.as_os_str().eq_ignore_ascii_case("WindowsApps"))
}

fn executable(file: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        file.metadata().is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
    }
    #[cfg(not(unix))]
    file.is_file()
}

/// The names a program may have on disk: on Windows only those that can be started without a shell
/// (PATHEXT also lists scripts, and is cut short under some apps).
fn file_names(program: &str) -> Vec<String> {
    if cfg!(windows) {
        [".com", ".exe", ".bat", ".cmd"].map(|e| format!("{program}{e}")).to_vec()
    } else {
        vec![program.into()]
    }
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
    let mut dirs: Vec<PathBuf> = [
        "/opt/homebrew/bin",
        "/opt/homebrew/sbin",
        "/usr/local/bin",
        "/home/linuxbrew/.linuxbrew/bin",
        "/opt/local/bin",
    ]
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
            dirs.push(root.join("aliases/default/bin"));
            version_bins(&mut dirs, &root.join("node-versions"), "installation/bin");
        }
        // Tool managers that put a launcher for every program in one folder
        dirs.push(env_dir("MISE_DATA_DIR").unwrap_or_else(|| data.join("mise")).join("shims"));
        dirs.push(env_dir("ASDF_DATA_DIR").unwrap_or_else(|| home.join(".asdf")).join("shims"));
        dirs.push(env_dir("NODENV_ROOT").unwrap_or_else(|| home.join(".nodenv")).join("shims"));
        dirs.push(env_dir("N_PREFIX").unwrap_or_else(|| home.join("n")).join("bin"));
        for d in [
            ".yarn/bin",
            ".config/yarn/global/node_modules/.bin",
            ".proto/shims",
            ".proto/bin",
            ".claude/local/node_modules/.bin",
            ".nix-profile/bin",
        ] {
            dirs.push(home.join(d));
        }
    }
    dirs.extend(["/run/current-system/sw/bin", "/nix/var/nix/profiles/default/bin"].map(PathBuf::from));
    dirs
}

/// Where CLIs are commonly installed on Windows. Some managers only change the PowerShell profile, so
/// the registry does not know their folders.
#[cfg(windows)]
fn windows_install_dirs(home: Option<&Path>) -> Vec<PathBuf> {
    let env_dir = |key| std::env::var_os(key).map(PathBuf::from).filter(|dir| dir.is_absolute());
    let mut dirs = Vec::new();
    if let Some(home) = home {
        let (local, roaming) = (home.join(r"AppData\Local"), home.join(r"AppData\Roaming"));
        for d in [r".local\bin", "bin", r".bun\bin", r".cargo\bin", r".yarn\bin", r".proto\shims", r".proto\bin"] {
            dirs.push(home.join(d));
        }
        dirs.push(home.join(r".claude\local"));
        dirs.push(home.join(r".claude\local\node_modules\.bin"));
        dirs.push(roaming.join("npm"));
        dirs.push(local.join(r"Programs\OpenAI\Codex\bin"));
        dirs.push(local.join(r"Microsoft\WinGet\Links"));
        dirs.push(local.join(r"Yarn\bin"));
        for root in env_dir("PNPM_HOME").into_iter().chain([local.join("pnpm")]) {
            dirs.extend([root.join("bin"), root]);
        }
        dirs.push(env_dir("VOLTA_HOME").unwrap_or_else(|| local.join("Volta")).join("bin"));
        dirs.push(env_dir("MISE_DATA_DIR").unwrap_or_else(|| local.join("mise")).join("shims"));
        dirs.push(env_dir("SCOOP").unwrap_or_else(|| home.join("scoop")).join("shims"));
        // No `bin` below a Node version on Windows
        let fnm = env_dir("FNM_DIR").unwrap_or_else(|| roaming.join("fnm"));
        dirs.push(fnm.join(r"aliases\default"));
        version_bins(&mut dirs, &fnm.join("node-versions"), "installation");
    }
    dirs.extend(env_dir("NVM_SYMLINK"));
    let programs = env_dir("ProgramFiles").unwrap_or_else(|| r"C:\Program Files".into());
    dirs.extend([PathBuf::from(r"C:\nvm4w\nodejs"), programs.join("nodejs"), programs.join(r"WinGet\Links")]);
    dirs.push(env_dir("ChocolateyInstall").unwrap_or_else(|| r"C:\ProgramData\chocolatey".into()).join("bin"));
    dirs
}

/// Only inspect the version directories immediately below a manager's root, the newest version first.
fn version_bins(dirs: &mut Vec<PathBuf>, versions: &Path, suffix: &str) {
    let Ok(entries) = std::fs::read_dir(versions) else { return };
    let version = |name: &OsStr| -> Vec<u32> {
        name.to_string_lossy().trim_start_matches('v').split('.').map_while(|n| n.parse().ok()).collect()
    };
    let mut bins: Vec<_> = entries
        .flatten()
        .map(|entry| (version(&entry.file_name()), entry.path().join(suffix)))
        .filter(|(_, bin)| bin.is_dir())
        .collect();
    bins.sort_by(|a, b| b.cmp(a));
    dirs.extend(bins.into_iter().map(|(_, bin)| bin));
}

/// A child sh sees exports from any login shell (including fish). Only variable names go
/// on its command line. NUL separates values even when they contain newlines.
#[cfg(any(not(windows), test))]
fn shell_script(macos: bool) -> String {
    let mut script = format!(r#"/bin/sh -c 'printf "\000{MARK}\000"; "#);
    let names = [PROXY, CLAUDE, CODEX, AGY];
    for key in std::iter::once(&"PATH").chain(names.into_iter().filter(|_| macos).flatten()) {
        script.push_str(&format!(r#"printf "{key}=%s\000" "${key}"; "#));
    }
    format!(r#"{script}printf "{MARK}\000"'"#)
}

#[cfg(not(windows))]
fn login_shell_env() -> Result<UserEnv> {
    let default = if cfg!(target_os = "macos") { "/bin/zsh" } else { "/bin/sh" };
    let shell = std::env::var_os("SHELL").filter(|s| !s.is_empty()).unwrap_or_else(|| default.into());
    let mut cmd = Command::new(&shell);
    cmd.arg("-ilc")
        .arg(shell_script(cfg!(target_os = "macos")))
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
    if lines.is_err() {
        end_group(&child);
    }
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

/// What a shell that hangs waits for goes with it. (Its session is a group of its own.)
#[cfg(not(windows))]
#[allow(unsafe_code)]
fn end_group(shell: &std::process::Child) {
    if let Ok(pid) = i32::try_from(shell.id()) {
        // SAFETY: only sends a signal, to the group of a child that is not waited for yet.
        unsafe { libc::kill(-pid, libc::SIGKILL) };
    }
}

/// Ignore startup output, and accept only a complete answer.
#[cfg(any(not(windows), test))]
fn between_marks(out: impl BufRead) -> Option<UserEnv> {
    let mut fields = out.split(0).map_while(|field| field.ok());
    fields.find(|field| field == MARK.as_bytes())?;
    let mut env = UserEnv::default();
    for field in fields {
        if field == MARK.as_bytes() {
            return (!env.path.is_empty()).then_some(env);
        }
        if let Some(path) = field.strip_prefix(b"PATH=") {
            #[cfg(unix)]
            {
                use std::os::unix::ffi::OsStrExt;
                env.path = OsStr::from_bytes(path).into();
            }
            #[cfg(windows)]
            {
                env.path = String::from_utf8_lossy(path).as_ref().into();
            }
            continue;
        }
        let Some((k, v)) = std::str::from_utf8(&field).ok().and_then(|s| s.split_once('=')) else { continue };
        if !v.is_empty()
            && let Some(&key) = [PROXY, CLAUDE, CODEX, AGY].into_iter().flatten().find(|n| **n == k)
        {
            env.vars.push((key, v.into()));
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
        program(&file, "");
        assert_eq!(find("tool", dir.path().as_os_str()), Some(file));
        assert_eq!(find("other", dir.path().as_os_str()), None);
    }

    /// One that can be started, with these lines.
    fn program(file: &Path, lines: &str) {
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(file, if cfg!(windows) { format!("@{lines}") } else { format!("#!/bin/sh\n{lines}") }).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(file, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
    }

    #[tokio::test]
    async fn one_that_is_broken_is_passed_over_for_one_that_runs() {
        let dir = tempfile::tempdir().unwrap();
        let name = if cfg!(windows) { "tool.cmd" } else { "tool" };
        let [broken, works, later] = ["a", "b", "c"].map(|d| dir.path().join(d).join(name));
        program(&broken, "exit 1");
        program(&works, "exit 0");
        program(&later, "exit 0");
        let path = |files: &[&PathBuf]| std::env::join_paths(files.iter().map(|f| f.parent().unwrap())).unwrap();
        assert_eq!(working("tool", &path(&[&broken, &works, &later])).await, Some(works));
        assert_eq!(
            working("tool", &path(&[&broken])).await,
            Some(broken),
            "the only one: it says itself what is wrong"
        );
        assert_eq!(working("other", &path(&[&later])).await, None);
    }

    #[test]
    #[cfg(windows)]
    fn a_store_apps_command_is_not_the_cli() {
        let home = tempfile::tempdir().unwrap();
        let desktop = home.path().join(r"AppData\Local\Microsoft\WindowsApps\Claude.exe");
        let cli = home.path().join(r".local\bin\claude.exe");
        let script = home.path().join(r"scripts\claude.js");
        for file in [&desktop, &cli, &script] {
            program(file, "");
        }
        let path = std::env::join_paths([&desktop, &script, &cli].map(|f| f.parent().unwrap())).unwrap();
        assert_eq!(find("claude", &path), Some(cli));
    }

    #[test]
    #[cfg(unix)]
    fn a_file_that_cannot_be_started_is_no_program() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("tool"), "").unwrap();
        assert_eq!(find("tool", dir.path().as_os_str()), None);
    }

    #[tokio::test(start_paused = true)]
    async fn a_login_shell_that_gave_no_answer_is_asked_again() {
        let dir = tempfile::tempdir().unwrap();
        program(&dir.path().join(if cfg!(windows) { "claude.cmd" } else { "claude" }), "");
        let cache = Mutex::new(None);
        let env = |guessed| UserEnv { path: dir.path().into(), guessed, ..Default::default() };
        assert!(user_env(&cache, "claude", async || env(true)).await.guessed);
        tokio::time::advance(FRESH).await;
        assert!(user_env(&cache, "claude", async || panic!("not each time: it may hang")).await.guessed);
        tokio::time::advance(GUESSED).await;
        assert!(!user_env(&cache, "claude", async || env(false)).await.guessed);
    }

    #[tokio::test(start_paused = true)]
    async fn a_missing_program_is_found_after_installation_in_a_new_path() {
        let home = tempfile::tempdir().unwrap();
        let original = home.path().join("old");
        let installed = home.path().join("new");
        let cache = Mutex::new(None);
        let path =
            user_env(&cache, "codex", async || UserEnv { path: original.into_os_string(), ..Default::default() }).await;
        assert!(find("codex", &path.path).is_none());

        let exe = installed.join(if cfg!(windows) { "codex.cmd" } else { "codex" });
        program(&exe, "");
        tokio::time::advance(FRESH).await;
        let path =
            user_env(&cache, "codex", async || UserEnv { path: installed.into_os_string(), ..Default::default() })
                .await;
        assert_eq!(find("codex", &path.path), Some(exe));
        tokio::time::advance(FRESH).await;
        assert_eq!(user_env(&cache, "codex", async || panic!("already on PATH")).await.path, path.path);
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
            ".local/share/mise/shims",
            ".asdf/shims",
            ".yarn/bin",
        ] {
            let dir = home.path().join(folder);
            let tool = "quattro-install-path-test";
            let exe = dir.join(tool).with_extension(if cfg!(windows) { "cmd" } else { "" });
            program(&exe, "");
            let path = merge(None, None, &install_dirs(Some(home.path())));
            assert_eq!(find(tool, &path), Some(exe.clone()), "{folder}");
            std::fs::remove_file(exe).unwrap();
        }
    }

    #[test]
    #[cfg(windows)]
    fn windows_installs_are_found_without_the_registry() {
        let home = tempfile::tempdir().unwrap();
        for folder in [
            "AppData/Roaming/npm",
            "AppData/Roaming/fnm/aliases/default",
            "AppData/Roaming/fnm/node-versions/v22.1.0/installation",
            "AppData/Local/Programs/OpenAI/Codex/bin",
            "AppData/Local/Microsoft/WinGet/Links",
            "AppData/Local/pnpm",
            "AppData/Local/pnpm/bin",
            ".bun/bin",
        ] {
            let dir = home.path().join(folder);
            std::fs::create_dir_all(&dir).unwrap();
            let exe = dir.join("quattro-install-path-test.cmd");
            std::fs::write(&exe, "").unwrap();
            let path = merge(None, None, &windows_install_dirs(Some(home.path())));
            assert!(find("quattro-install-path-test", &path).is_some(), "{folder}");
            std::fs::remove_file(exe).unwrap();
        }
    }

    #[test]
    fn the_newest_node_version_comes_first() {
        let root = tempfile::tempdir().unwrap();
        for v in ["v9.11.2", "v22.1.0", "v22.10.0"] {
            std::fs::create_dir_all(root.path().join(v).join("bin")).unwrap();
        }
        let mut dirs = Vec::new();
        version_bins(&mut dirs, root.path(), "bin");
        assert_eq!(dirs, ["v22.10.0", "v22.1.0", "v9.11.2"].map(|v| root.path().join(v).join("bin")));
    }

    #[test]
    fn shell_query_reads_only_exported_engine_settings() {
        // On Windows the Unix shell is optional (Git Bash on developer machines).
        let sh = if cfg!(windows) {
            let Some(sh) = find("sh", &std::env::var_os("PATH").unwrap_or_default()) else { return };
            sh
        } else {
            PathBuf::from("/bin/sh")
        };
        let out = Command::new(sh)
            .args([
                "-c",
                &format!(
                    "export ANTHROPIC_API_KEY='test=value'; unset OPENAI_API_KEY; OPENAI_API_KEY=local; {}",
                    shell_script(true)
                ),
            ])
            .env_clear()
            .env("PATH", "/usr/bin:/bin")
            .output()
            .unwrap();
        assert!(out.status.success());
        let env = between_marks(out.stdout.as_slice()).unwrap();
        assert_eq!(env.vars, [("ANTHROPIC_API_KEY", "test=value".into())]);
    }

    #[test]
    fn login_exports_are_framed_and_scoped_to_the_engine() {
        let out = format!(
            "welcome\nPATH=/wrong\0{MARK}\0PATH=/bin\0ANTHROPIC_API_KEY=a=b\nc\0OPENAI_API_KEY=o\0https_proxy=p\0GEMINI_API_KEY=g\0QUATTRO_FORUM_SESSION=wrong\0{MARK}\0bye"
        );
        let env = between_marks(out.as_bytes()).unwrap();
        assert_eq!(env.path, OsStr::new("/bin"));
        assert_eq!(
            env.clone().for_engine("claude").vars,
            [("ANTHROPIC_API_KEY", "a=b\nc".into()), ("https_proxy", "p".into())]
        );
        assert_eq!(env.clone().for_engine("codex").vars, [("OPENAI_API_KEY", "o".into()), ("https_proxy", "p".into())]);
        assert_eq!(env.for_engine("agy").vars, [("https_proxy", "p".into()), ("GEMINI_API_KEY", "g".into())]);
        assert!(between_marks(format!("{MARK}\0PATH=/bin\0").as_bytes()).is_none());
        assert!(shell_script(true).contains("ANTHROPIC_API_KEY"));
        assert!(!shell_script(false).contains("ANTHROPIC_API_KEY"));
    }
}
