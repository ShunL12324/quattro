//! What members leave behind on this computer (and say they left elsewhere): processes still
//! running, registered items, files in their temp folder. Shown so they get cleared before a card
//! closes; nothing here is stopped on its own.
//!
//! A member's processes are found by the environment every tool command it runs carries
//! (`QUATTRO_GROUP`, `QUATTRO_MEMBER`, scheduler::execute): children inherit it, also ones that
//! detach, and it survives sessions that are not the daemon's children (`claude --bg`, a shared
//! Codex app-server). Another Quattro on this computer (a test daemon) may have the same project
//! number and member names, so they also carry whose they are ([`ENV`]): the scan tags only this
//! Quattro's. What the engine itself keeps for the session (its MCP servers, its shells)
//! is not a leftover: a process counts only when a shell stands between it and the session, or
//! when whatever started it is gone (it was detached). macOS hides the environment of its own
//! programs: whose those are, [`adopt`] tells.
//!
//! Quattro's own processes never count, nor what they keep, whoever's turn started them and
//! whatever started them: the engines' sessions and the hosts they run in (`claude daemon run` and
//! its pty hosts, which one turn starts for every member's session; `codex app-server`; `agy acp`),
//! and the installed app with its webviews. Only a tool command under them (a shell between) is.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};

/// A process younger than this is a command in flight, not something left behind.
const MIN_AGE_SECS: u64 = 5;
/// A command line is shown up to this many characters.
const MAX_CMD: usize = 200;

/// Which Quattro a member's processes belong to: its home. A variable of its own, because a member
/// sets `QUATTRO_HOME` to another folder for its tests, and what runs then is still the member's.
pub const ENV: &str = "QUATTRO_OWNER";

/// The value of [`ENV`] for a home: the same however the path is written.
pub fn owner(home: &Path) -> String {
    let full = home.canonicalize().or_else(|_| std::path::absolute(home)).unwrap_or_else(|_| home.to_path_buf());
    full.to_string_lossy().into_owned()
}

/// Whose an environment is: `(group id, member)` of the Quattro `ours` ([`owner`]). Sessions from
/// before [`ENV`] outlive an update: of theirs, `QUATTRO_HOME` says it. Where neither is set nobody
/// knows, and it is not ours: what counts as ours may be ended.
fn tag_of<'a>(env: impl Iterator<Item = std::borrow::Cow<'a, str>>, ours: &str) -> Option<(i64, String)> {
    let (mut group, mut member, mut whose, mut home) = (None, None, None, None);
    for e in env {
        match e.split_once('=') {
            Some(("QUATTRO_GROUP", v)) => group = v.parse::<i64>().ok(),
            Some(("QUATTRO_MEMBER", v)) => member = Some(v.to_string()),
            Some((ENV, v)) => whose = Some(v.to_string()),
            Some(("QUATTRO_HOME", v)) => home = Some(v.to_string()),
            _ => {}
        }
    }
    let tag = group.zip(member)?;
    let whose = whose.or_else(|| home.map(|h| owner(Path::new(&h))))?;
    (whose == ours).then_some(tag)
}

/// A process as the scan sees it.
#[derive(Clone, Debug)]
pub struct Proc {
    pub pid: u32,
    pub parent: Option<u32>,
    /// Seconds since the epoch.
    pub start: u64,
    /// Lowercase, without `.exe`.
    pub name: String,
    pub cmd: String,
    /// The program and its subcommand (`cargo build`): no options, no full paths ([`brief`]).
    pub brief: String,
    /// `(group id, member)` from its environment; none for another Quattro's.
    pub tag: Option<(i64, String)>,
    /// Its environment could be read. Git Bash's own programs (a forked bash, its `sleep`) keep
    /// theirs where Windows does not show it, and another user's processes show none.
    pub env_known: bool,
    /// Its process group, where the system has them: one command of a shell, or a whole tool shell.
    pub group: Option<u32>,
}

/// A running engine session that only one member's tools are started by.
#[derive(Clone, Debug)]
pub struct Session {
    pub pid: u32,
    pub start: u64,
    /// `(group id, member)`
    pub tag: (i64, String),
}

