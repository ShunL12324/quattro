//! `quattro hold`: owns an engine process that ends with whoever has its pipes, so that it outlives the
//! core. It knows nothing of what is said: every line it is given goes to the process and every line of
//! the process is kept, both in one transcript. A core that starts later reads there how far things are.
//!
//! In the session's folder:
//! - `held.log`: the transcript. `# ` what the process was started with, `> ` a line given to it, `< `
//!   one of its own;
//! - `held.err`: what the process and its holder complain about;
//! - `held.sock` (a named pipe on Windows): takes the lines. An empty one ends it all.

use std::ffi::OsString;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::{Duration, Instant};

use anyhow::{Context, Result, bail};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader, ReadHalf, WriteHalf};
use tokio::sync::mpsc;

use super::fault::Fault;

/// With no core there and nothing said for this long, nobody is coming back.
const ALONE: Duration = Duration::from_secs(60 * 60);
/// How long the process may take to end once its input did.
const GO: Duration = Duration::from_secs(5);
/// How long a holder may take to be there.
const COME_UP: Duration = Duration::from_secs(20);

pub fn transcript(dir: &Path) -> PathBuf {
    dir.join("held.log")
}

/// The last thing the process or its holder complained about.
pub fn complaint(dir: &Path) -> Option<String> {
    let text = std::fs::read(dir.join("held.err")).ok()?;
    let text = String::from_utf8_lossy(&text);
    text.lines().rev().map(str::trim).find(|l| !l.is_empty()).map(String::from)
}

// ---------------------------------------------------------------- the holder

/// Runs `command` in this process's folder and environment until it ends or is not wanted any more.
pub async fn hold(dir: &Path, setup: &str, command: &[OsString]) -> Result<()> {
    let (program, args) = command.split_first().context("nothing to hold")?;
    // (first: there is one holder for each folder)
    let mut door = pipe::Door::open(dir).await.context("another holder is there")?;
    let mut transcript = std::fs::File::create(transcript(dir))?;
    writeln!(transcript, "# {setup}")?;
    let _family = os::family()?;
    let mut cmd = tokio::process::Command::new(program);
    cmd.args(args).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::inherit());
    #[cfg(windows)]
    cmd.creation_flags(os::CREATE_NO_WINDOW);
    #[cfg(unix)]
    cmd.process_group(0);
    let mut child = cmd.spawn().with_context(|| format!("starting {}", program.to_string_lossy()))?;
    let pid = child.id();
    let (mut stdin, stdout) = (child.stdin.take().context("no stdin")?, child.stdout.take().context("no stdout")?);

    // (written on the side: the process may not read while it waits for its own output to be taken)
    let (give, mut given) = mpsc::unbounded_channel::<String>();
    tokio::spawn(async move {
        while let Some(line) = given.recv().await {
            if stdin.write_all(line.as_bytes()).await.is_err() {
                break;
            }
        }
    });
    let mut said = BufReader::new(stdout).split(b'\n');
    let (tell, mut told) = mpsc::unbounded_channel::<String>();
    // one for each core that is connected
    let here = Arc::new(());
    let mut quiet = Instant::now();
    let mut look = tokio::time::interval(Duration::from_secs(60));
    let mut keep = |mark: char, line: &str| transcript.write_all(format!("{mark} {line}\n").as_bytes());
    loop {
        tokio::select! {
            line = said.next_segment() => match line {
                Ok(Some(line)) => {
                    keep('<', String::from_utf8_lossy(&line).trim_end())?;
                    quiet = Instant::now();
                }
                _ => break,
            },
            Some(line) = told.recv() => {
                if line.is_empty() {
                    break;
                }
                keep('>', &line)?;
                quiet = Instant::now();
                let _ = give.send(line + "\n");
            }
            caller = door.next() => {
                let (caller, tell, here) = (caller?, tell.clone(), here.clone());
                tokio::spawn(async move {
                    let mut lines = BufReader::new(caller).lines();
                    while let Ok(Some(line)) = lines.next_line().await {
                        let _ = tell.send(line);
                    }
                    drop(here);
                });
            }
            // (its output may stay open in the hands of something it started)
            _ = child.wait() => {
                while let Ok(Ok(Some(line))) = tokio::time::timeout(Duration::from_millis(300), said.next_segment()).await {
                    keep('<', String::from_utf8_lossy(&line).trim_end())?;
                }
                break;
            }
            _ = look.tick() => {
                if Arc::strong_count(&here) == 1 && quiet.elapsed() > ALONE {
                    break;
                }
            }
        }
    }
    drop(give);
    let _ = tokio::time::timeout(GO, child.wait()).await;
    os::end(pid);
    Ok(())
}

