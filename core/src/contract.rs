//! What the core and its clients (the app, the command line, later WeChat and other computers) say to
//! each other. The only place these types are written: `contract/contract.ts` is generated from here
//! (`UPDATE=1 cargo test -p quattro-core --test contract`). The rules are in `contract/README.md`.

use serde::{Deserialize, Serialize};

/// The number of a row in its table.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS), ts(type = "number"))]
pub struct Id(pub i64);

/// A number that grows by one with every write to the database. A row carries the one of its last change.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS), ts(type = "number"))]
pub struct Rev(pub i64);

/// Milliseconds since 1970, UTC.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS), ts(type = "number"))]
pub struct Ms(pub i64);

// ---------------------------------------------------------------- rows

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(deny_unknown_fields)]
pub struct Project {
    pub id: Id,
    pub rev: Rev,
    pub name: String,
    /// Its folder.
    pub path: String,
    /// What its posts can be filed under. A new project has Feature, Issue, Design, Discussion and Question,
    /// which the app shows in its own language; any other is shown as it is.
    pub sections: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(deny_unknown_fields)]
pub struct Member {
    pub id: Id,
    pub rev: Rev,
    pub project: Id,
    pub name: String,
    /// The name of its portrait's form in the kit.
    pub form: String,
    pub engine: Engine,
    /// `null`: the engine's own default.
    pub model: Option<String>,
    /// The one post it is there for (a post's moderator); `null`: a standing member.
    pub post: Option<Id>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(rename_all = "snake_case")]
pub enum Engine {
    Claude,
    Codex,
    Agy,
}

/// A post as lists show it. Its text is the boss's words; its comments come with the post itself.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(deny_unknown_fields)]
pub struct Post {
    pub id: Id,
    pub rev: Rev,
    /// The key it was sent with (see `Request`).
    pub key: String,
    pub project: Id,
    /// Its number in the project, shown as `#12`.
    #[cfg_attr(feature = "ts", ts(type = "number"))]
    pub n: i64,
    /// The first line of the text until the moderator gives it a title.
    pub title: String,
    pub section: Option<String>,
    pub body: String,
    /// `null`: the boss.
    pub author: Option<Id>,
    pub moderator: Id,
    pub state: PostState,
    /// One line for the boss: how it ended.
    pub result: Option<String>,
    /// The newest comment, in one line of plain text.
    pub last: Option<Line>,
    /// Who works on it right now.
    pub working: Vec<Id>,
    pub created_at: Ms,
    /// When something last happened in it: lists sort by this.
    pub active_at: Ms,
}

/// Worked out by the core, never stored.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(rename_all = "snake_case")]
pub enum PostState {
    Doing,
    Done,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(deny_unknown_fields)]
pub struct Line {
    /// `null`: the boss.
    pub by: Option<Id>,
    pub text: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(deny_unknown_fields)]
pub struct Comment {
    pub id: Id,
    pub rev: Rev,
    /// The key it was sent with (see `Request`).
    pub key: String,
    pub post: Id,
    /// The comment it answers; `null`: the post itself.
    pub parent: Option<Id>,
    /// `null`: the boss.
    pub author: Option<Id>,
    /// Markdown; `@name` names a member, `@boss` the boss.
    pub body: String,
    pub created_at: Ms,
}

/// A member in a post.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(deny_unknown_fields)]
pub struct Session {
    pub id: Id,
    pub rev: Rev,
    pub post: Id,
    pub member: Id,
    pub state: SessionState,
    /// Why it failed, for the boss; set only then.
    pub error: Option<String>,
    /// What all its turns in this post used.
    pub tokens: Tokens,
}

/// Worked out by the core, never stored.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(rename_all = "snake_case")]
pub enum SessionState {
    /// Has something to do and waits for a place to run.
    Queued,
    Working,
    Resting,
    /// Its last turn failed twice; the next comment that wakes it starts it again.
    Failed,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(deny_unknown_fields)]
