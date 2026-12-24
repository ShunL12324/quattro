//! The database: the only fact, and the only place that touches SQLite. Every write is one transaction
//! under one lock, and gives the rows it changed the next `rev`.

use std::cell::Cell;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

use anyhow::Context;
use rusqlite::types::{FromSql, FromSqlResult, ToSql, ToSqlOutput, ValueRef};
use rusqlite::{Connection, OptionalExtension, Row, Transaction, params};
use tokio::sync::watch;

use crate::contract::*;
use crate::engine::Sent;
use crate::git::{Changes, Commit};
use crate::model::{self, Again};

#[path = "find.rs"]
pub(crate) mod find;
#[path = "wechat/data.rs"]
pub(crate) mod phone;
#[cfg(test)]
#[path = "speed.rs"]
mod speed;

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

/// Version 4: posts split off and joined, questions, stops, members who leave.
const POSTS_FORK: &str = "
alter table post add column origin_post integer references post;
alter table post add column origin_comment integer references comment;
alter table post add column joined integer references post;
-- the boss stopped it
alter table post add column stopped integer not null default 0;
-- something for the boss since they last looked
alter table post add column news integer not null default 0;
alter table post add column seen_at integer;
create index post_origin on post (origin_post) where origin_post is not null;
-- a comment that waits for the boss's answer; `state`: open, answered, withdrawn; `options`: a line each
create table question (id integer primary key references comment, rev integer not null,
    post integer not null references post, work integer references work, options text not null, best integer,
    state text not null default 'open', picked integer, answer integer references comment);
create index question_post on question (post);
create index question_open on question (post, work) where state = 'open';
-- the boss stopped the piece
alter table work add column held integer not null default 0;
alter table member add column left_at integer;
-- it is to end, whatever it is doing
alter table turn add column stop integer not null default 0;
-- the boss stopped the run that had it
alter table wake add column cut integer not null default 0;
-- whose the conversation is
alter table session add column engine text;
update session set engine = 'claude' where engine_ref is not null;
-- (what was said before is not new)
update post set seen_at = active_at;
";

/// Version 5: what came on the way is a run's only once its engine took it.
const ENGINES_TAKE: &str = "
-- passed on to the run that has it, whose engine did not say yet that it took it: the newest comment the
-- session knew before
alter table wake add column before integer;
";

/// Version 6: the service can be away.
const SERVICES_GO_AWAY: &str = "
-- how often in a row its run failed because the service was away or its quota used up, and when the next try is
alter table wake add column away integer not null default 0;
alter table wake add column until integer;
";

/// Version 7: the pieces of a post come together on a branch of its own before they go into the project's.
const PIECES_MEET: &str = "
-- `base`: the branch it goes into when the post is solved; `folder`: null once it was put away
create table whole (post integer primary key references post, branch text not null, base text not null,
    folder text);
";

/// Version 8: which files were changed, not only how many.
const FILES_HAVE_NAMES: &str = "
-- a line each, the first ones
alter table work add column paths text not null default '';
-- commits members made right in the project's folder; `files`: a line each
create table made (session integer not null references session, hash text not null, at integer not null,
    files text not null, primary key (session, hash)) without rowid;
";

/// Version 9: posts share the project's folder.
const POSTS_MAKE_WAY: &str = "
-- `works_there`: its moderator changes files right in the project's folder, which one post does at a time;
-- `waits`: its work goes in once that one is through
alter table post add column works_there integer not null default 0;
alter table post add column waits integer not null default 0;
";

/// So many names of files are kept for a branch or a commit, and told of a session.
const MOST_FILES: usize = 200;

/// Each brings the data from the version before (its place in the list) to the next.
const VERSIONS: [&str; 20] = [
    SCHEMA,
    WORK_COMES,
    FILES_COME,
    POSTS_FORK,
    ENGINES_TAKE,
    SERVICES_GO_AWAY,
    PIECES_MEET,
    FILES_HAVE_NAMES,
    POSTS_MAKE_WAY,
    "create table change_merge (post integer not null references post, work integer references work,
        hash text not null, primary key(post, hash));
     alter table post add column dirty_start text;",
    "update meta set rev = rev + 1;
     update project set rev = (select rev from meta);
     alter table project add column missing integer not null default 0;
     alter table project add column identity text;
     alter table session add column cwd text;
     update session set cwd = (select project.path from post join project on project.id = post.project
         where post.id = session.post) where engine_ref is not null;",
    // the post whose result it needs, until that is solved
    "alter table post add column waits_on integer references post;",
    "alter table project add column removed integer not null default 0;
     alter table project add column remove_key text;
     alter table meta add column lists_changed integer not null default 0;
     create view listed_project as select * from project where removed = 0;
     create view listed_member as select m.* from member m join listed_project on listed_project.id = m.project;
     create view listed_post as select p.* from post p join listed_project on listed_project.id = p.project;",
    // the phone: how it stands (`wechat::data::State`), and what the boss was told there
    "create table wechat (id integer primary key check (id = 1), state text not null);
     create table told (key text primary key, shown integer not null) without rowid;",
    // what a run was given on the way, kept until its engine took it: one that waits and has it may have been
    // seen (empty: the core before did not keep it)
    "alter table wake add column sent text;
     update wake set sent = '' where before is not null and done = 0;",
    // how often in a row the quota was used up and nobody said until when
    "alter table wake add column used_up integer not null default 0;",
    // a later post that changed what this one came to
    "alter table post add column newer integer references post;",
    // what a solved post still leaves to the boss
    "alter table post add column todo text;",
    // the engine a run is on: its member may have another one by the time the next core looks for it
    "alter table turn add column engine text;",
    // whether the engine has what the run started with; what a request was refused with that is said only once
    "alter table turn add column heard integer not null default 0;
     alter table request add column told text;",
];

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
    /// Its conversation, and whose that is: not its member's engine when that was changed since.
    pub engine_ref: Option<String>,
    pub cwd: Option<String>,
    pub engine: Engine,
    pub told: Option<String>,
    /// It is the post's moderator's.
    pub moderates: bool,
}

impl SessionInfo {
    /// The conversation, if a new run on `engine` goes on with it.
    pub fn talk_on(&self, engine: Engine) -> Option<&str> {
        self.engine_ref.as_deref().filter(|_| self.engine == engine)
    }
}

/// A wake-up and what it is about (`None`: the post itself).
#[derive(Clone, Debug)]
pub struct Wake {
    pub id: i64,
    pub comment: Option<i64>,
    /// How many runs that had it failed, for whatever reason.
    pub tries: i64,
    pub why: Why,
    /// The boss stopped the run that had it.
    pub cut: bool,
    /// It was given to a run that never said whether it took it.
    pub maybe_seen: bool,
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
    /// The post is not done and nobody is on it.
    Idle,
    /// The post's work was refused because another post worked in the project's folder, which is through.
    Free,
    /// The post whose result this one needs is solved.
    Ready,
    /// The boss said something to a member whose runs about it failed: it is the moderator's to deal with now.
    Lost,
}

const WHYS: [(Why, &str); 8] = [
    (Why::Said, "said"),
    (Why::Starts, "starts"),
    (Why::Done, "done"),
    (Why::Stuck, "stuck"),
    (Why::Idle, "idle"),
    (Why::Free, "free"),
    (Why::Ready, "ready"),
    (Why::Lost, "lost"),
];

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
    pub since: Ms,
    /// The one it is on; `None`: it was not about to start there yet.
    pub engine: Option<Engine>,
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

/// Where the pieces of a post come together.
#[derive(Clone)]
pub struct Whole {
    pub post: i64,
    /// The project's folder.
    pub project: String,
    pub branch: String,
    pub into: String,
    pub folder: Option<String>,
}

/// 128 random bits.
pub fn random() -> String {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).expect("the system gives random numbers");
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

pub fn now() -> Ms {
    let since = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default();
    Ms(i64::try_from(since.as_millis()).unwrap_or(0))
}

/// How many copies from before an upgrade are kept.
const BACKUPS: usize = 2;

/// Between the data's name and the version in the name of a copy.
const BEFORE: &str = ".before-upgrade-from-";

/// Keeps a copy of the data as `version` left it, beside `file`. Returns where it is. For who holds the data's lock
/// and has written nothing yet: it is read past that lock.
fn back_up(file: &Path, version: usize) -> anyhow::Result<PathBuf> {
    let stem = file.file_stem().unwrap_or_default().to_string_lossy();
    // (it has its name only once it is whole and on the disk: a power cut leaves no half copy that looks good)
    let part = file.with_file_name(format!("{stem}.backup.part"));
    if part.exists() {
        std::fs::remove_file(&part)?;
    }
    Connection::open(file)?.execute("vacuum into ?1", [part.to_str().context("the path is not Unicode")?])?;
    std::fs::File::options().write(true).open(&part)?.sync_all()?;
    let copy = file.with_file_name(format!("{stem}{BEFORE}{version}.db"));
    std::fs::rename(&part, &copy)?;
    Ok(copy)
}

