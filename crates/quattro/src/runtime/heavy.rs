//! `quattro heavy -- COMMAND …`: a build, a test run or a browser that Quattro knows of. It starts at
//! once, however many others run; only a paused project's waits until the boss goes on. The command's
//! output and exit code are its own. A check that passed on exactly these files is not run again
//! (crate::checks::passed), and what a stopped member runs ends with it.
//!
//! No daemon is asked: each run has a ticket, a file in `<home>/heavy/` that names its processes (this
//! `quattro`, then its command too). A ticket whose processes are gone is nobody's, and whoever looks
//! next removes it.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::time::Duration;

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};

use crate::checks::passed::{Check, Pass};
use crate::model::unix_now as now;

const LOOK_EVERY: Duration = Duration::from_secs(1);
/// Set for the command: one inside it is part of it.
const INSIDE: &str = "QUATTRO_HEAVY";

#[derive(Serialize, Deserialize, Clone, Debug)]
struct Ticket {
    /// Its number, in the order they came.
    n: u64,
    group: String,
    member: String,
    /// The command in a few words, safe to show (crate::runtime::leftovers::brief).
    what: String,
    /// Running since (seconds); waiting while `None`.
    running: Option<u64>,
    /// Pid and start of each of its processes.
    processes: Vec<(u32, u64)>,
}

/// Those of `pids` that run, with their start.
fn alive(pids: &[u32]) -> Vec<(u32, u64)> {
    // sysinfo finds nothing when a pid is given twice.
    let pids: Vec<Pid> = pids.iter().collect::<BTreeSet<_>>().into_iter().map(|p| Pid::from_u32(*p)).collect();
    let mut sys = System::new();
    sys.refresh_processes_specifics(ProcessesToUpdate::Some(&pids), true, ProcessRefreshKind::nothing());
    pids.iter().filter_map(|p| Some((p.as_u32(), sys.process(*p)?.start_time()))).collect()
}

fn file(home: &Path, n: u64) -> PathBuf {
    home.join("heavy").join(format!("{n}.json"))
}

fn save(home: &Path, t: &Ticket) -> Result<()> {
    Ok(std::fs::write(file(home, t.n), serde_json::to_string(t)?)?)
}

/// The tickets there are, in no order.
fn tickets(home: &Path) -> Result<Vec<Ticket>> {
    Ok(std::fs::read_dir(home.join("heavy"))?
        .flatten()
        .filter(|e| e.path().extension().is_some_and(|x| x == "json"))
        .filter_map(|e| serde_json::from_str(&std::fs::read_to_string(e.path()).ok()?).ok())
        .collect())
}

/// The tickets as they are now, in order, held for `f`: nobody else reads or changes it meanwhile.
fn queue<T>(home: &Path, f: impl FnOnce(Vec<Ticket>) -> Result<T>) -> Result<T> {
    let dir = home.join("heavy");
    std::fs::create_dir_all(&dir)?;
    let lock = std::fs::File::options().create(true).truncate(false).write(true).open(dir.join("lock"))?;
    lock.lock()?;
    let mut all = tickets(home)?;
    let pids: Vec<u32> = all.iter().flat_map(|t| t.processes.iter().map(|p| p.0)).collect();
    let running = if pids.is_empty() { vec![] } else { alive(&pids) };
    all.retain(|t| {
        let there = t.processes.iter().any(|p| running.contains(p));
        if !there {
            let _ = std::fs::remove_file(file(home, t.n));
        }
        there
    });
    all.sort_by_key(|t| t.n);
    f(all)
}

fn line(t: &Ticket, now: u64) -> String {
    let who = if t.member.is_empty() { "someone" } else { &t.member };
    match t.running {
        Some(since) => format!("{who}: {} (running {} min)", t.what, now.saturating_sub(since) / 60),
        None => format!("{who}: {} (waiting)", t.what),
    }
}

const PAUSED: &str = "the boss has paused: commands of paused projects wait until the boss goes on";

