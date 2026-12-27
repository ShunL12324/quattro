//! Usage from the user's own script: `<home>/settings.json` names one for an engine, and what it
//! prints takes the place of the engine's built-in report (crate::engine::quota). For accounts the CLIs
//! say nothing about (a gateway, an API key). The file's form, what a script gets and what it
//! prints: `prompts/guide-usage.md`, which the members and the app show.
//!
//! The file is the user's, written by hand, by a member or by the desktop app: the daemon only
//! reads it, again whenever it changed, and no route takes a script to run. A file with a mistake
//! keeps what the last good one said.

use std::collections::BTreeMap;
use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant, SystemTime};

use anyhow::{Context, Result};
use chrono::{DateTime, Utc};
use serde::Serialize;
use serde_json::{Value, json};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWriteExt};

use crate::app::App;
use crate::coded::{Coded, coded};
use crate::engine::quota::{Quota, Window};
use crate::model::Event;

/// The form of what a script gets and prints.
const VERSION: i64 = 1;
const EVERY: Duration = Duration::from_secs(60);
const EVERY_LEAST: Duration = Duration::from_secs(10);
/// How long a script may run.
const RUN_FOR: Duration = Duration::from_secs(10);
/// What a script may print, and how much of an answer is used.
const MAX_OUTPUT: usize = 256 * 1024;
const MAX_LIMITS: usize = 50;
const MAX_NAME: usize = 60;
/// How often the settings file is looked at, and which scripts are due.
const TICK: Duration = Duration::from_secs(2);
const UNITS: &[&str] = &["tokens", "usd", "requests", "percent"];

/// An engine's script as the settings file has it.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Script {
    /// A path, or a program and its arguments.
    pub script: Vec<String>,
    /// Seconds from one run to the next.
    pub every: u64,
}

#[derive(Default)]
pub struct Store {
    read: Mutex<Read>,
    /// One run at a time for each engine.
    turns: Mutex<BTreeMap<String, Arc<tokio::sync::Mutex<()>>>>,
    /// App windows that follow the events now.
    windows: Arc<AtomicUsize>,
}

/// The settings file as last read.
#[derive(Default)]
struct Read {
    stamp: Option<(SystemTime, u64)>,
    scripts: BTreeMap<String, Script>,
    error: Option<Value>,
}

/// Held by an app window's event stream.
pub struct Watching(Arc<AtomicUsize>);

impl Drop for Watching {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

impl Store {
    pub fn watching(&self) -> Watching {
        self.windows.fetch_add(1, Ordering::SeqCst);
        Watching(self.windows.clone())
    }

    /// The engine's script, as last read.
    pub fn script(&self, engine: &str) -> Option<Script> {
        self.read().scripts.get(engine).cloned()
    }