/// Removes all but the newest [`BACKUPS`] copies; `copy` is the one just made. Only for after the upgrade: one that
/// fails must not cost an older copy.
fn remove_old_backups(file: &Path, copy: &Path) {
    let prefix = format!("{}{BEFORE}", file.file_stem().unwrap_or_default().to_string_lossy());
    let Ok(entries) = file.parent().unwrap_or(Path::new("")).read_dir() else { return };
    let mut old = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let from = name.strip_prefix(&prefix).and_then(|n| n.strip_suffix(".db"));
        if from.is_some_and(|n| n.parse::<usize>().is_ok())
            && entry.path() != copy
            && let Ok(modified) = entry.metadata().and_then(|m| m.modified())
        {
            old.push((modified, entry.path()));
        }
    }
    old.sort();
    old.truncate((old.len() + 1).saturating_sub(BACKUPS));
    for (_, path) in old {
        // (one too many is no reason not to start)
        let _ = std::fs::remove_file(path);
    }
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
        let missing = |conn: &Connection| {
            let version: i64 = conn.pragma_query_value(None, "user_version", |r| r.get(0))?;
            let version = usize::try_from(version).unwrap_or(usize::MAX);
            let missing = VERSIONS.get(version..);
            let missing =
                missing.with_context(|| format!("this data was written by a newer Quattro (version {version})"));
            Ok::<_, anyhow::Error>((version, missing?))
        };
        if !missing(&conn)?.1.is_empty() {
            let file = conn.path().filter(|f| !f.is_empty()).map(PathBuf::from);
            // (from the look at the version until the upgrade is through nobody else upgrades: the copy is what it
            // says, and never takes the place of a good one)
            let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
            let (version, missing) = missing(&tx)?;
            let copy = match &file {
                Some(file) if version > 0 && !missing.is_empty() => {
                    Some(back_up(file, version).context("backing up the data before its upgrade")?)
                }
                _ => None,
            };
            for step in missing {
                tx.execute_batch(step)?;
            }
            if version == 0 {
                tx.execute("insert into meta (id, db, token) values (1, ?1, ?2)", [random(), random()])?;
            }
            tx.pragma_update(None, "user_version", i64::try_from(VERSIONS.len())?)?;
            tx.commit()?;
            if let (Some(file), Some(copy)) = (&file, &copy) {
                remove_old_backups(file, copy);
            }
        }
        let (db, token, rev) =
            conn.query_row("select db, token, rev from meta", [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
        let store = Self { conn: Mutex::new(conn), changed: watch::Sender::new(rev), db, token };
        store.write(|tx| {
            let projects = all(&tx.tx, &format!("{PROJECT} where identity is null"), [], project)?;
            for p in projects {
                if Path::new(&p.path).is_dir() {
                    tx.remember_folder(p.id, &p.path)?;
                } else if !p.missing {
                    tx.recover_launch_failures(p.id)?;
                }
            }
            Ok::<_, rusqlite::Error>(())
        })?;
        Ok(store)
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
        let (rev, lists_changed) =
            conn.query_row("select rev, lists_changed from meta", [], |r| Ok((r.get(0)?, r.get::<_, i64>(1)?)))?;
        let reset = watch.db.as_deref() != Some(&*self.db) || watch.since.0 < lists_changed;
        let from = |since: Rev| if reset { Rev(0) } else { since };
        let (since, inside) = (from(watch.since), from(watch.post_since));
        let mut rows = Rows {
            project: all(&conn, &format!("{PROJECT} where rev > ?1 order by id"), [since], project)?,
            member: all(&conn, &format!("{MEMBER} where rev > ?1 order by id"), [since], member)?,
            post: all(&conn, &format!("{POST} where p.rev > ?1 order by p.id"), [since], post)?,
            ..Rows::default()
        };
        let post = conn.query_row("select id from listed_post where id = ?1", [watch.post], |r| r.get(0)).optional()?;
        if let Some(id) = post {
            let of = params![id, inside];
            rows.comment = all(&conn, &format!("{COMMENT} where post = ?1 and rev > ?2 order by id"), of, comment)?;
            rows.work = all(&conn, &format!("{WORK} where w.post = ?1 and w.rev > ?2 order by w.id"), of, work)?;
            rows.question = all(&conn, &format!("{QUESTION} where post = ?1 and rev > ?2 order by id"), of, question)?;
            rows.session =
                all(&conn, &format!("{SESSION} where s.post = ?1 and s.rev > ?2 order by s.id"), of, session)?;
        }
        Ok(Sync { db: self.db.clone(), rev, reset, post, rows })
    }

    /// Runs that have not ended.
    pub fn open_turns(&self) -> rusqlite::Result<Vec<Open>> {
        let sql = "select id, session, work, origin, started_at, engine from turn where ended_at is null order by id";
        let row = |r: &Row| {
            let (since, engine) = (Ms(r.get(4)?), r.get::<_, Option<String>>(5)?.map(|e| engine_called(&e)));
            Ok(Open { turn: r.get(0)?, session: r.get(1)?, work: r.get(2)?, origin: r.get(3)?, since, engine })
        };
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

const PROJECT: &str = "select id, rev, name, path, sections, missing from listed_project";

fn project(r: &Row) -> rusqlite::Result<Project> {
    let sections: String = r.get(4)?;
    let sections = sections.lines().map(String::from).collect();
    Ok(Project { id: r.get(0)?, rev: r.get(1)?, name: r.get(2)?, path: r.get(3)?, missing: r.get(5)?, sections })
}

const MEMBER: &str =
    "select id, rev, project, name, form, engine, model, post, role, left_at is not null from listed_member";

const ENGINES: [(Engine, &str); 3] = [(Engine::Claude, "claude"), (Engine::Codex, "codex"), (Engine::Agy, "agy")];

fn engine_name(engine: Engine) -> &'static str {
    ENGINES.iter().find(|e| e.0 == engine).map_or("claude", |e| e.1)
}

fn engine_called(name: &str) -> Engine {
    ENGINES.iter().find(|e| e.1 == name).map_or(Engine::Claude, |e| e.0)
}

fn member(r: &Row) -> rusqlite::Result<Member> {
    Ok(Member {
        id: r.get(0)?,
        rev: r.get(1)?,
        project: r.get(2)?,
        name: r.get(3)?,
        form: r.get(4)?,
        engine: engine_called(&r.get::<_, String>(5)?),
        model: r.get(6)?,
        role: r.get(8)?,
        left: r.get(9)?,
        post: r.get(7)?,
    })
}

/// How a piece `w` stands.
macro_rules! work_state {
    () => {
        "case when w.closed_at is not null then 'done'
            when exists (select 1 from question where work = w.id and state = 'open') then 'asking'
            when exists (select 1 from needs join work b on b.id = needs.before
                where needs.work = w.id and b.closed_at is null) then 'waiting'
            when w.said_done is not null then 'review' else 'doing' end"
    };
}

fn work_state(s: &str) -> WorkState {
    match s {
        "waiting" => WorkState::Waiting,
        "asking" => WorkState::Asking,
        "review" => WorkState::Review,
        "done" => WorkState::Done,
        _ => WorkState::Doing,
    }
}

/// What `group_concat` gave for a list of ids.
fn ids(list: Option<String>) -> Vec<Id> {
    list.iter().flat_map(|l| l.split(',')).filter_map(|n| n.parse().ok()).map(Id).collect()
}

/// A quota is there again this much after the time that was named, which is a round one; milliseconds.
const QUOTA_IS_BACK: i64 = 30_000;

// (the 2 in it)
const _: () = assert!(model::TRIES == 2);

const POST: &str = concat!(
    "select p.id, p.rev, p.key, p.project, p.n, p.title, p.section, p.body, p.author, p.moderator,
    p.closed_at, p.result, p.created_at, p.active_at, c.id, c.author, c.body,
    (select json_group_array(json_array(s.member, w.title) order by s.id) from session s
        join turn t on t.session = s.id and t.ended_at is null left join work w on w.id = t.work
        where s.post = p.id),
    (select group_concat(state) from (select ",
    work_state!(),
    " as state from work w where w.post = p.id order by w.id)),
    p.origin_post, p.origin_comment, p.joined, p.seen_at, p.news,
    exists (select 1 from question where post = p.id and state = 'open'), p.stopped,
    (select min(k.tries) from session s join wake k on k.session = s.id and k.done = 0 and k.turn is null
        left join work on work.id = k.work where s.post = p.id and ifnull(work.held, 0) = 0), p.turns,
    (select t.error from session s join turn t on t.session = s.id
        where s.post = p.id and t.error is not null and (select min(tries) from wake
            where session = s.id and done = 0 and turn is null) >= 2 order by t.id desc limit 1),
    (select min(k.until) from session s join wake k on k.session = s.id and k.done = 0 and k.turn is null
        where s.post = p.id),
    (select t.error from session s join turn t on t.session = s.id
        where s.post = p.id and t.error is not null and exists (select 1 from wake k where k.session = s.id
            and k.work is t.work and k.done = 0 and k.turn is null and k.until is not null) order by t.id desc limit 1),
    (select count(*) from comment where post = p.id and author is not null and created_at > ifnull(p.seen_at, -1)),
    p.waits or p.waits_on is not null, case when p.waits_on is not null then p.waits_on
        when p.waits then (select o.id from post o
        where o.project = p.project and o.works_there and o.id <> p.id) end, (select missing from project where id = p.project), p.newer, p.todo
    from listed_post p left join comment c on c.id = coalesce(
        (select max(id) from question where post = p.id and state = 'open'),
        (select max(id) from comment where post = p.id and work is null))"
);

fn post(r: &Row) -> rusqlite::Result<Post> {
    let work: Option<String> = r.get(18)?;
    let turns: Vec<(Id, Option<String>)> = serde_json::from_str(r.get_ref(17)?.as_str()?)
        .map_err(|e| rusqlite::Error::FromSqlConversionFailure(17, rusqlite::types::Type::Text, e.into()))?;
    let working: Vec<Id> = turns.iter().map(|(member, _)| *member).collect();
    let working_on = turns.into_iter().filter_map(|(member, title)| Some((member, title?))).collect();
    let stands = model::Stands {
        closed: r.get::<_, Option<Ms>>(10)?.is_some(),
        asking: r.get(24)?,
        stopped: r.get(25)?,
        running: !working.is_empty(),
        waits: r.get(32)?,
        fewest_tries: r.get(26)?,
        turns: r.get(27)?,
    };
    let blocked = r.get::<_, bool>(34)? && model::post_state(stands) == PostState::Doing;
    let state = if blocked { PostState::Halted } else { model::post_state(stands) };
    // (one that waits for the service goes on by itself)
    let retry_at = r.get::<_, Option<Ms>>(29)?.filter(|_| state == PostState::Doing);
    let waits_for = r.get::<_, Option<Id>>(33)?.filter(|_| state == PostState::Doing);
    let error = match state {
        PostState::Halted if blocked => Some("The project folder is missing".into()),
        PostState::Halted => r.get(28)?,
        _ if retry_at.is_some() => r.get(30)?,
        _ => None,
    };
    let origin = match r.get(19)? {
        Some(post) => Some(Origin { post, comment: r.get(20)? }),
        None => None,
    };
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
        state,
        error,
        retry_at,
        waits_for,
        result: r.get(11)?,
        todo: r.get(36)?,
        last: line(r, 14)?,
        working,
        working_on,
        work: work.iter().flat_map(|w| w.split(',')).map(work_state).collect(),
        origin,
        joined: r.get(21)?,
        newer: r.get(35)?,
        news: r.get(23)?,
        fresh: r.get(31)?,
        seen_at: r.get(22)?,
        created_at: r.get(12)?,
        active_at: r.get(13)?,
        done_at: r.get(10)?,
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
    ", w.result, c.id, c.author, c.body, w.branch, w.base, w.files, w.added, w.removed, w.folder, w.merged, w.held,
    w.paths, ifnull(w.closed_at, w.said_done), w.dropped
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
            paths: r.get::<_, String>(20)?.lines().map(String::from).collect(),
            folder: r.get(17)?,
            merged: r.get(18)?,
        }),
        None => None,
    };
    let state = work_state(&r.get::<_, String>(7)?);
    let over = matches!(state, WorkState::Review | WorkState::Done);
    Ok(Work {
        id: r.get(0)?,
        rev: r.get(1)?,
        post: r.get(2)?,
        title: r.get(3)?,
        owner: r.get(4)?,
        helpers: ids(r.get(5)?),
        after: ids(r.get(6)?),
        state,
        stopped: r.get(19)?,
        result: r.get(8)?,
        done_at: r.get::<_, Option<Ms>>(21)?.filter(|_| over),
        dropped: r.get(22)?,
        last: line(r, 9)?,
        branch,
    })
}

