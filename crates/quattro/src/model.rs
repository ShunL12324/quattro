//! Shared data types: what the daemon stores and what the API returns.

use serde::{Deserialize, Serialize};

/// One conversation of a member: in a topic (a top-level card's id), or at the group's desk (0).
/// What runs, is pending, was read and is stopped belongs to a seat, never to the bare member.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct Seat {
    pub member: i64,
    pub topic: i64,
}

impl Seat {
    pub fn new(member: i64, topic: i64) -> Self {
        Self { member, topic }
    }

    pub fn desk(member: i64) -> Self {
        Self { member, topic: 0 }
    }

    /// The seat's own folder: the member's for the desk (as before forum mode), one inside it for
    /// each topic.
    pub fn dir(self, home: &std::path::Path) -> std::path::PathBuf {
        let member = home.join("members").join(self.member.to_string());
        if self.topic == 0 { member } else { member.join("topics").join(self.topic.to_string()) }
    }
}

/// A section of a group's forum: the group's own, renamed freely (topics hold its id).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct Section {
    pub id: i64,
    pub name: String,
}

fn is_zero(n: &i64) -> bool {
    *n == 0
}

/// Reserved sender name of the human boss.
pub const BOSS: &str = "boss";
/// Reserved sender name of daemon notices.
pub const SYSTEM: &str = "system";
/// Mention that addresses every agent member.
pub const ALL: &str = "all";

pub const ENGINES: &[&str] = &["claude", "codex", "agy"];
/// Three stages. Review is not a stage: not every card needs one.
pub const CARD_STATUSES: &[&str] = &["todo", "doing", "done"];
/// Flags sit beside the stage and can combine: blocked, waiting on the boss.
/// A run (and its member's activity) cut short by a daemon restart. A fixed value the app recognises
/// and says in its own language (apps/gui/src/lib/format.ts, INTERRUPTED); the CLI shows it as is.
pub const INTERRUPTED: &str = "interrupted: the daemon stopped";

pub const CARD_FLAGS: &[&str] = &["blocked", "needs"];

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Group {
    pub id: i64,
    pub name: String,
    pub cwd: String,
    /// How many agent-to-agent wakes may happen before the boss speaks again.
    pub chain_budget: i64,
    /// Agent-triggered runs since the boss last spoke.
    pub chain_used: i64,
    /// Agents stop waking each other until the boss speaks again.
    pub paused: bool,
    /// The IM channel the group is on ("wechat"): its lead can reach the boss there, and the boss
    /// can write to it from there. At most one per group.
    pub im_channel: Option<String>,
    pub created_at: String,
    /// Forum mode: work is in topics, each member with one conversation per topic.
    #[serde(default)]
    pub topics_on: bool,
    /// The newest message when forum mode was first turned on: up to it is history.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub topics_from: Option<i64>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub sections: Vec<Section>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Member {
    pub id: i64,
    pub group_id: i64,
    pub name: String,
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
    /// What an idle member waits on (crate::waiting); `None` while it works, or when nothing.
    #[serde(default)]
    pub waiting: Option<Waiting>,
    /// The tokens of all its finished turns, as the app shows the member (App::with_tokens); the app
    /// adds the running turn's. `None` when no turn reported any, or not filled in (not stored).
    #[serde(default)]
    pub tokens_total: Option<i64>,
    /// The topic whose conversation this is (its session, status, cursor …); 0: the desk's.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub topic: i64,
}

/// What a member between turns waits on, from what the daemon knows (crate::waiting).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct Waiting {
    /// wakeup · card · process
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
    pub fn same(&self, o: &Waiting) -> bool {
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
}

