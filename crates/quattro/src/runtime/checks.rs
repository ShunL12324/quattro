//! A small process that runs one check of a wake-up (crate::wakeups), so that the check outlives the
//! daemon: `quattro check-host DIR RUN CWD -- PROGRAM ARGS…`, started from `<home>/cli` (a file no
//! update has to replace while it runs, see crate::daemon::cli_copy). A check may run for days; a
//! restart or an update of Quattro neither ends it nor loses what it said.
//!
//! The host and the daemon share only a folder, `<home>/watch/<wake-up>/`. A newer daemon meets hosts
//! of older versions: what is here stays as it is, and each side leaves out what it does not know.
//!
//! ```text
//! lock        held by the host for as long as it lives: free, it is gone, whatever ended it
//! state.json  written when the check starts and when it has ended (State)
//! now.json    while it runs: when it was last seen, and the end of its output (Now)
//! reports/    N.jsonl: the lines it printed that begin with `wake:`, the first of the file is number N
//! stop        written by the daemon: end the check and everything it started
//! ```
//!
//! On Windows the host is in a job of its own that ends with it, so nothing a check started is left
//! when the host has gone. On unix the check leads a process group; where its host was killed, whoever
//! looks after the folder next ends the check.

use std::fs::{File, TryLockError};
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::process::{ExitStatus, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use anyhow::{Context, Result, bail};
use chrono::{DateTime, Local};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};
use tokio::io::{AsyncRead, AsyncReadExt};

use crate::daemon::lock::lock;

/// Lines of a check's output kept, and the bytes they are cut from.
const TAIL_LINES: usize = 20;
const TAIL_BYTES: usize = 8 * 1024;
/// A line is read up to this length; of a longer report the rest is left out.
const LONGEST: usize = 64 * 1024;
/// A report file is followed by a new one from this size on.
const REPORTS_BYTES: usize = 64 * 1024;
/// What a line that is reported at once begins with.
const REPORT: &[u8] = b"wake:";
/// How often the host looks after its folder, and how old `now.json` gets at most.
const LOOK_EVERY: Duration = Duration::from_secs(1);
const SEEN_EVERY: Duration = Duration::from_secs(10);
/// The output of a check that has ended is waited for this long: a program it left may hold it open.
const LAST_WORDS: Duration = Duration::from_secs(2);
/// A check that was ended from outside is told only after this: where the computer is going down, the
/// host ends too in that time, and the check was cut off.
const GOING_DOWN: Duration = Duration::from_secs(5);
/// How long a host waits for the one before it to leave, and the daemon for a host to end.
const LEAVE: Duration = Duration::from_secs(10);
/// How long a host may take to start (antivirus software scans a new binary).
const START: Duration = Duration::from_secs(30);

/// A line `wake: TEXT` that the check printed.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Report {
    /// Counts from 1 in each run.
    pub n: i64,
    pub text: String,
}

/// What there is of a wake-up's check. Times are RFC 3339, local.
#[derive(Clone, Debug, PartialEq)]
pub enum Look {
    None,
    Running {
        run: i64,
        since: String,
        last_seen: String,
        out: String,
        reports: Vec<Report>,
    },
    Ended {
        run: i64,
        since: String,
        at: String,
        /// Ended by a signal: 128 and the signal.
        code: Option<i32>,
        out: String,
        /// A hash of all it wrote to stdout but its reports.
        mark: String,
        stderr: bool,
        reports: Vec<Report>,
    },
    /// Its host is gone and did not say how it ended: the computer went down, or somebody ended it.
    CutOff {
        run: i64,
        since: String,
        last_seen: String,
        out: String,
        reports: Vec<Report>,
    },
    CannotStart {
        run: i64,
        at: String,
        why: String,
    },
}

/// A process: its pid, and when it started (seconds), so that another one with the same pid is not taken for it.
type Process = (u32, u64);

#[derive(Serialize, Deserialize, Default)]
#[serde(default)]
struct State {
    v: u32,
    run: i64,
    since: String,
    host: Option<Process>,
    check: Option<Process>,
    end: Option<End>,
}