/// A process a member left running.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Found {
    pub pid: u32,
    pub member: String,
    pub name: String,
    pub cmd: String,
    /// The program and its subcommand ([`brief`]).
    #[serde(default)]
    pub brief: String,
    /// Seconds since the epoch.
    pub start: u64,
    /// Why it stays, when someone marked it "keep".
    pub keep: Option<String>,
}

/// Something a member registered (it cannot be seen from here), or a process marked "keep".
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Item {
    pub id: i64,
    pub member: String,
    pub what: String,
    /// Where it is (a computer, a folder).
    #[serde(rename = "where")]
    pub place: String,
    /// How to remove it.
    pub undo: String,
    pub card: Option<i64>,
    pub keep: Option<String>,
    pub created_at: String,
}

/// A member's temp folder (TEMP/TMP/TMPDIR of its tools), when not empty.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Temp {
    pub path: String,
    pub files: u64,
    pub bytes: u64,
}

/// Everything one member has left.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct Leftovers {
    pub member: String,
    pub processes: Vec<Found>,
    pub items: Vec<Item>,
    pub temp: Option<Temp>,
}

impl Leftovers {
    /// What is neither kept nor a temp file: what the card-done warning names.
    pub fn open(&self) -> Vec<String> {
        let procs = self.processes.iter().filter(|p| p.keep.is_none()).map(describe_proc);
        let items = self.items.iter().filter(|i| i.keep.is_none()).map(describe_item);
        procs.chain(items).collect()
    }
}

fn base_name(name: &str) -> String {
    let n = name.to_lowercase();
    n.strip_suffix(".exe").unwrap_or(&n).to_string()
}

fn is_shell(name: &str) -> bool {
    matches!(name, "bash" | "sh" | "zsh" | "dash" | "fish" | "pwsh" | "powershell" | "cmd")
}

/// A process in a few words, safe to show: its program and the words before the first option, each
/// path cut to its last part (`cargo build`, `node vite.js`, `pnpm tauri build`), three at most.
/// Options and their values are left out: a token passed on the command line stays there.
pub fn brief(name: &str, args: &[String]) -> String {
    let mut words = vec![name.to_string()];
    for a in args.iter().take(3) {
        // an option (`--release`, `-c`, Windows' `/c`), or a value given with one
        if a.starts_with('-') || (a.starts_with('/') && a.len() <= 3) || a.contains('=') || a.is_empty() {
            break;
        }
        let last = a.trim_end_matches(['/', '\\']).rsplit(['/', '\\']).next().unwrap_or(a);
        words.push(last.chars().take(40).collect());
    }
    words.join(" ")
}

/// `name (pid 1234, running 40 min)`: no command line (it may carry secrets, and this goes to the chat).
pub fn describe_proc(p: &Found) -> String {
    let now = crate::model::unix_now();
    let mins = now.saturating_sub(p.start) / 60;
    let age = if mins >= 120 { format!("{} h", mins / 60) } else { format!("{mins} min") };
    format!("{} (pid {}, running {age})", p.name, p.pid)
}

pub fn describe_item(i: &Item) -> String {
    let place = if i.place.is_empty() { String::new() } else { format!(" on {}", i.place) };
    let undo = if i.undo.is_empty() { String::new() } else { format!(" (undo: {})", i.undo) };
    format!("{}{place}{undo}", i.what)
}

/// Every process, those of the members of the Quattro in `home` with their tag. Reads each process's environment (same user only; others have none).
pub fn processes(home: &Path) -> Vec<Proc> {
    let ours = owner(home);
    let mut sys = System::new();
    sys.refresh_processes_specifics(
        ProcessesToUpdate::All,
        true,
        ProcessRefreshKind::nothing().with_environ(UpdateKind::Always).with_cmd(UpdateKind::Always),
    );
    sys.processes()
        .values()
        .map(|p| {
            let cmd: Vec<String> = p.cmd().iter().map(|c| c.to_string_lossy().into_owned()).collect();
            let name = base_name(&p.name().to_string_lossy());
            let brief = brief(&name, cmd.get(1..).unwrap_or_default());
            let cmd = cmd.join(" ");
            let cmd = if cmd.chars().count() > MAX_CMD {
                format!("{}…", cmd.chars().take(MAX_CMD).collect::<String>())
            } else {
                cmd
            };
            Proc {
                pid: p.pid().as_u32(),
                parent: p.parent().map(Pid::as_u32),
                start: p.start_time(),
                name,
                cmd,
                brief,
                tag: tag_of(p.environ().iter().map(|e| e.to_string_lossy()), &ours),
                env_known: !p.environ().is_empty(),
                group: process_group(p.pid().as_u32()),
            }
        })
        .collect()
}

