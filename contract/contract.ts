// Generated from core/src/contract.rs, do not edit. How to use it: contract/README.md

/**
 * The number of a row in its table.
 */
export type Id = number;

/**
 * A number that grows by one with every write to the database. A row carries the one of its last change.
 */
export type Rev = number;

/**
 * Milliseconds since 1970, UTC.
 */
export type Ms = number;

export type Project = { id: Id, rev: Rev, name: string, 
/**
 * Its folder.
 */
path: string, 
/**
 * Its folder cannot be found.
 */
missing: boolean, 
/**
 * What its posts can be filed under. A new project has Feature, Issue, Design, Discussion and Question,
 * which the app shows in its own language; any other is shown as it is.
 */
sections: Array<string>, };

export type Member = { id: Id, rev: Rev, project: Id, name: string, 
/**
 * The name of its portrait's form in the kit.
 */
form: string, engine: Engine, 
/**
 * `null`: the engine's own default.
 */
model: string | null, 
/**
 * What it is for, in a few words of the boss's language; `null`: a moderator.
 */
role: string | null, 
/**
 * The one post it is there for (its moderator, or a helper for the time); `null`: a standing member.
 */
post: Id | null, 
/**
 * It left the project: its words stay, nobody can call it.
 */
left: boolean, };

export type Engine = "claude" | "codex" | "agy";

/**
 * A post as lists show it. Its text is the boss's words; its comments come with the post itself.
 */
export type Post = { id: Id, rev: Rev, 
/**
 * The key it was sent with (see `Request`).
 */
key: string, project: Id, 
/**
 * Its number in the project, shown as `#12`.
 */
n: number, 
/**
 * The first line of the text until the moderator gives it a title.
 */
title: string, section: string | null, body: string, 
/**
 * `null`: the boss.
 */
author: Id | null, moderator: Id, 
/**
 * Where it was split off.
 */
origin: Origin | null, 
/**
 * The post it was joined to: that one goes on with it, this one is done.
 */
joined: Id | null, 
/**
 * A later post that changed what this one came to; its `result` is out of date. Solved again, it is not.
 */
newer: Id | null, state: PostState, 
/**
 * Why its last turn failed, when it is `halted` over that, or has a `retry_at`; for the boss.
 */
error: string | null, 
/**
 * The service cannot be reached, or its quota is used up: when the next try is, by itself. `resume` or a
 * comment of the boss's tries at once. Only while it is `doing`; others in it may be at work meanwhile.
 */
retry_at: Ms | null, 
/**
 * It goes on by itself once this other post is done: it needs what that one is making, or its work is ready and
 * that one is not through with the project's folder. Only while it is `doing`.
 */
waits_for: Id | null, 
/**
 * One line for the boss: how it ended.
 */
result: string | null, 
/**
 * One step left for the boss after solving the post.
 */
todo: string | null, 
/**
 * What tells the boss most, in one line of plain text: the question that waits for them, else the newest
 * comment that is neither a piece of work nor below one.
 */
last: Line | null, 
/**
 * Since the boss last looked, it was solved, stopped, or a member spoke to the boss in it.
 */
news: boolean, 
/**
 * Members' comments since then; all of them if the boss never looked.
 */
fresh: number, 
/**
 * When the boss last looked; `null`: never. What came later is new to them.
 */
seen_at: Ms | null, 
/**
 * Who works on it right now.
 */
working: Array<Id>, 
/**
 * Piece titles for the working members on a piece. Other working members are on the post itself.
 */
working_on: Partial<Record<Id, string>>, 
/**
 * How its pieces of work stand, in their order; empty: it was not split.
 */
work: Array<WorkState>, created_at: Ms, 
/**
 * When something last happened in it: lists sort by this.
 */
active_at: Ms, 
/**
 * When it was solved or joined to another; `null`: it is open.
 */
done_at: Ms | null, };

/**
 * Worked out by the core, never stored.
 */
export type PostState = "asking" | "halted" | "doing" | "done";

/**
 * Where a post was split off: from a comment, or (`null`) from the post itself.
 */
