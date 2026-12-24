//! Claude Code's own files that Quattro writes or finds things in: its config (folder trust), and the
//! settings a member's session starts with.

use std::path::{Path, PathBuf};
use std::time::Duration;

use anyhow::{Context, Result};
use serde_json::{Value, json};

use super::Job;

pub fn dir() -> PathBuf {
    var("CLAUDE_CONFIG_DIR").map(PathBuf::from).unwrap_or_else(|| home().join(".claude"))
}

fn home() -> PathBuf {
    dirs::home_dir().unwrap_or_default()
}

/// Empty counts as unset.
fn var(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|v| !v.is_empty())
}

pub fn read_json(file: &Path) -> Option<Value> {
    serde_json::from_str(std::fs::read_to_string(file).ok()?.trim()).ok()
}

// ---------------------------------------------------------------- folder trust

/// The config files a session reads folder trust from: `.claude.json` in the config folder (else
/// the home folder; `.claude-custom-oauth.json` with a custom OAuth URL), and the legacy
/// `.config.json` of the config folder when there is one (Claude Code reads it first).
fn trust_files() -> Vec<PathBuf> {
    let home = home();
    let dir = var("CLAUDE_CONFIG_DIR").map(PathBuf::from);
    let suffix = if var("CLAUDE_CODE_CUSTOM_OAUTH_URL").is_some() { "-custom-oauth" } else { "" };
    let primary = dir.clone().unwrap_or_else(|| home.clone()).join(format!(".claude{suffix}.json"));
    let legacy = dir.unwrap_or_else(|| home.join(".claude")).join(".config.json");
    let mut files = vec![primary];
    if legacy.is_file() {
        files.push(legacy);
    }
    files
}

/// `claude --bg` refuses a folder whose trust prompt was never accepted (and a session in such a
/// folder runs no hooks of its `--settings`, Quattro's included): accept it for the project's folder,
/// what running `claude` there once and answering yes records, in every config file the session
/// may read it from and under every spelling it may look it up by. Only that folder.
pub fn trust(cwd: &Path) -> Result<()> {
    let keys = trust_keys(cwd);
    let files = trust_files();
    for file in &files {
        trust_in(file, &keys).with_context(|| format!("recording folder trust in {}", file.display()))?;
    }
    Ok(())
}

/// The spellings Claude Code may look the folder up by: as given and as the file system has it
/// (symbolic links resolved: macOS `/tmp` is `/private/tmp`), Unicode in NFC, `/` on Windows.
fn trust_keys(cwd: &Path) -> Vec<String> {
    use unicode_normalization::UnicodeNormalization;
    let real = std::fs::canonicalize(cwd).ok().map(|p| crate::model::plain_path(&p));
    let mut keys: Vec<String> = Vec::new();
    for spelling in std::iter::once(cwd.to_string_lossy().into_owned()).chain(real) {
        let mut key: String = spelling.nfc().collect();
        if cfg!(windows) {
            key = key.replace('\\', "/");
        }
        // as Node's path.normalize leaves it: no trailing separator but the root's
        while key.len() > 1 && key.ends_with('/') && !key.ends_with(":/") {
            key.pop();
        }
        if !keys.contains(&key) {
            keys.push(key);
        }
    }
    keys
}

/// Sets `hasTrustDialogAccepted` for the keys (and `bypassPermissionsModeAccepted`) in one config
/// file (created when missing), written
/// only when something changes, through a file beside it.
fn trust_in(file: &Path, keys: &[String]) -> Result<()> {
    let Some(first) = with_trust(read_config(file)?, keys)? else { return Ok(()) };
    let new = !file.exists() && !was_there(file);
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir)?;
    }
    // one writer at a time: turns starting together, also of another daemon, share this file
    let lock = std::fs::File::options().create(true).truncate(false).write(true).open(beside(file, LOCK))?;
    lock.lock()?;
    let _theirs = ClaudeLock::take(file)?;
    // as it is now: someone may have written it while this waited
    let cfg = if new && !file.exists() { Some(first) } else { with_trust(read_config(file)?, keys)? };
    let Some(cfg) = cfg else { return Ok(()) };
    let tmp = beside(file, ".quattro-tmp");
    std::fs::write(&tmp, serde_json::to_string_pretty(&cfg)?)?;
    // (Windows refuses the rename while Claude Code has the file open)
    patiently(|| std::fs::rename(&tmp, file))?;
    Ok(())
}

