//! Shared data types: what the daemon stores and what the API returns.

use pulldown_cmark::{CodeBlockKind, Event as MdEvent, Parser, Tag};
use serde::{Deserialize, Serialize};

/// Reserved sender name of the human boss.
pub const BOSS: &str = "boss";
/// Reserved sender name of daemon notices.
pub const SYSTEM: &str = "system";
/// Mention that addresses every agent member.
pub const ALL: &str = "all";

/// Flags sit beside the stage and can combine: blocked, waiting on the boss.
/// A run (and its member's activity) cut short by a daemon restart. A fixed value the app recognises
/// and says in its own language (apps/gui/src/lib/format.ts, INTERRUPTED); the CLI shows it as is.
pub const INTERRUPTED: &str = "interrupted: the daemon stopped";

pub const CARD_FLAGS: &[&str] = &["blocked", "needs"];

/// A `group_id` identifies any chat, either a project's main chat or a thread.
/// The main chat's ID is also the `project_id`.
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Group {
    pub id: i64,
    pub name: String,
    pub cwd: String,
    /// No longer used (members waking each other stop nobody): for older apps, which show it.
    pub chain_budget: i64,
    /// Agent-triggered runs since the boss last spoke.
    pub chain_used: i64,
    /// The IM channel the group is on ("wechat"): its lead can reach the boss there, and the boss
    /// can write to it from there. At most one per group.
    pub im_channel: Option<String>,
    pub created_at: String,
    /// A thread: the project (its main group) it belongs to; `None` for a project itself.
    #[serde(rename = "project", default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<i64>,
    /// A thread's title (its `name` is the project's and the title: names are unique).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    /// A thread: false while its title is only the start of its first message.
    #[serde(default = "yes")]
    pub titled: bool,
    /// True for every project: what an older window, or a computer paired with this one, needs to
    /// see to show its threads. (An older version sends false, or nothing.)
    #[serde(default)]
    pub threads: bool,
    /// A project that has begun a thread: only then is its own chat called main.
    #[serde(default)]
    pub split: bool,
    /// True for every project and thread: what an older window, or a computer paired with this one,
    /// needs to see to show Headquarters and how its threads stand. (An older version may send false,
    /// or nothing.)
    #[serde(default)]
    pub thread_tasks: bool,
    /// A thread that is finished: when it was closed, and what came of it in one line.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub closed_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result: Option<String>,
    /// A thread that came out of another (or of main): where from.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub origin: Option<Origin>,
}

fn yes() -> bool {
    true
}

impl Group {
    /// The name of the project: a thread's own name is the project's and its title.
    pub fn project_name(&self) -> &str {
        let title = self.title.as_ref().map(|t| format!(" · {t}"));
        title.and_then(|t| self.name.rsplit_once(&t)).map_or(&self.name, |(project, _)| project)
    }
}

/// What a thread is for and how it stands (store/work.rs).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct ThreadWork {
    pub goal: String,
    /// What people have when it is done, in one sentence out of the goal (crate::tasks::checkpoints); `None`: the
    /// goal does not say it.
    #[serde(default)]
    pub outcome: Option<String>,
    /// The member who answers for it: the thread's lead.
    pub owner: String,
    /// done · asks (the boss) · working · waits · idle: the first that applies
    pub state: String,
    pub since: String,
    /// The last progress anybody noted.
    pub note: Option<Note>,
    /// Its tasks: the cards on its board.
    pub steps: Steps,
    /// The members with a card they could be at work on: not finished or handed in, waiting on no other.
    #[serde(default)]
    pub holders: Vec<String>,
    /// The threads it waits on, and those of them still open.
    pub after: Vec<i64>,
    pub waiting_on: Vec<i64>,
    /// While nobody is at work there: a member's latest message that names the boss, when the boss has
    /// written nothing in the thread since. (A decision still open is the state `asks`.)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub to_boss: Option<ToBoss>,
    /// While nobody is at work there: what holds up a task of it that is blocked, in the words of whoever
    /// reported it, else the task's title.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub blocked: Option<String>,
    /// While it is open: the result its owner stated, until work goes on there (a task added or opened
    /// again, another goal). The thread is at rest then, and the boss closes it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reached: Option<CardResult>,
}

