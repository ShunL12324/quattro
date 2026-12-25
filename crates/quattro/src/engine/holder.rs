//! A small process that holds an engine which talks only over its own pipes (`agy acp`), so that it
//! outlives the daemon: `quattro hold FILE -- PROGRAM ARGS…`, started from `<home>/cli` (a file no
//! update has to replace while it runs, see crate::cli_copy). It owns the pipes, numbers and keeps
//! each line the engine writes until a daemon has taken it in, and gives them to the daemon that
//! connects, one at a time: an update, or a crash of the daemon, stops no turn.
//!
//! It listens on 127.0.0.1 and writes its port and a token to FILE, which only the user can read.
//! JSON lines both ways. A newer daemon meets holders of older versions: what is here stays as it
//! is, and each side leaves out what it does not know.
//!
//! ```text
//! daemon:  {"token": "…", "after": 41}      first: give me what came after line 41
//!          {"token": "…", "probe": true}    or only: are you there (answered, and closed)
//! holder:  {"v": 1, "asked": 7}             the last request it passed on to the engine
//!          {"n": 42, "line": "…"}           a line of the engine
//!          {"ended": true}                  the engine has ended, there is no more
//! daemon:  {"in": "…"}                      a line for the engine
//!          {"seen": 42}                     taken in up to here: it need not be kept
//!          {"end": true}                    end the engine
//! ```
//!
//! What the engine asked and nobody has answered yet is given to the next daemon again. Without a
//! daemon it ends by itself ([`Limits`]).

use std::collections::{HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use anyhow::{Context, Result, bail};
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader, Lines};
use tokio::net::tcp::{OwnedReadHalf, OwnedWriteHalf};
use tokio::net::{TcpListener, TcpStream};
use tokio::process::Command;
use tokio::sync::{mpsc, watch};
use tokio::time::{Instant, timeout};

use super::parse_json;

/// How long either side waits for the other's first line.
const HELLO: Duration = Duration::from_secs(10);
/// An engine asked to end is killed after this.
const LAST_WORDS: Duration = Duration::from_secs(10);
/// With no daemon to take its lines, the engine is read no further than this (it waits then).
const FULL: usize = 64 << 20;

/// How long it goes on without a daemon.
#[derive(Clone, Copy)]
struct Limits {
    /// the turn is over
    done: Duration,
    /// at work
    working: Duration,
}

const LIMITS: Limits = Limits { done: Duration::from_secs(30 * 60), working: Duration::from_secs(12 * 3600) };

struct Line {
    n: i64,
    text: String,
    /// The id of what the engine asks with it.
    asks: Option<Value>,
}

struct Kept {
    lines: VecDeque<Line>,
    bytes: usize,
    last: i64,
    /// The last request passed on, and the prompts not answered yet.
    asked: i64,
    prompts: HashSet<i64>,
    ended: bool,
    /// A daemon knows that it ended.
    told: bool,
    /// Asked to end the engine.
    end: bool,
    /// Which connection is the daemon's (the newest), and since when there is none.
    daemon: u64,
    alone: Option<Instant>,
}

struct Hold {
    kept: Mutex<Kept>,
    changed: watch::Sender<()>,
    input: mpsc::UnboundedSender<String>,
}

impl Hold {
    fn kept(&self) -> MutexGuard<'_, Kept> {
        self.kept.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn change(&self, f: impl FnOnce(&mut Kept)) {
        f(&mut self.kept());
        self.changed.send_replace(());
    }

    /// A line of the engine.
    fn keep(&self, text: String) {
        let Some(v) = parse_json(&text) else { return };
        let id = v.get("id").filter(|id| !id.is_null());
        let asks = id.filter(|_| v.get("method").is_some()).cloned();
        self.change(|k| {
            if let Some(id) = id.filter(|_| asks.is_none()).and_then(Value::as_i64) {
                k.prompts.remove(&id);
            }
            k.last += 1;
            k.bytes += text.len();
            k.lines.push_back(Line { n: k.last, text, asks });
        });
    }

    fn forget(&self, gone: impl Fn(&Line) -> bool) {
        self.change(|k| {
            k.lines.retain(|l| !gone(l));
            k.bytes = k.lines.iter().map(|l| l.text.len()).sum();
        });
    }