export type Origin = { post: Id, comment: Id | null, };

export type Line = { 
/**
 * `null`: the boss.
 */
by: Id | null, text: string, };

export type Comment = { id: Id, rev: Rev, 
/**
 * The key it was sent with (see `Request`).
 */
key: string, post: Id, 
/**
 * The comment it answers; `null`: the post itself.
 */
parent: Id | null, 
/**
 * `null`: the boss.
 */
author: Id | null, 
/**
 * Markdown; `@name` names a member, `@boss` the boss.
 */
body: string, created_at: Ms, };

/**
 * A piece of work: a comment of the moderator's on the post itself that got a title and an owner. The
 * comment says what to do; what is said about it hangs below that comment.
 */
export type Work = { 
/**
 * The id of the comment it is.
 */
id: Id, rev: Rev, post: Id, title: string, 
/**
 * Who does it: the only one to change files for it.
 */
owner: Id, 
/**
 * Who looks on and is asked.
 */
helpers: Array<Id>, 
/**
 * The pieces that must be done first.
 */
after: Array<Id>, state: WorkState, 
/**
 * The boss stopped it: nobody goes on with it until they write in it or let it go on.
 */
stopped: boolean, 
/**
 * One line for the boss: how it ended; set from `review` on.
 */
result: string | null, 
/**
 * When it ended; in `review`, when its owner said that it is done. `null`: neither yet.
 */
done_at: Ms | null, 
/**
 * It ended without its owner's word: nothing of it came in.
 */
dropped: boolean, 
/**
 * The newest comment below it, in one line of plain text.
 */
last: Line | null, 
/**
 * `null`: it changed no files so far.
 */
branch: Branch | null, };

/**
 * Worked out by the core, never stored.
 */
export type WorkState = "waiting" | "asking" | "doing" | "review" | "done";

/**
 * The git branch of a piece of work.
 */
export type Branch = { name: string, 
/**
 * The branch it came from and is merged into.
 */
into: string, 
/**
 * What it changes against that one, as of its owner's last turn (or its merge).
 */
files: number, added: number, removed: number, 
/**
 * The names of those files, from the top of the repository; the first 200. Empty while `files` is not:
 * measured before names were kept.
 */
paths: Array<string>, 
/**
 * The working folder its owner changes files in; `null`: gone, as the piece is done.
 */
folder: string | null, merged: boolean, };

/**
 * A question to the boss: a comment of the moderator's, on the post or below a piece of work, that waits for an
 * answer. Only what hangs on it waits; all else goes on.
 */
export type Question = { 
/**
 * The id of the comment it is.
 */
id: Id, rev: Rev, post: Id, 
/**
 * The piece of work it is about; `null`: the post.
 */
work: Id | null, 
/**
 * What there is to choose from, two to four, a short line each; empty: it wants words.
 */
options: Array<string>, 
/**
 * The one the moderator would take: its place in `options`.
 */
best: number | null, state: QuestionState, 
/**
 * The one the boss took.
 */
picked: number | null, 
/**
 * The boss's comment that answers it.
 */
answer: Id | null, };

export type QuestionState = "open" | "answered" | "withdrawn";

/**
 * A member in a post.
 */
export type Session = { id: Id, rev: Rev, post: Id, member: Id, state: SessionState, 
/**
 * The piece of work its running turn is about; `null`: the post itself, or no turn runs.
 */
work: Id | null, 
/**
 * Why it failed, for the boss; set only then.
 */
error: string | null, 
/**
 * What all its turns in this post used.
 */
tokens: Tokens, 
/**
 * Files it committed right in the project's folder (a moderator does small things without a piece of
 * work), each with its last commit, in the order of those; the last 200. Only what is known to be its own.
 */
changed: Array<Changed>, };

export type Changed = { 
/**
 * From the top of the repository.
 */
path: string, at: Ms, };

/**
 * Worked out by the core, never stored.
 */
export type SessionState = "queued" | "working" | "resting" | "failed" | "halted";

export type Tokens = { 
/**
 * Input not read from the cache.
 */
input: number, cached: number, output: number, };