/// Two open chats of a project (Headquarters is one too) whose tasks change the same files.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct Shares {
    /// The smaller id first; Headquarters has the project's.
    pub threads: [i64; 2],
    /// How many files both change.
    pub files: usize,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct ToBoss {
    pub message: i64,
    pub who: String,
    /// Its beginning.
    pub text: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct Note {
    pub who: String,
    pub text: String,
    pub at: String,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub struct Steps {
    pub done: i64,
    pub total: i64,
}

/// What a message says about the work (`meta.step`): all but `note` wake whom they are for.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct Said {
    pub kind: SaidKind,
    /// The card; `None`: the thread as a whole.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub card: Option<i64>,
    /// An answer: the question's message.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub answers: Option<i64>,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SaidKind {
    Finished,
    Question,
    Answer,
    SentBack,
    Problem,
    Note,
}

/// What is open on a step.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct CardOpen {
    /// finished · question · problem · sent_back
    pub kind: SaidKind,
    pub by: String,
    pub message: i64,
    /// How the message begins: its first line as plain text, cut short (empty: from before this was kept).
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub text: String,
    pub at: String,
    /// The chat that message stands in, when it is not the task's own (the task was moved since). Not kept:
    /// worked out whenever tasks are read (`Store::cards`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group_id: Option<i64>,
}

/// Where a thread came from.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct Origin {
    /// The thread it came from (the project itself: main).
    pub thread: i64,
    /// The message it was begun at.
    pub message: Option<i64>,
    /// Whether it began with the whole conversation up to there, not only what is around it.
    pub whole: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Member {
    pub id: i64,
    pub group_id: i64,
    pub name: String,
    /// One or two words for its job, shown beside the name; empty when nobody gave it one.
    #[serde(default)]
    pub title: String,
    /// The person the app draws for it (store/figures.rs): the project's choice, the same in all threads.
    #[serde(default)]
    pub figure: String,
    pub role: String,
    pub engine: String,
    pub model: Option<String>,
    /// Reasoning effort passed to the engine (low · medium · high · …); `None` = engine default.
    pub effort: Option<String>,
    /// Standing custom instructions appended to the system prompt.
    pub instructions: String,
    pub is_lead: bool,
    /// The engine's conversation id, used to resume the member's context.
    pub session_id: Option<String>,
    /// idle | working | error | stopped. Only idle members are woken; a new
    /// routed message or an explicit retry turns error/stopped back to idle.
    pub status: String,
    /// One line about what the member is doing right now.
    pub activity: String,
    /// The same as an action and its target, when the engine said which (the app's icon and verb).
    #[serde(default)]
    pub action: Option<Action>,
    /// Id of the newest message the member has seen.
    pub cursor: i64,
    pub created_at: String,
    /// What an idle member waits on (crate::work::waiting); `None` while it works, or when nothing.
    #[serde(default)]
    pub waiting: Option<Waiting>,
    /// The tokens of all its finished turns, as the app shows the member (App::with_tokens); the app
    /// adds the running turn's. `None` when no turn reported any, or not filled in (not stored).
    #[serde(default)]
    pub tokens_total: Option<i64>,
    /// When its last turn in this thread ended (started, while it runs), filled in with the tokens:
    /// the app shows who was at work here lately. `None` when it had none, or not filled in.
    #[serde(default)]
    pub last_turn_at: Option<String>,
}

/// What a member between turns waits on, from what the daemon knows (crate::work::waiting).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct Waiting {
    /// wakeup · card · process · review · boss; memory · place: its turn waits for one
    /// (crate::runtime::places)
    pub kind: String,
    /// One line: the wake-up's note; the title of the card waited on; the program and its
    /// subcommand (`cargo build`).
    pub what: String,
    /// Since when (RFC 3339): the wake-up set, the process started, the card wait first seen.
    pub since: String,
    /// A time wake-up: when it fires.
    pub until: Option<String>,
    pub wakeup: Option<i64>,
    /// The card waited on.
    pub card: Option<i64>,
    pub pid: Option<u32>,
}

impl Waiting {
    /// The same thing waited on (its `since` aside).
    pub fn same(&self, o: &Self) -> bool {
        (self.kind.as_str(), self.wakeup, self.card, self.pid) == (o.kind.as_str(), o.wakeup, o.card, o.pid)
    }
}