    /// A line for the engine.
    fn pass_on(&self, line: &str) {
        let v = parse_json(line).unwrap_or_default();
        match (&v["id"], v["method"].as_str()) {
            (Value::Null, _) => {}
            (id, None) => self.forget(|l| l.asks.as_ref() == Some(id)),
            (id, Some(method)) => {
                if let Some(id) = id.as_i64() {
                    let mut k = self.kept();
                    k.asked = k.asked.max(id);
                    if method == "session/prompt" {
                        k.prompts.insert(id);
                    }
                }
            }
        }
        let _ = self.input.send(line.to_string());
    }

    fn over(&self, limits: Limits) -> bool {
        let k = self.kept();
        let working = !k.ended && !k.prompts.is_empty();
        let limit = if working { limits.working } else { limits.done };
        k.end || k.told || k.alone.is_some_and(|at| at.elapsed() >= limit)
    }
}

/// `quattro hold`: starts the engine and holds it until it ends.
pub async fn run(file: &Path, engine: &[std::ffi::OsString]) -> Result<()> {
    let (program, args) = engine.split_first().context("no program to hold")?;
    let mut cmd = Command::new(program);
    cmd.args(args).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        // (the daemon reads it and says so)
        Err(e) => return crate::auth::write_private(file, json!({ "error": e.to_string() }).to_string().as_bytes()),
    };
    let (stdin, stdout) = (child.stdin.take().context("no stdin")?, child.stdout.take().context("no stdout")?);
    let listener = TcpListener::bind(("127.0.0.1", 0)).await?;
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|e| anyhow::anyhow!("{e}"))?;
    let token: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    let address = json!({ "v": 1, "pid": std::process::id(), "port": listener.local_addr()?.port(), "token": token });
    crate::auth::write_private(file, address.to_string().as_bytes())?;
    serve(listener, token, stdout, stdin, LIMITS).await;
    // (its stdin is closed: it ends)
    if timeout(LAST_WORDS, child.wait()).await.is_err() {
        let _ = child.kill().await;
    }
    let _ = std::fs::remove_file(file);
    Ok(())
}

async fn serve(
    listener: TcpListener,
    token: String,
    engine_out: impl AsyncRead + Unpin + Send + 'static,
    mut engine_in: impl AsyncWrite + Unpin + Send + 'static,
    limits: Limits,
) {
    let (input, mut to_engine) = mpsc::unbounded_channel::<String>();
    let kept = Kept {
        lines: VecDeque::new(),
        bytes: 0,
        last: 0,
        asked: 0,
        prompts: HashSet::new(),
        ended: false,
        told: false,
        end: false,
        daemon: 0,
        alone: Some(Instant::now()),
    };
    let hold = Arc::new(Hold { kept: Mutex::new(kept), changed: watch::Sender::new(()), input });
    // ended with this function
    let mut tasks = tokio::task::JoinSet::new();
    tasks.spawn(async move {
        while let Some(line) = to_engine.recv().await {
            if engine_in.write_all(format!("{line}\n").as_bytes()).await.is_err() || engine_in.flush().await.is_err() {
                break;
            }
        }
    });
    let h = hold.clone();
    tasks.spawn(async move {
        let mut engine_out = BufReader::new(engine_out);
        let mut changed = h.changed.subscribe();
        let mut line = vec![];
        loop {
            line.clear();
            match engine_out.read_until(b'\n', &mut line).await {
                Ok(n) if n > 0 => h.keep(String::from_utf8_lossy(&line).trim_end().to_string()),
                _ => break,
            }
            while {
                let k = h.kept();
                k.alone.is_some() && k.bytes > FULL
            } {
                let _ = changed.changed().await;
            }
        }
        h.change(|k| k.ended = true);
    });
    let mut look = tokio::time::interval(Duration::from_secs(1).min(limits.done));
    let mut changed = hold.changed.subscribe();
    loop {
        tokio::select! {
            c = listener.accept() => {
                if let Ok((c, _)) = c {
                    let (h, token) = (hold.clone(), token.clone());
                    tasks.spawn(async move { let _ = daemon(&h, c, &token).await; });
                }
            }
            _ = look.tick() => if hold.over(limits) { break },
            _ = changed.changed() => if hold.kept().end { break },
        }
    }
    tasks.shutdown().await;
}

