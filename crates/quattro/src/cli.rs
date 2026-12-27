//! The `quattro` command line: agents (and the boss, from a terminal) talk
//! to the daemon through these commands. Identity comes from the
//! environment the daemon sets for agents; without it you act as the boss.

use std::io::{IsTerminal, Read};
use std::path::PathBuf;

use anyhow::{Context, Result, bail};
use clap::{Args, Parser, Subcommand};
use serde::de::DeserializeOwned;
use serde_json::{Value, json};

use crate::model::{BOSS, CARD_STATUSES, Card, FormerMember, Group, Member, Message};
use crate::prompts::{
    card_head, format_card, format_message, format_team_with, not_finished, not_linked, short_count, waits,
};

pub const DEFAULT_PORT: u16 = 47821;

#[derive(Parser)]
#[command(name = "quattro", version, about = "A group chat for a team of CLI coding agents")]
pub struct Cli {
    /// Group id or name (default: $QUATTRO_GROUP, or the only group)
    #[arg(long, short, global = true)]
    pub group: Option<String>,
    #[command(subcommand)]
    pub cmd: Cmd,
}

#[derive(Subcommand)]
pub enum Cmd {
    /// Run the daemon (the GUI starts it for you)
    Daemon {
        #[arg(long, env = "QUATTRO_PORT", default_value_t = DEFAULT_PORT)]
        port: u16,
        /// The most turns at once, whatever memory is free (a safety net: free memory decides how
        /// many run); 0 starts none
        #[arg(long, default_value_t = 64)]
        max_running: usize,
    },
    /// Hold an engine for the daemon (crate::engine::holder)
    #[command(hide = true)]
    Hold {
        file: PathBuf,
        #[arg(last = true)]
        engine: Vec<std::ffi::OsString>,
    },
    /// Post a message; `@name` inside the quotes wakes that member. The text: `--file PATH` (UTF-8), else the words given,
    /// else (none or `-`) stdin.
    Say {
        #[arg(long)]
        file: Option<PathBuf>,
        /// A file to post with the message (an image is shown in the chat); repeatable. A folder
        /// attaches every file in it; `*` and `?` in the file name pick matching files
        #[arg(long = "attach")]
        attach: Vec<PathBuf>,
        /// Lead only: also push it to the boss on the group's IM channel (WeChat …)
        #[arg(long)]
        im: bool,
        /// Lead only: send it to another group's lead (`NAME`, or `NAME@COMPUTER` on another
        /// computer; see `quattro groups`); repeatable or comma-separated. A copy stays here
        #[arg(long = "to", value_delimiter = ',')]
        to: Vec<String>,
        text: Vec<String>,
    },
    /// The groups a lead can write to with `quattro say --to` (here and on paired computers)
    Groups,
    /// Be woken later, then end your turn: at a time (`--in 20m`, `--at 14:30`) or when a command
    /// succeeds (`--when -- PROGRAM ARGS…`, checked every minute or `--every`). Without a note:
    /// list wake-ups (yours; the lead sees everyone's)
    Wake {
        /// from now: 90s, 20m, 2h, 1h30m
        #[arg(long = "in")]
        after: Option<String>,
        /// a time today (or tomorrow once it has passed): 14:30; or a date: 2026-12-13T09:00
        #[arg(long)]
        at: Option<String>,
        /// when the command after `--` exits with 0 (it runs as given, no shell; ask for one:
        /// `bash -c "…"`), in this folder
        #[arg(long)]
        when: bool,
        /// how often the condition is checked (default 1m)
        #[arg(long)]
        every: Option<String>,
        /// the card it is about (shown with it)
        #[arg(long)]
        card: Option<i64>,
        /// cancel a wake-up (yours; the lead: anyone's)
        #[arg(long)]
        cancel: Option<i64>,
        /// what you read when woken
        note: Option<String>,
        #[arg(last = true)]
        cmd: Vec<String>,
    },
    /// Run a heavy command (a build, a full test run, a browser) when it is its turn on this computer:
    /// two at a time over all projects, one while memory is short. Its output and exit code are the
    /// command's own. Without a command: who is running and waiting. A check (tests, lint, types) that
    /// passed on exactly these files, uncommitted ones included, only says so and is not run again
    Heavy {
        /// Run it even if it passed on these files before
        #[arg(long)]
        again: bool,
        #[arg(trailing_var_arg = true, allow_hyphen_values = true)]
        cmd: Vec<String>,
    },
    /// Ask the boss for a decision (lead only). It waits in the boss's open decisions until the boss answers.
    Ask {
        #[arg(long)]
        file: Option<PathBuf>,
        /// A file to show with the question (e.g. the options as images); repeatable
        #[arg(long = "attach")]
        attach: Vec<PathBuf>,
        /// Also push it to the boss on the group's IM channel (WeChat …)
        #[arg(long)]
        im: bool,
        /// One option (repeatable, lettered A, B, C … in order): the app shows them as buttons, and
        /// they are added to the text for apps and channels that show only text; then the text is
        /// just the question and what the boss needs to decide
        #[arg(long = "option")]
        options: Vec<String>,
        /// The letter of the option you recommend
        #[arg(long)]
        recommend: Option<String>,
        /// The task the question is about, shown on it until the boss answers (default: your one
        /// card in progress)
        #[arg(long, value_parser = card_id)]
        card: Option<i64>,
        text: Vec<String>,
    },
    /// Your task is finished. Wakes the thread's owner (in the Main thread: the lead), who closes it or
    /// sends it back
    Done {
        #[command(flatten)]
        said: SaidArgs,
        /// The task (default: your one card in progress)
        #[arg(long, value_parser = card_id)]
        card: Option<i64>,
        /// What you did not try. Commits, files and checks are added by Quattro
        #[arg(long)]
        not_tried: Option<String>,
    },
    /// Tick checkpoints of your task (its `- [ ]` lines) once they are true, so that people see how far
    /// it is. Wakes nobody
    Tick {
        /// Which, counted from 1; `quattro card show N` numbers them
        points: Vec<usize>,
        /// They are not true after all
        #[arg(long, requires = "points")]
        off: bool,
        /// One more checkpoint
        #[arg(long)]
        add: Option<String>,
        /// The task (default: your one card in progress)
        #[arg(long, value_parser = card_id)]
        card: Option<i64>,
    },
    /// Ask what you cannot go on without. Wakes the owner, or whom you
    /// name: `quattro question NAME "TEXT"`
    Question {
        #[command(flatten)]
        said: SaidArgs,
        #[arg(long, value_parser = card_id)]
        card: Option<i64>,
    },
    /// Answer a member's question. Wakes who asked
    Answer {
        /// The question's message
        #[arg(value_parser = message_id)]
        message: i64,
        #[command(flatten)]
        said: SaidArgs,
    },
    /// You are stuck, or the goal will be missed. Wakes the owner
    Problem {
        #[command(flatten)]
        said: SaidArgs,
        #[arg(long, value_parser = card_id)]
        card: Option<i64>,
    },
    /// Send a task back with what to change (owner only). Wakes who did it
    Back {
        #[arg(value_parser = card_id)]
        card: i64,
        #[command(flatten)]
        said: SaidArgs,
    },
    /// Progress in one line, shown on the thread. Wakes nobody
    Note {
        /// Not progress but your own note on a task, instead of the one before (known, decided, next
        /// step). It comes back when your memory is shortened or you start afresh on the task
        #[arg(long, conflicts_with = "attach")]
        keep: bool,
        /// The task a kept note is on. Default: the one you have in progress
        #[arg(long, value_parser = card_id, requires = "keep")]
        card: Option<i64>,
        /// Print the notes kept on your tasks in progress (run by a hook after a shortening)
        #[arg(long, hide = true, conflicts_with = "keep")]
        kept: bool,
        #[command(flatten)]
        said: SaidArgs,
    },
    /// Show messages you have not seen yet
    Read {
        /// Show history before this message id instead (does not mark anything read)
        #[arg(long)]
        before: Option<i64>,
        #[arg(long, default_value_t = 50)]
        limit: i64,
    },
    /// List team members and what they are doing
    Team {
        /// Dismissed members instead, who can be brought back (`quattro rejoin`)
        #[arg(long)]
        former: bool,
    },
    /// How the work stands: who is at work on what, who is free, what could start, what waits
    Now,
    /// Show the group's task board
    Board {
        /// Include done cards
        #[arg(long)]
        all: bool,
    },
    /// Create or update task cards
    #[command(subcommand)]
    Card(CardCmd),
    /// Write the whole way to the goal as linked steps in one text, and change it line by line (thread
    /// owner only). Without a text: the steps as they are now, in the same format
    #[command(after_help = crate::plan::HELP)]
    Plan {
        /// The text, or `-` for stdin (also read when something is piped in)
        #[arg(long)]
        file: Option<PathBuf>,
    },
    /// Integrate a reviewed card, close it, and clean up its branch and worktree
    Merge {
        #[arg(value_parser = card_id)]
        id: i64,
        /// Local source branch (default: q/<card>-<slug>)
        #[arg(long)]
        branch: Option<String>,
    },
    /// Your card's worktree: its branch `q/<card>-<slug>` checked out in `<repo>.worktrees/<card>-<slug>`
    /// (made when missing, from the primary checkout's branch; the names `quattro merge` cleans up).
    /// Prints the folder
    Worktree {
        #[arg(value_parser = card_id)]
        id: i64,
        /// The name after `<card>-` (default: from the card's title)
        #[arg(long)]
        slug: Option<String>,
    },
    /// Add a member to the team (lead only). Without a name it gets a free one
    Recruit {
        name: Option<String>,
        #[command(flatten)]
        cfg: MemberArgs,
    },
    /// Remove a member from the team (lead only)
    Dismiss { name: String },
    /// Bring a dismissed member back, with its role, setup and memory (lead only)
    Rejoin { name: String },
    /// What members left behind: processes still running on this computer (detected automatically),
    /// things registered with `add` (another computer, a folder), temp files. Without a
    /// subcommand: yours (the lead and the boss: everyone's)
    Leftover {
        #[command(subcommand)]
        cmd: Option<LeftoverCmd>,
        /// Only this member's
        #[arg(long)]
        member: Option<String>,
    },
    /// Group knowledge base (lasting group knowledge stored in Quattro — separate from project
    /// files in cwd): decisions, rules, taste, machine notes. Without a subcommand: the list,
    /// one line each
    #[command(visible_alias = "kb")]
    Lib {
        #[command(subcommand)]
        cmd: Option<LibCmd>,
    },
    /// Print detailed rules: board, worktree, recruit, usage
    Guide { topic: Option<String> },
    /// Usage from the user's own script, instead of an engine's report (`quattro guide usage`)
    Usage {
        #[command(subcommand)]
        cmd: UsageCmd,
    },
    /// A thread is one matter of the group, with a chat, board and wake-ups of its own. Without a
    /// subcommand: the group's threads
    Thread {
        #[command(subcommand)]
        cmd: Option<ThreadCmd>,
    },
    /// Show who you are acting as
    Whoami,
    /// List an engine's models and reasoning efforts (as the engine itself reports them)
    Models {
        /// claude, codex or agy
        engine: String,
        /// Ask the engine again instead of using the cached list
        #[arg(long)]
        refresh: bool,
    },
    /// Manage groups (boss)
    #[command(subcommand)]
    Group(GroupCmd),
    /// Change a member's name, title, engine, model, role or instructions (boss; the lead: its name)
    Configure {
        name: String,
        /// Another name for it: conversation, cards and turns go on under the new one
        #[arg(long)]
        rename: Option<String>,
        #[command(flatten)]
        cfg: MemberArgs,
    },
    /// Stop a member's running turn (boss)
    Stop { name: String },
    /// Run a failed or stopped member's pending messages again (boss)
    Retry { name: String },
    /// Reload your engine's MCP servers and skills (new ones you set up): after this turn you are
    /// woken again with them, conversation kept. The lead may name a member: it reloads at its next
    /// turn
    Reload { name: Option<String> },
}

