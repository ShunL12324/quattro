//! Park, wake and remove jobs while preserving member files.

use super::command::{backgrounded, claude, inline, session_flags};
use super::monitor::COME_UP;
use super::sessions::{live, process_alive, short_id};
use super::settings::config_dir;
use crate::engine::{TurnCtx, log, parse_json, str_at};
use anyhow::{Context, Result, bail};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

fn job_dir(session: &str) -> PathBuf {
    config_dir().join("jobs").join(short_id(session))
}

/// Where a session finds room for temporary files (`$CLAUDE_JOB_DIR/tmp`). `claude rm` deletes it
/// with the job, so what a member keeps there is moved away first ([`drop_job`]).
fn job_tmp(session: &str) -> PathBuf {
    job_dir(session).join("tmp")
}

/// Where these files are while the session's job is made anew: next to the jobs, so on the same disk.
pub(super) fn aside(session: &str) -> PathBuf {
    config_dir().join("quattro-aside").join(short_id(session))
}

fn has_files(dir: &Path) -> bool {
    std::fs::read_dir(dir).is_ok_and(|mut entries| entries.next().is_some())
}

/// Moves what is in a folder into another. A name taken there gets a number.
fn move_files(from: &Path, to: &Path) -> Result<()> {
    if !has_files(from) {
        return Ok(());
    }
    std::fs::create_dir_all(to)?;
    for entry in std::fs::read_dir(from)? {
        let entry = entry?;
        let name = entry.file_name();
        let mut target = to.join(&name);
        for n in 2.. {
            if target.symlink_metadata().is_err() {
                break;
            }
            target = to.join(format!("{n}-{}", name.to_string_lossy()));
        }
        std::fs::rename(entry.path(), &target).with_context(|| format!("moving {}", entry.path().display()))?;
    }
    Ok(())
}

/// Removes the session's job (its conversation stays), its temporary files moved to `to` first. When
/// they cannot be moved the job stays, with all of them.
pub(super) async fn drop_job(cwd: &Path, session: &str, to: &Path) -> Result<()> {
    let tmp = job_tmp(session);
    if let Err(e) = move_files(&tmp, to) {
        let _ = move_files(to, &tmp);
        return Err(e.context(format!("its temporary files stay in {}", tmp.display())));
    }
    let _ = claude(cwd, &["rm".into(), short_id(session)]).await;
    if job_state(session).is_some() {
        let _ = move_files(to, &tmp);
        bail!("its job is still there");
    }
    Ok(())
}

/// The session's temporary files, moved aside by [`drop_job`], are where it knows them again.
pub(super) fn give_back(session: &str) -> Result<()> {
    let aside = aside(session);
    move_files(&aside, &job_tmp(session))?;
    let _ = std::fs::remove_dir(aside);
    Ok(())
}

/// Where the temporary files of a session go that the member does not go on with.
fn left_dir(home: &Path, member: i64, session: &str) -> PathBuf {
    crate::runtime::leftovers::temp_dir(home, member).join(format!("session-{}", short_id(session)))
}

/// What a member's new session is told of the files its last one left.
pub(super) fn left_files(home: &Path, member: i64, session: &str) -> Option<String> {
    let to = left_dir(home, member, session);
    // (the old session may still be at work: its files move when it ends)
    let from: Vec<_> = [job_tmp(session), aside(session)].into_iter().filter(|dir| has_files(dir)).collect();
    (has_files(&to) || !from.is_empty()).then(|| {
        let mut s =
            format!("[quattro] Your session before this one left temporary files. They are in {}", to.display());
        for dir in from {
            s += &format!(", or still in {}", dir.display());
        }
        s + "."
    })
}

/// The state of the session's background job (`<config>/jobs/<short id>/`: working, done, stopped
/// ...); `None` when Claude Code keeps none. A stopped one (a parked member) restarts with the flags
/// it was started with.
pub(super) fn job_state(session: &str) -> Option<String> {
    let file = job_dir(session).join("state.json");
    let job = std::fs::read_to_string(file).ok().and_then(|t| parse_json(&t))?;
    (str_at(&job, "/sessionId") == Some(session)).then(|| str_at(&job, "/state").unwrap_or("").to_string())
}

/// Whether a session's rules are kept in its transcript and used from there.
const SNAPSHOT: &str = "--system-prompt-snapshot";

