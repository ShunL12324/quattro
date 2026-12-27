//! How each engine's CLI is started, as the user may change it (Settings → Engines): another
//! executable, extra arguments, extra environment variables. Kept in `<home>/engines.json`.
//!
//! Quattro drives each engine through flags and variables of its own; a setting that would change
//! them is refused (`reserved_flags`, `reserved_env`). The extra arguments go either right after
//! the executable, before Quattro's (a wrapper's own options: every run of the CLI gets them), or,
//! by default, where they cannot change what Quattro's flags mean:
//!   claude — after Quattro's flags when a session starts (`claude --bg …`), before the message;
//!            not to `claude stop` / `claude rm`;
//!   codex  — after `app-server` and its options (one server for every Codex member);
//!   agy    — after `acp --dangerously-skip-permissions`.
//! The executable is found as the user's terminal finds it (crate::runtime::user_path), or the command runs
//! through the user's login shell (an alias or a shell function). The executable and the variables
//! apply to every run of the engine's CLI (also the model and quota probes). New engine processes
//! use the setting; running ones keep theirs until they start again. Quattro never reads the CLIs'
//! credential files: a preview only masks what it shows.

use super::Engine;
use std::collections::BTreeMap;
use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::sync::{OnceLock, PoisonError, RwLock};
use std::time::Duration;

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio::process::Command;

use crate::coded::coded;

/// How long `<program> --version` may take when a setting is checked.
const CHECK_TIMEOUT: Duration = Duration::from_secs(20);

/// An engine's launch setting; empty: as Quattro starts it by default.
#[derive(Serialize, Deserialize, Clone, Default, Debug, PartialEq)]
pub struct Launch {
    /// The executable: a name looked up on PATH, or a path. None: the engine's usual name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub program: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub args: Vec<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub env: BTreeMap<String, String>,
    /// The extra arguments right after the executable, before Quattro's (a wrapper's own).
    #[serde(default, skip_serializing_if = "is_false")]
    pub args_first: bool,
    /// Started through the user's login shell, where the executable may be an alias or a function.
    #[serde(default, skip_serializing_if = "is_false")]
    pub shell: bool,
}

fn is_false(b: &bool) -> bool {
    !*b
}

impl Launch {
    /// The executable to run for `engine`.
    pub fn program(&self, engine: &str) -> String {
        self.program.clone().unwrap_or_else(|| engine.to_string())
    }

    /// The extra arguments where the engine puts them, after Quattro's (none when they go first).
    pub fn engine_args(&self) -> &[String] {
        if self.args_first { &[] } else { &self.args }
    }

    /// The engine's CLI with `args`, as the setting says: the executable as found, the extra
    /// arguments first when they go first, through the login shell when so set, with PATH and the
    /// setting's variables.
    pub async fn command<S: Into<String>>(&self, engine: &str, args: impl IntoIterator<Item = S>) -> Command {
        let path = crate::runtime::user_path::get().await;
        let mut rest: Vec<String> = if self.args_first { self.args.clone() } else { vec![] };
        rest.extend(args.into_iter().map(Into::into));
        let (program, argv) = self.invocation(engine, rest, &path);
        let mut cmd = crate::daemon::start::program(program);
        cmd.args(argv).env("PATH", &*path).envs(&self.env);
        cmd
    }

    /// Whether the program runs as a Windows batch file (`.cmd`, `.bat`, a wrapper or an npm shim):
    /// cmd.exe takes no line break in an argument.
    pub async fn batch(&self, engine: &str) -> bool {
        if self.shell || !cfg!(windows) {
            return false;
        }
        let path = crate::runtime::user_path::get().await;
        resolve(&self.program(engine), &path)
            .and_then(|f| f.extension().map(|e| e.eq_ignore_ascii_case("cmd") || e.eq_ignore_ascii_case("bat")))
            .unwrap_or(false)
    }

    /// What is started for `rest` after the executable: the login shell, PowerShell for a `.ps1`
    /// script, else the executable as found on `path` (as named when it is not found).
    fn invocation(&self, engine: &str, rest: Vec<String>, path: &OsStr) -> (PathBuf, Vec<String>) {
        let program = self.program(engine);
        if self.shell
            && let Some(shell) = crate::runtime::user_path::login_shell()
        {
            let argv = shell_argv(&shell, &program).into_iter().chain(rest).collect();
            return (shell, argv);
        }
        match resolve(&program, path) {
            Some(found) if found.extension().is_some_and(|e| e.eq_ignore_ascii_case("ps1")) => {
                let script = found.to_string_lossy().into_owned();
                let argv = ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File"].map(String::from);
                (PathBuf::from("powershell.exe"), argv.into_iter().chain([script]).chain(rest).collect())
            }
            Some(found) => (found, rest),
            None => (PathBuf::from(program), rest),
        }
    }
}