/// One step of a member's turn: what kind of thing it does, and to what.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct Action {
    /// read · edit · run · search · web · write · think · tool
    pub kind: String,
    /// The file, command, query or address, whole (the app shortens it); for `tool`, the tool's
    /// name and its main argument.
    pub target: String,
    /// Since when a member is on it (only on `Member.action`, set by the store).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub since: Option<String>,
}

impl Action {
    pub fn new(kind: &str, target: impl Into<String>) -> Self {
        Self { kind: kind.into(), target: target.into(), since: None }
    }

    /// The same step (its `since` aside).
    pub fn same(&self, o: &Self) -> bool {
        (&self.kind, &self.target) == (&o.kind, &o.target)
    }

    /// Thinking or writing its answer: not a step of its own.
    pub fn is_step(&self) -> bool {
        !matches!(self.kind.as_str(), "think" | "write")
    }
}

/// A decision's options (`quattro ask --option … --recommend …`).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct Ask {
    /// The question and its context as the lead wrote them (the message text adds the options).
    pub prompt: String,
    pub options: Vec<AskOption>,
    /// The id of the option the lead recommends.
    pub recommended: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct AskOption {
    /// A, B, C … in the order given.
    pub id: String,
    pub label: String,
}

/// The boss's answer to a decision with options: which one.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct Answer {
    /// The decision's message id.
    pub ask: i64,
    /// The option's id.
    pub choice: String,
}

/// A member who was dismissed, and can be brought back as it was (`App::rejoin`).
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct FormerMember {
    #[serde(flatten)]
    pub member: Member,
    /// When and by whom it was dismissed (unknown for members dismissed before this was kept).
    pub removed_at: Option<String>,
    pub removed_by: Option<String>,
    /// When its last turn started.
    pub last_run_at: Option<String>,
    /// Its conversation is still there: it comes back remembering its earlier work.
    #[serde(default)]
    pub memory: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Message {
    pub id: i64,
    pub group_id: i64,
    pub sender: String,
    pub text: String,
    pub mentions: Vec<String>,
    /// chat | system | ask (a decision request to the boss) | aside (what a member said while it
    /// worked: not a message, store/asides.rs)
    pub kind: String,
    /// The message this one answers (quick action "reply"); its author is woken.
    pub reply_to: Option<i64>,
    /// Absolute paths of attached files (copied under `<cwd>/.quattro/attachments/`).
    pub attachments: Vec<String>,
    /// A system notice's code and values (`{ code, params }`, crate::coded::Notice), for the app to
    /// say in its own language; `text` holds the English.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub meta: Option<serde_json::Value>,
    pub created_at: String,
    /// The turn of its sender's that posted it (a member's message written while it worked).
    #[serde(default)]
    pub run_id: Option<i64>,
    /// A decision's options, when it was asked with them.
    #[serde(default)]
    pub ask: Option<Ask>,
    /// The option the boss picked, when this answers a decision with options.
    #[serde(default)]
    pub answer: Option<Answer>,
}

/// Something about a task that one can see is true, on the way to its outcome.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct Checkpoint {
    pub text: String,
    pub done: bool,
    /// When it was ticked (`None` also when nobody kept it).
    pub at: Option<String>,
}