/// Wakes a session that is not live with a message. Right after the session was stopped (the
/// boss stopped the member, then wrote to it), the new process can go down with the old one:
/// when the session does not come up soon, it is woken once more, and then has [`COME_UP`] (a
/// resume can be slow).
///
/// A session that still has its job is resumed as it is: flags given then start a copy of it
/// under a new id instead. One without (`claude rm`: a member dismissed, then brought back, or whose
/// setup changed) gets the member's flags again.
///
/// One whose process died is stopped first: Claude Code is about to bring it back itself, and
/// resuming it meanwhile starts a second session with the same conversation.
pub(super) async fn wake(ctx: &TurnCtx<'_>, session: &str, text: &str) -> Result<()> {
    wake_within(ctx, session, text, [Duration::from_secs(20), COME_UP]).await
}

/// `waits`: how long each attempt has to come up.
pub(super) async fn wake_within(ctx: &TurnCtx<'_>, session: &str, text: &str, waits: [Duration; 2]) -> Result<()> {
    let prompt = inline(ctx, text).await?;
    let short = short_id(session);
    for (attempt, wait) in (1..).zip(waits) {
        if job_state(session).is_some_and(|s| s != "stopped") {
            stop_and_wait(ctx.cwd, session).await;
        }
        // asked each time: a first attempt that did not come up may have made the job
        let mut args: Vec<String> = vec!["--bg".into(), "--resume".into(), session.to_string()];
        if job_state(session).is_none() {
            // its transcript holds the rules it began with (a copy's: those of the member it was
            // copied from), and Claude Code goes on with them unless told not to
            args.extend([SNAPSHOT.into(), "off".into()]);
            if ctx.member.model.is_none() {
                // (else it stays on the model it ran on last)
                args.extend(["--model".into(), "default".into()]);
            }
            args.extend(session_flags(ctx)?);
        }
        args.extend(["--".into(), prompt.clone()]);
        log(ctx.log, "--- claude --bg --resume ---");
        let mut out = claude(ctx.cwd, &args).await;
        if out.as_ref().is_err_and(|e| e.to_string().contains(SNAPSHOT)) {
            // a Claude Code from before it kept them
            args.drain(3..5);
            out = claude(ctx.cwd, &args).await;
        }
        let out = out.inspect_err(|e| log(ctx.log, &format!("{e:#}")))?;
        let job = backgrounded(&out);
        // (a copy of the session never becomes it: not waited for)
        let copy = job.as_ref().is_some_and(|j| *j != short);
        let deadline = Instant::now() + wait;
        while !copy && Instant::now() < deadline {
            if live(session).is_some_and(|l| process_alive(l.pid)) {
                // (new to the member when it was made for this turn: `fork`. One that never comes up
                // is not its session: the next turn makes another, told all a new one is)
                (ctx.started)(session);
                return Ok(());
            }
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
        // the job it started did not become the session (it waits on a startup question, or
        // runs as a copy of the session): ended, not left behind
        if let Some(job) = job {
            let _ = claude(ctx.cwd, &["stop".into(), job.clone()]).await;
            if copy {
                let _ = claude(ctx.cwd, &["rm".into(), job]).await;
            }
        }
        if attempt == 1 {
            log(ctx.log, "--- the session did not come up; waking it again ---");
            tokio::time::sleep(Duration::from_secs(3)).await;
        }
    }
    bail!("the Claude Code session {} did not come up within {} minutes", short, waits[1].as_secs() / 60)
}

/// Stops the member's session while it is idle (`claude stop` keeps the conversation; the next
/// turn wakes it with `--resume`). False when it is not idle: it stays.
pub(in crate::engine) async fn park(session: &str) -> bool {
    let Some(l) = live(session) else { return true };
    if l.status != "idle" {
        // (a process that died leaves its file)
        return !process_alive(l.pid);
    }
    let home = dirs::home_dir().unwrap_or_default();
    let _ = claude(&home, &["stop".into(), short_id(session)]).await;
    true
}

/// Stops a session and gives its process a while to be gone.
async fn stop_and_wait(cwd: &Path, session: &str) {
    let pid = live(session).map(|l| l.pid);
    let _ = claude(cwd, &["stop".into(), short_id(session)]).await;
    let deadline = Instant::now() + Duration::from_secs(15);
    while pid.is_some_and(process_alive) && Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(300)).await;
    }
}