/**
 * What a client follows. As the query of `GET /sync`, and as a text message on `/live`, where a new
 * one replaces the one before.
 */
export type Watch = { 
/**
 * The database the client's rows are from (`Sync::db`); `null` on the first time.
 */
db: string | null, 
/**
 * What it has of projects, members and posts: the `rev` of the last `Sync`; 0: nothing.
 */
since: Rev, 
/**
 * The post it has open, for its comments, pieces of work and sessions.
 */
post: Id | null, 
/**
 * What it has of that post: the `rev` of the last `Sync` that covered it; 0: nothing.
 */
post_since: Rev, 
/**
 * The boss has it in front: on the screen, with the focus. On `/live` only.
 */
front: boolean, };

/**
 * The rows that changed. The answer to `GET /sync`; on `/live` the first one comes at once (also when
 * nothing changed), then one after every change.
 */
export type Sync = { db: string, 
/**
 * The client now has everything up to here.
 */
rev: Rev, 
/**
 * Drop all cached rows before applying this snapshot. The database or the set of visible projects changed.
 */
reset: boolean, 
/**
 * The post this covers besides the lists.
 */
post: Id | null, rows: Rows, };

/**
 * Each row replaces the one with its id. A table without changes is an empty list.
 */
export type Rows = { project: Array<Project>, member: Array<Member>, post: Array<Post>, comment: Array<Comment>, work: Array<Work>, question: Array<Question>, session: Array<Session>, };

/**
 * The answer to `GET /find`: what fits best first, at most 50.
 */
export type FindResult = { hits: Array<Found>, 
/**
 * More than 50 matched; only the first 50 are listed.
 */
more: boolean, 
/**
 * Nothing has all the words: `hits` are the few posts most like them, one hit each.
 */
near: boolean, };

/**
 * One match in `FindResult`.
 */
export type Found = { post: Id, 
/**
 * The comment it was found in; `null`: the post's title, text or result.
 */
comment: Id | null, 
/**
 * The name of the member who wrote that comment or post; `null`: the boss.
 */
by: string | null, 
/**
 * The words around it, in one line of plain text.
 */
text: string, };

export type ChangeKind = "added" | "changed" | "removed";

export type ChangeType = "text" | "image" | "binary";

export type ChangedFile = { path: string, kind: ChangeKind, added: number, removed: number, type: ChangeType, };

export type ChangeList = { files: Array<ChangedFile>, total: number, };

export type FilePatch = { patch: string, cut: boolean, };

/**
 * The answer to `GET /engines`.
 */
export type EngineInfo = { engine: Engine, 
/**
 * `null`: it can be used; else what is missing, for the boss (not installed, not signed in).
 */
missing: string | null, 
/**
 * What a member's `model` can be, its own default first.
 */
models: Array<string>, };

/**
 * The answer to `GET /about`: the core itself. Who works is in the rows.
 */
export type About = { version: string, 
/**
 * The data folder.
 */
home: string, started_at: Ms, };

/**
 * The answer to `GET /wechat` and `POST /wechat`.
 */
export type WeChat = { state: WeChatState, 
/**
 * While `state` is `scan`: the QR code, an SVG drawing.
 */
qr: string | null, 
/**
 * Why connecting did not work, for the boss.
 */
error: string | null, 
/**
 * What is due and waits until the boss writes there.
 */
waits: number, };

export type WeChatState = "none" | "starting" | "scan" | "confirm" | "code" | "on" | "off" | "expired";

/**
 * The body of `POST /wechat`. `lang`: `zh` or `en`, what the core's own words there are in.
 */
export type WeChatAct = { "do": "connect", lang: string, } | { "do": "code", code: string, } | { "do": "cancel" } | { "do": "on", lang: string, } | { "do": "off" } | { "do": "disconnect" };

/**
 * The answer to `POST /file`: something the boss or a member put into a text. A text names it as
 * `quattro:file/ID`, in a Markdown image or link.
 */
export type File = { id: Id, name: string, size: number, };

/**
 * What a member is doing this moment, in one line. Never stored; sent for the open post, once at the
 * start and then as it changes.
 */