pub struct Tokens {
    /// Input not read from the cache.
    #[cfg_attr(feature = "ts", ts(type = "number"))]
    pub input: i64,
    #[cfg_attr(feature = "ts", ts(type = "number"))]
    pub cached: i64,
    #[cfg_attr(feature = "ts", ts(type = "number"))]
    pub output: i64,
}

// ---------------------------------------------------------------- reading

/// What a client follows. As the query of `GET /sync`, and as a text message on `/live`, where a new
/// one replaces the one before.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(deny_unknown_fields)]
pub struct Watch {
    /// The database the client's rows are from (`Sync::db`); `null` on the first time.
    pub db: Option<String>,
    /// What it has of projects, members and posts: the `rev` of the last `Sync`; 0: nothing.
    pub since: Rev,
    /// The post it has open, for its comments and sessions.
    pub post: Option<Id>,
    /// What it has of that post: the `rev` of the last `Sync` that covered it; 0: nothing.
    pub post_since: Rev,
}

/// The rows that changed. The answer to `GET /sync`; on `/live` the first one comes at once (also when
/// nothing changed), then one after every change.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(deny_unknown_fields)]
pub struct Sync {
    pub db: String,
    /// The client now has everything up to here.
    pub rev: Rev,
    /// The client's rows are from another database: drop them all first.
    pub reset: bool,
    /// The post this covers besides the lists.
    pub post: Option<Id>,
    pub rows: Rows,
}

/// Each row replaces the one with its id. A table without changes is an empty list.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(deny_unknown_fields)]
pub struct Rows {
    pub project: Vec<Project>,
    pub member: Vec<Member>,
    pub post: Vec<Post>,
    pub comment: Vec<Comment>,
    pub session: Vec<Session>,
}

/// What a member is doing this moment, in one line. Never stored; sent for the open post, once at the
/// start and then as it changes.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(deny_unknown_fields)]
pub struct Now {
    pub session: Id,
    /// `null`: nothing to show any more.
    pub text: Option<String>,
}

/// A text message from the core on `/live`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(rename_all = "snake_case")]
pub enum Push {
    Sync(Sync),
    Now(Now),
}

// ---------------------------------------------------------------- writing

/// The body of `POST /do`. A request sent again with the same key does nothing and gets the first answer.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
pub struct Request {
    pub key: String,
    #[serde(flatten)]
    pub act: Act,
}

/// Who asks is told by the token, never by the request.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(tag = "do", rename_all = "snake_case")]
pub enum Act {
    /// Boss: a folder becomes a project (or is one already: its id). The id is the project's.
    Project { path: String },
    /// Boss: a new post, which gets its own moderator. The id is the post's.
    Post { project: Id, body: String },
    /// A comment. The boss's wakes the moderator, or the author of `parent`; in a solved post it opens
    /// the post again. The id is the comment's.
    Say { post: Id, parent: Option<Id>, body: String },
    /// Moderator: what the post is called and filed under.
    Title { post: Id, title: String, section: Option<String> },
    /// Moderator: solved, with one line for the boss. A quick answer comes whole: `body` is said first (it
    /// answers what woke the moderator), `title` and `section` name the post. The id is the post's.
    Solve { post: Id, result: String, title: Option<String>, section: Option<String>, body: Option<String> },
}

/// The answer to `POST /do`: status 200 with `Did`, any other status with `Refused`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(deny_unknown_fields)]
pub struct Did {
    pub rev: Rev,
    pub id: Id,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(deny_unknown_fields)]
pub struct Refused {
    pub code: Refusal,
    /// In English, for the member who sent it; the app words its own from the code.
    pub message: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(rename_all = "snake_case")]
pub enum Refusal {
    /// 400: the request makes no sense (an empty text, a folder that is not there).
    Invalid,
    /// 401: no such token.
    Unknown,
    /// 403: not this one's to do.
    NotAllowed,
    /// 404: no such row.
    NotFound,
}

/// `<data folder>/core.json`, there while a core runs. How the app and the command line find it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(deny_unknown_fields)]
pub struct Core {
    /// `http://127.0.0.1:PORT`
    pub url: String,
    /// The boss's token.
    pub token: String,
    pub version: String,
    pub pid: u32,
}