/// One connection of a daemon.
async fn daemon(h: &Hold, c: TcpStream, token: &str) -> Result<()> {
    let _ = c.set_nodelay(true);
    let (from, mut to) = c.into_split();
    let mut from = BufReader::new(from).lines();
    let hello = timeout(HELLO, from.next_line()).await??.and_then(|l| parse_json(&l)).unwrap_or_default();
    if !crate::auth::same(hello["token"].as_str().unwrap_or("").as_bytes(), token.as_bytes()) {
        bail!("not the user's daemon");
    }
    let greeting = json!({ "v": 1, "asked": h.kept().asked });
    if hello["probe"] == true {
        return send(&mut to, &greeting).await;
    }
    let mut me = 0;
    // (the newest has it: one before it hears of this and leaves)
    h.change(|k| {
        k.daemon += 1;
        k.alone = None;
        me = k.daemon;
    });
    let give = async {
        send(&mut to, &greeting).await?;
        let mut at = hello["after"].as_i64().unwrap_or(0);
        let mut first = true;
        let mut changed = h.changed.subscribe();
        loop {
            let (lines, ended) = {
                let k = h.kept();
                if k.daemon != me {
                    return Ok(());
                }
                let due = k.lines.iter().filter(|l| l.n > at || (first && l.asks.is_some()));
                (due.map(|l| (l.n, l.text.clone())).collect::<Vec<_>>(), k.ended)
            };
            first = false;
            let any = !lines.is_empty();
            for (n, line) in lines {
                send(&mut to, &json!({ "n": n, "line": line })).await?;
                at = at.max(n);
            }
            if ended && !any {
                send(&mut to, &json!({ "ended": true })).await?;
                h.kept().told = true;
                std::future::pending::<()>().await;
            }
            if !any {
                changed.changed().await?;
            }
        }
    };
    let take = async {
        while let Some(line) = from.next_line().await? {
            let v = parse_json(&line).unwrap_or_default();
            if let Some(line) = v["in"].as_str() {
                h.pass_on(line);
            }
            if let Some(n) = v["seen"].as_i64() {
                h.forget(|l| l.n <= n && l.asks.is_none());
            }
            if v["end"] == true {
                h.change(|k| k.end = true);
            }
        }
        Ok(())
    };
    let out: Result<()> = tokio::select! { r = give => r, r = take => r };
    h.change(|k| {
        if k.daemon == me {
            k.alone = Some(Instant::now());
        }
    });
    out
}

async fn send(to: &mut OwnedWriteHalf, v: &Value) -> Result<()> {
    Ok(to.write_all(format!("{v}\n").as_bytes()).await?)
}

// ---------------------------------------------------------------- the daemon's side

/// What goes to a holder.
#[derive(Debug)]
pub enum Out {
    Line(String),
    Seen(i64),
    End,
}

/// A daemon's connection to a holder.
pub struct Link {
    /// The last request the engine was given.
    pub asked: i64,
    from: Lines<BufReader<OwnedReadHalf>>,
    to: OwnedWriteHalf,
}