/// Ends a session whose member goes on with a new one: its temporary files go to the member's own.
pub(in crate::engine) async fn replace(home: &Path, member: i64, session: &str) {
    let cwd = dirs::home_dir().unwrap_or_default();
    stop_and_wait(&cwd, session).await;
    let to = left_dir(home, member, session);
    // (a restart that did not come up may have left them aside)
    let aside = aside(session);
    let ended = match move_files(&aside, &to) {
        Ok(()) => drop_job(&cwd, session, &to).await,
        e => e,
    };
    let _ = std::fs::remove_dir(aside);
    if let Err(e) = ended {
        eprintln!("quattro: ending the session {session}: {e:#}");
    }
}

/// Ends a member's session for good (its conversation is dropped from Claude Code's list).
pub(in crate::engine) async fn forget(session: &str) {
    let home = dirs::home_dir().unwrap_or_default();
    let _ = claude(&home, &["stop".into(), short_id(session)]).await;
    let _ = claude(&home, &["rm".into(), short_id(session)]).await;
}

#[cfg(test)]
mod tests {
    use super::super::{MADE_UP, PRINTS};
    use super::*;
    use serde_json::json;

    /// A session at work with no turn of ours is not put away, and that is said.
    #[tokio::test]
    async fn a_session_at_work_is_not_put_away() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("sessions")).unwrap();
        MADE_UP.set(Some(dir.path().into()));
        let session = |status: &str, pid: u32| {
            let v = json!({"sessionId":"s-3","pid":pid,"status":status,"messagingSocketPath":"x"});
            std::fs::write(dir.path().join("sessions").join("8.json"), v.to_string()).unwrap();
        };
        assert!(park("s-3").await, "nothing runs");
        session("busy", std::process::id());
        assert!(!park("s-3").await);
        session("busy", u32::MAX);
        assert!(park("s-3").await, "it died at work");
        MADE_UP.set(None);
    }

    /// `claude rm` deletes a session's temporary files: a member that goes on keeps them.
    #[tokio::test]
    async fn a_member_keeps_its_temporary_files_when_the_job_goes() {
        let dir = tempfile::tempdir().unwrap();
        MADE_UP.set(Some(dir.path().join("config")));
        PRINTS.set(Some(String::new()));
        let s = "2a5a5728-0000-4000-8000-000000000000";
        let tmp = job_tmp(s);
        let make = || {
            std::fs::create_dir_all(tmp.join("cmp")).unwrap();
            std::fs::write(tmp.join("cmp").join("score.sh"), "mine").unwrap();
            std::fs::write(job_dir(s).join("state.json"), json!({"sessionId": s, "state": "stopped"}).to_string())
                .unwrap();
        };
        let kept = |dir: &Path| std::fs::read_to_string(dir.join("cmp").join("score.sh")).is_ok_and(|t| t == "mine");

        // a restart with a new setup: back where they were, next to what the session made meanwhile
        make();
        drop_job(dir.path(), s, &aside(s)).await.unwrap();
        assert!(!job_dir(s).exists() && kept(&aside(s)));
        std::fs::create_dir_all(tmp.join("cmp")).unwrap();
        give_back(s).unwrap();
        assert_eq!(std::fs::read_to_string(tmp.join("2-cmp").join("score.sh")).unwrap(), "mine");
        assert!(!aside(s).exists());
        std::fs::remove_dir_all(&tmp).unwrap();

        // they cannot be moved: the job stays, and its files
        make();
        std::fs::remove_dir(config_dir().join("quattro-aside")).unwrap();
        std::fs::write(config_dir().join("quattro-aside"), "in the way").unwrap();
        let e = drop_job(dir.path(), s, &aside(s)).await.unwrap_err();
        assert!(format!("{e:#}").contains(&tmp.display().to_string()));
        assert!(kept(&tmp) && job_state(s).is_some());

        // another session: they are the member's, and it is told where
        let home = dir.path().join("home");
        assert!(left_files(&home, 1, s).is_some());
        replace(&home, 1, s).await;
        assert!(!job_dir(s).exists() && kept(&left_dir(&home, 1, s)));
        assert!(left_files(&home, 1, s).unwrap().contains(&left_dir(&home, 1, s).display().to_string()));
        assert!(left_files(&home, 2, s).is_none(), "nothing left, nothing said");

        // also when a restart that did not come up left them aside
        std::fs::remove_file(config_dir().join("quattro-aside")).unwrap();
        make();
        drop_job(dir.path(), s, &aside(s)).await.unwrap();
        assert!(left_files(&home, 2, s).unwrap().contains(&aside(s).display().to_string()));
        replace(&home, 2, s).await;
        assert!(!aside(s).exists() && kept(&left_dir(&home, 2, s)));
        PRINTS.set(None);
        MADE_UP.set(None);
    }
}