const TREE: &str = "select w.id, project.path, w.branch, w.base, w.folder, w.closed_at is not null, w.merged, w.dropped
    from work w join post on post.id = w.post join project on project.id = post.project
    where w.branch is not null and project.removed = 0 and project.remove_key is null";

const WHOLE: &str = "select whole.post, project.path, whole.branch, whole.base, whole.folder
    from whole join post on post.id = whole.post join listed_project project on project.id = post.project and project.remove_key is null";

fn whole(r: &Row) -> rusqlite::Result<Whole> {
    Ok(Whole { post: r.get(0)?, project: r.get(1)?, branch: r.get(2)?, into: r.get(3)?, folder: r.get(4)? })
}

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

const QUESTION: &str = "select id, rev, post, work, options, best, state, picked, answer from question";

fn question(r: &Row) -> rusqlite::Result<Question> {
    let (options, state): (String, String) = (r.get(4)?, r.get(6)?);
    Ok(Question {
        id: r.get(0)?,
        rev: r.get(1)?,
        post: r.get(2)?,
        work: r.get(3)?,
        options: options.lines().map(String::from).collect(),
        best: r.get(5)?,
        state: match state.as_str() {
            "answered" => QuestionState::Answered,
            "withdrawn" => QuestionState::Withdrawn,
            _ => QuestionState::Open,
        },
        picked: r.get(7)?,
        answer: r.get(8)?,
    })
}

const SESSION: &str = "select s.id, s.rev, s.post, s.member,
    exists (select 1 from turn where session = s.id and ended_at is null),
    (select min(tries) from wake where session = s.id and done = 0 and turn is null),
    (select error from turn where session = s.id and error is not null order by id desc limit 1),
    (select coalesce(sum(input), 0) from turn where session = s.id),
    (select coalesce(sum(cached), 0) from turn where session = s.id),
    (select coalesce(sum(output), 0) from turn where session = s.id),
    (select turns from post where id = s.post), (select work from turn where session = s.id and ended_at is null),
    (select p.stopped or project.missing from post p join project on project.id = p.project where p.id = s.post) or not exists (select 1 from wake k left join work on work.id = k.work
        where k.session = s.id and k.done = 0 and k.turn is null and ifnull(work.held, 0) = 0),
    (select group_concat(at || char(10) || files, char(10) || char(10)) from made where session = s.id)
    from session s";

/// Of commits (the time and its files, a line each; an empty line between two), each file with its last.
fn changed(commits: &str) -> Vec<Changed> {
    let mut last: std::collections::BTreeMap<&str, i64> = std::collections::BTreeMap::new();
    for commit in commits.split("\n\n") {
        let mut lines = commit.lines();
        let Some(at) = lines.next().and_then(|at| at.parse::<i64>().ok()) else { continue };
        for path in lines {
            let known = last.entry(path).or_insert(at);
            *known = at.max(*known);
        }
    }
    let mut files: Vec<Changed> = last.into_iter().map(|(p, at)| Changed { path: p.into(), at: Ms(at) }).collect();
    files.sort_by_key(|f| f.at);
    files.split_off(files.len().saturating_sub(MOST_FILES))
}

/// Names of files as they are stored. (One with a line break in it is left out.)
fn names(paths: &[String]) -> String {
    let names: Vec<&str> = paths.iter().map(|p| &**p).filter(|p| !p.contains(['\n', '\r'])).take(MOST_FILES).collect();
    names.join("\n")
}