/// The login shell's arguments that run `program` with the ones that follow: `-ilc '<program> "$@"'
/// <program>` (sh, bash, zsh: the first one after the script is `$0`), `-ilc '<program> $argv'` (fish).
/// The program is written as typed, so an alias is expanded.
fn shell_argv(shell: &Path, program: &str) -> Vec<String> {
    let fish = shell.file_name().is_some_and(|n| n == "fish");
    if fish {
        vec!["-ilc".into(), format!("{program} $argv")]
    } else {
        vec!["-ilc".into(), format!("{program} \"$@\""), program.to_string()]
    }
}

/// Where the settings are kept (none in tests), and the settings by engine.
#[derive(Default)]
struct Settings {
    home: Option<PathBuf>,
    all: BTreeMap<String, Launch>,
}

fn store() -> &'static RwLock<Settings> {
    static STORE: OnceLock<RwLock<Settings>> = OnceLock::new();
    STORE.get_or_init(Default::default)
}

fn file(home: &Path) -> PathBuf {
    home.join("engines.json")
}

/// Reads the settings of `home` (at daemon start).
pub fn load(home: &Path) {
    let all = std::fs::read_to_string(file(home))
        .ok()
        .and_then(|t| serde_json::from_str::<BTreeMap<String, Launch>>(&t).ok())
        .unwrap_or_default();
    *store().write().unwrap_or_else(PoisonError::into_inner) = Settings { home: Some(home.to_path_buf()), all };
}

/// The engine's setting (the default when none is saved).
pub fn get(engine: &str) -> Launch {
    store().read().unwrap_or_else(PoisonError::into_inner).all.get(engine).cloned().unwrap_or_default()
}

impl Settings {
    /// Publish the new settings only after the complete file has been replaced.
    fn save(&mut self, engine: &str, launch: Launch) -> Result<()> {
        let mut next = self.all.clone();
        if launch == Launch::default() {
            next.remove(engine);
        } else {
            next.insert(engine.to_string(), launch);
        }
        if let Some(home) = &self.home {
            let partial = home.join("engines.json.partial");
            std::fs::write(&partial, serde_json::to_string_pretty(&next)?)?;
            std::fs::rename(&partial, file(home))?;
        }
        self.all = next;
        Ok(())
    }
}

/// The flags Quattro gives the engine itself (shown as required in a preview).
fn required_flags(engine: Engine) -> &'static [&'static str] {
    match engine {
        Engine::Claude => &[
            "--bg",
            "--resume",
            "--name",
            "--permission-mode",
            "--model",
            "--effort",
            "--settings",
            "--append-system-prompt-file",
            "--",
        ],
        Engine::Codex => &["app-server", "--listen", "--ws-auth", "--ws-token-file"],
        Engine::Agy => &["acp", "--dangerously-skip-permissions"],
    }
}

/// Flags the extra arguments may not carry: Quattro's own, and those that would change how the
/// engine talks to Quattro (print mode, another conversation, permission prompts).
fn reserved_flags(engine: Engine) -> Vec<&'static str> {
    let mut flags = required_flags(engine).to_vec();
    flags.extend(match engine {
        Engine::Claude => &[
            "-r",
            "--continue",
            "-c",
            "--print",
            "-p",
            "--session-id",
            "--fork-session",
            "--output-format",
            "--input-format",
            "--system-prompt",
            "--system-prompt-file",
            "--dangerously-skip-permissions",
        ][..],
        Engine::Codex => &["--"][..],
        Engine::Agy => &[
            "--print",
            "-p",
            "--prompt",
            "--prompt-interactive",
            "-i",
            "--output-format",
            "--input-format",
            "--conversation",
            "--resume",
            "-r",
            "--continue",
            "-c",
            "--model",
            "--effort",
            "--mode",
            "--",
        ][..],
    });
    flags
}