/// What came of a task or a whole thread: how the message begins with which it was handed in or stated.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct CardResult {
    pub text: String,
    pub message: i64,
    pub by: String,
    pub at: String,
    /// The chat that message stands in, when it is not the task's own (the task was moved since). Not kept:
    /// worked out whenever tasks are read (`Store::cards`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group_id: Option<i64>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Card {
    pub id: i64,
    pub group_id: i64,
    pub title: String,
    pub body: String,
    /// The card is done and was asked for without its body (`?light=true`): the card itself has it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub body_left_out: bool,
    /// What people have when it is done, and what they can see come true on the way: read out of the
    /// body (crate::tasks::checkpoints), and there also when that is left out.
    #[serde(default)]
    pub outcome: Option<String>,
    #[serde(default)]
    pub checkpoints: Vec<Checkpoint>,
    /// From when it was handed in, until it is sent back or taken up again.
    #[serde(default)]
    pub result: Option<CardResult>,
    pub status: crate::tasks::CardStatus,
    pub flags: Vec<String>,
    /// What is open on it (handed in, a question, a problem, sent back); `None`: nothing.
    #[serde(default)]
    pub open: Option<CardOpen>,
    /// Why it was given up. Such a card stands at done, but is not finished work: it is left out of a
    /// thread's count, and what waited on it waits on what it waited on.
    #[serde(default)]
    pub dropped: Option<String>,
    /// The open question to the boss that is about it (`quattro ask --card`): its message.
    #[serde(default)]
    pub asks: Option<i64>,
    pub assignee: Option<String>,
    pub created_by: String,
    pub created_at: String,
    pub updated_at: String,
    /// Since when it is in this stage with this assignee (`None`: from before this was kept).
    #[serde(default)]
    pub since: Option<String>,
    /// The card this one is a subtask of (one level: a parent has no parent). A parent's status
    /// follows its children's (CardStatus::parent_of).
    #[serde(default)]
    pub parent: Option<i64>,
    /// Its subtasks, by id.
    #[serde(default)]
    pub children: Vec<i64>,
    /// The cards it waits on (all of them, done or not).
    #[serde(default)]
    pub after: Vec<i64>,
    /// The cards it still waits on (not done yet). Whether to begin before that is the assignee's call.
    #[serde(default)]
    pub waiting_on: Vec<i64>,
    /// The cards that wait on this one.
    #[serde(default)]
    pub unblocks: Vec<i64>,
    /// Tokens of the turns that worked on it (a parent's include its subtasks'); `None` when none.
    #[serde(default)]
    pub usage: Option<CardUsage>,
}

impl Card {
    /// Finished for its member, and not looked at yet.
    pub fn handed_in(&self) -> bool {
        self.open.as_ref().is_some_and(|o| o.kind == SaidKind::Finished)
    }
}

/// What a card's turns used.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct CardUsage {
    #[serde(flatten)]
    pub tokens: Usage,
    /// How many turns.
    pub runs: i64,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Run {
    pub id: i64,
    pub group_id: i64,
    pub member_id: i64,
    pub member: String,
    pub engine: String,
    pub started_at: String,
    pub ended_at: Option<String>,
    /// running | ok | failed | stopped
    pub status: String,
    pub error: Option<String>,
    pub log_path: String,
    /// Steps the agent took so far (its tool calls).
    #[serde(default)]
    pub steps: i64,
    /// Files its steps changed (edits; not the member's scratch folder), first change first.
    #[serde(default)]
    pub files: Vec<String>,
    /// Tokens the model used so far, as the engine reports them; `None` when it reports none.
    #[serde(default)]
    pub tokens: Option<Usage>,
    /// How full the model's context is now, when the engine says.
    #[serde(default)]
    pub context: Option<ContextUse>,
    /// The card it worked on, when that is clear: the one it was woken for or the member's one card in
    /// progress when the turn started, or what the member did during it says so: the last card it began
    /// or ticked a checkpoint of, else the first it handed in or asked about.
    #[serde(default)]
    pub card_id: Option<i64>,
    /// Its latest steps, newest last ([`RECENT_STEPS`] at most).
    #[serde(default)]
    pub recent: Vec<Action>,
}

/// Steps a run keeps in `recent`.
pub const RECENT_STEPS: usize = 5;

/// Tokens a model used, as its engine reports them (no estimates). `input` is new input only:
/// what was read from the prompt cache is `cache_read`, what was written to it `cache_write`.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Usage {
    pub input: i64,
    pub cache_read: i64,
    pub cache_write: i64,
    pub output: i64,
}

/// Absolute counter from an engine. Claude counts per response, Codex per thread.
/// Only the last call of a Codex thread belongs here on its first report.
#[derive(Clone, Copy)]
pub struct TokenReport<'a> {
    pub counter: &'a str,
    pub total: Usage,
    pub first: Usage,
    pub model: Option<&'a str>,
}

impl Usage {
    pub fn total(&self) -> i64 {
        self.input + self.cache_read + self.cache_write + self.output
    }

    pub fn add(&mut self, o: &Self) {
        self.input += o.input;
        self.cache_read += o.cache_read;
        self.cache_write += o.cache_write;
        self.output += o.output;
    }

