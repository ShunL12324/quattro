//! How each engine's CLI is started, as the user may change it (Settings → Engines): another
//! executable, extra arguments, extra environment variables. Kept in `<home>/engines.json`.
//!
//! Quattro drives each engine through flags and variables of its own; a setting that would change
//! them is refused (`reserved_flags`, `reserved_env`). The extra arguments go where they cannot
//! change what Quattro's flags mean:
//!   claude — after Quattro's flags when a session starts (`claude --bg …`), before the message;
//!            not to `claude stop` / `claude rm`;
//!   codex  — after `app-server` and its options (one server for every Codex member);
//!   agy    — after `acp --dangerously-skip-permissions`.
//! The executable and the variables apply to every run of the engine's CLI (also the model and
//! quota probes). New engine processes use the setting; running ones keep theirs until they start
//! again. Quattro never reads the CLIs' credential files: a preview only masks what it shows.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{OnceLock, RwLock};
use std::time::Duration;

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::json;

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
}

impl Launch {
    /// The executable to run for `engine`.
    pub fn program(&self, engine: &str) -> String {
        self.program.clone().unwrap_or_else(|| engine.to_string())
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
    *store().write().unwrap_or_else(|e| e.into_inner()) = Settings { home: Some(home.to_path_buf()), all };
}

/// The engine's setting (the default when none is saved).
pub fn get(engine: &str) -> Launch {
    store().read().unwrap_or_else(|e| e.into_inner()).all.get(engine).cloned().unwrap_or_default()
}

/// Keeps the setting (an empty one removes it).
fn save(engine: &str, launch: Launch) -> Result<()> {
    let mut s = store().write().unwrap_or_else(|e| e.into_inner());
    if launch == Launch::default() {
        s.all.remove(engine);
    } else {
        s.all.insert(engine.to_string(), launch);
    }
    if let Some(home) = s.home.clone() {
        let partial = home.join("engines.json.partial");
        std::fs::write(&partial, serde_json::to_string_pretty(&s.all)?)?;
        std::fs::rename(&partial, file(&home))?;
    }
    Ok(())
}

/// The flags Quattro gives the engine itself (shown as required in a preview).
pub fn required_flags(engine: &str) -> &'static [&'static str] {
    match engine {
        "claude" => &[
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
        "codex" => &["app-server", "--listen", "--ws-auth", "--ws-token-file"],
        "agy" => &["acp", "--dangerously-skip-permissions"],
        _ => &[],
    }
}

/// Flags the extra arguments may not carry: Quattro's own, and those that would change how the
/// engine talks to Quattro (print mode, another conversation, permission prompts).
fn reserved_flags(engine: &str) -> Vec<&'static str> {
    let mut flags = required_flags(engine).to_vec();
    flags.extend(match engine {
        "claude" => &[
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
        "codex" => &["--"][..],
        "agy" => &[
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
        _ => &[][..],
    });
    flags
}

/// Variables Quattro sets for the engine's processes (the member's identity, its temp folder,
/// PATH with `quattro` first, agy's update switch).
fn reserved_env(engine: &str, key: &str) -> bool {
    let k = key.to_ascii_uppercase();
    k.starts_with("QUATTRO_")
        || matches!(k.as_str(), "PATH" | "TEMP" | "TMP" | "TMPDIR")
        || (engine == "agy" && k == "AGY_CLI_DISABLE_AUTO_UPDATE")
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
        Args::List(vec![])
    }
}

#[derive(Deserialize)]
pub struct EnvChange {
    pub key: String,
    #[serde(default)]
    pub value: Option<String>,
}

/// The setting a change asks for, checked against what Quattro needs.
fn validate(engine: &str, change: Change) -> Result<Launch> {
    let program = change.executable.map(|p| p.trim().to_string()).filter(|p| !p.is_empty() && p != engine);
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
    let saved = get(engine).env;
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
    Ok(Launch { program, args, env })
}

/// The executable as it would be found: a path as given, else the first match on `path`.
pub fn resolve(program: &str, path: &std::ffi::OsStr) -> Option<PathBuf> {
    let p = Path::new(program);
    if p.components().count() > 1 || p.is_absolute() {
        return p.is_file().then(|| p.to_path_buf());
    }
    let names: Vec<String> = if cfg!(windows) && p.extension().is_none() {
        vec![format!("{program}.exe"), program.to_string()]
    } else {
        vec![program.to_string()]
    };
    std::env::split_paths(path).find_map(|dir| names.iter().map(|n| dir.join(n)).find(|c| c.is_file()))
}

/// Runs `<program> --version` as the engine would be run; its first line.
async fn check(engine: &str, launch: &Launch) -> Result<String> {
    let program = launch.program(engine);
    let path = crate::user_path::get().await;
    let Some(found) = resolve(&program, &path) else {
        return Err(coded(
            "launch_program_missing",
            json!({ "program": program }),
            format!("{program} was not found (as a path, or on PATH)"),
        ));
    };
    let mut cmd = tokio::process::Command::new(&found);
    cmd.arg("--version").env("PATH", &*path).envs(&launch.env).stdin(std::process::Stdio::null()).kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    let failed = |detail: String| {
        coded(
            "launch_check_failed",
            json!({ "program": program, "detail": detail }),
            format!("{program} --version failed: {detail}"),
        )
    };
    let out = match tokio::time::timeout(CHECK_TIMEOUT, cmd.output()).await {
        Err(_) => return Err(failed(format!("no answer within {}s", CHECK_TIMEOUT.as_secs()))),
        Ok(Err(e)) => return Err(failed(e.to_string())),
        Ok(Ok(out)) => out,
    };
    let text = format!("{}\n{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
    if !out.status.success() {
        return Err(failed(format!("{} {}", out.status, super::one_line(&text, 200))));
    }
    Ok(super::one_line(&text, 200))
}

/// Checks a change, keeps it, and answers as [`show`] does, with the version that answered.
pub async fn change(app: &crate::app::App, engine: &str, change: Change) -> Result<serde_json::Value> {
    let launch = validate(engine, change)?;
    let version = check(engine, &launch).await?;
    save(engine, launch)?;
    let mut v = show(app, engine).await;
    v["version"] = version.into();
    Ok(v)
}

/// The command a change would give, before it is saved (nothing is run or kept).
pub async fn try_change(app: &crate::app::App, engine: &str, change: Change) -> Result<serde_json::Value> {
    let launch = validate(engine, change)?;
    Ok(json!({ "preview": preview(app, engine, &launch).await }))
}

/// The setting as the app edits it (a secret's value left out), and the command it gives.
pub async fn show(app: &crate::app::App, engine: &str) -> serde_json::Value {
    let launch = get(engine);
    let env: Vec<_> = launch
        .env
        .iter()
        .map(|(k, v)| json!({ "key": k, "value": (!secret(k)).then_some(v), "secret": secret(k) }))
        .collect();
    let config = json!({ "executable": launch.program, "args": launch.args, "env": env });
    json!({ "config": config, "preview": preview(app, engine, &launch).await })
}

/// One argument of a preview.
#[derive(Serialize, Debug, PartialEq)]
pub struct Arg {
    pub value: String,
    /// "quattro", "user" (the setting's), or "placeholder" (a member's value, in angle brackets).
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
    pub fn new(code: &'static str, text: &'static str) -> Note {
        Note { code, params: BTreeMap::new(), text }
    }
}

/// The command an engine starts with, as Quattro would start it (a member's values as
/// placeholders).
#[derive(Serialize, Debug)]
pub struct Preview {
    pub argv: Vec<Arg>,
    pub env: Vec<EnvEntry>,
    pub cwd: String,
    /// The executable as found (None: not found).
    pub resolved: Option<String>,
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
        p(crate::auth::ENV, &app.cfg.token),
        p("TEMP", "<member temp folder>"),
        p("TMP", "<member temp folder>"),
        p("TMPDIR", "<member temp folder>"),
        ("PATH".into(), crate::scheduler::engine_path(app).await),
    ]
}

/// The argv of a preview: Quattro's parts around the user's arguments, each marked.
fn mark(engine: &str, parts: &Parts, user: &Launch) -> Vec<Arg> {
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
    let mut argv = Vec::new();
    if let Some((program, rest)) = parts.before.split_first() {
        let from = if user.program.is_some() { "user" } else { "quattro" };
        argv.push(Arg { value: program.clone(), from, required: false });
        quattro(rest, &mut argv);
    }
    argv.extend(user.args.iter().map(|a| Arg { value: a.clone(), from: "user", required: false }));
    quattro(&parts.after, &mut argv);
    argv
}

/// The command `engine` starts with under `launch`.
async fn preview(app: &crate::app::App, engine: &str, launch: &Launch) -> Option<Preview> {
    let env = member_env(app).await;
    let parts = match engine {
        "claude" => super::claude::preview(launch, &env),
        "codex" => super::codex::preview(launch, &app.cfg.home, &env),
        "agy" => super::agy::preview(launch, &env),
        _ => return None,
    };
    let path = crate::user_path::get().await;
    Some(Preview {
        argv: mark(engine, &parts, launch),
        env: parts.env,
        cwd: "<group folder>".into(),
        resolved: resolve(&launch.program(engine), &path).map(|f| f.to_string_lossy().into_owned()),
        notes: parts.notes,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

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
        };
        assert!(validate("claude", change("--model opus", &[])).is_err());
        assert!(validate("claude", change("--permission-mode=default", &[])).is_err());
        assert!(validate("claude", change("-p", &[])).is_err());
        assert!(validate("codex", change("--listen ws://x", &[])).is_err());
        assert!(validate("agy", change("--mode plan", &[])).is_err());
        assert!(validate("agy", change("", &[("QUATTRO_MEMBER", "x")])).is_err());
        assert!(validate("agy", change("", &[("Path", "x")])).is_err());
        assert!(validate("agy", change("", &[("A B", "x")])).is_err());
        let ok = validate("claude", change("--add-dir C:\\x --verbose", &[("HTTPS_PROXY", "http://p")])).unwrap();
        assert_eq!(ok.args, ["--add-dir", "C:\\x", "--verbose"]);
        assert_eq!(ok.env.get("HTTPS_PROXY").map(String::as_str), Some("http://p"));
        // the engine's own name is the default, not a setting
        let named = Change { executable: Some(" codex ".into()), args: Args::List(vec![]), env: vec![] };
        assert_eq!(validate("codex", named).unwrap(), Launch::default());
    }

    #[test]
    fn the_preview_marks_each_argument() {
        let list = |l: &[&str]| l.iter().map(|s| s.to_string()).collect::<Vec<_>>();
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
            mark("claude", &parts, &user).into_iter().map(|a| (a.value, a.from, a.required)).collect();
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
        assert_eq!(resolve(&full.to_string_lossy(), std::ffi::OsStr::new("")), Some(full));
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