#[cfg(unix)]
fn process_group(pid: u32) -> Option<u32> {
    let pid = libc::pid_t::try_from(pid).ok()?;
    // SAFETY: `getpgid` takes a number and touches no memory of ours; -1 for a process that is gone.
    #[expect(unsafe_code, reason = "getpgid checks the process group of an existing PID")]
    let group = unsafe { libc::getpgid(pid) };
    u32::try_from(group).ok()
}

#[cfg(not(unix))]
fn process_group(_: u32) -> Option<u32> {
    None
}

/// macOS shows nobody the environment of Apple's own programs (`sh`, `sleep`, `ssh`). They are a
/// member's when that is certain some other way: a program of the member (its session, or one with
/// its tag) started them and still runs, or they are in the process group of one whose shell has
/// ended. What is left alone, detached from everything, stays unknown, and so is never ended.
pub fn adopt(procs: &mut [Proc], sessions: &[Session]) {
    let by_pid: HashMap<u32, usize> = procs.iter().enumerate().map(|(i, p)| (p.pid, i)).collect();
    let started: Vec<_> = procs.iter().map(|p| starter_tag(p, procs, &by_pid, sessions)).collect();
    for (p, tag) in procs.iter_mut().zip(started).filter(|(_, tag)| tag.is_some()) {
        p.tag = tag;
    }
    let grouped: Vec<_> = procs.iter().map(|p| group_tag(p, procs, &by_pid)).collect();
    for (p, tag) in procs.iter_mut().zip(grouped).filter(|(_, tag)| tag.is_some()) {
        p.tag = tag;
    }
}

fn is_unknown(p: &Proc) -> bool {
    p.tag.is_none() && !p.env_known && p.pid > 1
}

/// Whose the nearest program above it is that tells.
fn starter_tag(p: &Proc, procs: &[Proc], by_pid: &HashMap<u32, usize>, sessions: &[Session]) -> Option<(i64, String)> {
    let mut at = p;
    for _ in 0..64 {
        if !is_unknown(at) {
            return None;
        }
        let parent = at.parent.and_then(|pp| by_pid.get(&pp)).map(|i| &procs[*i]).filter(|a| a.start <= at.start)?;
        if let Some(s) = sessions.iter().find(|s| (s.pid, s.start) == (parent.pid, parent.start)) {
            return Some(s.tag.clone());
        }
        if parent.tag.is_some() {
            // Claude's hosts and the Codex server work for several members: theirs says who came first
            return parent.tag.clone().filter(|_| !is_own(parent) || parent.name == "agy");
        }
        at = parent;
    }
    None
}

/// Whose its process group is, when the shell that led it has ended and all in it that can be told
/// are one member's.
fn group_tag(p: &Proc, procs: &[Proc], by_pid: &HashMap<u32, usize>) -> Option<(i64, String)> {
    let group = p.group.filter(|g| is_unknown(p) && !by_pid.contains_key(g))?;
    let mut tag = None;
    for other in procs.iter().filter(|o| o.group == Some(group) && !is_unknown(o)) {
        let theirs = other.tag.as_ref().filter(|_| !is_own(other))?;
        if tag.is_some_and(|t| t != theirs) {
            return None;
        }
        tag = Some(theirs);
    }
    tag.cloned()
}

/// The processes of a group's members that are left behind (see the module docs), per member.
pub fn found(procs: &[Proc], group_id: i64, now: u64) -> HashMap<String, Vec<Found>> {
    found_older(procs, group_id, now.saturating_sub(MIN_AGE_SECS))
}

