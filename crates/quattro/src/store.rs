//! SQLite repository. Methods are small and synchronous; callers hold the
//! store behind a mutex for the duration of one logical operation.

use std::collections::HashMap;
use std::path::Path;

use anyhow::{Context, Result, bail};
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde_json::json;

use crate::coded::coded;

use crate::model::{Answer, Ask, Card, CardUsage, ContextUse, FormerMember, Group, Member, Message, Run, Usage, now};

mod asides;
pub mod figures;
mod im;
mod kept;
mod names;
mod now;
mod pause;
mod plan;
mod ready;
mod threads;
pub mod tokens;
mod work;
pub use work::MergedFolder;

pub use im::{Asked, Said, Who};
pub use now::AtWork;
pub use plan::kept_links;

pub struct Store {
    conn: Connection,
}

/// A committed handoff to broadcast and, when the assignee is running, deliver live.
pub struct CardHandoff {
    pub message: Message,
    pub recipient: Option<i64>,
    pub revived: Option<Member>,
}

/// The id of the next line of a chat: messages and asides share one sequence (store/asides.rs).
const NEXT_ID: &str =
    "(SELECT max(coalesce((SELECT max(id) FROM messages), 0), coalesce((SELECT max(id) FROM asides), 0)) + 1)";

const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS groups (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    cwd TEXT NOT NULL,
    chain_budget INTEGER NOT NULL DEFAULT 100,
    chain_used INTEGER NOT NULL DEFAULT 0,
    paused INTEGER NOT NULL DEFAULT 0, -- no longer used; an older version still reads it
    im_channel TEXT,
    created_at TEXT NOT NULL
);
-- An IM channel's state (crate::im): its login, where its message stream continues, the boss's
-- latest reply token and push budget, and the group the boss writes to from it.
CREATE TABLE IF NOT EXISTS im_channels (
    id TEXT PRIMARY KEY,
    auth TEXT,
    owner TEXT,
    cursor TEXT NOT NULL DEFAULT '',
    reply_token TEXT,
    last_inbound_at INTEGER,
    sent INTEGER NOT NULL DEFAULT 0,
    window_closed INTEGER NOT NULL DEFAULT 0,
    stale INTEGER NOT NULL DEFAULT 0,
    focus INTEGER REFERENCES groups(id) ON DELETE SET NULL,
    focus_remote TEXT,
    recent TEXT NOT NULL DEFAULT '[]',
    lang TEXT NOT NULL DEFAULT 'zh-CN'
);
-- Pushes the channel did not take (its window closed): sent when the boss writes again.
CREATE TABLE IF NOT EXISTS im_outbox (
    id INTEGER PRIMARY KEY,
    channel TEXT NOT NULL,
    group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE
);
-- What was said on an IM channel, and in which chat (store::im): `who` 0 the boss, 1 a lead,
-- 2 the channel itself; `host` 0 is this computer; `ext` is the channel's own id for it.
CREATE TABLE IF NOT EXISTS im_said (
    id INTEGER PRIMARY KEY,
    channel TEXT NOT NULL,
    who INTEGER NOT NULL,
    host INTEGER NOT NULL,
    project INTEGER NOT NULL,
    group_id INTEGER NOT NULL,
    message_id INTEGER,
    text TEXT NOT NULL,
    ext TEXT
);
-- The boss's messages kept until the boss says which chat they are for.
CREATE TABLE IF NOT EXISTS im_asked (
    channel TEXT PRIMARY KEY,
    at_ms INTEGER NOT NULL,
    items TEXT NOT NULL,
    offered TEXT NOT NULL
);
-- Pushes for groups on paired computers (crate::im::remote) held like im_outbox: the group
-- (RemoteFocus as JSON in `label`) and the message are kept here (they are not in this database).
CREATE TABLE IF NOT EXISTS im_outbox_remote (
    id INTEGER PRIMARY KEY,
    channel TEXT NOT NULL,
    host INTEGER NOT NULL,
    group_id INTEGER NOT NULL,
    label TEXT NOT NULL,
    message TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS members (
    id INTEGER PRIMARY KEY,
    group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    figure TEXT NOT NULL DEFAULT '',
    role TEXT NOT NULL DEFAULT '',
    engine TEXT NOT NULL,
    model TEXT,
    effort TEXT,
    instructions TEXT NOT NULL DEFAULT '',
    is_lead INTEGER NOT NULL DEFAULT 0,
    session_id TEXT,
    status TEXT NOT NULL DEFAULT 'idle',
    activity TEXT NOT NULL DEFAULT '',
    cursor INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    removed INTEGER NOT NULL DEFAULT 0,
    removed_at TEXT,
    removed_by TEXT,
    -- reload the member's engine setup (MCP servers, skills) when its next turn starts: 1; and
    -- wake it for that turn once its current one ends (it asked for itself): 2
    reload INTEGER NOT NULL DEFAULT 0,
    -- when it last looked at the group's library (ms since the epoch): its wake-up lists what changed since
    library_seen INTEGER,
    -- what it waits on while idle (crate::waiting, JSON)
    waiting TEXT,
    -- what it is doing now (JSON model::Action), next to `activity`'s line
    action TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS members_name ON members(group_id, name) WHERE removed = 0;
-- Earlier names of a project's people (store/names.rs): a turn begun under one still uses it
CREATE TABLE IF NOT EXISTS renames (
    project INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    old TEXT NOT NULL,
    person INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    PRIMARY KEY (project, old)
);
CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY,
    group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    sender TEXT NOT NULL,
    text TEXT NOT NULL,
    mentions TEXT NOT NULL DEFAULT '[]',
    kind TEXT NOT NULL DEFAULT 'chat',
    reply_to INTEGER,
    attachments TEXT NOT NULL DEFAULT '[]',
    -- a system notice's code and values (JSON), see crate::coded::Notice
    meta TEXT,
    created_at TEXT NOT NULL,
    -- the turn of its sender's that posted it
    run_id INTEGER,
    -- a decision's options (JSON model::AskOptions), and an answer's choice (JSON model::Answer)
    ask TEXT,
    answer TEXT
);
CREATE INDEX IF NOT EXISTS messages_group ON messages(group_id, id);
CREATE INDEX IF NOT EXISTS messages_group_time ON messages(group_id, julianday(created_at));
-- What members say while they work (store/asides.rs): their ids are never a message's
CREATE TABLE IF NOT EXISTS asides (
    id INTEGER PRIMARY KEY,
    group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    member TEXT NOT NULL,
    run_id INTEGER NOT NULL,
    text TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS asides_group ON asides(group_id, id);
-- (a version before asides gives messages the ids of some)
DELETE FROM asides WHERE id IN (SELECT id FROM messages);
-- Messages routed to a member. A row is pending until a run claims it,
-- and done once acked (the run succeeded or the member read it).
CREATE TABLE IF NOT EXISTS inbox (
    member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    run_id INTEGER,
    acked INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (member_id, message_id)
);
CREATE TABLE IF NOT EXISTS cards (
    id INTEGER PRIMARY KEY,
    group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'todo',
    flags TEXT NOT NULL DEFAULT '',
    assignee TEXT,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    parent INTEGER REFERENCES cards(id) ON DELETE SET NULL
);
-- A member's own note on a card, to be given back to it (store/kept.rs)
CREATE TABLE IF NOT EXISTS kept (
    card INTEGER PRIMARY KEY REFERENCES cards(id) ON DELETE CASCADE,
    by TEXT NOT NULL,
    text TEXT NOT NULL,
    at TEXT NOT NULL
);
-- What members registered as left behind (things the daemon cannot see), and processes marked
-- "keep" (pid + start time, so a later process with the same pid is not taken for it)
CREATE TABLE IF NOT EXISTS leftovers (
    id INTEGER PRIMARY KEY,
    group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    member TEXT NOT NULL,
    what TEXT NOT NULL,
    place TEXT NOT NULL DEFAULT '',
    undo TEXT NOT NULL DEFAULT '',
    card INTEGER,
    pid INTEGER,
    started INTEGER,
    keep TEXT,
    created_at TEXT NOT NULL
);
-- card_id waits on after_id
CREATE TABLE IF NOT EXISTS card_deps (
    card_id INTEGER NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
    after_id INTEGER NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
    PRIMARY KEY (card_id, after_id)
);
CREATE TABLE IF NOT EXISTS runs (
    id INTEGER PRIMARY KEY,
    group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    member TEXT NOT NULL,
    engine TEXT NOT NULL,
    started_at TEXT NOT NULL,
    ended_at TEXT,
    status TEXT NOT NULL DEFAULT 'running',
    error TEXT,
    log_path TEXT NOT NULL DEFAULT '',
    -- the agent's steps so far, and the files they changed (JSON list)
    steps INTEGER NOT NULL DEFAULT 0,
    files TEXT NOT NULL DEFAULT '[]',
    -- set when a daemon handing over leaves the run to its successor (what the engine needs to
    -- follow the turn on); cleared when the successor takes it
    handoff TEXT,
    -- tokens the model used (JSON model::Usage) and how full its context is (model::ContextUse), as
    -- the engine reports them; NULL when it reports none
    tokens TEXT,
    context TEXT,
    -- the card the turn worked on, when that is clear (store::Store::set_run_card)
    card_id INTEGER,
    -- its latest steps (JSON list of model::Action), newest last
    recent TEXT NOT NULL DEFAULT '[]'
);
-- Per-run breakdown. An empty model is unknown, including the part of an old
-- run already counted before an upgrade. runs.tokens stays readable by old versions.
CREATE TABLE IF NOT EXISTS token_hours (
    run_id INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    hour INTEGER NOT NULL,
    model TEXT NOT NULL,
    input INTEGER NOT NULL,
    cache_read INTEGER NOT NULL,
    cache_write INTEGER NOT NULL,
    output INTEGER NOT NULL,
    PRIMARY KEY(run_id, hour, model)
) WITHOUT ROWID;
-- A report and its checkpoint commit together, even across daemon changes.
CREATE TABLE IF NOT EXISTS token_counters (
    run_id INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    counter TEXT NOT NULL,
    total TEXT NOT NULL,
    PRIMARY KEY(run_id, counter)
) WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS forget_token_counters AFTER UPDATE OF ended_at ON runs
WHEN NEW.ended_at IS NOT NULL BEGIN
    DELETE FROM token_counters WHERE run_id = NEW.id;
END;
-- Messages from a group here to a group on a paired guest computer (crate::relay): the guest picks
-- them up over its event stream and acknowledges each; held while it is away.
CREATE TABLE IF NOT EXISTS relay_received (receipt TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS relay_out (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id INTEGER NOT NULL,
    payload TEXT NOT NULL,
    created_at TEXT NOT NULL
);
-- A member's wake-up (crate::wakeups): at a time (due_at), or when a command it runs now and then
-- succeeds (cmd: JSON list, run in cwd every `every` seconds). Removed when it fires or is cancelled.
CREATE TABLE IF NOT EXISTS wakeups (
    -- never reused: a wake-up's number in the chat stays its own
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    member TEXT NOT NULL,
    note TEXT NOT NULL,
    due_at TEXT,
    cmd TEXT,
    cwd TEXT,
    every INTEGER NOT NULL DEFAULT 60,
    card INTEGER,
    created_at TEXT NOT NULL,
    checks INTEGER NOT NULL DEFAULT 0,
    last_at TEXT,
    last_code INTEGER,
    last_out TEXT
);
-- Groups on paired guest computers that wrote to a group here: they can be answered.
CREATE TABLE IF NOT EXISTS relay_peers (
    device_id INTEGER NOT NULL,
    group_name TEXT NOT NULL,
    lead TEXT NOT NULL,
    last_at TEXT NOT NULL,
    PRIMARY KEY (device_id, group_name)
);
"#;

const MEMBER_COLS: &str = "id, group_id, name, title, figure, role, engine, model, effort, instructions, is_lead, session_id, status, activity, action, cursor, created_at, waiting";

/// Every group and thread, for [`group_row`].
const GROUPS: &str = "SELECT *, EXISTS (SELECT 1 FROM groups t WHERE t.project = groups.id) AS split,
    COALESCE((SELECT p.thread_tasks FROM groups p WHERE p.id = groups.project), thread_tasks) AS tasks FROM groups";

fn group_row(r: &Row) -> rusqlite::Result<Group> {
    Ok(Group {
        id: r.get("id")?,
        name: r.get("name")?,
        cwd: r.get("cwd")?,
        chain_budget: r.get("chain_budget")?,
        chain_used: r.get("chain_used")?,
        im_channel: r.get("im_channel")?,
        created_at: r.get("created_at")?,
        project: r.get("project")?,
        title: r.get("title")?,
        titled: r.get("titled")?,
        threads: r.get::<_, Option<i64>>("project")?.is_none(),
        split: r.get("split")?,
        thread_tasks: r.get("tasks")?,
        closed_at: r.get("closed_at")?,
        result: r.get("result")?,
        origin: r.get::<_, Option<String>>("origin")?.and_then(|o| serde_json::from_str(&o).ok()),
    })
}

fn member_row(r: &Row) -> rusqlite::Result<Member> {
    Ok(Member {
        id: r.get("id")?,
        group_id: r.get("group_id")?,
        name: r.get("name")?,
        title: r.get("title")?,
        figure: r.get("figure")?,
        role: r.get("role")?,
        engine: r.get("engine")?,
        model: r.get("model")?,
        effort: r.get("effort")?,
        instructions: r.get("instructions")?,
        is_lead: r.get("is_lead")?,
        session_id: r.get("session_id")?,
        status: r.get("status")?,
        activity: r.get("activity")?,
        action: r.get::<_, Option<String>>("action")?.and_then(|a| serde_json::from_str(&a).ok()),
        cursor: r.get("cursor")?,
        created_at: r.get("created_at")?,
        waiting: r.get::<_, Option<String>>("waiting")?.and_then(|w| serde_json::from_str(&w).ok()),
        tokens_total: None,
        last_turn_at: None,
    })
}

fn message_row(r: &Row) -> rusqlite::Result<Message> {
    let mentions: String = r.get("mentions")?;
    Ok(Message {
        id: r.get("id")?,
        group_id: r.get("group_id")?,
        sender: r.get("sender")?,
        text: r.get("text")?,
        mentions: serde_json::from_str(&mentions).unwrap_or_default(),
        kind: r.get("kind")?,
        reply_to: r.get("reply_to")?,
        attachments: serde_json::from_str(&r.get::<_, String>("attachments")?).unwrap_or_default(),
        meta: r.get::<_, Option<String>>("meta")?.and_then(|m| serde_json::from_str(&m).ok()),
        created_at: r.get("created_at")?,
        run_id: r.get("run_id")?,
        ask: r.get::<_, Option<String>>("ask")?.and_then(|a| serde_json::from_str(&a).ok()),
        answer: r.get::<_, Option<String>>("answer")?.and_then(|a| serde_json::from_str(&a).ok()),
    })
}

fn card_row(r: &Row) -> rusqlite::Result<Card> {
    let body: String = r.get("body")?;
    let ticks: Option<String> = r.get("ticks")?;
    let ticks = ticks.and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
    Ok(Card {
        id: r.get("id")?,
        group_id: r.get("group_id")?,
        title: r.get("title")?,
        outcome: crate::outcome::outcome(&body),
        checkpoints: crate::outcome::checkpoints(&body, &ticks),
        result: r.get::<_, Option<String>>("result")?.and_then(|o| serde_json::from_str(&o).ok()),
        body,
        body_left_out: false,
        status: r.get("status")?,
        flags: r.get::<_, String>("flags")?.split(',').filter(|f| !f.is_empty()).map(String::from).collect(),
        open: r.get::<_, Option<String>>("open")?.and_then(|o| serde_json::from_str(&o).ok()),
        // (an earlier version of Quattro takes a card up again without clearing it)
        dropped: r.get::<_, Option<String>>("dropped")?.filter(|_| r.get("status").is_ok_and(|s: String| s == "done")),
        asks: None,
        assignee: r.get("assignee")?,
        created_by: r.get("created_by")?,
        created_at: r.get("created_at")?,
        updated_at: r.get("updated_at")?,
        parent: r.get("parent")?,
        since: r.get("since")?,
        // the rest is filled from the other cards (Store::cards)
        children: vec![],
        after: vec![],
        waiting_on: vec![],
        unblocks: vec![],
        usage: None,
    })
}

fn run_row(r: &Row) -> rusqlite::Result<Run> {
    Ok(Run {
        id: r.get("id")?,
        group_id: r.get("group_id")?,
        member_id: r.get("member_id")?,
        member: r.get("member")?,
        engine: r.get("engine")?,
        started_at: r.get("started_at")?,
        ended_at: r.get("ended_at")?,
        status: r.get("status")?,
        error: r.get("error")?,
        log_path: r.get("log_path")?,
        steps: r.get("steps")?,
        files: serde_json::from_str(&r.get::<_, String>("files")?).unwrap_or_default(),
        tokens: r.get::<_, Option<String>>("tokens")?.and_then(|t| serde_json::from_str(&t).ok()),
        context: r.get::<_, Option<String>>("context")?.and_then(|t| serde_json::from_str(&t).ok()),
        card_id: r.get("card_id")?,
        recent: serde_json::from_str(&r.get::<_, String>("recent")?).unwrap_or_default(),
    })
}

/// Brings an older database up to the current schema.
/// How many times members may wake each other before the boss speaks again (a group's default).
pub const CHAIN_BUDGET: i64 = 100;

/// Copies the database to `backups` beside it, once each: before every project in it gets threads
/// (version 2 of [`migrate`]; not where they all had them already), before a thread has a goal and an
/// owner (version 3), and before every project works that way (version 4; not where they all did).
fn copy_before(conn: &Connection, path: &Path) -> Result<()> {
    let has = |table: &str, column: &str| {
        conn.prepare("SELECT 1 FROM pragma_table_info(?) WHERE name = ?")?.exists([table, column])
    };
    let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if version >= 4 || !has("groups", "id")? {
        return Ok(());
    }
    if version == 3 && !conn.prepare("SELECT 1 FROM groups WHERE project IS NULL AND thread_tasks = 0")?.exists([])? {
        return Ok(());
    }
    let off = if has("groups", "threads")? { "project IS NULL AND threads = 0" } else { "1" };
    let gets_threads = version < 2 && conn.prepare(&format!("SELECT 1 FROM groups WHERE {off}"))?.exists([])?;
    let what = match version {
        _ if gets_threads => "threads",
        3 => "headquarters",
        _ => "tasks",
    };
    let dir = path.parent().context("no folder")?.join("backups");
    std::fs::create_dir_all(&dir)?;
    let to = dir.join(format!("before-{what}-{}.db", chrono::Local::now().format("%Y%m%d-%H%M%S")));
    let name = to.to_str().context("the path is not UTF-8")?;
    conn.execute("VACUUM INTO ?", [name]).with_context(|| format!("copying to {name}"))?;
    Ok(())
}

fn has_column(conn: &Connection, table: &str, column: &str) -> Result<bool> {
    Ok(conn.prepare("SELECT 1 FROM pragma_table_info(?) WHERE name = ?")?.exists([table, column])?)
}

/// Applies each missing column in one transaction, checking columns individually so a database left
/// half-upgraded by an earlier version recovers and new upgrades never stop halfway.
fn add_columns(conn: &Connection, cols: &[(&str, &str, &str)]) -> Result<()> {
    let mut missing = Vec::new();
    for &(table, column, kind) in cols {
        if !has_column(conn, table, column)? {
            missing.push((table, column, kind));
        }
    }
    if missing.is_empty() {
        return Ok(());
    }
    let tx = conn.unchecked_transaction()?;
    for (table, column, kind) in missing {
        tx.execute_batch(&format!("ALTER TABLE {table} ADD COLUMN {column} {kind};"))?;
    }
    tx.commit()?;
    Ok(())
}

fn migrate(conn: &Connection) -> Result<()> {
    // version 1: the relay budget counts only members waking members, so the old default (30)
    // moves to the new one; a group set to anything else keeps it
    let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if version < 1 {
        conn.execute("UPDATE groups SET chain_budget = ? WHERE chain_budget = 30", [CHAIN_BUDGET])?;
        conn.execute_batch("PRAGMA user_version = 1;")?;
    }
    // A delayed acknowledgement must never delete a later relay that reused its rowid.
    let schema: String =
        conn.query_row("SELECT sql FROM sqlite_master WHERE type='table' AND name='relay_out'", [], |r| r.get(0))?;
    if !schema.to_ascii_uppercase().contains("AUTOINCREMENT") {
        let tx = conn.unchecked_transaction()?;
        tx.execute_batch("ALTER TABLE relay_out RENAME TO relay_out_old;
            CREATE TABLE relay_out(id INTEGER PRIMARY KEY AUTOINCREMENT, device_id INTEGER NOT NULL, payload TEXT NOT NULL, created_at TEXT NOT NULL);
            INSERT INTO relay_out SELECT * FROM relay_out_old; DROP TABLE relay_out_old;")?;
        tx.commit()?;
    }
    let has_flags = conn.prepare("SELECT 1 FROM pragma_table_info('cards') WHERE name = 'flags'")?.exists([])?;
    let has_effort = conn.prepare("SELECT 1 FROM pragma_table_info('members') WHERE name = 'effort'")?.exists([])?;
    if !has_effort {
        conn.execute_batch("ALTER TABLE members ADD COLUMN effort TEXT;")?;
    }
    add_columns(
        conn,
        &[("messages", "reply_to", "INTEGER"), ("messages", "attachments", "TEXT NOT NULL DEFAULT '[]'")],
    )?;
    let has_im = conn.prepare("SELECT 1 FROM pragma_table_info('groups') WHERE name = 'im_channel'")?.exists([])?;
    if !has_im {
        conn.execute_batch("ALTER TABLE groups ADD COLUMN im_channel TEXT;")?;
    }
    let has_handoff = conn.prepare("SELECT 1 FROM pragma_table_info('runs') WHERE name = 'handoff'")?.exists([])?;
    if !has_handoff {
        conn.execute_batch("ALTER TABLE runs ADD COLUMN handoff TEXT;")?;
    }
    let has_parent = conn.prepare("SELECT 1 FROM pragma_table_info('cards') WHERE name = 'parent'")?.exists([])?;
    if !has_parent {
        conn.execute_batch("ALTER TABLE cards ADD COLUMN parent INTEGER REFERENCES cards(id) ON DELETE SET NULL;")?;
    }
    add_columns(conn, &[("members", "removed_at", "TEXT"), ("members", "removed_by", "TEXT")])?;
    add_columns(
        conn,
        &[("runs", "steps", "INTEGER NOT NULL DEFAULT 0"), ("runs", "files", "TEXT NOT NULL DEFAULT '[]'")],
    )?;
    let has_reload = conn.prepare("SELECT 1 FROM pragma_table_info('members') WHERE name = 'reload'")?.exists([])?;
    if !has_reload {
        conn.execute_batch("ALTER TABLE members ADD COLUMN reload INTEGER NOT NULL DEFAULT 0;")?;
    }
    let has_library_seen =
        conn.prepare("SELECT 1 FROM pragma_table_info('members') WHERE name = 'library_seen'")?.exists([])?;
    if !has_library_seen {
        conn.execute_batch("ALTER TABLE members ADD COLUMN library_seen INTEGER;")?;
    }
    add_columns(conn, &[("runs", "tokens", "TEXT"), ("runs", "context", "TEXT")])?;
    let has_meta = conn.prepare("SELECT 1 FROM pragma_table_info('messages') WHERE name = 'meta'")?.exists([])?;
    if !has_meta {
        conn.execute_batch("ALTER TABLE messages ADD COLUMN meta TEXT;")?;
    }
    add_columns(
        conn,
        &[
            ("messages", "run_id", "INTEGER"),
            ("messages", "ask", "TEXT"),
            ("messages", "answer", "TEXT"),
            ("runs", "card_id", "INTEGER"),
            ("runs", "recent", "TEXT NOT NULL DEFAULT '[]'"),
            ("members", "action", "TEXT"),
        ],
    )?;
    let has_focus_remote =
        conn.prepare("SELECT 1 FROM pragma_table_info('im_channels') WHERE name = 'focus_remote'")?.exists([])?;
    if !has_focus_remote {
        conn.execute_batch("ALTER TABLE im_channels ADD COLUMN focus_remote TEXT;")?;
    }
    let has_waiting = conn.prepare("SELECT 1 FROM pragma_table_info('members') WHERE name = 'waiting'")?.exists([])?;
    if !has_waiting {
        conn.execute_batch("ALTER TABLE members ADD COLUMN waiting TEXT;")?;
    }
    // threads (store/threads.rs): only columns, each with a default, so an older version still opens
    // the database (it shows a thread as a group)
    let has_threads = conn.prepare("SELECT 1 FROM pragma_table_info('groups') WHERE name = 'threads'")?.exists([])?;
    if !has_threads {
        let tx = conn.unchecked_transaction()?;
        tx.execute_batch(
            "ALTER TABLE groups ADD COLUMN project INTEGER REFERENCES groups(id) ON DELETE CASCADE;
             ALTER TABLE groups ADD COLUMN title TEXT;
             ALTER TABLE groups ADD COLUMN titled INTEGER NOT NULL DEFAULT 1;
             ALTER TABLE groups ADD COLUMN threads INTEGER NOT NULL DEFAULT 0;
             ALTER TABLE groups ADD COLUMN closed_at TEXT;
             ALTER TABLE groups ADD COLUMN result TEXT;
             ALTER TABLE groups ADD COLUMN origin TEXT;
             ALTER TABLE members ADD COLUMN person INTEGER;",
        )?;
        tx.commit()?;
    }
    if !conn.prepare("SELECT 1 FROM pragma_table_info('members') WHERE name = 'title'")?.exists([])? {
        conn.execute_batch("ALTER TABLE members ADD COLUMN title TEXT NOT NULL DEFAULT '';")?;
    }
    if !conn.prepare("SELECT 1 FROM pragma_table_info('members') WHERE name = 'figure'")?.exists([])? {
        conn.execute_batch("ALTER TABLE members ADD COLUMN figure TEXT NOT NULL DEFAULT '';")?;
    }
    // version 2: every project has threads. Only an older version still reads the column
    if version < 2 {
        conn.execute_batch("UPDATE groups SET threads = 1 WHERE project IS NULL; PRAGMA user_version = 2;")?;
    }
    // what a thread is for (store/work.rs): only added to, so an older version still opens it
    conn.execute_batch(work::SCHEMA)?;
    conn.execute_batch(pause::SCHEMA)?;
    for (table, column, kind) in work::COLUMNS {
        if !conn.prepare("SELECT 1 FROM pragma_table_info(?) WHERE name = ?")?.exists([table, column])? {
            conn.execute_batch(&format!("ALTER TABLE {table} ADD COLUMN {column} {kind};"))?;
        }
    }
    // version 4: every project works with Headquarters and threads. Only the column changes: nobody is
    // woken by it, and nothing that was said or given out does
    if version < 4 {
        let tx = conn.unchecked_transaction()?;
        // (a goal from an earlier try of it: the thread's owner is not woken now because it stands still)
        tx.execute_batch(
            "UPDATE thread_work SET nudged = (SELECT MAX(id) FROM messages WHERE group_id = thread)
             WHERE nudged IS NULL AND goal != '' AND thread IN (SELECT t.id FROM groups t JOIN groups p ON p.id = t.project
                                                               WHERE p.thread_tasks = 0);
             UPDATE groups SET thread_tasks = 1 WHERE project IS NULL;
             PRAGMA user_version = 4;",
        )?;
        tx.commit()?;
    }
    figures::upgrade(conn, version)?; // version 5
    // leads once got a default role written in (the app's "负责人", or the daemon's English
    // description); a lead's role is now empty unless someone gave it one, and the app names it
    conn.execute(
        "UPDATE members SET role = '' WHERE is_lead = 1 AND role IN (?, ?)",
        ["负责人", "Team lead: triages the boss's requests, plans, assigns and integrates work"],
    )?;
    if !has_flags {
        let tx = conn.unchecked_transaction()?;
        tx.execute_batch(
            "ALTER TABLE cards ADD COLUMN flags TEXT NOT NULL DEFAULT '';
             UPDATE cards SET status = 'doing' WHERE status = 'review';",
        )?;
        tx.commit()?;
    }
    // the review flag is gone: a card waiting for the lead is simply `doing`
    conn.execute(
        "UPDATE cards SET flags = trim(replace(',' || flags || ',', ',review,', ','), ',')
         WHERE ',' || flags || ',' LIKE '%,review,%'",
        [],
    )?;
    // What every window asks for again and again, and what a posted message waits on meanwhile (one
    // connection serves all): sums over a member's or a card's turns read from the index alone, and
    // the few questions and boss's messages found without reading all that was said. (Here, not in
    // the schema: an older database gets some of these columns above.)
    conn.execute_batch(
        "CREATE INDEX IF NOT EXISTS runs_member ON runs(member_id, started_at, ended_at, tokens);
         CREATE INDEX IF NOT EXISTS runs_started ON runs(unixepoch(started_at), id, group_id, engine, ended_at, tokens);
         CREATE INDEX IF NOT EXISTS token_hours_time ON token_hours(hour);
         CREATE INDEX IF NOT EXISTS runs_card ON runs(group_id, card_id, tokens) WHERE card_id IS NOT NULL;
         CREATE INDEX IF NOT EXISTS messages_ask ON messages(group_id, id) WHERE kind = 'ask';
         CREATE INDEX IF NOT EXISTS messages_boss ON messages(group_id, id) WHERE sender = 'boss';",
    )?;
    Ok(())
}

/// A `leftovers` row: a registered item, or (with `process`: pid, start time) a process marked "keep".
pub struct LeftoverRow {
    pub item: crate::leftovers::Item,
    pub process: Option<(u32, u64)>,
}

/// An IM channel's state (`im_channels`).
#[derive(Clone, Debug)]
pub struct ChannelState {
    pub channel: String,
    /// The login (driver-specific); `None` when logged out.
    pub auth: Option<serde_json::Value>,
    /// The boss's id on the channel.
    pub owner: Option<String>,
    /// Where the message stream continues.
    pub cursor: String,
    /// What a push needs from the boss's latest message.
    pub reply_token: Option<String>,
    /// When the boss last wrote (epoch ms).
    pub last_inbound_at: Option<i64>,
    /// Pushes since then.
    pub sent: i64,
    /// The channel refused a push: none until the boss writes again.
    pub window_closed: bool,
    /// The login expired.
    pub stale: bool,
    /// The group the boss writes to from the channel.
    pub focus: Option<i64>,
    /// … or a group on a paired computer (then it comes first).
    pub focus_remote: Option<RemoteFocus>,
    /// Ids of the boss's latest messages (a repeated delivery is skipped).
    pub recent: Vec<String>,
    /// The language of what the channel says itself (command replies, labels).
    pub lang: String,
}

/// A group on a paired computer the boss writes to from an IM channel (crate::im::remote).
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct RemoteFocus {
    /// The paired computer (`remote::HostEntry::id`) and the group's id there.
    pub host: i64,
    pub group: i64,
    pub name: String,
    pub computer: String,
    /// The project of a thread; `None` when it is one itself.
    #[serde(default)]
    pub project: Option<i64>,
    /// A project there can have threads (not on a computer with an older version).
    #[serde(default)]
    pub threads: bool,
    /// It has begun one ([`Group::split`]).
    #[serde(default)]
    pub split: bool,
    /// Its Headquarters passes messages on ([`Group::thread_tasks`]; not on every computer with an
    /// older version).
    #[serde(default)]
    pub tasks: bool,
}

/// Optional parts of a message beyond its text.
/// A message member `?3` may see: anything but a note for others (crate::alerts).
const MINE: &str = "(kind != 'note' OR instr(mentions, '\"' || ?3 || '\"') > 0)";

#[derive(Default, Clone, serde::Deserialize)]
pub struct MessageExtra {
    pub reply_to: Option<i64>,
    #[serde(default)]
    pub attachments: Vec<String>,
    /// A decision request to the boss (`quattro ask`, lead only): kind `ask`.
    #[serde(default)]
    pub ask: bool,
    /// The card the decision is about (kept as `meta.card`; default: the asker's one card in progress).
    #[serde(default)]
    pub card: Option<i64>,
    /// A system notice's code and values (set by the daemon only, never read from a request).
    #[serde(skip)]
    pub meta: Option<serde_json::Value>,
    /// The scheduled wake this notice consumes along with its inbox delivery.
    #[serde(skip)]
    pub wakeup: Option<i64>,
    /// A note for the members it names only (crate::alerts): kind `note`, never shown in the app.
    #[serde(skip)]
    pub note: bool,
    /// The lead pushes it to the boss on the group's IM channel (`quattro say|ask --im`).
    #[serde(default)]
    pub im: bool,
    /// Written on a paired computer (crate::remote): links name files there, not here, so none
    /// are copied in; attachments must already be the group's.
    #[serde(skip)]
    pub remote: bool,
    /// A decision's options (`quattro ask --option`), lettered A, B, C … in this order …
    #[serde(default)]
    pub options: Vec<String>,
    /// … and the letter of the one recommended.
    #[serde(default)]
    pub recommend: Option<String>,
    /// The boss answers the decision in `reply_to` with this option (its letter).
    #[serde(default)]
    pub choice: Option<String>,
    /// What a member says about the work, not only in the chat (crate::work).
    #[serde(default)]
    pub step: Option<crate::model::Said>,
    /// With a finished step: what was not tried …
    #[serde(default)]
    pub not_tried: Option<String>,
    /// … and what Quattro knows about the work, in a few lines (crate::facts).
    #[serde(skip)]
    pub facts: Vec<String>,
    /// Set by the daemon (App::post): the sender's turn, the decision's options, the answer's choice.
    #[serde(skip)]
    pub run_id: Option<i64>,
    #[serde(skip)]
    pub ask_options: Option<Ask>,
    #[serde(skip)]
    pub answer: Option<Answer>,
}

/// Fields of a member that can be set on creation or edited later.
#[derive(Default, Clone, serde::Deserialize)]
pub struct MemberConfig {
    pub title: Option<String>,
    /// Who the app draws for it (App checks it); a new member without one gets a free one.
    pub figure: Option<String>,
    pub role: Option<String>,
    pub engine: Option<String>,
    /// `Some("")` clears the model (use the engine default).
    pub model: Option<String>,
    /// `Some("")` clears the effort (use the engine default).
    pub effort: Option<String>,
    pub instructions: Option<String>,
}

/// Fields of a card that can be edited.
#[derive(Default, Clone, serde::Deserialize)]
pub struct CardPatch {
    pub title: Option<String>,
    pub body: Option<String>,
    pub status: Option<String>,
    /// Replaces the whole flag set.
    pub flags: Option<Vec<String>>,
    /// `Some("")` unassigns.
    pub assignee: Option<String>,
    /// Makes the card a subtask of this one; `Some(0)` makes it a card of its own again.
    pub parent: Option<i64>,
    /// Cards it waits on from now on.
    pub link: Option<Vec<i64>>,
    /// Cards it no longer waits on.
    pub unlink: Option<Vec<i64>>,
    /// Gives the card up, for this reason (store/plan.rs); nothing else of it changes with that.
    pub dropped: Option<String>,
    /// Handed back to the lead: what was not tried …
    pub not_tried: Option<String>,
    /// … and what Quattro knows about the work, in a few lines (crate::facts).
    #[serde(skip)]
    pub facts: Vec<String>,
}

/// A parent's status, from its children's: all done → done; any started (doing or done) → doing;
/// otherwise todo.
pub fn derived_status<'a>(children: impl IntoIterator<Item = &'a str>) -> &'static str {
    let (mut n, mut done, mut started) = (0, 0, false);
    for s in children {
        n += 1;
        done += usize::from(s == "done");
        started |= s != "todo";
    }
    match () {
        _ if n > 0 && done == n => "done",
        _ if started => "doing",
        _ => "todo",
    }
}

/// Whether `to` can be reached from `from` along `edges` (a → b: a waits on b, or a is the
/// parent of b, whose status waits on its children's).
fn reaches(edges: &[(i64, i64)], from: i64, to: i64) -> bool {
    let mut seen = std::collections::HashSet::new();
    let mut todo = vec![from];
    while let Some(x) = todo.pop() {
        if x == to {
            return true;
        }
        if seen.insert(x) {
            todo.extend(edges.iter().filter(|(a, _)| *a == x).map(|(_, b)| *b));
        }
    }
    false
}

/// How often what was saved is brought to the disk ([`keep_on_disk`]).
const ON_DISK_EVERY: std::time::Duration = std::time::Duration::from_secs(15);
/// The log is written into the database every so many times: its next entry begins it anew, and that
/// save waits for the disk, everybody behind it (100 ms and more while the disk is busy).
const INTO_DATABASE_EVERY: u32 = 4;

/// Brings what was saved to the disk while the daemon runs, beside the store: nobody waits for it but
/// the save after [`INTO_DATABASE_EVERY`]. (Without it the store does so itself, every 40,000 pages:
/// 160 MB, which 40 members at work do not write in between.)
pub fn keep_on_disk(path: &Path) -> Result<()> {
    let conn = Connection::open(path)?;
    let mut log = path.as_os_str().to_owned();
    log.push("-wal");
    std::thread::spawn(move || {
        for n in (1..=INTO_DATABASE_EVERY).cycle() {
            std::thread::sleep(ON_DISK_EVERY);
            let done = if n == INTO_DATABASE_EVERY { to_disk(&conn) } else { log_to_disk(Path::new(&log)) };
            if let Err(e) = done {
                eprintln!("quattro: bringing the database to the disk: {e:#}");
            }
        }
    });
    Ok(())
}

/// The log alone holds all that was saved. (SQLite keeps no locks on this file, which closing it here
/// would drop on a Mac.)
fn log_to_disk(log: &Path) -> Result<()> {
    Ok(std::fs::File::options().write(true).open(log)?.sync_data()?)
}

fn to_disk(conn: &Connection) -> Result<()> {
    // (waits for nobody: what is in use now is left for the next time)
    Ok(conn.query_row("PRAGMA wal_checkpoint(PASSIVE)", [], |_| Ok(()))?)
}

impl Store {
    pub(crate) fn atomic<T>(&self, change: impl FnOnce() -> Result<T>) -> Result<T> {
        let tx = self.conn.unchecked_transaction()?;
        let result = change()?;
        tx.commit()?;
        Ok(result)
    }

    pub fn open(path: &Path) -> Result<Self> {
        let conn = Connection::open(path).with_context(|| format!("opening {}", path.display()))?;
        conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;")?;
        // (32 MB: the default of 2 has an old group's cards and turns read from the disk each time)
        conn.execute_batch("PRAGMA cache_size=-32000;")?;
        // a save does not wait for the disk: everybody waits behind it, seconds long when the disk is
        // busy. It is with the system at once (a daemon that dies loses nothing) and on the disk
        // within [`ON_DISK_EVERY`], which a power cut may cost. The database stays whole either way.
        conn.execute_batch("PRAGMA synchronous=NORMAL; PRAGMA wal_autocheckpoint=40000;")?;
        if let Err(e) = copy_before(&conn, path) {
            // (what follows only adds; a disk too full for a copy does not keep the daemon away)
            eprintln!("quattro: no copy of the database before it changes: {e:#}");
        }
        conn.execute_batch(SCHEMA)?;
        migrate(&conn)?;
        Ok(Self { conn })
    }

    #[cfg(test)]
    pub fn sql(&self, sql: &str) {
        self.conn.execute_batch(sql).unwrap();
    }

    #[cfg(test)]
    pub fn memory() -> Self {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys=ON;").unwrap();
        conn.execute_batch(SCHEMA).unwrap();
        migrate(&conn).unwrap();
        Self { conn }
    }

    // ------------------------------------------------------------ groups

    pub fn groups(&self) -> Result<Vec<Group>> {
        let mut st = self.conn.prepare(&format!("{GROUPS} ORDER BY id"))?;
        Ok(st.query_map([], group_row)?.collect::<rusqlite::Result<_>>()?)
    }

    /// The groups themselves, without the threads in them.
    pub fn projects(&self) -> Result<Vec<Group>> {
        let mut groups = self.groups()?;
        groups.retain(|g| g.project.is_none());
        Ok(groups)
    }

    pub fn group(&self, id: i64) -> Result<Group> {
        self.conn
            .query_row(&format!("{GROUPS} WHERE id = ?"), [id], group_row)
            .optional()?
            .with_context(|| format!("no project {id}"))
    }

    /// Finds a group by id or name.
    pub fn find_group(&self, key: &str) -> Result<Group> {
        if let Ok(id) = key.parse::<i64>() {
            return self.group(id);
        }
        self.conn
            .query_row(&format!("{GROUPS} WHERE name = ?"), [key], group_row)
            .optional()?
            .with_context(|| format!("no project named {key:?}"))
    }

    pub fn create_group(&self, name: &str, cwd: &str) -> Result<Group> {
        // Older versions could leave pauses for deleted projects. Do not give their IDs to new projects.
        // given here: a database made before keeps the old column defaults
        self.conn.execute(
            "INSERT INTO groups (id, name, cwd, chain_budget, created_at, threads, thread_tasks)
             VALUES (MAX((SELECT COALESCE(MAX(id), 0) FROM groups),
                         (SELECT COALESCE(MAX(project), 0) FROM pauses)) + 1, ?, ?, ?, ?, 1, 1)",
            params![name, cwd, CHAIN_BUDGET, now()],
        )?;
        self.group(self.conn.last_insert_rowid())
    }

    pub fn update_group(
        &self,
        id: i64,
        name: Option<&str>,
        cwd: Option<&str>,
        chain_budget: Option<i64>,
    ) -> Result<Group> {
        let tx = self.conn.unchecked_transaction()?;
        if let Some(v) = name {
            tx.execute("UPDATE groups SET name = ? WHERE id = ?", params![v, id])?;
            self.rename_with_project(id)?;
        }
        // (its threads work in the same folder, each with the same settings)
        if let Some(v) = cwd {
            tx.execute("UPDATE groups SET cwd = ?1 WHERE id = ?2 OR project = ?2", params![v, id])?;
        }
        if let Some(v) = chain_budget {
            tx.execute("UPDATE groups SET chain_budget = ?1 WHERE id = ?2 OR project = ?2", params![v, id])?;
        }
        tx.commit()?;
        self.group(id)
    }

    /// Puts the group on an IM channel (or none), its threads with it: it leaves any other channel
    /// it was on.
    pub fn set_group_channel(&self, id: i64, channel: Option<&str>) -> Result<Group> {
        self.conn.execute("UPDATE groups SET im_channel = ?1 WHERE id = ?2 OR project = ?2", params![channel, id])?;
        self.group(id)
    }

    /// The groups on an IM channel, by id (the boss writes to a group; a thread only pushes there).
    pub fn channel_groups(&self, channel: &str) -> Result<Vec<Group>> {
        let mut stmt = self.conn.prepare(&format!("{GROUPS} WHERE im_channel = ? AND project IS NULL ORDER BY id"))?;
        let rows = stmt.query_map([channel], group_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// A channel's state (a fresh one the first time).
    pub fn channel_state(&self, channel: &str) -> Result<ChannelState> {
        self.conn.execute("INSERT OR IGNORE INTO im_channels (id) VALUES (?)", [channel])?;
        Ok(self.conn.query_row("SELECT * FROM im_channels WHERE id = ?", [channel], |r| {
            Ok(ChannelState {
                channel: r.get("id")?,
                auth: r.get::<_, Option<String>>("auth")?.and_then(|a| serde_json::from_str(&a).ok()),
                owner: r.get("owner")?,
                cursor: r.get("cursor")?,
                reply_token: r.get("reply_token")?,
                last_inbound_at: r.get("last_inbound_at")?,
                sent: r.get("sent")?,
                window_closed: r.get("window_closed")?,
                stale: r.get("stale")?,
                focus: r.get("focus")?,
                focus_remote: r.get::<_, Option<String>>("focus_remote")?.and_then(|f| serde_json::from_str(&f).ok()),
                recent: serde_json::from_str(&r.get::<_, String>("recent")?).unwrap_or_default(),
                lang: r.get("lang")?,
            })
        })?)
    }

    pub fn save_channel_state(&self, s: &ChannelState) -> Result<()> {
        self.conn.execute(
            "UPDATE im_channels SET auth = ?, owner = ?, cursor = ?, reply_token = ?, last_inbound_at = ?, sent = ?,
             window_closed = ?, stale = ?, focus = ?, focus_remote = ?, recent = ?, lang = ? WHERE id = ?",
            params![
                s.auth.as_ref().map(serde_json::Value::to_string),
                s.owner,
                s.cursor,
                s.reply_token,
                s.last_inbound_at,
                s.sent,
                s.window_closed,
                s.stale,
                s.focus,
                s.focus_remote.as_ref().map(serde_json::to_string).transpose()?,
                serde_json::to_string(&s.recent)?,
                s.lang,
                s.channel
            ],
        )?;
        Ok(())
    }

    /// Holds a push back until the boss writes on the channel again.
    pub fn outbox_add(&self, channel: &str, group_id: i64, message_id: i64) -> Result<()> {
        self.conn.execute(
            "INSERT INTO im_outbox (channel, group_id, message_id) VALUES (?, ?, ?)",
            params![channel, group_id, message_id],
        )?;
        Ok(())
    }

    /// The pushes held back for a channel, oldest first: (entry id, group id, message id). They stay
    /// until [`Store::outbox_remove`] (once sent, or no longer to send).
    pub fn outbox(&self, channel: &str) -> Result<Vec<(i64, i64, i64)>> {
        let mut stmt =
            self.conn.prepare("SELECT id, group_id, message_id FROM im_outbox WHERE channel = ? ORDER BY id")?;
        Ok(stmt.query_map([channel], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.collect::<rusqlite::Result<_>>()?)
    }

    pub fn outbox_remove(&self, ids: &[i64]) -> Result<()> {
        let mut stmt = self.conn.prepare("DELETE FROM im_outbox WHERE id = ?")?;
        for id in ids {
            stmt.execute([id])?;
        }
        Ok(())
    }

    pub fn outbox_count(&self, channel: &str) -> Result<i64> {
        Ok(self.conn.query_row(
            "SELECT (SELECT COUNT(*) FROM im_outbox WHERE channel = ?1) + (SELECT COUNT(*) FROM im_outbox_remote WHERE channel = ?1)",
            [channel],
            |r| r.get(0),
        )?)
    }

    /// Holds a push from a group on a paired computer (the message with it: it is not here).
    pub fn outbox_remote_add(&self, channel: &str, group: &RemoteFocus, message: &Message) -> Result<()> {
        self.conn.execute(
            "INSERT INTO im_outbox_remote (channel, host, group_id, label, message) VALUES (?, ?, ?, ?, ?)",
            params![channel, group.host, group.group, serde_json::to_string(group)?, serde_json::to_string(message)?],
        )?;
        Ok(())
    }

    /// The held pushes from paired computers, oldest first: (entry id, group, message).
    pub fn outbox_remote(&self, channel: &str) -> Result<Vec<(i64, RemoteFocus, Message)>> {
        let mut stmt =
            self.conn.prepare("SELECT id, label, message FROM im_outbox_remote WHERE channel = ? ORDER BY id")?;
        let rows =
            stmt.query_map([channel], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)))?;
        let mut out = vec![];
        let mut unreadable = vec![];
        for row in rows {
            let (id, group, m) = row?;
            match (serde_json::from_str(&group), serde_json::from_str(&m)) {
                (Ok(group), Ok(m)) => out.push((id, group, m)),
                // (a newer version wrote it): dropped rather than holding up the rest
                _ => unreadable.push(id),
            }
        }
        self.outbox_remote_remove(&unreadable)?;
        Ok(out)
    }

    pub fn outbox_remote_remove(&self, ids: &[i64]) -> Result<()> {
        let mut stmt = self.conn.prepare("DELETE FROM im_outbox_remote WHERE id = ?")?;
        for id in ids {
            stmt.execute([id])?;
        }
        Ok(())
    }

    /// The paired computer whose IM channel the boss last wrote to this group from (crate::im::remote):
    /// (its device id, the channel).
    pub fn boss_im_device(&self, group_id: i64) -> Result<Option<(i64, String)>> {
        Ok(self
            .conn
            .query_row(
                "SELECT json_extract(meta, '$.device_id'), json_extract(meta, '$.via') FROM messages
                 WHERE group_id = ? AND sender = 'boss' AND json_extract(meta, '$.device_id') IS NOT NULL
                   AND json_extract(meta, '$.via') IS NOT NULL ORDER BY id DESC LIMIT 1",
                [group_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?)
    }

    /// A member's latest chat message in a group.
    pub fn last_message_from(&self, group_id: i64, sender: &str) -> Result<Option<Message>> {
        Ok(self
            .conn
            .query_row(
                "SELECT * FROM messages WHERE group_id = ? AND sender = ? AND kind = 'chat' ORDER BY id DESC LIMIT 1",
                params![group_id, sender],
                message_row,
            )
            .optional()?)
    }

    /// The boss's latest message in a group.
    pub fn last_boss_message(&self, group_id: i64) -> Result<Option<Message>> {
        Ok(self
            .conn
            .query_row(
                "SELECT * FROM messages WHERE group_id = ? AND sender = 'boss' ORDER BY id DESC LIMIT 1",
                [group_id],
                message_row,
            )
            .optional()?)
    }

    pub fn delete_group(&self, id: i64) -> Result<()> {
        self.atomic(|| {
            self.conn.execute("DELETE FROM groups WHERE id = ?", [id])?;
            self.unpause(id)
        })
    }

    /// The boss spoke: members waking each other are counted anew.
    pub fn reset_chain(&self, group_id: i64) -> Result<()> {
        self.conn.execute("UPDATE groups SET chain_used = 0 WHERE id = ?", [group_id])?;
        Ok(())
    }

    /// Counts a member waking another; how many times that is since the boss last spoke.
    pub fn charge_chain(&self, group_id: i64) -> Result<i64> {
        let sql = "UPDATE groups SET chain_used = chain_used + 1 WHERE id = ? RETURNING chain_used";
        Ok(self.conn.query_row(sql, [group_id], |r| r.get(0))?)
    }

    // ------------------------------------------------------------ members

    pub fn members(&self, group_id: i64) -> Result<Vec<Member>> {
        let sql =
            format!("SELECT {MEMBER_COLS} FROM members WHERE group_id = ? AND removed = 0 ORDER BY is_lead DESC, id");
        let mut st = self.conn.prepare(&sql)?;
        Ok(st.query_map([group_id], member_row)?.collect::<rusqlite::Result<_>>()?)
    }

    /// The members of a project in main and in every open thread, each with its last turn there
    /// (Member::last_turn_at): what the office shows, in one read.
    pub fn office(&self, project: i64) -> Result<Vec<Member>> {
        let sql = format!(
            "SELECT {MEMBER_COLS}, (SELECT COALESCE(ended_at, started_at) FROM runs WHERE member_id = members.id
                                    ORDER BY started_at DESC LIMIT 1) AS last_turn
             FROM members WHERE removed = 0 AND group_id IN
               (SELECT id FROM groups WHERE id = ?1 OR (project = ?1 AND closed_at IS NULL))
             ORDER BY group_id, is_lead DESC, id"
        );
        let read = |r: &Row| Ok(Member { last_turn_at: r.get("last_turn")?, ..member_row(r)? });
        Ok(self.conn.prepare(&sql)?.query_map([project], read)?.collect::<rusqlite::Result<_>>()?)
    }

    /// The models the engine's members use (None: the engine's default), each once.
    pub fn engine_models(&self, engine: &str) -> Result<Vec<Option<String>>> {
        let sql = "SELECT DISTINCT NULLIF(model, '') FROM members WHERE engine = ? AND removed = 0 ORDER BY 1";
        Ok(self.conn.prepare(sql)?.query_map([engine], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?)
    }

    /// Whether a member of the engine is at work.
    pub fn engine_at_work(&self, engine: &str) -> Result<bool> {
        let sql = "SELECT EXISTS (SELECT 1 FROM members WHERE engine = ? AND removed = 0 AND status = 'working')";
        Ok(self.conn.query_row(sql, [engine], |r| r.get(0))?)
    }

    pub fn member(&self, id: i64) -> Result<Member> {
        let sql = format!("SELECT {MEMBER_COLS} FROM members WHERE id = ?");
        self.conn.query_row(&sql, [id], member_row).optional()?.with_context(|| format!("no member {id}"))
    }

    /// The member while it is on the team (not dismissed).
    pub fn active_member(&self, id: i64) -> Result<Member> {
        let sql = format!("SELECT {MEMBER_COLS} FROM members WHERE id = ? AND removed = 0");
        self.conn.query_row(&sql, [id], member_row).optional()?.with_context(|| format!("no member {id} on the team"))
    }

    /// The member of that name, or whose earlier name it was.
    pub fn member_by_name(&self, group_id: i64, name: &str) -> Result<Member> {
        let sql = format!("SELECT {MEMBER_COLS} FROM members WHERE group_id = ? AND name = ? AND removed = 0");
        let now = self.conn.query_row(&sql, params![group_id, name], member_row).optional()?;
        now.map_or_else(|| self.member_once_named(group_id, name), |m| Ok(Some(m)))?
            .with_context(|| format!("no member named {name:?}"))
    }

    pub fn lead(&self, group_id: i64) -> Result<Member> {
        let sql = format!("SELECT {MEMBER_COLS} FROM members WHERE group_id = ? AND is_lead = 1 AND removed = 0");
        self.conn.query_row(&sql, [group_id], member_row).optional()?.context("the project has no lead")
    }

    // Deleting the last project frees its row IDs, but its members' folders survive.
    fn next_member_id(&self) -> Result<i64> {
        let mut id: i64 = self.conn.query_row("SELECT COALESCE(MAX(id), 0) + 1 FROM members", [], |r| r.get(0))?;
        if let Some(home) = self.conn.path().and_then(|file| Path::new(file).parent()) {
            let members = home.join("members");
            while members.join(id.to_string()).try_exists()? {
                id += 1;
            }
        }
        Ok(id)
    }

    pub fn create_member(&self, group_id: i64, name: &str, is_lead: bool, cfg: &MemberConfig) -> Result<Member> {
        let engine = cfg.engine.as_deref().context("engine is required")?;
        // A new member starts having seen everything posted before it joined.
        let cursor = self.max_message_id(group_id)?;
        self.conn.execute(
            "INSERT INTO members (id, group_id, name, title, figure, role, engine, model, effort, instructions, is_lead, cursor, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            params![
                self.next_member_id()?,
                group_id,
                name,
                cfg.title.as_deref().unwrap_or(""),
                cfg.figure.as_deref().unwrap_or(""),
                cfg.role.as_deref().unwrap_or(""),
                engine,
                cfg.model.as_deref().filter(|m| !m.is_empty()),
                cfg.effort.as_deref().filter(|e| !e.is_empty()),
                cfg.instructions.as_deref().unwrap_or(""),
                is_lead,
                cursor,
                now()
            ],
        )?;
        let id = self.conn.last_insert_rowid();
        figures::fill(&self.conn)?;
        self.member(id)
    }

    pub fn configure_member(&self, id: i64, cfg: &MemberConfig) -> Result<Member> {
        let before = self.member(id)?;
        if let Some(v) = &cfg.title {
            self.conn.execute("UPDATE members SET title = ? WHERE id = ?", params![v, id])?;
        }
        if let Some(v) = &cfg.figure {
            self.conn.execute("UPDATE members SET figure = ? WHERE id = ?", params![v, id])?;
        }
        if let Some(v) = &cfg.role {
            self.conn.execute("UPDATE members SET role = ? WHERE id = ?", params![v, id])?;
        }
        if let Some(v) = &cfg.engine {
            self.conn.execute("UPDATE members SET engine = ? WHERE id = ?", params![v, id])?;
            if *v != before.engine {
                // Another engine cannot resume this conversation.
                self.set_session(id, None)?;
            }
        }
        if let Some(v) = &cfg.model {
            let model = Some(v.as_str()).filter(|m| !m.is_empty());
            self.conn.execute("UPDATE members SET model = ? WHERE id = ?", params![model, id])?;
        }
        if let Some(v) = &cfg.effort {
            let effort = Some(v.as_str()).filter(|e| !e.is_empty());
            self.conn.execute("UPDATE members SET effort = ? WHERE id = ?", params![effort, id])?;
        }
        if let Some(v) = &cfg.instructions {
            self.conn.execute("UPDATE members SET instructions = ? WHERE id = ?", params![v, id])?;
        }
        self.member(id)
    }

    /// Dismisses a member: it leaves the team but its record (setup, conversation) is kept, so it
    /// can be brought back (`restore_member`).
    pub fn remove_member(&self, id: i64, by: &str) -> Result<()> {
        self.conn.execute(
            "UPDATE members SET removed = 1, removed_at = ?, removed_by = ? WHERE id = ?",
            params![now(), by, id],
        )?;
        self.conn.execute("DELETE FROM inbox WHERE member_id = ?", [id])?;
        Ok(())
    }

    /// A group's dismissed members, the most recently dismissed first (`memory` is left false:
    /// whether a conversation is still there is the engine's to say).
    pub fn former_members(&self, group_id: i64) -> Result<Vec<FormerMember>> {
        let cols: String = MEMBER_COLS.split(", ").map(|c| format!("m.{c}")).collect::<Vec<_>>().join(", ");
        let sql = format!(
            "SELECT {cols}, m.removed_at, m.removed_by,
                    (SELECT MAX(r.started_at) FROM runs r WHERE r.member_id = m.id) AS last_run_at
             FROM members m WHERE m.group_id = ? AND m.removed = 1
             ORDER BY m.removed_at IS NULL, m.removed_at DESC, m.id DESC"
        );
        let mut st = self.conn.prepare(&sql)?;
        let rows = st.query_map([group_id], |r| {
            Ok(FormerMember {
                member: member_row(r)?,
                removed_at: r.get("removed_at")?,
                removed_by: r.get("removed_by")?,
                last_run_at: r.get("last_run_at")?,
                memory: false,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Checks that `id` is a dismissed member in `group_id` whose name is free to restore.
    pub fn check_restore_member(&self, group_id: i64, id: i64) -> Result<Member> {
        let m = self
            .former_members(group_id)?
            .into_iter()
            .find(|f| f.member.id == id)
            .with_context(|| format!("no former member {id} in this project"))?
            .member;
        if self.has_member(group_id, &m.name)? {
            return Err(coded(
                "member_name_taken",
                json!({ "name": m.name }),
                format!("there already is a member named {}: dismiss or rename it first", m.name),
            ));
        }
        Ok(m)
    }

    /// Brings a dismissed member back as it was (same id, setup and conversation), idle, having
    /// seen the chat so far. Refused while an active member has its name.
    pub fn restore_member(&self, group_id: i64, id: i64) -> Result<Member> {
        self.check_restore_member(group_id, id)?;
        let seen = self.max_message_id(group_id)?;
        self.conn.execute(
            "UPDATE members SET removed = 0, removed_at = NULL, removed_by = NULL, status = 'idle', activity = '',
             cursor = ? WHERE id = ?",
            params![seen, id],
        )?;
        figures::fill(&self.conn)?;
        self.member(id)
    }

    /// The member's engine reloads its setup (MCP servers, skills) when its next turn starts;
    /// `wake`: the member is woken for that turn once its current one ends.
    pub fn request_reload(&self, id: i64, wake: bool) -> Result<()> {
        let level = if wake { 2 } else { 1 };
        self.conn.execute("UPDATE members SET reload = MAX(reload, ?) WHERE id = ?", params![level, id])?;
        Ok(())
    }

    /// The member's turn ended: whether it is to be woken for its reload (asked once).
    pub fn take_reload_wake(&self, id: i64) -> Result<bool> {
        Ok(self.conn.execute("UPDATE members SET reload = 1 WHERE id = ? AND reload = 2", [id])? > 0)
    }

    /// Whether the member's turn starting now reloads its setup (the request is taken).
    pub fn take_reload(&self, id: i64) -> Result<bool> {
        Ok(self.conn.execute("UPDATE members SET reload = 0 WHERE id = ? AND reload = 1", [id])? > 0)
    }

    pub fn set_status(&self, id: i64, status: &str, activity: &str) -> Result<Member> {
        self.conn.execute(
            // a dismissed member keeps the state it left with (a turn ending after it is not its own)
            "UPDATE members SET status = ?, activity = ?, action = NULL, waiting = NULL WHERE id = ? AND removed = 0",
            params![status, activity, id],
        )?;
        self.member(id)
    }

    /// What an idle member waits on (crate::waiting); the member when it changed. A member that
    /// is not idle (any more) is left as it is.
    pub fn set_waiting(&self, id: i64, waiting: Option<&crate::model::Waiting>) -> Result<Option<Member>> {
        let w = waiting.map(serde_json::to_string).transpose()?;
        let n = self.conn.execute(
            "UPDATE members SET waiting = ?1 WHERE id = ?2 AND status = 'idle' AND waiting IS NOT ?1",
            params![w, id],
        )?;
        Ok(if n > 0 { Some(self.member(id)?) } else { None })
    }

    /// What the member is doing now: its line, and the same as an action. A step reported again
    /// keeps the time it began.
    pub fn set_activity(&self, id: i64, activity: &str, action: Option<&crate::model::Action>) -> Result<Member> {
        let before = self.member(id)?.action;
        let action = action.map(|a| {
            let since = before.filter(|b| b.same(a)).and_then(|b| b.since).unwrap_or_else(now);
            crate::model::Action { since: Some(since), ..a.clone() }
        });
        self.conn.execute(
            "UPDATE members SET activity = ?, action = ? WHERE id = ? AND removed = 0",
            params![activity, action.as_ref().map(serde_json::to_string).transpose()?, id],
        )?;
        self.member(id)
    }

    pub fn set_session(&self, id: i64, session: Option<&str>) -> Result<()> {
        self.conn.execute("UPDATE members SET session_id = ? WHERE id = ?", params![session, id])?;
        Ok(())
    }

    /// Clears a member's session only while it still equals `expected`.
    pub fn clear_session_if(&self, id: i64, expected: &str) -> Result<bool> {
        Ok(self
            .conn
            .execute("UPDATE members SET session_id = NULL WHERE id = ? AND session_id = ?", params![id, expected])?
            > 0)
    }

    pub fn library_seen(&self, id: i64) -> Result<Option<i64>> {
        Ok(self.conn.query_row("SELECT library_seen FROM members WHERE id = ?", [id], |r| r.get(0))?)
    }

    pub fn set_library_seen(&self, id: i64, ms: i64) -> Result<()> {
        self.conn.execute(
            "UPDATE members SET library_seen = MAX(COALESCE(library_seen, 0), ?) WHERE id = ?",
            params![ms, id],
        )?;
        Ok(())
    }

    // ------------------------------------------------------------ leftovers

    /// Registered items and kept processes: the group's, or one member's.
    pub fn leftover_rows(&self, group_id: i64, member: Option<&str>) -> Result<Vec<LeftoverRow>> {
        let mut st = self.conn.prepare(
            "SELECT id, member, what, place, undo, card, pid, started, keep, created_at FROM leftovers
             WHERE group_id = ?1 AND (?2 IS NULL OR member = ?2) ORDER BY id",
        )?;
        let rows = st.query_map(params![group_id, member], |r| {
            Ok(LeftoverRow {
                item: crate::leftovers::Item {
                    id: r.get(0)?,
                    member: r.get(1)?,
                    what: r.get(2)?,
                    place: r.get(3)?,
                    undo: r.get(4)?,
                    card: r.get(5)?,
                    keep: r.get(8)?,
                    created_at: r.get(9)?,
                },
                process: r.get::<_, Option<u32>>(6)?.zip(r.get::<_, Option<i64>>(7)?.map(|s| s.max(0) as u64)),
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn add_leftover(
        &self,
        group_id: i64,
        member: &str,
        what: &str,
        place: &str,
        undo: &str,
        card: Option<i64>,
    ) -> Result<i64> {
        self.conn.execute(
            "INSERT INTO leftovers (group_id, member, what, place, undo, card, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
            params![group_id, member, what, place, undo, card, now()],
        )?;
        Ok(self.conn.last_insert_rowid())
    }

    /// A process marked "keep" (replacing an earlier mark of it).
    pub fn keep_process(
        &self,
        group_id: i64,
        member: &str,
        pid: u32,
        started: u64,
        what: &str,
        why: &str,
    ) -> Result<()> {
        self.conn.execute("DELETE FROM leftovers WHERE group_id = ? AND pid = ?", params![group_id, pid])?;
        self.conn.execute(
            "INSERT INTO leftovers (group_id, member, what, pid, started, keep, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
            params![group_id, member, what, pid, started as i64, why, now()],
        )?;
        Ok(())
    }

    pub fn keep_leftover(&self, group_id: i64, id: i64, why: &str) -> Result<()> {
        let n = self
            .conn
            .execute("UPDATE leftovers SET keep = ? WHERE group_id = ? AND id = ?", params![why, group_id, id])?;
        if n == 0 {
            bail!("no registered leftover {id} (`quattro leftover` lists them)");
        }
        Ok(())
    }

    pub fn clear_leftover(&self, group_id: i64, id: i64) -> Result<()> {
        let n = self.conn.execute("DELETE FROM leftovers WHERE group_id = ? AND id = ?", params![group_id, id])?;
        if n == 0 {
            bail!("no registered leftover {id} (`quattro leftover` lists them)");
        }
        Ok(())
    }

    pub fn advance_cursor(&self, id: i64, to: i64) -> Result<()> {
        self.conn.execute("UPDATE members SET cursor = MAX(cursor, ?) WHERE id = ?", params![to, id])?;
        Ok(())
    }

    /// Requeue unfinished requests with their original owner. A planned handover keeps its claims.
    /// Commit the notice, claims and run status together so restarting recovery is safe.
    pub fn recover_interrupted(&self) -> Result<()> {
        let tx = self.conn.unchecked_transaction()?;
        let detected = now();
        let cut = {
            let mut st = self.conn.prepare("SELECT * FROM runs WHERE status = 'running' AND handoff IS NULL")?;
            st.query_map([], run_row)?.collect::<rusqlite::Result<Vec<_>>>()?
        };
        for run in cut {
            let sql = format!("SELECT {MEMBER_COLS} FROM members WHERE id = ? AND removed = 0 AND status = 'working'");
            let owner = self.conn.query_row(&sql, [run.member_id], member_row).optional()?;
            let pending = {
                let mut st = self
                    .conn
                    .prepare("SELECT message_id FROM inbox WHERE run_id = ? AND acked = 0 ORDER BY message_id")?;
                st.query_map([run.id], |r| r.get(0))?.collect::<rusqlite::Result<Vec<i64>>>()?
            };
            if let Some(member) = owner.filter(|_| !pending.is_empty()) {
                let command = member.action.as_ref().filter(|a| a.kind == "run").map(|a| a.target.as_str());
                let notice = crate::coded::Notice::resume_turn(&member.name, &detected, command, false);
                let mut meta = notice.meta();
                meta["interrupted_run"] = json!(run.id);
                meta["replayed"] = json!(pending);
                let msg = self.insert_message(
                    run.group_id,
                    crate::model::SYSTEM,
                    &notice.text,
                    std::slice::from_ref(&member.name),
                    "system",
                    &MessageExtra { meta: Some(meta), ..Default::default() },
                )?;
                self.route(member.id, msg.id)?;
            }
            let reason = self.paused_since(run.group_id)?.is_none().then_some(crate::model::INTERRUPTED);
            self.finish_run(run.id, "stopped", reason)?;
        }
        self.conn.execute(
            "UPDATE inbox SET run_id = NULL WHERE acked = 0 AND run_id IS NOT NULL
             AND run_id NOT IN (SELECT id FROM runs WHERE status = 'running')",
            [],
        )?;
        self.conn.execute(
            "UPDATE members SET status = 'idle', activity = '', action = NULL, waiting = NULL WHERE status = 'working'
             AND id NOT IN (SELECT member_id FROM runs WHERE status = 'running')",
            [],
        )?;
        tx.commit()?;
        Ok(())
    }

    /// Runs still running (a daemon handing over leaves only when each can be followed on).
    pub fn running_runs(&self) -> Result<Vec<Run>> {
        let mut st = self.conn.prepare("SELECT * FROM runs WHERE status = 'running' ORDER BY id")?;
        Ok(st.query_map([], run_row)?.collect::<rusqlite::Result<_>>()?)
    }

    /// Leaves a running run to the next daemon, with what it needs to follow the turn on.
    pub fn set_handoff(&self, run_id: i64, handoff: &serde_json::Value) -> Result<()> {
        self.conn.execute(
            "UPDATE runs SET handoff = ? WHERE id = ? AND status = 'running'",
            params![handoff.to_string(), run_id],
        )?;
        Ok(())
    }

    /// The runs a previous daemon left to this one.
    pub fn handoffs(&self) -> Result<Vec<(Run, serde_json::Value)>> {
        let mut st =
            self.conn.prepare("SELECT * FROM runs WHERE status = 'running' AND handoff IS NOT NULL ORDER BY id")?;
        let rows: Vec<(Run, String)> = st
            .query_map([], |r| Ok((run_row(r)?, r.get::<_, String>("handoff")?)))?
            .collect::<rusqlite::Result<_>>()?;
        Ok(rows.into_iter().map(|(run, h)| (run, serde_json::from_str(&h).unwrap_or_default())).collect())
    }

    /// They are taken (cleared) as they are read, so a daemon that crashes later does not take them twice.
    pub fn take_handoffs(&self) -> Result<Vec<(Run, serde_json::Value)>> {
        let left = self.handoffs()?;
        self.conn.execute("UPDATE runs SET handoff = NULL WHERE handoff IS NOT NULL", [])?;
        Ok(left)
    }

    /// The run cannot be followed on after all: it was cut short ([`Self::recover_interrupted`]).
    pub fn clear_handoff(&self, run_id: i64) -> Result<()> {
        self.conn.execute("UPDATE runs SET handoff = NULL WHERE id = ?", [run_id])?;
        Ok(())
    }

    // ------------------------------------------------------------ messages

    pub fn insert_message(
        &self,
        group_id: i64,
        sender: &str,
        text: &str,
        mentions: &[String],
        kind: &str,
        extra: &MessageExtra,
    ) -> Result<Message> {
        self.conn.execute(
            &format!("INSERT INTO messages (id, group_id, sender, text, mentions, kind, reply_to, attachments, meta, created_at, run_id, ask, answer) VALUES ({NEXT_ID}, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"),
            params![
                group_id,
                sender,
                text,
                serde_json::to_string(mentions)?,
                kind,
                extra.reply_to,
                serde_json::to_string(&extra.attachments)?,
                extra.meta.as_ref().map(|m| m.to_string()),
                now(),
                extra.run_id,
                extra.ask_options.as_ref().map(serde_json::to_string).transpose()?,
                extra.answer.as_ref().map(serde_json::to_string).transpose()?,
            ],
        )?;
        let id = self.conn.last_insert_rowid();
        Ok(self.conn.query_row("SELECT * FROM messages WHERE id = ?", [id], message_row)?)
    }

    // ------------------------------------------------------------ wake-ups (crate::wakeups)

    /// Count short timers among the last `limit` relevant events. A post by this member or
    /// the boss, or a different kind of wake-up for this member, breaks a consecutive streak.
    pub fn recent_short_wakes(&self, member: &Member, since: &str, limit: i64) -> Result<i64> {
        Ok(self.conn.query_row(
            "SELECT count(*) FROM (
                SELECT sender = ?3 AND json_extract(meta, '$.params.short') IS 1 AS short
                FROM messages
                WHERE group_id = ?1 AND julianday(created_at) >= max(julianday(?5), julianday(?6))
                  AND (sender IN (?2, ?4) OR (sender = ?3 AND json_extract(meta, '$.params.member') = ?2
                       AND json_extract(meta, '$.code') IN ('wake_time', 'wake_condition', 'wake_failed')))
                ORDER BY id DESC LIMIT ?7
             ) WHERE short",
            params![
                member.group_id,
                member.name,
                crate::model::SYSTEM,
                crate::model::BOSS,
                since,
                member.created_at,
                limit
            ],
            |r| r.get(0),
        )?)
    }

    pub fn add_wakeup(&self, w: &crate::wakeups::New) -> Result<crate::wakeups::Wakeup> {
        self.conn.execute(
            "INSERT INTO wakeups (group_id, member_id, member, note, due_at, cmd, cwd, every, card, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            params![
                w.group_id,
                w.member_id,
                w.member,
                w.note,
                w.due_at,
                w.cmd.as_ref().map(|c| serde_json::to_string(c).unwrap_or_default()),
                w.cwd,
                w.every,
                w.card,
                now()
            ],
        )?;
        self.wakeup(self.conn.last_insert_rowid())
    }

    pub fn wakeup(&self, id: i64) -> Result<crate::wakeups::Wakeup> {
        Ok(self.conn.query_row("SELECT * FROM wakeups WHERE id = ?", [id], crate::wakeups::row)?)
    }

    /// A group's wake-ups (`None`: every group's), oldest first.
    pub fn wakeups(&self, group_id: i64) -> Result<Vec<crate::wakeups::Wakeup>> {
        let mut st = self.conn.prepare("SELECT * FROM wakeups WHERE group_id = ? ORDER BY id")?;
        let rows = st.query_map([group_id], crate::wakeups::row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// The wake-ups that may fire now: all but those of closed threads and paused
    /// projects, which go on once that ends.
    pub fn live_wakeups(&self) -> Result<Vec<crate::wakeups::Wakeup>> {
        let sql = format!("SELECT * FROM wakeups WHERE group_id NOT IN ({}) ORDER BY id", threads::ASLEEP);
        let mut st = self.conn.prepare(&sql)?;
        Ok(st.query_map([], crate::wakeups::row)?.collect::<rusqlite::Result<_>>()?)
    }

    /// Claim the wake until its notice and deliveries commit. A posting error restores it.
    pub(crate) fn begin_wakeup(&self, id: i64) -> Result<rusqlite::Transaction<'_>> {
        let tx = self.conn.unchecked_transaction()?;
        anyhow::ensure!(self.delete_wakeup(id)?, "wake-up #{id} already fired or cancelled");
        Ok(tx)
    }

    pub fn delete_wakeup(&self, id: i64) -> Result<bool> {
        Ok(self.conn.execute("DELETE FROM wakeups WHERE id = ?", [id])? > 0)
    }

    pub fn delete_wakeups_of(&self, member_id: i64) -> Result<()> {
        self.conn.execute("DELETE FROM wakeups WHERE member_id = ?", [member_id])?;
        Ok(())
    }

    /// A condition's check ended: when, its exit code (`None`: it did not run or was stopped), and
    /// the tail of its output.
    pub fn checked(&self, id: i64, code: Option<i32>, out: &str) -> Result<()> {
        self.conn.execute(
            "UPDATE wakeups SET checks = checks + 1, last_at = ?, last_code = ?, last_out = ? WHERE id = ?",
            params![now(), code, out, id],
        )?;
        Ok(())
    }

    // ------------------------------------------------------------ cross-group messages (crate::relay)

    /// Notes a delivery as taken (`relay_received`): a repeat of it is skipped.
    pub fn mark_relay_received(&self, receipt: &str) -> Result<()> {
        self.conn.execute("INSERT OR IGNORE INTO relay_received VALUES (?)", [receipt])?;
        Ok(())
    }

    pub fn relay_received(&self, receipt: &str) -> Result<bool> {
        Ok(self.conn.prepare("SELECT 1 FROM relay_received WHERE receipt=?")?.exists([receipt])?)
    }

    pub fn receive_relay(
        &self,
        group: i64,
        sender: &str,
        text: &str,
        extra: &MessageExtra,
        receipt: Option<&str>,
    ) -> Result<(Message, i64, Option<Member>)> {
        let tx = self.conn.unchecked_transaction()?;
        let lead = self.lead(group)?;
        let msg = self.insert_message(group, sender, text, std::slice::from_ref(&lead.name), "chat", extra)?;
        self.route(lead.id, msg.id)?;
        let revived = if lead.status == "error" || lead.status == "stopped" {
            Some(self.set_status(lead.id, "idle", "")?)
        } else {
            None
        };
        if let Some(key) = receipt {
            tx.execute("INSERT INTO relay_received VALUES (?)", [key])?;
        }
        tx.commit()?;
        Ok((msg, lead.id, revived))
    }

    /// Holds a message for a paired guest computer until it acknowledges it; returns its id.
    pub fn relay_hold(&self, device_id: i64, payload: &serde_json::Value) -> Result<i64> {
        self.conn.execute(
            "INSERT INTO relay_out (device_id, payload, created_at) VALUES (?, ?, ?)",
            params![device_id, payload.to_string(), now()],
        )?;
        Ok(self.conn.last_insert_rowid())
    }

    /// The messages held for a guest computer, oldest first: (id, payload).
    pub fn relay_held(&self, device_id: i64) -> Result<Vec<(i64, serde_json::Value)>> {
        let mut st = self.conn.prepare("SELECT id, payload FROM relay_out WHERE device_id = ? ORDER BY id")?;
        let rows = st.query_map([device_id], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?;
        let mut out = vec![];
        for r in rows {
            let (id, p) = r?;
            out.push((id, serde_json::from_str(&p).unwrap_or_default()));
        }
        Ok(out)
    }

    pub fn held_payload(&self, device: i64, id: i64) -> Result<String> {
        Ok(self.conn.query_row(
            "SELECT payload FROM relay_out WHERE device_id=? AND id=?",
            params![device, id],
            |r| r.get(0),
        )?)
    }

    /// The guest computer has it: no longer held.
    pub fn relay_delivered(&self, device_id: i64, id: i64) -> Result<()> {
        self.conn.execute("DELETE FROM relay_out WHERE id = ? AND device_id = ?", params![id, device_id])?;
        Ok(())
    }

    /// A guest group wrote here: it can be answered (`quattro groups` lists it).
    pub fn relay_peer(&self, device_id: i64, group_name: &str, lead: &str) -> Result<()> {
        self.conn.execute(
            "INSERT INTO relay_peers (device_id, group_name, lead, last_at) VALUES (?, ?, ?, ?)
             ON CONFLICT (device_id, group_name) DO UPDATE SET lead = excluded.lead, last_at = excluded.last_at",
            params![device_id, group_name, lead, now()],
        )?;
        Ok(())
    }

    /// (device id, group name, lead) of every guest group that wrote here.
    pub fn relay_peers(&self) -> Result<Vec<(i64, String, String)>> {
        let mut st = self.conn.prepare("SELECT device_id, group_name, lead FROM relay_peers ORDER BY last_at DESC")?;
        let rows = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// A guest computer was removed: nothing is held for it or answered to it any more.
    pub fn relay_forget(&self, device_id: i64) -> Result<()> {
        self.conn.execute("DELETE FROM relay_out WHERE device_id = ?", [device_id])?;
        self.conn.execute("DELETE FROM relay_peers WHERE device_id = ?", [device_id])?;
        Ok(())
    }

    pub fn message(&self, group_id: i64, id: i64) -> Result<Message> {
        self.conn
            .query_row("SELECT * FROM messages WHERE group_id = ? AND id = ?", params![group_id, id], message_row)
            .optional()?
            .with_context(|| format!("no message #{id}"))
    }

    /// Open decision requests (kind `ask`), oldest first. One is answered by a reply to it, or by a
    /// plain boss message that reaches its asker (no `@`, `@all`, or `@asker`); a boss message to
    /// someone else, or a reply to another message, leaves it open.
    pub fn open_asks(&self, group_id: i64) -> Result<Vec<Message>> {
        let mut st = self.conn.prepare(
            "SELECT a.* FROM messages a WHERE a.group_id = ?1 AND a.kind = 'ask' AND NOT EXISTS
               (SELECT 1 FROM messages b WHERE b.group_id = ?1 AND b.sender = 'boss' AND b.id > a.id
                  AND (b.reply_to = a.id OR (b.reply_to IS NULL AND (b.mentions = '[]'
                       OR instr(b.mentions, '\"all\"') > 0 OR instr(b.mentions, '\"' || a.sender || '\"') > 0)
                       -- a plain message answers only the asker's latest question (an older one needs a reply to it)
                       AND NOT EXISTS (SELECT 1 FROM messages c WHERE c.group_id = ?1 AND c.kind = 'ask'
                                         AND c.sender = a.sender AND c.id > a.id AND c.id < b.id))))
             ORDER BY a.id",
        )?;
        let rows = st.query_map([group_id], message_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    /// The cards an open question to the boss is about, each with the newest one's message.
    pub fn asked_cards(&self, group_id: i64) -> Result<HashMap<i64, i64>> {
        let asks = self.open_asks(group_id)?;
        Ok(asks.iter().filter_map(|a| Some((a.meta.as_ref()?.get("card")?.as_i64()?, a.id))).collect())
    }

    /// The cards whose question to the boss is another one, or none, since `before`.
    pub fn asked_since(&self, group_id: i64, before: &HashMap<i64, i64>) -> Result<Vec<Card>> {
        let now = self.asked_cards(group_id)?;
        if now == *before {
            return Ok(vec![]);
        }
        Ok(self.cards(group_id)?.into_iter().filter(|c| now.get(&c.id) != before.get(&c.id)).collect())
    }

    pub fn boss_waiting(&self, group_id: i64) -> Result<i64> {
        Ok(self.open_asks(group_id)?.len() as i64)
    }

    /// Newest message that mentions the boss (an `@boss`, not a decision): drives the rail's "@" badge.
    pub fn last_boss_mention(&self, group_id: i64) -> Result<i64> {
        Ok(self.conn.query_row(
            "SELECT COALESCE(MAX(id), 0) FROM messages WHERE group_id = ? AND kind != 'system' AND sender != 'boss' AND mentions LIKE '%\"boss\"%'",
            [group_id],
            |r| r.get(0),
        )?)
    }

    /// The newest message the app shows (notes for members left out).
    pub fn last_shown_message_id(&self, group_id: i64) -> Result<i64> {
        Ok(self.conn.query_row(
            "SELECT COALESCE(MAX(id), 0) FROM messages WHERE group_id = ? AND kind != 'note'",
            [group_id],
            |r| r.get(0),
        )?)
    }

    pub fn max_message_id(&self, group_id: i64) -> Result<i64> {
        Ok(self
            .conn
            .query_row("SELECT COALESCE(MAX(id), 0) FROM messages WHERE group_id = ?", [group_id], |r| r.get(0))?)
    }

    /// Other senders' IDs within the latest page. Each desktop applies its own read marker.
    pub fn unread_ids(&self, group_id: i64, limit: i64) -> Result<Vec<i64>> {
        let mut st = self.conn.prepare(
            "SELECT id FROM (SELECT id, sender FROM messages WHERE group_id = ? AND kind != 'note' ORDER BY id DESC LIMIT ?) WHERE sender != 'boss'",
        )?;
        Ok(st.query_map(params![group_id, limit], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?)
    }

    /// Messages oldest first. `before` pages backwards; `limit` keeps the newest.
    pub fn messages(&self, group_id: i64, after: i64, before: Option<i64>, limit: i64) -> Result<Vec<Message>> {
        let mut st = self.conn.prepare(
            "SELECT * FROM (SELECT * FROM messages WHERE group_id = ? AND id > ? AND id < ? AND kind != 'note' ORDER BY id DESC LIMIT ?) ORDER BY id",
        )?;
        let before = before.unwrap_or(i64::MAX);
        Ok(st.query_map(params![group_id, after, before, limit], message_row)?.collect::<rusqlite::Result<_>>()?)
    }

    /// The newest messages before `before` whose text has `#card-N` or `#N` in it (a card's related
    /// messages, beyond what the app has loaded; it filters out `#N0`, code and the like itself).
    pub fn messages_naming(&self, group_id: i64, card: i64, before: Option<i64>, limit: i64) -> Result<Vec<Message>> {
        let mut st = self.conn.prepare(
            "SELECT * FROM (SELECT * FROM messages WHERE group_id = ? AND id < ? AND kind != 'note' \
             AND (instr(text, ?) > 0 OR instr(text, ?) > 0) ORDER BY id DESC LIMIT ?) ORDER BY id",
        )?;
        let (long, short) = (format!("#card-{card}"), format!("#{card}"));
        let before = before.unwrap_or(i64::MAX);
        Ok(st
            .query_map(params![group_id, before, long, short, limit], message_row)?
            .collect::<rusqlite::Result<_>>()?)
    }

    /// The newest chat messages before `before` (app events left out) whose text or sender has `words`
    /// in it and, with `sender`, sent by exactly that name; oldest first: the app's search across the
    /// whole history, beyond what it has loaded. Case is ignored for ASCII letters in `words`; other
    /// scripts (Chinese) match as written.
    pub fn messages_matching(
        &self,
        group_id: i64,
        words: Option<&str>,
        sender: Option<&str>,
        before: Option<i64>,
        limit: i64,
    ) -> Result<Vec<Message>> {
        let mut st = self.conn.prepare(
            "SELECT * FROM (SELECT * FROM messages WHERE group_id = ?1 AND id < ?2 AND kind NOT IN ('system', 'note') \
             AND (?3 IS NULL OR instr(lower(text), lower(?3)) > 0 OR instr(lower(sender), lower(?3)) > 0) \
             AND (?4 IS NULL OR sender = ?4) ORDER BY id DESC LIMIT ?5) ORDER BY id",
        )?;
        let before = before.unwrap_or(i64::MAX);
        Ok(st
            .query_map(params![group_id, before, words, sender, limit], message_row)?
            .collect::<rusqlite::Result<_>>()?)
    }

    /// The newest messages after `after` not sent by `except`, oldest first: at most `limit`, and
    /// within about `max_bytes` of text (the newest one always).
    pub fn unseen(
        &self,
        group_id: i64,
        after: i64,
        except: &str,
        limit: i64,
        max_bytes: usize,
    ) -> Result<Vec<Message>> {
        let mut st = self
            .conn
            .prepare(&format!("SELECT * FROM messages WHERE group_id = ?1 AND id > ?2 AND sender != ?3 AND {MINE} ORDER BY id DESC LIMIT ?4"))?;
        let mut out = vec![];
        let mut bytes = 0;
        for m in st.query_map(params![group_id, after, except, limit], message_row)? {
            let m = m?;
            bytes += m.text.len();
            if bytes > max_bytes && !out.is_empty() {
                break;
            }
            out.push(m);
        }
        out.reverse();
        Ok(out)
    }

    /// Number of messages after `after`, not sent by `except`.
    pub fn count_unseen(&self, group_id: i64, after: i64, except: &str) -> Result<i64> {
        Ok(self.conn.query_row(
            &format!("SELECT COUNT(*) FROM messages WHERE group_id = ?1 AND id > ?2 AND sender != ?3 AND {MINE}"),
            params![group_id, after, except],
            |r| r.get(0),
        )?)
    }

    // ------------------------------------------------------------ inbox

    pub fn route(&self, member_id: i64, message_id: i64) -> Result<()> {
        self.conn.execute(
            "INSERT OR IGNORE INTO inbox (member_id, message_id) VALUES (?, ?)",
            params![member_id, message_id],
        )?;
        Ok(())
    }

    /// Whom a message wakes: at once, and those it reaches later ([`Store::route_held`]).
    pub fn wakes_whom(&self, message_id: i64) -> Result<(Vec<String>, Vec<String>)> {
        let mut st = self.conn.prepare(
            "SELECT m.name, COALESCE(i.not_before, 0) > ? FROM inbox i JOIN members m ON m.id = i.member_id
             WHERE i.message_id = ? AND m.removed = 0 ORDER BY m.id",
        )?;
        let rows = st.query_map([chrono::Utc::now().timestamp_millis(), message_id], |r| Ok((r.get(0)?, r.get(1)?)))?;
        let (later, now): (Vec<_>, Vec<_>) =
            rows.collect::<rusqlite::Result<Vec<(String, bool)>>>()?.into_iter().partition(|(_, held)| *held);
        let names = |l: Vec<(String, bool)>| l.into_iter().map(|(name, _)| name).collect();
        Ok((names(now), names(later)))
    }

    pub fn wake_with(&self, member: &Member, message_id: i64) -> Result<Option<Member>> {
        self.route(member.id, message_id)?;
        if matches!(member.status.as_str(), "error" | "stopped") {
            return Ok(Some(self.set_status(member.id, "idle", "")?));
        }
        Ok(None)
    }

    /// Idle members with unclaimed, unacked routed messages, one of them not held back (any more:
    /// Store::route_held).
    pub fn members_to_wake(&self) -> Result<Vec<Member>> {
        let sql = format!(
            "SELECT {MEMBER_COLS} FROM members m WHERE removed = 0 AND status = 'idle' AND EXISTS
             (SELECT 1 FROM inbox i WHERE i.member_id = m.id AND i.acked = 0 AND i.run_id IS NULL
              AND COALESCE(i.not_before, 0) <= {})
             AND m.group_id NOT IN ({}) ORDER BY id",
            chrono::Utc::now().timestamp_millis(),
            threads::ASLEEP
        );
        let mut st = self.conn.prepare(&sql)?;
        Ok(st.query_map([], member_row)?.collect::<rusqlite::Result<_>>()?)
    }

    /// Of a member's pending messages: whether the boss wrote one, and the id of the oldest.
    pub fn wakes(&self, member_id: i64) -> Result<(bool, i64)> {
        Ok(self.conn.query_row(
            "SELECT IFNULL(MAX(m.sender = ?), 0), IFNULL(MIN(m.id), 0) FROM inbox i JOIN messages m ON m.id = i.message_id
             WHERE i.member_id = ? AND i.acked = 0 AND i.run_id IS NULL",
            params![crate::model::BOSS, member_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?)
    }

    /// Pending routed messages of a member, oldest first.
    pub fn pending(&self, member_id: i64) -> Result<Vec<Message>> {
        let mut st = self.conn.prepare(
            "SELECT m.* FROM inbox i JOIN messages m ON m.id = i.message_id
             WHERE i.member_id = ? AND i.acked = 0 AND i.run_id IS NULL ORDER BY m.id",
        )?;
        Ok(st.query_map([member_id], message_row)?.collect::<rusqlite::Result<_>>()?)
    }

    /// Gives every pending routed message of the member to a run.
    pub fn claim(&self, member_id: i64, run_id: i64) -> Result<()> {
        self.conn.execute(
            "UPDATE inbox SET run_id = ?, on_the_way = NULL WHERE member_id = ? AND acked = 0 AND run_id IS NULL",
            params![run_id, member_id],
        )?;
        Ok(())
    }

    /// Gives these pending routed messages of the member to a running run (delivered mid-turn): on the
    /// way to its engine until that has taken them ([`Self::taken`]).
    pub fn claim_ids(&self, member_id: i64, run_id: i64, message_ids: &[i64]) -> Result<()> {
        for id in message_ids {
            self.conn.execute(
                "UPDATE inbox SET run_id = ?, on_the_way = 1
                 WHERE member_id = ? AND message_id = ? AND acked = 0 AND run_id IS NULL",
                params![run_id, member_id, id],
            )?;
        }
        Ok(())
    }

    /// Hands claimed messages back (the run could not take them after all).
    pub fn unclaim_ids(&self, run_id: i64, message_ids: &[i64]) -> Result<()> {
        for id in message_ids {
            self.conn.execute(
                "UPDATE inbox SET run_id = NULL WHERE run_id = ? AND message_id = ? AND acked = 0",
                params![run_id, id],
            )?;
        }
        Ok(())
    }

    /// The engine of a running run has taken these messages.
    pub fn taken(&self, run_id: i64, message_ids: &[i64]) -> Result<()> {
        for id in message_ids {
            self.conn.execute(
                "UPDATE inbox SET on_the_way = NULL WHERE run_id = ? AND message_id = ?",
                params![run_id, id],
            )?;
        }
        Ok(())
    }

    /// The run succeeded: what it claimed is done, but for what its engine never took, which becomes
    /// pending again.
    pub fn ack_run(&self, run_id: i64) -> Result<()> {
        self.release_untaken(run_id, &[])?;
        self.conn.execute("UPDATE inbox SET acked = 1 WHERE run_id = ?", [run_id])?;
        Ok(())
    }

    /// What is on the way to a run's engine becomes pending again, but for these messages.
    pub fn release_untaken(&self, run_id: i64, but: &[i64]) -> Result<()> {
        self.conn.execute(
            "UPDATE inbox SET run_id = NULL WHERE run_id = ? AND acked = 0 AND on_the_way = 1
             AND message_id NOT IN (SELECT value FROM json_each(?))",
            params![run_id, json!(but).to_string()],
        )?;
        Ok(())
    }

    /// The run failed or was stopped: its claims become pending again.
    pub fn release_run(&self, run_id: i64) -> Result<()> {
        self.conn.execute("UPDATE inbox SET run_id = NULL WHERE run_id = ? AND acked = 0", [run_id])?;
        Ok(())
    }

    /// The member read messages up to `upto` itself. Read during a turn, they are that turn's, like
    /// those it started with: done when it succeeds, pending again when it does not. Read outside a
    /// turn, they are done. What a turn has claimed already stays as it is, no longer on the way.
    pub fn read_upto(&self, member_id: i64, upto: i64) -> Result<()> {
        self.conn.execute(
            "UPDATE inbox SET on_the_way = NULL WHERE member_id = ?1 AND acked = 0 AND message_id <= ?2",
            params![member_id, upto],
        )?;
        self.conn.execute(
            "WITH turn AS (SELECT MAX(id) AS id FROM runs WHERE member_id = ?1 AND status = 'running')
             UPDATE inbox SET run_id = (SELECT id FROM turn), acked = (SELECT id FROM turn) IS NULL
             WHERE member_id = ?1 AND acked = 0 AND run_id IS NULL AND message_id <= ?2",
            params![member_id, upto],
        )?;
        Ok(())
    }

    // ------------------------------------------------------------ cards

    /// A group's cards, with their subtasks and dependencies filled in.
    pub fn cards(&self, group_id: i64) -> Result<Vec<Card>> {
        self.list_cards(group_id, false)
    }

    /// The same without the bodies of those done: most of what an old group's cards weigh.
    pub fn cards_light(&self, group_id: i64) -> Result<Vec<Card>> {
        self.list_cards(group_id, true)
    }

    fn list_cards(&self, group_id: i64, light: bool) -> Result<Vec<Card>> {
        let mut st = self.conn.prepare(
            "SELECT id, group_id, title, body, status, flags, open, dropped, ticks, result, assignee, created_by, created_at, updated_at,
                    since, parent
             FROM cards WHERE group_id = ? ORDER BY id",
        )?;
        let mut cards: Vec<Card> = st.query_map([group_id], card_row)?.collect::<rusqlite::Result<_>>()?;
        for c in cards.iter_mut().filter(|c| light && c.status == "done") {
            c.body.clear();
            c.body_left_out = true;
        }
        let asks = self.asked_cards(group_id)?;
        let deps = self.deps(group_id)?;
        let status: HashMap<i64, String> = cards.iter().map(|c| (c.id, c.status.clone())).collect();
        let parents: Vec<(i64, i64)> = cards.iter().filter_map(|c| Some((c.parent?, c.id))).collect();
        for c in &mut cards {
            c.asks = asks.get(&c.id).copied();
            c.children = parents.iter().filter(|(p, _)| *p == c.id).map(|(_, k)| *k).collect();
            c.after = deps.iter().filter(|(x, _)| *x == c.id).map(|(_, a)| *a).collect();
            c.waiting_on = c.after.iter().copied().filter(|a| status.get(a).is_some_and(|s| s != "done")).collect();
            c.unblocks = deps.iter().filter(|(_, a)| *a == c.id).map(|(x, _)| *x).collect();
        }
        // what the turns on each card used; a parent's adds its subtasks'
        let mut st =
            self.conn.prepare("SELECT card_id, tokens FROM runs WHERE group_id = ? AND card_id IS NOT NULL")?;
        let mut own: HashMap<i64, CardUsage> = HashMap::new();
        for row in st.query_map([group_id], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, Option<String>>(1)?)))? {
            let (card, tokens) = row?;
            let u = own.entry(card).or_default();
            u.runs += 1;
            if let Some(t) = tokens.and_then(|t| serde_json::from_str::<Usage>(&t).ok()) {
                u.tokens.add(&t);
            }
        }
        for c in &mut cards {
            let mut total = own.get(&c.id).copied();
            for k in &c.children {
                if let Some(u) = own.get(k) {
                    let t = total.get_or_insert_default();
                    t.runs += u.runs;
                    t.tokens.add(&u.tokens);
                }
            }
            c.usage = total;
        }
        Ok(cards)
    }

    /// A message or decision received from this run, including a successful retry.
    pub fn run_posted(&self, group_id: i64, run_id: i64) -> Result<bool> {
        Ok(self
            .conn
            .prepare("SELECT 1 FROM messages WHERE group_id = ? AND run_id = ? AND kind IN ('chat','ask')")?
            .exists(params![group_id, run_id])?)
    }

    /// The turn a member is in, and the card it works on.
    pub fn turn_of(&self, group_id: i64, member: &str) -> Result<Option<(i64, Option<i64>)>> {
        let sql = "SELECT r.id, r.card_id FROM runs r JOIN members m ON m.id = r.member_id
                   WHERE m.group_id = ? AND m.name = ? AND m.removed = 0 AND r.status = 'running' ORDER BY r.id DESC";
        Ok(self.conn.query_row(sql, params![group_id, member], |r| Ok((r.get(0)?, r.get(1)?))).optional()?)
    }

    /// `member` does something with `card`: the turn they are in works on it when it is their own, and the
    /// turn had none so far (`moves`: also when it had).
    pub fn turn_does(&self, group_id: i64, member: &str, card: &Card, moves: bool) -> Result<()> {
        if card.assignee.as_deref() == Some(member)
            && card.children.is_empty()
            && let Some((run, had)) = self.turn_of(group_id, member)?
            && (had.is_none() || moves)
        {
            self.set_run_card(run, Some(card.id))?;
        }
        Ok(())
    }

    /// Records the card a running turn works on.
    pub fn set_run_card(&self, run_id: i64, card_id: Option<i64>) -> Result<()> {
        self.conn.execute("UPDATE runs SET card_id = ? WHERE id = ?", params![card_id, run_id])?;
        Ok(())
    }

    /// The group's dependencies: (card, the card it waits on).
    fn deps(&self, group_id: i64) -> Result<Vec<(i64, i64)>> {
        let mut st = self.conn.prepare(
            "SELECT d.card_id, d.after_id FROM card_deps d JOIN cards c ON c.id = d.card_id
             WHERE c.group_id = ? ORDER BY d.card_id, d.after_id",
        )?;
        Ok(st.query_map([group_id], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<_>>()?)
    }

    pub fn card(&self, group_id: i64, id: i64) -> Result<Card> {
        self.cards(group_id)?.into_iter().find(|c| c.id == id).with_context(|| format!("no card #{id}"))
    }

    /// Adds a card, as a subtask of `parent` and waiting on `after` when given.
    #[allow(clippy::too_many_arguments)]
    pub fn create_card(
        &self,
        group_id: i64,
        title: &str,
        body: &str,
        assignee: Option<&str>,
        by: &str,
        parent: Option<i64>,
        after: &[i64],
    ) -> Result<(Card, Option<CardHandoff>)> {
        let tx = self.conn.unchecked_transaction()?;
        let owner = assignee.map(|name| self.member_by_name(group_id, name)).transpose()?;
        let id = self.insert_card(group_id, title, body, owner.as_ref().map(|m| m.name.as_str()), by)?;
        let link = Some(after.to_vec()).filter(|a| !a.is_empty());
        self.apply(group_id, id, &CardPatch { parent, link, ..CardPatch::default() })?;
        let card = self.card(group_id, id)?;
        let handoff = if let Some(owner) = owner {
            let unfinished = crate::prompts::not_finished(&card, &self.cards(group_id)?);
            let notice = crate::coded::Notice::card_assigned_early(card.id, &card.title, &owner.name, unfinished);
            let extra = MessageExtra { meta: Some(notice.meta()), ..Default::default() };
            let message = self.insert_message(
                group_id,
                crate::model::SYSTEM,
                &notice.text,
                std::slice::from_ref(&owner.name),
                "system",
                &extra,
            )?;
            let recipient = (by != owner.name).then_some(owner.id);
            let revived = if recipient.is_some() { self.wake_with(&owner, message.id)? } else { None };
            Some(CardHandoff { message, recipient, revived })
        } else {
            None
        };
        tx.commit()?;
        Ok((card, handoff))
    }

    fn insert_card(&self, group_id: i64, title: &str, body: &str, assignee: Option<&str>, by: &str) -> Result<i64> {
        let t = now();
        self.conn.execute(
            "INSERT INTO cards (group_id, title, body, assignee, created_by, created_at, updated_at, since) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            params![group_id, title, body, assignee, by, t, t, t],
        )?;
        let id = self.conn.last_insert_rowid();
        self.set_ticks(id, &[], body)?;
        Ok(id)
    }

    /// Keeps when the checkpoints of a card's text were met (`before`: as they were until now).
    fn set_ticks(&self, id: i64, before: &[crate::model::Checkpoint], body: &str) -> Result<()> {
        let ticks = crate::outcome::ticks(before, body, &now());
        let ticks = (!ticks.is_empty()).then(|| serde_json::to_string(&ticks)).transpose()?;
        self.conn.execute("UPDATE cards SET ticks = ? WHERE id = ?", params![ticks, id])?;
        Ok(())
    }

    /// Ticks checkpoints of a card, or adds one, in the text as it is at this moment.
    pub fn tick(&self, group_id: i64, id: i64, tick: &crate::outcome::Tick) -> Result<Card> {
        let card = self.card(group_id, id)?;
        let body = tick.apply(&card)?;
        if body != card.body {
            self.set_ticks(id, &card.checkpoints, &body)?;
            self.conn.execute("UPDATE cards SET body = ?, updated_at = ? WHERE id = ?", params![body, now(), id])?;
        }
        self.card(group_id, id)
    }

    pub fn update_card(&self, group_id: i64, id: i64, p: &CardPatch) -> Result<Card> {
        let tx = self.conn.unchecked_transaction()?;
        self.apply(group_id, id, p)?;
        tx.commit()?;
        self.card(group_id, id)
    }

    /// Checks and applies a change to a card (in the caller's transaction), then brings the
    /// parents' statuses in line.
    fn apply(&self, group_id: i64, id: i64, p: &CardPatch) -> Result<()> {
        let cards = self.cards(group_id)?;
        let card = cards.iter().find(|c| c.id == id).with_context(|| format!("no card #{id}"))?;
        let find = |x: i64| cards.iter().find(|c| c.id == x).with_context(|| format!("no card #{x}"));
        if let Some(reason) = &p.dropped {
            self.drop_card(&cards, card, reason)?;
            return self.derive_parents(group_id);
        }
        if let Some(s) = &p.status
            && !crate::model::CARD_STATUSES.contains(&s.as_str())
        {
            bail!("unknown status {s:?} (use {})", crate::model::CARD_STATUSES.join(", "));
        }
        if let Some(fs) = &p.flags
            && let Some(bad) = fs.iter().find(|f| !crate::model::CARD_FLAGS.contains(&f.as_str()))
        {
            bail!("unknown flag {bad:?} (use {})", crate::model::CARD_FLAGS.join(", "));
        }
        if p.status.as_ref().is_some_and(|s| *s != card.status) && !card.children.is_empty() {
            return Err(coded(
                "card_parent_derived",
                json!({ "id": id, "children": card.children }),
                format!("#card-{id} has subtasks: it moves by itself as they move (move them instead)"),
            ));
        }

        // what waits on what: a → b (a waits on b, or a is b's parent); a new link must not close a loop
        let mut edges = self.deps(group_id)?;
        edges.extend(cards.iter().filter_map(|c| Some((c.parent?, c.id))));
        if let Some(parent) = p.parent.filter(|x| *x != 0 && Some(*x) != card.parent) {
            let pc = find(parent)?;
            if parent == id || pc.parent.is_some() {
                bail!("#card-{parent} is a subtask itself: subtasks go one level deep");
            }
            if !card.children.is_empty() {
                bail!("#card-{id} has subtasks of its own: it cannot become a subtask (one level deep)");
            }
            if reaches(&edges, id, parent) {
                bail!(
                    "#card-{id} cannot be a subtask of #card-{parent}: #card-{parent} would end up waiting on itself"
                );
            }
            edges.push((parent, id));
        }
        for &a in p.link.iter().flatten() {
            find(a)?;
            if a == id {
                bail!("#card-{id} cannot wait on itself");
            }
            if reaches(&edges, a, id) {
                bail!(
                    "#card-{id} cannot wait on #card-{a}: #card-{a} already waits on #card-{id} (directly or through others)"
                );
            }
            edges.push((id, a));
        }

        // Finishing a card settles everything that was pending on it.
        let flags = if p.status.as_deref() == Some("done") {
            Some(String::new())
        } else {
            p.flags.as_ref().map(|fs| fs.join(","))
        };
        if let Some(f) = flags {
            self.conn.execute("UPDATE cards SET flags = ? WHERE id = ?", params![f, id])?;
        }
        if p.status.as_deref() == Some("done") {
            self.conn.execute("UPDATE cards SET open = NULL WHERE id = ?", [id])?;
        } else if p.status.is_some() {
            self.conn.execute("UPDATE cards SET dropped = NULL WHERE id = ?", [id])?;
        }
        if p.status.as_deref().is_some_and(|s| s != "done" && s != card.status) {
            self.set_card_result(id, None)?;
        }
        let body = p.body.as_deref().map(|b| crate::outcome::keep(&card.checkpoints, b));
        if let Some(b) = &body {
            self.set_ticks(id, &card.checkpoints, b)?;
        }
        let fields: [(&str, Option<Option<&str>>); 4] = [
            ("title", p.title.as_deref().map(Some)),
            ("body", body.as_deref().map(Some)),
            ("status", p.status.as_deref().map(Some)),
            ("assignee", p.assignee.as_deref().map(|a| Some(a).filter(|a| !a.is_empty()))),
        ];
        for (col, value) in fields {
            if let Some(v) = value {
                self.conn.execute(&format!("UPDATE cards SET {col} = ? WHERE id = ?"), params![v, id])?;
            }
        }
        let moved = p.status.as_ref().is_some_and(|s| *s != card.status)
            || p.assignee.as_deref().is_some_and(|a| a != card.assignee.as_deref().unwrap_or_default());
        if moved {
            self.conn.execute("UPDATE cards SET since = ? WHERE id = ?", params![now(), id])?;
        }
        if let Some(parent) = p.parent {
            self.conn
                .execute("UPDATE cards SET parent = ? WHERE id = ?", params![Some(parent).filter(|x| *x != 0), id])?;
        }
        for a in p.link.iter().flatten() {
            self.conn.execute("INSERT OR IGNORE INTO card_deps (card_id, after_id) VALUES (?, ?)", params![id, a])?;
        }
        for a in p.unlink.iter().flatten() {
            self.conn.execute("DELETE FROM card_deps WHERE card_id = ? AND after_id = ?", params![id, a])?;
        }
        self.conn.execute("UPDATE cards SET updated_at = ? WHERE id = ?", params![now(), id])?;
        self.derive_parents(group_id)
    }

    /// Brings every parent's status in line with its children's.
    fn derive_parents(&self, group_id: i64) -> Result<()> {
        let cards = self.cards(group_id)?;
        for c in cards.iter().filter(|c| !c.children.is_empty()) {
            let children: Vec<&Card> = cards.iter().filter(|k| k.parent == Some(c.id)).collect();
            let status = derived_status(children.iter().map(|k| k.status.as_str()));
            // given up, not finished, when all of them were, or when it was dropped itself
            let all = children[0].dropped.as_ref().filter(|_| children.iter().all(|k| k.dropped.is_some()));
            let dropped = all.or(c.dropped.as_ref()).filter(|_| status == "done");
            if status != c.status || dropped.is_some() != c.dropped.is_some() {
                // a finished parent settles its flags too, as any finished card
                let flags = if status == "done" { String::new() } else { c.flags.join(",") };
                self.conn.execute(
                    "UPDATE cards SET status = ?1, flags = ?2, updated_at = ?3, since = ?3, dropped = ?5 WHERE id = ?4",
                    params![status, flags, now(), c.id, dropped],
                )?;
                if c.status == "done" && status != "done" {
                    self.set_card_result(c.id, None)?;
                }
                if dropped.is_some() {
                    self.hand_on_waits(c.id)?;
                }
            }
        }
        Ok(())
    }

    // ------------------------------------------------------------ runs

    pub fn create_run(&self, m: &Member, log_path: &str) -> Result<Run> {
        self.conn.execute(
            "INSERT INTO runs (group_id, member_id, member, engine, started_at, log_path) VALUES (?, ?, ?, ?, ?, ?)",
            params![m.group_id, m.id, m.name, m.engine, now(), log_path],
        )?;
        self.run(self.conn.last_insert_rowid())
    }

    pub fn set_run_log(&self, id: i64, log_path: &str) -> Result<()> {
        self.conn.execute("UPDATE runs SET log_path = ? WHERE id = ?", params![log_path, id])?;
        Ok(())
    }

    pub fn finish_run(&self, id: i64, status: &str, error: Option<&str>) -> Result<Run> {
        self.conn.execute(
            "UPDATE runs SET status = ?, error = ?, ended_at = ? WHERE id = ?",
            params![status, error, now(), id],
        )?;
        self.run(id)
    }

    /// The run's steps so far and the files they changed.
    pub fn set_run_stats(&self, id: i64, steps: i64, files: &[String]) -> Result<Run> {
        self.conn.execute(
            "UPDATE runs SET steps = ?, files = ? WHERE id = ?",
            params![steps, serde_json::to_string(files)?, id],
        )?;
        self.run(id)
    }

    /// A running turn's latest steps.
    pub fn set_run_recent(&self, id: i64, recent: &[crate::model::Action]) -> Result<Run> {
        self.conn.execute("UPDATE runs SET recent = ? WHERE id = ?", params![serde_json::to_string(recent)?, id])?;
        self.run(id)
    }

    pub fn set_run_usage(&self, id: i64, tokens: Option<&Usage>, context: Option<&ContextUse>) -> Result<Run> {
        let tokens = tokens.map(serde_json::to_string).transpose()?;
        let context = context.map(serde_json::to_string).transpose()?;
        self.conn.execute("UPDATE runs SET tokens = ?, context = ? WHERE id = ?", params![tokens, context, id])?;
        self.run(id)
    }

    /// The tokens a member's turns used (since a time, e.g. the start of today); `None` when no
    /// turn of it reported any.
    pub fn member_tokens(&self, member_id: i64, since: Option<&str>) -> Result<Option<Usage>> {
        let row = self.conn.query_row(
            "SELECT COUNT(tokens), SUM(json_extract(tokens, '$.input')), SUM(json_extract(tokens, '$.cache_read')),
                    SUM(json_extract(tokens, '$.cache_write')), SUM(json_extract(tokens, '$.output'))
             FROM runs WHERE member_id = ?1 AND tokens IS NOT NULL AND (?2 IS NULL OR started_at >= ?2)",
            params![member_id, since],
            |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    Usage {
                        input: r.get::<_, Option<i64>>(1)?.unwrap_or(0),
                        cache_read: r.get::<_, Option<i64>>(2)?.unwrap_or(0),
                        cache_write: r.get::<_, Option<i64>>(3)?.unwrap_or(0),
                        output: r.get::<_, Option<i64>>(4)?.unwrap_or(0),
                    },
                ))
            },
        )?;
        Ok((row.0 > 0).then_some(row.1))
    }

    /// All the tokens a member's finished turns used, in one number; `None` when none reported any.
    pub fn member_tokens_done(&self, member_id: i64) -> Result<Option<i64>> {
        let row: (i64, Option<i64>) = self.conn.query_row(
            "SELECT COUNT(tokens), SUM(json_extract(tokens, '$.input') + json_extract(tokens, '$.cache_read')
                    + json_extract(tokens, '$.cache_write') + json_extract(tokens, '$.output'))
             FROM runs WHERE member_id = ?1 AND tokens IS NOT NULL AND ended_at IS NOT NULL",
            [member_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        Ok((row.0 > 0).then(|| row.1.unwrap_or(0)))
    }

    /// When the member's newest turn ended (started, while it runs); None when it had none.
    pub fn member_last_turn(&self, member_id: i64) -> Result<Option<String>> {
        Ok(self
            .conn
            .query_row(
                "SELECT COALESCE(ended_at, started_at) FROM runs WHERE member_id = ? ORDER BY started_at DESC LIMIT 1",
                [member_id],
                |r| r.get(0),
            )
            .optional()?)
    }

    pub fn run(&self, id: i64) -> Result<Run> {
        Ok(self.conn.query_row("SELECT * FROM runs WHERE id = ?", [id], run_row)?)
    }

    /// The newest runs before `before` (all when None), newest first.
    pub fn runs(&self, group_id: i64, member: Option<&str>, before: Option<i64>, limit: i64) -> Result<Vec<Run>> {
        let mut st = self.conn.prepare(
            "SELECT * FROM runs WHERE group_id = ? AND (? IS NULL OR member = ?) AND id < ? ORDER BY id DESC LIMIT ?",
        )?;
        let before = before.unwrap_or(i64::MAX);
        Ok(st.query_map(params![group_id, member, member, before, limit], run_row)?.collect::<rusqlite::Result<_>>()?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// What is saved outlives a daemon that dies at once, and is on the disk after [`to_disk`] (a
    /// power cut keeps no more than that), with the store open and in use.
    #[test]
    fn what_is_saved_is_there_after_a_crash() {
        let dir = tempfile::tempdir().unwrap();
        let file = |n: &str| dir.path().join(n);
        let s = Store::open(&file("a.db")).unwrap();
        let mode = |p: &str| s.conn.query_row(&format!("PRAGMA {p}"), [], |r| r.get::<_, i64>(0)).unwrap();
        assert_eq!((mode("synchronous"), mode("wal_autocheckpoint")), (1, 40_000));
        let g = s.create_group("demo", "/p").unwrap();
        let say = |t: &str| s.insert_message(g.id, "boss", t, &[], "chat", &MessageExtra::default()).unwrap();
        // the files as they are now: what a killed daemon leaves
        let left = |to: &str, all: bool| {
            std::fs::copy(file("a.db"), file(to)).unwrap();
            if all {
                std::fs::copy(file("a.db-wal"), file(&format!("{to}-wal"))).unwrap();
            }
            let b = Store::open(&file(to)).unwrap();
            b.messages(g.id, 0, None, 10).unwrap().into_iter().map(|m| m.text).collect::<Vec<_>>()
        };
        say("one");
        assert_eq!(left("killed.db", true), ["one"]);
        to_disk(&Connection::open(file("a.db")).unwrap()).unwrap();
        assert_eq!(left("disk.db", false), ["one"]);
        say("two");
        log_to_disk(&file("a.db-wal")).unwrap();
        assert_eq!(left("later.db", true), ["one", "two"]);
    }

    /// The light list leaves out only the bodies of done cards; the sums and searches every window
    /// repeats find their rows by an index.
    #[test]
    fn what_windows_ask_for_again_and_again_is_light() {
        const STORY: &str = "Outcome: It is told.\n- [x] the end";
        let (s, g, lead) = setup();
        migrate(&s.conn).unwrap();
        let open = s.create_card(g.id, "open", "the plan", None, "lead", None, &[]).unwrap();
        let done = s.create_card(g.id, "done", STORY, None, "lead", None, &[]).unwrap();
        s.conn.execute("UPDATE cards SET status = 'done' WHERE id = ?", [done.0.id]).unwrap();
        let light = s.cards_light(g.id).unwrap();
        assert_eq!(
            light.iter().map(|c| (&c.body[..], c.body_left_out)).collect::<Vec<_>>(),
            [("the plan", false), ("", true)]
        );
        assert_eq!((light[0].id, s.card(g.id, done.0.id).unwrap().body.as_str()), (open.0.id, STORY));
        assert_eq!((light[1].outcome.as_deref(), light[1].checkpoints.len()), (Some("It is told."), 1));
        assert!(light[1].checkpoints[0].at.is_some(), "written ticked");
        let whole = serde_json::to_value(s.cards(g.id).unwrap()).unwrap();
        assert!(whole[1]["body"] == STORY && whole[1].get("body_left_out").is_none(), "{whole}");

        let plan = |sql: &str| -> String {
            let mut st = s.conn.prepare(&format!("EXPLAIN QUERY PLAN {sql}")).unwrap();
            let rows = st.query_map([], |r| r.get::<_, String>(3)).unwrap();
            rows.map(Result::unwrap).collect::<Vec<_>>().join("; ")
        };
        let of = lead.id;
        for (sql, index) in [
            (
                format!(
                    "SELECT SUM(json_extract(tokens, '$.input')) FROM runs WHERE member_id = {of} AND tokens IS NOT NULL AND ended_at IS NOT NULL"
                ),
                "COVERING INDEX runs_member",
            ),
            (
                format!("SELECT card_id, tokens FROM runs WHERE group_id = {} AND card_id IS NOT NULL", g.id),
                "COVERING INDEX runs_card",
            ),
            (format!("SELECT * FROM messages WHERE group_id = {} AND kind = 'ask' ORDER BY id", g.id), "messages_ask"),
            (
                format!(
                    "SELECT * FROM messages WHERE group_id = {} AND sender = 'boss' ORDER BY id DESC LIMIT 1",
                    g.id
                ),
                "messages_boss",
            ),
        ] {
            assert!(plan(&sql).contains(index), "{sql}: {}", plan(&sql));
        }
    }

    #[test]
    fn groups_at_the_old_relay_default_move_to_the_new_one_once() {
        let s = Store::memory();
        let a = s.create_group("a", ".").unwrap();
        let b = s.create_group("b", ".").unwrap();
        // as a database from before: the old default, and one set by hand
        s.update_group(a.id, None, None, Some(30)).unwrap();
        s.update_group(b.id, None, None, Some(12)).unwrap();
        s.conn.execute_batch("PRAGMA user_version = 0;").unwrap();
        migrate(&s.conn).unwrap();
        assert_eq!(s.group(a.id).unwrap().chain_budget, CHAIN_BUDGET);
        assert_eq!(s.group(b.id).unwrap().chain_budget, 12);
        // once: a group the boss sets to 30 afterwards keeps it
        s.update_group(a.id, None, None, Some(30)).unwrap();
        migrate(&s.conn).unwrap();
        assert_eq!(s.group(a.id).unwrap().chain_budget, 30);
    }

    fn setup() -> (Store, Group, Member) {
        let s = Store::memory();
        let g = s.create_group("demo", "/tmp/demo").unwrap();
        let cfg = MemberConfig { engine: Some("claude".into()), ..Default::default() };
        let lead = s.create_member(g.id, "lead", true, &cfg).unwrap();
        (s, g, lead)
    }

    /// Unseen messages: the member's own are left out before the page is cut, and a page stays
    /// within its bytes (the newest message always comes).
    #[test]
    fn unseen_pages_skip_own_messages_and_stay_within_bytes() {
        let (s, g, _) = setup();
        let x = MessageExtra::default();
        let other = s.insert_message(g.id, "otto", "for you", &[], "chat", &x).unwrap();
        for i in 0..50 {
            s.insert_message(g.id, "kai", &format!("mine {i}"), &[], "chat", &x).unwrap();
        }
        let got = s.unseen(g.id, 0, "kai", 50, usize::MAX).unwrap();
        assert_eq!(got.iter().map(|m| m.id).collect::<Vec<_>>(), [other.id]);
        let big = "x".repeat(1000);
        let ids: Vec<i64> = (0..5).map(|_| s.insert_message(g.id, "otto", &big, &[], "chat", &x).unwrap().id).collect();
        let got = s.unseen(g.id, 0, "kai", 50, 2500).unwrap();
        assert_eq!(got.iter().map(|m| m.id).collect::<Vec<_>>(), ids[3..], "newest first, within the bytes");
        assert_eq!(s.unseen(g.id, 0, "kai", 50, 10).unwrap().len(), 1, "the newest even when larger");
    }

    #[test]
    fn upgrading_keeps_queued_relays_and_never_reuses_an_acknowledged_id() {
        let s = Store::memory();
        s.conn
            .execute_batch(
                "DROP TABLE relay_out;
            CREATE TABLE relay_out(id INTEGER PRIMARY KEY,device_id INTEGER,payload TEXT,created_at TEXT);
            INSERT INTO relay_out VALUES(27,4,'{}','test');",
            )
            .unwrap();
        migrate(&s.conn).unwrap();
        assert_eq!(s.relay_held(4).unwrap(), vec![(27, serde_json::json!({}))]);
        s.relay_delivered(4, 27).unwrap();
        let new = s.relay_hold(4, &serde_json::json!({})).unwrap();
        assert!(new > 27);
        s.relay_delivered(4, 27).unwrap();
        assert_eq!(s.relay_held(4).unwrap().len(), 1);
    }

    /// Threads are how every project works: a database from before them, or with some projects' still
    /// switched off, has them on after one copy of it; nothing else in it changes.
    #[test]
    fn every_project_gets_threads_once() {
        let dir = tempfile::tempdir().unwrap();
        let copies = |at: &Path| std::fs::read_dir(at.join("backups")).map_or(0, |d| d.count());
        // 0.1.79 knows no threads; 0.1.81 had a switch
        for (n, switch) in [false, true].into_iter().enumerate() {
            let home = dir.path().join(n.to_string());
            std::fs::create_dir_all(&home).unwrap();
            let path = home.join("quattro.db");
            let s = Store::open(&path).unwrap();
            let claude = MemberConfig { engine: Some("claude".into()), ..Default::default() };
            for name in ["one", "two", "three"] {
                let g = s.create_group(name, "/p").unwrap().id;
                let m = s.create_member(g, "lead", true, &claude).unwrap();
                s.set_session(m.id, Some(name)).unwrap();
                s.insert_message(g, "boss", "hi", &[], "chat", &Default::default()).unwrap();
            }
            s.conn.execute("UPDATE groups SET im_channel = 'wechat' WHERE id = 1", []).unwrap();
            let mut t = 0;
            if switch {
                t = s.begin_thread(1, "Footer", true, None).unwrap().id;
                s.conn.execute_batch("UPDATE groups SET threads = 0 WHERE id != 1").unwrap();
            } else {
                for c in ["project", "title", "titled", "threads", "closed_at", "result", "origin"] {
                    s.conn.execute_batch(&format!("ALTER TABLE groups DROP COLUMN {c}")).unwrap();
                }
                s.conn.execute_batch("ALTER TABLE members DROP COLUMN person").unwrap();
            }
            s.conn.execute_batch("PRAGMA user_version = 1").unwrap();
            let rest = |s: &Store| {
                let all = "SELECT group_concat(m.id || m.session_id || g.name || COALESCE(g.im_channel, '')) ||
                             (SELECT group_concat(id || text) FROM messages)
                           FROM members m JOIN groups g ON g.id = m.group_id WHERE g.id < 4";
                s.conn.query_row(all, [], |r| r.get::<_, String>(0)).unwrap()
            };
            let was = rest(&s);
            drop(s);
            assert_eq!(copies(&home), 0, "a new database needs no copy");

            for _ in 0..2 {
                let s = Store::open(&path).unwrap();
                assert_eq!(rest(&s), was);
                let on = "SELECT group_concat(threads) FROM groups WHERE project IS NULL";
                assert_eq!(s.conn.query_row(on, [], |r| r.get::<_, String>(0)).unwrap(), "1,1,1");
                assert!(s.projects().unwrap().iter().all(|g| g.threads && g.split == (switch && g.id == 1)));
                assert_eq!(s.threads(1).unwrap().iter().map(|g| g.id).collect::<Vec<_>>(), [t][..usize::from(switch)]);
                assert_eq!(copies(&home), 1);
            }
            let copy = std::fs::read_dir(home.join("backups")).unwrap().next().unwrap().unwrap().path();
            let copy = Connection::open(copy).unwrap();
            assert_eq!(copy.query_row("SELECT count(*) FROM messages", [], |r| r.get::<_, i64>(0)).unwrap(), 3);
            assert_eq!(copy.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0)).unwrap(), 1);

            let s = Store::open(&path).unwrap();
            let new = s.create_group("new", "/p").unwrap();
            assert!(new.threads && !new.split && s.begin_thread(new.id, "Footer", true, None).is_ok());
        }
    }

    /// From the version before a thread had a goal and an owner: a copy first, every row as it was, and
    /// the old threads stand as new ones do, the lead answering for them.
    #[test]
    fn a_database_from_before_tasks_keeps_everything() {
        let home = std::env::temp_dir().join(format!("quattro-before-tasks-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&home);
        std::fs::create_dir_all(&home).unwrap();
        let path = home.join("quattro.db");
        let tables = [
            ("groups", "id, name, cwd, project, title, threads"),
            ("members", "id, group_id, person, name, is_lead, status"),
            ("cards", "id, group_id, title, body, status, assignee, parent, flags"),
            ("messages", "id, group_id, sender, text, meta"),
            ("inbox", "member_id, message_id, run_id, acked"),
        ];
        let rows = |conn: &Connection| -> Vec<String> {
            let all = tables.iter().map(|(table, columns)| {
                let sql = format!(
                    "SELECT json_group_array(json_array({columns})) FROM (SELECT * FROM {table} ORDER BY 1, 2)"
                );
                conn.query_row(&sql, [], |r| r.get(0)).unwrap()
            });
            all.collect()
        };
        let (t, was) = {
            let s = Store::open(&path).unwrap();
            let g = s.create_group("demo", "/tmp/demo").unwrap();
            let cfg = MemberConfig { engine: Some("claude".into()), ..Default::default() };
            let lead = s.create_member(g.id, "lead", true, &cfg).unwrap();
            s.create_member(g.id, "kai", false, &cfg).unwrap();
            let t = s.begin_thread(g.id, "Footer", true, None).unwrap();
            s.sql(
                "INSERT INTO messages (group_id, sender, text, kind, created_at) VALUES (1, 'boss', 'hello', 'chat', '');
                 INSERT INTO cards (group_id, title, body, status, assignee, created_by, created_at, updated_at)
                 VALUES (1, 'One', 'Outcome: x' || char(10) || '- [x] y', 'doing', 'kai', 'lead', '', ''), (2, 'Two', '', 'done', NULL, 'lead', '', '');",
            );
            s.route(lead.id, 1).unwrap();
            for (table, column, _) in work::COLUMNS {
                s.sql(&format!("ALTER TABLE {table} DROP COLUMN {column}"));
            }
            s.sql("DROP TABLE thread_work; DROP TABLE thread_deps; PRAGMA user_version = 2;");
            (t, rows(&s.conn))
        };
        for _ in 0..2 {
            let s = Store::open(&path).unwrap();
            assert_eq!(rows(&s.conn), was);
            assert_eq!(s.members_to_wake().unwrap().len(), 1, "what waited still wakes");
            let t = s.group(t.id).unwrap();
            let w = s.work(&t).unwrap().unwrap();
            assert_eq!((w.owner.as_str(), w.steps), ("lead", crate::model::Steps { done: 1, total: 1 }));
            let one = &s.cards(1).unwrap()[0];
            assert_eq!((one.outcome.as_deref(), &one.result), (Some("x"), &None));
            assert!(one.checkpoints[0].done && one.checkpoints[0].at.is_none(), "nobody knows when");
        }
        let copies: Vec<_> = std::fs::read_dir(home.join("backups")).unwrap().flatten().collect();
        assert_eq!(copies.len(), 1);
        let copy = Connection::open(copies[0].path()).unwrap();
        assert_eq!(rows(&copy), was);
        drop(copy);
        let _ = std::fs::remove_dir_all(&home);
    }

    /// Version 4: a project that had Headquarters off gets it. All it holds stays, nobody is woken, a
    /// lead within a turn stays in it, and the next start changes nothing more.
    #[test]
    fn every_project_gets_headquarters_and_keeps_what_it_has() {
        let home = tempfile::tempdir().unwrap();
        let path = home.path().join("quattro.db");
        let copies = || std::fs::read_dir(home.path().join("backups")).map_or(0, |d| d.count());
        let rows = |s: &Store| -> Vec<String> {
            let of = |table: &str, columns: &str| {
                let sql = format!(
                    "SELECT json_group_array(json_array({columns})) FROM (SELECT * FROM {table} ORDER BY 1, 2)"
                );
                s.conn.query_row(&sql, [], |r| r.get(0)).unwrap()
            };
            vec![
                of("groups", "id, name, cwd, project, title, closed_at"),
                of("members", "id, group_id, person, name, is_lead, session_id, status, activity, cursor"),
                of("cards", "id, group_id, title, body, status, assignee, parent, flags, updated_at"),
                of("messages", "id, group_id, sender, text, kind, meta"),
                of("inbox", "member_id, message_id, run_id, acked, not_before"),
                of("runs", "id, group_id, member_id, status, ended_at"),
                of("front_desk", "member, asked, times"),
            ]
        };
        let (off, on, t, was) = {
            let s = Store::open(&path).unwrap();
            let cfg = MemberConfig { engine: Some("claude".into()), ..Default::default() };
            let (off, on) = (s.create_group("off", "/p").unwrap(), s.create_group("on", "/q").unwrap());
            assert!(off.thread_tasks && on.thread_tasks, "new projects begin that way");
            let lead = s.create_member(off.id, "lead", true, &cfg).unwrap();
            s.create_member(off.id, "kai", false, &cfg).unwrap();
            let t = s.begin_thread(off.id, "Footer", true, None).unwrap();
            s.sql(
                "INSERT INTO messages (group_id, sender, text, kind, created_at) VALUES (1, 'boss', 'hello', 'chat', '');
                 INSERT INTO cards (group_id, title, body, status, assignee, created_by, created_at, updated_at)
                 VALUES (1, 'One', 'b', 'doing', 'kai', 'lead', '', '');",
            );
            // a thread with a goal from an earlier try, long at rest
            s.sql(&format!(
                "INSERT INTO messages (group_id, sender, text, kind, created_at) VALUES ({}, 'boss', 'go', 'chat', '')",
                t.id
            ));
            s.set_goal(t.id, "It is right.").unwrap();
            s.sql("UPDATE thread_work SET state = 'idle', since = '2026-01-01T00:00:00Z'");
            // the lead is within a turn, in a long conversation
            s.set_session(lead.id, Some("long")).unwrap();
            s.set_status(lead.id, "working", "").unwrap();
            s.sql(&format!("UPDATE groups SET thread_tasks = 0 WHERE id = {}; PRAGMA user_version = 3;", off.id));
            assert!(!s.group(t.id).unwrap().thread_tasks);
            (off.id, on.id, t.id, rows(&s))
        };
        for _ in 0..2 {
            let s = Store::open(&path).unwrap();
            assert!([off, on, t].iter().all(|id| s.group(*id).unwrap().thread_tasks));
            assert_eq!(rows(&s), was);
            assert!(s.members_to_wake().unwrap().is_empty());
            assert!(s.at_rest(chrono::Utc::now()).unwrap().is_empty());
            assert_eq!(copies(), 1, "a copy from before, once");
        }

        // where every project worked that way there is nothing to copy
        Store::open(&path).unwrap().sql("PRAGMA user_version = 3;");
        Store::open(&path).unwrap();
        assert_eq!(copies(), 1);
    }

    #[test]
    fn an_older_database_gets_the_design_fields() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(SCHEMA).unwrap();
        conn.execute_batch(
            "ALTER TABLE messages DROP COLUMN run_id; ALTER TABLE messages DROP COLUMN ask;
             ALTER TABLE messages DROP COLUMN answer; ALTER TABLE runs DROP COLUMN card_id;
             ALTER TABLE runs DROP COLUMN recent; ALTER TABLE members DROP COLUMN action;
             ALTER TABLE members DROP COLUMN title; ALTER TABLE members DROP COLUMN figure; DROP TABLE renames;",
        )
        .unwrap();
        conn.execute("INSERT INTO groups (name, cwd, created_at) VALUES ('g', '/tmp', '')", []).unwrap();
        conn.execute("INSERT INTO messages (group_id, sender, text, created_at) VALUES (1, 'boss', 'hi', '')", [])
            .unwrap();
        migrate(&conn).unwrap();
        let s = Store { conn };
        let m = s.message(1, 1).unwrap();
        assert_eq!((m.text.as_str(), m.run_id, m.ask, m.answer), ("hi", None, None, None));
        let cfg = MemberConfig { engine: Some("claude".into()), ..Default::default() };
        let kai = s.create_member(1, "kai", false, &cfg).unwrap();
        assert_eq!((kai.action.is_none(), kai.title.as_str()), (true, ""));
        let run = s.create_run(&kai, "").unwrap();
        assert_eq!((run.card_id, run.recent.len()), (None, 0));
        let steps = [crate::model::Action::new("run", "cargo test")];
        assert_eq!(s.set_run_recent(run.id, &steps).unwrap().recent, steps);
        let act = crate::model::Action::new("edit", "src/a.rs");
        let on = s.set_activity(kai.id, "Edit: src/a.rs", Some(&act)).unwrap().action.unwrap();
        assert!(on.same(&act) && on.since.is_some());
        // reported again it began when it began; another step begins now
        s.sql("UPDATE members SET action = json_set(action, '$.since', '2026-01-01T00:00:00Z')");
        let again = s.set_activity(kai.id, "Edit: src/a.rs", Some(&act)).unwrap().action.unwrap();
        assert_eq!(again.since.as_deref(), Some("2026-01-01T00:00:00Z"));
        let next = crate::model::Action::new("run", "cargo test");
        let next = s.set_activity(kai.id, "Bash: cargo test", Some(&next)).unwrap().action.unwrap();
        assert_ne!(next.since, again.since);
        assert_eq!(s.set_status(kai.id, "idle", "").unwrap().action, None, "a new status clears it");
    }

    #[test]
    fn interrupted_column_upgrades_recover_and_are_atomic() {
        // Each partial state leaves the first column of a multi-column upgrade batch in place
        // while dropping the rest, as an interrupted upgrade from today's code could leave behind.
        type UpgradeCase<'a> = (&'a str, &'a str, &'a [(&'a str, &'a str)]);
        let cases: &[UpgradeCase<'_>] = &[
            (
                "reply_to without attachments",
                "ALTER TABLE messages DROP COLUMN attachments;",
                &[("messages", "reply_to"), ("messages", "attachments")],
            ),
            (
                "removed_at without removed_by",
                "ALTER TABLE members DROP COLUMN removed_by;",
                &[("members", "removed_at"), ("members", "removed_by")],
            ),
            ("steps without files", "ALTER TABLE runs DROP COLUMN files;", &[("runs", "steps"), ("runs", "files")]),
            (
                "tokens without context",
                "ALTER TABLE runs DROP COLUMN context;",
                &[("runs", "tokens"), ("runs", "context")],
            ),
            (
                "run_id without the rest of its batch",
                "ALTER TABLE messages DROP COLUMN ask;
                 ALTER TABLE messages DROP COLUMN answer;
                 ALTER TABLE runs DROP COLUMN card_id;
                 ALTER TABLE runs DROP COLUMN recent;
                 ALTER TABLE members DROP COLUMN action;",
                &[
                    ("messages", "run_id"),
                    ("messages", "ask"),
                    ("messages", "answer"),
                    ("runs", "card_id"),
                    ("runs", "recent"),
                    ("members", "action"),
                ],
            ),
        ];
        let dir = tempfile::tempdir().unwrap();
        for (idx, &(label, drop_sql, expected)) in cases.iter().enumerate() {
            let path = dir.path().join(format!("partial-{idx}.db"));
            {
                let conn = Connection::open(&path).unwrap();
                conn.execute_batch(SCHEMA).unwrap();
                conn.execute_batch(drop_sql).unwrap();
            }
            let s = Store::open(&path).unwrap_or_else(|e| panic!("{label}: Store::open failed: {e:#}"));
            for &(table, col) in expected {
                assert!(has_column(&s.conn, table, col).unwrap(), "{label}: missing {table}.{col}");
            }
        }

        // A failing multi-column batch rolls back its earlier ALTERs instead of leaving partial columns.
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(SCHEMA).unwrap();
        conn.execute_batch("ALTER TABLE runs DROP COLUMN tokens; ALTER TABLE runs DROP COLUMN context;").unwrap();
        let err = add_columns(&conn, &[("runs", "tokens", "TEXT"), ("no_such_table", "context", "TEXT")]);
        assert!(err.is_err());
        assert!(!has_column(&conn, "runs", "tokens").unwrap(), "failed batch must roll back earlier ALTER");
    }

    #[test]
    fn legacy_lead_roles_are_cleared_and_custom_ones_kept() {
        let (s, g, lead) = setup();
        let cfg = MemberConfig { engine: Some("codex".into()), ..Default::default() };
        let dev = s.create_member(g.id, "dev", false, &cfg).unwrap();
        s.conn.execute("UPDATE members SET role = '负责人' WHERE id IN (?, ?)", [lead.id, dev.id]).unwrap();
        migrate(&s.conn).unwrap();
        assert_eq!(s.member_by_name(g.id, "lead").unwrap().role, "");
        assert_eq!(s.member_by_name(g.id, "dev").unwrap().role, "负责人", "only a lead's default is cleared");
    }

    #[test]
    fn a_cards_messages_are_found_past_any_page() {
        let (s, g, _) = setup();
        let say = |t: &str| s.insert_message(g.id, "boss", t, &[], "chat", &MessageExtra::default()).unwrap().id;
        let first = say("start #card-7 please");
        for _ in 0..5 {
            say("unrelated");
        }
        let short = say("#7 is done");
        say("#card-8 is next");
        let found: Vec<i64> = s.messages_naming(g.id, 7, None, 10).unwrap().iter().map(|m| m.id).collect();
        assert_eq!(found, [first, short]);
        let older: Vec<i64> = s.messages_naming(g.id, 7, Some(short), 10).unwrap().iter().map(|m| m.id).collect();
        assert_eq!(older, [first], "pages back from `before`");
    }

    #[test]
    fn a_search_finds_chat_messages_across_the_history() {
        let (s, g, _) = setup();
        let say =
            |t: &str, kind: &str| s.insert_message(g.id, "boss", t, &[], kind, &MessageExtra::default()).unwrap().id;
        let old = say("修复 Virtual List 的跳转", "chat");
        for _ in 0..5 {
            say("unrelated", "chat");
        }
        say("virtual list moved", "system");
        let new = say("the VIRTUAL list again", "chat");
        let found = |w: &str, before| -> Vec<i64> {
            s.messages_matching(g.id, Some(w), None, before, 10).unwrap().iter().map(|m| m.id).collect()
        };
        assert_eq!(found("virtual list", None), [old, new], "any case, app events left out");
        assert_eq!(found("跳转", None), [old]);
        assert_eq!(found("virtual list", Some(new)), [old], "pages back from `before`");
        assert_eq!(found("boss", None).len(), 7, "by sender too");
        assert!(found("100%_", None).is_empty(), "the words are plain text, not a pattern");
    }

    #[test]
    fn a_search_can_keep_to_one_sender() {
        let (s, g, _) = setup();
        let say = |from: &str, t: &str, kind: &str| {
            s.insert_message(g.id, from, t, &[], kind, &MessageExtra::default()).unwrap().id
        };
        let a1 = say("kai", "fixed the park timer", "chat");
        let b1 = say("kaiser", "fixed the build", "chat");
        let c1 = say("boss", "kai fixed it?", "chat");
        say("kai", "fixed: a system note", "system");
        let a2 = say("kai", "next: the search", "chat");
        let a3 = say("kai", "fixed the search", "chat");
        let found = |w: Option<&str>, from: Option<&str>, before| -> Vec<i64> {
            s.messages_matching(g.id, w, from, before, 10).unwrap().iter().map(|m| m.id).collect()
        };
        assert_eq!(found(Some("fixed"), Some("kai"), None), [a1, a3], "words and sender both hold");
        assert_eq!(found(Some("fixed"), None, None), [a1, b1, c1, a3], "without a sender, anyone's");
        assert_eq!(found(None, Some("kai"), None), [a1, a2, a3], "the exact name only, chat only");
        assert_eq!(found(None, Some("kai"), Some(a3)), [a1, a2], "pages back from `before`");
        assert_eq!(s.messages_matching(g.id, None, Some("kai"), None, 2).unwrap().len(), 2, "the newest `limit`");
        assert_eq!(found(None, Some("kai"), Some(a2)), [a1]);
        assert!(found(None, Some("nobody"), None).is_empty(), "an unknown sender finds nothing");
    }

    #[test]
    fn tokens_add_up_per_member_and_day() {
        let (s, _g, m) = setup();
        assert_eq!(s.member_tokens(m.id, None).unwrap(), None, "no run reported any");
        let used = Usage { input: 10, cache_read: 100, cache_write: 5, output: 20 };
        let r1 = s.create_run(&m, "").unwrap();
        let ctx = ContextUse { used: 115, size: Some(1000) };
        let r1 = s.set_run_usage(r1.id, Some(&used), Some(&ctx)).unwrap();
        assert_eq!((r1.tokens, r1.context), (Some(used), Some(ctx)));
        s.create_run(&m, "").unwrap(); // an engine that reports nothing
        let r3 = s.create_run(&m, "").unwrap();
        s.set_run_usage(r3.id, Some(&used), None).unwrap();
        s.conn.execute("UPDATE runs SET started_at = '2026-01-01T10:00:00.000+08:00' WHERE id = ?", [r3.id]).unwrap();
        let total = s.member_tokens(m.id, None).unwrap().unwrap();
        assert_eq!(total.total(), 270);
        let today = chrono::Local::now().format("%Y-%m-%dT00:00:00").to_string();
        assert_eq!(s.member_tokens(m.id, Some(&today)).unwrap(), Some(used));
    }

    #[test]
    fn finished_turns_add_up_to_one_number() {
        let (s, _g, m) = setup();
        assert_eq!(s.member_tokens_done(m.id).unwrap(), None, "no run reported any");
        assert_eq!(s.member_last_turn(m.id).unwrap(), None);
        let used = Usage { input: 10, cache_read: 100, cache_write: 5, output: 20 };
        let done = s.create_run(&m, "").unwrap();
        s.set_run_usage(done.id, Some(&used), None).unwrap();
        s.conn
            .execute(
                "UPDATE runs SET started_at = '2026-01-01T10:00:00.000+08:00', ended_at = '2026-01-01T10:05:00.000+08:00'
                 WHERE id = ?",
                [done.id],
            )
            .unwrap();
        assert_eq!(s.member_last_turn(m.id).unwrap().as_deref(), Some("2026-01-01T10:05:00.000+08:00"));
        let running = s.create_run(&m, "").unwrap();
        s.set_run_usage(running.id, Some(&used), None).unwrap();
        assert_eq!(s.member_tokens_done(m.id).unwrap(), Some(135), "the running turn is the app's to add");
        assert_eq!(s.member_last_turn(m.id).unwrap(), Some(running.started_at.clone()), "at work now");
        assert_eq!(s.office(m.group_id).unwrap()[0].last_turn_at, Some(running.started_at));
    }

    #[test]
    fn a_reload_is_taken_by_the_next_turn_only() {
        let (s, _, lead) = setup();
        assert!(!s.take_reload(lead.id).unwrap());
        s.request_reload(lead.id, true).unwrap();
        s.request_reload(lead.id, false).unwrap();
        assert!(s.take_reload_wake(lead.id).unwrap(), "asked for itself: woken");
        assert!(!s.take_reload_wake(lead.id).unwrap(), "woken once");
        assert!(s.take_reload(lead.id).unwrap(), "the next turn reloads");
        assert!(!s.take_reload(lead.id).unwrap(), "once");
        s.request_reload(lead.id, false).unwrap();
        assert!(!s.take_reload_wake(lead.id).unwrap(), "reloaded by someone else: not woken");
    }

    #[test]
    fn claims_survive_failed_runs() {
        let (s, g, lead) = setup();
        let msg = s.insert_message(g.id, "boss", "hi", &[], "chat", &MessageExtra::default()).unwrap();
        s.route(lead.id, msg.id).unwrap();
        assert_eq!(s.members_to_wake().unwrap().len(), 1);

        let run = s.create_run(&lead, "").unwrap();
        s.claim(lead.id, run.id).unwrap();
        assert!(s.members_to_wake().unwrap().is_empty());

        s.release_run(run.id).unwrap();
        assert_eq!(s.pending(lead.id).unwrap().len(), 1);

        let run = s.create_run(&lead, "").unwrap();
        s.claim(lead.id, run.id).unwrap();
        s.ack_run(run.id).unwrap();
        assert!(s.pending(lead.id).unwrap().is_empty());
    }

    /// A good end settles what the turn began with and what its engine took on the way, no more.
    #[test]
    fn what_the_engine_never_took_is_pending_after_a_good_end() {
        let (s, g, lead) = setup();
        let say = || {
            let msg = s.insert_message(g.id, "boss", "hi", &[], "chat", &MessageExtra::default()).unwrap();
            s.route(lead.id, msg.id).unwrap();
            msg.id
        };
        let pending = || s.pending(lead.id).unwrap().iter().map(|m| m.id).collect::<Vec<_>>();
        say();
        let run = s.create_run(&lead, "").unwrap();
        s.claim(lead.id, run.id).unwrap();
        let [taken, lost, read] = [say(), say(), say()];
        s.claim_ids(lead.id, run.id, &[taken, lost]).unwrap();
        assert_eq!(pending(), [read]);
        s.taken(run.id, &[taken]).unwrap();
        s.ack_run(run.id).unwrap();
        assert_eq!(pending(), [lost, read]);

        // the next turn begins with one; the other comes on the way, and the member reads it itself
        let run = s.create_run(&lead, "").unwrap();
        s.claim(lead.id, run.id).unwrap();
        let late = say();
        s.claim_ids(lead.id, run.id, &[late]).unwrap();
        s.read_upto(lead.id, late).unwrap();
        s.ack_run(run.id).unwrap();
        assert!(pending().is_empty());
    }

    #[test]
    fn handed_over_runs_survive_the_restart_and_are_taken_once() {
        let (s, g, lead) = setup();
        let cfg = MemberConfig { engine: Some("agy".into()), ..Default::default() };
        let kai = s.create_member(g.id, "kai", false, &cfg).unwrap();
        let mut runs = vec![];
        for m in [&lead, &kai] {
            let msg = s.insert_message(g.id, "boss", "go", &[], "chat", &MessageExtra::default()).unwrap();
            s.route(m.id, msg.id).unwrap();
            let run = s.create_run(m, "").unwrap();
            s.claim(m.id, run.id).unwrap();
            s.set_status(m.id, "working", "").unwrap();
            runs.push(run);
        }
        // the old daemon left the lead's turn to its successor; kai's was cut off
        s.set_handoff(runs[0].id, &serde_json::json!({ "engine": { "session": "abc" }, "read_upto": 0 })).unwrap();

        s.recover_interrupted().unwrap();
        assert_eq!(s.run(runs[0].id).unwrap().status, "running");
        assert_eq!(s.member(lead.id).unwrap().status, "working");
        assert!(s.pending(lead.id).unwrap().is_empty(), "the lead's message stays with its run: no second wake");
        assert_eq!(s.run(runs[1].id).unwrap().status, "stopped");
        assert_eq!(s.member(kai.id).unwrap().status, "idle");
        assert_eq!(s.pending(kai.id).unwrap().len(), 2);
        assert_eq!(s.members_to_wake().unwrap()[0].id, kai.id);

        let taken = s.take_handoffs().unwrap();
        assert_eq!(taken.len(), 1);
        assert_eq!(taken[0].0.id, runs[0].id);
        assert_eq!(taken[0].1["engine"]["session"], "abc");
        assert!(s.take_handoffs().unwrap().is_empty(), "taken once");

        // a later crash: the run (no longer handed over) is interrupted like any other
        s.recover_interrupted().unwrap();
        assert_eq!(s.run(runs[0].id).unwrap().status, "stopped");
        assert_eq!(s.pending(lead.id).unwrap().len(), 2);
    }

    #[test]
    fn a_finished_run_is_not_handed_over() {
        let (s, _, lead) = setup();
        let run = s.create_run(&lead, "").unwrap();
        s.finish_run(run.id, "ok", None).unwrap();
        s.set_handoff(run.id, &serde_json::json!({})).unwrap();
        assert!(s.take_handoffs().unwrap().is_empty());
    }

    #[test]
    fn rail_unread_matches_the_filtered_message_page() {
        let (s, g, _) = setup();
        let mut marker = 0;
        for sender in ["lead", "boss", "lead", "other", "boss", "lead"] {
            let msg = s.insert_message(g.id, sender, "hello", &[], "chat", &Default::default()).unwrap();
            if marker == 0 {
                marker = msg.id;
            }
        }
        for seen in [0, marker, marker + 3, i64::MAX] {
            for limit in [1, 3, 8] {
                let recent = s.unread_ids(g.id, limit).unwrap();
                let page = s.messages(g.id, seen, None, limit).unwrap();
                assert_eq!(
                    recent.iter().filter(|&&id| id > seen).count(),
                    page.iter().filter(|m| m.sender != "boss").count()
                );
            }
        }
    }

    #[test]
    fn only_asks_wait_on_the_boss_until_answered() {
        let (s, g, _) = setup();
        let boss = vec!["boss".to_string()];
        let none = MessageExtra::default();
        // a plain @boss is a mention, not a decision
        s.insert_message(g.id, "lead", "@boss done", &boss, "chat", &none).unwrap();
        assert_eq!(s.boss_waiting(g.id).unwrap(), 0);
        let a = s.insert_message(g.id, "lead", "A or B?", &boss, "ask", &none).unwrap();
        let b = s.insert_message(g.id, "lead", "ship now?", &boss, "ask", &none).unwrap();
        assert_eq!(s.boss_waiting(g.id).unwrap(), 2);
        // replying to one answers only that one
        s.insert_message(g.id, "boss", "A", &[], "chat", &MessageExtra { reply_to: Some(a.id), ..Default::default() })
            .unwrap();
        assert_eq!(s.boss_waiting(g.id).unwrap(), 1);
        // a boss message to someone else does not answer the lead's question
        s.insert_message(g.id, "boss", "@fe tweak it", &["fe".to_string()], "chat", &none).unwrap();
        assert_eq!(s.boss_waiting(g.id).unwrap(), 1);
        // a plain boss message (it goes to the lead) answers whatever is still open
        s.insert_message(g.id, "boss", "yes", &[], "chat", &none).unwrap();
        assert_eq!(s.boss_waiting(g.id).unwrap(), 0);
        assert!(s.last_boss_mention(g.id).unwrap() >= b.id);
        // with two open, a plain message answers the latest; the older one waits for a reply to it
        let c = s.insert_message(g.id, "lead", "name it?", &boss, "ask", &none).unwrap();
        s.insert_message(g.id, "lead", "port?", &boss, "ask", &none).unwrap();
        s.insert_message(g.id, "boss", "8080", &[], "chat", &none).unwrap();
        let open = s.open_asks(g.id).unwrap();
        assert_eq!(open.iter().map(|m| m.id).collect::<Vec<_>>(), [c.id]);
    }

    #[test]
    fn failed_handoff_rolls_back_the_card_and_message() {
        let (s, g, _) = setup();
        s.conn
            .execute_batch("CREATE TRIGGER fail_route BEFORE INSERT ON inbox BEGIN SELECT RAISE(ABORT, 'test'); END;")
            .unwrap();
        assert!(s.create_card(g.id, "t", "", Some("lead"), "boss", None, &[]).is_err());
        assert!(s.cards(g.id).unwrap().is_empty());
        assert_eq!(s.max_message_id(g.id).unwrap(), 0);
    }

    #[test]
    fn card_patch() {
        let (s, g, _) = setup();
        let (c, _) = s.create_card(g.id, "t", "", Some("lead"), "lead", None, &[]).unwrap();
        let c = s
            .update_card(
                g.id,
                c.id,
                &CardPatch { status: Some("doing".into()), assignee: Some("".into()), ..Default::default() },
            )
            .unwrap();
        assert_eq!(c.status, "doing");
        assert_eq!(c.assignee, None);
        assert!(s.update_card(g.id, c.id, &CardPatch { status: Some("nope".into()), ..Default::default() }).is_err());
        assert!(s.update_card(g.id, c.id, &CardPatch { status: Some("review".into()), ..Default::default() }).is_err());
        let c = s
            .update_card(
                g.id,
                c.id,
                &CardPatch { flags: Some(vec!["needs".into(), "blocked".into()]), ..Default::default() },
            )
            .unwrap();
        assert_eq!(c.flags, ["needs", "blocked"]);
        assert!(
            s.update_card(g.id, c.id, &CardPatch { flags: Some(vec!["late".into()]), ..Default::default() }).is_err()
        );
        let c = s.update_card(g.id, c.id, &CardPatch { status: Some("done".into()), ..Default::default() }).unwrap();
        assert!(c.flags.is_empty());
    }

    fn code(e: anyhow::Error) -> Option<&'static str> {
        e.downcast_ref::<crate::coded::Coded>().map(|c| c.code)
    }

    fn mv(s: &Store, g: &Group, id: i64, status: &str) -> Result<Card> {
        s.update_card(g.id, id, &CardPatch { status: Some(status.into()), ..Default::default() })
    }

    #[test]
    fn a_parent_follows_its_subtasks() {
        let (s, g, _) = setup();
        let (p, _) = s.create_card(g.id, "goal", "", None, "lead", None, &[]).unwrap();
        let (a, _) = s.create_card(g.id, "a", "", None, "lead", Some(p.id), &[]).unwrap();
        let (b, _) = s.create_card(g.id, "b", "", None, "lead", Some(p.id), &[]).unwrap();
        let card = |id| s.card(g.id, id).unwrap();
        assert_eq!(card(p.id).children, [a.id, b.id]);
        assert_eq!(card(a.id).parent, Some(p.id));
        assert_eq!(card(p.id).status, "todo");
        mv(&s, &g, a.id, "doing").unwrap();
        assert_eq!(card(p.id).status, "doing");
        mv(&s, &g, a.id, "done").unwrap();
        assert_eq!(card(p.id).status, "doing", "one of two done: started");
        mv(&s, &g, b.id, "done").unwrap();
        assert_eq!(card(p.id).status, "done");
        mv(&s, &g, b.id, "doing").unwrap();
        assert_eq!(card(p.id).status, "doing", "a subtask reopened reopens its parent");
        // never by hand
        assert_eq!(code(mv(&s, &g, p.id, "done").unwrap_err()), Some("card_parent_derived"));
        // a subtask taken out: the parent follows the ones left
        let none = CardPatch { parent: Some(0), ..Default::default() };
        assert_eq!(s.update_card(g.id, b.id, &none).unwrap().parent, None);
        assert_eq!(card(p.id).status, "done");
        assert_eq!(derived_status(["todo", "todo"]), "todo");
    }

    #[test]
    fn subtasks_go_one_level_deep() {
        let (s, g, _) = setup();
        let (p, _) = s.create_card(g.id, "goal", "", None, "lead", None, &[]).unwrap();
        let (a, _) = s.create_card(g.id, "a", "", None, "lead", Some(p.id), &[]).unwrap();
        assert!(s.create_card(g.id, "a1", "", None, "lead", Some(a.id), &[]).is_err());
        let (other, _) = s.create_card(g.id, "other", "", None, "lead", None, &[]).unwrap();
        let under = CardPatch { parent: Some(other.id), ..Default::default() };
        assert!(s.update_card(g.id, p.id, &under).is_err(), "a parent cannot become a subtask");
        assert!(s.create_card(g.id, "x", "", None, "lead", Some(999), &[]).is_err());
        assert_eq!(s.cards(g.id).unwrap().len(), 3, "a refused card is not half made");
    }

    #[test]
    fn dependencies_cannot_loop() {
        let (s, g, _) = setup();
        let (a, _) = s.create_card(g.id, "a", "", None, "lead", None, &[]).unwrap();
        let (b, _) = s.create_card(g.id, "b", "", None, "lead", None, &[a.id]).unwrap();
        let (c, _) = s.create_card(g.id, "c", "", None, "lead", None, &[b.id]).unwrap();
        let link =
            |id: i64, to: i64| s.update_card(g.id, id, &CardPatch { link: Some(vec![to]), ..Default::default() });
        assert!(link(a.id, c.id).is_err(), "a → c → b → a");
        assert!(link(a.id, a.id).is_err());
        assert!(link(c.id, a.id).is_ok(), "no loop: c waits on a twice over");
        assert_eq!(s.card(g.id, c.id).unwrap().after, [a.id, b.id]);
        assert_eq!(s.card(g.id, a.id).unwrap().unblocks, [b.id, c.id]);
        // a subtask waiting on its own parent would wait forever
        let (p, _) = s.create_card(g.id, "goal", "", None, "lead", None, &[]).unwrap();
        let (k, _) = s.create_card(g.id, "k", "", None, "lead", Some(p.id), &[]).unwrap();
        assert!(link(k.id, p.id).is_err());
        let unlink = CardPatch { unlink: Some(vec![a.id]), ..Default::default() };
        assert_eq!(s.update_card(g.id, c.id, &unlink).unwrap().after, [b.id]);
    }

    #[test]
    fn a_waiting_card_can_start_and_says_what_is_not_finished() {
        let (s, g, _) = setup();
        let (a, _) = s.create_card(g.id, "a", "", None, "lead", None, &[]).unwrap();
        let (b, _) = s.create_card(g.id, "b", "", None, "lead", None, &[a.id]).unwrap();
        assert_eq!(s.card(g.id, b.id).unwrap().waiting_on, [a.id]);
        let b = mv(&s, &g, b.id, "doing").unwrap();
        assert_eq!((b.status.as_str(), &b.waiting_on[..]), ("doing", &[a.id][..]));
        let lines = crate::prompts::not_finished(&b, &s.cards(g.id).unwrap());
        assert_eq!(lines.len(), 1);
        let start = format!("not finished yet: #card-{} [todo] a (unassigned) · since ", a.id);
        assert!(lines[0].starts_with(&start), "{lines:?}");
        // only a new stage or another assignee counts for `since`
        s.conn.execute("UPDATE cards SET since = 'then'", []).unwrap();
        let renamed = CardPatch { title: Some("a2".into()), status: Some("todo".into()), ..Default::default() };
        assert_eq!(s.update_card(g.id, a.id, &renamed).unwrap().since.as_deref(), Some("then"));
        assert_ne!(mv(&s, &g, a.id, "done").unwrap().since.as_deref(), Some("then"));
        assert!(s.card(g.id, b.id).unwrap().waiting_on.is_empty());
    }

    #[test]
    fn a_dismissed_member_comes_back_as_it_was() {
        let (s, g, lead) = setup();
        let cfg = MemberConfig {
            engine: Some("codex".into()),
            model: Some("gpt-x".into()),
            effort: Some("high".into()),
            title: Some("Backend".into()),
            figure: Some("mei".into()),
            role: Some("daemon".into()),
            instructions: Some("be brief".into()),
        };
        let kai = s.create_member(g.id, "kai", false, &cfg).unwrap();
        s.set_session(kai.id, Some("thread-1")).unwrap();
        let run = s.create_run(&kai, "").unwrap();
        s.remove_member(kai.id, "lead").unwrap();
        assert!(s.member_by_name(g.id, "kai").is_err());

        let former = s.former_members(g.id).unwrap();
        assert_eq!(former.len(), 1);
        assert_eq!(former[0].member.id, kai.id);
        assert_eq!(former[0].removed_by.as_deref(), Some("lead"));
        assert!(former[0].removed_at.is_some());
        assert_eq!(former[0].last_run_at.as_deref(), Some(run.started_at.as_str()));

        let msg = s.insert_message(g.id, "boss", "meanwhile", &[], "chat", &MessageExtra::default()).unwrap();
        let back = s.restore_member(g.id, kai.id).unwrap();
        assert_eq!(back.id, kai.id);
        assert_eq!(back.session_id.as_deref(), Some("thread-1"), "same conversation");
        assert_eq!(
            (back.engine.as_str(), back.model.as_deref(), back.effort.as_deref()),
            ("codex", Some("gpt-x"), Some("high"))
        );
        assert_eq!((back.role.as_str(), back.instructions.as_str()), ("daemon", "be brief"));
        assert_eq!((back.title.as_str(), back.figure.as_str()), ("Backend", "mei"));
        assert_eq!(back.status, "idle");
        assert_eq!(back.cursor, msg.id, "it starts from now, not with a backlog");
        assert!(s.former_members(g.id).unwrap().is_empty());
        assert!(s.restore_member(g.id, lead.id).is_err(), "only former members");
    }

    #[test]
    fn a_name_in_use_cannot_come_back() {
        let (s, g, _) = setup();
        let cfg = MemberConfig { engine: Some("claude".into()), ..Default::default() };
        let old = s.create_member(g.id, "kai", false, &cfg).unwrap();
        s.remove_member(old.id, "boss").unwrap();
        let new = s.create_member(g.id, "kai", false, &cfg).unwrap();
        let e = s.restore_member(g.id, old.id).unwrap_err();
        assert_eq!(e.downcast_ref::<crate::coded::Coded>().map(|c| c.code), Some("member_name_taken"));
        // once the name is free again, the older kai can come back; both are listed meanwhile
        s.remove_member(new.id, "boss").unwrap();
        let former = s.former_members(g.id).unwrap();
        assert_eq!(former.iter().map(|f| f.member.id).collect::<Vec<_>>(), [new.id, old.id], "latest first");
        assert_eq!(s.restore_member(g.id, old.id).unwrap().id, old.id);
    }
}
