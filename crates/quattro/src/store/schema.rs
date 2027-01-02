//! Opening the database, preserving a copy before upgrades and applying the schema.

use std::path::Path;

use anyhow::{Context, Result};
use rusqlite::Connection;

use super::{CHAIN_BUDGET, Store, figures};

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
    -- what it waits on while idle (work/waiting.rs, JSON)
    waiting TEXT,
    -- what it is doing now (JSON model::Action), next to `activity`'s line
    action TEXT,
    -- its connection failed: the next try (store/retry.rs, JSON)
    retry TEXT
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
    -- the engine reports them; NULL when it reported none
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
-- succeeds (cmd: JSON list, run in cwd every `every` seconds). A repeating timer advances when fired.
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

/// (`thread_work.nudged`: the last message when the owner was told that the thread stands still;
/// `thread_work.reached`: the result its owner stated last, a CardResult; `thread_deps.met`: what the
/// thread waited for was there once, whatever goes on in the other since;
/// `thread_same_files`: the pairs told that they change the same files, the one begun earlier first;
/// `merges`: threads that go on in another (store/merge.rs), `asked`: the message its members write down
/// what they know for, until that is done; with a `goal`: as soon as nobody works there;
/// `groups.merged_into`: the thread a closed one went on in; `kept.moved`: 1 for a note from there)
/// (`card_facts.facts`: a crate::checks::facts::Proof, one for each time a card was handed in, merged or closed)
/// (`cards.ticks`: when each checkpoint was met, a crate::tasks::checkpoints::Ticks; `cards.result`: a CardResult)
/// (`inbox.not_before`: epoch ms until which a message alone does not wake its member)
const WORK_SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS thread_work (
    thread INTEGER PRIMARY KEY REFERENCES groups(id) ON DELETE CASCADE,
    goal TEXT NOT NULL DEFAULT '',
    note TEXT,
    state TEXT NOT NULL DEFAULT '',
    since TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS card_nudges (
    card INTEGER PRIMARY KEY REFERENCES cards(id) ON DELETE CASCADE,
    owner INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    revision TEXT NOT NULL,
    notice INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    reported INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS merged_folders (
    card INTEGER PRIMARY KEY REFERENCES cards(id) ON DELETE CASCADE,
    repo TEXT NOT NULL,
    branch TEXT NOT NULL,
    tip TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS thread_deps (
    thread INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    after_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    PRIMARY KEY (thread, after_id)
);
CREATE TABLE IF NOT EXISTS thread_same_files (
    first INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    second INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    PRIMARY KEY (first, second)
);
CREATE TABLE IF NOT EXISTS merges (
    thread INTEGER PRIMARY KEY REFERENCES groups(id) ON DELETE CASCADE,
    into_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    by TEXT NOT NULL,
    asked INTEGER,
    goal TEXT,
    summary TEXT
);
CREATE TABLE IF NOT EXISTS front_desk (
    member INTEGER PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE,
    asked INTEGER,
    times INTEGER NOT NULL DEFAULT 0,
    since TEXT,
    session TEXT,
    engine TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS card_facts (
    id INTEGER PRIMARY KEY,
    card INTEGER NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
    facts TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS card_facts_card ON card_facts(card);";

const WORK_COLUMNS: &[(&str, &str, &str)] = &[
    ("groups", "thread_tasks", "INTEGER NOT NULL DEFAULT 0"),
    ("groups", "merged_into", "INTEGER"),
    ("kept", "moved", "INTEGER NOT NULL DEFAULT 0"),
    ("cards", "open", "TEXT"),
    ("cards", "since", "TEXT"),
    ("cards", "dropped", "TEXT"),
    ("cards", "archived", "TEXT"),
    ("cards", "ticks", "TEXT"),
    ("cards", "result", "TEXT"),
    ("inbox", "not_before", "INTEGER"),
    ("inbox", "on_the_way", "INTEGER"),
    ("thread_work", "nudged", "INTEGER"),
    ("thread_work", "reached", "TEXT"),
    ("thread_deps", "met", "INTEGER NOT NULL DEFAULT 0"),
    ("im_channels", "unsent", "TEXT NOT NULL DEFAULT '[]'"),
];

/// `pauses.project` 0: everything on this computer.
const PAUSE_SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS pauses (
    project INTEGER PRIMARY KEY,
    since TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS pause_cut (
    member INTEGER PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE,
    since TEXT NOT NULL,
    commands TEXT NOT NULL DEFAULT '[]'
);";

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

/// Brings an older database up to the current schema.
#[expect(clippy::too_many_lines, reason = "migration steps must remain in version order on the same connection")]
pub(super) fn migrate(conn: &Connection) -> Result<()> {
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
            ("members", "retry", "TEXT"),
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
    conn.execute_batch(WORK_SCHEMA)?;
    conn.execute_batch(PAUSE_SCHEMA)?;
    add_columns(
        conn,
        &[
            ("wakeups", "repeat", "TEXT"),
            ("wakeups", "runs", "INTEGER NOT NULL DEFAULT 0"),
            ("wakeups", "last_fired_at", "TEXT"),
            ("wakeups", "last_run_status", "TEXT"),
            ("wakeups", "last_run_error", "TEXT"),
            ("wakeups", "last_run_at", "TEXT"),
            ("wakeups", "last_msg_id", "INTEGER"),
            ("wakeups", "last_skipped_at", "TEXT"),
            ("wakeups", "watch", "INTEGER NOT NULL DEFAULT 0"),
            ("wakeups", "until", "TEXT"),
            ("wakeups", "state", "TEXT"),
            ("wakeups", "seen_at", "TEXT"),
        ],
    )?;
    for (table, column, kind) in WORK_COLUMNS {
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
    // a parent finished by its subtasks once kept what was open on it
    conn.execute(
        "UPDATE cards SET open = NULL, flags = '' WHERE status = 'done' AND (open IS NOT NULL OR flags != '')",
        [],
    )?;
    // What every window asks for again and again, and what a posted message waits on meanwhile (one
    // connection serves all): sums over a member's or a card's turns read from the index alone, and
    // the few questions and boss's messages found without reading all that was said. (Here, not in
    // the schema: an older database gets some of these columns above.)
    conn.execute_batch(
        "CREATE INDEX IF NOT EXISTS runs_member ON runs(member_id, started_at, ended_at, tokens);
         CREATE INDEX IF NOT EXISTS runs_started ON runs(unixepoch(started_at), id, group_id, engine, ended_at, tokens);
         CREATE INDEX IF NOT EXISTS wakeups_member ON wakeups(member_id);
         CREATE INDEX IF NOT EXISTS token_hours_time ON token_hours(hour);
         DROP INDEX IF EXISTS runs_card; -- by chat, before a moved card kept its turns
         CREATE INDEX IF NOT EXISTS runs_on_card ON runs(card_id, group_id, ended_at, tokens) WHERE card_id IS NOT NULL;
         CREATE INDEX IF NOT EXISTS messages_ask ON messages(group_id, id) WHERE kind = 'ask';
         CREATE INDEX IF NOT EXISTS messages_boss ON messages(group_id, id) WHERE sender = 'boss';",
    )?;
    Ok(())
}

impl Store {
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
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::MessageKind;
    use crate::store::{MemberConfig, tests::setup};

    #[test]
    fn existing_wakeups_survive_schedule_upgrade() {
        let (s, g, member) = setup();
        for column in [
            "repeat",
            "runs",
            "last_fired_at",
            "last_run_status",
            "last_run_error",
            "last_run_at",
            "last_msg_id",
            "last_skipped_at",
            "watch",
            "until",
            "state",
            "seen_at",
        ] {
            s.sql(&format!("ALTER TABLE wakeups DROP COLUMN {column}"));
        }
        s.conn
            .execute(
                "INSERT INTO wakeups(group_id, member_id, member, note, due_at, created_at)
             VALUES (?, ?, ?, 'check build', '2027-01-02T03:04:00+00:00', '2027-01-01T00:00:00+00:00')",
                rusqlite::params![g.id, member.id, member.name],
            )
            .unwrap();
        migrate(&s.conn).unwrap();
        migrate(&s.conn).unwrap();
        let rows = s.wakeups(g.id).unwrap();
        assert_eq!(rows[0].due_at.as_deref(), Some("2027-01-02T03:04:00+00:00"));
        assert!(rows[0].repeat.is_none());
        assert_eq!(rows[0].runs, 0);
        assert!(!rows[0].watch && rows[0].state == crate::wakeups::State::default());
    }

    #[test]
    fn review_becomes_doing_only_when_upgrading_a_database_without_flags() {
        let (s, g, _) = setup();
        let card = s.create_card(g.id, "old", "", None, "lead", None, &[]).unwrap().0;
        let state = || s.card(g.id, card.id).unwrap().status;
        s.sql("UPDATE cards SET status = 'review', flags = 'review,needs'");
        migrate(&s.conn).unwrap();
        assert_eq!(state().as_str(), "review");
        assert_eq!(s.card(g.id, card.id).unwrap().flags, ["needs"]);
        s.sql("ALTER TABLE cards DROP COLUMN flags");
        migrate(&s.conn).unwrap();
        assert_eq!(state().as_str(), "doing");
    }

    #[test]
    fn what_was_left_open_on_a_finished_card_goes() {
        let (s, g, _) = setup();
        let [done, doing] =
            ["done", "doing"].map(|title| s.create_card(g.id, title, "", None, "lead", None, &[]).unwrap().0.id);
        s.sql(
            r#"UPDATE cards SET status = title, flags = 'needs',
               open = '{"kind":"question","by":"ada","message":1,"text":"which?","at":"then"}'"#,
        );
        migrate(&s.conn).unwrap();
        let left = |id| s.card(g.id, id).map(|c| (c.open.is_some(), c.flags.len())).unwrap();
        assert_eq!((left(done), left(doing)), ((false, 0), (true, 1)));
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
            light.iter().map(|c| (c.body.as_str(), c.body_left_out)).collect::<Vec<_>>(),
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
                format!(
                    "SELECT c.id, r.tokens FROM cards c {} WHERE c.group_id = {}",
                    crate::store::runs::TURNS_ON_CARD,
                    g.id
                ),
                "COVERING INDEX runs_on_card",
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
        let copies = |at: &Path| std::fs::read_dir(at.join("backups")).map_or(0, Iterator::count);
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
                s.insert_message(g, "boss", "hi", &[], MessageKind::Chat, &Default::default()).unwrap();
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
            for (table, column, _) in WORK_COLUMNS {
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
        let copies = || std::fs::read_dir(home.path().join("backups")).map_or(0, Iterator::count);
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
                 ALTER TABLE members DROP COLUMN action;
                 ALTER TABLE members DROP COLUMN retry;",
                &[
                    ("messages", "run_id"),
                    ("messages", "ask"),
                    ("messages", "answer"),
                    ("runs", "card_id"),
                    ("runs", "recent"),
                    ("members", "action"),
                    ("members", "retry"),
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
}