/// Holds `engine` in a process of its own; the file that says where it is, in `dir`.
pub async fn start(home: &Path, dir: &Path, engine: &Command) -> Result<PathBuf> {
    std::fs::create_dir_all(dir)?;
    let mut bytes = [0u8; 6];
    getrandom::fill(&mut bytes).map_err(|e| anyhow::anyhow!("{e}"))?;
    let name: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    let file = dir.join(format!("holder-{name}.json"));
    let engine = engine.as_std();
    let mut cmd = Command::new(crate::cli_copy::path(home)?);
    cmd.arg("hold").arg(&file).arg("--").arg(engine.get_program()).args(engine.get_args());
    for (k, v) in engine.get_envs() {
        match v {
            Some(v) => cmd.env(k, v),
            None => cmd.env_remove(k),
        };
    }
    cmd.current_dir(engine.get_current_dir().unwrap_or(dir));
    cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000 | 0x0000_0200); // CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP
    #[cfg(unix)]
    cmd.process_group(0);
    let mut child = cmd.spawn()?;
    let written = async {
        loop {
            // (written whole: renamed in place)
            if let Some(v) = address(&file) {
                return Ok(v);
            }
            if let Some(status) = child.try_wait()?.filter(|_| !file.exists()) {
                bail!("its holder ended ({status})");
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    };
    let v = timeout(HELLO * 3, written).await.context("its holder did not start")??;
    if let Some(e) = v["error"].as_str() {
        let _ = std::fs::remove_file(&file);
        bail!("{e}");
    }
    Ok(file)
}

fn address(file: &Path) -> Option<Value> {
    parse_json(&std::fs::read_to_string(file).ok()?)
}

async fn hello(file: &Path, mut hello: Value) -> Result<Link> {
    let at = address(file).context("the engine is gone")?;
    let port = at["port"].as_u64().and_then(|p| u16::try_from(p).ok()).context("no port")?;
    hello["token"] = at["token"].clone();
    let greet = async {
        let c = TcpStream::connect(("127.0.0.1", port)).await?;
        let _ = c.set_nodelay(true);
        let (from, mut to) = c.into_split();
        send(&mut to, &hello).await?;
        let mut from = BufReader::new(from).lines();
        let greeting = from.next_line().await?.and_then(|l| parse_json(&l)).context("not a holder")?;
        Ok(Link { asked: greeting["asked"].as_i64().context("not a holder")?, from, to })
    };
    timeout(HELLO, greet).await.context("the engine's holder does not answer")?
}

/// Follows the engine from after line `after`.
pub async fn connect(file: &Path, after: i64) -> Result<Link> {
    hello(file, json!({ "after": after })).await
}

/// The last request an engine still held was given; `None`: it is gone.
pub async fn asked(file: &Path) -> Option<i64> {
    hello(file, json!({ "probe": true })).await.ok().map(|l| l.asked)
}

/// Ends an engine that nobody follows, and its holder.
pub async fn end(file: &Path) {
    // (not a line of it is wanted)
    if let Ok(mut link) = connect(file, i64::MAX).await {
        let _ = send(&mut link.to, &json!({ "end": true })).await;
        let _ = timeout(LAST_WORDS, async { while let Ok(Some(_)) = link.from.next_line().await {} }).await;
    }
    let _ = std::fs::remove_file(file);
}

/// The holders of every member that were started and have not ended, as far as the files say.
pub fn all(home: &Path) -> Vec<PathBuf> {
    let files = |dir: &Path| std::fs::read_dir(dir).into_iter().flatten().flatten().map(|e| e.path());
    let ours = |f: &PathBuf| {
        let name = f.file_name().unwrap_or_default().to_string_lossy();
        name.starts_with("holder-") && name.ends_with(".json")
    };
    files(&home.join("members")).flat_map(|m| files(&m)).filter(ours).collect()
}

impl Link {
    /// Sends what comes from `out` and gives each line of the engine, with its number, to `line`,
    /// until the engine has ended or is asked to.
    pub async fn follow(self, mut out: mpsc::UnboundedReceiver<Out>, mut line: impl FnMut(i64, &str)) {
        let Link { mut from, mut to, .. } = self;
        let write = async {
            while let Some(o) = out.recv().await {
                let sent = match &o {
                    Out::Line(l) => send(&mut to, &json!({ "in": l })).await,
                    Out::Seen(n) => send(&mut to, &json!({ "seen": n })).await,
                    Out::End => send(&mut to, &json!({ "end": true })).await,
                };
                if sent.is_err() {
                    break;
                }
            }
            std::future::pending::<()>().await;
        };
        let read = async {
            while let Ok(Some(l)) = from.next_line().await {
                let v = parse_json(&l).unwrap_or_default();
                if let (Some(n), Some(l)) = (v["n"].as_i64(), v["line"].as_str()) {
                    line(n, l);
                }
                if v["ended"] == true {
                    break;
                }
            }
        };
        tokio::select! { () = write => {}, () = read => {} }
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use tokio::io::{DuplexStream, ReadHalf, WriteHalf, duplex, split};

    /// An engine the test plays: what it is told, and what it says.
    pub struct Engine {
        pub told: Lines<BufReader<ReadHalf<DuplexStream>>>,
        pub says: WriteHalf<DuplexStream>,
    }

    impl Engine {
        pub async fn say(&mut self, v: Value) {
            self.says.write_all(format!("{v}\n").as_bytes()).await.unwrap();
        }

        pub async fn hears(&mut self) -> Value {
            let line = timeout(Duration::from_secs(10), self.told.next_line()).await.expect("told nothing");
            parse_json(&line.unwrap().expect("its input is closed")).unwrap()
        }
    }

    /// A holder of it, as `quattro hold` runs one, and its file.
    pub async fn held(dir: &Path) -> (Engine, PathBuf, tokio::task::JoinHandle<()>) {
        held_for(dir, LIMITS).await
    }

    async fn held_for(dir: &Path, limits: Limits) -> (Engine, PathBuf, tokio::task::JoinHandle<()>) {
        let (engine, pipes) = duplex(1 << 16);
        let (out, input) = split(pipes);
        let (told, says) = split(engine);
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let file = dir.join("holder-test.json");
        let address = json!({ "v": 1, "port": listener.local_addr().unwrap().port(), "token": "secret" });
        std::fs::write(&file, address.to_string()).unwrap();
        let holder = tokio::spawn(serve(listener, "secret".into(), out, input, limits));
        (Engine { told: BufReader::new(told).lines(), says }, file, holder)
    }

    async fn next(link: &mut Link) -> Value {
        let line = timeout(Duration::from_secs(10), link.from.next_line()).await.expect("nothing came");
        parse_json(&line.unwrap().expect("closed")).unwrap()
    }

    /// What the engine says while no daemon is there waits for the next one, with what it asked and
    /// nobody answered; what was taken in, or answered, does not come again.
    #[tokio::test]
    async fn nothing_is_lost_or_given_twice_between_two_daemons() {
        let home = tempfile::tempdir().unwrap();
        let (mut engine, file, holder) = held(home.path()).await;
        let mut old = connect(&file, 0).await.unwrap();
        let prompt = json!({ "id": 3, "method": "session/prompt" });
        send(&mut old.to, &json!({ "in": prompt.to_string() })).await.unwrap();
        assert_eq!(engine.hears().await, prompt);
        engine.say(json!({ "id": 0, "method": "ask" })).await;
        engine.say(json!({ "id": 1, "method": "ask" })).await;
        engine.say(json!({ "method": "one" })).await;
        for n in 1..=3 {
            assert_eq!(next(&mut old).await["n"], n);
        }
        send(&mut old.to, &json!({ "in": json!({ "id": 0, "result": "yes" }).to_string() })).await.unwrap();
        send(&mut old.to, &json!({ "seen": 3 })).await.unwrap();
        assert_eq!(engine.hears().await["result"], "yes");
        drop(old);

        engine.say(json!({ "method": "two" })).await;
        engine.say(json!({ "id": 3, "result": "done" })).await;
        assert_eq!(asked(&file).await, Some(3));
        let mut new = connect(&file, 3).await.unwrap();
        assert_eq!(new.asked, 3);
        let mut got = vec![];
        for _ in 0..3 {
            let v = next(&mut new).await;
            got.push((v["n"].as_i64().unwrap(), v["line"].as_str().unwrap().to_string()));
        }
        assert_eq!(got.iter().map(|g| g.0).collect::<Vec<_>>(), [2, 4, 5], "{got:?}");

        // the newest daemon has it
        let mut newest = connect(&file, 5).await.unwrap();
        assert!(timeout(Duration::from_secs(10), new.from.next_line()).await.unwrap().unwrap().is_none());
        assert_eq!(next(&mut newest).await["n"], 2);
        drop(engine);
        assert_eq!(next(&mut newest).await["ended"], true);
        timeout(Duration::from_secs(10), holder).await.expect("it ends with its engine").unwrap();
        assert_eq!(asked(&file).await, None);
    }

    #[tokio::test]
    async fn only_who_has_the_token_is_let_in() {
        let home = tempfile::tempdir().unwrap();
        let (_engine, file, _holder) = held(home.path()).await;
        let other = home.path().join("other.json");
        let mut address = address(&file).unwrap();
        address["token"] = "guess".into();
        std::fs::write(&other, address.to_string()).unwrap();
        assert!(connect(&other, 0).await.is_err());
        assert!(connect(&file, 0).await.is_ok());
    }

    /// Without a daemon it stays while a turn is at work, and a while after it.
    #[tokio::test]
    async fn it_does_not_stay_for_ever() {
        let home = tempfile::tempdir().unwrap();
        let limits = Limits { done: Duration::from_millis(200), working: Duration::from_secs(60) };
        let (mut engine, file, holder) = held_for(home.path(), limits).await;
        let mut link = connect(&file, 0).await.unwrap();
        tokio::time::sleep(Duration::from_millis(500)).await;
        send(&mut link.to, &json!({ "in": json!({ "id": 1, "method": "session/prompt" }).to_string() })).await.unwrap();
        engine.hears().await;
        drop(link);
        tokio::time::sleep(Duration::from_millis(500)).await;
        assert!(!holder.is_finished(), "a daemon was there, then the turn is at work");
        engine.say(json!({ "id": 1, "result": {} })).await;
        timeout(Duration::from_secs(10), holder).await.unwrap().unwrap();
        assert!(engine.told.next_line().await.unwrap().is_none(), "the engine's input is closed");
    }

    #[tokio::test]
    async fn it_ends_when_told() {
        let home = tempfile::tempdir().unwrap();
        let dir = home.path().join("members").join("7");
        std::fs::create_dir_all(&dir).unwrap();
        let (_engine, file, holder) = held(&dir).await;
        assert_eq!(all(home.path()), std::slice::from_ref(&file));
        end(&file).await;
        timeout(Duration::from_secs(10), holder).await.unwrap().unwrap();
        assert!(all(home.path()).is_empty());
    }
}