/// What is said along with a change of the work.
#[derive(clap::Args)]
pub struct SaidArgs {
    #[arg(long)]
    file: Option<PathBuf>,
    /// A file to show with it; repeatable
    #[arg(long = "attach")]
    attach: Vec<PathBuf>,
    text: Vec<String>,
}

#[derive(Subcommand)]
pub enum CardCmd {
    /// Add a card
    Add {
        title: String,
        /// Assignee, notified with the new card number when work can start
        #[arg(long)]
        to: Option<String>,
        #[arg(long, default_value = "")]
        body: String,
        /// Make it a subtask of this card
        #[arg(long, value_parser = card_id)]
        parent: Option<i64>,
        /// Cards it waits on (comma-separated)
        #[arg(long, value_delimiter = ',', value_parser = card_id)]
        after: Vec<i64>,
    },
    /// Show one card: its parent, subtasks, what it waits on and what waits on it
    Show {
        #[arg(value_parser = card_id)]
        id: i64,
    },
    /// Move a card: todo, doing, done (done: the lead, or its assignee when there is nothing to merge)
    Move {
        #[arg(value_parser = card_id)]
        id: i64,
        status: String,
        /// Close it although its branch holds work that is not merged or not committed
        #[arg(long)]
        force: bool,
    },
    /// Give a card up (thread owner only): it closes, but is not finished work. What waited on it waits
    /// on what it waited on. `card move ID todo` takes it up again
    Drop {
        #[arg(value_parser = card_id)]
        id: i64,
        /// Why
        #[arg(required = true)]
        reason: Vec<String>,
    },
    /// Set or clear a flag: blocked, needs
    Flag {
        #[arg(value_parser = card_id)]
        id: i64,
        flag: String,
        /// Clear the flag instead of setting it
        #[arg(long)]
        off: bool,
    },
    /// Assign a card ("" unassigns)
    Assign {
        #[arg(value_parser = card_id)]
        id: i64,
        name: String,
        /// Handing it back: what you did not try. Commits, files and checks are added by Quattro
        #[arg(long)]
        not_tried: Option<String>,
    },
    /// Edit a card's title, body or parent
    Edit {
        #[arg(value_parser = card_id)]
        id: i64,
        #[arg(long)]
        title: Option<String>,
        #[arg(long)]
        body: Option<String>,
        /// Make it a subtask of this card ("" makes it a card of its own again)
        #[arg(long)]
        parent: Option<String>,
    },
    /// Make a card wait on others: its assignee hears which are not finished, and when the last is
    Link {
        #[arg(value_parser = card_id)]
        id: i64,
        /// Cards it waits on (comma-separated)
        #[arg(long, required = true, value_delimiter = ',', value_parser = card_id)]
        after: Vec<i64>,
    },
    /// A card no longer waits on these
    Unlink {
        #[arg(value_parser = card_id)]
        id: i64,
        /// Cards it no longer waits on (comma-separated)
        #[arg(long, required = true, value_delimiter = ',', value_parser = card_id)]
        after: Vec<i64>,
    },
}

#[derive(Subcommand)]
pub enum ThreadCmd {
    /// Give the thread you are in a title (lead only)
    Title { title: Vec<String> },
    /// Open a thread in any project (lead only), from a message of the boss's
    /// (`thread open MESSAGE "TITLE"`) or in your own words (`thread open "TITLE" --goal …`)
    Open {
        /// The message (optional), then the title
        #[arg(required = true)]
        what: Vec<String>,
        /// What is true when it is done, and all its owner needs to know
        #[arg(long, default_value = "")]
        goal: String,
        /// Who answers for it (default: you)
        #[arg(long)]
        owner: Option<String>,
        /// Threads it waits on (comma-separated)
        #[arg(long, value_delimiter = ',', value_parser = message_id)]
        after: Vec<i64>,
        /// Tasks (cards) of this chat that go with it (comma-separated)
        #[arg(long, value_delimiter = ',', value_parser = card_id)]
        cards: Vec<i64>,
    },
    /// Pass a message of the boss's on to an open thread (lead only)
    Pass {
        #[arg(value_parser = message_id)]
        message: i64,
        #[arg(value_parser = message_id)]
        thread: i64,
    },
    /// You cannot tell where a message of the boss's belongs (lead only). The app shows the boss these threads and a new one under it; a click moves it there, without you
    Which {
        #[arg(value_parser = message_id)]
        message: i64,
        /// One to three open threads, the likeliest first
        #[arg(required = true, value_parser = message_id)]
        threads: Vec<i64>,
        /// The new thread, if it is none of them: its title …
        #[arg(long, default_value = "")]
        title: String,
        /// … what is true when it is done …
        #[arg(long, default_value = "")]
        goal: String,
        /// … and who answers for it (default: you)
        #[arg(long)]
        owner: Option<String>,
    },
    /// Say what this thread is for (owner)
    Goal {
        #[arg(required = true)]
        goal: Vec<String>,
        /// Another thread (lead)
        #[arg(long, value_parser = message_id)]
        thread: Option<i64>,
    },
    /// Somebody else answers for this thread from now on (owner). They are told
    Owner {
        name: String,
        /// Another thread (lead)
        #[arg(long, value_parser = message_id)]
        thread: Option<i64>,
    },
    /// The threads this one waits on, all of them; its owner is woken when the last is done. Without any: none
    After {
        #[arg(value_delimiter = ',', value_parser = message_id)]
        after: Vec<i64>,
        /// Another thread (lead)
        #[arg(long, value_parser = message_id)]
        thread: Option<i64>,
    },
    /// Close the thread you are in with what came of it, in one line (lead only): nothing goes on in
    /// it until the boss reopens it. Refused while the boss has an open question there
    Close {
        #[arg(required = true)]
        result: Vec<String>,
        /// Close it although cards are open (they stay as they are), members are at work (they stop)
        /// or work is not merged or not committed (it stays where it is)
        #[arg(long)]
        force: bool,
    },
}

#[derive(Subcommand)]
pub enum LeftoverCmd {
    /// Register something you started that keeps running or stays, where Quattro cannot see it
    /// (another computer, a login item, files outside your temp folder)
    Add {
        /// What it is
        what: String,
        /// Where it is (a computer, a folder)
        #[arg(long = "where", default_value = "")]
        place: String,
        /// How to remove it, so anyone can
        #[arg(long, default_value = "")]
        undo: String,
        #[arg(long, value_parser = card_id)]
        card: Option<i64>,
    },
    /// It is still needed: say why (`p<PID>` for a process, else the registered id)
    Keep { id: String, why: Vec<String> },
    /// You removed it (a registered id)
    Clear { id: String },
    /// Stop a process left running, with everything it started (`p<PID>`)
    Stop { id: String },
}

#[derive(Subcommand)]
pub enum UsageCmd {
    /// Report the engine's usage with this script from now on (kept in Quattro's settings.json), and
    /// run it once
    Set { engine: String, script: PathBuf },
    /// Run the engine's script once: what Quattro read from it, or what is wrong
    Check { engine: String },
    /// Go back to the engine's own report
    Unset { engine: String },
}

#[derive(Subcommand)]
pub enum LibCmd {
    /// Print documents (and where each is on disk)
    Read {
        #[arg(required = true)]
        names: Vec<String>,
    },
    /// Which documents mention all these words, with the lines that do
    Search {
        #[arg(required = true)]
        words: Vec<String>,
    },
    /// Add a new document (refused if the name is taken). The text: --file PATH, else stdin.
    /// `rules/taste` is stored as `rules/taste.md`; another extension (a .png) stores the file as it is
    Add {
        name: String,
        /// One line on what it holds (required for a Markdown document)
        #[arg(long)]
        summary: Option<String>,
        #[arg(long)]
        file: Option<PathBuf>,
    },
    /// Replace a document (the old version is kept). The text: --file PATH, else stdin; with only
    /// --summary, the text stays
    Update {
        name: String,
        #[arg(long)]
        summary: Option<String>,
        #[arg(long)]
        file: Option<PathBuf>,
    },
    /// Move or rename a library document, including its earlier versions
    #[command(alias = "mv")]
    Move { from: String, to: String },
    /// Remove a document (it stays restorable in the app)
    Rm { name: String },
}

/// A card id as written anywhere: `12`, `#12`, `card-12`, `#card-12`.
pub(crate) fn card_id(s: &str) -> Result<i64, String> {
    let t = s.trim();
    let t = t.strip_prefix('#').unwrap_or(t);
    let t = t.strip_prefix("card-").unwrap_or(t);
    t.parse().map_err(|_| format!("{s:?} is not a card id (e.g. 12 or #card-12)"))
}

/// A message or thread number as written anywhere: `12`, `#12`.
fn message_id(s: &str) -> Result<i64, String> {
    let t = s.trim();
    t.strip_prefix('#').unwrap_or(t).parse().map_err(|_| format!("{s:?} is not a number (e.g. 12 or #12)"))
}

#[derive(Subcommand)]
pub enum GroupCmd {
    /// List groups
    List,
    /// Create a group for a project directory, with its lead
    Create {
        name: String,
        #[arg(long)]
        cwd: String,
        #[command(flatten)]
        lead: MemberArgs,
    },
}

#[derive(Args, Default)]
pub struct MemberArgs {
    /// claude, codex or agy
    #[arg(long)]
    pub engine: Option<String>,
    /// Its job in one or two words, shown beside the name (Backend, Design, Testing)
    #[arg(long)]
    pub title: Option<String>,
    /// One line: what this member does
    #[arg(long)]
    pub role: Option<String>,
    /// Model id from `quattro models ENGINE` ("" = the engine's default)
    #[arg(long)]
    pub model: Option<String>,
    /// Reasoning effort from `quattro models ENGINE` ("" = the model's default)
    #[arg(long)]
    pub effort: Option<String>,
    /// Standing instructions the member always sees
    #[arg(long)]
    pub instructions: Option<String>,
}

impl MemberArgs {
    fn json(&self) -> Value {
        json!({ "engine": self.engine, "title": self.title, "role": self.role, "model": self.model, "effort": self.effort, "instructions": self.instructions })
    }
}

// ---------------------------------------------------------------- client

/// Whether a quattro daemon answers at a local URL (its open `/api/health`, asked without the
/// token, which goes only to a daemon).
fn daemon_at(url: &str) -> bool {
    let agent: ureq::Agent =
        ureq::Agent::config_builder().timeout_global(Some(std::time::Duration::from_secs(2))).build().into();
    agent
        .get(format!("{url}/api/health"))
        .call()
        .ok()
        .and_then(|mut r| r.body_mut().read_json::<Value>().ok())
        .is_some_and(|h| h["ok"] == true)
}

/// The address a member was given, unless no daemon answers there any more: a session started
/// before its daemon moved (a new one could not have the port) then reaches the daemon of its home
/// where that one wrote it is now. A daemon answering at the given address is always kept (a test
/// daemon given by its URL is never swapped for the home's).
fn given_or_moved(given: String, published: Option<u16>, daemon_at: impl Fn(&str) -> bool) -> String {
    if daemon_at(&given) {
        return given;
    }
    match published.map(|p| format!("http://127.0.0.1:{p}")) {
        Some(now) if now != given.trim_end_matches('/') && daemon_at(&now) => now,
        _ => given,
    }
}