#[derive(Serialize, Deserialize, Default)]
#[serde(default)]
struct End {
    at: String,
    code: Option<i32>,
    out: String,
    mark: String,
    stderr: bool,
    /// Why it could not start.
    why: Option<String>,
}

#[derive(Serialize, Deserialize, Default)]
#[serde(default)]
struct Now {
    run: i64,
    seen: String,
    out: String,
}

fn now() -> String {
    Local::now().to_rfc3339()
}

fn all(home: &Path) -> PathBuf {
    home.join("watch")
}

fn folder(home: &Path, id: i64) -> PathBuf {
    all(home).join(id.to_string())
}

/// Written next to the file and renamed in place.
fn save(dir: &Path, name: &str, what: &impl Serialize, to_disk: bool) -> Result<()> {
    let partial = dir.join(format!("{name}.partial"));
    let mut file = File::create(&partial)?;
    file.write_all(&serde_json::to_vec(what)?)?;
    if to_disk {
        file.sync_all()?;
    }
    drop(file);
    Ok(std::fs::rename(partial, dir.join(name))?)
}

/// `None`: not there, or not whole (the power was cut).
fn read<T: for<'a> Deserialize<'a>>(dir: &Path, name: &str) -> Option<T> {
    for _ in 0..5 {
        match std::fs::read(dir.join(name)) {
            Ok(bytes) => return serde_json::from_slice(&bytes).ok(),
            Err(e) if e.kind() == ErrorKind::NotFound => return None,
            // (Windows, while it is being replaced)
            Err(_) => std::thread::sleep(Duration::from_millis(10)),
        }
    }
    None
}

/// Whether a host lives. Where that cannot be told, it does: nothing is started or reported for it.
fn hosted(dir: &Path) -> bool {
    match File::open(dir.join("lock")) {
        Ok(f) => f.try_lock_shared().is_err(),
        Err(e) => e.kind() != ErrorKind::NotFound,
    }
}

// ---------------------------------------------------------------- the daemon's side

/// The wake-ups that have a folder.
pub fn ids(home: &Path) -> Vec<i64> {
    let names = std::fs::read_dir(all(home)).into_iter().flatten().flatten().map(|e| e.file_name());
    names.filter_map(|n| n.to_str()?.parse().ok()).collect()
}

