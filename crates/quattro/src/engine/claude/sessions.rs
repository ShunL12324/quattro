//! Find running Claude sessions and their saved transcripts.

use super::settings::config_dir;
use crate::engine::{parse_json, str_at};
use serde_json::Value;
use std::path::{Path, PathBuf};

/// A live session, from its file in `sessions/`.
pub(super) struct Live {
    pub(super) pid: u64,
    pub(super) status: String,
    pub(super) socket: String,
}

pub(super) fn live(session: &str) -> Option<Live> {
    let dir = config_dir().join("sessions");
    for entry in std::fs::read_dir(&dir).ok()?.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if !name.strip_suffix(".json").is_some_and(|pid| pid.chars().all(|c| c.is_ascii_digit())) {
            continue;
        }
        let Some(v) = std::fs::read_to_string(entry.path()).ok().and_then(|t| parse_json(&t)) else { continue };
        if str_at(&v, "/sessionId") != Some(session) {
            continue;
        }
        // a spare or parked process is not the session's live owner
        if v.get("spare").and_then(Value::as_bool) == Some(true)
            || str_at(&v, "/parkedJobId").is_some_and(|s| !s.is_empty())
        {
            continue;
        }
        // (a file can outlive a session that crashed: delivery then fails, and the turn checks)
        let pid = v.get("pid").and_then(Value::as_u64)?;
        return Some(Live {
            pid,
            status: str_at(&v, "/status").unwrap_or("").to_string(),
            socket: str_at(&v, "/messagingSocketPath").unwrap_or("").to_string(),
        });
    }
    None
}

/// The process of each of these sessions that runs now: session, pid and start (seconds since the
/// epoch). A file without a start it can be told by is left out: its pid may be another's by now.
pub(crate) fn running(sessions: &[String]) -> Vec<(String, u32, u64)> {
    let files = std::fs::read_dir(config_dir().join("sessions")).into_iter().flatten().flatten();
    files
        .filter(|f| f.path().extension().is_some_and(|e| e == "json"))
        .filter_map(|f| {
            let v = parse_json(&std::fs::read_to_string(f.path()).ok()?)?;
            let session = sessions.iter().find(|s| str_at(&v, "/sessionId") == Some(s.as_str()))?;
            let start =
                chrono::NaiveDateTime::parse_from_str(str_at(&v, "/procStart")?, "%a %b %e %H:%M:%S %Y").ok()?;
            let pid = u32::try_from(v.get("pid")?.as_u64()?).ok()?;
            Some((session.clone(), pid, u64::try_from(start.and_utc().timestamp()).ok()?))
        })
        .collect()
}

pub(super) fn process_alive(pid: u64) -> bool {
    // (not `tasklist`: 0.2 s each time, for every member at work every few seconds)
    #[cfg(windows)]
    {
        use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};
        let Ok(pid) = usize::try_from(pid).map(Pid::from) else { return false };
        let mut sys = System::new();
        sys.refresh_processes_specifics(ProcessesToUpdate::Some(&[pid]), true, ProcessRefreshKind::nothing());
        sys.process(pid).is_some()
    }
    #[cfg(not(windows))]
    {
        crate::daemon::start::blocking("kill").args(["-0", &pid.to_string()]).status().is_ok_and(|s| s.success())
    }
}

/// The session's conversation is still on disk (it can be resumed).
pub(in crate::engine) fn has_transcript(session: &str) -> bool {
    transcript(session).is_some()
}

/// Which of `sessions` still have a transcript on disk, in one pass over the projects folder.
pub(in crate::engine) fn existing_transcripts<'a>(
    sessions: impl IntoIterator<Item = &'a str>,
) -> std::collections::HashSet<String> {
    existing_transcripts_in(&config_dir().join("projects"), sessions)
}

fn existing_transcripts_in<'a>(
    root: &Path,
    sessions: impl IntoIterator<Item = &'a str>,
) -> std::collections::HashSet<String> {
    let mut pending: std::collections::HashSet<&str> = sessions.into_iter().collect();
    let mut found = std::collections::HashSet::new();
    if pending.is_empty() {
        return found;
    }
    let Ok(dirs) = std::fs::read_dir(root) else {
        return found;
    };
    for entry in dirs.flatten() {
        let dir = entry.path();
        pending.retain(|s| {
            if dir.join(format!("{s}.jsonl")).is_file() {
                found.insert((*s).to_string());
                false
            } else {
                true
            }
        });
        if pending.is_empty() {
            break;
        }
    }
    found
}

/// The session's transcript (it appears once the session has written something).
pub(super) fn transcript(session: &str) -> Option<PathBuf> {
    let root = config_dir().join("projects");
    std::fs::read_dir(root)
        .ok()?
        .flatten()
        .map(|d| d.path().join(format!("{session}.jsonl")))
        .filter(|p| p.is_file())
        .max_by_key(|p| std::fs::metadata(p).and_then(|m| m.modified()).ok())
}

/// The id `claude stop | rm | attach` take: the short one `claude --bg` prints (they do not
/// match a full session id).
pub(super) fn short_id(session: &str) -> String {
    session.split('-').next().unwrap_or(session).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn existing_transcripts_finds_sessions_across_project_dirs() {
        let root = tempfile::tempdir().unwrap();
        let a = root.path().join("proj-a");
        let b = root.path().join("proj-b");
        std::fs::create_dir_all(&a).unwrap();
        std::fs::create_dir_all(&b).unwrap();
        std::fs::write(a.join("s1.jsonl"), "{}\n").unwrap();
        std::fs::write(b.join("s2.jsonl"), "{}\n").unwrap();

        let found = existing_transcripts_in(root.path(), ["s1", "s2", "gone"]);
        assert!(found.contains("s1"));
        assert!(found.contains("s2"));
        assert!(!found.contains("gone"));
        assert!(existing_transcripts_in(root.path(), std::iter::empty()).is_empty());
    }
}
