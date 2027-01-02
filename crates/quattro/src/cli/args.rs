//! Command-line argument definitions and parsers for `quattro`.

use std::path::PathBuf;

use clap::{Args, Parser, Subcommand};
use serde_json::{Value, json};

use crate::tasks::card_id;

pub(super) const DEFAULT_PORT: u16 = 47821;

#[derive(Parser)]
#[command(name = "quattro", version, about = "A group chat for a team of CLI coding agents")]
pub(crate) struct Cli {
    /// Group id or name (default: $QUATTRO_GROUP, or the only group)
    #[arg(long, short, global = true)]
    pub(crate) group: Option<String>,
    #[command(subcommand)]
    pub(crate) cmd: Cmd,
}

#[derive(Subcommand)]
pub(crate) enum Cmd {
    /// Run the daemon (the GUI starts it for you)
    Daemon {
        #[arg(long, env = "QUATTRO_PORT", default_value_t = DEFAULT_PORT)]
        port: u16,
        /// The most turns at once (no limit unless given); 0 starts none
        #[arg(long, default_value_t = usize::MAX, hide_default_value = true)]
        max_running: usize,
    },
    /// Hold an engine for the daemon (crate::engine::holder)
    #[command(hide = true)]
    Hold {
        file: PathBuf,
        #[arg(last = true)]
        engine: Vec<std::ffi::OsString>,
    },
    /// Run a check for the daemon (crate::runtime::checks)
    #[command(hide = true)]
    CheckHost {
        dir: PathBuf,
        run: i64,
        cwd: PathBuf,
        #[arg(last = true)]
        check: Vec<String>,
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
    /// Be woken later, then end your turn: at a time (`--in 20m`, `--at 14:30`), once when a command
    /// succeeds (`--when -- PROGRAM ARGS…`, checked every minute or `--every`), or each time it has
    /// something to say, for days (`--watch -- PROGRAM ARGS…`). Without a note: list wake-ups (yours;
    /// the lead sees everyone's)
    ///
    /// How a check speaks: exit 0 wakes you. Exit 1 with nothing on stderr is "not yet". A line
    /// `wake: TEXT` on stdout wakes you at once, while the check runs on. It may run for days, and goes
    /// on when Quattro restarts. Anything else (exit 2 or more, exit 1 with text on stderr, a program
    /// that does not start) is a fault: you hear of it after 3 checks or 10 minutes, again after 1 h,
    /// 6 h and then daily, and when the check works again. No fault ends a wake-up.
    Wake {
        /// from now: 90s, 20m, 2h, 1h30m
        #[arg(long = "in")]
        after: Option<String>,
        /// a time today (or tomorrow once it has passed): 14:30; or a date: 2026-12-13T09:00
        #[arg(long)]
        at: Option<String>,
        /// Repeat at local HH:MM every day (daily), weekdays, weekends, mon,wed,fri or monthly:15
        /// (1..31, last day if shorter). Closing the thread ends the schedule.
        #[arg(long, requires = "at", conflicts_with_all = ["after", "check"])]
        repeat: Option<String>,
        /// Schedule another member (thread owner, project lead or boss)
        #[arg(long = "for", value_name = "NAME")]
        target: Option<String>,
        /// when the command after `--` exits with 0 (it runs as given, no shell; ask for one:
        /// `bash -c "…"`), in this folder
        #[arg(long, group = "check")]
        when: bool,
        /// like --when, and it goes on after it has fired: silent while the next checks exit 0 with
        /// the same output, told again when that differs or after another exit code. It also tells the
        /// times nothing could be checked (computer off or asleep, a pause). Ends with --cancel,
        /// --until, its member or its thread
        #[arg(long, group = "check")]
        watch: bool,
        /// how often the command is run (default 1m)
        #[arg(long, requires = "check")]
        every: Option<String>,
        /// the end of a watch, which you are told: 2027-01-05 (that whole day) or 2027-01-05T09:00
        #[arg(long, requires = "watch", conflicts_with = "when")]
        until: Option<String>,
        /// the card it is about (shown with it)
        #[arg(long)]
        card: Option<i64>,
        /// cancel a wake-up (yours, or anyone's as lead or thread owner)
        #[arg(long, conflicts_with_all = ["note","after","at","repeat","target","check","until","cmd","card"])]
        cancel: Option<i64>,
        /// what you read when woken
        note: Option<String>,
        #[arg(last = true)]
        cmd: Vec<String>,
    },
    /// Run a heavy command (a build, a full test run, a browser) so that Quattro knows of it. It starts
    /// at once, however many others run, and ends with its member. Its output and exit code are the
    /// command's own. Without a command: who is running what. A check (tests, lint, types) that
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
    /// sends it back. From the owner: the result of the whole thread, for the boss; threads that wait
    /// for it can start, and it stays open until the boss closes it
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
        #[command(flatten)]
        own: crate::work::kept::Own,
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
        /// Include done cards (those put away are only counted: `quattro card archive`)
        #[arg(long)]
        all: bool,
    },
    /// Create or update task cards
    #[command(subcommand)]
    Card(CardCmd),
    /// Write the whole way to the goal as linked steps in one text, and change it line by line (thread
    /// owner only). Without a text: the steps as they are now, in the same format
    #[command(after_help = crate::work::plan::HELP)]
    Plan {
        /// The text, or `-` for stdin (also read when something is piped in)
        #[arg(long)]
        file: Option<PathBuf>,
    },
    /// Integrate a reviewed card, close it, and clean up its branch and worktree
    Merge(MergeArgs),
    /// Your card's worktree: its branch `q/<card>-<slug>` checked out in `<repo>.worktrees/<card>-<slug>`
    /// (made when missing, from the primary checkout's branch; the names `quattro merge` cleans up).
    /// Prints the folder
    Worktree(WorktreeArgs),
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
    /// Stop a member's running turn (whoever answers for the thread, or the boss). Its files and task
    /// stay as they are; it goes on when it gets a message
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
pub(crate) struct SaidArgs {
    #[arg(long)]
    pub(super) file: Option<PathBuf>,
    /// A file to show with it; repeatable
    #[arg(long = "attach")]
    pub(super) attach: Vec<PathBuf>,
    pub(super) text: Vec<String>,
}

#[derive(Args)]
pub(crate) struct MergeArgs {
    #[arg(value_parser = card_id)]
    pub(crate) id: i64,
    /// Local source branch (default: q/<card>-<slug>)
    #[arg(long)]
    pub(crate) branch: Option<String>,
    /// Repository path inside the project folder (for folders with several repositories)
    #[arg(long)]
    pub(crate) repo: Option<String>,
}

#[derive(Args)]
pub(crate) struct WorktreeArgs {
    #[arg(value_parser = card_id)]
    pub(crate) id: i64,
    /// The name after `<card>-` (default: from the card's title)
    #[arg(long)]
    pub(crate) slug: Option<String>,
    /// Repository path inside the project folder (for folders with several repositories)
    #[arg(long)]
    pub(crate) repo: Option<String>,
}

#[derive(Subcommand)]
pub(crate) enum CardCmd {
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
    /// Put finished or dropped cards away (thread owner only), with their subtasks: they leave the
    /// thread's map, count and board. Nothing of them is lost; search, links and `card show` still
    /// find them. Wakes nobody
    Archive {
        /// The cards (12 15 or 12,15)
        #[arg(value_delimiter = ',', value_parser = card_id, required_unless_present = "before")]
        ids: Vec<i64>,
        /// All closed ones before this card, or closed before this day (2027-01-02)
        #[arg(long, value_name = "CARD|DAY", conflicts_with = "back")]
        before: Option<String>,
        /// Take them back instead
        #[arg(long)]
        back: bool,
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
pub(crate) enum ThreadCmd {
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
    /// Merge THREAD into INTO, when the boss says so. Without --goal (project lead): whoever works in THREAD
    /// writes down what they know, then the owner of INTO reads it. With --goal and a summary (that
    /// owner): all of THREAD goes on in INTO, and THREAD closes; it waits for the turns that run there.
    /// With --stop (project lead): it is called off, as long as nothing has moved
    Merge {
        /// The thread that closes
        #[arg(value_parser = message_id)]
        thread: i64,
        /// The thread that goes on
        #[arg(value_parser = message_id)]
        into: i64,
        /// What is true when both are done: the goal of INTO from then on
        #[arg(long)]
        goal: Option<String>,
        /// What came of THREAD and matters in INTO, its first line one plain sentence for the boss
        #[arg(requires = "goal")]
        summary: Vec<String>,
        /// Read the summary from this file
        #[arg(long, requires = "goal", conflicts_with = "summary")]
        file: Option<PathBuf>,
        /// Call off a merge that has not moved anything yet
        #[arg(long, conflicts_with = "goal")]
        stop: bool,
    },
    /// Close the thread you are in with what came of it, in one line (lead only), when the boss says so:
    /// nothing goes on in it until the boss reopens it. A result alone: `quattro done`. Refused while the boss has an open question there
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
pub(crate) enum LeftoverCmd {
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
pub(crate) enum UsageCmd {
    /// Report the engine's usage with this script from now on (kept in Quattro's settings.json), and
    /// run it once
    Set { engine: String, script: PathBuf },
    /// Run the engine's script once: what Quattro read from it, or what is wrong
    Check { engine: String },
    /// Go back to the engine's own report
    Unset { engine: String },
}

#[derive(Subcommand)]
pub(crate) enum LibCmd {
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

/// A message or thread number as written anywhere: `12`, `#12`.
pub(super) fn message_id(s: &str) -> Result<i64, String> {
    let t = s.trim();
    t.strip_prefix('#').unwrap_or(t).parse().map_err(|_| format!("{s:?} is not a number (e.g. 12 or #12)"))
}

#[derive(Subcommand)]
pub(crate) enum GroupCmd {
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
pub(crate) struct MemberArgs {
    /// claude, codex or agy
    #[arg(long)]
    engine: Option<String>,
    /// Its job in one or two words, shown beside the name (Backend, Design, Testing)
    #[arg(long)]
    title: Option<String>,
    /// One line: what this member does
    #[arg(long)]
    role: Option<String>,
    /// Model id from `quattro models ENGINE` ("" = the engine's default)
    #[arg(long)]
    model: Option<String>,
    /// Reasoning effort from `quattro models ENGINE` ("" = the model's default)
    #[arg(long)]
    effort: Option<String>,
    /// Standing instructions the member always sees
    #[arg(long)]
    instructions: Option<String>,
}

impl MemberArgs {
    pub(super) fn json(&self) -> Value {
        json!({ "engine": self.engine, "title": self.title, "role": self.role, "model": self.model, "effort": self.effort, "instructions": self.instructions })
    }
}
