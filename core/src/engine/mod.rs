//! Engines: how a run of a session goes on each CLI agent. An engine gets a [`Job`], tells what
//! happens through [`Report`]s, and returns when the run is over.

use std::path::PathBuf;
use std::pin::Pin;

use serde_json::Value;
use tokio::sync::mpsc::UnboundedReceiver;

use crate::contract::Tokens;

pub mod claude;
mod claude_config;
mod path;
mod transcript;

/// What a run needs.
pub struct Job {
    /// The session's own folder, for what an engine keeps.
    pub dir: PathBuf,
    /// The project's folder: where the member works.
    pub cwd: PathBuf,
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
    /// A run an earlier core started: only followed.
    Follow { engine_ref: String, origin: u64 },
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

#[derive(Clone, Debug, PartialEq)]
pub enum Report {
    /// The conversation has the message, or is about to: `origin` is where this run starts in it.
    /// A core that starts later follows the run from there.
    HandedOver { engine_ref: String, origin: u64 },
    /// The conversation has what came on the way, by its wake-ups. What no engine took is told again.
    Took(Vec<i64>),
    /// The member's own words on what it is doing.
    Says(String),
    /// Everything the run used so far.
    Used(Tokens),
}

pub type Boxed<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

pub trait Engine: Send + Sync {
    /// Until the run is over; an error is one the boss can read.
    fn run<'a>(
        &'a self,
        job: &'a Job,
        inbox: &'a mut UnboundedReceiver<Incoming>,
        report: &'a (dyn Fn(Report) + Send + Sync),
    ) -> Boxed<'a, anyhow::Result<()>>;

    /// The session rests: frees what its process holds. The conversation stays.
    fn park<'a>(&'a self, engine_ref: &'a str) -> Boxed<'a, ()>;
}