/// Variables Quattro sets for the engine's processes (the member's identity, its temp folder,
/// PATH with `quattro` first, agy's update switch).
fn reserved_env(engine: Engine, key: &str) -> bool {
    let k = key.to_ascii_uppercase();
    k.starts_with("QUATTRO_")
        || matches!(k.as_str(), "PATH" | "TEMP" | "TMP" | "TMPDIR")
        || (engine == Engine::Agy && k == "AGY_CLI_DISABLE_AUTO_UPDATE")
}

/// A value not to show in full: a token, key, password or the like.
pub fn secret(key: &str) -> bool {
    let k = key.to_ascii_uppercase();
    ["TOKEN", "KEY", "SECRET", "PASSWORD", "PASSWD", "AUTH", "CREDENTIAL", "COOKIE", "PRIVATE"]
        .iter()
        .any(|w| k.contains(w))
}

pub fn masked(key: &str, value: &str) -> String {
    if secret(key) && !value.is_empty() { "••••••••".into() } else { value.to_string() }
}

/// Splits arguments as typed: blanks separate them, single or double quotes keep blanks in one
/// (no backslash escapes, so Windows paths stay as typed).
pub fn split_args(line: &str) -> Result<Vec<String>> {
    let mut args = Vec::new();
    let mut cur: Option<String> = None;
    let mut quote: Option<char> = None;
    for c in line.chars() {
        match quote {
            Some(q) if c == q => quote = None,
            Some(_) => cur.get_or_insert_default().push(c),
            None if c == '"' || c == '\'' => {
                quote = Some(c);
                cur.get_or_insert_default();
            }
            None if c.is_whitespace() => args.extend(cur.take()),
            None => cur.get_or_insert_default().push(c),
        }
    }
    if let Some(q) = quote {
        return Err(coded(
            "launch_args_quote",
            json!({ "quote": q.to_string() }),
            format!("a {q} quote is not closed"),
        ));
    }
    args.extend(cur);
    Ok(args)
}

/// What the app sends to change a setting. An env entry without a value keeps the value saved
/// (a secret the app was only shown masked).
#[derive(Deserialize)]
pub struct Change {
    #[serde(default)]
    pub executable: Option<String>,
    #[serde(default)]
    pub args: Args,
    #[serde(default)]
    pub env: Vec<EnvChange>,
    #[serde(default)]
    pub args_first: bool,
    #[serde(default)]
    pub shell: bool,
}

/// Extra arguments: a list, or one line as typed ([`split_args`]).
#[derive(Deserialize)]
#[serde(untagged)]
pub enum Args {
    List(Vec<String>),
    Line(String),
}

impl Default for Args {
    fn default() -> Self {
        Self::List(vec![])
    }
}

#[derive(Deserialize)]
pub struct EnvChange {
    pub key: String,
    #[serde(default)]
    pub value: Option<String>,
}

/// The setting a change asks for, checked against what Quattro needs.
fn validate(engine: Engine, change: Change) -> Result<Launch> {
    let program = change.executable.map(|p| p.trim().to_string()).filter(|p| !p.is_empty() && p != engine.name());
    let args = match change.args {
        Args::Line(line) => split_args(&line)?,
        Args::List(list) => list,
    };
    let reserved = reserved_flags(engine);
    for a in &args {
        let flag = a.split_once('=').map_or(a.as_str(), |(f, _)| f);
        if reserved.contains(&flag) {
            return Err(coded(
                "launch_reserved_flag",
                json!({ "flag": flag }),
                format!("{flag} is set by Quattro (it drives the engine through it)"),
            ));
        }
    }
    let saved = get(engine.name()).env;
    let mut env = BTreeMap::new();
    for e in change.env {
        let key = e.key.trim().to_string();
        if key.is_empty() || key.contains(['=', '\0']) || key.chars().any(char::is_whitespace) {
            return Err(coded("launch_env_name", json!({ "name": key }), format!("{key:?} is not a variable name")));
        }
        if reserved_env(engine, &key) {
            return Err(coded("launch_reserved_env", json!({ "name": key }), format!("{key} is set by Quattro")));
        }
        let value = match e.value {
            Some(v) => v,
            None => saved.get(&key).cloned().with_context(|| format!("{key} has no value"))?,
        };
        if value.contains('\0') {
            return Err(coded("launch_env_name", json!({ "name": key }), format!("{key}'s value is not valid")));
        }
        env.insert(key, value);
    }
    // no login shell on Windows
    let shell = change.shell && crate::runtime::user_path::login_shell().is_some();
    Ok(Launch { program, args, env, args_first: change.args_first, shell })
}

