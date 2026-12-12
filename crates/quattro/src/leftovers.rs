//! What members leave behind on this computer (and say they left elsewhere): processes still
//! running, registered items, files in their temp folder. Shown so they get cleared before a card
//! closes; nothing here is stopped on its own.
//!
//! A member's processes are found by the environment every tool command it runs carries
//! (`QUATTRO_GROUP`, `QUATTRO_MEMBER`, scheduler::execute): children inherit it, also ones that
//! detach, and it survives sessions that are not the daemon's children (`claude --bg`, a shared
//! Codex app-server). What the engine itself keeps for the session (its MCP servers, its shells)
//! is not a leftover: a process counts only when a shell stands between it and the session, or
//! when whatever started it is gone (it was detached).

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};

/// A process younger than this is a command in flight, not something left behind.
const MIN_AGE_SECS: u64 = 5;
/// A command line is shown up to this many characters.
const MAX_CMD: usize = 200;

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
    /// `(group id, member)` from its environment.
    pub tag: Option<(i64, String)>,
    /// Its environment could be read. Git Bash's own programs (a forked bash, its `sleep`) keep
    /// theirs where Windows does not show it, and another user's processes show none.
    pub env_known: bool,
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
    let now = chrono::Utc::now().timestamp().max(0) as u64;
    let mins = now.saturating_sub(p.start) / 60;
    let age = if mins >= 120 { format!("{} h", mins / 60) } else { format!("{mins} min") };
    format!("{} (pid {}, running {age})", p.name, p.pid)
}

pub fn describe_item(i: &Item) -> String {
    let place = if i.place.is_empty() { String::new() } else { format!(" on {}", i.place) };
    let undo = if i.undo.is_empty() { String::new() } else { format!(" (undo: {})", i.undo) };
    format!("{}{place}{undo}", i.what)
}

/// Every process with its tag. Reads each process's environment (same user only; others have none).
pub fn processes() -> Vec<Proc> {
    let mut sys = System::new();
    sys.refresh_processes_specifics(
        ProcessesToUpdate::All,
        true,
        ProcessRefreshKind::nothing().with_environ(UpdateKind::Always).with_cmd(UpdateKind::Always),
    );
    sys.processes()
        .values()
        .map(|p| {
            let mut group = None;
            let mut member = None;
            for e in p.environ() {
                let e = e.to_string_lossy();
                if let Some(g) = e.strip_prefix("QUATTRO_GROUP=") {
                    group = g.parse::<i64>().ok();
                } else if let Some(m) = e.strip_prefix("QUATTRO_MEMBER=") {
                    member = Some(m.to_string());
                }
            }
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
                tag: group.zip(member),
                env_known: !p.environ().is_empty(),
            }
        })
        .collect()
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

/// An engine's own process: a session started in the background has no parent left either.
fn is_engine(p: &Proc) -> bool {
    crate::model::ENGINES.contains(&p.name.as_str())
        || (p.name == "node" && ["claude", "codex"].iter().any(|e| p.cmd.contains(e)))
}

/// Up its tagged ancestors: a shell on the way means a tool command started it; whatever started
/// it gone (detached; on macOS adopted by launchd) means nobody else will end it, unless the top is
/// the engine's session itself; reaching an untagged process first means it is the engine's own
/// (the session, its MCP servers).
fn left_behind(p: &Proc, by_pid: &HashMap<u32, &Proc>) -> bool {
    let mut child = p;
    for _ in 0..64 {
        let parent = child.parent.and_then(|pp| by_pid.get(&pp).copied());
        let Some(parent) = parent.filter(|a| a.start <= child.start && a.pid > 1) else {
            // its parent is gone (or the pid was reused since, or it is init/launchd)
            return !is_engine(child);
        };
        if is_shell(&parent.name) {
            return true;
        }
        // an untagged process stops the walk, one whose environment cannot be read is looked through
        if parent.tag.is_none() && parent.env_known {
            return false;
        }
        child = parent;
    }
    false
}

/// Ends a process and everything it started (children first). Only a process of this group's
/// members that started when it was seen: never anything else that took its pid since.
pub fn stop(group_id: i64, pid: u32) -> anyhow::Result<usize> {
    let procs = processes();
    let target = procs
        .iter()
        .find(|p| p.pid == pid && p.tag.as_ref().is_some_and(|(g, _)| *g == group_id))
        .ok_or_else(|| anyhow::anyhow!("no process {pid} of this group's members is running"))?;
    // descendants, by walking down the parent links
    let mut tree = vec![target.pid];
    let mut i = 0;
    while i < tree.len() {
        let (parent, start) = (tree[i], procs.iter().find(|p| p.pid == tree[i]).map_or(0, |p| p.start));
        tree.extend(procs.iter().filter(|p| p.parent == Some(parent) && p.start >= start).map(|p| p.pid));
        i += 1;
    }
    let mut sys = System::new();
    let pids: Vec<Pid> = tree.iter().map(|p| Pid::from_u32(*p)).collect();
    sys.refresh_processes_specifics(ProcessesToUpdate::Some(&pids), true, ProcessRefreshKind::nothing());
    let mut stopped = 0;
    for pid in pids.iter().rev() {
        if sys.process(*pid).is_some_and(|p| p.kill()) {
            stopped += 1;
        }
    }
    Ok(stopped)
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
        }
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
        let now = chrono::Utc::now().timestamp() as u64;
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

    /// The scan reads this process's own tag (run with QUATTRO_GROUP/QUATTRO_MEMBER set).
    #[test]
    fn the_scan_reads_environments() {
        let me = std::process::id();
        let procs = processes();
        let mine = procs.iter().find(|p| p.pid == me).expect("this process is listed");
        let expected =
            std::env::var("QUATTRO_GROUP").ok().and_then(|g| g.parse().ok()).zip(std::env::var("QUATTRO_MEMBER").ok());
        assert_eq!(mine.tag, expected);
    }

    #[test]
    fn a_brief_is_the_program_and_its_subcommand() {
        let args = |a: &[&str]| a.iter().map(|s| s.to_string()).collect::<Vec<_>>();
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
#[ignore]
fn leftovers_here() {
    let group = std::env::var("QUATTRO_PROBE_GROUP").ok().and_then(|g| g.parse().ok()).unwrap_or(1);
    let now = chrono::Utc::now().timestamp() as u64;
    for (member, list) in found(&processes(), group, now) {
        for f in list {
            println!("{member}: {} · {}", describe_proc(&f), f.cmd.chars().take(90).collect::<String>());
        }
    }
}