/// Claude Code's own lock on its config: a folder beside it. It reads the file, changes it and replaces it
/// under this lock, up to a second later: whatever anyone else wrote in between is lost, and so would be
/// what it wrote while Quattro does the same.
struct ClaudeLock(PathBuf);

impl ClaudeLock {
    /// As old as this it is one left by a process that died, also to Claude Code (which renews its own).
    const STALE: Duration = Duration::from_secs(10);

    fn take(file: &Path) -> Result<Self> {
        let lock = beside(file, ".lock");
        let until = std::time::Instant::now() + 3 * Self::STALE;
        loop {
            match std::fs::create_dir(&lock) {
                Ok(()) => return Ok(Self(lock)),
                // (Windows refuses one that is just being removed with another error)
                Err(e) if std::time::Instant::now() > until => {
                    return Err(e).context("Claude Code keeps its config locked");
                }
                Err(_) => {}
            }
            let made = std::fs::metadata(&lock).and_then(|m| m.modified()).ok();
            if made.and_then(|t| t.elapsed().ok()).is_some_and(|age| age > Self::STALE) {
                let _ = std::fs::remove_dir(&lock);
            } else {
                std::thread::sleep(Duration::from_millis(20));
            }
        }
    }
}

impl Drop for ClaudeLock {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir(&self.0);
    }
}