// ---------------------------------------------------------------- the core's side

/// A holder that cannot be called yet: it ends when nobody waits for it any more.
struct Coming(Option<std::process::Child>);

impl Drop for Coming {
    fn drop(&mut self) {
        if let Some(mut child) = self.0.take() {
            let _ = child.kill();
            // (a moment: the next one needs its files)
            let _ = child.wait();
        }
    }
}

/// The connection to a holder. The holder and its process are there as long as it is.
pub struct Held {
    read: ReadHalf<pipe::Caller>,
    write: WriteHalf<pipe::Caller>,
}

impl Held {
    /// The holder of this folder, if there is one.
    pub async fn find(dir: &Path) -> Option<Self> {
        let (read, write) = tokio::io::split(pipe::call(dir).await.ok()?);
        Some(Self { read, write })
    }

    /// Starts one, from the `quattro` in `bin`; `cwd` and `env` are for the process it holds.
    pub async fn start(
        bin: &Path,
        dir: &Path,
        cwd: &Path,
        env: &[(&str, OsString)],
        setup: &str,
        command: &[OsString],
    ) -> Result<Self> {
        // (a holder can be called a moment before it begins its transcript: the last one's, read then, has
        // answers that are not for this process, and an end that the new one takes long to reach)
        match std::fs::remove_file(transcript(dir)) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e).context("the last transcript"),
            _ => {}
        }
        let complaints = std::fs::File::create(dir.join("held.err"))?;
        let mut cmd = std::process::Command::new(bin.join(format!("quattro{}", std::env::consts::EXE_SUFFIX)));
        cmd.arg("hold").args(["--setup", setup]).arg(std::path::absolute(dir)?).arg("--").args(command);
        for (k, _) in std::env::vars_os().filter(|(k, _)| k.to_string_lossy().starts_with("QUATTRO_")) {
            cmd.env_remove(k);
        }
        let (lock, nothing) = crate::git::READS_LOCK_NOTHING;
        cmd.env(lock, nothing).envs(env.iter().map(|(k, v)| (k, v))).current_dir(cwd);
        cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(complaints);
        let mut child = Coming(Some(os::on_its_own(&mut cmd).context("starting quattro hold")?));
        let deadline = Instant::now() + COME_UP;
        while Instant::now() < deadline {
            if transcript(dir).exists()
                && let Some(held) = Self::find(dir).await
            {
                // (waited for, so that no dead process stays behind on Unix)
                if let Some(mut child) = child.0.take() {
                    std::thread::spawn(move || child.wait());
                }
                return Ok(held);
            }
            if let Some(c) = &mut child.0
                && c.try_wait()?.is_some()
            {
                bail!("{}", complaint(dir).unwrap_or_else(|| "it ended at once".into()));
            }
            tokio::time::sleep(Duration::from_millis(30)).await;
        }
        Err(Fault::away(format!("quattro hold did not come up within {} seconds", COME_UP.as_secs())).into())
    }

    pub async fn give(&mut self, line: &str) -> std::io::Result<()> {
        self.write.write_all(format!("{line}\n").as_bytes()).await?;
        self.write.flush().await
    }

    /// Until the holder is gone, and its process with it.
    pub async fn gone(&mut self) {
        while self.read.read(&mut [0; 16]).await.is_ok_and(|n| n > 0) {}
    }

    /// Ends the process and all it started.
    pub async fn end(mut self, dir: &Path) {
        let _ = self.give("").await;
        let all = async {
            self.gone().await;
            while pipe::call(dir).await.is_ok() {
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        };
        if tokio::time::timeout(GO + Duration::from_secs(5), all).await.is_err() {
            crate::log(&format!("the holder in {} does not end", dir.display()));
        }
    }
}

#[cfg(windows)]
mod pipe {
    use std::io::Result;
    use std::path::Path;
    use std::time::Duration;

    use sha2::{Digest, Sha256};
    use tokio::net::windows::named_pipe::{ClientOptions, NamedPipeClient, NamedPipeServer, ServerOptions};

    pub type Caller = NamedPipeClient;

    const PIPE_BUSY: i32 = 231;

    fn name(dir: &Path) -> Result<String> {
        let dir = std::path::absolute(dir)?.to_string_lossy().to_lowercase();
        let hash: String = Sha256::digest(dir.as_bytes()).iter().take(16).map(|b| format!("{b:02x}")).collect();
        Ok(format!(r"\\.\pipe\quattro-hold-{hash}"))
    }