struct Client {
    base: String,
    agent: ureq::Agent,
    /// `Bearer <token>` (crate::auth): $QUATTRO_TOKEN (agents), else the daemon's token file
    auth: String,
}

impl Client {
    fn new() -> Self {
        // members are given the address; else the port asked for, the one the daemon wrote
        // (it may not have had the usual one: crate::address), the usual one
        let published = || crate::home().ok().and_then(|h| crate::address::published(&h));
        let base = match std::env::var("QUATTRO_URL") {
            Ok(url) => given_or_moved(url, published(), daemon_at),
            Err(_) => {
                let port = std::env::var("QUATTRO_PORT").ok().and_then(|p| p.parse().ok()).or_else(published);
                format!("http://127.0.0.1:{}", port.unwrap_or(DEFAULT_PORT))
            }
        };
        // a daemon that takes no connection, or sends nothing for this long, is not waited on
        // for good (a command may take minutes: a merge; nothing coming at all is a hang)
        let stuck = Some(std::time::Duration::from_secs(10 * 60));
        let agent = ureq::Agent::config_builder()
            .http_status_as_error(false)
            .timeout_connect(Some(std::time::Duration::from_secs(10)))
            .timeout_per_read(stuck)
            .timeout_per_write(stuck)
            .build()
            .into();
        let token = std::env::var(crate::auth::ENV)
            .ok()
            .filter(|t| !t.is_empty())
            .or_else(|| crate::home().ok().and_then(|h| crate::auth::read(&h)))
            .unwrap_or_default();
        Self { base, agent, auth: format!("Bearer {token}") }
    }

    fn send(&self, method: &str, path: &str, body: Option<Value>) -> Result<String> {
        let url = format!("{}{path}", self.base);
        let res = match (method, body) {
            ("GET", _) => self.agent.get(&url).header("authorization", &self.auth).call(),
            ("DELETE", _) => self.agent.delete(&url).header("authorization", &self.auth).call(),
            ("POST", b) => self.agent.post(&url).header("authorization", &self.auth).send_json(b.unwrap_or(json!({}))),
            ("PATCH", b) => {
                self.agent.patch(&url).header("authorization", &self.auth).send_json(b.unwrap_or(json!({})))
            }
            _ => unreachable!(),
        };
        let mut res = res.map_err(|e| anyhow::anyhow!("cannot reach the quattro daemon at {}: {e}", self.base))?;
        let status = res.status();
        // (ureq stops at 10 MiB by default; a page of messages is up to crate::app::READ_BYTES of
        // text, which JSON escaping can make several times larger)
        let text = res.body_mut().with_config().limit(64 << 20).read_to_string()?;
        if !status.is_success() {
            let msg = serde_json::from_str::<Value>(&text)
                .ok()
                .and_then(|v| v["error"].as_str().map(String::from))
                .unwrap_or(text);
            bail!("{msg}");
        }
        Ok(text)
    }

    fn json<T: DeserializeOwned>(&self, method: &str, path: &str, body: Option<Value>) -> Result<T> {
        Ok(serde_json::from_str(&self.send(method, path, body)?)?)
    }

    /// Posts raw bytes (an attachment).
    fn upload(&self, path: &str, body: impl ureq::AsSendBody) -> Result<Value> {
        let url = format!("{}{path}", self.base);
        let mut res = self
            .agent
            .post(&url)
            .header("content-type", "application/octet-stream")
            .header("authorization", &self.auth)
            .send(body)
            .map_err(|e| anyhow::anyhow!("cannot reach the quattro daemon at {}: {e}", self.base))?;
        let status = res.status();
        let text = res.body_mut().read_to_string()?;
        if !status.is_success() {
            let msg = serde_json::from_str::<Value>(&text)
                .ok()
                .and_then(|v| v["error"].as_str().map(String::from))
                .unwrap_or(text);
            bail!("{msg}");
        }
        Ok(serde_json::from_str(&text)?)
    }
}

/// Copies files into the group's attachments (as the boss's uploads are) and returns their paths.
fn upload(ctx: &Ctx, files: &[PathBuf]) -> Result<Vec<String>> {
    files
        .iter()
        .map(|f| {
            let file = std::fs::File::open(f).with_context(|| format!("reading {}", f.display()))?;
            let name = f.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "file".into());
            let v = ctx.client.upload(&ctx.path(&format!("/attachments?name={}", urlencode(&name))), file)?;
            v["path"].as_str().map(String::from).context("the daemon kept no path for the attachment")
        })
        .collect()
}

/// One wake-up: `#3 otto at 12:20: check the CI` or `#4 otto when `cmd` (every 60s, 3 checks, last exit 1): …`.
fn wake_line(w: &Value) -> String {
    let s = |k: &str| w[k].as_str().unwrap_or("").to_string();
    let when = match w["due_at"].as_str() {
        Some(t) => format!("at {}", short_time(t)),
        None => {
            let cmd: Vec<&str> = w["cmd"].as_array().into_iter().flatten().filter_map(|x| x.as_str()).collect();
            let last = w["last_code"].as_i64().map(|c| format!(", last exit {c}")).unwrap_or_default();
            format!("when `{}` (every {}s, {} checks{last})", cmd.join(" "), w["every"], w["checks"])
        }
    };
    let card = w["card"].as_i64().map(|c| format!(" #card-{c}")).unwrap_or_default();
    format!("#{} {} {when}{card}: {}", w["id"], s("member"), s("note"))
}

/// `90s`, `20m`, `2h`, `1h30m` → seconds.
fn duration(s: &str) -> Result<i64> {
    let (mut total, mut num) = (0i64, String::new());
    for ch in s.trim().chars() {
        if ch.is_ascii_digit() {
            num.push(ch);
            continue;
        }
        let n: i64 = num.parse().map_err(|_| anyhow::anyhow!("not a duration: {s} (e.g. 90s, 20m, 1h30m)"))?;
        total += n * match ch {
            's' => 1,
            'm' => 60,
            'h' => 3600,
            'd' => 86400,
            _ => bail!("not a duration: {s} (e.g. 90s, 20m, 1h30m)"),
        };
        num.clear();
    }
    if !num.is_empty() || total <= 0 {
        bail!("not a duration: {s} (e.g. 90s, 20m, 1h30m)");
    }
    Ok(total)
}

/// `14:30` (today, or tomorrow once it has passed) or `2026-12-13T09:00` (local time).
fn at_time(s: &str) -> Result<chrono::DateTime<chrono::Local>> {
    use chrono::{Local, NaiveDateTime, NaiveTime, TimeZone};
    let local = |n: NaiveDateTime| Local.from_local_datetime(&n).earliest().context("no such local time");
    if let Ok(t) = NaiveTime::parse_from_str(s.trim(), "%H:%M") {
        let today = local(Local::now().date_naive().and_time(t))?;
        return Ok(if today > Local::now() { today } else { today + chrono::Duration::days(1) });
    }
    for f in ["%Y-%m-%dT%H:%M", "%Y-%m-%d %H:%M", "%Y-%m-%dT%H:%M:%S"] {
        if let Ok(n) = NaiveDateTime::parse_from_str(s.trim(), f) {
            return local(n);
        }
    }
    bail!("not a time: {s} (e.g. 14:30 or 2026-12-13T09:00)")
}

/// `--attach` as given: a folder means every file in it, `*`/`?` in the last part pick files.
fn expand(paths: &[PathBuf]) -> Result<Vec<PathBuf>> {
    let mut out = vec![];
    for p in paths {
        if p.is_dir() {
            let mut files: Vec<PathBuf> =
                std::fs::read_dir(p)?.flatten().map(|e| e.path()).filter(|f| f.is_file()).collect();
            files.sort();
            out.extend(files);
            continue;
        }
        let name = p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        if !name.contains(['*', '?']) {
            out.push(p.clone());
            continue;
        }
        let dir = p.parent().filter(|d| !d.as_os_str().is_empty()).unwrap_or(std::path::Path::new("."));
        let mut files: Vec<PathBuf> = std::fs::read_dir(dir)?
            .flatten()
            .filter(|e| e.path().is_file() && wildcard(&name, &e.file_name().to_string_lossy()))
            .map(|e| e.path())
            .collect();
        if files.is_empty() {
            bail!("no file matches {}", p.display());
        }
        files.sort();
        out.extend(files);
    }
    Ok(out)
}

/// `*` (any run) and `?` (one character) against a whole name.
fn wildcard(pattern: &str, name: &str) -> bool {
    let (p, n): (Vec<char>, Vec<char>) = (pattern.chars().collect(), name.chars().collect());
    let (mut i, mut j, mut star, mut mark) = (0, 0, None, 0);
    while j < n.len() {
        if i < p.len() && (p[i] == '?' || p[i] == n[j]) {
            i += 1;
            j += 1;
        } else if i < p.len() && p[i] == '*' {
            star = Some(i);
            mark = j;
            i += 1;
        } else if let Some(s) = star {
            i = s + 1;
            mark += 1;
            j = mark;
        } else {
            return false;
        }
    }
    p[i..].iter().all(|c| *c == '*')
}

/// Resolve all inline files before uploading attachments or posting to any destination.
fn message_parts(
    ctx: &Ctx,
    file: Option<PathBuf>,
    words: Vec<String>,
    attach: &[PathBuf],
) -> Result<(String, Vec<String>)> {
    let files = expand(attach)?;
    let text = if !files.is_empty() && file.is_none() && words.is_empty() {
        String::new() // attachment-only message: do not wait on stdin
    } else {
        let text = text_arg(file, words)?;
        crate::attachments::caller_links(&text, std::path::Path::new("."))?
    };
    Ok((text, upload(ctx, &files)?))
}

/// Who the caller is and which group it acts in.
/// The environment variable that shows the CLI runs inside an AI agent's session (Claude Code,
/// Codex, Antigravity), if one does.
fn agent_session() -> Option<String> {
    std::env::vars_os().filter_map(|(k, _)| k.into_string().ok()).find(|k| {
        k == "CLAUDECODE" || k.starts_with("CODEX_") || k.starts_with("AGY_") || k.starts_with("ANTIGRAVITY_")
    })
}

/// Who the CLI acts as: `$QUATTRO_MEMBER`, else the boss. An agent's session never becomes the
/// boss by accident: members are given their name, so one without it (a session that lost its
/// environment) is refused unless `QUATTRO_MEMBER=boss` asks for the boss on purpose.
fn identity(member: Option<String>, agent: Option<String>) -> Result<String> {
    match (member.filter(|m| !m.is_empty()), agent) {
        (Some(m), _) => Ok(m),
        (None, None) => Ok(BOSS.into()),
        (None, Some(var)) => bail!(
            "QUATTRO_MEMBER is not set, and this runs in an agent's session ({var} is set): not acting as the boss. \
             Members get QUATTRO_MEMBER from Quattro; set QUATTRO_MEMBER=<your name>, or QUATTRO_MEMBER=boss to act as the boss on purpose"
        ),
    }
}

struct Ctx {
    client: Client,
    me: String,
    group: String,
}

impl Ctx {
    fn new(group: Option<String>) -> Result<Self> {
        let client = Client::new();
        let me = identity(std::env::var("QUATTRO_MEMBER").ok(), agent_session())?;
        let group = match group.or_else(|| std::env::var("QUATTRO_GROUP").ok()) {
            Some(g) => g,
            None => {
                let groups: Vec<Group> = client.json("GET", "/api/groups", None)?;
                match groups.as_slice() {
                    [only] => only.id.to_string(),
                    [] => bail!("there are no groups yet; create one with `quattro group create`"),
                    _ => bail!("several groups exist; pick one with --group"),
                }
            }
        };
        let mut ctx = Self { client, me, group };
        // a member renamed during its turn still has the earlier name in its environment
        if ctx.me != BOSS
            && let Ok(m) =
                ctx.client.json::<Member>("GET", &ctx.path(&format!("/members/{}", urlencode(&ctx.me))), None)
        {
            ctx.me = m.name;
        }
        Ok(ctx)
    }

