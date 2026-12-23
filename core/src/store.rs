//! The database: the only fact, and the only place that touches SQLite. Every write is one transaction
//! under one lock, and gives the rows it changed the next `rev`.

use std::cell::Cell;
use std::path::Path;
use std::sync::{Mutex, MutexGuard};

use anyhow::Context;
use rusqlite::types::{FromSql, FromSqlResult, ToSql, ToSqlOutput, ValueRef};
use rusqlite::{Connection, OptionalExtension, Row, Transaction, params};
use tokio::sync::watch;

use crate::contract::*;
use crate::model;

#[path = "find.rs"]
pub(crate) mod find;

const SCHEMA: &str = "
create table meta (id integer primary key check (id = 1), db text not null, token text not null,
    port integer not null default 0, rev integer not null default 0);
create table project (id integer primary key, rev integer not null, name text not null, path text not null,
    sections text not null);
create table member (id integer primary key, rev integer not null, project integer not null references project,
    name text not null, form text not null, engine text not null, model text, post integer references post);
create table post (id integer primary key, rev integer not null, key text not null,
    project integer not null references project, n integer not null, title text not null, section text,
    body text not null, author integer references member, moderator integer references member,
    created_at integer not null, active_at integer not null, closed_at integer, result text,
    unique (project, n));
create table comment (id integer primary key, rev integer not null, key text not null,
    post integer not null references post, parent integer references comment, author integer references member,
    body text not null, created_at integer not null, turn integer references turn);
create index comment_post on comment (post);
-- a member in a post; `engine_ref`: the engine's own id of the conversation, `told`: the rules it knows
create table session (id integer primary key, rev integer not null, post integer not null references post,
    member integer not null references member, token text not null unique, engine_ref text, told text,
    unique (post, member));
-- a run of a session; `origin`: where in the engine's transcript it starts, known once it was handed over
create table turn (id integer primary key, session integer not null references session, started_at integer not null,
    ended_at integer, error text, origin integer, input integer not null default 0,
    cached integer not null default 0, output integer not null default 0);
create index turn_session on turn (session);
-- a session has something to look at: a comment, or the post itself; `turn`: the run that has it
create table wake (id integer primary key, session integer not null references session,
    comment integer references comment, turn integer references turn, tries integer not null default 0,
    done integer not null default 0);
create index wake_open on wake (session) where done = 0;
-- the first answer to each request
create table request (key text primary key, rev integer not null, id integer not null);
";

/// Data of version 1 becomes version 2: pieces of work.
const WORK_COMES: &str = "
alter table member add column role text;
-- runs started since the boss last wrote or a piece was done
alter table post add column turns integer not null default 0;
create table work (id integer primary key references comment, rev integer not null,
    post integer not null references post, title text not null, owner integer not null references member,
    said_done integer, closed_at integer, dropped integer not null default 0, result text,
    branch text, base text, folder text, files integer not null default 0, added integer not null default 0,
    removed integer not null default 0, merged integer not null default 0);
create index work_post on work (post);
create table helper (work integer not null references work, member integer not null references member,
    primary key (work, member)) without rowid;
create table needs (work integer not null references work, before integer not null references work,
    primary key (work, before)) without rowid;
-- the piece it is about, also the piece's own comment; null: the post itself (so for wake-ups and runs)
alter table comment add column work integer references work;
create index comment_work on comment (work);
alter table turn add column work integer references work;
alter table wake add column work integer references work;
alter table wake add column why text not null default 'said';
alter table wake add column boss integer not null default 0;
-- the newest comment a conversation was told of, for each piece (0: the post itself)
create table seen (session integer not null references session, work integer not null, comment integer not null,
    primary key (session, work)) without rowid;
";

const FILES_COME: &str = "create table file (id integer primary key, name text not null,
    path text not null unique, size integer not null);";

/// Each brings the data from the version before (its place in the list) to the next.
const VERSIONS: [&str; 3] = [SCHEMA, WORK_COMES, FILES_COME];

macro_rules! numbers {
    ($($t:ty),*) => {$(
        impl ToSql for $t {
            fn to_sql(&self) -> rusqlite::Result<ToSqlOutput<'_>> { self.0.to_sql() }
        }
        impl FromSql for $t {
            fn column_result(v: ValueRef<'_>) -> FromSqlResult<Self> { i64::column_result(v).map(Self) }
        }
    )*};
}
numbers!(Id, Rev, Ms);

pub struct Store {
    conn: Mutex<Connection>,
    changed: watch::Sender<Rev>,
    /// This database's own name.
    pub db: String,
    /// The boss's token.
    pub token: String,
}

/// A write under way.
pub struct Tx<'a> {
    tx: Transaction<'a>,
    /// What the rows changed here get.
    pub rev: Rev,
    pub now: Ms,
    wrote: Cell<bool>,
}

/// A session, for running it.
#[derive(Clone, Debug)]
pub struct SessionInfo {
    pub id: i64,
    pub post: i64,
    pub member: i64,
    pub token: String,
    pub engine_ref: Option<String>,
    pub told: Option<String>,
    /// It is the post's moderator's.
    pub moderates: bool,
}

