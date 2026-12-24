//! What the core and its clients (the app, the command line, later WeChat and other computers) say to
//! each other. The only place these types are written: `contract/contract.ts` is generated from here
//! (`UPDATE=1 cargo test -p quattro-core --test contract`). The rules are in `contract/README.md`.

use std::collections::BTreeMap;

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
    /// Its folder cannot be found.
    pub missing: bool,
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
    /// What it is for, in a few words of the boss's language; `null`: a moderator.
    pub role: Option<String>,
    /// The one post it is there for (its moderator, or a helper for the time); `null`: a standing member.
    pub post: Option<Id>,
    /// It left the project: its words stay, nobody can call it.
    pub left: bool,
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
    /// Where it was split off.
    pub origin: Option<Origin>,
    /// The post it was joined to: that one goes on with it, this one is done.
    pub joined: Option<Id>,
    /// A later post that changed what this one came to; its `result` is out of date. Solved again, it is not.
    pub newer: Option<Id>,
    pub state: PostState,
    /// Why its last turn failed, when it is `halted` over that, or has a `retry_at`; for the boss.
    pub error: Option<String>,
    /// The service cannot be reached, or its quota is used up: when the next try is, by itself. `resume` or a
    /// comment of the boss's tries at once. Only while it is `doing`; others in it may be at work meanwhile.
    pub retry_at: Option<Ms>,
    /// It goes on by itself once this other post is done: it needs what that one is making, or its work is ready and
    /// that one is not through with the project's folder. Only while it is `doing`.
    pub waits_for: Option<Id>,
    /// One line for the boss: how it ended.
    pub result: Option<String>,
    /// One step left for the boss after solving the post.
    pub todo: Option<String>,
    /// What tells the boss most, in one line of plain text: the question that waits for them, else the newest
    /// comment that is neither a piece of work nor below one.
    pub last: Option<Line>,
    /// Since the boss last looked, it was solved, stopped, or a member spoke to the boss in it.
    pub news: bool,
    /// Members' comments since then; all of them if the boss never looked.
    #[cfg_attr(feature = "ts", ts(type = "number"))]
    pub fresh: i64,
    /// When the boss last looked; `null`: never. What came later is new to them.
    pub seen_at: Option<Ms>,
    /// Who works on it right now.
    pub working: Vec<Id>,
    /// Piece titles for the working members on a piece. Other working members are on the post itself.
    #[serde(default)]
    #[cfg_attr(feature = "ts", ts(type = "Partial<Record<Id, string>>"))]
    pub working_on: BTreeMap<Id, String>,
    /// How its pieces of work stand, in their order; empty: it was not split.
    pub work: Vec<WorkState>,
    pub created_at: Ms,
    /// When something last happened in it: lists sort by this.
    pub active_at: Ms,
    /// When it was solved or joined to another; `null`: it is open.
    pub done_at: Option<Ms>,
}

/// Worked out by the core, never stored.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(rename_all = "snake_case")]
pub enum PostState {
    /// A question of its moderator's waits for the boss.
    Asking,
    /// Nobody goes on until the boss writes in it or lets it go on: the boss stopped it, a member failed twice,
    /// 40 turns went by without the boss or a piece done, or nobody knew how to go on.
    Halted,
    Doing,
    Done,
}