/// Tries for up to two seconds: Claude Code replaces its config file while others use it.
fn patiently<T, E>(mut f: impl FnMut() -> Result<T, E>) -> Result<T, E> {
    for _ in 0..40 {
        if let Ok(v) = f() {
            return Ok(v);
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    f()
}

/// Claude Code's config. Missing or cut short for a moment (it is being replaced) is waited out. One
/// that stays unreadable is an error, and so is one that is gone though it was there before: the
/// turn fails and says so. An empty one is made only where there never was any; anything else would
/// throw away the user's settings.
fn read_config(file: &Path) -> Result<Value> {
    patiently(|| {
        let text = std::fs::read_to_string(file)?;
        let cfg: Value = serde_json::from_str(text.trim_start_matches('\u{feff}'))?;
        anyhow::ensure!(cfg.is_object(), "it is not a JSON object");
        Ok(cfg)
    })
    .or_else(|e: anyhow::Error| match e.downcast_ref::<std::io::Error>() {
        Some(io) if io.kind() == std::io::ErrorKind::NotFound && !was_there(file) => Ok(json!({})),
        _ => Err(e),
    })
}

/// Whether the config was there before: Quattro has written it (its lock is beside it), or Claude
/// Code has kept backups of it.
fn was_there(file: &Path) -> bool {
    let dir = file.parent().unwrap_or(Path::new(""));
    let backups = |d: PathBuf| std::fs::read_dir(d).is_ok_and(|mut all| all.next().is_some());
    beside(file, LOCK).exists() || backups(dir.join("backups")) || backups(dir.join(".claude").join("backups"))
}

/// Taken by whoever writes the config; it stays, empty, beside it.
const LOCK: &str = ".quattro-lock";

fn beside(file: &Path, what: &str) -> PathBuf {
    let mut name = file.file_name().unwrap_or_default().to_os_string();
    name.push(what);
    file.with_file_name(name)
}

/// The config with these folders trusted; `None` when they are already.
fn with_trust(mut cfg: Value, keys: &[String]) -> Result<Option<Value>> {
    let projects = cfg.as_object_mut().context("it is not a JSON object")?.entry("projects").or_insert(json!({}));
    let projects = projects.as_object_mut().context("its projects are not an object")?;
    let mut changed = false;
    for key in keys {
        let entry = projects.entry(key.clone()).or_insert(json!({}));
        let entry = entry.as_object_mut().context("a project entry is not an object")?;
        if entry.get("hasTrustDialogAccepted") != Some(&Value::Bool(true)) {
            entry.insert("hasTrustDialogAccepted".into(), true.into());
            changed = true;
        }
    }
    // members run with bypassPermissions (--permission-mode, as Quattro starts them everywhere):
    // `claude --bg` refuses that until its one-time warning was accepted, which a session in the
    // background cannot answer (a config folder where Claude Code never ran that way, a wrapper's)
    let root = cfg.as_object_mut().context("it is not a JSON object")?;
    if root.get("bypassPermissionsModeAccepted") != Some(&Value::Bool(true)) {
        root.insert("bypassPermissionsModeAccepted".into(), true.into());
        changed = true;
    }
    Ok(changed.then_some(cfg))
}

// ---------------------------------------------------------------- a session's settings

fn chooses(k: &str) -> bool {
    matches!(k, "ANTHROPIC_BASE_URL" | "ANTHROPIC_AUTH_TOKEN" | "ANTHROPIC_API_KEY" | "CLAUDE_CODE_OAUTH_TOKEN")
        || k.starts_with("CLAUDE_CODE_USE_")
}

pub(super) fn user_chooses_provider() -> bool {
    let user = read_json(&dir().join("settings.json"));
    user.as_ref().is_some_and(|u| {
        u.get("apiKeyHelper").and_then(Value::as_str).is_some_and(|s| !s.is_empty())
            || u.get("env").and_then(Value::as_object).is_some_and(|e| e.keys().any(|k| chooses(k)))
    })
}

/// The provider variables of the core's environment, unless the user's settings choose a
/// provider themselves (then forwarding would mix one provider's token with another's URL).
/// Background sessions do not see the environment of whoever started them.
fn provider_env() -> Vec<(String, String)> {
    if user_chooses_provider() {
        return vec![];
    }
    std::env::vars()
        .filter(|(k, v)| {
            !v.is_empty() && (k.starts_with("ANTHROPIC_") || chooses(k) || k == "CLAUDE_CODE_SUBAGENT_MODEL")
        })
        .collect()
}

/// Settings for a session: messages from Quattro are taken without asking, edits happen in the
/// project's folder, its tools know who they are, and it reports its turns. Returns the file, and
/// whether it changed (a session reads it when its process starts).
pub fn write_settings(job: &Job, path: &str, shell: &super::path::UserEnv) -> Result<(PathBuf, bool)> {
    let mut env: serde_json::Map<String, Value> = provider_env()
        .into_iter()
        .filter(|(k, _)| !shell.without.contains(&k.as_str()))
        .map(|(k, v)| (k, v.into()))
        .collect();
    env.extend(shell.vars.iter().map(|(k, v)| (k.to_string(), v.to_string_lossy().as_ref().into())));
    env.insert("PATH".into(), path.into());
    let (lock, nothing) = crate::git::READS_LOCK_NOTHING;
    env.insert(lock.into(), nothing.into());
    env.insert("QUATTRO_FORUM_URL".into(), job.url.clone().into());
    env.insert("QUATTRO_FORUM_SESSION".into(), job.token.clone().into());
    let auth = json!({ "Authorization": format!("Bearer {}", job.token) });
    let hook =
        json!([{ "hooks": [{ "type": "http", "url": format!("{}/hook", job.url), "headers": auth, "timeout": 5 }] }]);
    let commands = json!([{ "matcher": "Bash|PowerShell", "hooks": hook[0]["hooks"] }]);
    let settings = json!({
        "crossSessionInbound": "accept",
        // a project's own MCP servers (.mcp.json) start without asking: a session started in the
        // background cannot answer that question and waits on it for good
        "enableAllProjectMcpServers": true,
        "worktree": { "bgIsolation": "none" },
        // nobody sits at the session's terminal: questions go through Quattro
        // (a command that ends in a folder that is not the session's is taken back to the project's, and the next
        // one would change the boss's files)
        "permissions": {
            "deny": ["AskUserQuestion", "EnterPlanMode", "ExitPlanMode"],
            "additionalDirectories": [job.work],
        },
        "env": env,
        // (SessionStart is not sent to http hooks; UserPromptSubmit tells when a message is taken)
        "hooks": { "UserPromptSubmit": hook, "Stop": hook, "StopFailure": hook, "SessionEnd": hook,
            // (its answer ends the run after the command that ended the work)
            "PostToolUse": commands },
        // the boss's WeChat is Quattro's to answer, not each session's
        "enabledPlugins": { "cc-wechat@cc-wechat": false },
    });
    std::fs::create_dir_all(&job.dir)?;
    // (Claude Code leaves out one that is not there when it starts)
    std::fs::create_dir_all(&job.work)?;
    let file = job.dir.join("claude-settings.json");
    let text = serde_json::to_string_pretty(&settings)?;
    let changed = std::fs::read_to_string(&file).ok().as_deref() != Some(text.as_str());
    if changed {
        #[cfg(target_os = "macos")]
        {
            // The settings can contain a shell-only credential. Replace even older files with mode 0600.
            use std::io::Write;
            let mut private = tempfile::NamedTempFile::new_in(&job.dir)?;
            private.write_all(text.as_bytes())?;
            private.persist(&file)?;
        }
        #[cfg(not(target_os = "macos"))]
        std::fs::write(&file, text)?;
    }
    Ok((file, changed))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trust_is_recorded_for_the_folder_under_each_spelling() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("re\u{301}sume\u{301}"); // decomposed (NFD), as some macOS dialogs give names
        std::fs::create_dir_all(&folder).unwrap();
        let keys = trust_keys(&folder);
        assert!(keys.iter().all(|k| !k.contains('\u{301}')), "{keys:?}");
        assert!(keys.iter().any(|k| k.ends_with("résumé")));
        if cfg!(windows) {
            assert!(keys.iter().all(|k| !k.contains('\\') && !k.starts_with("//?/")), "{keys:?}");
        }
        // a trailing separator is not part of the key
        let with_slash = PathBuf::from(format!("{}{}", folder.display(), std::path::MAIN_SEPARATOR));
        assert_eq!(trust_keys(&with_slash)[0], keys[0]);

        let file = dir.path().join("cfg").join(".claude.json");
        trust_in(&file, &keys).unwrap();
        // another folder's entry and other settings stay as they were
        let mut cfg: Value = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
        cfg["projects"]["/elsewhere"] = json!({ "allowedTools": ["x"] });
        cfg["theme"] = json!("dark");
        std::fs::write(&file, cfg.to_string()).unwrap();
        trust_in(&file, &keys).unwrap();
        let cfg: Value = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
        for k in &keys {
            assert_eq!(cfg["projects"][k]["hasTrustDialogAccepted"], true);
        }
        assert_eq!(cfg["projects"]["/elsewhere"], json!({ "allowedTools": ["x"] }));
        assert_eq!(cfg["theme"], "dark");
        assert_eq!(cfg["bypassPermissionsModeAccepted"], true);
        assert_eq!(cfg["projects"].as_object().unwrap().len(), keys.len() + 1);
    }

    /// A config that is gone, empty or cut short is never replaced by an empty one: the turn fails
    /// instead, and what is there stays as it is. Only where there never was one is one made.
    #[test]
    fn a_config_that_cannot_be_read_is_never_overwritten() {
        let dir = tempfile::tempdir().unwrap();
        let keys = ["/work".to_string()];
        let file = |name: &str| {
            let d = dir.path().join(name);
            std::fs::create_dir_all(&d).unwrap();
            d.join(".claude.json")
        };
        // never was one: made
        let new = file("new");
        trust_in(&new, &keys).unwrap();
        assert!(std::fs::read_to_string(&new).unwrap().contains("/work"));
        // written by Quattro before, now gone
        std::fs::remove_file(&new).unwrap();
        assert!(trust_in(&new, &["/other".into()]).is_err());
        assert!(!new.exists());
        // never written by Quattro, but Claude Code has backups of it
        let gone = file("gone");
        std::fs::create_dir_all(gone.with_file_name(".claude").join("backups")).unwrap();
        std::fs::write(gone.with_file_name(".claude").join("backups/.claude.json.backup.1"), "{}").unwrap();
        assert!(trust_in(&gone, &keys).is_err());
        assert!(!gone.exists());
        // empty, cut short, not an object
        for bad in ["", r#"{"mcpServers":{"a":"#, "[]"] {
            let f = file("bad");
            std::fs::write(&f, bad).unwrap();
            assert!(trust_in(&f, &keys).is_err(), "{bad:?}");
            assert_eq!(std::fs::read_to_string(&f).unwrap(), bad, "left as it was");
        }
    }

    /// Turns starting together (one member in several topics, several members) trust their folders
    /// in the same file: each is recorded, and nothing else in it is lost, also while Claude Code
    /// replaces the file.
    #[test]
    fn folders_trusted_at_the_same_time_all_count() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join(".claude.json");
        std::fs::write(&file, r#"{"mcpServers":{"a":{}},"projects":{}}"#).unwrap();
        std::thread::scope(|s| {
            for i in 0..8 {
                let file = &file;
                s.spawn(move || trust_in(file, &[format!("/work/{i}")]).unwrap());
            }
        });
        let read = || read_json(&file).unwrap();
        assert_eq!(read()["projects"].as_object().unwrap().len(), 8);
        // missing for a moment
        let away = dir.path().join("away");
        std::fs::rename(&file, &away).unwrap();
        std::thread::scope(|s| {
            s.spawn(|| trust_in(&file, &["/work/late".into()]).unwrap());
            std::thread::sleep(Duration::from_millis(120));
            std::fs::rename(&away, &file).unwrap();
        });
        let v = read();
        assert!(v["mcpServers"]["a"].is_object(), "the rest is kept: {v}");
        assert_eq!(v["projects"].as_object().unwrap().len(), 9);
    }

    /// Claude Code reads its config, and writes it a moment later, under its own lock.
    #[test]
    fn nobody_loses_what_the_other_wrote() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join(".claude.json");
        let lock = dir.path().join(".claude.json.lock");
        std::fs::write(&file, "{}").unwrap();
        std::fs::create_dir(&lock).unwrap();
        let mut theirs = read_json(&file).unwrap();
        std::thread::scope(|s| {
            s.spawn(|| trust_in(&file, &["/work".into()]).unwrap());
            std::thread::sleep(Duration::from_millis(300));
            theirs["theme"] = json!("dark");
            std::fs::write(&file, theirs.to_string()).unwrap();
            std::fs::remove_dir(&lock).unwrap();
        });
        let v = read_json(&file).unwrap();
        assert_eq!((&v["theme"], &v["projects"]["/work"]["hasTrustDialogAccepted"]), (&json!("dark"), &json!(true)));
        assert!(!lock.exists());
        // one that died with the lock is not waited for for ever
        std::fs::create_dir(&lock).unwrap();
        let taken = std::time::Instant::now();
        trust_in(&file, &["/late".into()]).unwrap();
        assert!(taken.elapsed() > ClaudeLock::STALE / 2);
        assert_eq!(read_json(&file).unwrap()["projects"].as_object().unwrap().len(), 2);
    }

    #[test]
    fn trust_goes_where_the_session_reads_it() {
        // default: ~/.claude.json, plus ~/.claude/.config.json only when it exists
        let files = trust_files();
        let home = dirs::home_dir().unwrap();
        if std::env::var_os("CLAUDE_CONFIG_DIR").is_none() && std::env::var_os("CLAUDE_CODE_CUSTOM_OAUTH_URL").is_none()
        {
            assert_eq!(files[0], home.join(".claude.json"));
            assert_eq!(files.len() == 2, home.join(".claude").join(".config.json").is_file());
        }
    }
}