/// The same, of every age up to processes started at `before` (after a turn has ended, nothing is in
/// flight: a build started the moment before counts).
pub fn found_older(procs: &[Proc], group_id: i64, before: u64) -> HashMap<String, Vec<Found>> {
    let by_pid: HashMap<u32, &Proc> = procs.iter().map(|p| (p.pid, p)).collect();
    let mut out: HashMap<String, Vec<Found>> = HashMap::new();
    for p in procs {
        let Some((g, member)) = &p.tag else { continue };
        if *g != group_id
            || matches!(p.name.as_str(), "conhost" | "quattro")
            || p.start > before
            || !left_behind(p, &by_pid)
        {
            continue;
        }
        out.entry(member.clone()).or_default().push(Found {
            pid: p.pid,
            member: member.clone(),
            name: p.name.clone(),
            cmd: p.cmd.clone(),
            brief: p.brief.clone(),
            start: p.start,
            keep: None,
        });
    }
    for list in out.values_mut() {
        list.sort_by_key(|f| (f.start, f.pid));
    }
    out
}

/// The topmost of what a group's members left running, of any age, that can be ended without touching
/// what is `kept` (pid and start): not that itself, nor what it started, nor what it runs in.
pub fn to_end(procs: &[Proc], group_id: i64, kept: &[(u32, u64)]) -> HashMap<String, Vec<Found>> {
    let by_pid: HashMap<u32, &Proc> = procs.iter().map(|p| (p.pid, p)).collect();
    let above = |pid: u32| -> Vec<u32> {
        let mut up = vec![];
        let mut at = by_pid.get(&pid).copied();
        while let Some(p) = at.filter(|_| up.len() < 64) {
            at = p.parent.and_then(|pp| by_pid.get(&pp).copied()).filter(|a| a.start <= p.start);
            up.extend(at.map(|a| a.pid));
        }
        up
    };
    let kept: Vec<u32> =
        kept.iter().filter(|(p, s)| by_pid.get(p).is_some_and(|x| x.start == *s)).map(|k| k.0).collect();
    let around: Vec<u32> = kept.iter().flat_map(|p| above(*p)).collect();
    let mut found = found_older(procs, group_id, u64::MAX);
    for list in found.values_mut() {
        list.retain(|f| {
            !kept.contains(&f.pid) && !around.contains(&f.pid) && !above(f.pid).iter().any(|a| kept.contains(a))
        });
        let pids: Vec<u32> = list.iter().map(|f| f.pid).collect();
        list.retain(|f| !above(f.pid).iter().any(|a| pids.contains(a)));
    }
    found.retain(|_, list| !list.is_empty());
    found
}

/// An engine's process: a session, or a host the engine keeps for sessions (`claude daemon run`,
/// `claude --bg-pty-host`, `codex app-server`, `agy acp` and what they start themselves).
fn is_engine(p: &Proc) -> bool {
    crate::engine::Engine::parse(&p.name).is_some()
        || (p.name == "node" && ["claude", "codex"].iter().any(|e| p.cmd.contains(e)))
}

/// The installed desktop app (its webviews are its children). A copy run from elsewhere (a test
/// build a member unpacked) is not it.
fn is_installed_app(p: &Proc) -> bool {
    if p.name != "quattro-app" {
        return false;
    }
    let path = p.cmd.to_lowercase().replace('\\', "/");
    ["/appdata/local/quattro/", "/program files/quattro/", "/applications/quattro.app/"]
        .iter()
        .any(|d| path.contains(d))
}

/// Quattro's own: nothing it is or keeps is a leftover (see the module docs).
fn is_own(p: &Proc) -> bool {
    is_engine(p) || is_installed_app(p)
}

/// Up its tagged ancestors: a shell on the way means a tool command started it; whatever started
/// it gone (detached; on macOS adopted by launchd) means nobody else will end it; reaching one of
/// Quattro's own processes, or an untagged one, first means it is theirs (a session's MCP servers,
/// the app's webviews).
fn left_behind(p: &Proc, by_pid: &HashMap<u32, &Proc>) -> bool {
    if is_own(p) {
        return false;
    }
    let mut child = p;
    for _ in 0..64 {
        let parent = child.parent.and_then(|pp| by_pid.get(&pp).copied());
        let Some(parent) = parent.filter(|a| a.start <= child.start && a.pid > 1) else {
            // its parent is gone (or the pid was reused since, or it is init/launchd)
            return true;
        };
        if is_shell(&parent.name) {
            return true;
        }
        // Quattro's own or an untagged process stops the walk; one whose environment cannot be
        // read (another user's, a forked Git Bash) is looked through
        if is_own(parent) || (parent.tag.is_none() && parent.env_known) {
            return false;
        }
        child = parent;
    }
    false
}

