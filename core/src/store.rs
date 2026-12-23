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
}

/// A wake-up and what it is about (`None`: the post itself).
#[derive(Clone, Debug)]
pub struct Wake {
    pub id: i64,
    pub comment: Option<i64>,
    pub tries: i64,
}

/// A run that has not ended.
#[derive(Clone, Debug)]
pub struct Open {
    pub turn: i64,
    pub session: i64,
    pub origin: Option<i64>,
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
        match version {
            0 => {
                let tx = conn.transaction()?;
                tx.execute_batch(SCHEMA)?;
                tx.execute("insert into meta (id, db, token) values (1, ?1, ?2)", [random(), random()])?;
                tx.pragma_update(None, "user_version", 1)?;
                tx.commit()?;
            }
            1 => {}
            newer => anyhow::bail!("this data was written by a newer Quattro (version {newer})"),
        }
        let (db, token, rev) =
            conn.query_row("select db, token, rev from meta", [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
        Ok(Self { conn: Mutex::new(conn), changed: watch::Sender::new(rev), db, token })
    }

    fn conn(&self) -> MutexGuard<'_, Connection> {
        // (a panic leaves no half write: its transaction rolled back)
        self.conn.lock().unwrap_or_else(|e| e.into_inner())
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
            rows.session =
                all(&conn, &format!("{SESSION} where s.post = ?1 and s.rev > ?2 order by s.id"), of, session)?;
        }
        Ok(Sync { db: self.db.clone(), rev, reset, post: watch.post, rows })
    }

    /// Runs that have not ended.
    pub fn open_turns(&self) -> rusqlite::Result<Vec<Open>> {
        let sql = "select id, session, origin from turn where ended_at is null order by id";
        all(&self.conn(), sql, [], |r| Ok(Open { turn: r.get(0)?, session: r.get(1)?, origin: r.get(2)? }))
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

const MEMBER: &str = "select id, rev, project, name, form, engine, model, post from member";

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
        role: None,
        left: false,
        post: r.get(7)?,
    })
}

const POST: &str = "select p.id, p.rev, p.key, p.project, p.n, p.title, p.section, p.body, p.author, p.moderator,
    p.closed_at, p.result, p.created_at, p.active_at, c.id, c.author, c.body,
    (select group_concat(s.member) from session s join turn t on t.session = s.id and t.ended_at is null
        where s.post = p.id)
    from post p left join comment c on c.id = (select max(id) from comment where post = p.id)";