    /// What `self` has beyond `before`, field by field (a total reported again, grown).
    pub fn since(&self, before: &Self) -> Self {
        Self {
            input: (self.input - before.input).max(0),
            cache_read: (self.cache_read - before.cache_read).max(0),
            cache_write: (self.cache_write - before.cache_write).max(0),
            output: (self.output - before.output).max(0),
        }
    }

    pub fn is_zero(&self) -> bool {
        self.total() == 0
    }
}

/// The model's context: tokens in it now, and its size when the engine says.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub struct ContextUse {
    pub used: i64,
    pub size: Option<i64>,
}

/// Live update pushed to the GUI over server-sent events.
#[derive(Serialize, Clone, Debug)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Event {
    Group {
        group: Group,
    },
    GroupRemoved {
        group_id: i64,
    },
    /// A thread stands differently (store/work.rs).
    Work {
        group_id: i64,
        work: ThreadWork,
    },
    WakeupsChanged {
        group_id: i64,
    },
    /// Which chats of a project change the same files, whole (App::shares).
    Shares {
        group_id: i64,
        shares: Vec<Shares>,
    },
    Message {
        group_id: i64,
        message: Message,
    },
    /// What a member said while it worked (kind `aside`): apart from messages, so that an app that
    /// does not know them leaves them out.
    Aside {
        group_id: i64,
        message: Message,
    },
    Member {
        group_id: i64,
        member: Member,
    },
    /// A member has another name; everything it said and did here is under the new one.
    MemberRenamed {
        group_id: i64,
        from: String,
        to: String,
    },
    MemberRemoved {
        group_id: i64,
        name: String,
    },
    Card {
        group_id: i64,
        card: Card,
    },
    /// A card's owner gave it to the lead: its work is handed in.
    HandedBack {
        group_id: i64,
        card: i64,
        member: String,
    },
    Run {
        group_id: i64,
        run: Run,
    },
    /// A document of the group's library was added, changed, removed or restored (crate::library).
    Library {
        group_id: i64,
    },
    /// The daemon is handing over to a newer version; `waits_for`: the members whose turns it waits
    /// for (crate::daemon::handover).
    Draining {
        waits_for: Vec<String>,
    },
    /// What the boss paused, or who waits for its end, changed (crate::daemon::pause).
    Pause {
        pause: crate::daemon::pause::Paused,
    },
    /// The IM channels changed (login, window, pushes, groups on them): crate::im::Status, each.
    Im {
        channels: serde_json::Value,
    },
    /// This computer's remote control (crate::remote::host::status).
    RemoteHost {
        host: serde_json::Value,
    },
    /// The computers this one is paired with, and how each is (crate::remote::guest::list).
    RemoteHosts {
        hosts: serde_json::Value,
    },
    /// A message from a group here for a group on a paired guest computer (crate::relay); only
    /// that computer's event stream carries it.
    Relay {
        device: i64,
        id: i64,
        item: serde_json::Value,
    },
    /// An engine's usage allowance changed (crate::engine::quota).
    Quota {
        snapshot: crate::engine::quota::Quota,
    },
    /// The settings file changed, or has a mistake now (crate::engine::usage::show).
    UsageSettings {
        settings: serde_json::Value,
    },
    /// An event of a paired computer, as it sent it.
    #[serde(rename = "remote_event")]
    Relayed {
        host: i64,
        event: serde_json::Value,
    },
}

impl Event {
    /// The group (a project or a thread) it is about.
    pub fn group_id(&self) -> Option<i64> {
        match self {
            Self::Group { group } => Some(group.id),
            Self::GroupRemoved { group_id }
            | Self::Work { group_id, .. }
            | Self::WakeupsChanged { group_id }
            | Self::Shares { group_id, .. }
            | Self::Message { group_id, .. }
            | Self::Aside { group_id, .. }
            | Self::Member { group_id, .. }
            | Self::MemberRemoved { group_id, .. }
            | Self::Card { group_id, .. }
            | Self::HandedBack { group_id, .. }
            | Self::Run { group_id, .. }
            | Self::Library { group_id } => Some(*group_id),
            _ => None,
        }
    }
}