/// A wake-up and what it is about (`None`: the post itself).
#[derive(Clone, Debug)]
pub struct Wake {
    pub id: i64,
    pub comment: Option<i64>,
    pub tries: i64,
    pub why: Why,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Why {
    /// Something was said (or the post written).
    Said,
    /// The piece can be started.
    Starts,
    /// The piece's owner is done.
    Done,
    /// The piece is not done and nobody is on it.
    Stuck,
}

const WHYS: [(Why, &str); 4] =
    [(Why::Said, "said"), (Why::Starts, "starts"), (Why::Done, "done"), (Why::Stuck, "stuck")];

impl ToSql for Why {
    fn to_sql(&self) -> rusqlite::Result<ToSqlOutput<'_>> {
        Ok(WHYS.iter().find(|w| w.0 == *self).map_or("said", |w| w.1).into())
    }
}

impl FromSql for Why {
    fn column_result(v: ValueRef<'_>) -> FromSqlResult<Self> {
        let text = v.as_str()?;
        Ok(WHYS.iter().find(|w| w.1 == text).map_or(Self::Said, |w| w.0))
    }
}

/// A run that has not ended.
#[derive(Clone, Debug)]
pub struct Open {
    pub turn: i64,
    pub session: i64,
    pub work: Option<i64>,
    pub origin: Option<i64>,
}

/// A session that has something to do about one thing and may start.
#[derive(Clone, Debug)]
pub struct Ready {
    pub session: i64,
    pub post: i64,
    pub work: Option<i64>,
    /// The boss caused it.
    pub boss: bool,
    pub moderates: bool,
    /// Its oldest wake-up.
    pub since: i64,
}

/// A piece's branch, for git.
#[derive(Clone, Debug)]
pub struct Tree {
    pub work: i64,
    /// The project's folder.
    pub project: String,
    pub branch: String,
    pub into: String,
    pub folder: Option<String>,
    pub closed: bool,
    pub merged: bool,
    pub dropped: bool,
}

/// 128 random bits.
pub fn random() -> String {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).expect("the system gives random numbers");
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn now() -> Ms {
    let since = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default();
    Ms(i64::try_from(since.as_millis()).unwrap_or(0))
}

impl Store {
    pub fn open(file: &Path) -> anyhow::Result<Self> {
        let conn = Connection::open(file).with_context(|| format!("opening {}", file.display()))?;
        conn.pragma_update(None, "journal_mode", "wal")?;
        // (safe with WAL when the process dies; a power cut may take the last writes, never the file)
        conn.pragma_update(None, "synchronous", "normal")?;
        Self::with(conn)
    }

    #[cfg(test)]
    pub fn memory() -> Self {
        Self::with(Connection::open_in_memory().unwrap()).unwrap()
    }