/// `~/…` as the home folder's.
pub(crate) fn expand_home(program: &str) -> PathBuf {
    match (program.strip_prefix("~/").or_else(|| program.strip_prefix("~\\")), dirs::home_dir()) {
        (Some(rest), Some(home)) => home.join(rest),
        _ => PathBuf::from(program),
    }
}

/// The names a program may have on disk: as written, or on Windows (without an extension) with each
/// of PATHEXT's (`.exe`, `.cmd`, …), then `.ps1` (an npm shim).
fn file_names(p: &Path) -> Vec<PathBuf> {
    if !cfg!(windows) || p.extension().is_some() {
        return vec![p.to_path_buf()];
    }
    let pathext = std::env::var("PATHEXT").unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD".into());
    let mut names: Vec<PathBuf> = pathext
        .split(';')
        .filter(|e| e.starts_with('.'))
        .map(|e| PathBuf::from(format!("{}{}", p.display(), e.to_ascii_lowercase())))
        .collect();
    names.push(PathBuf::from(format!("{}.ps1", p.display())));
    names
}

/// The executable as the user's terminal would find it: a path as given (`~` for the home folder),
/// else the first match on `path`.
pub fn resolve(program: &str, path: &OsStr) -> Option<PathBuf> {
    let p = expand_home(program);
    if p.components().count() > 1 || p.is_absolute() {
        return file_names(&p).into_iter().find(|c| c.is_file());
    }
    let names = file_names(&p);
    std::env::split_paths(path).find_map(|dir| names.iter().map(|n| dir.join(n)).find(|c| c.is_file()))
}

/// Whether the file may be run (on Windows, any file found: its extension says how).
fn executable(file: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        file.metadata().is_ok_and(|m| m.permissions().mode() & 0o111 != 0)
    }
    #[cfg(not(unix))]
    {
        file.is_file()
    }
}

/// Checks that the program can be started as set (found and runnable, or known to the login
/// shell), PATH worked out again first (it may have been installed since). Then runs
/// `--version` for information only (a wrapper may not take it): its first line, or None.
async fn check(engine: &str, launch: &Launch) -> Result<Option<String>> {
    let program = launch.program(engine);
    crate::runtime::user_path::renew().await;
    if launch.shell {
        if !crate::runtime::user_path::shell_knows(&program).await {
            let shell =
                crate::runtime::user_path::login_shell().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
            return Err(coded(
                "launch_shell_missing",
                json!({ "program": program, "shell": shell }),
                format!("{shell} does not know {program}"),
            ));
        }
    } else {
        let path = crate::runtime::user_path::get().await;
        match resolve(&program, &path) {
            None if crate::runtime::user_path::shell_knows(&program).await => {
                return Err(coded(
                    "launch_program_in_shell",
                    json!({ "program": program }),
                    format!(
                        "{program} is not a file on PATH, but the login shell runs it (an alias or a function): start it through the login shell"
                    ),
                ));
            }
            None => {
                return Err(coded(
                    "launch_program_missing",
                    json!({ "program": program }),
                    format!("{program} was not found (as a path, or on PATH: {})", path.to_string_lossy()),
                ));
            }
            Some(found) if !executable(&found) => {
                let file = found.to_string_lossy().into_owned();
                return Err(coded(
                    "launch_program_not_executable",
                    json!({ "program": program, "file": file }),
                    format!("{file} may not be run (chmod +x)"),
                ));
            }
            Some(_) => {}
        }
    }
    let mut cmd = launch.command(engine, ["--version"]).await;
    cmd.stdin(std::process::Stdio::null()).kill_on_drop(true);
    let text = match tokio::time::timeout(CHECK_TIMEOUT, cmd.output()).await {
        Ok(Ok(out)) if out.status.success() => super::one_line(&crate::runtime::console::text(&out.stdout), 200),
        _ => String::new(),
    };
    Ok((!text.is_empty()).then_some(text))
}

/// Checks a change, keeps it, and answers as [`show`] does, with the version that answered (none:
/// the program printed none) and whether the engine now works: it is asked for its models with
/// the new command (`available`; `probe_error`: why not), as the engine list and pickers see it.
pub async fn change(app: &crate::app::App, engine: Engine, change: Change) -> Result<serde_json::Value> {
    let launch = validate(engine, change)?;
    let version = check(engine.name(), &launch).await?;
    store().write().unwrap_or_else(PoisonError::into_inner).save(engine.name(), launch)?;
    let probe = crate::engine::catalog::reprobe(engine).await;
    let mut v = show(app, engine).await;
    v["version"] = version.into();
    v["available"] = probe.as_ref().is_ok_and(|m| !m.is_empty()).into();
    v["probe_error"] = probe.err().map(|e| format!("{e:#}")).into();
    Ok(v)
}