    fn read(&self) -> std::sync::MutexGuard<'_, Read> {
        self.read.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn turn(&self, engine: &str) -> Arc<tokio::sync::Mutex<()>> {
        self.turns.lock().unwrap_or_else(PoisonError::into_inner).entry(engine.to_string()).or_default().clone()
    }
}

/// An error as the app shows it: its code and values, and the English.
pub fn problem(e: &anyhow::Error) -> Value {
    match e.downcast_ref::<Coded>() {
        Some(c) => json!({ "code": c.code, "params": c.params, "error": c.to_string() }),
        None => json!({ "code": null, "params": {}, "error": format!("{e:#}") }),
    }
}

// ---------------------------------------------------------------- the settings file

pub fn file(home: &Path) -> PathBuf {
    home.join("settings.json")
}

/// Reads the settings file again if it changed. An engine that got a script, or lost it, starts
/// over with nothing known of its usage; one that lost it is asked the built-in way.
pub fn reread(app: &Arc<App>) {
    let path = file(&app.cfg.home);
    let stamp = std::fs::metadata(&path).ok().and_then(|m| Some((m.modified().ok()?, m.len())));
    let (gained, lost) = {
        let mut read = app.usage.read();
        if read.stamp == stamp {
            return;
        }
        read.stamp = stamp;
        let text = if stamp.is_some() { std::fs::read(&path).context("reading settings.json") } else { Ok(vec![]) };
        match text.and_then(|t| settings(&crate::runtime::console::text(&t))) {
            Ok(scripts) => {
                let only = |a: &BTreeMap<String, Script>, b: &BTreeMap<String, Script>| -> Vec<String> {
                    a.keys().filter(|k| !b.contains_key(*k)).cloned().collect()
                };
                let changed = (only(&scripts, &read.scripts), only(&read.scripts, &scripts));
                (read.scripts, read.error) = (scripts, None);
                changed
            }
            Err(e) => {
                read.error = Some(problem(&e));
                (vec![], vec![])
            }
        }
    };
    for engine in gained.iter().chain(&lost) {
        app.quota.forget(app, engine);
    }
    for engine in lost {
        let app = app.clone();
        tokio::spawn(async move { crate::engine::quota::ask(&app, &engine).await });
    }
    app.emit(Event::UsageSettings { settings: show(app) });
}

/// The settings as the app shows them.
pub fn show(app: &App) -> Value {
    let read = app.usage.read();
    json!({
        "path": file(&app.cfg.home).to_string_lossy(),
        "exists": read.stamp.is_some(),
        "scripts": read.scripts,
        "error": read.error,
    })
}

fn wrong_setting(at: impl Into<String>, need: &str) -> anyhow::Error {
    let at = at.into();
    coded("settings_field", json!({ "at": at, "need": need }), format!("settings.json: {at} must be {need}"))
}

/// The scripts a settings file names. What it holds beside them is for others to read.
fn settings(text: &str) -> Result<BTreeMap<String, Script>> {
    let text = text.trim_start_matches('\u{feff}').trim();
    if text.is_empty() {
        return Ok(BTreeMap::new());
    }
    let all: Value = serde_json::from_str(text).map_err(|e| {
        coded("settings_json", json!({ "error": e.to_string() }), format!("settings.json is not valid JSON: {e}"))
    })?;
    let all = all.as_object().ok_or_else(|| wrong_setting("the file", "a JSON object"))?;
    let usage = match all.get("usage") {
        None | Some(Value::Null) => return Ok(BTreeMap::new()),
        Some(u) => u.as_object().ok_or_else(|| wrong_setting("usage", "an object"))?,
    };
    let mut scripts = BTreeMap::new();
    for (engine, v) in usage {
        let at = format!("usage.{engine}");
        if crate::engine::Engine::parse(engine).is_none() {
            return Err(wrong_setting(at, &format!("for one of the engines {}", crate::engine::Engine::choices())));
        }
        if v.is_null() {
            continue;
        }
        let words = match &v["script"] {
            Value::String(s) => vec![s.clone()],
            Value::Array(a) => a.iter().filter_map(|w| w.as_str().map(String::from)).collect(),
            _ => vec![],
        };
        let whole = v["script"].as_array().is_none_or(|a| a.len() == words.len());
        if !whole || words.first().is_none_or(|w| w.trim().is_empty()) {
            return Err(wrong_setting(format!("{at}.script"), "a path, or a list: a program and its arguments"));
        }
        let every = match &v["every"] {
            Value::Null => EVERY.as_secs(),
            n => n.as_u64().ok_or_else(|| wrong_setting(format!("{at}.every"), "a whole number of seconds"))?,
        };
        scripts.insert(engine.clone(), Script { script: words, every: every.max(EVERY_LEAST.as_secs()) });
    }
    Ok(scripts)
}

// ---------------------------------------------------------------- running a script

/// Runs each script when it is due, while an app window is open or a member of its engine works.
pub fn start(app: &Arc<App>) {
    let app = app.clone();
    tokio::spawn(async move {
        let mut ran: BTreeMap<String, (Script, Instant)> = BTreeMap::new();
        loop {
            reread(&app);
            let scripts = app.usage.read().scripts.clone();
            for (engine, script) in scripts {
                let due = ran
                    .get(&engine)
                    .is_none_or(|(was, at)| *was != script || at.elapsed() >= Duration::from_secs(script.every));
                if !due || !(app.usage.windows.load(Ordering::SeqCst) > 0 || working(&app, &engine)) {
                    continue;
                }
                ran.insert(engine.clone(), (script, Instant::now()));
                let app = app.clone();
                tokio::spawn(async move {
                    // (one still running is not waited for)
                    if let Ok(_turn) = app.usage.turn(&engine).try_lock() {
                        run(&app, &engine).await;
                    }
                });
            }
            tokio::time::sleep(TICK).await;
        }
    });
}

fn working(app: &App, engine: &str) -> bool {
    app.db().engine_at_work(engine).unwrap_or(false)
}

/// Runs the engine's script now, after a run under way, and gives what is known then.
pub async fn check(app: &Arc<App>, engine: &str) -> Result<Quota> {
    reread(app);
    let turn = app.usage.turn(engine);
    let _turn = turn.lock().await;
    let settings = app.usage.read().error.clone();
    if app.usage.script(engine).is_none() {
        if let Some(e) = settings {
            anyhow::bail!("{}", e["error"].as_str().unwrap_or("settings.json has a mistake"));
        }
        return Err(coded(
            "usage_no_script",
            json!({ "engine": engine }),
            format!(
                "no usage script is set for {engine}: `quattro usage set {engine} SCRIPT` (see `quattro guide usage`)"
            ),
        ));
    }
    run(app, engine).await;
    app.quota.of(engine).with_context(|| format!("the script of {engine} was taken out meanwhile"))
}

/// One run, reported (crate::engine::quota::Store): what it printed, or what went wrong beside the last
/// good numbers.
async fn run(app: &Arc<App>, engine: &str) {
    let Some(script) = app.usage.script(engine) else { return };
    let models = app.db().engine_models(engine).unwrap_or_default();
    let known: Vec<&String> = models.iter().flatten().collect();
    let input = json!({ "version": VERSION, "engine": engine, "models": known }).to_string();
    let answer = match print(&script.script, &app.cfg.home, input, RUN_FOR).await {
        Ok(out) => parse(engine, &models, &out),
        Err(e) => Err(e),
    };
    // taken out of the settings, or another one, while it ran
    if app.usage.script(engine).as_ref().is_none_or(|now| now.script != script.script) {
        return;
    }
    match answer {
        Ok(q) => app.quota.scripted(app, q),
        Err(e) => app.quota.script_failed(app, engine, problem(&e)),
    }
}

/// What runs a file with this ending (the first one found), and what to install when none is.
fn runners(ext: &str) -> Option<(&'static [&'static str], &'static str)> {
    Some(match ext {
        "py" if cfg!(windows) => (&["python", "py", "python3"], "Python"),
        "py" => (&["python3", "python"], "Python"),
        // (Node runs TypeScript as it is from 22.18 on; Bun always did)
        "ts" | "mts" | "cts" => (&["bun", "node"], "Bun, or Node.js 22.18 or later"),
        "js" | "mjs" | "cjs" => (&["node", "bun"], "Node.js or Bun"),
        "ps1" => (&["pwsh", "powershell"], "PowerShell"),
        "sh" => (&["bash", "sh"], "bash"),
        _ => return None,
    })
}