    fn with(mut conn: Connection) -> anyhow::Result<Self> {
        conn.pragma_update(None, "foreign_keys", true)?;
        let version: i64 = conn.pragma_query_value(None, "user_version", |r| r.get(0))?;
        let version = usize::try_from(version).unwrap_or(usize::MAX);
        let missing = VERSIONS
            .get(version..)
            .with_context(|| format!("this data was written by a newer Quattro (version {version})"))?;
        if !missing.is_empty() {
            let tx = conn.transaction()?;
            for step in missing {
                tx.execute_batch(step)?;
            }
            if version == 0 {
                tx.execute("insert into meta (id, db, token) values (1, ?1, ?2)", [random(), random()])?;
            }
            tx.pragma_update(None, "user_version", i64::try_from(VERSIONS.len())?)?;
            tx.commit()?;
        }
        let (db, token, rev) =
            conn.query_row("select db, token, rev from meta", [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
        Ok(Self { conn: Mutex::new(conn), changed: watch::Sender::new(rev), db, token })
    }

    fn conn(&self) -> MutexGuard<'_, Connection> {
        // (a panic leaves no half write: its transaction rolled back)
        self.conn.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub(crate) fn add_file(&self, file: &File, leaf: &str) -> rusqlite::Result<()> {
        self.conn()
            .execute(
                "insert into file(id,name,path,size) values(?1,?2,?3,?4)",
                params![file.id, file.name, leaf, file.size],
            )
            .map(drop)
    }

    /// Told after every write.
    pub fn changed(&self) -> watch::Receiver<Rev> {
        self.changed.subscribe()
    }

    /// All of `f` or, when it fails, nothing.
    pub fn write<T, E: From<rusqlite::Error>>(&self, f: impl FnOnce(&Tx) -> Result<T, E>) -> Result<T, E> {
        let (out, wrote) = {
            let mut conn = self.conn();
            let tx = conn.transaction()?;
            let rev = Rev(tx.query_row("select rev from meta", [], |r| r.get::<_, i64>(0))? + 1);
            let tx = Tx { tx, rev, now: now(), wrote: Cell::new(false) };
            let out = f(&tx)?;
            let wrote = tx.wrote.get().then_some(rev);
            if wrote.is_some() {
                tx.tx.execute("update meta set rev = ?1", [rev])?;
            }
            tx.tx.commit()?;
            (out, wrote)
        };
        // (told outside the lock: whoever hears it reads at once)
        if let Some(rev) = wrote {
            self.changed.send_replace(rev);
        }
        Ok(out)
    }

    /// The port the core listened on last: members that work on through a restart call it there.
    pub fn port(&self) -> rusqlite::Result<u16> {
        self.conn().query_row("select port from meta", [], |r| r.get(0))
    }

    pub fn set_port(&self, port: u16) -> rusqlite::Result<()> {
        self.conn().execute("update meta set port = ?1", [port]).map(drop)
    }

    /// The session a member's token names.
    pub fn session_of(&self, token: &str) -> rusqlite::Result<Option<i64>> {
        self.conn().query_row("select id from session where token = ?1", [token], |r| r.get(0)).optional()
    }

    /// What `watch` does not have yet.
    pub fn sync(&self, watch: &Watch) -> rusqlite::Result<Sync> {
        let conn = self.conn();
        let rev = conn.query_row("select rev from meta", [], |r| r.get(0))?;
        let reset = watch.db.as_deref() != Some(&*self.db);
        let from = |since: Rev| if reset { Rev(0) } else { since };
        let (since, inside) = (from(watch.since), from(watch.post_since));
        let mut rows = Rows {
            project: all(&conn, &format!("{PROJECT} where rev > ?1 order by id"), [since], project)?,
            member: all(&conn, &format!("{MEMBER} where rev > ?1 order by id"), [since], member)?,
            post: all(&conn, &format!("{POST} where p.rev > ?1 order by p.id"), [since], post)?,
            ..Rows::default()
        };
        if let Some(id) = watch.post {
            let of = params![id, inside];
            rows.comment = all(&conn, &format!("{COMMENT} where post = ?1 and rev > ?2 order by id"), of, comment)?;
            rows.work = all(&conn, &format!("{WORK} where w.post = ?1 and w.rev > ?2 order by w.id"), of, work)?;
            rows.session =
                all(&conn, &format!("{SESSION} where s.post = ?1 and s.rev > ?2 order by s.id"), of, session)?;
        }
        Ok(Sync { db: self.db.clone(), rev, reset, post: watch.post, rows })
    }

    /// Runs that have not ended.
    pub fn open_turns(&self) -> rusqlite::Result<Vec<Open>> {
        let sql = "select id, session, work, origin from turn where ended_at is null order by id";
        let row = |r: &Row| Ok(Open { turn: r.get(0)?, session: r.get(1)?, work: r.get(2)?, origin: r.get(3)? });
        all(&self.conn(), sql, [], row)
    }

    /// Sessions with a conversation at their engine.
    pub fn conversations(&self) -> rusqlite::Result<Vec<i64>> {
        all(&self.conn(), "select id from session where engine_ref is not null", [], |r| r.get(0))
    }

    /// The session's last run.
    pub fn last_turn(&self, session: i64) -> rusqlite::Result<Option<i64>> {
        self.conn().query_row("select max(id) from turn where session = ?1", [session], |r| r.get(0))
    }
}

fn all<T>(
    conn: &Connection,
    sql: &str,
    params: impl rusqlite::Params,
    row: impl FnMut(&Row) -> rusqlite::Result<T>,
) -> rusqlite::Result<Vec<T>> {
    conn.prepare_cached(sql)?.query_map(params, row)?.collect()
}

// ---------------------------------------------------------------- rows of the contract

const PROJECT: &str = "select id, rev, name, path, sections from project";

fn project(r: &Row) -> rusqlite::Result<Project> {
    let sections: String = r.get(4)?;
    let sections = sections.lines().map(String::from).collect();
    Ok(Project { id: r.get(0)?, rev: r.get(1)?, name: r.get(2)?, path: r.get(3)?, sections })
}

const MEMBER: &str = "select id, rev, project, name, form, engine, model, post, role from member";

fn member(r: &Row) -> rusqlite::Result<Member> {
    let engine: String = r.get(5)?;
    let engine = match engine.as_str() {
        "codex" => Engine::Codex,
        "agy" => Engine::Agy,
        _ => Engine::Claude,
    };
    Ok(Member {
        id: r.get(0)?,
        rev: r.get(1)?,
        project: r.get(2)?,
        name: r.get(3)?,
        form: r.get(4)?,
        engine,
        model: r.get(6)?,
        role: r.get(8)?,
        left: false,
        post: r.get(7)?,
    })
}

/// How a piece `w` stands.
macro_rules! work_state {
    () => {
        "case when w.closed_at is not null then 'done'
            when exists (select 1 from needs join work b on b.id = needs.before
                where needs.work = w.id and b.closed_at is null) then 'waiting'
            when w.said_done is not null then 'review' else 'doing' end"
    };
}

fn work_state(s: &str) -> WorkState {
    match s {
        "waiting" => WorkState::Waiting,
        "review" => WorkState::Review,
        "done" => WorkState::Done,
        _ => WorkState::Doing,
    }
}

/// What `group_concat` gave for a list of ids.
fn ids(list: Option<String>) -> Vec<Id> {
    list.iter().flat_map(|l| l.split(',')).filter_map(|n| n.parse().ok()).map(Id).collect()
}

const POST: &str = concat!(
    "select p.id, p.rev, p.key, p.project, p.n, p.title, p.section, p.body, p.author, p.moderator,
    p.closed_at, p.result, p.created_at, p.active_at, c.id, c.author, c.body,
    (select group_concat(s.member) from session s join turn t on t.session = s.id and t.ended_at is null
        where s.post = p.id),
    (select group_concat(state) from (select ",
    work_state!(),
    " as state from work w where w.post = p.id order by w.id))
    from post p left join comment c on c.id = (select max(id) from comment where post = p.id)"
);

fn post(r: &Row) -> rusqlite::Result<Post> {
    let work: Option<String> = r.get(18)?;
    Ok(Post {
        id: r.get(0)?,
        rev: r.get(1)?,
        key: r.get(2)?,
        project: r.get(3)?,
        n: r.get(4)?,
        title: r.get(5)?,
        section: r.get(6)?,
        body: r.get(7)?,
        author: r.get(8)?,
        moderator: r.get(9)?,
        state: model::post_state(r.get(10)?),
        result: r.get(11)?,
        last: line(r, 14)?,
        working: ids(r.get(17)?),
        work: work.iter().flat_map(|w| w.split(',')).map(work_state).collect(),
        origin: None,
        joined: None,
        news: false,
        seen_at: None,
        created_at: r.get(12)?,
        active_at: r.get(13)?,
    })
}

/// A comment's id, author and text from column `at` on, as one line.
fn line(r: &Row, at: usize) -> rusqlite::Result<Option<Line>> {
    Ok(match r.get::<_, Option<i64>>(at)? {
        Some(_) => Some(Line { by: r.get(at + 1)?, text: model::plain_line(&r.get::<_, String>(at + 2)?, 200) }),
        None => None,
    })
}

const WORK: &str = concat!(
    "select w.id, w.rev, w.post, w.title, w.owner,
    (select group_concat(member) from helper where work = w.id),
    (select group_concat(before) from needs where work = w.id), ",
    work_state!(),
    ", w.result, c.id, c.author, c.body, w.branch, w.base, w.files, w.added, w.removed, w.folder, w.merged
    from work w left join comment c on c.id = (select max(id) from comment where work = w.id and id <> w.id)"
);

fn work(r: &Row) -> rusqlite::Result<Work> {
    let branch = match r.get::<_, Option<String>>(12)? {
        Some(name) => Some(Branch {
            name,
            into: r.get(13)?,
            files: r.get(14)?,
            added: r.get(15)?,
            removed: r.get(16)?,
            folder: r.get(17)?,
            merged: r.get(18)?,
        }),
        None => None,
    };
    Ok(Work {
        id: r.get(0)?,
        rev: r.get(1)?,
        post: r.get(2)?,
        title: r.get(3)?,
        owner: r.get(4)?,
        helpers: ids(r.get(5)?),
        after: ids(r.get(6)?),
        state: work_state(&r.get::<_, String>(7)?),
        result: r.get(8)?,
        last: line(r, 9)?,
        branch,
    })
}

const TREE: &str = "select w.id, project.path, w.branch, w.base, w.folder, w.closed_at is not null, w.merged, w.dropped
    from work w join post on post.id = w.post join project on project.id = post.project
    where w.branch is not null";

fn tree(r: &Row) -> rusqlite::Result<Tree> {
    Ok(Tree {
        work: r.get(0)?,
        project: r.get(1)?,
        branch: r.get(2)?,
        into: r.get(3)?,
        folder: r.get(4)?,
        closed: r.get(5)?,
        merged: r.get(6)?,
        dropped: r.get(7)?,
    })
}

const COMMENT: &str = "select id, rev, key, post, parent, author, body, created_at from comment";

fn comment(r: &Row) -> rusqlite::Result<Comment> {
    Ok(Comment {
        id: r.get(0)?,
        rev: r.get(1)?,
        key: r.get(2)?,
        post: r.get(3)?,
        parent: r.get(4)?,
        author: r.get(5)?,
        body: r.get(6)?,
        created_at: r.get(7)?,
    })
}

const SESSION: &str = "select s.id, s.rev, s.post, s.member,
    exists (select 1 from turn where session = s.id and ended_at is null),
    (select min(tries) from wake where session = s.id and done = 0 and turn is null),
    (select error from turn where session = s.id and error is not null order by id desc limit 1),
    (select coalesce(sum(input), 0) from turn where session = s.id),
    (select coalesce(sum(cached), 0) from turn where session = s.id),
    (select coalesce(sum(output), 0) from turn where session = s.id),
    (select turns from post where id = s.post), (select work from turn where session = s.id and ended_at is null)
    from session s";

fn session(r: &Row) -> rusqlite::Result<Session> {
    let state = model::session_state(r.get(4)?, r.get(5)?, r.get(10)?);
    let error: Option<String> = r.get(6)?;
    Ok(Session {
        id: r.get(0)?,
        rev: r.get(1)?,
        post: r.get(2)?,
        member: r.get(3)?,
        state,
        work: r.get(11)?,
        error: error.filter(|_| state == SessionState::Failed),
        tokens: Tokens { input: r.get(7)?, cached: r.get(8)?, output: r.get(9)? },
    })
}

// ---------------------------------------------------------------- inside a write

type Sql<T> = rusqlite::Result<T>;

impl Tx<'_> {
    pub(crate) fn file(&self, id: Id) -> rusqlite::Result<Option<(File, String)>> {
        self.tx
            .query_row("select name,size,path from file where id=?1", [id], |r| {
                Ok((File { id, name: r.get(0)?, size: r.get(1)? }, r.get(2)?))
            })
            .optional()
    }

    fn run(&self, sql: &str, params: impl rusqlite::Params) -> Sql<usize> {
        self.wrote.set(true);
        self.tx.prepare_cached(sql)?.execute(params)
    }

    fn insert(&self, sql: &str, params: impl rusqlite::Params) -> Sql<i64> {
        self.run(sql, params)?;
        Ok(self.tx.last_insert_rowid())
    }

    fn one<T>(&self, sql: &str, params: impl rusqlite::Params, row: impl FnOnce(&Row) -> Sql<T>) -> Sql<Option<T>> {
        self.tx.prepare_cached(sql)?.query_row(params, row).optional()
    }

    // requests

    pub fn answered(&self, key: &str) -> Sql<Option<Did>> {
        let row = |r: &Row| Ok(Did { rev: r.get(0)?, id: r.get(1)? });
        self.one("select rev, id from request where key = ?1", [key], row)
    }

    pub fn answer(&self, key: &str, did: Did) -> Sql<()> {
        self.run("insert into request (key, rev, id) values (?1, ?2, ?3)", params![key, did.rev, did.id]).map(drop)
    }

    // projects, members, posts

    pub fn projects(&self) -> Sql<Vec<Project>> {
        all(&self.tx, PROJECT, [], project)
    }

    pub fn project(&self, id: i64) -> Sql<Option<Project>> {
        self.one(&format!("{PROJECT} where id = ?1"), [id], project)
    }

    pub fn add_project(&self, name: &str, path: &str, sections: &[&str]) -> Sql<i64> {
        let sql = "insert into project (rev, name, path, sections) values (?1, ?2, ?3, ?4)";
        self.insert(sql, params![self.rev, name, path, sections.join("\n")])
    }

    pub fn member(&self, id: i64) -> Sql<Option<Member>> {
        self.one(&format!("{MEMBER} where id = ?1"), [id], member)
    }

    /// Who can be named in the post: the project's standing members and the post's own.
    pub fn members_of(&self, post: i64) -> Sql<Vec<Member>> {
        let sql = format!(
            "{MEMBER} where post = ?1 or (post is null and project = (select project from post where id = ?1)) order by id"
        );
        all(&self.tx, &sql, [post], member)
    }

    /// Whether anyone in the project has the name.
    pub fn name_taken(&self, project: i64, name: &str) -> Sql<bool> {
        let sql = "select 1 from member where project = ?1 and name = ?2";
        Ok(self.one(sql, params![project, name], |_| Ok(()))?.is_some())
    }

    /// `post`: the one it is there for; `None`: it stays.
    pub fn add_member(&self, project: i64, post: Option<i64>, (name, form): (&str, &str), role: &str) -> Sql<i64> {
        self.insert(
            "insert into member (rev, project, name, form, engine, post, role) values (?1, ?2, ?3, ?4, 'claude', ?5, ?6)",
            params![self.rev, project, name, form, post, role],
        )
    }

    /// A post of the boss's with its own moderator, a member there for this post only.
    pub fn add_post(&self, key: &str, project: i64, title: &str, body: &str) -> Sql<(i64, i64)> {
        let last = self.one("select max(n) from post where project = ?1", [project], |r| r.get::<_, Option<i64>>(0))?;
        let n = last.flatten().unwrap_or(0) + 1;
        let post = self.insert(
            "insert into post (rev, key, project, n, title, body, created_at, active_at)
                values (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
            params![self.rev, key, project, n, title, body, self.now],
        )?;
        // (a standing member keeps its name to itself)
        let mut look = model::moderator_look(n);
        for more in 1..32 {
            if self.standing(project, look.0)? {
                look.0 = model::moderator_look(n + more).0;
            }
        }
        let (name, form) = look;
        let moderator = self.insert(
            "insert into member (rev, project, name, form, engine, post) values (?1, ?2, ?3, ?4, 'claude', ?5)",
            params![self.rev, project, name, form, post],
        )?;
        self.run("update post set moderator = ?2 where id = ?1", [post, moderator])?;
        Ok((post, moderator))
    }

    fn standing(&self, project: i64, name: &str) -> Sql<bool> {
        let sql = "select 1 from member where project = ?1 and name = ?2 and post is null";
        Ok(self.one(sql, params![project, name], |_| Ok(()))?.is_some())
    }

    pub fn post(&self, id: i64) -> Sql<Option<Post>> {
        self.one(&format!("{POST} where p.id = ?1"), [id], post)
    }

    /// Something in the post changed that its row shows.
    fn touch_post(&self, id: i64) -> Sql<()> {
        self.run("update post set rev = ?2 where id = ?1", params![id, self.rev]).map(drop)
    }

    pub fn set_title(&self, post: i64, title: &str, section: Option<&str>) -> Sql<()> {
        let sql = "update post set rev = ?2, title = ?3, section = coalesce(?4, section) where id = ?1";
        self.run(sql, params![post, self.rev, title, section]).map(drop)
    }

    /// `result`: solved with it; `None`: open again.
    pub fn close_post(&self, post: i64, result: Option<&str>) -> Sql<()> {
        let sql = "update post set rev = ?2, active_at = ?3, closed_at = ?4, result = ?5 where id = ?1";
        self.run(sql, params![post, self.rev, self.now, result.map(|_| self.now), result]).map(drop)
    }

    /// The boss wrote in it, or a piece was done: its runs count from nothing again.
    pub fn count_anew(&self, post: i64) -> Sql<()> {
        self.run("update post set turns = 0 where id = ?1", [post])?;
        self.touch_waiting(post)
    }

    /// Sessions that have something to do may have become `halted`, or stopped being it.
    fn touch_waiting(&self, post: i64) -> Sql<()> {
        let sql = "update session set rev = ?2 where post = ?1
            and exists (select 1 from wake where session = session.id and done = 0 and turn is null)";
        self.run(sql, params![post, self.rev]).map(drop)
    }

    // comments

    /// With the piece each is about.
    pub fn comments(&self, post: i64) -> Sql<Vec<(Comment, Option<i64>)>> {
        let sql = "select id, rev, key, post, parent, author, body, created_at, work from comment where post = ?1 order by id";
        all(&self.tx, sql, [post], |r| Ok((comment(r)?, r.get(8)?)))
    }

    /// The piece a comment is about.
    pub fn about(&self, comment: i64) -> Sql<Option<i64>> {
        Ok(self.one("select work from comment where id = ?1", [comment], |r| r.get(0))?.flatten())
    }

    pub fn comment(&self, id: i64) -> Sql<Option<Comment>> {
        self.one(&format!("{COMMENT} where id = ?1"), [id], comment)
    }

    /// `turn`: the run it was said in.
    pub fn add_comment(
        &self,
        key: &str,
        post: i64,
        parent: Option<i64>,
        (author, turn): (Option<i64>, Option<i64>),
        body: &str,
    ) -> Sql<i64> {
        let work = parent.map_or(Ok(None), |p| self.about(p))?;
        let id = self.insert(
            "insert into comment (rev, key, post, parent, author, turn, body, created_at, work)
                values (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![self.rev, key, post, parent, author, turn, body, self.now, work],
        )?;
        if let Some(work) = work {
            self.touch_work(work)?;
        }
        self.run("update post set rev = ?2, active_at = ?3 where id = ?1", params![post, self.rev, self.now])?;
        Ok(id)
    }

    // pieces of work

    pub fn work(&self, id: i64) -> Sql<Option<Work>> {
        self.one(&format!("{WORK} where w.id = ?1"), [id], work)
    }

    pub fn works(&self, post: i64) -> Sql<Vec<Work>> {
        all(&self.tx, &format!("{WORK} where w.post = ?1 order by w.id"), [post], work)
    }

    /// The comment becomes a piece of work.
    pub fn add_work(&self, id: i64, post: i64, title: &str, owner: i64, helpers: &[i64], after: &[Id]) -> Sql<()> {
        let sql = "insert into work (id, rev, post, title, owner) values (?1, ?2, ?3, ?4, ?5)";
        self.run(sql, params![id, self.rev, post, title, owner])?;
        self.run("update comment set work = ?1 where id = ?1", [id])?;
        for helper in helpers {
            self.run("insert into helper (work, member) values (?1, ?2)", [id, *helper])?;
        }
        for before in after {
            self.run("insert into needs (work, before) values (?1, ?2)", [id, before.0])?;
        }
        Ok(())
    }

    /// The piece changed, or the post's list of how its pieces stand.
    fn touch_work(&self, id: i64) -> Sql<()> {
        self.run("update work set rev = ?2 where id = ?1", params![id, self.rev])?;
        self.run("update post set rev = ?2 where id = (select post from work where id = ?1)", params![id, self.rev])
            .map(drop)
    }

    /// Its owner says it is done; `None`: it is at it again.
    pub fn set_done(&self, id: i64, result: Option<&str>) -> Sql<()> {
        let sql = "update work set said_done = ?2, result = ?3 where id = ?1";
        self.run(sql, params![id, result.map(|_| self.now), result])?;
        self.touch_work(id)
    }

    /// The piece ends. Returns the pieces that waited for it and now wait for none.
    pub fn close_work(&self, work: &Work, result: &str, (merged, dropped): (bool, bool)) -> Sql<Vec<Work>> {
        let sql = "update work set closed_at = ?2, result = ?3, merged = ?4, dropped = ?5 where id = ?1";
        self.run(sql, params![work.id, self.now, result, merged, dropped])?;
        self.touch_work(work.id.0)?;
        self.count_anew(work.post.0)?;
        let next = all(&self.tx, "select work from needs where before = ?1 order by work", [work.id], |r| r.get(0))?;
        let mut free = Vec::new();
        for id in next {
            self.touch_work(id)?;
            free.extend(self.work(id)?.filter(|w| w.state == WorkState::Doing));
        }
        Ok(free)
    }

    pub fn tree(&self, work: i64) -> Sql<Option<Tree>> {
        self.one(&format!("{TREE} and w.id = ?1"), [work], tree)
    }

    /// Pieces that ended, whose folder is still there and nobody but the moderator is at.
    pub fn trees_left(&self) -> Sql<Vec<Tree>> {
        let sql = format!(
            "{TREE} and w.closed_at is not null and w.folder is not null and not exists
                (select 1 from turn t join session s on s.id = t.session
                    where t.work = w.id and t.ended_at is null and s.member <> post.moderator) order by w.id"
        );
        all(&self.tx, &sql, [], tree)
    }

    /// `None`: it has none (any more).
    pub fn set_branch(&self, work: i64, branch: Option<(&str, &str, &str)>) -> Sql<()> {
        let (name, into, folder) = branch.map_or((None, None, None), |(n, i, f)| (Some(n), Some(i), Some(f)));
        let sql = "update work set branch = ?2, base = ?3, folder = ?4 where id = ?1";
        self.run(sql, params![work, name, into, folder])?;
        self.touch_work(work)
    }

    pub fn folder_gone(&self, work: i64) -> Sql<()> {
        self.run("update work set folder = null where id = ?1", [work])?;
        self.touch_work(work)
    }

    /// What the branch changes: files, lines added, lines removed.
    pub fn set_changes(&self, work: i64, (files, added, removed): (i64, i64, i64)) -> Sql<()> {
        let sql = "update work set files = ?2, added = ?3, removed = ?4 where id = ?1";
        self.run(sql, [work, files, added, removed])?;
        self.touch_work(work)
    }

    /// Why the last run about the piece failed, if it did.
    pub fn last_error(&self, work: i64) -> Sql<Option<String>> {
        let sql = "select error from turn where work = ?1 and ended_at is not null order by id desc limit 1";
        Ok(self.one(sql, [work], |r| r.get(0))?.flatten())
    }

    /// Whether a run about the piece goes on, or one will start by itself.
    pub fn in_hand(&self, work: i64) -> Sql<bool> {
        let sql = "select exists (select 1 from turn where work = ?1 and ended_at is null)
            or exists (select 1 from wake where work = ?1 and done = 0 and turn is null
                group by session having min(tries) < ?2)";
        Ok(self.one(sql, [work, model::TRIES], |r| r.get(0))?.unwrap_or(false))
    }

    /// Nobody but the moderator has anything to do about the piece any more.
    pub fn forget(&self, work: i64) -> Sql<()> {
        let sql = "select wake.session from wake join session s on s.id = wake.session join post on post.id = s.post
            where wake.work = ?1 and wake.done = 0 and s.member <> post.moderator group by wake.session";
        for session in all(&self.tx, sql, [work], |r| r.get::<_, i64>(0))? {
            self.run("update wake set done = 1 where work = ?1 and session = ?2 and done = 0", [work, session])?;
            self.touch_session(session)?;
        }
        Ok(())
    }

    /// Sessions at a piece that was dropped meanwhile, but for the moderator's. (Who is asked about it later
    /// may answer.)
    pub fn to_stop(&self) -> Sql<Vec<i64>> {
        let sql = "select s.id from turn t join session s on s.id = t.session join post on post.id = s.post
            join work w on w.id = t.work where t.ended_at is null and w.dropped = 1 and t.started_at <= w.closed_at
                and s.member <> post.moderator";
        all(&self.tx, sql, [], |r| r.get(0))
    }

    // sessions, runs, wake-ups

    /// The member's session in the post, made when there is none.
    pub fn session_in(&self, post: i64, member: i64) -> Sql<i64> {
        let there = "select id from session where post = ?1 and member = ?2";
        if let Some(id) = self.one(there, [post, member], |r| r.get(0))? {
            return Ok(id);
        }
        let sql = "insert into session (rev, post, member, token) values (?1, ?2, ?3, ?4)";
        self.insert(sql, params![self.rev, post, member, random()])
    }

    pub fn session(&self, id: i64) -> Sql<Option<SessionInfo>> {
        let sql = "select s.id, s.post, s.member, s.token, s.engine_ref, s.told, s.member = post.moderator
            from session s join post on post.id = s.post where s.id = ?1";
        self.one(sql, [id], |r| {
            Ok(SessionInfo {
                id: r.get(0)?,
                post: r.get(1)?,
                member: r.get(2)?,
                token: r.get(3)?,
                engine_ref: r.get(4)?,
                told: r.get(5)?,
                moderates: r.get(6)?,
            })
        })
    }

    fn touch_session(&self, id: i64) -> Sql<()> {
        self.run("update session set rev = ?2 where id = ?1", params![id, self.rev]).map(drop)
    }

    /// `boss`: the boss caused it.
    pub fn add_wake(&self, session: i64, comment: Option<i64>, why: Why, boss: bool) -> Sql<()> {
        let work = comment.map_or(Ok(None), |c| self.about(c))?;
        self.run(
            "insert into wake (session, comment, work, why, boss) values (?1, ?2, ?3, ?4, ?5)",
            params![session, comment, work, why, boss],
        )?;
        self.touch_session(session)
    }

    /// What waits for the session about one thing and no run has yet.
    pub fn waiting(&self, session: i64, work: Option<i64>) -> Sql<Vec<Wake>> {
        let sql = "select id, comment, tries, why from wake
            where session = ?1 and work is ?2 and done = 0 and turn is null order by id";
        let row = |r: &Row| Ok(Wake { id: r.get(0)?, comment: r.get(1)?, tries: r.get(2)?, why: r.get(3)? });
        all(&self.tx, sql, params![session, work], row)
    }

    /// The comment the run was last woken for; `None`: the post itself.
    pub fn woken_by(&self, turn: i64) -> Sql<Option<i64>> {
        let sql = "select comment from wake where turn = ?1 order by id desc limit 1";
        Ok(self.one(sql, [turn], |r| r.get(0))?.flatten())
    }

    /// Everything that waits for the session about one thing is this run's now.
    pub fn claim(&self, session: i64, work: Option<i64>, turn: i64) -> Sql<()> {
        let sql = "update wake set turn = ?3 where session = ?1 and work is ?2 and done = 0 and turn is null";
        self.run(sql, params![session, work, turn])?;
        self.touch_session(session)
    }

    /// Who has something to do, is not running, did not fail with it, and is in a post that may go on.
    pub fn ready(&self) -> Sql<Vec<Ready>> {
        let sql = "select w.session, s.post, w.work, max(w.boss), s.member = post.moderator, min(w.id)
            from wake w join session s on s.id = w.session join post on post.id = s.post
            where w.done = 0 and w.turn is null and post.turns < ?2
                and not exists (select 1 from turn t where t.session = w.session and t.ended_at is null)
            group by w.session, w.work having min(w.tries) < ?1 order by min(w.id)";
        all(&self.tx, sql, [model::TRIES, model::MOST_TURNS], |r| {
            Ok(Ready {
                session: r.get(0)?,
                post: r.get(1)?,
                work: r.get(2)?,
                boss: r.get(3)?,
                moderates: r.get(4)?,
                since: r.get(5)?,
            })
        })
    }

    /// The post of each run that goes on.
    pub fn running(&self) -> Sql<Vec<i64>> {
        let sql = "select s.post from turn t join session s on s.id = t.session where t.ended_at is null";
        all(&self.tx, sql, [], |r| r.get(0))
    }

    /// The session's run that goes on, and the piece it is about.
    pub fn open_turn(&self, session: i64) -> Sql<Option<(i64, Option<i64>)>> {
        let sql = "select id, work from turn where session = ?1 and ended_at is null";
        self.one(sql, [session], |r| Ok((r.get(0)?, r.get(1)?)))
    }

    pub fn add_turn(&self, session: &SessionInfo, work: Option<i64>) -> Sql<i64> {
        let sql = "insert into turn (session, work, started_at) values (?1, ?2, ?3)";
        let turn = self.insert(sql, params![session.id, work, self.now])?;
        self.claim(session.id, work, turn)?;
        self.run("update post set turns = turns + 1 where id = ?1", [session.post])?;
        self.touch_post(session.post)?;
        self.touch_waiting(session.post)?;
        Ok(turn)
    }

    /// The newest comment about one thing that the session was told of; `None`: it knows nothing of it.
    pub fn seen(&self, session: i64, work: Option<i64>) -> Sql<Option<i64>> {
        let sql = "select comment from seen where session = ?1 and work = ?2";
        self.one(sql, [session, work.unwrap_or(0)], |r| r.get(0))
    }

    pub fn set_seen(&self, session: i64, work: Option<i64>, comment: i64) -> Sql<()> {
        let sql = "insert or replace into seen (session, work, comment) values (?1, ?2, ?3)";
        self.run(sql, [session, work.unwrap_or(0), comment]).map(drop)
    }

    /// The engine has the run: its conversation, where the run starts there, and the rules it was told.
    pub fn handed_over(&self, open: (i64, i64), engine_ref: &str, origin: i64, told: &str) -> Sql<()> {
        let (session, turn) = open;
        // in a conversation that is not the one before, it knows only what this run is about
        self.run(
            "delete from seen where session = ?1 and work <> (select ifnull(work, 0) from turn where id = ?2)
                and (select engine_ref from session where id = ?1) is not ?3",
            params![session, turn, engine_ref],
        )?;
        self.run("update session set engine_ref = ?2, told = ?3 where id = ?1", params![session, engine_ref, told])?;
        self.run("update turn set origin = ?2 where id = ?1", [turn, origin]).map(drop)
    }

    /// What the run used so far.
    pub fn set_tokens(&self, (session, turn): (i64, i64), used: Tokens) -> Sql<()> {
        let sql = "update turn set input = ?2, cached = ?3, output = ?4 where id = ?1";
        self.run(sql, params![turn, used.input, used.cached, used.output])?;
        self.touch_session(session)
    }

    /// Ended: what it had is done, or with an error waits again, one try less.
    pub fn end_turn(&self, session: &SessionInfo, turn: i64, error: Option<&str>) -> Sql<()> {
        self.run("update turn set ended_at = ?2, error = ?3 where id = ?1", params![turn, self.now, error])?;
        // what never reached the engine is not known
        self.run(
            "delete from seen where exists (select 1 from turn where id = ?1 and origin is null
                and session = seen.session and ifnull(work, 0) = seen.work)",
            [turn],
        )?;
        self.run(
            if error.is_none() {
                "update wake set done = 1 where turn = ?1"
            } else {
                "update wake set turn = null, tries = tries + 1 where turn = ?1 and done = 0"
            },
            [turn],
        )?;
        self.touch_session(session.id)?;
        self.touch_post(session.post)
    }

    /// Wake-ups the run took but could not give its engine wait again, as if it never had them.
    pub fn give_back(&self, wakes: &[i64]) -> Sql<()> {
        for id in wakes {
            self.run("update wake set turn = null where id = ?1", [id])?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn data_of_the_first_version_goes_on() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(SCHEMA).unwrap();
        conn.execute_batch(
            "insert into meta (id, db, token, rev) values (1, 'd', 't', 5);
            insert into project values (1, 1, 'p', '/p', 'Question');
            insert into post (id, rev, key, project, n, title, body, created_at, active_at)
                values (1, 2, 'k', 1, 1, 'Title', 'Body', 0, 0);
            insert into member (id, rev, project, name, form, engine, post) values (1, 2, 1, 'vic', 'coil', 'claude', 1);
            update post set moderator = 1;
            insert into session (id, rev, post, member, token) values (1, 3, 1, 1, 's');
            insert into comment (id, rev, key, post, body, created_at) values (1, 4, 'c', 1, 'Said', 0);
            insert into wake (session, comment) values (1, 1);",
        )
        .unwrap();
        conn.pragma_update(None, "user_version", 1).unwrap();
        let store = Store::with(conn).unwrap();
        assert_eq!((store.db.as_str(), store.token.as_str()), ("d", "t"));
        let rows = store.sync(&Watch { post: Some(Id(1)), ..Watch::default() }).unwrap().rows;
        assert_eq!((rows.comment.len(), rows.session[0].state, rows.work.len()), (1, SessionState::Queued, 0));
        assert_eq!(store.write(|tx| tx.ready()).unwrap().len(), 1);
    }
}