impl Member {
    /// A member standing for any member of the engine in a preview (crate::engine::launch): its
    /// own values as placeholders.
    pub fn stand_in(engine: &str) -> Self {
        Self {
            id: 0,
            group_id: 0,
            name: "<member>".into(),
            title: String::new(),
            figure: String::new(),
            role: String::new(),
            engine: engine.into(),
            model: None,
            effort: None,
            instructions: String::new(),
            is_lead: false,
            session_id: None,
            status: "idle".into(),
            activity: String::new(),
            action: None,
            cursor: 0,
            created_at: String::new(),
            waiting: None,
            tokens_total: None,
            last_turn_at: None,
        }
    }
}

/// A valid member name: lowercase ASCII letters, digits, `-`, `_`; starts with a letter.
pub fn valid_name(name: &str) -> bool {
    let mut chars = name.chars();
    matches!(chars.next(), Some(c) if c.is_ascii_lowercase())
        && name.len() <= 24
        && chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_')
        && ![BOSS, SYSTEM, ALL].contains(&name)
}

/// Extracts `@name` mentions (lowercased, deduplicated, in order). An `@`
/// preceded by a letter or digit (an email address) is not a mention, nor is one inside inline code
/// or a fenced code block (the app marks mentions by the same rule: `codeParts`, tokenize.ts).
#[expect(clippy::string_slice, reason = "the spans are the parser's, one after the other")]
pub fn parse_mentions(text: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut said = String::new();
    let mut end = 0;
    for (event, span) in Parser::new(text).into_offset_iter() {
        if matches!(event, MdEvent::Code(_) | MdEvent::Start(Tag::CodeBlock(CodeBlockKind::Fenced(_)))) {
            said.push_str(&text[end..span.start]);
            said.push(' ');
            end = span.end;
        }
    }
    said.push_str(&text[end..]);
    let chars: Vec<char> = said.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '@' && (i == 0 || !chars[i - 1].is_ascii_alphanumeric()) {
            let mut j = i + 1;
            while j < chars.len() && (chars[j].is_ascii_alphanumeric() || chars[j] == '-' || chars[j] == '_') {
                j += 1;
            }
            if j > i + 1 {
                let name = chars[i + 1..j].iter().collect::<String>().to_ascii_lowercase();
                if !out.contains(&name) {
                    out.push(name);
                }
            }
            i = j;
        } else {
            i += 1;
        }
    }
    out
}

/// Unix seconds, as the starts of processes are counted (0 for a time before 1970).
pub fn unix(secs: i64) -> u64 {
    u64::try_from(secs).unwrap_or(0)
}

pub fn unix_now() -> u64 {
    unix(chrono::Utc::now().timestamp())
}

pub fn now() -> String {
    chrono::Local::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mentions() {
        assert_eq!(parse_mentions("@fe 看一下, cc @be2."), vec!["fe", "be2"]);
        assert_eq!(parse_mentions("mail a@b.com"), Vec::<String>::new());
        assert_eq!(parse_mentions("@Lead @lead"), vec!["lead"]);
        assert_eq!(parse_mentions("你好@fe，谢谢"), vec!["fe"]);
        assert_eq!(parse_mentions("@dev_ ok"), vec!["dev_"]);
    }

    #[test]
    fn mentions_inside_code_do_not_count() {
        assert_eq!(parse_mentions("write `@fe` or ``a ` @all``"), Vec::<String>::new());
        assert_eq!(parse_mentions("so:\n```sh\nsay \"@fe\"\n\n@all\n```\ndone"), Vec::<String>::new());
        assert_eq!(parse_mentions("- so:\n  ~~~\n  @fe\n  ~~~"), Vec::<String>::new());
        // beside code, and after a lone backtick
        assert_eq!(parse_mentions("@be2 run `say @fe`, @ops too"), vec!["be2", "ops"]);
        assert_eq!(parse_mentions("```\n@fe\n```\n@be2 看一下"), vec!["be2"]);
        assert_eq!(parse_mentions("a ` stays, @fe"), vec!["fe"]);
        assert_eq!(parse_mentions("```\n@fe never closed"), Vec::<String>::new());
        assert_eq!(parse_mentions("```a``` @fe"), vec!["fe"]);
        assert_eq!(parse_mentions("```\n```\n@fe"), vec!["fe"]);
    }

    #[test]
    fn names() {
        assert!(valid_name("be2"));
        assert!(!valid_name("2be"));
        assert!(!valid_name("boss"));
        assert!(!valid_name("Fe"));
    }
}