fn no_runner(file: &str, needs: &str) -> anyhow::Error {
    coded(
        "usage_no_runner",
        json!({ "file": file, "needs": needs }),
        format!("nothing on this computer can run {file}: install {needs}"),
    )
}

/// The program and arguments that run a script: a path by its ending, a list as it is written.
fn invocation(words: &[String], home: &Path, path: &OsStr) -> Result<(PathBuf, Vec<String>)> {
    use crate::engine::launch::{expand_home, resolve};
    let missing = |f: &str| coded("usage_no_file", json!({ "file": f }), format!("{f} was not found"));
    let (first, rest) = words.split_first().context("no script")?;
    let rest: Vec<String> = rest.iter().map(|w| expand_home(w).to_string_lossy().into_owned()).collect();
    if !rest.is_empty() {
        return Ok((resolve(first, path).ok_or_else(|| missing(first))?, rest));
    }
    // (a relative path counts from the settings file)
    let file = home.join(expand_home(first));
    if !file.is_file() {
        return Err(missing(&file.to_string_lossy()));
    }
    let shown = file.to_string_lossy().into_owned();
    let ext = file.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    let Some((names, needs)) = runners(&ext) else { return Ok((file, vec![])) };
    if ext == "sh"
        && let Some(bash) = bash(path)
    {
        return Ok((bash, vec![shown]));
    }
    // Windows has stand-ins for Python that only offer to install it: any other one goes first
    let real = std::env::join_paths(std::env::split_paths(path).filter(|d| !d.ends_with("WindowsApps")))?;
    let program = [real.as_os_str(), path]
        .iter()
        .find_map(|p| names.iter().find_map(|n| resolve(n, p)))
        .ok_or_else(|| no_runner(&shown, needs))?;
    let mut args: Vec<String> = match ext.as_str() {
        "ps1" => ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File"].map(String::from).to_vec(),
        _ => vec![],
    };
    args.push(shown);
    Ok((program, args))
}

/// On Windows, Git's (the `bash` on PATH is often WSL's, which sees other paths).
fn bash(_path: &OsStr) -> Option<PathBuf> {
    #[cfg(windows)]
    return crate::runtime::user_path::git_bash(_path);
    #[cfg(not(windows))]
    None
}