fn post(r: &Row) -> rusqlite::Result<Post> {
    let last = match r.get::<_, Option<i64>>(14)? {
        Some(_) => Some(Line { by: r.get(15)?, text: model::plain_line(&r.get::<_, String>(16)?, 200) }),
        None => None,
    };
    let working: Option<String> = r.get(17)?;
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
        last,
        working: working.iter().flat_map(|w| w.split(',')).filter_map(|n| n.parse().ok()).map(Id).collect(),
        work: vec![],
        origin: None,
        joined: None,
        news: false,
        seen_at: None,
        created_at: r.get(12)?,
        active_at: r.get(13)?,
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
    (select error from turn where session = s.id order by id desc limit 1),
    (select coalesce(sum(input), 0) from turn where session = s.id),
    (select coalesce(sum(cached), 0) from turn where session = s.id),
    (select coalesce(sum(output), 0) from turn where session = s.id)
    from session s";

fn session(r: &Row) -> rusqlite::Result<Session> {
    let state = model::session_state(r.get(4)?, r.get(5)?);
    let error: Option<String> = r.get(6)?;
    Ok(Session {
        id: r.get(0)?,
        rev: r.get(1)?,
        post: r.get(2)?,
        member: r.get(3)?,
        state,
        work: None,
        error: error.filter(|_| state == SessionState::Failed),
        tokens: Tokens { input: r.get(7)?, cached: r.get(8)?, output: r.get(9)? },
    })
}

// ---------------------------------------------------------------- inside a write

type Sql<T> = rusqlite::Result<T>;

impl Tx<'_> {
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

    /// A post of the boss's with its own moderator, a member there for this post only.
    pub fn add_post(&self, key: &str, project: i64, title: &str, body: &str) -> Sql<(i64, i64)> {
        let last = self.one("select max(n) from post where project = ?1", [project], |r| r.get::<_, Option<i64>>(0))?;
        let n = last.flatten().unwrap_or(0) + 1;
        let post = self.insert(
            "insert into post (rev, key, project, n, title, body, created_at, active_at)
                values (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
            params![self.rev, key, project, n, title, body, self.now],
        )?;
        let (name, form) = model::moderator_look(n);
        let moderator = self.insert(
            "insert into member (rev, project, name, form, engine, post) values (?1, ?2, ?3, ?4, 'claude', ?5)",
            params![self.rev, project, name, form, post],
        )?;
        self.run("update post set moderator = ?2 where id = ?1", [post, moderator])?;
        Ok((post, moderator))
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

    // comments

    pub fn comments(&self, post: i64) -> Sql<Vec<Comment>> {
        all(&self.tx, &format!("{COMMENT} where post = ?1 order by id"), [post], comment)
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
        let id = self.insert(
            "insert into comment (rev, key, post, parent, author, turn, body, created_at)
                values (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![self.rev, key, post, parent, author, turn, body, self.now],
        )?;
        self.run("update post set rev = ?2, active_at = ?3 where id = ?1", params![post, self.rev, self.now])?;
        Ok(id)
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
        self.one("select id, post, member, token, engine_ref, told from session where id = ?1", [id], |r| {
            Ok(SessionInfo {
                id: r.get(0)?,
                post: r.get(1)?,
                member: r.get(2)?,
                token: r.get(3)?,
                engine_ref: r.get(4)?,
                told: r.get(5)?,
            })
        })
    }

    fn touch_session(&self, id: i64) -> Sql<()> {
        self.run("update session set rev = ?2 where id = ?1", params![id, self.rev]).map(drop)
    }

    pub fn add_wake(&self, session: i64, comment: Option<i64>) -> Sql<()> {
        self.run("insert into wake (session, comment) values (?1, ?2)", params![session, comment])?;
        self.touch_session(session)
    }

    /// What waits for the session and no run has yet.
    pub fn waiting(&self, session: i64) -> Sql<Vec<Wake>> {
        let sql = "select id, comment, tries from wake where session = ?1 and done = 0 and turn is null order by id";
        all(&self.tx, sql, [session], |r| Ok(Wake { id: r.get(0)?, comment: r.get(1)?, tries: r.get(2)? }))
    }

    /// The comment the run was last woken for; `None`: the post itself.
    pub fn woken_by(&self, turn: i64) -> Sql<Option<i64>> {
        let sql = "select comment from wake where turn = ?1 order by id desc limit 1";
        Ok(self.one(sql, [turn], |r| r.get(0))?.flatten())
    }

    /// Everything that waits for the session is this run's now.
    pub fn claim(&self, session: i64, turn: i64) -> Sql<()> {
        self.run("update wake set turn = ?2 where session = ?1 and done = 0 and turn is null", [session, turn])?;
        self.touch_session(session)
    }

    /// Sessions that have something to do, are not at it, and did not fail with it; the longest waiting first.
    pub fn ready(&self) -> Sql<Vec<i64>> {
        let sql = "select w.session from wake w where w.done = 0 and w.turn is null
                and not exists (select 1 from turn t where t.session = w.session and t.ended_at is null)
            group by w.session having min(w.tries) < ?1 order by min(w.id)";
        all(&self.tx, sql, [model::TRIES], |r| r.get(0))
    }

    pub fn running(&self) -> Sql<usize> {
        let count = self.one("select count(*) from turn where ended_at is null", [], |r| r.get::<_, i64>(0))?;
        Ok(count.and_then(|n| usize::try_from(n).ok()).unwrap_or(0))
    }

    pub fn open_turn(&self, session: i64) -> Sql<Option<i64>> {
        self.one("select id from turn where session = ?1 and ended_at is null", [session], |r| r.get(0))
    }

    pub fn add_turn(&self, session: &SessionInfo) -> Sql<i64> {
        let sql = "insert into turn (session, started_at) values (?1, ?2)";
        let turn = self.insert(sql, params![session.id, self.now])?;
        self.claim(session.id, turn)?;
        self.touch_post(session.post)?;
        Ok(turn)
    }

    /// The engine has the run: its conversation, where the run starts there, and the rules it was told.
    pub fn handed_over(&self, open: (i64, i64), engine_ref: &str, origin: i64, told: &str) -> Sql<()> {
        let (session, turn) = open;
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