/// Ends a process and everything it started (children first). Only a process of this group's
/// members that started when it was seen: never anything else that took its pid since.
pub fn stop(procs: &[Proc], group_id: i64, pid: u32) -> anyhow::Result<usize> {
    let target = procs
        .iter()
        .find(|p| p.pid == pid && p.tag.as_ref().is_some_and(|(g, _)| *g == group_id))
        .ok_or_else(|| anyhow::anyhow!("no process {pid} of this project's members is running"))?;
    Ok(end_trees(procs, &[(target.pid, target.start)]))
}

// A ticket can survive its wrapper. Never follow a reused root into an unrelated tree.
fn process_tree(procs: &[Proc], roots: &[(u32, u64)]) -> Vec<(u32, u64)> {
    let mut tree: Vec<_> =
        procs.iter().map(|p| (p.pid, p.start)).filter(|key| key.1 != 0 && roots.contains(key)).collect();
    let mut i = 0;
    while i < tree.len() {
        let (parent, start) = tree[i];
        for p in procs.iter().filter(|p| p.parent == Some(parent) && p.start >= start) {
            if !tree.contains(&(p.pid, p.start)) {
                tree.push((p.pid, p.start));
            }
        }
        i += 1;
    }
    tree
}

/// Ends these processes and everything they started (children first); how many there were.
pub fn end_trees(procs: &[Proc], roots: &[(u32, u64)]) -> usize {
    let tree = process_tree(procs, roots);
    let mut sys = System::new();
    let pids: Vec<Pid> = tree.iter().map(|(pid, _)| Pid::from_u32(*pid)).collect();
    sys.refresh_processes_specifics(ProcessesToUpdate::Some(&pids), true, ProcessRefreshKind::nothing());
    let mut stopped = 0;
    for (pid, start) in tree.into_iter().rev() {
        if sys.process(Pid::from_u32(pid)).is_some_and(|p| p.start_time() == start && p.kill()) {
            stopped += 1;
        }
    }
    stopped
}

/// A member's temp folder (its tools' TEMP/TMP/TMPDIR).
pub fn temp_dir(home: &Path, member_id: i64) -> PathBuf {
    home.join("members").join(member_id.to_string()).join("tmp")
}