/// The command a change would give, before it is saved (nothing is run or kept).
pub async fn try_change(app: &crate::app::App, engine: Engine, change: Change) -> Result<serde_json::Value> {
    let launch = validate(engine, change)?;
    Ok(json!({ "preview": preview(app, engine, &launch).await }))
}

/// The setting as the app edits it (a secret's value left out), and the command it gives.
pub async fn show(app: &crate::app::App, engine: Engine) -> serde_json::Value {
    let launch = get(engine.name());
    let env: Vec<_> = launch
        .env
        .iter()
        .map(|(k, v)| json!({ "key": k, "value": (!secret(k)).then_some(v), "secret": secret(k) }))
        .collect();
    let config = json!({
        "executable": launch.program,
        "args": launch.args,
        "env": env,
        "args_first": launch.args_first,
        "shell": launch.shell,
    });
    json!({ "config": config, "preview": preview(app, engine, &launch).await })
}

/// One argument of a preview.
#[derive(Serialize, Debug, PartialEq)]
pub struct Arg {
    pub value: String,
    /// "quattro", "user" (the setting's), "placeholder" (a member's value, in angle brackets), or
    /// "shell" (the login shell that runs the command).
    pub from: &'static str,
    /// Quattro drives the engine through it (a flag of its own, or that flag's value).
    pub required: bool,
}

/// One variable of a preview.
#[derive(Serialize, Debug)]
pub struct EnvEntry {
    pub key: String,
    pub value: String,
    pub masked: bool,
    /// "quattro" (Quattro sets it), "daemon" (passed on from the daemon's environment), "user".
    pub from: &'static str,
}

impl EnvEntry {
    pub fn new(key: &str, value: &str, from: &'static str) -> Self {
        Self { key: key.to_string(), value: masked(key, value), masked: secret(key) && !value.is_empty(), from }
    }
}

/// An engine's command around the setting's extra arguments (`before` them, `after` them), and
/// its environment, as the engine module builds it.
pub struct Parts {
    pub before: Vec<String>,
    pub after: Vec<String>,
    pub env: Vec<EnvEntry>,
    pub notes: Vec<Note>,
}

/// A remark on how an engine is started: a code the app translates (with its params), and the
/// English text for everyone else.
#[derive(Serialize, Debug)]
pub struct Note {
    pub code: &'static str,
    pub params: BTreeMap<&'static str, String>,
    pub text: &'static str,
}

impl Note {
    pub fn new(code: &'static str, text: &'static str) -> Self {
        Self { code, params: BTreeMap::new(), text }
    }
}

/// The command an engine starts with, as Quattro would start it (a member's values as
/// placeholders).
#[derive(Serialize, Debug)]
pub struct Preview {
    pub argv: Vec<Arg>,
    pub env: Vec<EnvEntry>,
    pub cwd: String,
    /// The executable as found (None: not found, or run through the login shell).
    pub resolved: Option<String>,
    /// The folders looked in, when the executable was not found.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub searched: Vec<String>,
    /// The user's login shell, which may run the command (None on Windows).
    pub shell: Option<String>,
    /// What more holds for this engine.
    pub notes: Vec<Note>,
}

/// Variables of a preview: passed on from the daemon, then the user's, which may override a
/// passed-on one but never Quattro's.
pub fn preview_env(quattro: &[(String, String)], daemon: &[(String, String)], user: &Launch) -> Vec<EnvEntry> {
    let mut out: Vec<EnvEntry> = daemon
        .iter()
        .filter(|(k, _)| !user.env.contains_key(k) && !quattro.iter().any(|(q, _)| q == k))
        .map(|(k, v)| EnvEntry::new(k, v, "daemon"))
        .collect();
    out.extend(user.env.iter().map(|(k, v)| EnvEntry::new(k, v, "user")));
    out.extend(quattro.iter().map(|(k, v)| EnvEntry::new(k, v, "quattro")));
    out
}