    fn path(&self, rest: &str) -> String {
        format!("/api/groups/{}{rest}", urlencode(&self.group))
    }
}

/// Says what speaks against a member's name (it is kept: whoever chose it decides).
fn name_note(ctx: &Ctx, name: &str) {
    let path = ctx.path(&format!("/names?like={0}&except={0}", urlencode(name)));
    let Ok(n) = ctx.client.json::<crate::names::Names>("GET", &path, None) else { return };
    let free = n.suggested.join(", ");
    if let Some(other) = n.alike {
        println!("note: {name} is easily taken for {other}; free names: {free}");
    } else if n.model {
        println!("note: {name} is the name of a model or product; free names: {free}");
    }
}

/// Before something is closed: what of its work is not merged or not committed. That stops it once;
/// `force` says it is known. What is no reason to stop is returned, to be said afterwards.
fn before_closing(ctx: &Ctx, card: Option<i64>, what: &str, force: bool) -> Result<Vec<String>> {
    let query = card.map(|c| format!("?card={c}")).unwrap_or_default();
    // (not knowing is no reason to stop)
    let left: crate::facts::Left =
        ctx.client.json("GET", &ctx.path(&format!("/left{query}")), None).unwrap_or_default();
    if left.unfinished && !force {
        bail!(
            "{what} is not closed yet, because work is left:\n  - {}\nCommit and merge it (`quattro merge CARD`), or, if \
             it is meant to stay like this, run the same command with --force.",
            left.lines.join("\n  - ")
        );
    }
    Ok(left.lines)
}

fn say_left(lines: &[String]) {
    for l in lines {
        println!("left as it is: {l}");
    }
}

/// Says something about the work (crate::work).
fn say_step(ctx: &Ctx, said: SaidArgs, step: Value) -> Result<()> {
    post_step(ctx, said, step, None, None)
}

fn post_step(ctx: &Ctx, said: SaidArgs, step: Value, not_tried: Option<String>, to: Option<&str>) -> Result<()> {
    let note = step["kind"] == "note";
    let (text, attachments) = message_parts(ctx, said.file, said.text, &said.attach)?;
    let text = to_whom(to, text);
    let body =
        json!({ "sender": ctx.me, "text": text, "attachments": attachments, "step": step, "not_tried": not_tried });
    let v: Value = ctx.client.json("POST", &ctx.path("/messages"), Some(body))?;
    let card = v["meta"]["step"]["card"].as_i64().map(|c| format!(" on #card-{c}")).unwrap_or_default();
    println!("posted #{}{card}{}", v["id"], if note { String::new() } else { reached(&v) });
    print!("{}{}{}", could_ask(&v), known(&v), not_ticked(&v));
    Ok(())
}