/// What runs, and what waits for its project; for `quattro heavy` without a command.
pub fn show(home: &Path) -> Result<String> {
    let mut lines: Vec<String> = queue(home, |all| Ok(all.iter().map(|t| line(t, now())).collect()))?;
    if !crate::daemon::pause::paused_in(home).is_empty() {
        lines.insert(0, PAUSED.into());
    }
    Ok(if lines.is_empty() { "no heavy command is running or waiting".into() } else { lines.join("\n") })
}

/// Said instead of running a check again.
fn passed_before(p: &Pass) -> String {
    let who = if p.member.is_empty() { "someone" } else { &p.member };
    let at = chrono::DateTime::from_timestamp(p.at, 0).unwrap_or_default().with_timezone(&chrono::Local);
    format!(
        "quattro: `{}` has already passed on exactly these files ({who}, {}, {} s), so it was not run again. \
         To run it anyway: quattro heavy --again -- …",
        p.what,
        at.format("%m-%d %H:%M"),
        p.took
    )
}

/// Runs the command with this process's input, output and folder, and returns
/// its exit code. A check that passed on the same files before only says so, unless `again`.
pub fn run(home: &Path, group: &str, member: &str, cmd: &[String], again: bool) -> Result<i32> {
    if std::env::var_os(INSIDE).is_some() {
        let (program, args) = cmd.split_first().context("no command")?;
        return start(Path::new("."), program, args, |_| Ok(()));
    }
    run_in(&std::env::current_dir()?, home, group, member, cmd, again)
}

fn run_in(dir: &Path, home: &Path, group: &str, member: &str, cmd: &[String], again: bool) -> Result<i32> {
    let (program, args) = cmd.split_first().context("no command")?;
    let before = || Check::of(home, dir, cmd).and_then(|c| c.passed()).filter(|_| !again);
    if let Some(p) = before() {
        println!("{}", passed_before(&p));
        return Ok(0);
    }
    let me = alive(&[std::process::id()]);
    let name = Path::new(program).file_stem().unwrap_or_default().to_string_lossy().into_owned();
    let mut ticket = queue(home, |all| {
        let t = Ticket {
            n: all.last().map_or(1, |t| t.n + 1),
            group: group.into(),
            member: member.into(),
            what: crate::checks::passed::brief(&name, args),
            running: None,
            processes: me,
        };
        save(home, &t)?;
        Ok(t)
    })?;
    // (removed on every way out; one that is killed leaves it to the next who looks)
    let _leave = Leave(file(home, ticket.n));
    let mut waited = false;
    loop {
        let paused = queue(home, |_| {
            let paused = crate::daemon::pause::paused_in(home).iter().any(|g| g == group);
            if !paused {
                ticket.running = Some(now());
                save(home, &ticket)?;
            }
            Ok(paused)
        })?;
        if !paused {
            break;
        }
        if !waited {
            eprintln!("quattro: {PAUSED}");
            waited = true;
        }
        std::thread::sleep(LOOK_EVERY);
    }
    if waited {
        // (somebody else may have run it meanwhile)
        if let Some(p) = before() {
            println!("{}", passed_before(&p));
            return Ok(0);
        }
    }
    let check = Check::of(home, dir, cmd);
    let since = now();
    let code = start(dir, program, args, |pid| {
        ticket.processes.extend(alive(&[pid]));
        queue(home, |_| save(home, &ticket))
    })?;
    if let Some(check) = check {
        let (member, what) = (member.into(), ticket.what);
        let ran = Pass {
            member,
            what,
            at: chrono::Utc::now().timestamp(),
            took: now().saturating_sub(since),
            code,
            ..Pass::default()
        };
        // (files changed while it ran, by it or by anyone: which of them it ran on is not known)
        let known = Check::of(home, dir, cmd).is_some_and(|c| c.same(&check));
        let kept = match code {
            0 if known => check.remember(&ran),
            0 => Ok(()),
            _ => check.failed(&ran, known),
        };
        if let Err(e) = kept {
            eprintln!("quattro: how this check ended is not remembered: {e:#}");
        }
    }
    Ok(code)
}

struct Leave(PathBuf);