/// What is in a temp folder, when anything is.
pub fn temp(dir: &Path) -> Option<Temp> {
    fn walk(d: &Path, files: &mut u64, bytes: &mut u64) {
        for e in std::fs::read_dir(d).into_iter().flatten().flatten() {
            match e.file_type() {
                Ok(t) if t.is_dir() => walk(&e.path(), files, bytes),
                Ok(t) if t.is_file() => {
                    *files += 1;
                    *bytes += e.metadata().map(|m| m.len()).unwrap_or(0);
                }
                _ => {}
            }
        }
    }
    let (mut files, mut bytes) = (0, 0);
    walk(dir, &mut files, &mut bytes);
    (files > 0).then(|| Temp { path: dir.to_string_lossy().replace('\\', "/"), files, bytes })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(pid: u32, parent: u32, start: u64, name: &str, tag: Option<&str>) -> Proc {
        Proc {
            pid,
            parent: Some(parent),
            start,
            name: name.into(),
            cmd: format!("{name} …"),
            brief: name.into(),
            tag: tag.map(|m| (2, m.to_string())),
            env_known: true,
            group: None,
        }
    }

    /// Apple's own programs on a Mac show no environment.
    #[test]
    fn what_shows_no_environment_is_known_by_its_starter_or_its_group() {
        let hidden = |pid, parent, start, name, group| Proc {
            env_known: false,
            group: Some(group),
            ..p(pid, parent, start, name, None)
        };
        let grouped = |p: Proc, group| Proc { group: Some(group), ..p };
        let mut procs = vec![
            hidden(1, 0, 1, "launchd", 1),
            p(20, 1, 200, "claude", Some("iris")), // a host that iris came to first …
            p(21, 20, 210, "claude", None),        // … and kai's session under it
            hidden(22, 21, 220, "zsh", 22),
            hidden(23, 22, 230, "sleep", 22),
            hidden(24, 20, 240, "zsh", 24), // under the host itself: whose?
            // detached, their shell (30, 40, 50) gone
            grouped(p(31, 1, 310, "node", Some("kai")), 30),
            hidden(32, 1, 311, "sleep", 30),
            hidden(41, 1, 410, "sleep", 40),                 // alone in its group
            grouped(p(51, 1, 510, "node", Some("kai")), 50), // with a stranger in it
            grouped(p(52, 1, 511, "node", None), 50),
            hidden(53, 1, 512, "sleep", 50),
            // a terminal job that leads its group itself
            hidden(60, 1, 600, "make", 60),
            grouped(p(61, 60, 610, "node", Some("kai")), 60),
            // the boss's own
            p(70, 1, 700, "iterm2", None),
            hidden(71, 70, 710, "zsh", 71),
            hidden(72, 71, 720, "sleep", 72),
            // under a tagged program; a reused parent pid
            p(80, 1, 800, "node", Some("kai")),
            hidden(81, 80, 810, "ssh", 80),
            hidden(82, 80, 790, "ssh", 82),
        ];
        let session = |start| Session { pid: 21, start, tag: (2, "kai".into()) };
        let known = |procs: &[Proc]| -> Vec<u32> {
            procs.iter().filter(|p| !p.env_known && p.tag == Some((2, "kai".into()))).map(|p| p.pid).collect()
        };
        let mut stale = procs.clone();
        adopt(&mut stale, &[session(99)]); // the session's pid is another process now
        assert_eq!(known(&stale), [32, 81]);
        adopt(&mut procs, &[session(210)]);
        assert_eq!(known(&procs), [22, 23, 32, 81]);
        assert!(procs.iter().all(|p| p.env_known || p.tag.as_ref().is_none_or(|t| t.1 == "kai")));
        let left: Vec<u32> = found(&procs, 2, 1000)["kai"].iter().map(|f| f.pid).collect();
        assert_eq!(left, [23, 31, 32, 51, 61, 80, 81]);
    }

    /// What a pause ends: the topmost of each, with nothing of what is marked "keep".
    #[test]
    fn a_kept_process_and_all_around_it_stay() {
        let procs = vec![
            p(30, 5, 300, "claude", Some("kai")),
            p(31, 30, 310, "bash", Some("kai")),
            p(32, 31, 320, "cargo", Some("kai")),
            p(33, 32, 330, "rustc", Some("kai")),
            p(40, 2, 400, "cmd", Some("kai")),      // detached, it runs …
            p(41, 40, 410, "node", Some("kai")),    // … a server marked "keep" …
            p(42, 41, 420, "esbuild", Some("kai")), // … with a child
        ];
        let got = to_end(&procs, 2, &[(41, 410)]);
        assert_eq!(got["kai"].iter().map(|f| f.pid).collect::<Vec<_>>(), [32]);
        // (a pid that somebody else has now protects nothing)
        let got = to_end(&procs, 2, &[(41, 1)]);
        assert_eq!(got["kai"].iter().map(|f| f.pid).collect::<Vec<_>>(), [32, 40]);
    }

    #[test]
    fn only_what_tools_started_or_left_detached_counts() {
        let procs = vec![
            p(10, 1, 100, "quattro", None),             // the daemon
            p(20, 10, 200, "agy", Some("kai")),         // an engine the daemon started
            p(21, 20, 210, "mcp-server", Some("kai")),  // its MCP server …
            p(22, 21, 211, "python", Some("kai")),      // … and that server's own child
            p(30, 5, 300, "claude", Some("otto")),      // a background session (not the daemon's child)
            p(31, 30, 310, "bash", Some("otto")),       // its tool shell
            p(32, 31, 320, "node", Some("otto")),       // a dev server the shell started
            p(33, 32, 330, "esbuild", Some("otto")),    // … and its child
            p(34, 31, 997, "node", Some("otto")),       // a command just started (in flight)
            p(36, 30, 305, "mcp-server", Some("otto")), // the session's MCP server
            p(35, 31, 330, "conhost", Some("otto")),    // a console host
            p(40, 99, 400, "vite", Some("otto")),       // detached: its starter is gone
            p(41, 42, 400, "ssh", Some("otto")),        // pid 42 was reused by a later process
            p(42, 1, 500, "notepad", None),
            p(50, 1, 300, "launchd-child", Some("otto")), // adopted by launchd (macOS)
            p(60, 61, 300, "node", Some("rex")),          // a Codex tool command: shell under an untagged server
            p(61, 62, 290, "bash", Some("rex")),
            p(62, 1, 100, "codex", None),
            // Git Bash: a forked bash shows no environment; the native program it ran does
            p(70, 71, 600, "ping", Some("otto")),
            Proc { env_known: false, ..p(71, 31, 590, "bash", None) },
        ];
        let mut procs = procs;
        // another group's members are not this group's business
        procs.push(Proc { tag: Some((3, "otto".into())), ..p(80, 99, 300, "node", None) });
        let found = found(&procs, 2, 1000);
        let pids = |m: &str| found.get(m).map(|v| v.iter().map(|f| f.pid).collect::<Vec<_>>()).unwrap_or_default();
        assert_eq!(pids("kai"), Vec::<u32>::new());
        assert_eq!(pids("otto"), [50, 32, 33, 40, 41, 70]); // oldest first
        assert_eq!(pids("rex"), [60]);
    }

    #[test]
    fn the_warning_names_what_is_not_kept() {
        let now = crate::model::unix_now();
        let l = Leftovers {
            member: "otto".into(),
            processes: vec![
                Found {
                    pid: 7,
                    member: "otto".into(),
                    name: "node".into(),
                    cmd: "node --token=x".into(),
                    brief: "node".into(),
                    start: now - 2400,
                    keep: None,
                },
                Found {
                    pid: 8,
                    member: "otto".into(),
                    name: "vite".into(),
                    cmd: String::new(),
                    brief: "vite".into(),
                    start: now,
                    keep: Some("for #card-94".into()),
                },
            ],
            items: vec![Item {
                id: 1,
                member: "otto".into(),
                what: "qshot loop in iTerm".into(),
                place: "mac".into(),
                undo: "pkill -f qshot".into(),
                card: None,
                keep: None,
                created_at: String::new(),
            }],
            temp: None,
        };
        assert_eq!(l.open(), ["node (pid 7, running 40 min)", "qshot loop in iTerm on mac (undo: pkill -f qshot)"]);
    }

    #[test]
    fn a_surviving_build_does_not_own_its_wrappers_reused_pid() {
        let procs = [
            p(10, 1, 500, "stranger", None),
            p(11, 10, 510, "stranger-child", None),
            p(12, 10, 300, "cargo", Some("kai")),
            p(13, 12, 310, "rustc", Some("kai")),
        ];
        assert_eq!(process_tree(&procs, &[(10, 200), (12, 300)]), [(12, 300), (13, 310)]);
        assert!(process_tree(&procs, &[(10, 200), (14, 100)]).is_empty());
    }

    /// Quattro's own processes are nobody's leftovers, whichever member's turn started them: a
    /// member's session resumed under the `claude --bg` host another member's turn started (itself
    /// launched through WMI, a process whose environment cannot be read), the hosts, `agy acp`, the
    /// Codex app-server, the installed app and its webviews. What a tool shell under them started
    /// still is, and so is a test copy of the app.
    #[test]
    fn quattros_own_processes_are_nobodys_leftovers() {
        let cmd = |p: Proc, cmd: &str| Proc { cmd: cmd.into(), ..p };
        let procs = vec![
            Proc { env_known: false, ..p(5, 4, 50, "wmiprvse", None) },
            cmd(p(31, 5, 300, "claude", Some("iris")), "claude.exe daemon run --origin transient"),
            cmd(p(32, 31, 310, "claude", Some("iris")), "claude.exe --bg-pty-host pipe 200 50"),
            cmd(p(33, 32, 320, "claude", Some("kai")), "claude.exe --resume s.jsonl --name quattro · g · kai"),
            p(34, 33, 330, "mcp-server", Some("kai")), // the session's own MCP server
            p(35, 33, 340, "bash", Some("kai")),       // a tool shell …
            p(36, 35, 350, "node", Some("kai")),       // … and the dev server it left
            cmd(p(40, 99, 400, "agy", Some("mira")), "agy.exe acp --dangerously-skip-permissions"),
            p(41, 40, 410, "agy", Some("mira")), // what agy starts itself
            cmd(p(50, 98, 500, "codex", Some("stella")), "codex.exe app-server --listen ws://127.0.0.1:1"),
            cmd(p(60, 97, 600, "quattro-app", Some("iris")), r"C:\Users\b\AppData\Local\Quattro\quattro-app.exe"),
            p(61, 60, 610, "msedgewebview2", Some("iris")),
            cmd(p(70, 96, 700, "quattro-app", Some("tess")), r"C:\Users\b\AppData\Local\Temp\t\quattro-app.exe"),
            p(71, 70, 710, "msedgewebview2", Some("tess")),
        ];
        let found = found(&procs, 2, 1000);
        let pids = |m: &str| found.get(m).map(|v| v.iter().map(|f| f.pid).collect::<Vec<_>>()).unwrap_or_default();
        assert_eq!(pids("kai"), [36], "only the dev server");
        assert_eq!(pids("iris"), Vec::<u32>::new(), "the claude host and the installed app are Quattro's");
        assert_eq!(pids("mira"), Vec::<u32>::new());
        assert_eq!(pids("stella"), Vec::<u32>::new());
        assert_eq!(pids("tess"), [70, 71], "a test copy of the app is a leftover");
    }

    #[test]
    fn whose_a_process_is() {
        let (a, b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let ours = owner(a.path());
        let of = |more: &[(&str, &str)]| {
            let own = [("QUATTRO_GROUP", "2"), ("QUATTRO_MEMBER", "lead")];
            let env: Vec<String> = own.iter().chain(more).map(|(k, v)| format!("{k}={v}")).collect();
            tag_of(env.iter().map(|e| e.as_str().into()), &ours).is_some()
        };
        let (home_a, home_b) = (a.path().to_string_lossy(), b.path().to_string_lossy());
        assert!(of(&[(ENV, &ours)]));
        assert!(of(&[(ENV, &ours), ("QUATTRO_HOME", &home_b)]), "a member's test in a home of its own");
        assert!(!of(&[(ENV, &owner(b.path())), ("QUATTRO_HOME", &home_a)]));
        // from before the variable
        assert!(of(&[("QUATTRO_HOME", &home_a)]));
        assert!(of(&[("QUATTRO_HOME", &format!("{home_a}/"))]), "written another way");
        assert!(!of(&[("QUATTRO_HOME", &home_b)]));
        assert!(!of(&[]), "nobody knows");
    }

    #[test]
    fn a_brief_is_the_program_and_its_subcommand() {
        let args = |a: &[&str]| a.iter().map(ToString::to_string).collect::<Vec<_>>();
        assert_eq!(brief("cargo", &args(&["build", "--release", "-p", "quattro"])), "cargo build");
        assert_eq!(brief("node", &args(&[r"C:\app\node_modules\vite\bin\vite.js", "--port", "5173"])), "node vite.js");
        assert_eq!(
            brief("node", &args(&["/usr/lib/pnpm.cjs", "tauri", "build", "extra"])),
            "node pnpm.cjs tauri build"
        );
        assert_eq!(brief("cmd", &args(&["/c", "secret"])), "cmd");
        assert_eq!(brief("curl", &args(&["TOKEN=abc", "x"])), "curl");
        assert_eq!(brief("sleep", &[]), "sleep");
    }

    #[test]
    fn a_temp_folder_is_counted() {
        let d = std::env::temp_dir().join(format!("quattro-leftover-temp-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        assert_eq!(temp(&d), None);
        std::fs::create_dir_all(d.join("a")).unwrap();
        std::fs::write(d.join("a/x.txt"), "1234").unwrap();
        std::fs::write(d.join("y"), "12").unwrap();
        assert_eq!(temp(&d).map(|t| (t.files, t.bytes)), Some((2, 6)));
        let _ = std::fs::remove_dir_all(d);
    }
}

/// What the scan finds on this computer for one group: `QUATTRO_PROBE_GROUP=2 cargo test -p quattro
/// leftovers_here -- --ignored --nocapture` (a check by hand on a real machine).
#[cfg(test)]
#[test]
#[ignore = "manual inspection of a real group and its processes"]
fn leftovers_here() {
    let group = std::env::var("QUATTRO_PROBE_GROUP").ok().and_then(|g| g.parse().ok()).unwrap_or(1);
    let now = crate::model::unix_now();
    for (member, list) in found(&processes(&crate::home().unwrap()), group, now) {
        for f in list {
            println!("{member}: {} · {}", describe_proc(&f), f.cmd.chars().take(90).collect::<String>());
        }
    }
}