impl Action {
    pub fn new(kind: &str, target: impl Into<String>) -> Self {
        Self { kind: kind.into(), target: target.into() }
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
    /// chat | system | ask (a decision request to the boss)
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
    /// The topic it is in; `None`: the desk, or a group without topics.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub topic: Option<i64>,
    /// The subtask it is about.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub card: Option<i64>,
    /// The topic its sender's conversation is in (a member writing into another topic).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from_topic: Option<i64>,
    /// A decision: the message that settled it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub answered_by: Option<i64>,
    /// Filed from the desk: the original message.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub forwarded_from: Option<i64>,
    /// A post's number in its topic; a comment has the post it is under instead.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub floor: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub floor_id: Option<i64>,
    /// What the exchange under this post came to.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub settled: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Card {
    pub id: i64,
    pub group_id: i64,
    pub title: String,
    pub body: String,
    pub status: String,
    pub flags: Vec<String>,
    pub assignee: Option<String>,
    pub created_by: String,
    pub created_at: String,
    pub updated_at: String,
    /// The card this one is a subtask of (one level: a parent has no parent). A parent's status
    /// follows its children's (store::derived_status).
    #[serde(default)]
    pub parent: Option<i64>,
    /// Its subtasks, by id.
    #[serde(default)]
    pub children: Vec<i64>,
    /// The cards it waits on (all of them, done or not).
    #[serde(default)]
    pub after: Vec<i64>,
    /// The cards it still waits on (not done yet): empty means it is free to start.
    #[serde(default)]
    pub waiting_on: Vec<i64>,
    /// The cards that wait on this one.
    #[serde(default)]
    pub unblocks: Vec<i64>,
    /// Tokens of the turns that worked on it (a parent's include its subtasks'); `None` when none.
    #[serde(default)]
    pub usage: Option<CardUsage>,
    /// A topic's section (Group::sections).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub section: Option<i64>,
    #[serde(default)]
    pub pinned: bool,
    /// What the topic has come to so far; its result once it is closed.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub conclusion: String,
    /// The post with the result.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result_message: Option<i64>,
    /// Closed because it went into this topic.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub merged_into: Option<i64>,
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
    /// The card it worked on, when that is clear: the member's one card in progress when the turn
    /// started, or the card it moved to `doing` during the turn (the last one).
    #[serde(default)]
    pub card_id: Option<i64>,
    /// Its latest steps, newest last ([`RECENT_STEPS`] at most).
    #[serde(default)]
    pub recent: Vec<Action>,
    /// The topic the turn was in.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub topic: i64,
}

impl Run {
    pub fn seat(&self) -> Seat {
        Seat::new(self.member_id, self.topic)
    }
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

impl Usage {
    pub fn total(&self) -> i64 {
        self.input + self.cache_read + self.cache_write + self.output
    }

    pub fn add(&mut self, o: &Usage) {
        self.input += o.input;
        self.cache_read += o.cache_read;
        self.cache_write += o.cache_write;
        self.output += o.output;
    }

    /// What `self` has beyond `before`, field by field (a total reported again, grown).
    pub fn since(&self, before: &Usage) -> Usage {
        Usage {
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
    Message {
        group_id: i64,
        message: Message,
    },
    Member {
        group_id: i64,
        member: Member,
    },
    MemberRemoved {
        group_id: i64,
        name: String,
    },
    Card {
        group_id: i64,
        card: Card,
    },
    Run {
        group_id: i64,
        run: Run,
    },
    /// A document of the group's library was added, changed, removed or restored (crate::library).
    Library {
        group_id: i64,
    },
    /// The daemon is handing over to a newer version: the turns running finish, nothing new starts.
    Draining,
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
    /// An engine's usage allowance changed (crate::quota).
    Quota {
        snapshot: crate::quota::Quota,
    },
    /// An event of a paired computer, as it sent it.
    #[serde(rename = "remote_event")]
    Relayed {
        host: i64,
        event: serde_json::Value,
    },
}

impl Member {
    pub fn seat(&self) -> Seat {
        Seat::new(self.id, self.topic)
    }

    /// Whether this conversation wrote the message (not the member from another topic).
    pub fn wrote(&self, m: &Message) -> bool {
        m.sender == self.name && m.from_topic.unwrap_or(0) == self.topic
    }

    /// A member standing for any member of the engine in a preview (crate::engine::launch): its
    /// own values as placeholders.
    pub fn stand_in(engine: &str) -> Self {
        Self {
            id: 0,
            group_id: 0,
            name: "<member>".into(),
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
            topic: 0,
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
/// preceded by a letter or digit (an email address) is not a mention.
pub fn parse_mentions(text: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let chars: Vec<char> = text.chars().collect();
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
    fn names() {
        assert!(valid_name("be2"));
        assert!(!valid_name("2be"));
        assert!(!valid_name("boss"));
        assert!(!valid_name("Fe"));
    }
}