/// A member's environment as Quattro sets it (crate::scheduler::member_env), a member's own values
/// as placeholders.
async fn member_env(app: &crate::app::App) -> Vec<(String, String)> {
    let p = |k: &str, v: &str| (k.to_string(), v.to_string());
    vec![
        p("QUATTRO_URL", &format!("http://127.0.0.1:{}", app.cfg.port)),
        p("QUATTRO_GROUP", "<group id>"),
        p("QUATTRO_MEMBER", "<member>"),
        p("QUATTRO_HOME", &app.cfg.home.to_string_lossy()),
        p(crate::runtime::leftovers::ENV, &crate::runtime::leftovers::owner(&app.cfg.home)),
        p(crate::daemon::auth::ENV, &app.cfg.token),
        p("TEMP", "<member temp folder>"),
        p("TMP", "<member temp folder>"),
        p("TMPDIR", "<member temp folder>"),
        ("PATH".into(), crate::scheduler::engine_path(app).await),
    ]
}

/// The argv of a preview: Quattro's parts around the user's arguments, each marked.
fn mark(engine: Engine, parts: &Parts, user: &Launch) -> Vec<Arg> {
    let required = required_flags(engine);
    let quattro = |list: &[String], argv: &mut Vec<Arg>| {
        for v in list {
            // a required flag, or the value right after one that takes a value
            let after_flag = argv
                .last()
                .is_some_and(|a: &Arg| a.required && a.value.starts_with('-') && a.value != "--bg" && a.value != "--");
            let required = required.contains(&v.as_str()) || (after_flag && !v.starts_with('-'));
            let from = if v.contains('<') && v.contains('>') { "placeholder" } else { "quattro" };
            argv.push(Arg { value: v.clone(), from, required });
        }
    };
    let users = |argv: &mut Vec<Arg>| {
        argv.extend(user.args.iter().map(|a| Arg { value: a.clone(), from: "user", required: false }));
    };
    let mut argv = Vec::new();
    if let Some((program, rest)) = parts.before.split_first() {
        let from = if user.program.is_some() { "user" } else { "quattro" };
        argv.push(Arg { value: program.clone(), from, required: false });
        if user.args_first {
            users(&mut argv);
        }
        quattro(rest, &mut argv);
    }
    if !user.args_first {
        users(&mut argv);
    }
    quattro(&parts.after, &mut argv);
    argv
}

/// `argv` as the login shell `shell` runs it: the shell's words in place of the executable.
fn through_shell(shell: &Path, mut argv: Vec<Arg>) -> Vec<Arg> {
    let program = argv.remove(0);
    let mut words: Vec<Arg> = [shell.to_string_lossy().into_owned()]
        .into_iter()
        .chain(shell_argv(shell, &program.value))
        .map(|value| Arg { value, from: "shell", required: false })
        .collect();
    // the script names the program as the user typed it
    words[2].from = program.from;
    words.extend(argv);
    words
}