export type Now = { session: Id, 
/**
 * `null`: nothing to show any more.
 */
text: string | null, };

/**
 * A text message from the core on `/live`.
 */
export type Push = { "sync": Sync } | { "now": Now };

/**
 * The body of `POST /do`. A request sent again with the same key does nothing and gets the first answer.
 */
export type Request = { key: string, } & ({ "do": "project", path: string, } | { "do": "move", project: Id, path: string, } | { "do": "remove", project: Id, stop: boolean, } | { "do": "post", project: Id, body: string, origin: Origin | null, } | { "do": "join", post: Id, into: Id, } | { "do": "seen", post: Id, } | { "do": "ticked", post: Id, } | { "do": "stop", post: Id, work: Id | null, } | { "do": "resume", post: Id, work: Id | null, } | { "do": "answer", question: Id, option: number | null, body: string | null, } | { "do": "ask", post: Id, work: Id | null, body: string, options: Array<string>, best: number | null, } | { "do": "withdraw", question: Id, } | { "do": "member", project: Id, member: Id | null, name: string, role: string, engine: Engine, model: string | null, } | { "do": "leave", member: Id, } | { "do": "say", post: Id, parent: Id | null, body: string, } | { "do": "title", post: Id, title: string, section: string | null, } | { "do": "solve", post: Id, result: string, todo: string | null, title: string | null, section: string | null, body: string | null, replaces: Array<Id>, } | { "do": "start", post: Id, title: string, body: string, owner: string, helpers: Array<string>, after: Array<Id>, } | { "do": "branch", work: Id, } | { "do": "place", post: Id, } | { "do": "wait", post: Id, other: Id, } | { "do": "done", work: Id, result: string, } | { "do": "merge", work: Id, } | { "do": "drop", work: Id, result: string, } | { "do": "hire", post: Id, name: string, role: string, stay: boolean, });

/**
 * Who asks is told by the token, never by the request.
 */
export type Act = { "do": "project", path: string, } | { "do": "move", project: Id, path: string, } | { "do": "remove", project: Id, stop: boolean, } | { "do": "post", project: Id, body: string, origin: Origin | null, } | { "do": "join", post: Id, into: Id, } | { "do": "seen", post: Id, } | { "do": "ticked", post: Id, } | { "do": "stop", post: Id, work: Id | null, } | { "do": "resume", post: Id, work: Id | null, } | { "do": "answer", question: Id, option: number | null, body: string | null, } | { "do": "ask", post: Id, work: Id | null, body: string, options: Array<string>, best: number | null, } | { "do": "withdraw", question: Id, } | { "do": "member", project: Id, member: Id | null, name: string, role: string, engine: Engine, model: string | null, } | { "do": "leave", member: Id, } | { "do": "say", post: Id, parent: Id | null, body: string, } | { "do": "title", post: Id, title: string, section: string | null, } | { "do": "solve", post: Id, result: string, todo: string | null, title: string | null, section: string | null, body: string | null, replaces: Array<Id>, } | { "do": "start", post: Id, title: string, body: string, owner: string, helpers: Array<string>, after: Array<Id>, } | { "do": "branch", work: Id, } | { "do": "place", post: Id, } | { "do": "wait", post: Id, other: Id, } | { "do": "done", work: Id, result: string, } | { "do": "merge", work: Id, } | { "do": "drop", work: Id, result: string, } | { "do": "hire", post: Id, name: string, role: string, stay: boolean, };

/**
 * The answer to `POST /do`: status 200 with `Did`, any other status with `Refused`.
 */
export type Did = { rev: Rev, id: Id, };

export type Refused = { code: Refusal, 
/**
 * In English, for the member who sent it; the app words its own from the code.
 */
message: string, };

export type Refusal = "invalid" | "unknown" | "not_allowed" | "not_found" | "conflict" | "gone";

/**
 * `<data folder>/core.json`, there while a core runs. How the app and the command line find it.
 */
export type Core = { 
/**
 * `http://127.0.0.1:PORT`
 */
url: string, 
/**
 * The boss's token.
 */
token: string, version: string, pid: number, };