/// What Quattro added to a task handed in, as its owner reads it.
fn known(v: &Value) -> String {
    let lines: Vec<&str> = v["meta"]["facts"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
    if lines.is_empty() { String::new() } else { format!("the owner also reads:\n  - {}\n", lines.join("\n  - ")) }
}

/// The checkpoints not ticked of a task handed in: said, not refused.
fn not_ticked(v: &Value) -> String {
    let lines: Vec<&str> = v["not_ticked"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
    if lines.is_empty() {
        return String::new();
    }
    let tick = format!("quattro tick N --card {}", v["meta"]["step"]["card"]);
    format!("not ticked (`{tick}` for what is true):\n  {}\n", lines.join("\n  "))
}

/// Whom a message reaches, in the words of its receipt. A shell can take a name away (PowerShell
/// reads a bare `@name` as a variable), and only the sender can tell that somebody is missing.
fn reached(v: &Value) -> String {
    let names =
        |key: &str| -> Vec<&str> { v[key].as_array().into_iter().flatten().filter_map(Value::as_str).collect() };
    let (now, later) = (names("wakes"), names("later"));
    let mut out = String::new();
    if !now.is_empty() {
        out += &format!(", wakes {}", now.join(", "));
    }
    if !later.is_empty() {
        out += &format!(", reaches {} when next woken, in 10 minutes at the latest", later.join(", "));
    }
    if out.is_empty() {
        out += ", wakes nobody";
        // (one for the boss is read in the app)
        if !v["mentions"].as_array().is_some_and(|m| m.iter().any(|n| n == BOSS)) {
            out += " (name somebody with \"@name\" inside the quotes)";
        }
    }
    out
}

/// What the boss gets when the one who answers for a thread names them in a plain message.
fn could_ask(v: &Value) -> &'static str {
    if v["could_ask"] == true {
        "this reaches the boss as an ordinary message; a question with choices to click is `quattro ask`\n"
    } else {
        ""
    }
}

/// `quattro question NAME "TEXT"`: a member's name as an argument of its own, before the text.
fn named_first(ctx: &Ctx, words: Vec<String>, file: bool) -> (Option<String>, Vec<String>) {
    if words.len() != if file { 1 } else { 2 } {
        return (None, words);
    }
    let team: Vec<Member> = ctx.client.json("GET", &ctx.path("/members"), None).unwrap_or_default();
    let names: Vec<&str> = team.iter().map(|m| m.name.as_str()).collect();
    split_name(&names, words, file)
}

fn split_name(names: &[&str], mut words: Vec<String>, file: bool) -> (Option<String>, Vec<String>) {
    let is_name = words.first().is_some_and(|w| names.contains(&w.trim_start_matches('@')));
    // (two words of a sentence without quotes stay one: "ada agrees")
    let text = file || words.get(1).is_some_and(|t| t == "-" || t.trim().contains(char::is_whitespace));
    if !is_name || !text {
        return (None, words);
    }
    let name = words.remove(0);
    (Some(name.trim_start_matches('@').to_string()), words)
}

fn to_whom(name: Option<&str>, text: String) -> String {
    match name {
        Some(n) if !crate::model::parse_mentions(&text).iter().any(|m| m == n) => format!("@{n} {text}"),
        _ => text,
    }
}

/// Changes what a thread is for, who answers for it or what it waits on.
fn thread_work(ctx: &Ctx, thread: Option<i64>, mut body: Value) -> Result<()> {
    body["by"] = json!(ctx.me);
    let path = thread.map_or_else(|| ctx.path("/work"), |t| format!("/api/groups/{t}/work"));
    let w: Value = ctx.client.json("PATCH", &path, Some(body))?;
    println!(
        "owner {} · {} · goal: {}",
        w["owner"].as_str().unwrap_or("?"),
        w["state"].as_str().unwrap_or("?"),
        w["goal"]
    );
    Ok(())
}

/// A thread in one line: its number, title and where it stands.
fn format_thread(t: &Value) -> String {
    let names = |k: &str| -> Vec<&str> { t[k].as_array().into_iter().flatten().filter_map(Value::as_str).collect() };
    let state = if t["closed_at"].is_string() {
        format!("closed{}", t["result"].as_str().map(|r| format!(": {r}")).unwrap_or_default())
    } else {
        let mut parts = vec![];
        parts.extend(t["work"]["owner"].as_str().map(|o| format!("owner {o}")));
        parts.extend(t["work"]["state"].as_str().map(str::to_string));
        parts.extend((!names("at_work").is_empty()).then(|| format!("at work: {}", names("at_work").join(", "))));
        parts.extend((!names("waited_for").is_empty()).then(|| format!("waiting: {}", names("waited_for").join(", "))));
        parts.extend(t["waiting"].as_i64().filter(|n| *n > 0).map(|n| format!("{n} open questions to the boss")));
        if parts.is_empty() { "at rest".into() } else { parts.join(" · ") }
    };
    format!("#{} {} · {state}", t["id"], t["title"].as_str().unwrap_or_default())
}

fn urlencode(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

// ---------------------------------------------------------------- commands

fn usage(c: &Client, cmd: &UsageCmd) -> Result<()> {
    let (UsageCmd::Set { engine, .. } | UsageCmd::Check { engine } | UsageCmd::Unset { engine }) = cmd;
    if !crate::model::ENGINES.contains(&engine.as_str()) {
        bail!("unknown engine {engine} (use {})", crate::model::ENGINES.join(", "));
    }
    let settings: Value = c.json("GET", "/api/usage", None)?;
    let file = PathBuf::from(settings["path"].as_str().context("the daemon is older than this command")?);
    let write = |script: Option<&str>| {
        crate::settings_file::set_usage_script(&file, engine, script)
            .map_err(|e| anyhow::anyhow!("{} was not changed: {e}", file.display()))
    };
    match cmd {
        UsageCmd::Set { script, .. } => {
            let script = std::path::absolute(script)?;
            if !script.is_file() {
                bail!("{} was not found", script.display());
            }
            write(Some(&script.to_string_lossy()))?;
            println!("{} now names it", file.display());
        }
        UsageCmd::Unset { .. } => {
            write(None)?;
            println!("{engine}: no usage script any more");
            return Ok(());
        }
        UsageCmd::Check { .. } => {}
    }
    // (read again: it may have been written just now)
    let settings: Value = c.json("GET", "/api/usage", None)?;
    if let Some(e) = settings["error"]["error"].as_str() {
        bail!("{e}\n(the file: {})", settings["path"].as_str().unwrap_or("settings.json"));
    }
    let q: Value = c.json("POST", &format!("/api/usage/{engine}/check"), None)?;
    if let Some(e) = q["error"]["error"].as_str() {
        bail!("{e}");
    }
    for line in usage_lines(&q) {
        println!("{line}");
    }
    Ok(())
}

/// An engine's usage as `quattro usage check` prints it.
fn usage_lines(q: &Value) -> Vec<String> {
    let plan = q["plan"].as_str().map(|p| format!(" · plan {p}")).unwrap_or_default();
    let mut lines = vec![format!("{}{plan}: the script works", q["engine"].as_str().unwrap_or("?"))];
    let windows = q["windows"].as_array().cloned().unwrap_or_default();
    for w in &windows {
        let unit = w["unit"].as_str().unwrap_or("");
        let mut parts: Vec<String> = w["used_pct"].as_i64().map(|p| format!("{p}% used")).into_iter().collect();
        if unit != "percent" {
            let amounts = ["used", "limit", "remaining"];
            let said = amounts.iter().filter_map(|k| Some(format!("{k} {}", w[*k].as_f64()?)));
            parts.push(format!("{} ({unit})", said.collect::<Vec<_>>().join(", ")));
        }
        parts.extend(w["resets_at"].as_str().map(|t| format!("resets {t}")));
        let model = w["group"].as_str().map(|m| format!("{m}, ")).unwrap_or_default();
        lines.push(format!("  {model}{}: {}", w["window"].as_str().unwrap_or("?"), parts.join(" · ")));
    }
    if windows.is_empty() {
        lines.push("  it names no limits: nothing is shown".into());
    }
    if q["limited"] == true {
        lines.push("  used up: members on it are shown as such, and their lead is told".into());
    }
    lines
}

pub fn run(cli: Cli) -> Result<()> {
    if let Cmd::Group(GroupCmd::List) = cli.cmd {
        let groups: Vec<Group> = Client::new().json("GET", "/api/groups", None)?;
        for g in groups {
            println!("{}  {}  {}", g.id, g.name, g.cwd);
        }
        return Ok(());
    }
    if let Cmd::Group(GroupCmd::Create { name, cwd, lead }) = &cli.cmd {
        let g: Group = Client::new().json(
            "POST",
            "/api/groups",
            Some(json!({ "name": name, "cwd": cwd, "lead": lead.json() })),
        )?;
        println!("created group {} ({}) at {}", g.id, g.name, g.cwd);
        return Ok(());
    }

    // (no daemon, no group: anyone on this computer)
    if let Cmd::Heavy { cmd, again } = &cli.cmd {
        let home = crate::home()?;
        if cmd.is_empty() {
            println!("{}", crate::heavy::show(&home)?);
            return Ok(());
        }
        let var = |name: &str| std::env::var(name).unwrap_or_default();
        std::process::exit(crate::heavy::run(&home, &var("QUATTRO_GROUP"), &var("QUATTRO_MEMBER"), cmd, *again)?);
    }

    // Model lists belong to an engine, not a group.
    if let Cmd::Models { engine, refresh } = &cli.cmd {
        let (engine, refresh) = (engine.clone(), *refresh);
        let c = Client::new();
        let list: Vec<Value> = c.json(
            "GET",
            &format!("/api/engines/{engine}/models{}", if refresh { "?refresh=true" } else { "" }),
            None,
        )?;
        for m in list {
            let efforts: Vec<&str> =
                m["efforts"].as_array().map(|a| a.iter().filter_map(Value::as_str).collect()).unwrap_or_default();
            println!(
                "{}{}\t{}\tefforts: {}",
                m["id"].as_str().unwrap_or_default(),
                if m["default"] == true { " (default)" } else { "" },
                m["label"].as_str().unwrap_or_default(),
                if efforts.is_empty() { "-".to_string() } else { efforts.join(" ") },
            );
        }
        return Ok(());
    }

    // So does its usage.
    if let Cmd::Usage { cmd } = &cli.cmd {
        return usage(&Client::new(), cmd);
    }

    let ctx = Ctx::new(cli.group)?;
    let c = &ctx.client;
    match cli.cmd {
        Cmd::Say { file, attach, im, to, text } if !to.is_empty() => {
            if im {
                bail!("--im and --to go in separate messages");
            }
            let (text, attachments) = message_parts(&ctx, file, text, &attach)?;
            let v: Value = c.json(
                "POST",
                &ctx.path("/relay-out"),
                Some(json!({ "by": ctx.me, "text": text, "attachments": attachments, "to": to })),
            )?;
            println!("posted #{} here", v["id"]);
            for t in v["to"].as_array().into_iter().flatten() {
                let state = t["state"].as_str().unwrap_or("?");
                let why = t["error"].as_str().map(|e| format!(": {e}")).unwrap_or_default();
                println!("  → {}: {state}{why}", t["address"].as_str().unwrap_or("?"));
            }
        }
        Cmd::Say { file, attach, im, to: _, text } => {
            let (to_name, text) = named_first(&ctx, text, file.is_some());
            let (text, attachments) = message_parts(&ctx, file, text, &attach)?;
            let text = to_whom(to_name.as_deref(), text);
            let v: Value = c.json(
                "POST",
                &ctx.path("/messages"),
                Some(json!({ "sender": ctx.me, "text": text, "attachments": attachments, "im": im })),
            )?;
            println!("posted #{}{}{}", v["id"], reached(&v), pushed_note(&v));
            print!("{}", could_ask(&v));
        }
        Cmd::Ask { file, attach, im, options, recommend, card, text } => {
            let (text, attachments) = message_parts(&ctx, file, text, &attach)?;
            let v: Value = c.json(
                "POST",
                &ctx.path("/messages"),
                Some(json!({
                    "sender": ctx.me, "text": text, "attachments": attachments, "ask": true, "im": im,
                    "options": options, "recommend": recommend, "card": card,
                })),
            )?;
            println!("posted #{}{}", v["id"], pushed_note(&v));
        }
        Cmd::Done { said, card, not_tried } => {
            post_step(&ctx, said, json!({ "kind": "finished", "card": card }), not_tried, None)?
        }
        Cmd::Tick { points, off, add, card } => {
            let tick = crate::outcome::Tick { points, off, add };
            if tick.is_empty() {
                bail!("which checkpoint is true now? `quattro tick 2`, or `--add \"…\"` for one more");
            }
            let body = json!({ "by": ctx.me, "card": card, "points": tick.points, "off": off, "add": tick.add });
            let card: Card = c.json("POST", &ctx.path("/tick"), Some(body))?;
            println!("#card-{} {}", card.id, card.title);
            crate::outcome::numbered(&card.checkpoints).iter().for_each(|l| println!("  {l}"));
        }
        Cmd::Question { mut said, card } => {
            let (to, words) = named_first(&ctx, std::mem::take(&mut said.text), said.file.is_some());
            said.text = words;
            post_step(&ctx, said, json!({ "kind": "question", "card": card }), None, to.as_deref())?
        }
        Cmd::Answer { message, said } => say_step(&ctx, said, json!({ "kind": "answer", "answers": message }))?,
        Cmd::Problem { said, card } => say_step(&ctx, said, json!({ "kind": "problem", "card": card }))?,
        Cmd::Back { card, said } => say_step(&ctx, said, json!({ "kind": "sent_back", "card": card }))?,
        Cmd::Note { kept: true, .. } => {
            let v: Value = c.json("GET", &ctx.path(&format!("/kept?member={}", urlencode(&ctx.me))), None)?;
            if let Some(text) = v["text"].as_str() {
                print!("{text}");
            }
        }
        Cmd::Note { said, keep: true, card, .. } => {
            let body = json!({ "by": ctx.me, "card": card, "text": text_arg(said.file, said.text)? });
            let card: Card = c.json("POST", &ctx.path("/kept"), Some(body))?;
            println!("kept on #card-{} {}", card.id, card.title);
        }
        Cmd::Note { said, .. } => say_step(&ctx, said, json!({ "kind": "note" }))?,
        Cmd::Read { before: Some(before), limit } => {
            let msgs: Vec<Message> =
                c.json("GET", &ctx.path(&format!("/messages?before={before}&limit={limit}")), None)?;
            print_messages(&msgs, &ctx.me);
        }
        Cmd::Read { before: None, limit } => {
            if ctx.me == BOSS {
                let msgs: Vec<Message> = c.json("GET", &ctx.path(&format!("/messages?limit={limit}")), None)?;
                print_messages(&msgs, &ctx.me);
                return Ok(());
            }
            let v: Value = c.json("POST", &ctx.path("/read"), Some(json!({ "member": ctx.me, "limit": limit })))?;
            let msgs: Vec<Message> = serde_json::from_value(v["messages"].clone())?;
            if msgs.is_empty() {
                println!("no new messages");
            }
            print_messages(&msgs, &ctx.me);
            let omitted = v["omitted"].as_i64().unwrap_or(0);
            if let (true, Some(first)) = (omitted > 0, msgs.first()) {
                println!("({omitted} older unseen messages; `quattro read --before {}` shows them)", first.id);
            }
        }
        Cmd::Team { former: false } => {
            let list: Vec<Value> = c.json("GET", &ctx.path("/members"), None)?;
            let team: Vec<Member> = list.iter().map(|v| serde_json::from_value(v.clone())).collect::<Result<_, _>>()?;
            let usage =
                |m: &Member| list.iter().find(|v| v["id"] == m.id).map(|v| v["usage"].clone()).unwrap_or_default();
            print!("{}", format_team_with(&team, |m| team_usage(&usage(m))));
            let paused = crate::home().map(|h| crate::pause::paused_in(&h)).unwrap_or_default();
            if team.first().is_some_and(|m| paused.contains(&m.group_id.to_string())) {
                println!("  paused by the boss: nobody is woken; messages and wake-ups wait until the boss goes on");
            }
            let wakes: Vec<Value> = c.json("GET", &ctx.path("/wakeups"), None).unwrap_or_default();
            for w in &wakes {
                println!("  wake-up {}", wake_line(w));
            }
        }
        Cmd::Team { former: true } => {
            let former: Vec<FormerMember> = c.json("GET", &ctx.path("/former"), None)?;
            if former.is_empty() {
                println!("no former members");
            }
            for f in &former {
                let m = &f.member;
                let model = m.model.as_deref().map(|x| format!(" · {x}")).unwrap_or_default();
                let when =
                    f.removed_at.as_deref().map(|t| format!(" · dismissed {}", short_time(t))).unwrap_or_default();
                let by = f.removed_by.as_deref().map(|b| format!(" by {b}")).unwrap_or_default();
                let last =
                    f.last_run_at.as_deref().map(|t| format!(" · last turn {}", short_time(t))).unwrap_or_default();
                let memory = if f.memory { "comes back with its memory" } else { "would start fresh" };
                println!("- {} ({}{model}): {}{when}{by}{last} · {memory}", crate::prompts::who(m), m.engine, m.role);
            }
            if !former.is_empty() {
                println!(
                    "
`quattro rejoin NAME` brings one back."
                );
            }
        }
        Cmd::Now => {
            // (outside a member's turn: as the lead sees it)
            let me = if ctx.me == BOSS {
                let team: Vec<Member> = c.json("GET", &ctx.path("/members"), None)?;
                team.into_iter().find(|m| m.is_lead).context("this project has no lead")?.name
            } else {
                ctx.me.clone()
            };
            let v: Value = c.json("GET", &ctx.path(&format!("/now?member={}", urlencode(&me))), None)?;
            print!("{}", v["text"].as_str().unwrap_or_default());
        }
        Cmd::Board { all } => {
            let cards: Vec<Card> = c.json("GET", &ctx.path("/cards"), None)?;
            for status in CARD_STATUSES {
                if *status == "done" && !all {
                    let n = cards.iter().filter(|c| c.status == "done").count();
                    let dropped = cards.iter().filter(|c| c.dropped.is_some()).count();
                    if n > 0 {
                        let also = if dropped > 0 { format!(", {dropped} dropped") } else { String::new() };
                        println!("\n## done\n({} cards{also}; --all shows them)", n - dropped);
                    }
                    continue;
                }
                println!("\n## {status}");
                // subtasks are listed under their parent, whatever their own stage
                for card in cards.iter().filter(|c| c.status == *status && c.parent.is_none()) {
                    println!("- {}", format_card(card, &cards));
                    for child in cards.iter().filter(|k| k.parent == Some(card.id)) {
                        println!("  - {}{}", card_head(child), waits(child));
                    }
                }
            }
        }
        Cmd::Card(cmd) => card(&ctx, cmd)?,
        Cmd::Plan { file } => {
            let text = match file {
                Some(f) if f.as_os_str() != "-" => Some(text_arg(Some(f), vec![])?),
                Some(_) => Some(text_arg(None, vec![])?),
                // (a pipe that brings nothing is how an agent's shell runs any command)
                None => piped_input().ok().map(std::io::read_to_string).transpose()?.filter(|t| !t.trim().is_empty()),
            };
            let v: Value = match text {
                Some(text) => {
                    check_text(&text)?;
                    c.json("POST", &ctx.path("/plan"), Some(json!({ "by": ctx.me, "text": text })))?
                }
                None => c.json("GET", &ctx.path("/plan"), None)?,
            };
            print!("{}", v["text"].as_str().unwrap_or_default());
        }
        Cmd::Lib { cmd } => lib(&ctx, cmd)?,
        Cmd::Leftover { cmd, member } => leftover(&ctx, cmd, member)?,
        Cmd::Merge { id, branch } => {
            let report: String = c.json(
                "POST",
                &ctx.path(&format!("/cards/{id}/merge")),
                Some(json!({
                    "by": ctx.me, "branch": branch
                })),
            )?;
            println!("{report}");
        }
        Cmd::Worktree { id, slug } => {
            let made: String = c.json(
                "POST",
                &ctx.path(&format!("/cards/{id}/worktree")),
                Some(json!({ "by": ctx.me, "slug": slug })),
            )?;
            println!("{made}");
        }
        Cmd::Recruit { name, cfg } => {
            let mut body = cfg.json();
            body["name"] = json!(name.unwrap_or_default());
            body["by"] = json!(ctx.me);
            let m: Member = c.json("POST", &ctx.path("/members"), Some(body))?;
            println!("{} joined ({}): {}", crate::prompts::who(&m), m.engine, m.role);
            name_note(&ctx, &m.name);
            if m.title.is_empty() {
                println!("it has no title: `quattro configure {} --title \"ONE OR TWO WORDS\"`", m.name);
            }
        }
        Cmd::Rejoin { name } => {
            // the most recently dismissed one of that name
            let former: Vec<FormerMember> = c.json("GET", &ctx.path("/former"), None)?;
            let f = former
                .iter()
                .find(|f| f.member.name == name)
                .with_context(|| format!("no former member named {name} (`quattro team --former` lists them)"))?;
            let body = json!({ "by": ctx.me });
            let m: Member = c.json("POST", &ctx.path(&format!("/former/{}/rejoin", f.member.id)), Some(body))?;
            let memory = if m.session_id.is_some() { "with its memory" } else { "starting fresh" };
            println!("{} is back ({}): {} · {memory}", m.name, m.engine, m.role);
        }
        Cmd::Dismiss { name } => {
            c.send("DELETE", &ctx.path(&format!("/members/{name}?by={}", urlencode(&ctx.me))), None)?;
            println!("{name} left the group");
        }
        Cmd::Guide { topic: None } => {
            println!("Topics: board, worktree, recruit, usage. Run `quattro guide <topic>`.");
        }
        Cmd::Guide { topic: Some(topic) } => {
            let member = if ctx.me == BOSS { String::new() } else { format!("?member={}", urlencode(&ctx.me)) };
            print!("{}", c.send("GET", &ctx.path(&format!("/guide/{topic}{member}")), None)?);
        }
        Cmd::Whoami => println!("{} in group {}", ctx.me, ctx.group),
        Cmd::Wake { after, at, when, every, card, cancel, note, cmd } => {
            if let Some(id) = cancel {
                c.send("DELETE", &ctx.path(&format!("/wakeups/{id}?by={}", urlencode(&ctx.me))), None)?;
                println!("wake-up #{id} cancelled");
                return Ok(());
            }
            let Some(note) = note else {
                let all: Vec<Value> = c.json("GET", &ctx.path("/wakeups"), None)?;
                let lead = c
                    .json::<Vec<Member>>("GET", &ctx.path("/members"), None)?
                    .iter()
                    .any(|m| m.name == ctx.me && m.is_lead);
                let mine: Vec<&Value> =
                    all.iter().filter(|w| lead || ctx.me == BOSS || w["member"] == ctx.me.as_str()).collect();
                if mine.is_empty() {
                    println!("no wake-ups");
                }
                for w in mine {
                    println!("{}", wake_line(w));
                }
                return Ok(());
            };
            let mut body = json!({ "member": ctx.me, "note": note, "card": card });
            match (after, at, when) {
                (Some(d), None, false) => {
                    let secs = duration(&d)?;
                    body["due_at"] = json!((chrono::Local::now() + chrono::Duration::seconds(secs)).to_rfc3339());
                }
                (None, Some(t), false) => body["due_at"] = json!(at_time(&t)?.to_rfc3339()),
                (None, None, true) => {
                    if cmd.is_empty() {
                        bail!("--when needs the command after `--`, e.g. --when -- bash -c \"…\"");
                    }
                    body["cmd"] = json!(cmd);
                    body["cwd"] = json!(std::env::current_dir()?.to_string_lossy());
                    if let Some(e) = every {
                        body["every"] = json!(duration(&e)?);
                    }
                }
                _ => bail!("one of --in, --at or --when"),
            }
            let v: Value = c.json("POST", &ctx.path("/wakeups"), Some(body))?;
            println!("{}", wake_line(&v["wakeup"]));
            if let Some(hint) = v["hint"].as_str() {
                println!("{hint}");
            }
            if v["wakeup"]["cmd"].is_array() {
                println!(
                    "first check runs now; if already true or the command fails to start, you will be woken immediately"
                );
            }
            println!("end your turn now; you are woken then");
        }
        Cmd::Groups => {
            let all: Vec<Value> = c.json("GET", "/api/reach", None)?;
            for g in all {
                let s = |k: &str| g[k].as_str().unwrap_or("").to_string();
                let state = match (g["online"].as_bool() == Some(true), g["name"].is_null()) {
                    (_, true) => "offline: its groups are not listed".to_string(),
                    (true, _) => format!("lead {} · folder {}", s("lead"), s("folder")),
                    (false, _) => format!("lead {} · offline", s("lead")),
                };
                let wrote = if g["wrote_to_you"] == true { " · wrote to you (answer only)" } else { "" };
                println!("{} · {state}{wrote}", s("address"));
            }
        }
        Cmd::Thread { cmd: None } => {
            let threads: Vec<Value> = c.json("GET", &ctx.path("/threads"), None)?;
            if threads.is_empty() {
                println!("(no threads)");
            }
            for t in threads {
                println!("{}", format_thread(&t));
            }
        }
        Cmd::Thread { cmd: Some(ThreadCmd::Title { title }) } => {
            let g: Group = c.json("PATCH", &ctx.path(""), Some(json!({ "by": ctx.me, "title": title.join(" ") })))?;
            println!("this thread is now {:?}", g.title.unwrap_or_default());
        }
        Cmd::Thread { cmd: Some(ThreadCmd::Open { mut what, goal, owner, after, cards }) } => {
            let from = (what.len() > 1).then(|| message_id(&what[0]).ok()).flatten();
            if from.is_some() {
                what.remove(0);
            }
            let body = json!({
                "by": ctx.me, "title": what.join(" "), "goal": goal, "owner": owner, "after": after, "cards": cards,
            });
            let path = from.map_or_else(|| ctx.path("/threads"), |m| ctx.path(&format!("/messages/{m}/move")));
            let v: Value = c.json("POST", &path, Some(body))?;
            let title = v["group"]["title"].as_str().unwrap_or_default();
            println!("opened thread #{} {title}{}", v["group"]["id"], told(&v));
            say_beside(c, &format!("/api/groups/{}/beside", v["group"]["id"]));
        }
        Cmd::Thread { cmd: Some(ThreadCmd::Pass { message, thread }) } => {
            let body = json!({ "by": ctx.me, "thread": thread });
            let v: Value = c.json("POST", &ctx.path(&format!("/messages/{message}/move")), Some(body))?;
            let title = v["group"]["title"].as_str().unwrap_or_default();
            println!("#{message} went to thread #{thread} {title}{}", told(&v));
        }
        Cmd::Thread { cmd: Some(ThreadCmd::Which { message, threads, title, goal, owner }) } => {
            let body = json!({ "by": ctx.me, "threads": threads, "title": title, "goal": goal, "owner": owner });
            let v: Value = c.json("POST", &ctx.path(&format!("/messages/{message}/where")), Some(body))?;
            println!("the boss is asked under #{message}; nothing more to do for it until you are woken");
            if let Some(via) = v["meta"]["via"].as_str() {
                println!(
                    "(they wrote it on {via}, where this question does not show: `quattro ask --im` reaches them there)"
                );
            }
        }
        Cmd::Thread { cmd: Some(ThreadCmd::Goal { goal, thread }) } => {
            thread_work(&ctx, thread, json!({ "goal": goal.join(" ") }))?
        }
        Cmd::Thread { cmd: Some(ThreadCmd::Owner { name, thread }) } => {
            thread_work(&ctx, thread, json!({ "owner": name.trim_start_matches('@') }))?
        }
        Cmd::Thread { cmd: Some(ThreadCmd::After { after, thread }) } => {
            thread_work(&ctx, thread, json!({ "after": after }))?
        }
        Cmd::Thread { cmd: Some(ThreadCmd::Close { result, force }) } => {
            let body = json!({ "by": ctx.me, "closed": true, "result": result.join(" "), "force": force });
            let left = before_closing(&ctx, None, "this thread", force)?;
            c.send("POST", &ctx.path("/closed"), Some(body))?;
            say_left(&left);
            println!("closed; end your turn");
        }
        Cmd::Models { .. } | Cmd::Usage { .. } => unreachable!("handled before group resolution"),
        Cmd::Configure { name, rename, cfg } => {
            let mut body = cfg.json();
            body["by"] = json!(ctx.me);
            body["name"] = json!(rename);
            let m: Member = c.json("PATCH", &ctx.path(&format!("/members/{name}")), Some(body))?;
            if rename.is_some() {
                name_note(&ctx, &m.name);
            }
            println!("{}: {} {} — {}", crate::prompts::who(&m), m.engine, m.model.unwrap_or_default(), m.role);
        }
        Cmd::Stop { name } => {
            c.send("POST", &ctx.path(&format!("/members/{name}/stop")), None)?;
            println!("asked {name} to stop");
        }
        Cmd::Retry { name } => {
            c.send("POST", &ctx.path(&format!("/members/{name}/retry")), None)?;
            println!("{name} will run its pending messages again");
        }
        Cmd::Reload { name } => {
            let body = json!({ "by": ctx.me, "member": name });
            let m: Value = serde_json::from_str(&c.send("POST", &ctx.path("/reload"), Some(body))?)?;
            let who = m["name"].as_str().unwrap_or_default();
            if who == ctx.me {
                println!(
                    "you reload once this turn ends, then you are woken to go on (conversation kept): end your turn now"
                );
            } else {
                println!("{who} reloads its MCP servers and skills when its next turn starts (conversation kept)");
            }
        }
        Cmd::Daemon { .. } | Cmd::Hold { .. } | Cmd::Group(_) | Cmd::Heavy { .. } => unreachable!(),
    }
    Ok(())
}

fn card(ctx: &Ctx, cmd: CardCmd) -> Result<()> {
    let c = &ctx.client;
    let patch = |id: i64, mut body: Value| -> Result<Card> {
        body["by"] = json!(ctx.me);
        c.json("PATCH", &ctx.path(&format!("/cards/{id}")), Some(body))
    };
    let all = || -> Result<Vec<Card>> { c.json("GET", &ctx.path("/cards"), None) };
    let added = matches!(cmd, CardCmd::Add { .. });
    let card: Card = match cmd {
        CardCmd::Add { title, to, body, parent, after } => c.json(
            "POST",
            &ctx.path("/cards"),
            Some(
                json!({ "by": ctx.me, "title": title, "body": body, "assignee": to, "parent": parent, "after": after }),
            ),
        )?,
        CardCmd::Show { id } => {
            let cards = all()?;
            let card = cards.iter().find(|x| x.id == id).with_context(|| format!("no card #{id}"))?;
            println!("{}\ncreated by {} · updated {}", format_card(card, &cards), card.created_by, card.updated_at);
            // the cards around it, each in one line
            let list = |label: &str, ids: &[i64]| {
                if !ids.is_empty() {
                    println!("{label}:");
                    for x in cards.iter().filter(|x| ids.contains(&x.id)) {
                        println!("  - {}{}", card_head(x), waits(x));
                    }
                }
            };
            list("subtask of", &card.parent.into_iter().collect::<Vec<_>>());
            list("subtasks", &card.children);
            list("waits on", &card.after);
            not_finished(card, &cards).iter().for_each(|l| println!("{l}"));
            list("waited on by", &card.unblocks);
            if !card.checkpoints.is_empty() {
                println!("checkpoints:\n  {}", crate::outcome::numbered(&card.checkpoints).join("\n  "));
            }
            if let Some(r) = &card.result {
                println!("result (#{} from {}): {}", r.message, r.by, r.text);
            }
            println!("\n{}", card.body);
            let kept = c.json("GET", &ctx.path(&format!("/cards/{id}/kept")), None).unwrap_or_default();
            if let Some(k) = kept {
                let k: crate::kept::Kept = k;
                println!("\n{}\n{}", crate::kept::head(&k), k.text);
            }
            let facts = ctx.path(&format!("/cards/{id}/facts"));
            let proofs: Vec<crate::facts::Proof> = c.json("GET", &facts, None).unwrap_or_default();
            if let Some(p) = proofs.first() {
                println!("\n{}", p.in_full());
            }
            return Ok(());
        }
        CardCmd::Move { id, status, force } => {
            let left = match status.as_str() {
                "done" => before_closing(ctx, Some(id), &format!("#card-{id}"), force)?,
                _ => vec![],
            };
            let card = patch(id, json!({ "status": status }))?;
            say_left(&left);
            if card.status == "done" && card.assignee.as_deref() == Some(&ctx.me) && card.created_by != ctx.me {
                println!("{} gave you this card and is not told that it is closed", card.created_by);
            }
            if card.status == "doing" {
                not_finished(&card, &all()?).iter().for_each(|l| println!("{l}"));
            }
            card
        }
        CardCmd::Drop { id, reason } => {
            let left = before_closing(ctx, Some(id), &format!("#card-{id}"), true)?;
            let card = patch(id, json!({ "dropped": reason.join(" ") }))?;
            say_left(&left);
            card
        }
        CardCmd::Flag { id, flag, off } => {
            let card: Card = c.json("GET", &ctx.path(&format!("/cards/{id}")), None)?;
            let mut flags: Vec<String> = card.flags.into_iter().filter(|f| *f != flag).collect();
            if !off {
                flags.push(flag);
            }
            patch(id, json!({ "flags": flags }))?
        }
        CardCmd::Assign { id, name, not_tried } => patch(id, json!({ "assignee": name, "not_tried": not_tried }))?,
        CardCmd::Edit { id, title, body, parent } => {
            if title.is_none() && body.is_none() && parent.is_none() {
                bail!("nothing to change: pass --title, --body and/or --parent");
            }
            // "" (no parent) is 0 to the daemon
            let parent = parent.map(|p| if p.trim().is_empty() { Ok(0) } else { card_id(&p) }).transpose();
            let parent = parent.map_err(|e| anyhow::anyhow!(e))?;
            patch(id, json!({ "title": title, "body": body, "parent": parent }))?
        }
        CardCmd::Link { id, after } => patch(id, json!({ "link": after }))?,
        CardCmd::Unlink { id, after } => patch(id, json!({ "unlink": after }))?,
    };
    let all = all()?;
    println!("{}", format_card(&card, &all));
    if added {
        // (the thread's own list has it with its links)
        if let Some(hint) = all.iter().find(|x| x.id == card.id).and_then(|x| not_linked(x, &all)) {
            println!("{hint}");
        }
        say_beside(c, &ctx.path("/beside"));
    }
    Ok(())
}

fn leftover(ctx: &Ctx, cmd: Option<LeftoverCmd>, member: Option<String>) -> Result<()> {
    use crate::leftovers::{Leftovers, describe_item, describe_proc};
    let c = &ctx.client;
    let act = |id: &str, action: &str, why: &str| -> Result<()> {
        let v: Value = c.json(
            "POST",
            &ctx.path(&format!("/leftovers/{}/{action}", urlencode(id))),
            Some(json!({ "by": ctx.me, "why": why })),
        )?;
        println!("{}", v["done"].as_str().unwrap_or_default());
        Ok(())
    };
    match cmd {
        Some(LeftoverCmd::Add { what, place, undo, card }) => {
            let body = json!({ "by": ctx.me, "what": what, "where": place, "undo": undo, "card": card });
            let item: crate::leftovers::Item = c.json("POST", &ctx.path("/leftovers"), Some(body))?;
            println!("registered {}: {}", item.id, describe_item(&item));
        }
        Some(LeftoverCmd::Keep { id, why }) => act(&id, "keep", &why.join(" "))?,
        Some(LeftoverCmd::Clear { id }) => act(&id, "clear", "")?,
        Some(LeftoverCmd::Stop { id }) => act(&id, "stop", "")?,
        None => {
            // a member sees its own; the lead and the boss everyone's
            let lead = ctx.me != BOSS
                && c.json::<Vec<Member>>("GET", &ctx.path("/members"), None)?
                    .iter()
                    .any(|m| m.name == ctx.me && m.is_lead);
            let who = member.or_else(|| (ctx.me != BOSS && !lead).then(|| ctx.me.clone()));
            let q = who.as_deref().map(|m| format!("?member={}", urlencode(m))).unwrap_or_default();
            let list: Vec<Leftovers> = c.json("GET", &ctx.path(&format!("/leftovers{q}")), None)?;
            if list.is_empty() {
                println!("nothing left behind");
            }
            for l in &list {
                println!("## {}", l.member);
                for p in &l.processes {
                    let keep = p.keep.as_deref().map(|k| format!("  [kept: {k}]")).unwrap_or_default();
                    println!("- p{} {} · {}{keep}", p.pid, describe_proc(p), p.cmd);
                }
                for i in &l.items {
                    let card = i.card.map(|c| format!(" · #card-{c}")).unwrap_or_default();
                    let keep = i.keep.as_deref().map(|k| format!("  [kept: {k}]")).unwrap_or_default();
                    println!("- {} {}{card}{keep}", i.id, describe_item(i));
                }
                if let Some(t) = &l.temp {
                    println!("- temp folder: {} files, {} KB · {}", t.files, t.bytes.div_ceil(1024), t.path);
                }
            }
            if !list.is_empty() {
                println!(
                    "\n`quattro leftover stop p<PID>` · `clear ID` (removed) · `keep ID|p<PID> \"why\"` (still needed)"
                );
            }
        }
    }
    Ok(())
}

fn lib(ctx: &Ctx, cmd: Option<LibCmd>) -> Result<()> {
    let c = &ctx.client;
    let by = urlencode(&ctx.me);
    let doc_path = |name: &str, rest: &str| ctx.path(&format!("/library/doc?name={}&by={by}{rest}", urlencode(name)));
    match cmd {
        None => {
            let docs: Vec<crate::library::Doc> = c.json("GET", &ctx.path(&format!("/library?by={by}")), None)?;
            if docs.is_empty() {
                println!(
                    "the group knowledge base is empty (`quattro lib add NAME --summary \"…\"` creates the first document)"
                );
            }
            for d in &docs {
                println!("{}", crate::library::format_doc(d));
            }
        }
        Some(LibCmd::Read { names }) => {
            for (i, name) in names.iter().enumerate() {
                let v: Value = c.json("GET", &doc_path(name, ""), None)?;
                let d: crate::library::Doc = serde_json::from_value(v.clone())?;
                if i > 0 {
                    println!();
                }
                println!("{}\npath: {}\n", crate::library::format_doc(&d), v["path"].as_str().unwrap_or_default());
                match v["text"].as_str() {
                    Some(t) => println!("{}", t.trim_end()),
                    None if v["too_large"] == true => {
                        println!("(too large to print here: read the file at its path, in parts)")
                    }
                    None => println!("(not text: open the file at its path)"),
                }
            }
        }
        Some(LibCmd::Search { words }) => {
            let hits: Vec<Value> =
                c.json("GET", &ctx.path(&format!("/library/search?q={}", urlencode(&words.join(" ")))), None)?;
            if hits.is_empty() {
                println!("no document mentions {:?}", words.join(" "));
            }
            for h in &hits {
                let d: crate::library::Doc = serde_json::from_value(h["doc"].clone())?;
                println!("{}", crate::library::format_doc(&d));
                for l in h["lines"].as_array().into_iter().flatten() {
                    println!("    {}: {}", l[0], l[1].as_str().unwrap_or_default());
                }
            }
        }
        Some(LibCmd::Add { name, summary, file }) => {
            let body = lib_body(file, true)?.unwrap_or_default();
            lib_write(ctx, &doc_path(&name, &lib_query("add", summary.as_deref(), false)), &body)?;
        }
        Some(LibCmd::Update { name, summary, file }) => {
            // a new summary alone keeps the text
            let body = lib_body(file, summary.is_none())?;
            let query = lib_query("update", summary.as_deref(), body.is_none());
            lib_write(ctx, &doc_path(&name, &query), &body.unwrap_or_default())?;
        }
        Some(LibCmd::Move { from, to }) => {
            let _: Value = c.json(
                "POST",
                &ctx.path(&format!("/library/batch?by={by}")),
                Some(json!({"ops":[{"op":"move","from":from,"to":to}]})),
            )?;
            println!("moved {from} to {to}");
        }
        Some(LibCmd::Rm { name }) => {
            let v: Value = c.json("DELETE", &doc_path(&name, ""), None)?;
            println!("removed {} (restorable in the app)", v["name"].as_str().unwrap_or(&name));
        }
    }
    Ok(())
}

/// A document's new content: the file given, else stdin when `stdin`.
fn lib_body(file: Option<PathBuf>, stdin: bool) -> Result<Option<Vec<u8>>> {
    let input: Box<dyn Read> = match file {
        Some(path) => {
            let f = std::fs::File::open(&path).with_context(|| format!("reading {}", path.display()))?;
            if f.metadata()?.len() > crate::library::MAX_WRITE {
                return Err(crate::library::too_large());
            }
            Box::new(f)
        }
        None if stdin => Box::new(piped_input()?),
        None => return Ok(None),
    };
    let mut bytes = Vec::new();
    input.take(crate::library::MAX_WRITE + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > crate::library::MAX_WRITE {
        return Err(crate::library::too_large());
    }
    // text the shell rewrote is refused, as for messages
    if let Ok(t) = std::str::from_utf8(&bytes) {
        check_text(t)?;
    }
    Ok(Some(bytes))
}

fn lib_query(mode: &str, summary: Option<&str>, keep: bool) -> String {
    let mut q = format!("&mode={mode}");
    if let Some(s) = summary {
        q.push_str(&format!("&summary={}", urlencode(s)));
    }
    if keep {
        q.push_str("&keep=1");
    }
    q
}

fn lib_write(ctx: &Ctx, path: &str, body: &[u8]) -> Result<()> {
    let v = ctx.client.upload(path, body)?;
    let d: crate::library::Doc = serde_json::from_value(v)?;
    println!("{}", crate::library::format_doc(&d));
    Ok(())
}

/// A member's usage in its `quattro team` line: the running turn's steps and tokens (inside the
/// state), its tokens today (after it). Nothing an engine did not report.
fn team_usage(u: &Value) -> (String, String) {
    let tokens = |v: &Value| serde_json::from_value::<crate::model::Usage>(v.clone()).ok().map(|t| t.total());
    let mut inside = String::new();
    if u["turn"].is_object() {
        inside.push_str(&format!(" · {} steps", u["turn"]["steps"].as_i64().unwrap_or(0)));
        if let Some(t) = tokens(&u["turn"]["tokens"]) {
            inside.push_str(&format!(" · {} tokens", short_count(t)));
        }
    }
    let after = tokens(&u["today"]).map(|t| format!(" · today {} tokens", short_count(t))).unwrap_or_default();
    (inside, after)
}

/// `2026-12-08 21:05` from a stored timestamp.
fn short_time(t: &str) -> String {
    t.get(..16).unwrap_or(t).replace('T', " ")
}

fn print_messages(msgs: &[Message], me: &str) {
    for m in msgs {
        println!("{}", format_message(m, m.mentions.iter().any(|x| x == me)));
    }
}

/// Message text from arguments; none or `-` reads stdin.
fn text_arg(file: Option<PathBuf>, text: Vec<String>) -> Result<String> {
    let s = if let Some(f) = file {
        let mut text = std::fs::read_to_string(&f).with_context(|| format!("reading {}", f.display()))?;
        // Windows PowerShell writes the UTF-8 signature with Set-Content -Encoding utf8.
        if text.starts_with('\u{feff}') {
            text.drain(..'\u{feff}'.len_utf8());
        }
        text
    } else if text.is_empty() || text == ["-"] {
        let mut s = String::new();
        piped_input()?.read_to_string(&mut s)?;
        if s.trim().is_empty() {
            bail!("{NO_INPUT}");
        }
        s
    } else {
        text.join(" ")
    };
    check_text(&s)?;
    Ok(s)
}

const NO_INPUT: &str =
    "nothing was posted: no input arrived. Write the text to a UTF-8 file and run the command with --file PATH";

/// Refuse an empty terminal. Agent shells can also leave an unused pipe open until the CLI exits.
/// Bound only the wait for its first byte; once input starts, the producer can take its time.
fn piped_input() -> Result<impl Read> {
    let input = std::io::stdin();
    if input.is_terminal() {
        bail!("{NO_INPUT}");
    }
    first_byte(input, agent_session().is_some() || std::env::var_os("QUATTRO_MEMBER").is_some())
}

fn first_byte(mut input: impl Read + Send + 'static, bounded: bool) -> Result<impl Read> {
    let read = move || -> Result<_> {
        let mut first = [0; 1];
        if input.read(&mut first)? == 0 {
            bail!("{NO_INPUT}");
        }
        Ok(std::io::Cursor::new(first).chain(input))
    };
    if !bounded {
        return read();
    }
    let (send, recv) = std::sync::mpsc::sync_channel(1);
    std::thread::spawn(move || {
        let _ = send.send(read());
    });
    recv.recv_timeout(std::time::Duration::from_millis(500)).context(NO_INPUT)?
}

/// Control characters in a message mean the shell rewrote it before it got here (PowerShell turns
/// `` `b `` `` `r `` `` `v `` `` `e `` in double quotes into control codes and drops other backticks;
/// `echo -e` / `printf` do the same with backslashes). Refuse it, so the text is sent again intact.
fn check_text(s: &str) -> Result<()> {
    let bad = s.chars().any(|c| c.is_control() && c != '\n' && c != '\t' && c != '\r')
        || s.replace("\r\n", "\n").contains('\r');
    if bad {
        bail!(
            "the text contains control characters: your shell rewrote it (backticks or backslashes were taken as escapes). \
             Nothing was posted. Write the exact text to a UTF-8 file and use --file PATH."
        );
    }
    Ok(())
}

/// The threads opened in the same turn as the one asked about: known where a thread is opened or a
/// step added, so that nothing is done in two of them.
fn say_beside(c: &Client, path: &str) {
    let beside: Vec<String> = c.json("GET", path, None).unwrap_or_default();
    if !beside.is_empty() {
        println!("{}\n{}", crate::prompts::BESIDE, beside.join("\n"));
    }
}

/// Whether the boss, who wrote the message on an IM channel, is told there where it went.
fn told(v: &Value) -> &'static str {
    if v["told"] == true { " (the boss is told so on IM)" } else { "" }
}

/// What became of an `--im` push, for the agent.
fn pushed_note(v: &Value) -> &'static str {
    if v["im_hint"] == true {
        return "
note: the boss is away on IM and sees only pushes; this was not pushed. if it is for the boss,                 post it again with --im";
    }
    match v["pushed"].as_str() {
        Some("sent") => " (pushed to the boss on IM)",
        Some("held") => {
            " (held: the boss's IM takes pushes again once the boss writes there, or logs in again if the login expired; it goes out then)"
        }
        Some("no_channel") => " (this group is on no IM channel: shown in the app only)",
        Some("logged_out") => " (the IM channel is logged out: shown in the app only)",
        Some("relayed") => " (sent to the paired computer the boss uses IM on; it pushes it to the boss)",
        _ => "",
    }
}

#[cfg(test)]
mod tests {
    use super::{
        BOSS, check_text, could_ask, duration, given_or_moved, identity, known, reached, split_name, team_usage,
        to_whom, wildcard,
    };
    use serde_json::json;

    #[test]
    fn a_receipt_says_whom_the_message_reaches() {
        let said = |v| reached(&v);
        assert_eq!(said(json!({ "wakes": ["petra", "omar"], "later": [] })), ", wakes petra, omar");
        assert!(said(json!({ "wakes": [], "later": ["petra"] })).starts_with(", reaches petra when next woken"));
        let nobody = said(json!({ "wakes": [], "later": [], "mentions": [] }));
        assert_eq!(nobody, ", wakes nobody (name somebody with \"@name\" inside the quotes)");
        assert_eq!(said(json!({ "wakes": [], "later": [], "mentions": ["boss"] })), ", wakes nobody");
    }

    #[test]
    fn a_receipt_says_what_a_plain_message_to_the_boss_is() {
        assert!(could_ask(&json!({ "could_ask": true })).contains("`quattro ask`"));
        for v in [json!({ "could_ask": false }), json!({})] {
            assert_eq!(could_ask(&v), "");
        }
    }

    #[test]
    fn whoever_hands_in_reads_the_facts_too() {
        let v = json!({ "meta": { "facts": ["branch q/5: 1 commit, not merged into main", "NOT COMMITTED: 1 file"] } });
        let told = known(&v);
        assert!(told.contains("\n  - branch q/5") && told.contains("\n  - NOT COMMITTED: 1 file\n"), "{told}");
        assert_eq!(known(&json!({ "meta": null })), "");
    }

    #[test]
    fn a_name_before_the_text_needs_no_at_sign() {
        let split =
            |words: &[&str], file| split_name(&["petra", "will"], words.iter().map(|w| w.to_string()).collect(), file);
        assert_eq!(split(&["petra", "Which colour?"], false), (Some("petra".into()), vec!["Which colour?".into()]));
        assert_eq!(split(&["@petra", "Which colour?"], false).0.as_deref(), Some("petra"));
        assert_eq!(split(&["petra"], true), (Some("petra".into()), vec![]));
        // a sentence is one
        assert_eq!(split(&["will", "work"], false), (None, vec!["will".into(), "work".into()]));
        assert_eq!(split(&["Which", "petra or omar?"], false).0, None);
        assert_eq!(to_whom(Some("petra"), "Which?".into()), "@petra Which?");
        assert_eq!(to_whom(Some("petra"), "Is it ok, @petra?".into()), "Is it ok, @petra?");
    }

    #[test]
    fn an_agent_session_never_acts_as_the_boss_by_accident() {
        let some = |s: &str| Some(s.to_string());
        // a member is who its environment says
        assert_eq!(identity(some("kai"), some("CLAUDECODE")).unwrap(), "kai");
        // a person's terminal without a member name: the boss
        assert_eq!(identity(None, None).unwrap(), BOSS);
        // an agent's session that lost its name: refused, naming why
        let e = identity(None, some("CLAUDECODE")).unwrap_err().to_string();
        assert!(e.contains("CLAUDECODE") && e.contains("QUATTRO_MEMBER=boss"));
        assert!(identity(some(""), some("CODEX_THREAD_ID")).is_err());
        // asked for on purpose
        assert_eq!(identity(some("boss"), some("CLAUDECODE")).unwrap(), BOSS);
    }

    #[test]
    fn a_moved_daemon_is_followed_only_when_the_given_one_is_gone() {
        let given = "http://127.0.0.1:47921".to_string();
        let at = |up: &'static [&'static str]| move |u: &str| up.contains(&u);
        // the given address answers (a test daemon by its URL): kept, the home's is not asked
        assert_eq!(
            given_or_moved(given.clone(), Some(47821), at(&["http://127.0.0.1:47921", "http://127.0.0.1:47821"])),
            given
        );
        // gone (refused, or a squatter that never answers): the home's daemon where it is now
        assert_eq!(
            given_or_moved(given.clone(), Some(56360), at(&["http://127.0.0.1:56360"])),
            "http://127.0.0.1:56360"
        );
        // nothing answers anywhere, or nothing written: the given one (its error is the one shown)
        assert_eq!(given_or_moved(given.clone(), Some(56360), at(&[])), given);
        assert_eq!(given_or_moved(given.clone(), None, at(&[])), given);
    }

    #[test]
    fn a_team_line_shows_steps_and_tokens_only_when_reported() {
        let u = serde_json::json!({
            "turn": { "steps": 12, "tokens": { "input": 500, "cache_read": 80000, "cache_write": 4000, "output": 1200 } },
            "today": { "input": 1, "cache_read": 1_234_000, "cache_write": 0, "output": 0 },
        });
        assert_eq!(team_usage(&u), (" · 12 steps · 85.7k tokens".into(), " · today 1.2M tokens".into()));
        let agy = serde_json::json!({ "turn": { "steps": 3, "tokens": null }, "today": null });
        assert_eq!(team_usage(&agy), (" · 3 steps".into(), String::new()));
        assert_eq!(team_usage(&serde_json::json!({ "turn": null, "today": null })), (String::new(), String::new()));
    }

    #[test]
    fn durations() {
        assert_eq!(duration("90s").unwrap(), 90);
        assert_eq!(duration("20m").unwrap(), 1200);
        assert_eq!(duration("1h30m").unwrap(), 5400);
        assert!(duration("20").is_err());
        assert!(duration("soon").is_err());
        assert!(duration("0m").is_err());
    }

    #[test]
    fn attach_wildcards() {
        assert!(wildcard("*.png", "shot.png"));
        assert!(wildcard("s?ot*.png", "shot-2.png"));
        assert!(!wildcard("*.png", "shot.png.txt"));
        assert!(wildcard("*", "anything"));
        assert!(!wildcard("a?", "a"));
    }

    #[test]
    fn piped_text_keeps_its_first_byte_and_empty_input_gives_a_file_hint() {
        use std::io::Read;
        let bytes = "λ `code` 'title' \"$price\"\nsecond line".as_bytes();
        let mut text = Vec::new();
        super::first_byte(bytes, true).unwrap().read_to_end(&mut text).unwrap();
        assert_eq!(text, bytes);
        let err = super::first_byte(std::io::empty(), true).err().unwrap();
        assert!(err.to_string().contains("--file PATH"));
    }

    #[test]
    fn a_utf8_file_from_windows_keeps_the_text_without_the_encoding_signature() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("message.txt");
        let message = "`code`\r\n\"ready\" and '$5'";
        std::fs::write(&file, format!("\u{feff}{message}")).unwrap();
        assert_eq!(super::text_arg(Some(file), vec![]).unwrap(), message);
    }

    #[test]
    fn an_agent_pipe_held_open_without_input_returns_a_file_hint() {
        use std::net::{TcpListener, TcpStream};
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let _writer = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        let (reader, _) = listener.accept().unwrap();
        let error = super::first_byte(reader, true).err().unwrap();
        assert!(error.to_string().contains("nothing was posted"));
    }

    #[test]
    fn text_a_shell_rewrote_is_refused() {
        assert!(check_text("用 `build.py` 和 C:\\Users\\a\\b.log\r\n第二行\t缩进").is_ok());
        // PowerShell "`build`" and "`resize`" in double quotes
        assert!(check_text("skill 里的 \u{8}uild.py").is_err());
        assert!(check_text("跑 \resize_lora.py").is_err());
        assert!(check_text("\u{b}ideo-edit.json").is_err());
    }
}