    pub struct Door {
        name: String,
        next: NamedPipeServer,
    }

    impl Door {
        pub async fn open(dir: &Path) -> Result<Self> {
            let name = name(dir)?;
            let next = ServerOptions::new().first_pipe_instance(true).create(&name)?;
            Ok(Self { name, next })
        }

        pub async fn next(&mut self) -> Result<NamedPipeServer> {
            self.next.connect().await?;
            Ok(std::mem::replace(&mut self.next, ServerOptions::new().create(&self.name)?))
        }
    }

    pub async fn call(dir: &Path) -> Result<Caller> {
        let name = name(dir)?;
        let mut tries = 0;
        loop {
            match ClientOptions::new().open(&name) {
                Err(e) if e.raw_os_error() == Some(PIPE_BUSY) && tries < 50 => {
                    tries += 1;
                    tokio::time::sleep(Duration::from_millis(20)).await;
                }
                other => return other,
            }
        }
    }
}

#[cfg(unix)]
mod pipe {
    use std::io::Result;
    use std::path::Path;

    use tokio::net::{UnixListener, UnixStream};

    pub type Caller = UnixStream;

    pub struct Door(UnixListener);

    impl Door {
        pub async fn open(dir: &Path) -> Result<Self> {
            let file = dir.join("held.sock");
            if UnixStream::connect(&file).await.is_ok() {
                return Err(std::io::ErrorKind::AddrInUse.into());
            }
            // (the file of one that is gone)
            let _ = std::fs::remove_file(&file);
            Ok(Self(UnixListener::bind(file)?))
        }

        pub async fn next(&mut self) -> Result<UnixStream> {
            Ok(self.0.accept().await?.0)
        }
    }

    pub async fn call(dir: &Path) -> Result<Caller> {
        UnixStream::connect(dir.join("held.sock")).await
    }
}

#[cfg(windows)]
#[allow(unsafe_code)]
mod os {
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use std::os::windows::process::CommandExt;
    use std::process::{Child, Command};

    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation, SetInformationJobObject,
    };
    use windows_sys::Win32::System::Threading::GetCurrentProcess;

    pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    const CREATE_NEW_PROCESS_GROUP: u32 = 0x0200;
    const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;
    const ACCESS_DENIED: i32 = 5;

    /// Everything this process starts from now on ends with it, however it ends.
    pub fn family() -> std::io::Result<OwnedHandle> {
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let size = u32::try_from(size_of_val(&limits)).unwrap_or(0);
        // SAFETY: a new job without name or security; the handle is checked, then owned. `limits` is the
        // structure this information class takes, with its size, and outlives the call.
        unsafe {
            let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if job.is_null() {
                return Err(std::io::Error::last_os_error());
            }
            let job = OwnedHandle::from_raw_handle(job);
            let raw = job.as_raw_handle();
            if SetInformationJobObject(raw, JobObjectExtendedLimitInformation, (&raw const limits).cast(), size) == 0
                || AssignProcessToJobObject(raw, GetCurrentProcess()) == 0
            {
                return Err(std::io::Error::last_os_error());
            }
            Ok(job)
        }
    }

    /// (the job ends what is left)
    pub fn end(_pid: Option<u32>) {}

    /// Without a window, and not ended along with whatever started the core, where that lets it go.
    pub fn on_its_own(cmd: &mut Command) -> std::io::Result<Child> {
        let flags = CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP;
        match cmd.creation_flags(flags | CREATE_BREAKAWAY_FROM_JOB).spawn() {
            Err(e) if e.raw_os_error() == Some(ACCESS_DENIED) => cmd.creation_flags(flags).spawn(),
            other => other,
        }
    }
}

#[cfg(unix)]
#[allow(unsafe_code)]
mod os {
    use std::process::{Child, Command};

    pub struct Family;

    /// (the process has a group of its own, which `end` ends)
    pub fn family() -> std::io::Result<Family> {
        Ok(Family)
    }

    /// Ends the process's group.
    pub fn end(pid: Option<u32>) {
        if let Some(pid) = pid.and_then(|p| i32::try_from(p).ok()) {
            // SAFETY: only sends a signal, to the group the process was started in.
            unsafe { libc::kill(-pid, libc::SIGKILL) };
        }
    }

    /// In a session of its own: what ends the core's leaves it alone.
    pub fn on_its_own(cmd: &mut Command) -> std::io::Result<Child> {
        crate::engine::path::own_session(cmd);
        cmd.spawn()
    }
}