fn session(r: &Row) -> rusqlite::Result<Session> {
    let state = model::session_state(r.get(4)?, r.get(5)?, r.get(12)?, r.get(10)?);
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
        changed: changed(&r.get::<_, Option<String>>(13)?.unwrap_or_default()),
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
        self.one("select rev, id from request where key = ?1 and told is null", [key], row)
    }

    pub fn answer(&self, key: &str, did: Did) -> Sql<()> {
        self.run("insert into request (key, rev, id) values (?1, ?2, ?3)", params![key, did.rev, did.id]).map(drop)
    }

    /// What the request was refused with, for one that asks again because the answer did not reach it.
    pub fn refused(&self, key: &str) -> Sql<Option<String>> {
        Ok(self.one("select told from request where key = ?1", [key], |r| r.get(0))?.flatten())
    }

    pub fn refuse(&self, key: &str, told: &str) -> Sql<()> {
        self.run("insert into request (key, rev, id, told) values (?1, ?2, 0, ?3)", params![key, self.rev, told])
            .map(drop)
    }

    // projects, members, posts

    pub fn projects(&self) -> Sql<Vec<Project>> {
        all(&self.tx, PROJECT, [], project)
    }

    /// Includes removed projects so a folder keeps its history when it is added again.
    pub fn project_at(&self, path: &str) -> Sql<Option<Id>> {
        let paths = all(&self.tx, "select id, path from project", [], |r| Ok((r.get(0)?, r.get::<_, String>(1)?)))?;
        Ok(paths.into_iter().find(|(_, p)| crate::flow::same_folder(p, path)).map(|(id, _)| id))
    }

    pub fn set_removed(&self, id: Id, removed: bool) -> Sql<()> {
        self.run(
            "update project set removed = ?2, remove_key = null, rev = ?3 where id = ?1",
            params![id, removed, self.rev],
        )?;
        // Clients merge rows by id. A list change needs a full snapshot, including for clients reconnecting later.
        self.run("update meta set lists_changed = ?1", [self.rev]).map(drop)
    }

    pub fn removing(&self, id: Id) -> Sql<Option<String>> {
        self.tx.query_row("select remove_key from project where id = ?1", [id], |r| r.get(0))
    }

    pub fn begin_removal(&self, id: Id, key: &str) -> Sql<()> {
        self.run("update project set remove_key = ?2 where id = ?1", params![id, key]).map(drop)
    }

    /// The intent survives a disconnected client or a core restart while the project's turns stop.
    pub fn finish_removal(&self, id: Id, key: &str) -> Sql<Did> {
        self.set_removed(id, true)?;
        let did = Did { rev: self.rev, id };
        self.answer(key, did.clone())?;
        Ok(did)
    }

    pub fn has_open_turn(&self, id: Id) -> Sql<bool> {
        let sql = "select exists(select 1 from turn t join session s on s.id = t.session
            join post p on p.id = s.post where p.project = ?1 and t.ended_at is null)";
        self.tx.query_row(sql, [id], |r| r.get(0))
    }

    pub fn busy_in(&self, project: Id) -> Sql<Vec<Session>> {
        let sql = format!("{SESSION} where s.post in (select id from post where project = ?1)");
        Ok(all(&self.tx, &sql, [project], session)?
            .into_iter()
            .filter(|s| matches!(s.state, SessionState::Working | SessionState::Queued))
            .collect())
    }

    pub fn project(&self, id: i64) -> Sql<Option<Project>> {
        self.one(&format!("{PROJECT} where id = ?1"), [id], project)
    }

    pub fn project_of_post(&self, post: i64) -> Sql<Option<Project>> {
        self.one(&format!("{PROJECT} where id = (select project from post where id = ?1)"), [post], project)
    }

    pub fn add_project(&self, name: &str, path: &str, sections: &[&str]) -> Sql<i64> {
        let sql = "insert into project (rev, name, path, sections) values (?1, ?2, ?3, ?4)";
        let id = self.insert(sql, params![self.rev, name, path, sections.join("\n")])?;
        self.remember_folder(Id(id), path)?;
        Ok(id)
    }

    /// Before folder monitoring, a missing working directory used up the engine's launch attempts.
    fn recover_launch_failures(&self, id: Id) -> Sql<()> {
        let sql = "update wake set tries = 0 where done = 0 and turn is null and tries > 0 and session in
            (select s.id from session s join post p on p.id = s.post where p.project = ?1 and p.closed_at is null)
            and (select ((error like 'starting claude:%' or error like '%starting quattro hold:%')
                and (error like '%(os error 2)' or error like '%(os error 3)' or error like '%(os error 267)'))
                or error like 'the piece''s folder:%cannot change to%'
                from turn t where t.session = wake.session and t.work is wake.work order by t.id desc limit 1)";
        self.run(sql, [id]).map(drop)
    }

    fn remember_folder(&self, id: Id, path: &str) -> Sql<()> {
        let identity = crate::folder::Identity::read(Path::new(path));
        let data = serde_json::to_string(&identity).expect("folder identity is serializable");
        self.run("update project set identity = ?2 where id = ?1", params![id, data]).map(drop)
    }

    pub fn folder_matches(&self, id: Id, path: &Path) -> Sql<bool> {
        let data: Option<String> =
            self.tx.query_row("select identity from project where id = ?1", [id], |r| r.get(0))?;
        Ok(data.as_deref().is_none_or(|s| {
            serde_json::from_str::<crate::folder::Identity>(s).is_ok_and(|identity| identity.matches(path))
        }))
    }

    /// The project whose folder is not in its place any more, but here.
    pub fn moved_to(&self, path: &Path) -> Sql<Option<Id>> {
        for project in self.projects()? {
            if Path::new(&project.path).is_dir() {
                continue;
            }
            let sql = "select identity from project where id = ?1";
            let data: Option<String> = self.tx.query_row(sql, [project.id], |r| r.get(0))?;
            let identity = data.and_then(|s| serde_json::from_str::<crate::folder::Identity>(&s).ok());
            if identity.is_some_and(|identity| identity.is(path)) {
                return Ok(Some(project.id));
            }
        }
        Ok(None)
    }

    pub fn refresh_folders(&self) -> Sql<()> {
        for project in self.projects()? {
            self.check_folder(&project)?;
        }
        Ok(())
    }

    pub fn check_folder(&self, project: &Project) -> Sql<bool> {
        let dir = Path::new(&project.path);
        let missing = !dir.is_dir() || !self.folder_matches(project.id, dir)?;
        if missing != project.missing {
            self.set_missing(project.id, missing)?;
            if !missing {
                self.remember_folder(project.id, &project.path)?;
            }
        }
        Ok(missing)
    }

    pub fn set_missing(&self, id: Id, missing: bool) -> Sql<()> {
        self.run("update project set rev = ?2, missing = ?3 where id = ?1", params![id, self.rev, missing])?;
        let posts = "select id from post where project = ?1";
        if missing {
            let sql = format!(
                "update turn set stop = 2 where stop = 0 and ended_at is null and session in
                (select id from session where post in ({posts}))"
            );
            self.run(&sql, [id])?;
        }
        self.run("update post set rev = ?2 where project = ?1 and closed_at is null", params![id, self.rev])?;
        self.run(&format!("update session set rev = ?2 where post in ({posts})"), params![id, self.rev]).map(drop)
    }

    pub fn move_project(&self, id: Id, name: &str, path: &str) -> Sql<()> {
        self.run("update project set path = ?2, name = ?3 where id = ?1", params![id, path, name])?;
        self.remember_folder(id, path)?;
        self.set_missing(id, false)
    }

    pub fn folders_of(&self, id: Id) -> Sql<Vec<(String, String)>> {
        let sql = "select w.folder, w.branch from work w join post p on p.id = w.post
                where p.project = ?1 and w.folder is not null
            union all select w.folder, w.branch from whole w join post p on p.id = w.post
                where p.project = ?1 and w.folder is not null";
        all(&self.tx, sql, [id], |r| Ok((r.get(0)?, r.get(1)?)))
    }

    pub fn member(&self, id: i64) -> Sql<Option<Member>> {
        self.one(&format!("{MEMBER} where id = ?1"), [id], member)
    }

    /// Who can be named in the post: the project's standing members and the post's own.
    pub fn members_of(&self, post: i64) -> Sql<Vec<Member>> {
        let sql = format!(
            "{MEMBER} where left_at is null and
                (post = ?1 or (post is null and project = (select project from post where id = ?1))) order by id"
        );
        all(&self.tx, &sql, [post], member)
    }

    /// Those, and whoever else wrote in the post or had a part in it.
    pub fn people(&self, post: i64) -> Sql<Vec<Member>> {
        let sql = format!(
            "{MEMBER} where post = ?1 or (post is null and project = (select project from post where id = ?1))
                or id = (select author from post where id = ?1) or id in (select author from comment where post = ?1)
                order by id"
        );
        all(&self.tx, &sql, [post], member)
    }

    /// The members that stay in the project.
    pub fn standing_members(&self, project: i64) -> Sql<Vec<Member>> {
        let sql = format!("{MEMBER} where project = ?1 and post is null and left_at is null order by id");
        all(&self.tx, &sql, [project], member)
    }

    /// What the boss says a standing member is.
    pub fn set_member(&self, id: i64, name: &str, role: &str, engine: Engine, model: Option<&str>) -> Sql<()> {
        let sql = "update member set rev = ?2, name = ?3, role = ?4, engine = ?5, model = ?6 where id = ?1";
        self.run(sql, params![id, self.rev, name, role, engine_name(engine), model]).map(drop)
    }

    /// The member is gone: its runs are to end, and nothing waits for it.
    pub fn leave(&self, id: i64) -> Sql<()> {
        self.run("update member set rev = ?2, left_at = ?3 where id = ?1", params![id, self.rev, self.now])?;
        self.run(
            "update turn set stop = 1 where ended_at is null and session in (select id from session where member = ?1)",
            [id],
        )?;
        for session in all(&self.tx, "select id from session where member = ?1", [id], |r| r.get::<_, i64>(0))? {
            self.run("update wake set done = 1 where session = ?1 and turn is null", [session])?;
            self.touch_session(session)?;
        }
        self.run(
            "update post set rev = ?2 where id in (select post from session where member = ?1)",
            params![id, self.rev],
        )
        .map(drop)
    }

    /// Posts the member has a part in that are not done.
    pub fn open_posts_of(&self, member: i64) -> Sql<Vec<i64>> {
        let sql = "select post.id from session s join post on post.id = s.post
            where s.member = ?1 and post.closed_at is null order by post.id";
        all(&self.tx, sql, [member], |r| r.get(0))
    }

    /// Whether anyone in the project but `me` has the name.
    pub fn name_taken(&self, project: i64, name: &str, me: Option<i64>) -> Sql<bool> {
        let sql = "select 1 from member where project = ?1 and name = ?2 and left_at is null and id is not ?3";
        Ok(self.one(sql, params![project, name, me], |_| Ok(()))?.is_some())
    }

    /// `post`: the one it is there for; `None`: it stays.
    pub fn add_member(&self, project: i64, post: Option<i64>, (name, form): (&str, &str), role: &str) -> Sql<i64> {
        self.insert(
            "insert into member (rev, project, name, form, engine, post, role) values (?1, ?2, ?3, ?4, 'claude', ?5, ?6)",
            params![self.rev, project, name, form, post, role],
        )
    }

    /// A post with its own moderator, a member there for this post only. The boss (`author` is `None`) has
    /// seen what they wrote.
    pub fn add_post(
        &self,
        key: &str,
        project: i64,
        (title, body): (&str, &str),
        author: Option<i64>,
        origin: Option<&Origin>,
    ) -> Sql<(i64, i64)> {
        let last = self.one("select max(n) from post where project = ?1", [project], |r| r.get::<_, Option<i64>>(0))?;
        let n = last.flatten().unwrap_or(0) + 1;
        let post = self.insert(
            "insert into post (rev, key, project, n, title, body, author, origin_post, origin_comment, created_at,
                active_at, seen_at) values (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10, ?11)",
            params![
                self.rev,
                key,
                project,
                n,
                title,
                body,
                author,
                origin.map(|o| o.post),
                origin.and_then(|o| o.comment),
                self.now,
                author.is_none().then_some(self.now)
            ],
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

    pub fn post_called(&self, project: i64, n: i64) -> Sql<Option<Post>> {
        self.one(&format!("{POST} where p.project = ?1 and p.n = ?2"), [project, n], post)
    }

    /// The project's other posts that are open, and those that were done last, newest first; joined ones left out.
    pub fn other_posts(&self, post_id: i64, (open, done): (i64, i64)) -> Sql<Vec<Post>> {
        let of = "p.project = (select project from post where id = ?1) and p.id <> ?1 and p.joined is null";
        let mut posts = all(
            &self.tx,
            &format!("{POST} where {of} and p.closed_at is null order by p.active_at desc, p.id desc limit ?2"),
            [post_id, open],
            post,
        )?;
        let sql =
            format!("{POST} where {of} and p.closed_at is not null order by p.closed_at desc, p.id desc limit ?2");
        posts.extend(all(&self.tx, &sql, [post_id, done], post)?);
        Ok(posts)
    }

    /// Posts that were split off from this one.
    pub fn split_off(&self, from: i64) -> Sql<Vec<Post>> {
        all(&self.tx, &format!("{POST} where p.origin_post = ?1 order by p.id"), [from], post)
    }

    /// The post whose moderator changes files in the project's own folder.
    pub fn works_there(&self, project: i64) -> Sql<Option<i64>> {
        self.one("select id from post where project = ?1 and works_there", [project], |r| r.get(0))
    }

    pub fn set_works_there(&self, post: i64, there: bool) -> Sql<()> {
        self.run("update post set works_there = ?2 where id = ?1", params![post, there]).map(drop)
    }

    /// Whether it waits for the project's folder.
    pub fn set_waits(&self, post: i64, waits: bool) -> Sql<()> {
        self.run("update post set waits = ?2 where id = ?1", params![post, waits])?;
        self.touch_post(post)
    }

    /// It waits neither for the project's folder nor for another post.
    pub fn waits_no_more(&self, post: i64) -> Sql<()> {
        self.set_waits(post, false)?;
        self.set_waits_on(post, None)
    }

    /// It needs what the other one is making; `None`: what no other one is.
    pub fn set_waits_on(&self, post: i64, other: Option<i64>) -> Sql<()> {
        self.run("update post set waits_on = ?2 where id = ?1", params![post, other])?;
        self.touch_post(post)
    }

    pub fn waits_on(&self, post: i64) -> Sql<Option<i64>> {
        Ok(self.one("select waits_on from post where id = ?1", [post], |r| r.get(0))?.flatten())
    }

    /// Whether the post waits for the other one, itself or through others: for what one makes, or for the
    /// project's folder.
    pub fn waits_through(&self, post: i64, other: i64) -> Sql<bool> {
        let sql = "with recursive way (id) as (select ?1 union
            select case when p.waits_on is not null then p.waits_on when p.waits then
                (select o.id from post o where o.project = p.project and o.works_there and o.id <> p.id) end
            from way join post p on p.id = way.id)
            select ?1 <> ?2 and exists (select 1 from way where id = ?2)";
        self.tx.query_row(sql, [post, other], |r| r.get(0))
    }

    pub fn who_waits_on(&self, post: i64) -> Sql<Vec<Post>> {
        all(&self.tx, &format!("{POST} where p.waits_on = ?1 order by p.id"), [post], self::post)
    }

    pub fn waiting_posts(&self, project: i64) -> Sql<Vec<Post>> {
        all(&self.tx, &format!("{POST} where p.project = ?1 and p.waits order by p.id"), [project], post)
    }

    /// `result`: solved with it; `None`: open again. (Solved once more, it is no news on the phone.)
    pub fn close_post(&self, post: i64, result: Option<&str>, todo: Option<&str>) -> Sql<()> {
        let sql = "update post set active_at = ?2, closed_at = case when ?3 is not null then ifnull(closed_at, ?3) end,
            result = ?4, todo = ?5, joined = null, newer = case when ?4 is null then newer end where id = ?1";
        self.run(sql, params![post, self.now, result.map(|_| self.now), result, todo])?;
        self.over(post, result.is_some())
    }

    /// What the solved post came to was changed by the other one of its project.
    pub fn set_newer(&self, post: i64, by: i64) -> Sql<()> {
        let sql = "update post set rev = ?3, newer = ?2 where id = ?1 and id <> ?2 and result is not null
            and project = (select project from post where id = ?2)";
        self.run(sql, params![post, by, self.rev]).map(drop)
    }

    /// The boss did what the solved post left to them.
    pub fn ticked(&self, post: i64) -> Sql<()> {
        self.run("update post set todo = null, rev = ?2 where id = ?1 and todo is not null", params![post, self.rev])
            .map(drop)
    }

    /// The post is done: the other one goes on with it.
    pub fn join_post(&self, post: i64, into: i64) -> Sql<()> {
        let sql =
            "update post set active_at = ?2, closed_at = ?2, result = null, todo = null, joined = ?3 where id = ?1";
        self.run(sql, params![post, self.now, into])?;
        self.over(post, true)
    }

    /// Nothing is asked in a post that is done, and nobody is stopped in it.
    fn over(&self, post: i64, done: bool) -> Sql<()> {
        if done {
            self.withdraw(post, None)?;
            self.go_on(post, None)?;
        }
        self.touch_post(post)
    }

    /// Nobody has anything to do in it any more, but for the session.
    pub fn forget_post(&self, post: i64, but: Option<i64>) -> Sql<()> {
        let sql = "select id from session where post = ?1 and id is not ?2";
        for session in all(&self.tx, sql, params![post, but], |r| r.get::<_, i64>(0))? {
            self.run("update wake set done = 1 where session = ?1 and turn is null", [session])?;
            self.run("update turn set stop = 1 where session = ?1 and ended_at is null", [session])?;
            self.touch_session(session)?;
        }
        self.touch_post(post)
    }

    /// Something happened in it that the boss wants to know.
    pub fn news(&self, post: i64) -> Sql<()> {
        self.run("update post set rev = ?2, news = 1 where id = ?1", params![post, self.rev]).map(drop)
    }

    /// The boss looked at it: nothing there is new, also when the clock was set back since.
    pub fn looked(&self, post: i64) -> Sql<()> {
        let sql = "update post set rev = ?2, news = 0,
            seen_at = max(?3, (select ifnull(max(created_at), 0) from comment where post = ?1)) where id = ?1";
        self.run(sql, params![post, self.rev, self.now]).map(drop)
    }

    /// The boss stops the post, or one piece: its runs are to end, and none starts until [`Tx::go_on`].
    pub fn stop(&self, post: i64, work: Option<i64>) -> Sql<()> {
        match work {
            Some(work) => {
                self.run("update work set held = 1 where id = ?1", [work])?;
                self.touch_work(work)?;
            }
            None => {
                self.run("update post set stopped = 1 where id = ?1", [post])?;
            }
        }
        self.end_runs(post, work)?;
        self.touch_waiting(post)?;
        self.touch_post(post)
    }

    /// The runs in the post are to end; `work`: only those about the piece.
    pub fn end_runs(&self, post: i64, work: Option<i64>) -> Sql<()> {
        let sql = "update turn set stop = 1 where ended_at is null and (?2 is null or work = ?2)
            and session in (select id from session where post = ?1)";
        self.run(sql, params![post, work]).map(drop)
    }

    /// What the boss stopped may go on: all of it, or the post and only this one of its pieces. Who waits for the
    /// service tries now.
    pub fn go_on(&self, post: i64, work: Option<i64>) -> Sql<()> {
        self.run("update post set stopped = 0 where id = ?1", [post])?;
        let sql = "update work set held = 0, rev = ?3 where post = ?1 and held = 1 and (?2 is null or id = ?2)";
        self.run(sql, params![post, work, self.rev])?;
        let sql =
            "update wake set away = 0, used_up = 0, until = null where until is not null and done = 0 and turn is null
            and (?2 is null or work = ?2) and session in (select id from session where post = ?1)";
        self.run(sql, params![post, work])?;
        self.count_anew(post)
    }

    /// Whatever failed in the post is tried again; `work`: only what is about the piece.
    pub fn try_again(&self, post: i64, work: Option<i64>) -> Sql<()> {
        let sql = "update wake set tries = 0 where done = 0 and turn is null and (?2 is null or work = ?2)
            and session in (select id from session where post = ?1)";
        self.run(sql, params![post, work])?;
        self.touch_waiting(post)?;
        self.touch_post(post)
    }

    /// Pieces the boss stopped.
    pub fn held(&self, post: i64) -> Sql<Vec<i64>> {
        all(&self.tx, "select id from work where post = ?1 and held = 1 and closed_at is null", [post], |r| r.get(0))
    }

    /// Of a post that nobody goes on with: whether the boss stopped it or a piece.
    pub fn stopped_by_boss(&self, post: i64) -> Sql<bool> {
        let stopped = self.one("select stopped from post where id = ?1", [post], |r| r.get(0))?.unwrap_or(false);
        Ok(stopped || !self.held(post)?.is_empty())
    }

    /// Whether its moderator can be woken because nobody goes on: it did not fail, was not woken for this just
    /// now, and the post may have more runs.
    pub fn can_be_told(&self, post: i64) -> Sql<bool> {
        let sql = "select turns < ?2 and not exists (select 1 from wake w join session s on s.id = w.session
                where s.post = post.id and s.member = post.moderator and w.done = 0)
            and (select w.why from wake w join session s on s.id = w.session where s.post = post.id
                order by w.id desc limit 1) is not 'idle' from post where id = ?1";
        Ok(self.one(sql, [post, model::MOST_TURNS], |r| r.get(0))?.unwrap_or(false))
    }

    /// Who failed in the post, and why.
    pub fn failed(&self, post: i64) -> Sql<Vec<(i64, String)>> {
        let sql = format!("{SESSION} where s.post = ?1 order by s.id");
        let sessions = all(&self.tx, &sql, [post], session)?;
        Ok(sessions.into_iter().filter_map(|s| Some((s.member.0, s.error?))).collect())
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

    /// The comments from the top down to this one.
    pub fn branch_to(&self, comment_id: i64) -> Sql<Vec<Comment>> {
        let sql = format!(
            "with recursive up (id) as (select ?1 union all
                select c.parent from comment c join up on c.id = up.id where c.parent is not null)
            {COMMENT} where id in up order by id"
        );
        all(&self.tx, &sql, [comment_id], comment)
    }

    // questions

    pub fn question(&self, id: i64) -> Sql<Option<Question>> {
        self.one(&format!("{QUESTION} where id = ?1"), [id], question)
    }

    pub fn questions(&self, post: i64) -> Sql<Vec<Question>> {
        all(&self.tx, &format!("{QUESTION} where post = ?1 order by id"), [post], question)
    }

    /// The comment becomes a question, in place of an open one about the same thing.
    pub fn add_question(&self, id: i64, post: i64, options: &[String], best: Option<i64>) -> Sql<()> {
        let work = self.about(id)?;
        for old in self.questions(post)?.iter().filter(|q| q.state == QuestionState::Open) {
            if old.work.map(|w| w.0) == work {
                self.close_question(old, None)?;
            }
        }
        let sql = "insert into question (id, rev, post, work, options, best) values (?1, ?2, ?3, ?4, ?5, ?6)";
        self.run(sql, params![id, self.rev, post, work, options.join("\n"), best])?;
        self.touch_about(post, work)
    }

    /// `answer`: the boss's comment, and the option it takes; `None`: it is not asked any more.
    pub fn close_question(&self, question: &Question, answer: Option<(i64, Option<i64>)>) -> Sql<()> {
        let state = if answer.is_some() { "answered" } else { "withdrawn" };
        let sql = "update question set rev = ?2, state = ?3, answer = ?4, picked = ?5 where id = ?1";
        self.run(sql, params![question.id, self.rev, state, answer.map(|a| a.0), answer.and_then(|a| a.1)])?;
        self.touch_about(question.post.0, question.work.map(|w| w.0))
    }

    /// Nothing is asked any more in the post, or about the piece.
    fn withdraw(&self, post: i64, work: Option<i64>) -> Sql<()> {
        for q in self.questions(post)? {
            if q.state == QuestionState::Open && (work.is_none() || q.work.map(|w| w.0) == work) {
                self.close_question(&q, None)?;
            }
        }
        Ok(())
    }

    fn touch_about(&self, post: i64, work: Option<i64>) -> Sql<()> {
        work.map_or(Ok(()), |w| self.touch_work(w))?;
        self.touch_post(post)
    }

    // pieces of work

    /// Whether the piece waits for others to be done.
    pub fn waits(&self, id: i64) -> Sql<bool> {
        let sql =
            "select 1 from needs join work b on b.id = needs.before where needs.work = ?1 and b.closed_at is null";
        Ok(self.one(sql, [id], |_| Ok(()))?.is_some())
    }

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
        let sql = "update work set closed_at = ?2, result = ?3, merged = ?4, dropped = ?5, held = 0 where id = ?1";
        self.run(sql, params![work.id, self.now, result, merged, dropped])?;
        self.withdraw(work.post.0, Some(work.id.0))?;
        self.touch_work(work.id.0)?;
        self.count_anew(work.post.0)?;
        let next = all(&self.tx, "select work from needs where before = ?1 order by work", [work.id], |r| r.get(0))?;
        let mut free = Vec::new();
        for id in next {
            self.touch_work(id)?;
            if !self.waits(id)? {
                free.extend(self.work(id)?.filter(|w| w.state != WorkState::Done));
            }
        }
        Ok(free)
    }

    pub(crate) fn save_merge(&self, post: i64, work: Option<i64>, hash: &str) -> Sql<()> {
        self.run("insert or ignore into change_merge(post,work,hash) values (?1,?2,?3)", params![post, work, hash])
            .map(drop)
    }

    pub(crate) fn change_merges(&self, post: i64, work: Option<i64>) -> Sql<Vec<String>> {
        all(
            &self.tx,
            "select hash from change_merge where post=?1 and work is ?2 order by rowid",
            params![post, work],
            |r| r.get(0),
        )
    }

    pub(crate) fn made_in_post(&self, post: i64) -> Sql<Vec<String>> {
        all(
            &self.tx,
            "select hash from made join session on session.id=made.session
            where session.post=?1 order by at, hash",
            [post],
            |r| r.get(0),
        )
    }

    pub(crate) fn trees_in_post(&self, post: i64) -> Sql<Vec<Tree>> {
        all(&self.tx, &format!("{TREE} and w.post=?1 order by w.id"), [post], tree)
    }

    pub(crate) fn dirty_start(&self, post: i64) -> Sql<Option<String>> {
        Ok(self
            .one("select coalesce(dirty_start,'[]') from post where id=?1 and works_there", [post], |r| r.get(0))?
            .flatten())
    }

    /// What was not committed in the project's folder when the post got one of its own.
    pub(crate) fn dirty_before(&self, post: i64) -> Sql<Option<String>> {
        Ok(self.one("select dirty_start from post where id=?1 and not works_there", [post], |r| r.get(0))?.flatten())
    }

    pub(crate) fn set_dirty_start(&self, post: i64, dirty: &str) -> Sql<()> {
        self.run("update post set dirty_start=?2 where id=?1", params![post, dirty]).map(drop)
    }

    pub fn tree(&self, work: i64) -> Sql<Option<Tree>> {
        self.one(&format!("{TREE} and w.id = ?1"), [work], tree)
    }

    /// Pieces that ended, whose folder is still there and nobody but the moderator is at.
    pub fn trees_left(&self) -> Sql<Vec<Tree>> {
        let sql = format!(
            "{TREE} and project.missing = 0 and w.closed_at is not null and w.folder is not null and not exists
                (select 1 from turn t join session s on s.id = t.session
                    where t.work = w.id and t.ended_at is null and s.member <> post.moderator) order by w.id"
        );
        all(&self.tx, &sql, [], tree)
    }

    /// Posts joined to this one that have a branch of their own: number, branch, and where that was to go.
    pub fn joined_here(&self, post: i64) -> Sql<Vec<(i64, String, String)>> {
        let sql =
            "select p.n, whole.branch, whole.base from whole join post p on p.id = whole.post where p.joined = ?1";
        all(&self.tx, sql, [post], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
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

    /// The branch and folder where the post's pieces come together, if it has one.
    pub fn whole(&self, post: i64) -> Sql<Option<Whole>> {
        self.one(&format!("{WHOLE} where whole.post = ?1"), [post], whole)
    }

    /// Of solved posts that nobody is at, with no folder of a piece left.
    pub fn wholes_left(&self) -> Sql<Vec<Whole>> {
        let sql = format!(
            "{WHOLE} where project.missing = 0 and post.closed_at is not null and whole.folder is not null
                and not exists (select 1 from work where work.post = post.id and work.folder is not null)
                and not exists (select 1 from turn t join session s on s.id = t.session
                    where s.post = post.id and t.ended_at is null)"
        );
        all(&self.tx, &sql, [], whole)
    }

    pub fn set_whole(&self, w: &Whole) -> Sql<()> {
        let sql = "insert or replace into whole (post, branch, base, folder) values (?1, ?2, ?3, ?4)";
        self.run(sql, params![w.post, w.branch, w.into, w.folder]).map(drop)
    }

    /// It is all in: more pieces in the post start another.
    pub fn whole_is_in(&self, post: i64) -> Sql<()> {
        self.run("delete from whole where post = ?1", [post]).map(drop)
    }

    /// What the branch changes.
    pub fn set_changes(&self, work: i64, changes: &Changes) -> Sql<()> {
        let files = i64::try_from(changes.paths.len()).unwrap_or(i64::MAX);
        let sql = "update work set files = ?2, added = ?3, removed = ?4, paths = ?5 where id = ?1";
        self.run(sql, params![work, files, changes.added, changes.removed, names(&changes.paths)])?;
        self.touch_work(work)
    }

    /// The session made this commit in the project's folder. One written in place of another counts only if that
    /// was the session's too: else it has files of somebody else's.
    pub fn add_commit(&self, session: i64, commit: &Commit, files: &[String]) -> Sql<()> {
        let known = |hash: &str| {
            self.one("select 1 from made where session = ?1 and hash = ?2", params![session, hash], |_| Ok(()))
        };
        if known(&commit.hash)?.is_some() {
            return Ok(());
        }
        if let Some(old) = &commit.instead_of {
            if known(old)?.is_none() {
                return Ok(());
            }
            self.run("delete from made where session = ?1 and hash = ?2", params![session, old])?;
        }
        let sql = "insert into made (session, hash, at, files) values (?1, ?2, ?3, ?4)";
        self.run(sql, params![session, commit.hash, commit.at * 1000, names(files)])?;
        self.touch_session(session)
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

    /// Its owner did the piece in another run (one the boss had stopped is waiting still): there is nothing to start.
    pub fn forget_start(&self, work: i64) -> Sql<()> {
        self.run("update wake set done = 1 where work = ?1 and why = 'starts' and turn is null and done = 0", [work])?;
        Ok(())
    }

    /// Nobody but the moderator has anything to do about the piece any more; their runs are to end.
    pub fn forget(&self, work: i64) -> Sql<()> {
        let sql = "select wake.session from wake join session s on s.id = wake.session join post on post.id = s.post
            where wake.work = ?1 and wake.done = 0 and s.member <> post.moderator group by wake.session";
        for session in all(&self.tx, sql, [work], |r| r.get::<_, i64>(0))? {
            self.run("update wake set done = 1 where work = ?1 and session = ?2 and done = 0", [work, session])?;
            self.run(
                "update turn set stop = 1 where work = ?1 and session = ?2 and ended_at is null",
                [work, session],
            )?;
            self.touch_session(session)?;
        }
        Ok(())
    }

    /// Sessions whose run is to end.
    pub fn to_stop(&self) -> Sql<Vec<i64>> {
        all(&self.tx, "select session from turn where ended_at is null and stop <> 0", [], |r| r.get(0))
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
        let sql = "select s.id, s.post, s.member, s.token, s.engine_ref, s.told, s.member = post.moderator,
                ifnull(s.engine, member.engine), s.cwd
            from session s join post on post.id = s.post join member on member.id = s.member where s.id = ?1";
        self.one(sql, [id], |r| {
            Ok(SessionInfo {
                id: r.get(0)?,
                post: r.get(1)?,
                member: r.get(2)?,
                token: r.get(3)?,
                engine_ref: r.get(4)?,
                cwd: r.get(8)?,
                told: r.get(5)?,
                moderates: r.get(6)?,
                engine: engine_called(&r.get::<_, String>(7)?),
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
        self.touch_session(session)?;
        self.run(
            "update post set rev = ?2 where id = (select post from session where id = ?1)",
            params![session, self.rev],
        )
        .map(drop)
    }

    /// What waits for the session about one thing and no run has yet.
    pub fn waiting(&self, session: i64, work: Option<i64>) -> Sql<Vec<Wake>> {
        let sql = "select id, comment, tries + away, why, cut, sent is not null from wake
            where session = ?1 and work is ?2 and done = 0 and turn is null order by id";
        let row = |r: &Row| {
            Ok(Wake {
                id: r.get(0)?,
                comment: r.get(1)?,
                tries: r.get(2)?,
                why: r.get(3)?,
                cut: r.get(4)?,
                maybe_seen: r.get(5)?,
            })
        };
        all(&self.tx, sql, params![session, work], row)
    }

    /// The session's own piece that its last run about it was stopped at, or broke off at.
    pub fn broken_off(&self, session: i64) -> Sql<Option<i64>> {
        let sql = "select w.work from wake w join work on work.id = w.work join session s on s.id = w.session
            where w.session = ?1 and w.done = 0 and w.turn is null and (w.cut or w.tries + w.away > 0)
                and work.owner = s.member and work.closed_at is null and work.held = 0 order by w.id limit 1";
        self.one(sql, [session], |r| r.get(0))
    }

    /// What was written to the session about the post itself is for its run about the piece.
    pub fn hear_at(&self, session: i64, work: i64) -> Sql<()> {
        let sql = "update wake set work = ?2 where session = ?1 and work is null and why = 'said'
            and comment is not null and done = 0 and turn is null";
        self.run(sql, [session, work]).map(drop)
    }

    /// Comments that wait for the session, or are on the way to a run whose engine did not take them yet: about the
    /// post itself or the piece, or (`None`) about anything in the post.
    pub fn unread(&self, session: i64, work: Option<i64>) -> Sql<Vec<(i64, i64)>> {
        let sql = "select id, comment from wake where session = ?1 and why in ('said', 'lost') and comment is not null
            and done = 0 and (turn is null or before is not null) and (?2 is null or work is null or work = ?2) order by id";
        all(&self.tx, sql, params![session, work], |r| Ok((r.get(0)?, r.get(1)?)))
    }

    /// The run was told of these another way.
    pub fn read(&self, session: i64, turn: i64, wakes: &[(i64, i64)]) -> Sql<()> {
        for (id, _) in wakes {
            self.run("update wake set turn = ?2, before = null, sent = null where id = ?1", [id, &turn])?;
        }
        self.touch_session(session)
    }

    /// Who but the session was written to by the boss and did not hear of it yet: member and comment. A run whose
    /// engine does not have it yet did not hear anything.
    pub fn boss_unread(&self, post: i64, but: Option<i64>) -> Sql<Vec<(i64, i64)>> {
        let sql = "select s.member, w.comment from wake w join session s on s.id = w.session
            left join turn t on t.id = w.turn where s.post = ?1
            and s.id is not ?2 and w.why in ('said', 'lost') and w.boss and w.comment is not null and w.done = 0
            and (t.id is null or not t.heard or w.before is not null) and w.tries < ?3 order by w.id";
        all(&self.tx, sql, params![post, but, model::TRIES], |r| Ok((r.get(0)?, r.get(1)?)))
    }

    /// What the boss said to the session and it failed with for good: it is not its own to deal with any more.
    pub fn give_up(&self, session: i64) -> Sql<Vec<i64>> {
        let failed = "session = ?1 and why = 'said' and boss and comment is not null and done = 0 and turn is null
            and not exists (select 1 from wake w where w.session = wake.session and w.work is wake.work
                and w.done = 0 and w.turn is null and w.tries < ?2)";
        let given = params![session, model::TRIES];
        let comments =
            all(&self.tx, &format!("select comment from wake where {failed} order by id"), given, |r| r.get(0))?;
        self.run(&format!("update wake set done = 1 where {failed}"), given)?;
        Ok(comments)
    }

    /// What was given up in the post: the comment, whose it was, and why it failed.
    pub fn given_up(&self, post: i64) -> Sql<Vec<(i64, i64, String)>> {
        let sql = "select w.comment, s.member, (select error from turn where session = s.id and error is not null
                order by id desc limit 1) as why
            from wake w join session s on s.id = w.session where s.post = ?1 and w.why = 'said' and w.boss
            and w.comment is not null and w.done = 1 and w.tries >= ?2 and why is not null order by w.id";
        all(&self.tx, sql, [post, model::TRIES], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
    }

    /// The session did what ends the post, or the piece: what its run heard about that is dealt with, however the
    /// run itself ends.
    pub fn dealt_with(&self, session: i64, work: Option<i64>) -> Sql<()> {
        let sql = "update wake set done = 1 where done = 0 and before is null and (?2 is null or work = ?2)
            and turn = (select id from turn where session = ?1 and ended_at is null)";
        self.run(sql, params![session, work]).map(drop)
    }

    /// The comment the run was last woken for; `None`: the post itself.
    pub fn woken_by(&self, turn: i64) -> Sql<Option<i64>> {
        let sql = "select comment from wake where turn = ?1 and before is null order by id desc limit 1";
        Ok(self.one(sql, [turn], |r| r.get(0))?.flatten())
    }

    /// Everything that waits for the session about one thing is this run's now.
    pub fn claim(&self, session: i64, work: Option<i64>, turn: i64) -> Sql<()> {
        let sql = "update wake set turn = ?3 where session = ?1 and work is ?2 and done = 0 and turn is null";
        self.run(sql, params![session, work, turn])?;
        self.touch_session(session)
    }

    /// These go to the session's run on the way; what the session is told with them it knows only once they are
    /// taken.
    pub fn on_the_way(&self, session: i64, work: Option<i64>, wakes: &[Wake]) -> Sql<()> {
        let before = self.seen(session, work)?.unwrap_or(0);
        for wake in wakes {
            self.run("update wake set before = ?2 where id = ?1", [wake.id, before])?;
        }
        Ok(())
    }

    /// What the run is given for these, so that the next core can look whether it came.
    pub fn sent(&self, wakes: &[Wake], text: &str) -> Sql<()> {
        for wake in wakes {
            self.run("update wake set sent = ?2 where id = ?1", params![wake.id, text])?;
        }
        Ok(())
    }

    /// What the run was given and its engine did not say it took, in order.
    pub fn not_taken(&self, turn: i64) -> Sql<Vec<Sent>> {
        let sql = "select id, sent from wake where turn = ?1 and done = 0 and before is not null order by id";
        let mut all_sent: Vec<Sent> = vec![];
        for (id, text) in all(&self.tx, sql, [turn], |r| Ok((r.get(0)?, r.get::<_, Option<String>>(1)?)))? {
            let Some(text) = text.filter(|t| !t.is_empty()) else {
                self.give_back(turn)?;
                return Ok(vec![]);
            };
            match all_sent.last_mut().filter(|s| s.text == text) {
                Some(same) => same.wakes.push(id),
                None => all_sent.push(Sent { wakes: vec![id], text }),
            }
        }
        Ok(all_sent)
    }

    /// The run's engine took these.
    pub fn taken(&self, turn: i64, wakes: &[i64]) -> Sql<()> {
        for id in wakes {
            self.run("update wake set before = null, sent = null where id = ?1 and turn = ?2", [id, &turn])?;
        }
        Ok(())
    }

    /// What the run's engine did not take waits again, as if the run never had it, but for `sent`.
    pub fn give_back(&self, turn: i64) -> Sql<()> {
        self.run(
            "update seen set comment = min(comment, (select min(before) from wake where turn = ?1))
                where exists (select 1 from turn t join wake w on w.turn = t.id where t.id = ?1
                    and w.before is not null and t.session = seen.session and ifnull(t.work, 0) = seen.work)",
            [turn],
        )?;
        let sql = "update wake set turn = null, before = null where turn = ?1 and done = 0 and before is not null";
        self.run(sql, [turn]).map(drop)
    }

    /// Who has something to do, is not running, did not fail with it, does not wait for the service, and is in a
    /// post that may go on.
    pub fn ready(&self) -> Sql<Vec<Ready>> {
        let sql = "select w.session, s.post, w.work, max(w.boss), s.member = post.moderator, min(w.id)
            from wake w join session s on s.id = w.session join post on post.id = s.post left join work on work.id = w.work
            where (select missing from listed_project where id = post.project and remove_key is null) = 0
                and w.done = 0 and w.turn is null and post.turns < ?2 and post.stopped = 0 and ifnull(work.held, 0) = 0
                and not exists (select 1 from turn t where t.session = w.session and t.ended_at is null)
            group by w.session, w.work having min(w.tries) < ?1 and max(ifnull(w.until, 0)) <= ?3 order by min(w.id)";
        all(&self.tx, sql, params![model::TRIES, model::MOST_TURNS, self.now], |r| {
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

    /// How long until the next of those who wait for the service may start; `None`: nobody waits for it. `looked`:
    /// when it was last looked who may start; whose time came since then may start at once.
    pub fn next_try(&self, looked: Ms) -> Sql<Option<Duration>> {
        let sql = "select min(until) from (select max(until) as until from wake
            where done = 0 and turn is null group by session, work) where until > ?1";
        let at = self.one(sql, [looked], |r| r.get::<_, Option<i64>>(0))?.flatten();
        Ok(at.map(|at| Duration::from_millis(u64::try_from(at - self.now.0).unwrap_or(0))))
    }

    #[cfg(test)]
    pub fn pauses_are_over(&self) -> Sql<()> {
        self.run("update wake set until = 0 where until is not null", []).map(drop)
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

    /// The engine that the run is about to start on.
    pub fn set_engine(&self, turn: i64, engine: Engine) -> Sql<()> {
        self.run("update turn set engine = ?2 where id = ?1", params![turn, engine_name(engine)]).map(drop)
    }

    /// Whether the session never had anything to do before the run it has now.
    pub fn first_run(&self, session: i64) -> Sql<bool> {
        let sql = "select 1 from turn where session = ?1 and ended_at is not null and origin is not null";
        Ok(self.one(sql, [session], |_| Ok(()))?.is_none())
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
    pub fn handed_over(
        &self,
        open: (i64, i64),
        (engine, engine_ref, cwd): (Engine, &str, &str),
        origin: i64,
        told: &str,
    ) -> Sql<()> {
        let (session, turn) = open;
        // in a conversation that is not the one before, it knows only what this run is about
        self.run(
            "delete from seen where session = ?1 and work <> (select ifnull(work, 0) from turn where id = ?2)
                and (select engine_ref from session where id = ?1) is not ?3",
            params![session, turn, engine_ref],
        )?;
        let sql = "update session set engine_ref = ?2, told = ?3, engine = ?4, cwd = ?5 where id = ?1";
        self.run(sql, params![session, engine_ref, told, engine_name(engine), cwd])?;
        self.run("update turn set origin = ?2 where id = ?1", [turn, origin]).map(drop)
    }

    /// The engine has what the run started with. ([`Tx::handed_over`] is written before it is given that.)
    pub fn heard(&self, turn: i64) -> Sql<()> {
        self.run("update turn set heard = 1 where id = ?1", [turn]).map(drop)
    }

    /// The run was stopped before its engine began: whatever it was told, it may not have heard, its rules included.
    pub fn never_began(&self, (session, turn): (i64, i64)) -> Sql<()> {
        self.run("update turn set origin = null where id = ?1", [turn])?;
        self.run("update session set told = null where id = ?1", [session]).map(drop)
    }

    /// What the run used so far.
    pub fn set_tokens(&self, (session, turn): (i64, i64), used: Tokens) -> Sql<()> {
        let sql = "update turn set input = ?2, cached = ?3, output = ?4 where id = ?1";
        self.run(sql, params![turn, used.input, used.cached, used.output])?;
        self.touch_session(session)
    }

    /// Whether what the run has is still to be dealt with once it was stopped: its post is open, and its member there.
    /// (Its piece may be done: what is asked about that later is to be answered all the same.)
    pub fn goes_on(&self, turn: i64) -> Sql<bool> {
        let sql = "select 1 from turn t join session s on s.id = t.session join post on post.id = s.post
            join member m on m.id = s.member where t.id = ?1 and post.closed_at is null and m.left_at is null";
        Ok(self.one(sql, [turn], |_| Ok(()))?.is_some())
    }

    /// Ended: what it had is done, or with an error waits again, one try less. What its engine did not take, and
    /// what a run had that was stopped, waits as before; for a stopped one not if what it is about is over or the
    /// member is gone. When the service was away it costs no try, but a pause.
    pub fn end_turn(&self, session: &SessionInfo, turn: i64, error: Option<(&str, Again)>) -> Sql<()> {
        let stop: i64 = self.one("select stop from turn where id = ?1", [turn], |r| r.get(0))?.unwrap_or(0);
        let stopped = stop != 0;
        if stop == 2 || error.is_some_and(|(_, again)| again == Again::Unstarted) {
            // Neither a missing folder nor an interrupted handoff consumes the post's turn budget.
            self.run("update post set turns = max(0, turns - 1) where id = ?1", [session.post])?;
        }
        if error.is_some_and(|(_, again)| again == Again::Unstarted) {
            self.never_began((session.id, turn))?;
        }
        let (error, again) = error.filter(|_| !stopped).map_or((None, Again::Once), |(e, again)| (Some(e), again));
        let cut = stopped && self.goes_on(turn)?;
        self.run("update turn set ended_at = ?2, error = ?3 where id = ?1", params![turn, self.now, error])?;
        if cut || !stopped {
            self.give_back(turn)?;
        }
        let gives_up =
            again != Again::Once && again != Again::Unstarted && !self.wait_for_service(session.post, turn, again)?;
        // what never reached the engine is not known
        self.run(
            "delete from seen where exists (select 1 from turn where id = ?1 and origin is null
                and session = seen.session and ifnull(work, 0) = seen.work)",
            [turn],
        )?;
        self.run(
            if cut {
                "update wake set turn = null, cut = 1 where turn = ?1 and done = 0"
            } else if error.is_none() {
                "update wake set done = 1 where turn = ?1"
            } else if gives_up {
                "update wake set turn = null, until = null, used_up = 0, tries = 2 where turn = ?1 and done = 0"
            } else if again != Again::Once {
                "update wake set turn = null where turn = ?1 and done = 0"
            } else {
                "update wake set turn = null, until = null, tries = tries + 1 where turn = ?1 and done = 0"
            },
            [turn],
        )?;
        self.touch_session(session.id)?;
        self.touch_post(session.post)
    }

    /// What the run had is not tried again before the service may be there. `false`: it was tried long enough.
    fn wait_for_service(&self, post: i64, turn: i64, again: Again) -> Sql<bool> {
        let sql = "update wake set away = away + 1, used_up = used_up + ?2 where turn = ?1 and done = 0";
        self.run(sql, params![turn, again == Again::UsedUp])?;
        let sql = "select ifnull(max(away), 1), ifnull(max(used_up), 1) from wake where turn = ?1 and done = 0";
        let (away, used_up) = self.one(sql, [turn], |r| Ok((r.get(0)?, r.get(1)?)))?.unwrap_or((1, 1));
        let pause = if again == Again::UsedUp { model::pause_used_up(used_up) } else { Some(model::pause(away)) };
        let Some(pause) = pause else { return Ok(false) };
        let mut until = self.now.0 + i64::try_from(pause.as_millis()).unwrap_or(0);
        if let Again::Quota(at) = again {
            until = until.max(at.0.saturating_add(QUOTA_IS_BACK));
        }
        self.run("update wake set until = ?2 where turn = ?1 and done = 0", [turn, until])?;
        // (a run that never got an answer is none of the many a post may have without the boss)
        let sql = "update post set turns = max(turns - 1, 0) where id = ?1
            and (select output from turn where id = ?2) = 0";
        self.run(sql, [post, turn])?;
        Ok(true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn members_comments_are_new_until_the_boss_looks() {
        let store = Store::memory();
        let comment = |post: i64, author: Option<i64>, at: i64| {
            let sql = "insert into comment (rev, key, post, author, body, created_at) values (1, '', ?1, ?2, 'x', ?3)";
            store.conn().execute(sql, params![post, author, at]).unwrap();
        };
        store
            .conn()
            .execute_batch(
                "insert into project (id,rev,name,path,sections) values (1, 1, 'p', '/p', '');
                insert into member (id, rev, project, name, form, engine) values (1, 1, 1, 'vic', 'coil', 'claude');
                insert into post (id, rev, key, project, n, title, body, moderator, created_at, active_at, seen_at)
                    values (1, 1, 'a', 1, 1, 'Seen', '', 1, 0, 0, 100), (2, 1, 'b', 1, 2, 'Never', '', 1, 0, 0, null);",
            )
            .unwrap();
        let fresh = || store.sync(&Watch::default()).unwrap().rows.post.iter().map(|p| p.fresh).collect::<Vec<_>>();
        assert_eq!(fresh(), [0, 0]);
        for (author, at) in [(Some(1), 99), (Some(1), 100), (Some(1), 101), (None, 102), (Some(1), 103)] {
            comment(1, author, at);
            comment(2, author, at);
        }
        assert_eq!(fresh(), [2, 4], "not the boss's own; all but those where they never looked");
        // also when the clock was ahead
        comment(1, Some(1), i64::MAX / 2);
        store.write(|tx| tx.looked(1)).unwrap();
        assert_eq!(fresh(), [0, 4]);
    }

    #[test]
    fn data_of_the_first_version_goes_on() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(SCHEMA).unwrap();
        conn.execute_batch(
            "insert into meta (id, db, token, rev) values (1, 'd', 't', 5);
            insert into project (id,rev,name,path,sections) values (1, 1, 'p', '/p', 'Question');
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
        assert_eq!(rows.post[0].seen_at, Some(rows.post[0].active_at), "nothing in it is new");
        assert_eq!(store.write(|tx| tx.ready()).unwrap().len(), 1);
    }

    #[test]
    fn an_upgrade_recovers_the_missing_working_directory_but_keeps_other_failures() {
        let conn = Connection::open_in_memory().unwrap();
        for step in &VERSIONS[..9] {
            conn.execute_batch(step).unwrap();
        }
        conn.execute_batch(
            "insert into meta (id, db, token, rev) values (1,'d','t',5);
            insert into project (id,rev,name,path,sections) values (1,1,'p','/missing-quattro-example','');
            insert into post (id,rev,key,project,n,title,body,created_at,active_at) values (1,2,'k',1,1,'t','',0,0);
            insert into member (id,rev,project,name,form,engine) values
                (1,1,1,'kai','coil','codex'), (2,1,1,'rex','coil','claude');
            insert into session (id,rev,post,member,token) values (1,3,1,1,'a'), (2,3,1,2,'b');
            insert into wake (session,tries) values (1,2), (2,2);
            insert into turn (session,started_at,ended_at,error) values
                (1,0,1,'starting Codex: starting quattro hold: No such file or directory (os error 2)'),
                (2,0,1,'invalid model');
            pragma user_version = 9;",
        )
        .unwrap();
        let store = Store::with(conn).unwrap();
        let tries = all(&store.conn(), "select tries from wake order by id", [], |r| r.get::<_, i64>(0)).unwrap();
        assert_eq!(tries, [0, 2]);
    }

    #[test]
    fn what_was_done_before_files_had_names_goes_on_without_them() {
        let conn = Connection::open_in_memory().unwrap();
        for step in &VERSIONS[..7] {
            conn.execute_batch(step).unwrap();
        }
        conn.execute_batch(
            "insert into meta (id, db, token, rev) values (1, 'd', 't', 5);
            insert into project (id,rev,name,path,sections) values (1, 1, 'p', '/p', 'Question');
            insert into post (id, rev, key, project, n, title, body, created_at, active_at, closed_at)
                values (1, 2, 'k', 1, 1, 'Title', 'Body', 0, 9, 9);
            insert into member (id, rev, project, name, form, engine, post) values (1, 2, 1, 'vic', 'coil', 'claude', 1);
            update post set moderator = 1;
            insert into session (id, rev, post, member, token) values (1, 3, 1, 1, 's');
            insert into comment (id, rev, key, post, body, created_at) values (1, 4, 'c', 1, 'Do it', 0), (2, 4, 'c', 1, 'It', 0);
            insert into work (id, rev, post, title, owner, said_done, closed_at, result, branch, base, files, merged)
                values (1, 4, 1, 'Part', 1, 6, 7, 'Works', 'post-1/1', 'main', 3, 1);
            insert into work (id, rev, post, title, owner) values (2, 4, 1, 'Next', 1);",
        )
        .unwrap();
        conn.pragma_update(None, "user_version", 7).unwrap();
        let store = Store::with(conn).unwrap();
        let rows = store.sync(&Watch { post: Some(Id(1)), ..Watch::default() }).unwrap().rows;
        let branch = rows.work[0].branch.clone().unwrap();
        assert_eq!((rows.work[0].done_at, branch.files, branch.paths.len()), (Some(Ms(7)), 3, 0));
        assert_eq!((rows.work[1].done_at, rows.post[0].done_at), (None, Some(Ms(9))));
        assert!(rows.session[0].changed.is_empty());
        assert_eq!(rows.post[0].todo, None);
        let changes = Changes { paths: (0..300).map(|n| format!("{n}.txt")).collect(), added: 1, removed: 0 };
        store.write(|tx| tx.set_changes(2, &changes)).unwrap();
        store.write(|tx| tx.set_branch(2, Some(("b", "main", "/w")))).unwrap();
        let branch = store.write(|tx| tx.work(2)).unwrap().unwrap().branch.unwrap();
        assert_eq!((branch.files, branch.paths.len()), (300, MOST_FILES), "the count is whole");
    }

    #[test]
    fn a_file_is_told_once_with_its_last_commit() {
        let changed = changed("5\nb\na\n\n9\na\n\n7");
        assert_eq!(changed.iter().map(|c| (&*c.path, c.at.0)).collect::<Vec<_>>(), [("b", 5), ("a", 9)]);
    }

    #[test]
    fn an_upgrade_keeps_a_copy_and_only_the_newest_two() {
        let home = tempfile::tempdir().unwrap();
        let file = home.path().join("quattro.db");
        let copies = || {
            let names = home.path().read_dir().unwrap().map(|e| e.unwrap().file_name().into_string().unwrap());
            let mut names: Vec<_> = names.filter(|n| n.contains("before") || n.contains("part")).collect();
            names.sort();
            names
        };
        let old = |version: usize| {
            let _ = std::fs::remove_file(&file);
            let conn = Connection::open(&file).unwrap();
            for step in &VERSIONS[..version] {
                conn.execute_batch(step).unwrap();
            }
            conn.execute("insert into meta (id, db, token) values (1, 'd', 't')", []).unwrap();
            conn.pragma_update(None, "user_version", i64::try_from(version).unwrap()).unwrap();
        };
        drop(Store::open(&file).unwrap());
        drop(Store::open(&file).unwrap());
        assert!(copies().is_empty(), "nothing to keep: new data, then nothing to upgrade");

        // a copy that was cut short is in nobody's way
        std::fs::write(home.path().join("quattro.backup.part"), "half").unwrap();
        for version in 1..=3 {
            old(version);
            drop(Store::open(&file).unwrap());
            std::thread::sleep(Duration::from_millis(20));
        }
        assert_eq!(copies(), ["quattro.before-upgrade-from-2.db", "quattro.before-upgrade-from-3.db"]);

        let copy = Connection::open(home.path().join("quattro.before-upgrade-from-3.db")).unwrap();
        let version: i64 = copy.pragma_query_value(None, "user_version", |r| r.get(0)).unwrap();
        let db: String = copy.query_row("select db from meta", [], |r| r.get(0)).unwrap();
        assert_eq!((version, db.as_str()), (3, "d"));

        // an upgrade that fails costs no older copy
        old(4);
        Connection::open(&file).unwrap().execute_batch("alter table wake rename to gone").unwrap();
        assert!(Store::open(&file).is_err());
        let names = [2, 3, 4].map(|n| format!("quattro.before-upgrade-from-{n}.db"));
        assert_eq!(copies(), names);
        Connection::open(&file).unwrap().execute_batch("alter table gone rename to wake").unwrap();
        drop(Store::open(&file).unwrap());
        assert_eq!(copies(), names[1..], "the oldest goes once the upgrade is through");
    }

    #[test]
    fn two_that_open_the_same_old_data_at_once_keep_a_copy_of_it_as_it_was() {
        for _ in 0..5 {
            let home = tempfile::tempdir().unwrap();
            let file = home.path().join("quattro.db");
            let conn = Connection::open(&file).unwrap();
            conn.pragma_update(None, "journal_mode", "wal").unwrap();
            conn.execute_batch(SCHEMA).unwrap();
            conn.execute("insert into meta (id, db, token) values (1, 'd', 't')", []).unwrap();
            conn.pragma_update(None, "user_version", 1).unwrap();
            drop(conn);
            let start = std::sync::Barrier::new(4);
            std::thread::scope(|s| {
                for _ in 0..4 {
                    s.spawn(|| {
                        start.wait();
                        Store::open(&file).unwrap();
                    });
                }
            });
            let copy = Connection::open(home.path().join("quattro.before-upgrade-from-1.db")).unwrap();
            let version: i64 = copy.pragma_query_value(None, "user_version", |r| r.get(0)).unwrap();
            assert_eq!(version, 1);
        }
    }

    #[test]
    fn without_a_copy_there_is_no_upgrade() {
        let home = tempfile::tempdir().unwrap();
        let file = home.path().join("quattro.db");
        let conn = Connection::open(&file).unwrap();
        conn.execute_batch(SCHEMA).unwrap();
        conn.pragma_update(None, "user_version", 1).unwrap();
        // (a folder in its place cannot be removed as a file)
        std::fs::create_dir(home.path().join("quattro.backup.part")).unwrap();
        assert!(Store::open(&file).is_err());
        let version: i64 = conn.pragma_query_value(None, "user_version", |r| r.get(0)).unwrap();
        assert_eq!(version, 1);
    }
}