impl Drop for Leave {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

fn start(dir: &Path, program: &str, args: &[String], started: impl FnOnce(u32) -> Result<()>) -> Result<i32> {
    #[expect(clippy::disallowed_methods, reason = "it runs in the caller's own terminal, and is seen there")]
    let mut child = std::process::Command::new(crate::wakeups::program_on_path(program))
        .args(args)
        .current_dir(dir)
        .env(INSIDE, "1")
        .spawn()
        .with_context(|| program.to_string())?;
    // Windows: the command ends with this process, should that be killed (elsewhere it keeps the place
    // until it ends itself)
    #[cfg(windows)]
    let job = {
        use std::os::windows::io::AsRawHandle;
        let mut info = win32job::ExtendedLimitInfo::new();
        info.limit_kill_on_job_close();
        win32job::Job::create_with_limit_info(&info)
            .and_then(|job| job.assign_process(child.as_raw_handle() as isize).map(|()| job))
            .ok()
    };
    if let Err(e) = started(child.id()) {
        eprintln!("quattro: the queue of heavy commands: {e:#}");
    }
    let status = child.wait()?;
    // what it leaves running on purpose (a compiler cache's server) goes on
    #[cfg(windows)]
    if let Some(job) = job {
        let _ = job.set_extended_limit_info(&win32job::ExtendedLimitInfo::new());
    }
    #[cfg(unix)]
    if let Some(signal) = std::os::unix::process::ExitStatusExt::signal(&status) {
        return Ok(128 + signal);
    }
    Ok(status.code().unwrap_or(1))
}

/// Ends what a member has in the queue, running or waiting (it was stopped, or left the team), and
/// says what that was.
pub fn end_of(home: &Path, group: &str, member: &str) -> Vec<String> {
    end_those(home, |t| t.group == group && t.member == member)
}

/// The processes of what a member has in the queue now, for [`end`]. Read without waiting for the queue.
pub fn builds_of(home: &Path, group: &str, member: &str) -> Vec<(u32, u64)> {
    let theirs = tickets(home).unwrap_or_default().into_iter().filter(|t| t.group == group && t.member == member);
    theirs.flat_map(|t| t.processes).collect()
}

/// Ends the commands in the queue that one of these processes belongs to.
pub fn end(home: &Path, builds: &[(u32, u64)]) {
    if !builds.is_empty() {
        end_those(home, |t| t.processes.iter().any(|p| builds.contains(p)));
    }
}

fn end_those(home: &Path, which: impl Fn(&Ticket) -> bool) -> Vec<String> {
    if !home.join("heavy").is_dir() {
        return vec![];
    }
    let ended = queue(home, |all| {
        let theirs: Vec<Ticket> = all.into_iter().filter(which).collect();
        let roots: Vec<_> = theirs.iter().flat_map(|t| t.processes.iter().copied()).collect();
        if !roots.is_empty() {
            crate::runtime::leftovers::end_trees(&crate::runtime::leftovers::processes(home), &roots);
        }
        Ok(theirs.into_iter().map(|t| t.what).collect())
    });
    ended.unwrap_or_else(|e| {
        eprintln!("quattro: the queue of heavy commands: {e:#}");
        vec![]
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ticket(n: u64, running: Option<u64>) -> Ticket {
        let what = "cargo build".to_string();
        Ticket { n, group: "1".into(), member: "kai".into(), what, running, processes: vec![] }
    }

    fn sh(script: &str) -> Vec<String> {
        let shell = if cfg!(windows) { ["cmd", "/c"] } else { ["sh", "-c"] };
        shell.iter().chain([&script]).map(ToString::to_string).collect()
    }

    /// The exit code comes back, the ticket is gone after, and one whose process is gone blocks nobody.
    #[test]
    fn a_command_gives_its_exit_code_and_its_place_back() {
        let home = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(home.path().join("heavy")).unwrap();
        for n in [4, 5] {
            save(home.path(), &Ticket { processes: vec![(u32::MAX - 3, 1)], ..ticket(n, Some(1)) }).unwrap();
        }
        assert_eq!(run(home.path(), "1", "kai", &sh("exit 7"), false).unwrap(), 7);
        assert_eq!(run(home.path(), "1", "kai", &sh("exit 0"), false).unwrap(), 0);
        assert!(run(home.path(), "1", "kai", &["no-such-program-here".into()], false).is_err());
        assert_eq!(show(home.path()).unwrap(), "no heavy command is running or waiting");
    }

    /// The second time it only says so; `again`, a changed file or a failure runs it.
    #[test]
    fn a_check_that_passed_is_not_run_again() {
        let (home, dir) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let git = |args: &[&str]| {
            assert!(
                crate::daemon::start::blocking("git").current_dir(dir.path()).args(args).status().unwrap().success()
            );
        };
        git(&["init", "-q"]);
        std::fs::create_dir(dir.path().join(".quattro")).unwrap();
        // a check of the project's own that counts its runs where git does not look, and fails on "bad"
        let (file, script) = if cfg!(windows) {
            ("t.cmd", "@echo x>>runs\r\n@findstr bad a.txt >nul && exit /b 1\r\n@exit /b 0\r\n")
        } else {
            ("t.sh", "echo x >> runs\n! grep -q bad a.txt\n")
        };
        std::fs::write(dir.path().join(file), script).unwrap();
        let cmd: Vec<String> = if cfg!(windows) {
            vec![dir.path().join(file).to_string_lossy().into_owned()]
        } else {
            vec!["sh".into(), file.into()]
        };
        let settings = serde_json::json!({ "checks": [if cfg!(windows) { "t" } else { "sh t.sh" }] });
        std::fs::write(dir.path().join(".quattro/settings.json"), settings.to_string()).unwrap();
        std::fs::write(dir.path().join(".gitignore"), "runs\n").unwrap();
        let write = |text: &str| std::fs::write(dir.path().join("a.txt"), text).unwrap();
        let go = |again| {
            let code = run_in(dir.path(), home.path(), "1", "kai", &cmd, again).unwrap();
            let runs = std::fs::read_to_string(dir.path().join("runs")).unwrap();
            (code, runs.lines().count())
        };
        write("good");
        assert_eq!((go(false), go(false), go(true)), ((0, 1), (0, 1), (0, 2)));
        write("bad");
        assert_eq!((go(false), go(false)), ((1, 3), (1, 4)), "a failure is never remembered");
        write("good");
        assert_eq!(go(false), (0, 4));
    }

    /// However many run, the next one starts; a paused project's hold up nobody.
    #[test]
    fn none_waits_for_another() {
        let home = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(home.path().join("heavy")).unwrap();
        std::fs::write(home.path().join("paused.json"), "[1]").unwrap();
        let me = alive(&[std::process::id()]);
        for n in 1..=20 {
            let running = (n > 1).then_some(1);
            save(home.path(), &Ticket { processes: me.clone(), ..ticket(n, running) }).unwrap();
        }
        assert_eq!(run(home.path(), "2", "kai", &sh("exit 3"), false).unwrap(), 3);
        let shown = show(home.path()).unwrap();
        assert!(shown.starts_with(PAUSED) && shown.lines().count() == 21, "{shown}");
    }

    /// A stopped member's command ends, another's goes on.
    #[test]
    fn a_stopped_member_leaves_the_queue() {
        let home = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(home.path().join("heavy")).unwrap();
        let wait = sh(if cfg!(windows) { "ping -n 60 127.0.0.1 >nul" } else { "sleep 60" });
        let start = |n: u64, member: &str| {
            let child = crate::daemon::start::blocking(&wait[0]).args(&wait[1..]).spawn().unwrap();
            let t = Ticket { member: member.into(), processes: alive(&[child.id()]), ..ticket(n, Some(now())) };
            save(home.path(), &t).unwrap();
            child
        };
        let (mut kai, mut mira) = (start(1, "kai"), start(2, "mira"));
        end_of(home.path(), "1", "kai");
        assert!(!kai.wait().unwrap().success());
        assert!(mira.try_wait().unwrap().is_none());
        let left = show(home.path()).unwrap();
        assert!(left.contains("mira") && !left.contains("kai"), "{left}");
        // of her commands only the one her old turn had
        let builds = builds_of(home.path(), "1", "mira");
        let mut newer = start(3, "mira");
        end(home.path(), &builds);
        mira.wait().unwrap();
        assert!(newer.try_wait().unwrap().is_none(), "begun since");
        end_of(home.path(), "1", "mira");
        newer.wait().unwrap();
    }
}