/// Starts a check in a host of its own, in place of what the wake-up's last run left; one that still
/// runs is kept. An error: the host did not start. That the check could not is said by [`look`].
pub async fn start(home: &Path, id: i64, run: i64, cmd: &[String], cwd: &str) -> Result<()> {
    let dir = folder(home, id);
    std::fs::create_dir_all(&dir)?;
    let runs = |dir: &Path| hosted(dir) && read::<State>(dir, "state.json").is_some_and(|s| s.end.is_none());
    if runs(&dir) {
        return Ok(());
    }
    File::options().create(true).append(true).open(dir.join("lock"))?;
    match std::fs::remove_file(dir.join("stop")) {
        Err(e) if e.kind() != ErrorKind::NotFound => return Err(e.into()),
        _ => {}
    }
    let mut host = host_command(home, &dir, run, cmd, cwd)?;
    // (the host stands in no folder that somebody may want to remove)
    host.env("PATH", &*super::user_path::get().await).current_dir(home);
    host.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    // a daemon that a member of this same Quattro started: the check is the wake-up's, not a leftover
    if std::env::var(super::leftovers::ENV).is_ok_and(|o| o == super::leftovers::owner(home)) {
        for tag in ["QUATTRO_GROUP", "QUATTRO_MEMBER", super::leftovers::ENV] {
            host.env_remove(tag);
        }
    }
    let mut child = crate::daemon::start::outliving(&mut host)?;
    let begun = async {
        loop {
            let ended = child.try_wait()?;
            if read::<State>(&dir, "state.json").is_some_and(|s| s.run == run) {
                return Ok(());
            }
            if let Some(status) = ended {
                // (another one was faster)
                if runs(&dir) {
                    return Ok(());
                }
                bail!("the host of the check ended ({status})");
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    };
    tokio::time::timeout(START, begun).await.context("the host of the check did not start")?
}

#[cfg(not(test))]
fn host_command(home: &Path, dir: &Path, run: i64, cmd: &[String], cwd: &str) -> Result<tokio::process::Command> {
    let mut host = crate::daemon::start::program(crate::daemon::cli_copy::path(home)?);
    host.arg("check-host").arg(dir).arg(run.to_string()).arg(cwd).arg("--").args(cmd);
    Ok(host)
}

/// In a test, the test program itself is the host ([`tests::as_host`]).
#[cfg(test)]
fn host_command(_: &Path, dir: &Path, run: i64, cmd: &[String], cwd: &str) -> Result<tokio::process::Command> {
    let mut host = crate::daemon::start::program(std::env::current_exe()?);
    host.args(["runtime::checks::tests::as_host", "--exact"]);
    host.env(tests::HOST, serde_json::to_string(&(dir, run, cwd, cmd))?);
    Ok(host)
}

/// What there is of the check, and its reports after number `after` of that run. Report files that
/// lie before `after` are removed.
pub fn look(home: &Path, id: i64, after: i64) -> Look {
    let dir = folder(home, id);
    // before the rest is read: what a host that is gone has written is all there will be
    let lives = hosted(&dir);
    let Some(s) = read::<State>(&dir, "state.json") else { return Look::None };
    let State { run, since, .. } = s;
    let reports = reports(&dir.join("reports"), after);
    if let Some(e) = s.end {
        return match e.why {
            Some(why) => Look::CannotStart { run, at: e.at, why },
            None => {
                Look::Ended { run, since, at: e.at, code: e.code, out: e.out, mark: e.mark, stderr: e.stderr, reports }
            }
        };
    }
    let (last_seen, out) = match read::<Now>(&dir, "now.json").filter(|n| n.run == run) {
        Some(n) => (n.seen, n.out),
        None => (written(&dir.join("now.json")).filter(|t| *t > since).unwrap_or_else(|| since.clone()), String::new()),
    };
    if lives {
        Look::Running { run, since, last_seen, out, reports }
    } else {
        Look::CutOff { run, since, last_seen, out, reports }
    }
}

fn written(file: &Path) -> Option<String> {
    let at = file.metadata().and_then(|m| m.modified()).ok()?;
    Some(DateTime::<Local>::from(at).to_rfc3339())
}

/// The report files, by the number of their first report.
fn report_files(dir: &Path) -> Vec<(i64, PathBuf)> {
    let files = std::fs::read_dir(dir).into_iter().flatten().flatten().map(|e| e.path());
    let mut files: Vec<_> = files.filter_map(|f| Some((f.file_stem()?.to_str()?.parse().ok()?, f))).collect();
    files.sort();
    files
}

fn reports(dir: &Path, after: i64) -> Vec<Report> {
    let files = report_files(dir);
    let mut found = vec![];
    for (i, (_, file)) in files.iter().enumerate() {
        if files.get(i + 1).is_some_and(|(next, _)| *next <= after + 1) {
            let _ = std::fs::remove_file(file);
            continue;
        }
        let text = std::fs::read_to_string(file).unwrap_or_default();
        // (a line not yet whole is read the next time)
        let lines = text.lines().filter_map(|l| serde_json::from_str::<Report>(l).ok());
        found.extend(lines.filter(|r| r.n > after));
    }
    found
}

/// Ends the check with everything it started, when it runs, and removes the folder.
pub async fn stop(home: &Path, id: i64) {
    let dir = folder(home, id);
    if !dir.is_dir() {
        return;
    }
    let _ = File::create(dir.join("stop"));
    if !gone(&dir).await
        && let Some(host) = read::<State>(&dir, "state.json").and_then(|s| s.host)
    {
        if let Some((sys, pid)) = find(host)
            && let Some(p) = sys.process(pid)
        {
            p.kill();
        }
        gone(&dir).await;
    }
    end_orphan(&dir);
    for _ in 0..20 {
        match std::fs::remove_dir_all(&dir) {
            Err(e) if e.kind() != ErrorKind::NotFound => tokio::time::sleep(Duration::from_millis(100)).await,
            _ => return,
        }
    }
    eprintln!("quattro: {} could not be removed", dir.display());
}

/// Waits for the host to leave; whether it has.
async fn gone(dir: &Path) -> bool {
    let from = Instant::now();
    while hosted(dir) {
        if from.elapsed() > LEAVE {
            return false;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    true
}

// ---------------------------------------------------------------- processes

/// The process, when it still runs.
fn find((pid, start): Process) -> Option<(System, Pid)> {
    let pid = Pid::from_u32(pid);
    let mut sys = System::new();
    sys.refresh_processes_specifics(ProcessesToUpdate::Some(&[pid]), true, ProcessRefreshKind::nothing());
    (sys.process(pid)?.start_time() == start).then_some((sys, pid))
}

fn process(pid: u32) -> Option<Process> {
    let mut sys = System::new();
    let p = Pid::from_u32(pid);
    sys.refresh_processes_specifics(ProcessesToUpdate::Some(&[p]), true, ProcessRefreshKind::nothing());
    Some((pid, sys.process(p)?.start_time()))
}

/// Ends the check of a host that was killed.
fn end_orphan(dir: &Path) {
    if let Some(check) = read::<State>(dir, "state.json").and_then(|s| s.check).filter(|c| find(*c).is_some()) {
        end(dir, check);
    }
}

/// Ends the check and everything it started, also what has left its process group.
fn end(dir: &Path, check: Process) {
    super::leftovers::end_trees(&super::leftovers::processes(dir), &[check]);
    #[cfg(unix)]
    if let Ok(group) = libc::pid_t::try_from(check.0) {
        // SAFETY: `killpg` takes two numbers and touches no memory of ours. The group is the check's:
        // it was made for it, and its number is not given out again while anything is in it.
        #[expect(unsafe_code, reason = "a process group is ended through killpg")]
        unsafe {
            libc::killpg(group, libc::SIGKILL);
        }
    }
}

// ---------------------------------------------------------------- the host

/// `quattro check-host`: runs the check and writes down what comes of it.
pub async fn host(dir: &Path, run: i64, cwd: &Path, cmd: &[String]) -> Result<()> {
    let Some(_lock) = take(dir).await? else { return Ok(()) };
    end_orphan(dir);
    let reports = dir.join("reports");
    match std::fs::remove_dir_all(&reports) {
        Err(e) if e.kind() != ErrorKind::NotFound => return Err(e.into()),
        _ => std::fs::create_dir(&reports)?,
    }
    let mut state = State { v: 1, run, since: now(), host: process(std::process::id()), ..Default::default() };
    // (before the folder is looked at: one on a network drive that is gone takes its time)
    save(dir, "state.json", &state, true)?;
    #[cfg(windows)]
    let job = own_job();
    let mut child = match begin(cwd, cmd) {
        Ok(c) => c,
        Err(e) => {
            state.end = Some(End { at: now(), why: Some(format!("{e:#}")), ..Default::default() });
            return finish(dir, &state).await;
        }
    };
    state.check = child.id().and_then(process);
    save(dir, "state.json", &state, true)?;
    let output = Arc::new(Mutex::new(Output::new(reports)));
    let out = tokio::spawn(listen(child.stdout.take(), false, output.clone()));
    let err = tokio::spawn(listen(child.stderr.take(), true, output.clone()));

    let status = tokio::select! {
        status = child.wait() => status?,
        () = follow(dir, run, &output) => {
            #[cfg(windows)]
            if job.is_none() && let Some(pid) = child.id() {
                crate::wakeups::kill_tree(pid).await;
            }
            #[cfg(unix)]
            if let Some(check) = state.check {
                end(dir, check);
            }
            // (Windows: the rest ends with the job, when this process does)
            let _ = child.kill().await;
            return Ok(());
        }
    };
    let at = now();
    let readers = [out.abort_handle(), err.abort_handle()];
    let _ = tokio::time::timeout(LAST_WORDS, async { tokio::join!(out, err) }).await;
    readers.iter().for_each(tokio::task::AbortHandle::abort);
    let (code, from_outside) = code(status);
    if from_outside {
        tokio::time::sleep(GOING_DOWN).await;
    }
    lock(&output).close();
    while !lock(&output).write_reports() && !told_to_stop(dir) {
        tokio::time::sleep(LOOK_EVERY).await;
    }
    state.end = Some({
        let o = lock(&output);
        End { at, code, out: o.tail(), mark: o.mark(), stderr: o.stderr, why: None }
    });
    finish(dir, &state).await
}

/// The folder's lock, once a host before has left; `None`: another one has it, or the folder is gone.
async fn take(dir: &Path) -> Result<Option<File>> {
    let from = Instant::now();
    while from.elapsed() < LEAVE {
        let file = match File::options().read(true).append(true).open(dir.join("lock")) {
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
            file => file?,
        };
        match file.try_lock() {
            Ok(()) => return Ok((!told_to_stop(dir)).then_some(file)),
            Err(TryLockError::WouldBlock) => tokio::time::sleep(Duration::from_millis(20)).await,
            Err(TryLockError::Error(e)) => return Err(e.into()),
        }
    }
    Ok(None)
}

/// The daemon wants it ended, or has removed the folder.
fn told_to_stop(dir: &Path) -> bool {
    dir.join("stop").exists() || matches!(dir.try_exists(), Ok(false))
}

/// Writes the end down, also when the disk is full at first.
async fn finish(dir: &Path, state: &State) -> Result<()> {
    while let Err(e) = save(dir, "state.json", state, true) {
        if told_to_stop(dir) {
            return Err(e);
        }
        tokio::time::sleep(LOOK_EVERY).await;
    }
    Ok(())
}

/// A job this process is in, and with it all it starts: ended when this process ends.
#[cfg(windows)]
fn own_job() -> Option<win32job::Job> {
    let mut info = win32job::ExtendedLimitInfo::new();
    info.limit_kill_on_job_close();
    let job = win32job::Job::create_with_limit_info(&info).ok()?;
    job.assign_current_process().ok()?;
    Some(job)
}

fn begin(cwd: &Path, cmd: &[String]) -> Result<tokio::process::Child> {
    let (program, args) = cmd.split_first().context("no command")?;
    if !cwd.is_dir() {
        bail!("its folder {} is gone", cwd.display());
    }
    let path = std::env::var_os("PATH").unwrap_or_default();
    let mut c = crate::daemon::start::program(crate::wakeups::program_for(program, &path));
    c.args(args).current_dir(cwd).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(unix)]
    c.process_group(0); // its children can be ended with it
    c.spawn().with_context(|| program.clone())
}

/// Writes down that the check runs, and what it says, until it is to be stopped.
async fn follow(dir: &Path, run: i64, output: &Mutex<Output>) {
    let mut written: Option<Instant> = None;
    while !told_to_stop(dir) {
        let out = {
            let mut o = lock(output);
            o.write_reports();
            let due = o.changed || written.is_none_or(|w| w.elapsed() >= SEEN_EVERY);
            due.then(|| o.tail())
        };
        // (one that cannot be written now is written the next time)
        if let Some(out) = out
            && save(dir, "now.json", &Now { run, seen: now(), out }, false).is_ok()
        {
            lock(output).changed = false;
            written = Some(Instant::now());
        }
        tokio::time::sleep(LOOK_EVERY).await;
    }
}

async fn listen(from: Option<impl AsyncRead + Unpin>, stderr: bool, output: Arc<Mutex<Output>>) {
    let Some(mut from) = from else { return };
    let mut buf = vec![0u8; 8192];
    while let Ok(n) = from.read(&mut buf).await {
        if n == 0 {
            break;
        }
        lock(&output).take(stderr, &buf[..n]);
    }
}

/// Its exit code, and whether something else ended it.
fn code(status: ExitStatus) -> (Option<i32>, bool) {
    #[cfg(unix)]
    {
        use std::os::unix::process::ExitStatusExt;
        let code = status.code().or_else(|| status.signal().map(|s| 128 + s));
        (code, code.is_none_or(|c| c > 128))
    }
    #[cfg(windows)]
    {
        // STATUS_CONTROL_C_EXIT, DBG_TERMINATE_PROCESS: how console programs end with the session
        let outside = |c: i32| matches!(c.cast_unsigned(), 0xC000_013A | 0x4001_0004);
        (status.code(), status.code().is_none_or(outside))
    }
}

// ---------------------------------------------------------------- what the check says

#[derive(Default)]
struct Line {
    bytes: Vec<u8>,
    /// Its beginning was longer than is kept, and has been passed on.
    cut: bool,
}

impl Line {
    fn is_report(&self) -> bool {
        !self.cut && self.bytes.starts_with(REPORT)
    }
}

struct Output {
    /// The end of what both streams said, in whole lines.
    kept: Vec<u8>,
    /// The line each stream is at: stdout, stderr.
    lines: [Line; 2],
    hash: Sha256,
    /// It wrote to stderr.
    stderr: bool,
    changed: bool,
    /// Reports not written yet, the last one's number, and the file the next goes to with its size.
    reports: Vec<Report>,
    last: i64,
    dir: PathBuf,
    file: Option<(File, usize)>,
}

impl Output {
    fn new(dir: PathBuf) -> Self {
        Self {
            kept: vec![],
            lines: Default::default(),
            hash: Sha256::new(),
            stderr: false,
            changed: true,
            reports: vec![],
            last: 0,
            dir,
            file: None,
        }
    }

    fn take(&mut self, stderr: bool, bytes: &[u8]) {
        self.changed = true;
        self.stderr |= stderr && !bytes.trim_ascii().is_empty();
        for piece in bytes.split_inclusive(|b| *b == b'\n') {
            self.lines[usize::from(stderr)].bytes.extend_from_slice(piece);
            self.pass_on(stderr, piece.ends_with(b"\n"));
        }
    }

    /// Puts the line a stream is at where it belongs: once it is whole, or too long to be held.
    fn pass_on(&mut self, stderr: bool, whole: bool) {
        let line = &mut self.lines[usize::from(stderr)];
        if !stderr && line.is_report() {
            line.bytes.truncate(LONGEST);
            if whole {
                let line = std::mem::take(line);
                let text = super::console::text(&line.bytes[REPORT.len()..]).trim().to_string();
                self.last += 1;
                self.reports.push(Report { n: self.last, text });
            }
            return;
        }
        if !whole && line.bytes.len() <= LONGEST {
            return;
        }
        let line = std::mem::replace(line, Line { bytes: vec![], cut: !whole });
        if !stderr {
            self.hash.update(&line.bytes);
        }
        self.kept.extend_from_slice(&line.bytes);
        let over = self.kept.len().saturating_sub(TAIL_BYTES);
        self.kept.drain(..over);
    }

    /// Nothing more comes: a last line without its end is whole.
    fn close(&mut self) {
        self.pass_on(false, true);
        self.pass_on(true, true);
    }

    fn tail(&self) -> String {
        let mut bytes = self.kept.clone();
        for (i, line) in self.lines.iter().enumerate() {
            if i == 1 || !line.is_report() {
                bytes.extend_from_slice(&line.bytes);
            }
        }
        let bytes = &bytes[bytes.len().saturating_sub(TAIL_BYTES)..];
        let text = super::console::text(bytes);
        let lines: Vec<&str> = text.lines().collect();
        lines[lines.len().saturating_sub(TAIL_LINES)..].join("\n").trim().to_string()
    }

    fn mark(&self) -> String {
        crate::text::hex(&self.hash.clone().finalize())
    }

    /// Whether all are written; what is not stays for the next time.
    fn write_reports(&mut self) -> bool {
        while let Some(r) = self.reports.first() {
            let Ok(json) = serde_json::to_string(r) else { return false };
            if self.file.as_ref().is_none_or(|(_, size)| *size >= REPORTS_BYTES) {
                let file = self.dir.join(format!("{}.jsonl", r.n));
                let Ok(file) = File::options().create(true).append(true).open(file) else { return false };
                self.file = Some((file, 0));
            }
            // (the line break first: one that was cut short does not spoil the next)
            let line = format!("\n{json}");
            let Some((file, size)) = &mut self.file else { return false };
            if file.write_all(line.as_bytes()).is_err() {
                return false;
            }
            *size += line.len();
            self.reports.remove(0);
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    pub const HOST: &str = "QUATTRO_TEST_HOST";
    const DAEMON: &str = "QUATTRO_TEST_DAEMON";

    #[test]
    fn as_host() {
        let Ok(args) = std::env::var(HOST) else { return };
        let (dir, run, cwd, cmd): (PathBuf, i64, PathBuf, Vec<String>) = serde_json::from_str(&args).unwrap();
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        rt.block_on(host(&dir, run, &cwd, &cmd)).unwrap();
        std::process::exit(0);
    }

    /// Starts a check and ends, as a daemon that is replaced does.
    #[test]
    fn as_daemon() {
        let Ok(args) = std::env::var(DAEMON) else { return };
        let (home, script): (PathBuf, String) = serde_json::from_str(&args).unwrap();
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        rt.block_on(bash(&home, 1, &script));
        std::process::exit(0);
    }

    async fn bash(home: &Path, run: i64, script: &str) {
        let cmd = ["bash", "-c", script].map(String::from);
        start(home, 7, run, &cmd, home.to_str().unwrap()).await.unwrap();
    }

    async fn until(home: &Path, what: impl Fn(&Look) -> bool) -> Look {
        let from = Instant::now();
        loop {
            let l = look(home, 7, 0);
            if what(&l) {
                return l;
            }
            assert!(from.elapsed() < Duration::from_secs(40), "{l:?}");
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }

    fn texts(reports: &[Report]) -> Vec<(i64, &str)> {
        reports.iter().map(|r| (r.n, r.text.as_str())).collect()
    }

    #[tokio::test]
    async fn a_check_goes_on_when_the_daemon_ends() {
        let home = tempfile::tempdir().unwrap();
        let home = home.path();
        let script =
            "echo one; echo 'wake: first'; until [ -e go ]; do sleep 0.1; done; echo two; echo 'wake: second'; exit 3";
        let mut daemon = crate::daemon::start::program(std::env::current_exe().unwrap());
        daemon.args(["runtime::checks::tests::as_daemon", "--exact"]);
        daemon.env(DAEMON, serde_json::to_string(&(home, script)).unwrap());
        daemon.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
        assert!(daemon.status().await.unwrap().success());

        // what it prints is there while it runs (reports and output are written one after the other)
        let l =
            until(home, |l| matches!(l, Look::Running { out, reports, .. } if !out.is_empty() && !reports.is_empty()))
                .await;
        let Look::Running { run: 1, out, reports, .. } = l else { panic!("{l:?}") };
        assert_eq!((out.as_str(), texts(&reports)), ("one", vec![(1, "first")]));
        assert_eq!(ids(home), [7]);
        // one that runs is kept
        bash(home, 2, "echo another").await;
        assert!(matches!(look(home, 7, 0), Look::Running { run: 1, .. }));

        std::fs::write(home.join("go"), "").unwrap();
        let l = until(home, |l| matches!(l, Look::Ended { .. })).await;
        let Look::Ended { run: 1, code, out, stderr, reports, mark, .. } = l else { panic!("{l:?}") };
        assert_eq!((code, out.as_str(), stderr), (Some(3), "one\ntwo", false));
        assert_eq!(texts(&reports), [(1, "first"), (2, "second")]);
        let Look::Ended { reports, .. } = look(home, 7, 1) else { panic!() };
        assert_eq!(texts(&reports), [(2, "second")]);

        // the next run takes its place; the same output has the same mark
        bash(home, 3, "echo one; echo two").await;
        let l = until(home, |l| matches!(l, Look::Ended { run: 3, .. })).await;
        let Look::Ended { mark: again, reports, .. } = l else { panic!() };
        assert_eq!((again, reports), (mark, vec![]));
        stop(home, 7).await;
        assert_eq!((look(home, 7, 0), ids(home)), (Look::None, vec![]));
    }

    /// A check with a child, and the child's process.
    async fn with_child(home: &Path, run: i64) -> Process {
        let _ = std::fs::remove_file(home.join("pid"));
        // ($! is MSYS's own number on Windows: the child says its real one)
        let child = if cfg!(windows) {
            "powershell -NoProfile -Command '[IO.File]::WriteAllText(\"pid\", \"$PID;\"); Start-Sleep 300' & wait"
        } else {
            "sleep 300 & echo \"$!;\" > pid; wait"
        };
        bash(home, run, child).await;
        let from = Instant::now();
        loop {
            let text = std::fs::read_to_string(home.join("pid")).unwrap_or_default();
            if let Some((pid, _)) = text.split_once(';') {
                return process(pid.parse().unwrap()).unwrap();
            }
            assert!(from.elapsed() < Duration::from_secs(40));
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }

    async fn ended(p: Process) {
        let from = Instant::now();
        while find(p).is_some() {
            assert!(from.elapsed() < Duration::from_secs(10), "still runs");
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }

    #[tokio::test]
    async fn stopping_ends_what_the_check_started() {
        let home = tempfile::tempdir().unwrap();
        let child = with_child(home.path(), 1).await;
        stop(home.path(), 7).await;
        ended(child).await;
        assert_eq!(look(home.path(), 7, 0), Look::None);
    }

    #[tokio::test]
    async fn a_check_whose_host_is_gone_was_cut_off() {
        let home = tempfile::tempdir().unwrap();
        let home = home.path();
        let child = with_child(home, 1).await;
        until(home, |l| matches!(l, Look::Running { last_seen, since, .. } if last_seen > since)).await;
        let host = read::<State>(&folder(home, 7), "state.json").unwrap().host.unwrap();
        let (sys, pid) = find(host).unwrap();
        assert!(sys.process(pid).unwrap().kill());
        let l = until(home, |l| matches!(l, Look::CutOff { .. })).await;
        let Look::CutOff { run: 1, since, last_seen, .. } = l else { panic!("{l:?}") };
        assert!(last_seen > since);
        // the next one ends what a killed host could not
        bash(home, 2, "true").await;
        ended(child).await;
        until(home, |l| matches!(l, Look::Ended { run: 2, code: Some(0), .. })).await;
        stop(home, 7).await;
    }

    #[tokio::test]
    async fn a_check_that_cannot_start_says_why() {
        let home = tempfile::tempdir().unwrap();
        let home = home.path();
        start(home, 7, 1, &["no-such-program".into()], home.to_str().unwrap()).await.unwrap();
        let l = until(home, |l| matches!(l, Look::CannotStart { .. })).await;
        assert!(matches!(l, Look::CannotStart { why, .. } if why.contains("no-such-program")));
        let gone = home.join("gone");
        start(home, 7, 2, &["bash".into()], gone.to_str().unwrap()).await.unwrap();
        let l = until(home, |l| matches!(l, Look::CannotStart { run: 2, .. })).await;
        assert!(matches!(l, Look::CannotStart { why, .. } if why.contains("is gone")));
        stop(home, 7).await;
    }

    #[test]
    fn only_the_end_of_the_output_is_kept() {
        let dir = tempfile::tempdir().unwrap();
        let mut o = Output::new(dir.path().into());
        for i in 0..10_000 {
            o.take(false, format!("line {i}\nwake: {i}\n").as_bytes());
        }
        o.take(true, &vec![b'x'; 1024 * 1024]);
        o.take(false, b"wake: no line break");
        assert!(o.kept.len() <= TAIL_BYTES && o.lines[1].bytes.len() <= LONGEST + 8192, "{}", o.lines[1].bytes.len());
        assert!(o.tail().len() <= TAIL_BYTES && !o.tail().contains("wake:") && o.stderr);
        o.close();
        assert!(o.write_reports());
        let files = report_files(dir.path()).len();
        assert!(files > 1);
        // what was told is removed, the rest stays
        let left = reports(dir.path(), 9_999);
        assert_eq!(texts(&left), [(10_000, "9999"), (10_001, "no line break")]);
        assert!(report_files(dir.path()).len() < files);
    }
}
