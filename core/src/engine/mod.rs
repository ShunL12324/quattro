//! Engines: how a run of a session goes on each CLI agent. An engine gets a [`Job`], tells what
//! happens through [`Report`]s, and returns when the run is over.

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;

use serde_json::Value;
use tokio::sync::mpsc::UnboundedReceiver;

use crate::contract::{self, Ms, Tokens};
use crate::model::Again;
use crate::prompt::MAYBE_SEEN;

pub mod agy;
pub mod claude;
mod claude_config;
pub mod codex;
pub mod fault;
pub mod hold;
pub(crate) mod info;
mod path;
mod signin;
mod transcript;

/// What a run needs.
pub struct Job {
    /// The session's own folder, for what an engine keeps.
    pub dir: PathBuf,
    /// The project's folder: where the member works.
    pub cwd: PathBuf,
    /// Where this run changes files: its piece's folder, else the project's.
    pub place: PathBuf,
    /// Where the folders of all pieces and posts are.
    pub work: PathBuf,
    /// What the engine's own lists call it.
    pub name: String,
    pub model: Option<String>,
    /// Quattro's rules for the member, whole.
    pub rules: String,
    /// The core's address, for what the engine reports back (`POST /hook`), and the member's token.
    pub url: String,
    pub token: String,
    /// Where the member's `quattro` is.
    pub bin: PathBuf,
    pub start: Start,
}

pub enum Start {
    /// The member is told something.
    Tell {
        /// The conversation so far, by the engine's id.
        engine_ref: Option<String>,
        /// What is new, for a conversation that goes on.
        news: String,
        /// Everything, for a new one (also when the engine lost the old one).
        whole: String,
    },
    /// A run an earlier core started: only followed. `sent`: what that core gave it on the way without hearing
    /// that it was taken, in order. The engine finds out, and gives again only what never came.
    Follow { engine_ref: String, origin: u64, sent: Vec<Sent> },
}

/// What a core gave a run on the way, and the wake-ups it stands for.
#[derive(Clone, Debug, PartialEq)]
pub struct Sent {
    pub wakes: Vec<i64>,
    pub text: String,
}

impl Sent {
    /// As it is given once more.
    fn again(self) -> Self {
        let text = if self.text.starts_with(MAYBE_SEEN) { self.text } else { format!("{MAYBE_SEEN}{}", self.text) };
        Self { text, ..self }
    }
}

/// What the last core gave shows in the engine's transcript within this long, or it never came.
const GIVEN: Duration = Duration::from_secs(5);

/// The run's own message never came. The next core that finds so tells it again, with whatever came since: given that
/// alone, the run would end well without the first.
fn never_given(start: &Start, why: &str) -> anyhow::Error {
    match start {
        Start::Follow { .. } => fault::Fault { why: why.into(), again: Again::Unstarted }.into(),
        Start::Tell { .. } => anyhow::anyhow!("{why}"),
    }
}

/// What comes for a session while it runs.
#[derive(Debug)]
pub enum Incoming {
    /// More to look at, and the wake-ups it stands for: an engine that took it says so ([`Report::Took`]).
    More { wakes: Vec<i64>, text: String },
    /// What the engine posted to `/hook`.
    Hook(Value),
    /// The run is not wanted any more: it ends now, and well.
    Stop,
}

/// What comes for a run, in its order; only that it is to stop can be known before the rest is taken.
pub struct Inbox {
    from: UnboundedReceiver<Incoming>,
    /// Came while only a stop was looked for.
    early: VecDeque<Incoming>,
}

impl From<UnboundedReceiver<Incoming>> for Inbox {
    fn from(from: UnboundedReceiver<Incoming>) -> Self {
        Self { from, early: VecDeque::new() }
    }
}

impl Inbox {
    pub async fn recv(&mut self) -> Option<Incoming> {
        match self.early.pop_front() {
            Some(first) => Some(first),
            None => self.from.recv().await,
        }
    }

    /// Until the run is not wanted any more. What else comes is kept.
    pub async fn stopped(&mut self) {
        if let Some(i) = self.early.iter().position(|i| matches!(i, Incoming::Stop)) {
            self.early.remove(i);
            return;
        }
        loop {
            match self.from.recv().await {
                Some(Incoming::Stop) => return,
                Some(other) => self.early.push_back(other),
                None => std::future::pending().await,
            }
        }
    }

    /// What the work comes to; `None`: the run was stopped first.
    pub async fn unless_stopped<T>(&mut self, work: impl Future<Output = T>) -> Option<T> {
        tokio::select! {
            biased;
            () = self.stopped() => None,
            done = work => Some(done),
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum Report {
    /// The conversation has the message, or is about to: `origin` is where this run starts in it.
    /// A core that starts later follows the run from there.
    HandedOver { engine_ref: String, origin: u64 },
    /// The engine has what the run started with.
    Heard,
    /// The conversation has what came on the way, by its wake-ups. What no engine took is told again.
    Took(Vec<i64>),
    /// The member's own words on what it is doing.
    /// Never its last ones: those are not progress, and may be a bare "done".
    Says(String),
    /// Everything the run used so far.
    Used(Tokens),
    /// It ran a command that speaks of a commit.
    Ran(Ran),
    /// It was stopped before it began: over for everyone, and what it was told counts as not told. The engine
    /// returns once nothing of it is left that could still work.
    Stopped,
}

/// A command a member ran, from when to when, and what it answered.
#[derive(Clone, Debug, PartialEq)]
pub struct Ran {
    pub command: String,
    pub answer: String,
    pub from: Ms,
    pub to: Ms,
}

pub type Boxed<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

pub trait Engine: Send + Sync {
    /// Until the run is over; an error is one the boss can read.
    fn run<'a>(
        &'a self,
        job: &'a Job,
        inbox: &'a mut Inbox,
        report: &'a (dyn Fn(Report) + Send + Sync),
    ) -> Boxed<'a, anyhow::Result<()>>;

    /// The session rests: frees what its process holds. The conversation stays. (`dir`: as in [`Job`])
    fn park<'a>(&'a self, dir: &'a Path, engine_ref: &'a str) -> Boxed<'a, ()>;

    /// The new conversation of a run whose core was killed before it heard of one ([`Report::HandedOver`]): one
    /// may have begun since the run did, or be about to. `None`: there is none, and none will come.
    fn begun<'a>(&'a self, _dir: &'a Path, _since: Ms) -> Boxed<'a, Option<String>> {
        Box::pin(async { None })
    }
}

/// The engine of each kind of member.
pub struct Engines {
    pub claude: Arc<dyn Engine>,
    pub codex: Arc<dyn Engine>,
    pub agy: Arc<dyn Engine>,
}

impl Engines {
    pub fn real() -> Self {
        Self {
            claude: Arc::new(claude::Claude::default()),
            codex: Arc::new(codex::Codex::default()),
            agy: Arc::new(agy::Agy::default()),
        }
    }

    pub fn of(&self, kind: contract::Engine) -> anyhow::Result<&Arc<dyn Engine>> {
        match kind {
            contract::Engine::Claude => Ok(&self.claude),
            contract::Engine::Agy => Ok(&self.agy),
            contract::Engine::Codex => Ok(&self.codex),
        }
    }
}