/// Where a post was split off: from a comment, or (`null`) from the post itself.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(deny_unknown_fields)]
pub struct Origin {
    pub post: Id,
    pub comment: Option<Id>,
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

/// A piece of work: a comment of the moderator's on the post itself that got a title and an owner. The
/// comment says what to do; what is said about it hangs below that comment.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(deny_unknown_fields)]
pub struct Work {
    /// The id of the comment it is.
    pub id: Id,
    pub rev: Rev,
    pub post: Id,
    pub title: String,
    /// Who does it: the only one to change files for it.
    pub owner: Id,
    /// Who looks on and is asked.
    pub helpers: Vec<Id>,
    /// The pieces that must be done first.
    pub after: Vec<Id>,
    pub state: WorkState,
    /// The boss stopped it: nobody goes on with it until they write in it or let it go on.
    pub stopped: bool,
    /// One line for the boss: how it ended; set from `review` on.
    pub result: Option<String>,
    /// When it ended; in `review`, when its owner said that it is done. `null`: neither yet.
    pub done_at: Option<Ms>,
    /// It ended without its owner's word: nothing of it came in.
    pub dropped: bool,
    /// The newest comment below it, in one line of plain text.
    pub last: Option<Line>,
    /// `null`: it changed no files so far.
    pub branch: Option<Branch>,
}

/// Worked out by the core, never stored.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(rename_all = "snake_case")]
pub enum WorkState {
    /// One of `after` is not done.
    Waiting,
    /// A question about it waits for the boss.
    Asking,
    Doing,
    /// Its owner is done; its branch waits for the moderator to merge it.
    Review,
    /// Merged, or done without a branch, or dropped.
    Done,
}

/// The git branch of a piece of work.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(deny_unknown_fields)]
pub struct Branch {
    pub name: String,
    /// The branch it came from and is merged into.
    pub into: String,
    /// What it changes against that one, as of its owner's last turn (or its merge).
    #[cfg_attr(feature = "ts", ts(type = "number"))]
    pub files: i64,
    #[cfg_attr(feature = "ts", ts(type = "number"))]
    pub added: i64,
    #[cfg_attr(feature = "ts", ts(type = "number"))]
    pub removed: i64,
    /// The names of those files, from the top of the repository; the first 200. Empty while `files` is not:
    /// measured before names were kept.
    pub paths: Vec<String>,
    /// The working folder its owner changes files in; `null`: gone, as the piece is done.
    pub folder: Option<String>,
    pub merged: bool,
}

/// A question to the boss: a comment of the moderator's, on the post or below a piece of work, that waits for an
/// answer. Only what hangs on it waits; all else goes on.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(deny_unknown_fields)]
pub struct Question {
    /// The id of the comment it is.
    pub id: Id,
    pub rev: Rev,
    pub post: Id,
    /// The piece of work it is about; `null`: the post.
    pub work: Option<Id>,
    /// What there is to choose from, two to four, a short line each; empty: it wants words.
    pub options: Vec<String>,
    /// The one the moderator would take: its place in `options`.
    #[cfg_attr(feature = "ts", ts(type = "number | null"))]
    pub best: Option<i64>,
    pub state: QuestionState,
    /// The one the boss took.
    #[cfg_attr(feature = "ts", ts(type = "number | null"))]
    pub picked: Option<i64>,
    /// The boss's comment that answers it.
    pub answer: Option<Id>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(rename_all = "snake_case")]
pub enum QuestionState {
    Open,
    Answered,
    /// No longer asked: settled in another way, or the post was solved.
    Withdrawn,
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
    /// The piece of work its running turn is about; `null`: the post itself, or no turn runs.
    pub work: Option<Id>,
    /// Why it failed, for the boss; set only then.
    pub error: Option<String>,
    /// What all its turns in this post used.
    pub tokens: Tokens,
    /// Files it committed right in the project's folder (a moderator does small things without a piece of
    /// work), each with its last commit, in the order of those; the last 200. Only what is known to be its own.
    pub changed: Vec<Changed>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(deny_unknown_fields)]
pub struct Changed {
    /// From the top of the repository.
    pub path: String,
    pub at: Ms,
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
    /// Has something to do, but the members of this post ran 40 turns without a word from the boss and
    /// without a piece of work done: they go on when the boss writes in it.
    Halted,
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
    /// The post it has open, for its comments, pieces of work and sessions.
    pub post: Option<Id>,
    /// What it has of that post: the `rev` of the last `Sync` that covered it; 0: nothing.
    pub post_since: Rev,
    /// The boss has it in front: on the screen, with the focus. On `/live` only.
    #[serde(default)]
    pub front: bool,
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
    /// Drop all cached rows before applying this snapshot. The database or the set of visible projects changed.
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
    pub work: Vec<Work>,
    pub question: Vec<Question>,
    pub session: Vec<Session>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(rename_all = "snake_case")]
pub enum ChangeKind {
    Added,
    Changed,
    Removed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(rename_all = "snake_case")]
pub enum ChangeType {
    Text,
    Image,
    Binary,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
pub struct ChangedFile {
    pub path: String,
    pub kind: ChangeKind,
    pub added: usize,
    pub removed: usize,
    pub r#type: ChangeType,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
pub struct ChangeList {
    pub files: Vec<ChangedFile>,
    pub total: usize,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
pub struct FilePatch {
    pub patch: String,
    pub cut: bool,
}

/// The answer to `GET /find`: what fits best first, at most 50.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(deny_unknown_fields)]
pub struct FindResult {
    pub hits: Vec<Found>,
    /// More than 50 matched; only the first 50 are listed.
    pub more: bool,
    /// Nothing has all the words: `hits` are the few posts most like them, one hit each.
    pub near: bool,
}

/// One match in `FindResult`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(deny_unknown_fields)]
pub struct Found {
    pub post: Id,
    /// The comment it was found in; `null`: the post's title, text or result.
    pub comment: Option<Id>,
    /// The name of the member who wrote that comment or post; `null`: the boss.
    pub by: Option<String>,
    /// The words around it, in one line of plain text.
    pub text: String,
}

/// The answer to `GET /engines`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(deny_unknown_fields)]
pub struct EngineInfo {
    pub engine: Engine,
    /// `null`: it can be used; else what is missing, for the boss (not installed, not signed in).
    pub missing: Option<String>,
    /// What a member's `model` can be, its own default first.
    pub models: Vec<String>,
}

/// The answer to `GET /about`: the core itself. Who works is in the rows.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(deny_unknown_fields)]
pub struct About {
    pub version: String,
    /// The data folder.
    pub home: String,
    pub started_at: Ms,
}

/// The answer to `GET /wechat` and `POST /wechat`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(deny_unknown_fields)]
pub struct WeChat {
    pub state: WeChatState,
    /// While `state` is `scan`: the QR code, an SVG drawing.
    pub qr: Option<String>,
    /// Why connecting did not work, for the boss.
    pub error: Option<String>,
    /// What is due and waits until the boss writes there.
    #[cfg_attr(feature = "ts", ts(type = "number"))]
    pub waits: i64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(rename_all = "snake_case")]
pub enum WeChatState {
    /// No account.
    None,
    /// The code is being fetched.
    Starting,
    /// `qr` waits to be scanned with the phone.
    Scan,
    /// Scanned: to be confirmed on the phone.
    Confirm,
    /// The phone shows a number, which `code` passes on.
    Code,
    On,
    Off,
    /// The login ran out: `connect` again.
    Expired,
}

/// The body of `POST /wechat`. `lang`: `zh` or `en`, what the core's own words there are in.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(tag = "do", rename_all = "snake_case")]
pub enum WeChatAct {
    Connect {
        lang: String,
    },
    Code {
        code: String,
    },
    /// Connecting ends; an account that was there stays.
    Cancel,
    On {
        lang: String,
    },
    Off,
    /// The account is forgotten.
    Disconnect,
}

/// The answer to `POST /file`: something the boss or a member put into a text. A text names it as
/// `quattro:file/ID`, in a Markdown image or link.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(ts_rs::TS))]
#[serde(deny_unknown_fields)]
pub struct File {
    pub id: Id,
    pub name: String,
    #[cfg_attr(feature = "ts", ts(type = "number"))]
    pub size: i64,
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
    /// Boss: reconnect the project to its moved folder. The id is the project's.
    Move { project: Id, path: String },
    /// Boss: take the project off the lists. Its history comes back when the folder is added again.
    /// Working and queued members need confirmation with `stop`. The id is the project's.
    Remove { project: Id, stop: bool },
    /// A new post, which gets its own moderator. `origin`: it is split off there, and with an empty `body` its
    /// text is that comment's. A moderator splits off only what the boss wrote in its own post. The id is the
    /// post's.
    Post { project: Id, body: String, origin: Option<Origin> },
    /// Boss, or the post's moderator: it is about the same as `into`, which gets its text as a comment and
    /// goes on with it. The id is that comment's.
    Join { post: Id, into: Id },
    /// Boss: looked at the post. The id is the post's.
    Seen { post: Id },
    /// Boss: clear the step left at solve time. The id is the post's.
    Ticked { post: Id },
    /// Boss: its running turns end, and nobody goes on until the boss writes in it or lets it go on. With
    /// `work`, only that piece's turn, and its owner is told so. The id is the post's.
    Stop { post: Id, work: Option<Id> },
    /// Boss: whoever stopped or failed in the post goes on; with `work`, other pieces that were stopped stay so.
    /// The id is the post's.
    Resume { post: Id, work: Option<Id> },
    /// Boss: a comment that answers the question, with one of its options, with words, or both. Any answer to
    /// that comment with `say` is one too. The id is the comment's.
    Answer {
        question: Id,
        #[cfg_attr(feature = "ts", ts(type = "number | null"))]
        option: Option<i64>,
        body: Option<String>,
    },
    /// Moderator: a question to the boss. It takes the place of an open one about the same piece. The id is the
    /// comment's.
    Ask {
        post: Id,
        work: Option<Id>,
        body: String,
        options: Vec<String>,
        #[cfg_attr(feature = "ts", ts(type = "number | null"))]
        best: Option<i64>,
    },
    /// Moderator: no longer asked. The id is the question's.
    Withdraw { question: Id },
    /// Boss: a new standing member (`member` is `null`), or a change of one. The id is the member's.
    Member { project: Id, member: Option<Id>, name: String, role: String, engine: Engine, model: Option<String> },
    /// Boss: the member leaves; its running turns end and the moderators of its pieces are told. The id is the
    /// member's.
    Leave { member: Id },
    /// A comment. Who it wakes is in `contract/README.md`. The boss's in a solved post opens the post again.
    /// The id is the comment's.
    Say { post: Id, parent: Option<Id>, body: String },
    /// Moderator: what the post is called and filed under.
    Title { post: Id, title: String, section: Option<String> },
    /// Moderator: solved, with one line for the boss. Every piece of work must be done. A quick answer comes
    /// whole: `body` is said first (it answers what woke the moderator), `title` and `section` name the post.
    /// `replaces`: solved posts of the project whose result this one changed, which get it as their `newer`; others
    /// are passed over. The id is the post's.
    Solve {
        post: Id,
        result: String,
        todo: Option<String>,
        title: Option<String>,
        section: Option<String>,
        body: Option<String>,
        #[serde(default)]
        replaces: Vec<Id>,
    },
    /// Moderator: a new piece of work. Members are named, as with `@name`; `body` is the comment that says
    /// what to do. Its owner is woken, once all of `after` are done. The id is the comment's.
    Start { post: Id, title: String, body: String, owner: String, helpers: Vec<String>, after: Vec<Id> },
    /// Owner: the piece's own branch and folder, made the first time. The id is the piece's.
    Branch { work: Id },
    /// Moderator: a folder to change files in without a piece of work: the project's own, or one of this post's
    /// while another post works there. The id is the post's.
    Place { post: Id },
    /// Moderator: the post needs what `other`, an open post of the project, is making. It stays `doing`, and its
    /// moderator is woken once that one is solved. The id is the post's.
    Wait { post: Id, other: Id },
    /// Owner: the piece is done, with one line for the boss. The id is the piece's.
    Done { work: Id, result: String },
    /// Moderator: the piece's branch goes into the one it came from. The id is the piece's.
    Merge { work: Id },
    /// Moderator: the piece ends without its owner's word and without its branch. The id is the piece's.
    Drop { work: Id, result: String },
    /// Moderator: a new member, for this post, or to `stay` in the project. The id is the member's.
    Hire { post: Id, name: String, role: String, stay: bool },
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
    /// 409: not as things stand (a branch that does not merge, a post with work that is not done).
    Conflict,
    /// 410: the git history or working folder is no longer available.
    Gone,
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
