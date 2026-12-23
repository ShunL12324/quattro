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
post: Id | null, };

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
author: Id | null, moderator: Id, state: PostState, 
/**
 * One line for the boss: how it ended.
 */
result: string | null, 
/**
 * The newest comment, in one line of plain text.
 */
last: Line | null, 
/**
 * Who works on it right now.
 */
working: Array<Id>, 
/**
 * How its pieces of work stand, in their order; empty: it was not split.
 */
work: Array<WorkState>, created_at: Ms, 
/**
 * When something last happened in it: lists sort by this.
 */
active_at: Ms, };

/**
 * Worked out by the core, never stored.
 */
export type PostState = "doing" | "done";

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
 * One line for the boss: how it ended; set from `review` on.
 */
result: string | null, 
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
export type WorkState = "waiting" | "doing" | "review" | "done";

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
 * The working folder its owner changes files in; `null`: gone, as the piece is done.
 */
folder: string | null, merged: boolean, };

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
tokens: Tokens, };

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
post_since: Rev, };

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
 * The client's rows are from another database: drop them all first.
 */
reset: boolean, 
/**
 * The post this covers besides the lists.
 */
post: Id | null, rows: Rows, };

/**
 * Each row replaces the one with its id. A table without changes is an empty list.
 */
export type Rows = { project: Array<Project>, member: Array<Member>, post: Array<Post>, comment: Array<Comment>, work: Array<Work>, session: Array<Session>, };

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
export type Request = { key: string, } & ({ "do": "project", path: string, } | { "do": "post", project: Id, body: string, } | { "do": "say", post: Id, parent: Id | null, body: string, } | { "do": "title", post: Id, title: string, section: string | null, } | { "do": "solve", post: Id, result: string, title: string | null, section: string | null, body: string | null, } | { "do": "start", post: Id, title: string, body: string, owner: string, helpers: Array<string>, after: Array<Id>, } | { "do": "branch", work: Id, } | { "do": "done", work: Id, result: string, } | { "do": "merge", work: Id, } | { "do": "drop", work: Id, result: string, } | { "do": "hire", post: Id, name: string, role: string, stay: boolean, });

/**
 * Who asks is told by the token, never by the request.
 */
export type Act = { "do": "project", path: string, } | { "do": "post", project: Id, body: string, } | { "do": "say", post: Id, parent: Id | null, body: string, } | { "do": "title", post: Id, title: string, section: string | null, } | { "do": "solve", post: Id, result: string, title: string | null, section: string | null, body: string | null, } | { "do": "start", post: Id, title: string, body: string, owner: string, helpers: Array<string>, after: Array<Id>, } | { "do": "branch", work: Id, } | { "do": "done", work: Id, result: string, } | { "do": "merge", work: Id, } | { "do": "drop", work: Id, result: string, } | { "do": "hire", post: Id, name: string, role: string, stay: boolean, };

/**
 * The answer to `POST /do`: status 200 with `Did`, any other status with `Refused`.
 */
export type Did = { rev: Rev, id: Id, };

export type Refused = { code: Refusal, 
/**
 * In English, for the member who sent it; the app words its own from the code.
 */
message: string, };

export type Refusal = "invalid" | "unknown" | "not_allowed" | "not_found" | "conflict";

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