/// Runs the script with `input` on its stdin and gives what it printed once it ended well.
async fn print(words: &[String], home: &Path, input: String, limit: Duration) -> Result<Vec<u8>> {
    let path = crate::runtime::user_path::get().await;
    let (program, args) = invocation(words, home, &path)?;
    let mut cmd = crate::daemon::start::program(&program);
    cmd.args(&args)
        .current_dir(home)
        .env("PATH", &*path)
        // Python would otherwise print in the code page of a Windows console
        .env("PYTHONUTF8", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    // (the daemon's address and token are no business of a script)
    for (k, _) in std::env::vars_os() {
        if k.to_string_lossy().to_ascii_uppercase().starts_with("QUATTRO_") {
            cmd.env_remove(k);
        }
    }
    #[cfg(unix)]
    cmd.process_group(0); // its children are stopped with it
    let mut child = cmd.spawn().map_err(|e| {
        let program = program.to_string_lossy();
        coded(
            "usage_no_start",
            json!({ "program": program, "error": e.to_string() }),
            format!("{program} did not start: {e}"),
        )
    })?;
    #[cfg(windows)]
    let _job = crate::wakeups::job_of(&child);
    let pid = child.id();
    let (stdin, out, err) = (child.stdin.take(), child.stdout.take(), child.stderr.take());
    let feed = async move {
        // (a script need not read it)
        if let Some(mut s) = stdin {
            let _ = s.write_all(input.as_bytes()).await;
        }
    };
    let ended = tokio::time::timeout(limit, async {
        let ((), out, err) = tokio::join!(feed, read(out), read(err));
        (child.wait().await, out, err)
    })
    .await;
    let Ok((status, (out, too_much), (err, _))) = ended else {
        if let Some(pid) = pid {
            crate::wakeups::kill_tree(pid).await;
        }
        return Err(coded(
            "usage_timeout",
            json!({ "seconds": limit.as_secs() }),
            format!("the script was stopped: still running after {} seconds", limit.as_secs()),
        ));
    };
    let status = status?;
    if !status.success() {
        let said = said(&crate::runtime::console::text(&err));
        // an older Node
        if said.contains("ERR_UNKNOWN_FILE_EXTENSION") {
            return Err(no_runner(words.first().map_or("", String::as_str), "Bun, or Node.js 22.18 or later"));
        }
        let code = status.code().map_or("?".to_string(), |c| c.to_string());
        return Err(coded(
            "usage_exit",
            json!({ "code": code, "stderr": said }),
            format!("the script ended with exit code {code}\n{said}").trim_end().to_string(),
        ));
    }
    if too_much {
        let kb = MAX_OUTPUT / 1024;
        return Err(coded("usage_too_much", json!({ "kb": kb }), format!("the script printed more than {kb} KB")));
    }
    Ok(out)
}

/// All a stream says, as far as it is kept, and whether there was more.
async fn read(s: Option<impl AsyncRead + Unpin>) -> (Vec<u8>, bool) {
    let (mut kept, mut more) = (vec![], false);
    let Some(mut s) = s else { return (kept, more) };
    let mut buf = [0u8; 8192];
    while let Ok(n @ 1..) = s.read(&mut buf).await {
        let room = n.min(MAX_OUTPUT - kept.len());
        kept.extend_from_slice(&buf[..room]);
        more |= room < n;
    }
    (kept, more)
}

/// An error output in a few lines: how it begins, and its end, where Python names the error.
fn said(text: &str) -> String {
    let lines: Vec<String> =
        text.lines().map(str::trim_end).filter(|l| !l.is_empty()).map(|l| l.chars().take(200).collect()).collect();
    if lines.len() <= 8 {
        return lines.join("\n");
    }
    [&lines[..5], &["…".to_string()], &lines[lines.len() - 2..]].concat().join("\n")
}

// ---------------------------------------------------------------- what a script prints

fn wrong(at: impl Into<String>, need: &str) -> anyhow::Error {
    let at = at.into();
    coded("usage_field", json!({ "at": at, "need": need }), format!("the script's answer: {at} must be {need}"))
}

fn text_at(v: &Value, key: &str, at: &str) -> Result<Option<String>> {
    match &v[key] {
        Value::Null => Ok(None),
        Value::String(s) => Ok(Some(s.trim().chars().take(MAX_NAME).collect::<String>()).filter(|s| !s.is_empty())),
        _ => Err(wrong(format!("{at}{key}"), "text")),
    }
}

/// The answer of a script. `models`: what the engine's members use (None: the engine's default).
fn parse(engine: &str, models: &[Option<String>], out: &[u8]) -> Result<Quota> {
    let text = crate::runtime::console::text(out);
    let text = text.trim_start_matches('\u{feff}').trim();
    if text.is_empty() {
        return Err(coded("usage_nothing", json!({}), "the script printed nothing"));
    }
    let v: Value = serde_json::from_str(text).map_err(|e| {
        coded("usage_json", json!({ "error": e.to_string() }), format!("what the script printed is not JSON: {e}"))
    })?;
    if !v.is_object() {
        return Err(wrong("the whole", "a JSON object"));
    }
    if v["version"].as_i64() != Some(VERSION) {
        return Err(wrong("version", &VERSION.to_string()));
    }
    let limits = v["limits"].as_array().ok_or_else(|| wrong("limits", "a list"))?;
    if limits.len() > MAX_LIMITS {
        return Err(wrong("limits", &format!("at most {MAX_LIMITS} long")));
    }
    let windows =
        limits.iter().enumerate().map(|(i, l)| window(l, &format!("limits[{i}]"))).collect::<Result<Vec<_>>>()?;
    let mut q = Quota::new(engine, windows);
    q.plan = text_at(&v, "plan", "")?;
    (q.limited, q.limited_until) = used_up(&q.windows, models);
    Ok(q)
}

fn window(l: &Value, at: &str) -> Result<Window> {
    if !l.is_object() {
        return Err(wrong(at, "an object"));
    }
    let name = text_at(l, "window", &format!("{at}."))?.ok_or_else(|| wrong(format!("{at}.window"), "text"))?;
    let unit = l["unit"].as_str().filter(|u| UNITS.contains(u));
    let unit = unit.ok_or_else(|| wrong(format!("{at}.unit"), &format!("one of {}", UNITS.join(", "))))?;
    let number = |key: &str, least: f64| match &l[key] {
        Value::Null => Ok(None),
        n => match n.as_f64() {
            Some(n) if n >= least => Ok(Some(n)),
            _ if least == 0.0 => Err(wrong(format!("{at}.{key}"), "a number, 0 or more")),
            _ => Err(wrong(format!("{at}.{key}"), "a number")),
        },
    };
    // (more used than allowed: a provider may say less than nothing is left)
    let (used, total, left) = (number("used", 0.0)?, number("limit", 0.0)?, number("remaining", f64::MIN)?);
    let total = if unit == "percent" { Some(100.0) } else { total };
    if used.is_none() && left.is_none() && (total.is_none() || unit == "percent") {
        return Err(wrong(at, "given with used, limit or remaining"));
    }
    let total = total.or_else(|| Some(used? + left?));
    let used = used.or_else(|| Some((total? - left?).max(0.0)));
    let left = left.or_else(|| Some(total? - used?)).map(|n| n.max(0.0));
    let used_pct = match (used, total) {
        // (a hair less than all is not all)
        (Some(u), Some(t)) if t > 0.0 => Some(crate::engine::quota::percent((u / t * 100.0 + 1e-9).floor())),
        _ => None,
    };
    Ok(Window {
        group: text_at(l, "model", &format!("{at}."))?,
        window: name,
        used_pct,
        resets_at: moment(&l["resets_at"], &format!("{at}.resets_at"))?,
        unit: Some(unit.to_string()),
        used,
        limit: total,
        remaining: left,
    })
}

/// ISO 8601 with a time zone, or Unix seconds.
fn moment(v: &Value, at: &str) -> Result<Option<DateTime<Utc>>> {
    #[expect(clippy::cast_possible_truncation, reason = "a number of seconds in this range fits")]
    let read = match v {
        Value::Null => return Ok(None),
        Value::String(s) => DateTime::parse_from_rfc3339(s.trim()).ok().map(|t| t.to_utc()),
        // (milliseconds would be some 50,000 years away)
        n => n.as_f64().filter(|s| (0.0..1e11).contains(s)).and_then(|s| DateTime::from_timestamp(s as i64, 0)),
    };
    read.map(Some)
        .ok_or_else(|| wrong(at, "a time such as 2030-01-31T08:00:00Z (with its time zone), or Unix time in seconds"))
}

/// Whether no member of the engine can go on, and until when: a limit of the whole engine is used
/// up, or one of every model they use. A model the script does not name may still work.
fn used_up(windows: &[Window], models: &[Option<String>]) -> (bool, Option<DateTime<Utc>>) {
    let full = |model: Option<&str>| -> Vec<&Window> {
        let same = |w: &&Window| match (w.group.as_deref(), model) {
            (Some(a), Some(b)) => a.eq_ignore_ascii_case(b),
            (a, b) => a == b,
        };
        windows.iter().filter(|w| w.used_pct == Some(100)).filter(same).collect()
    };
    // back when the last of its full windows starts over, if each says when
    let back = |full: &[&Window]| full.iter().map(|w| w.resets_at).collect::<Option<Vec<_>>>()?.into_iter().max();
    let whole = full(None);
    if !whole.is_empty() {
        return (true, back(&whole));
    }
    let each: Vec<Vec<&Window>> =
        models.iter().map(|m| m.as_deref().map(|m| full(Some(m))).unwrap_or_default()).collect();
    if each.is_empty() || each.iter().any(Vec::is_empty) {
        return (false, None);
    }
    (true, each.iter().map(|f| back(f)).collect::<Option<Vec<_>>>().and_then(|t| t.into_iter().min()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app::Config;
    use crate::store::MemberConfig;
    use std::fmt::Write as _;

    fn read_of(limits: Value) -> Result<Quota> {
        parse("claude", &[], json!({ "version": 1, "limits": limits }).to_string().as_bytes())
    }

    fn one(limit: Value) -> Window {
        read_of(json!([limit])).unwrap().windows.remove(0)
    }

    /// The code of an error, and the place it names.
    fn why(e: anyhow::Error) -> (String, String) {
        let p = problem(&e);
        (p["code"].as_str().unwrap_or("").into(), p["params"]["at"].as_str().unwrap_or("").into())
    }

    #[test]
    fn two_amounts_give_the_third_and_the_percentage() {
        for given in [
            json!({ "used": 1.0, "limit": 4 }),
            json!({ "used": 1, "remaining": 3 }),
            json!({ "limit": 4, "remaining": 3 }),
        ] {
            for unit in ["tokens", "usd", "requests"] {
                let mut l = given.clone();
                (l["window"], l["unit"]) = ("5h".into(), unit.into());
                let w = one(l);
                assert_eq!((w.used, w.limit, w.remaining, w.used_pct), (Some(1.0), Some(4.0), Some(3.0), Some(25)));
                assert_eq!(w.unit.as_deref(), Some(unit));
            }
        }
        // a percentage has its total
        assert_eq!(one(json!({ "window": "weekly", "unit": "percent", "used": 29 })).used_pct, Some(29));
        assert_eq!(one(json!({ "window": "weekly", "unit": "percent", "remaining": 12.5 })).used_pct, Some(87));
        // more than all, and nearly all
        let over = one(json!({ "window": "5h", "unit": "usd", "used": 12, "limit": 10 }));
        assert_eq!((over.used_pct, over.remaining), (Some(100), Some(0.0)));
        let over = one(json!({ "window": "5h", "unit": "usd", "limit": 10, "remaining": -2 }));
        assert_eq!((over.used_pct, over.used, over.remaining), (Some(100), Some(12.0), Some(0.0)));
        assert_eq!(
            one(json!({ "window": "5h", "unit": "tokens", "used": 99_999, "limit": 100_000 })).used_pct,
            Some(99)
        );
        // no total: an amount
        let w = one(json!({ "model": "m", "window": "monthly", "unit": "usd", "used": 12.5, "note": "?" }));
        assert_eq!((w.group.as_deref(), w.used_pct, w.used, w.limit), (Some("m"), None, Some(12.5), None));
        assert_eq!(one(json!({ "window": "5h", "unit": "usd", "used": 0, "limit": 0 })).used_pct, None);
    }

    #[test]
    fn a_reset_is_a_time_with_its_zone_or_unix_seconds() {
        let at = |t: Value| read_of(json!([{ "window": "5h", "unit": "percent", "used": 1, "resets_at": t }]));
        for t in [json!("2027-01-15T16:00:00+08:00"), json!("2027-01-15T08:00:00Z"), json!(1_800_000_000)] {
            let got = at(t).unwrap().windows[0].resets_at.unwrap();
            assert_eq!(got.to_rfc3339(), "2027-01-15T08:00:00+00:00");
        }
        assert!(at(Value::Null).unwrap().windows[0].resets_at.is_none());
        for t in [json!("2027-01-15T08:00:00"), json!("soon"), json!(1_800_000_000_000i64), json!(-1), json!([])] {
            assert_eq!(why(at(t).unwrap_err()), ("usage_field".into(), "limits[0].resets_at".into()));
        }
    }

    #[test]
    fn a_wrong_answer_says_where() {
        let good = json!({ "window": "5h", "unit": "tokens", "used": 1 });
        for (at, bad) in [
            ("limits[1]", json!("5h")),
            ("limits[1]", json!({ "window": "5h", "unit": "tokens" })),
            ("limits[1]", json!({ "window": "5h", "unit": "percent" })),
            ("limits[1].window", json!({ "unit": "tokens", "used": 1 })),
            ("limits[1].window", json!({ "window": 5, "unit": "tokens", "used": 1 })),
            ("limits[1].unit", json!({ "window": "5h", "used": 1 })),
            ("limits[1].unit", json!({ "window": "5h", "unit": "bananas", "used": 1 })),
            ("limits[1].used", json!({ "window": "5h", "unit": "tokens", "used": "many" })),
            ("limits[1].used", json!({ "window": "5h", "unit": "tokens", "used": -1 })),
            ("limits[1].model", json!({ "window": "5h", "unit": "tokens", "used": 1, "model": ["a"] })),
        ] {
            assert_eq!(why(read_of(json!([good, bad])).unwrap_err()), ("usage_field".into(), at.into()));
        }
        assert!(read_of(json!([])).unwrap().windows.is_empty());
        for (out, code, at) in [
            ("", "usage_nothing", ""),
            ("12% used", "usage_json", ""),
            ("[1]", "usage_field", "the whole"),
            ("{}", "usage_field", "version"),
            (r#"{"version":2,"limits":[]}"#, "usage_field", "version"),
            (r#"{"version":1}"#, "usage_field", "limits"),
        ] {
            assert_eq!(why(parse("claude", &[], out.as_bytes()).unwrap_err()), (code.into(), at.into()), "{out}");
        }
        // (PowerShell writes a mark at the start)
        assert!(parse("claude", &[], "\u{feff}{\"version\":1,\"limits\":[]}\r\n".as_bytes()).is_ok());
    }

    #[test]
    fn used_up_when_nobody_can_go_on() {
        let at = |s: i64| DateTime::from_timestamp(s, 0);
        let w = |model: Option<&str>, pct: i64, resets: i64| Window {
            group: model.map(String::from),
            used_pct: Some(pct),
            resets_at: at(resets),
            ..Default::default()
        };
        let (a, b) = (Some("a".to_string()), Some("b".to_string()));
        let both = [a.clone(), b];
        // the whole engine, whatever the models have left
        assert_eq!(used_up(&[w(None, 100, 5), w(None, 100, 9), w(Some("a"), 0, 1)], &both), (true, at(9)));
        assert_eq!(used_up(&[w(None, 99, 5)], &both), (false, None));
        // one model of two; then both: back with the first
        assert_eq!(used_up(&[w(Some("a"), 100, 5), w(Some("b"), 10, 9)], &both), (false, None));
        assert_eq!(used_up(&[w(Some("A"), 100, 5), w(Some("b"), 100, 9)], &both), (true, at(5)));
        // a model the script does not name, the engine's default, and nobody
        assert_eq!(used_up(&[w(Some("a"), 100, 5)], &both), (false, None));
        assert_eq!(used_up(&[w(Some("a"), 100, 5)], &[a, None]), (false, None));
        assert_eq!(used_up(&[w(Some("a"), 100, 5)], &[]), (false, None));
    }

    #[test]
    fn the_settings_file() {
        let s = settings(
            "\u{feff}{\"theme\": 1, \"usage\": {\"claude\": {\"script\": \"~/u.py\", \"every\": 1}, \"agy\": {\"script\": [\"py\", \"u.py\"]}}}",
        )
        .unwrap();
        assert_eq!(s["claude"], Script { script: vec!["~/u.py".into()], every: 10 });
        assert_eq!(s["agy"], Script { script: vec!["py".into(), "u.py".into()], every: 60 });
        assert!(settings("").unwrap().is_empty() && settings("{}").unwrap().is_empty());
        assert_eq!(why(settings(r#"{"usage": {"#).unwrap_err()).0, "settings_json");
        for (at, usage) in [
            ("usage", json!([])),
            ("usage.gpt", json!({ "gpt": { "script": "u.py" } })),
            ("usage.claude.script", json!({ "claude": {} })),
            ("usage.claude.script", json!({ "claude": { "script": " " } })),
            ("usage.claude.script", json!({ "claude": { "script": ["py", 1] } })),
            ("usage.claude.every", json!({ "claude": { "script": "u.py", "every": "1m" } })),
        ] {
            let e = settings(&json!({ "usage": usage }).to_string()).unwrap_err();
            assert_eq!(why(e), ("settings_field".into(), at.into()));
        }
    }

    #[test]
    fn a_long_error_output_keeps_both_ends() {
        let mut long = String::new();
        for i in 0..40 {
            writeln!(long, "line {i}\n").unwrap();
        }
        let s = said(&long);
        assert!(s.starts_with("line 0\nline 1\n") && s.ends_with("…\nline 38\nline 39"), "{s}");
        assert_eq!(said("one\n\ntwo\n"), "one\ntwo");
    }

    // ------------------------------------------------ real scripts (the system's own shell)

    /// A script of the system's shell, by what it does there: (PowerShell, sh).
    fn script(home: &Path, windows: &str, unix: &str) -> Vec<String> {
        let (name, text) = if cfg!(windows) { ("u.ps1", windows) } else { ("u.sh", unix) };
        std::fs::write(home.join(name), text).unwrap();
        vec![name.into()]
    }

    #[tokio::test]
    async fn a_script_reads_its_input_and_none_of_our_variables() {
        let dir = tempfile::tempdir().unwrap();
        let s = script(
            dir.path(),
            "$in = [Console]::In.ReadToEnd(); $n = @(Get-ChildItem env: | Where-Object Name -like 'QUATTRO_*').Count; \"$n $in\"",
            "echo \"$(env | grep -c ^QUATTRO_) $(cat)\"",
        );
        let out = print(&s, dir.path(), "hello".into(), RUN_FOR * 3).await.unwrap();
        assert_eq!(String::from_utf8_lossy(&out).trim(), "0 hello");
    }

    #[tokio::test]
    async fn a_script_that_fails_says_why() {
        let dir = tempfile::tempdir().unwrap();
        let run = async |windows: &str, unix: &str, limit: u64| {
            let s = script(dir.path(), windows, unix);
            problem(&print(&s, dir.path(), "x".into(), Duration::from_secs(limit)).await.unwrap_err())
        };
        let e = run("[Console]::Error.WriteLine('no key'); exit 3", "echo no key >&2; exit 3", 30).await;
        assert_eq!((&e["code"], &e["params"]), (&json!("usage_exit"), &json!({ "code": "3", "stderr": "no key" })));
        let e = run("'x' * 300000", "head -c 300000 /dev/zero", 30).await;
        assert_eq!(e["code"], "usage_too_much");
        let at = Instant::now();
        let e = run("Start-Sleep 60", "sleep 60", 2).await;
        assert_eq!(e["code"], "usage_timeout");
        assert!(at.elapsed() < Duration::from_secs(20), "{:?}", at.elapsed());
        let e = problem(&print(&["none.py".into()], dir.path(), String::new(), RUN_FOR).await.unwrap_err());
        assert_eq!(e["code"], "usage_no_file");
    }

    #[test]
    fn the_ending_says_what_runs_it() {
        let dir = tempfile::tempdir().unwrap();
        let bin = dir.path().join("bin");
        std::fs::create_dir(&bin).unwrap();
        let exe = |n: &str| bin.join(if cfg!(windows) { format!("{n}.exe") } else { n.to_string() });
        for n in ["python", "node"] {
            std::fs::write(exe(n), "").unwrap();
        }
        for f in ["u.py", "u.ts", "u.mjs", "u.ps1", "u.tool"] {
            std::fs::write(dir.path().join(f), "").unwrap();
        }
        let of = |words: &[&str]| {
            let words: Vec<String> = words.iter().map(ToString::to_string).collect();
            invocation(&words, dir.path(), bin.as_os_str())
        };
        let file = |f: &str| dir.path().join(f).to_string_lossy().into_owned();
        assert_eq!(of(&["u.py"]).unwrap(), (exe("python"), vec![file("u.py")]));
        assert_eq!(of(&["u.ts"]).unwrap(), (exe("node"), vec![file("u.ts")]));
        assert_eq!(of(&["u.mjs"]).unwrap(), (exe("node"), vec![file("u.mjs")]));
        assert_eq!(of(&["u.tool"]).unwrap(), (dir.path().join("u.tool"), vec![]));
        assert_eq!(of(&["python", "-u", "u.py"]).unwrap(), (exe("python"), vec!["-u".into(), "u.py".into()]));
        assert_eq!(why(of(&["u.ps1"]).unwrap_err()).0, "usage_no_runner");
        assert_eq!(why(of(&["ruby", "u.rb"]).unwrap_err()).0, "usage_no_file");
    }

    // ------------------------------------------------ in the daemon

    fn app(home: &Path) -> Arc<App> {
        let cfg = Config { home: home.into(), port: 0, max_running: 1, bin: PathBuf::new(), token: String::new() };
        App::new(cfg, crate::store::Store::memory())
    }

    #[tokio::test]
    async fn the_last_good_numbers_stay_and_the_built_in_report_waits() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path();
        let app = app(home);
        reread(&app);
        assert_eq!(show(&app)["exists"], false);
        assert_eq!(why(check(&app, "codex").await.unwrap_err()).0, "usage_no_script");
        let built_in = || Quota::new("codex", vec![Window { used_pct: Some(1), ..Default::default() }]);
        app.quota.report(&app, built_in(), false);

        // a script takes its place
        let answer = |used: i64| {
            let v = json!({ "version": 1, "limits": [{ "window": "5h", "unit": "percent", "used": used }] });
            script(home, &format!("'{v}'"), &format!("echo '{v}'"))
        };
        let name = |s: &[String]| {
            let v = json!({ "usage": { "codex": { "script": s[0] } } });
            std::fs::write(file(home), v.to_string()).unwrap();
        };
        name(&answer(40));
        let mut events = app.subscribe();
        let q = check(&app, "codex").await.unwrap();
        assert_eq!((q.windows[0].used_pct, q.script, &q.error), (Some(40), true, &None), "{q:?}");
        let mut told = vec![];
        while let Ok(e) = events.try_recv() {
            told.push(serde_json::to_value(&e).unwrap()["kind"].as_str().unwrap().to_string());
        }
        assert_eq!(told, ["quota", "usage_settings", "quota"]);
        app.quota.report(&app, built_in(), true);
        assert_eq!(app.quota.of("codex").unwrap().windows[0].used_pct, Some(40));

        // it breaks: its last numbers, as old as they are, and why
        script(home, "exit 1", "exit 1");
        let bad = check(&app, "codex").await.unwrap();
        assert_eq!((bad.windows[0].used_pct, bad.observed_at), (Some(40), q.observed_at));
        assert_eq!(bad.error.unwrap()["code"], "usage_exit");

        // so do the settings: the script goes on
        answer(41);
        std::fs::write(file(home), "{ \"usage\": ").unwrap();
        assert_eq!(check(&app, "codex").await.unwrap().windows[0].used_pct, Some(41));
        assert_eq!(show(&app)["error"]["code"], "settings_json");
        assert!(show(&app)["scripts"]["codex"].is_object());
    }

    #[test]
    fn who_is_on_the_engine() {
        let dir = tempfile::tempdir().unwrap();
        let app = app(dir.path());
        let db = app.db();
        let g = db.create_group("demo", &dir.path().to_string_lossy()).unwrap();
        for (name, model) in [("ann", Some("m1")), ("ben", Some("m1")), ("cleo", None)] {
            let on =
                MemberConfig { engine: Some("claude".into()), model: model.map(String::from), ..Default::default() };
            db.create_member(g.id, name, false, &on).unwrap();
        }
        assert_eq!(db.engine_models("claude").unwrap(), [None, Some("m1".to_string())]);
        assert!(db.engine_models("agy").unwrap().is_empty());
        assert!(!db.engine_at_work("claude").unwrap());
    }

    /// Nothing changes the settings or names a script over the API, and a paired computer cannot
    /// reach even what there is.
    #[test]
    fn paired_computers_have_no_way_to_it() {
        use axum::http::Method;
        for m in [Method::GET, Method::POST, Method::PUT, Method::PATCH, Method::DELETE] {
            for r in ["/api/usage", "/api/usage/{engine}/check"] {
                assert!(!crate::remote::host::allowed(&m, r), "{m} {r}");
            }
        }
    }
}