/// The command `engine` starts with under `launch`.
async fn preview(app: &crate::app::App, engine: Engine, launch: &Launch) -> Preview {
    let env = member_env(app).await;
    let parts = match engine {
        Engine::Claude => super::claude::preview(launch, &env),
        Engine::Codex => super::codex::preview(launch, &app.cfg.home, &env),
        Engine::Agy => super::agy::preview(launch, &env),
    };
    let path = crate::runtime::user_path::get().await;
    let shell = crate::runtime::user_path::login_shell();
    let mut argv = mark(engine, &parts, launch);
    let mut resolved = None;
    let mut searched = vec![];
    match shell.as_deref() {
        Some(shell) if launch.shell => argv = through_shell(shell, argv),
        _ => match resolve(&launch.program(engine.name()), &path) {
            Some(found) => resolved = Some(found.to_string_lossy().into_owned()),
            None => searched = std::env::split_paths(&*path).map(|d| d.to_string_lossy().into_owned()).collect(),
        },
    }
    Preview {
        argv,
        env: parts.env,
        cwd: "<group folder>".into(),
        resolved,
        searched,
        shell: shell.map(|s| s.to_string_lossy().into_owned()),
        notes: parts.notes,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_failed_save_keeps_the_previous_launch_settings() {
        let dir = tempfile::tempdir().unwrap();
        let mut settings = Settings { home: Some(dir.path().into()), ..Default::default() };
        let saved = Launch { program: Some("wrapper".into()), ..Default::default() };
        settings.save("agy", saved.clone()).unwrap();
        let before = std::fs::read(file(dir.path())).unwrap();
        std::fs::create_dir(dir.path().join("engines.json.partial")).unwrap();
        assert!(settings.save("agy", Launch::default()).is_err());
        assert_eq!(settings.all.get("agy"), Some(&saved));
        assert_eq!(std::fs::read(file(dir.path())).unwrap(), before);
    }

    #[test]
    fn arguments_split_as_typed() {
        assert_eq!(
            split_args(r#"--add-dir C:\work "two words" 'say "hi"' -c x=1"#).unwrap(),
            ["--add-dir", r"C:\work", "two words", r#"say "hi""#, "-c", "x=1"]
        );
        assert_eq!(split_args("  ").unwrap(), Vec::<String>::new());
        assert_eq!(split_args(r#"a "" b"#).unwrap(), ["a", "", "b"]);
        assert!(split_args(r#"--x "open"#).is_err());
    }

    #[test]
    fn quattros_own_flags_and_variables_are_refused() {
        let change = |args: &str, env: &[(&str, &str)]| Change {
            executable: None,
            args: Args::Line(args.into()),
            env: env.iter().map(|(k, v)| EnvChange { key: k.to_string(), value: Some(v.to_string()) }).collect(),
            args_first: false,
            shell: false,
        };
        assert!(validate(Engine::Claude, change("--model opus", &[])).is_err());
        assert!(validate(Engine::Claude, change("--permission-mode=default", &[])).is_err());
        assert!(validate(Engine::Claude, change("-p", &[])).is_err());
        assert!(validate(Engine::Codex, change("--listen ws://x", &[])).is_err());
        assert!(validate(Engine::Agy, change("--mode plan", &[])).is_err());
        assert!(validate(Engine::Agy, change("", &[("QUATTRO_MEMBER", "x")])).is_err());
        assert!(validate(Engine::Agy, change("", &[("Path", "x")])).is_err());
        assert!(validate(Engine::Agy, change("", &[("A B", "x")])).is_err());
        let ok = validate(Engine::Claude, change("--add-dir C:\\x --verbose", &[("HTTPS_PROXY", "http://p")])).unwrap();
        assert_eq!(ok.args, ["--add-dir", "C:\\x", "--verbose"]);
        assert_eq!(ok.env.get("HTTPS_PROXY").map(String::as_str), Some("http://p"));
        // the engine's own name is the default, not a setting
        let named = Change {
            executable: Some(" codex ".into()),
            args: Args::List(vec![]),
            env: vec![],
            args_first: false,
            shell: false,
        };
        assert_eq!(validate(Engine::Codex, named).unwrap(), Launch::default());
    }

    #[test]
    fn the_preview_marks_each_argument() {
        let list = |l: &[&str]| l.iter().map(ToString::to_string).collect::<Vec<_>>();
        let parts = Parts {
            before: list(&[
                "claude",
                "--bg",
                "--name",
                "quattro · <group> · <member>",
                "--permission-mode",
                "bypassPermissions",
                "--model",
                "<model>",
            ]),
            after: list(&["--", "<message>"]),
            env: vec![],
            notes: vec![],
        };
        let user = Launch { args: vec!["--verbose".into()], ..Default::default() };
        let got: Vec<(String, &str, bool)> =
            mark(Engine::Claude, &parts, &user).into_iter().map(|a| (a.value, a.from, a.required)).collect();
        let want = [
            ("claude", "quattro", false),
            ("--bg", "quattro", true),
            ("--name", "quattro", true),
            ("quattro · <group> · <member>", "placeholder", true),
            ("--permission-mode", "quattro", true),
            ("bypassPermissions", "quattro", true),
            ("--model", "quattro", true),
            ("<model>", "placeholder", true),
            ("--verbose", "user", false),
            ("--", "quattro", true),
            ("<message>", "placeholder", false),
        ];
        assert_eq!(got, want.map(|(v, f, r)| (v.to_string(), f, r)));

        // first: right after the executable, before Quattro's flags
        let first = Launch { args: vec!["--profile".into(), "w".into()], args_first: true, ..Default::default() };
        let got: Vec<String> = mark(Engine::Claude, &parts, &first).into_iter().map(|a| a.value).collect();
        assert_eq!(got[..5], ["claude", "--profile", "w", "--bg", "--name"]);
        assert_eq!(got.last().map(String::as_str), Some("<message>"));
        assert!(!got.contains(&"--verbose".to_string()));
    }

    #[test]
    fn through_the_login_shell_the_program_is_its_script() {
        let argv = vec![
            Arg { value: "cfuse".into(), from: "user", required: false },
            Arg { value: "--bg".into(), from: "quattro", required: true },
        ];
        let got: Vec<(String, &str)> =
            through_shell(Path::new("/bin/zsh"), argv).into_iter().map(|a| (a.value, a.from)).collect();
        let want = [
            ("/bin/zsh", "shell"),
            ("-ilc", "shell"),
            ("cfuse \"$@\"", "user"),
            ("cfuse", "shell"),
            ("--bg", "quattro"),
        ];
        assert_eq!(got, want.map(|(v, f)| (v.to_string(), f)));
        assert_eq!(shell_argv(Path::new("/usr/local/bin/fish"), "cf"), ["-ilc", "cf $argv"]);
    }

    #[tokio::test]
    async fn the_command_puts_first_arguments_after_the_executable() {
        let dir = tempfile::tempdir().unwrap();
        let name = if cfg!(windows) { "wrap.cmd" } else { "wrap" };
        let file = dir.path().join(name);
        std::fs::write(&file, "").unwrap();
        let launch = Launch {
            program: Some(file.to_string_lossy().into_owned()),
            args: vec!["--profile".into()],
            args_first: true,
            ..Default::default()
        };
        let cmd = launch.command("claude", ["--version"]).await;
        let std = cmd.as_std();
        assert_eq!(std.get_program(), file.as_os_str());
        assert_eq!(std.get_args().collect::<Vec<_>>(), ["--profile", "--version"]);
        let after = Launch { args_first: false, ..launch };
        assert_eq!(after.engine_args(), ["--profile"]);
        let cmd = after.command("claude", ["--version"]).await;
        assert_eq!(cmd.as_std().get_args().collect::<Vec<_>>(), ["--version"]);
    }

    #[test]
    fn secrets_are_masked() {
        assert!(secret("ANTHROPIC_AUTH_TOKEN") && secret("OPENAI_API_KEY") && secret("QUATTRO_TOKEN"));
        assert!(!secret("HTTPS_PROXY"));
        assert_eq!(masked("MY_SECRET", "abc"), "••••••••");
        assert_eq!(masked("HTTPS_PROXY", "http://p"), "http://p");
    }

    #[test]
    fn a_program_is_found_on_path_or_by_its_path() {
        let dir = tempfile::tempdir().unwrap();
        let name = if cfg!(windows) { "tool.exe" } else { "tool" };
        std::fs::write(dir.path().join(name), "").unwrap();
        let path = std::env::join_paths([dir.path()]).unwrap();
        assert_eq!(resolve("tool", &path), Some(dir.path().join(name)));
        assert_eq!(resolve("missing", &path), None);
        let full = dir.path().join(name);
        assert_eq!(resolve(&full.to_string_lossy(), OsStr::new("")), Some(full));
        if cfg!(windows) {
            // a .cmd shim (npm, a wrapper) is found as a terminal finds it
            std::fs::write(dir.path().join("shim.cmd"), "").unwrap();
            assert_eq!(resolve("shim", &path), Some(dir.path().join("shim.cmd")));
        }
    }

    #[test]
    fn a_tilde_is_the_home_folder() {
        let home = dirs::home_dir().unwrap();
        assert_eq!(expand_home("~/.local/bin/cfuse"), home.join(".local/bin/cfuse"));
        assert_eq!(expand_home("cfuse"), PathBuf::from("cfuse"));
    }

    #[test]
    fn user_variables_override_passed_on_ones_never_quattros() {
        let user = Launch { env: [("ANTHROPIC_BASE_URL".to_string(), "u".to_string())].into(), ..Default::default() };
        let daemon = vec![("ANTHROPIC_BASE_URL".into(), "d".into()), ("ANTHROPIC_AUTH_TOKEN".into(), "t".into())];
        let quattro = vec![("QUATTRO_TOKEN".into(), "q".into())];
        let env = preview_env(&quattro, &daemon, &user);
        let got: Vec<(&str, &str, &str)> = env.iter().map(|e| (e.key.as_str(), e.value.as_str(), e.from)).collect();
        assert_eq!(
            got,
            [
                ("ANTHROPIC_AUTH_TOKEN", "••••••••", "daemon"),
                ("ANTHROPIC_BASE_URL", "u", "user"),
                ("QUATTRO_TOKEN", "••••••••", "quattro"),
            ]
        );
    }
}
