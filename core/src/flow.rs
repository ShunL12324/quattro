//! The rules: who may do what, and who is woken by it. Each act is one write.

use crate::contract::*;
use crate::model::{self, Who};
use crate::store::{Ready, SessionInfo, Store, Tx, Wake, Why};

/// What a new project's posts can be filed under (the app shows these in its own language).
const SECTIONS: [&str; 5] = ["Feature", "Issue", "Design", "Discussion", "Question"];

#[derive(Debug)]
pub enum Error {
    Refused(Refused),
    /// Quattro's own trouble, not the request's.
    Broken(anyhow::Error),
}

impl From<rusqlite::Error> for Error {
    fn from(e: rusqlite::Error) -> Self {
        Self::Broken(e.into())
    }
}

impl From<anyhow::Error> for Error {
    fn from(e: anyhow::Error) -> Self {
        Self::Broken(e)
    }
}

pub fn refuse(code: Refusal, message: impl Into<String>) -> Error {
    Error::Refused(Refused { code, message: message.into() })
}

/// Does what is asked, once: the same key again gets the first answer. (What a piece's owner and moderator
/// do with its branch is in `pieces`.)
pub fn act(store: &Store, who: Who, request: &Request) -> Result<Did, Error> {
    let key = request.key.trim();
    if key.is_empty() {
        return Err(refuse(Refusal::Invalid, "no key"));
    }
    store.write(|tx| {
        if let Some(did) = tx.answered(key)? {
            return Ok(did);
        }
        let me = asking(tx, who)?;
        let id = match &request.act {
            Act::Project { path } => {
                only_boss(&me)?;
                project(tx, path)?
            }
            Act::Post { project, body, origin: _ } => {
                only_boss(&me)?;
                new_post(tx, key, project.0, body)?
            }
            Act::Say { post, parent, body } => say(tx, key, me.as_ref(), post.0, parent.map(|p| p.0), body)?,
            Act::Title { post, title, section } => {
                moderates(tx, &me, post.0)?;
                name_post(tx, post.0, title, section.as_deref())?
            }
            Act::Solve { post, result, title, section, body } => {
                moderates(tx, &me, post.0)?;
                solve(tx, key, me.as_ref(), post.0, (result, title.as_deref(), section.as_deref(), body.as_deref()))?
            }
            Act::Join { .. }
            | Act::Seen { .. }
            | Act::Stop { .. }
            | Act::Resume { .. }
            | Act::Answer { .. }
            | Act::Ask { .. }
            | Act::Withdraw { .. }
            | Act::Member { .. }
            | Act::Leave { .. } => return Err(refuse(Refusal::Invalid, "this comes with step 3")),
            Act::Start { post, title, body, owner, helpers, after } => {
                moderates(tx, &me, post.0)?;
                start(tx, key, me.as_ref(), post.0, (title, body), (owner, helpers), after)?
            }
            Act::Hire { post, name, role, stay } => {
                moderates(tx, &me, post.0)?;
                hire(tx, post.0, name, role, *stay)?
            }
            Act::Drop { work, result } => {
                let piece = the_work(tx, work.0)?;
                moderates(tx, &me, piece.post.0)?;
                not_over(&piece)?;
                tx.forget(work.0)?;
                finish(tx, &piece, &one_line(result)?, (false, true))?;
                work.0
            }
            Act::Branch { .. } | Act::Done { .. } | Act::Merge { .. } => {
                return Err(refuse(Refusal::Invalid, "this needs the project's folder"));
            }
        };
        let did = Did { rev: tx.rev, id: Id(id) };
        tx.answer(key, did.clone())?;
        Ok(did)
    })
}

/// The session that asks; `None`: the boss.
pub fn asking(tx: &Tx, who: Who) -> Result<Option<SessionInfo>, Error> {
    match who {
        Who::Boss => Ok(None),
        Who::Session(id) => tx.session(id)?.map(Some).ok_or_else(|| refuse(Refusal::Unknown, "this session is over")),
    }
}

fn only_boss(me: &Option<SessionInfo>) -> Result<(), Error> {
    if me.is_some() { Err(refuse(Refusal::NotAllowed, "only the boss does this")) } else { Ok(()) }
}

fn the_post(tx: &Tx, id: i64) -> Result<Post, Error> {
    tx.post(id)?.ok_or_else(|| refuse(Refusal::NotFound, format!("no post {id}")))
}

pub fn the_work(tx: &Tx, id: i64) -> Result<Work, Error> {
    tx.work(id)?.ok_or_else(|| refuse(Refusal::NotFound, format!("no piece of work {id}")))
}

fn not_over(work: &Work) -> Result<(), Error> {
    if work.state == WorkState::Done {
        return Err(refuse(Refusal::Conflict, format!("piece {} is done; more to do is a new piece", work.id.0)));
    }
    Ok(())
}

/// The piece, when the session is its owner's and can do something about it.
pub fn owns(tx: &Tx, me: &Option<SessionInfo>, work: i64) -> Result<Work, Error> {
    let piece = the_work(tx, work)?;
    if !me.as_ref().is_some_and(|me| me.post == piece.post.0 && me.member == piece.owner.0) {
        return Err(refuse(Refusal::NotAllowed, format!("only the owner of piece {work} does this")));
    }
    not_over(&piece)?;
    if piece.state == WorkState::Waiting {
        let message = format!("piece {work} waits for others; you are woken when it can start");
        return Err(refuse(Refusal::Conflict, message));
    }
    Ok(piece)
}

pub fn moderates(tx: &Tx, me: &Option<SessionInfo>, post: i64) -> Result<(), Error> {
    let there = the_post(tx, post)?;
    match me {
        Some(me) if me.post == post && there.moderator.0 == me.member => Ok(()),
        _ => Err(refuse(Refusal::NotAllowed, "only the post's moderator does this")),
    }
}

fn text(s: &str) -> Result<&str, Error> {
    match s.trim() {
        "" => Err(refuse(Refusal::Invalid, "the text is empty")),
        s => Ok(s),
    }
}

/// A text for one line: its line breaks become spaces.
pub fn one_line(s: &str) -> Result<String, Error> {
    Ok(text(s)?.split_whitespace().collect::<Vec<_>>().join(" "))
}

fn project(tx: &Tx, path: &str) -> Result<i64, Error> {
    let not_there = || refuse(Refusal::Invalid, format!("there is no folder {path}"));
    let real = std::fs::canonicalize(text(path)?).map_err(|_| not_there())?;
    if !real.is_dir() {
        return Err(not_there());
    }
    let path = model::plain_path(&real);
    let same = |p: &str| if cfg!(windows) { p.to_lowercase() == path.to_lowercase() } else { p == path };
    if let Some(there) = tx.projects()?.into_iter().find(|p| same(&p.path)) {
        return Ok(there.id.0);
    }
    let name = real.file_name().map_or_else(|| path.clone(), |n| n.to_string_lossy().into_owned());
    Ok(tx.add_project(&name, &path, &SECTIONS)?)
}

fn new_post(tx: &Tx, key: &str, project: i64, body: &str) -> Result<i64, Error> {
    let body = text(body)?;
    if tx.project(project)?.is_none() {
        return Err(refuse(Refusal::NotFound, format!("no project {project}")));
    }
    let (post, moderator) = tx.add_post(key, project, &model::plain_line(body, 120), body)?;
    let session = tx.session_in(post, moderator)?;
    tx.add_wake(session, None, Why::Said, true)?;
    Ok(post)
}

fn say(tx: &Tx, key: &str, me: Option<&SessionInfo>, post: i64, parent: Option<i64>, body: &str) -> Result<i64, Error> {
    let there = the_post(tx, post)?;
    let answered = match parent {
        Some(id) => Some(tx.comment(id)?.ok_or_else(|| refuse(Refusal::NotFound, format!("no comment {id}")))?),
        None => None,
    };
    if answered.is_some_and(|c| c.post.0 != post) {
        return Err(refuse(Refusal::Invalid, format!("comment {} is in another post", parent.unwrap_or(0))));
    }
    let Some(me) = me else {
        let id = speak(tx, key, None, post, parent, body)?;
        if there.state == PostState::Done {
            tx.close_post(post, None)?;
        }
        tx.count_anew(post)?;
        return Ok(id);
    };
    if me.post != post {
        return Err(refuse(Refusal::NotAllowed, "you are in another post"));
    }
    // it answers what woke it unless it says otherwise
    let parent = match (parent, tx.open_turn(me.id)?) {
        (None, Some((turn, _))) => tx.woken_by(turn)?,
        _ => parent,
    };
    speak(tx, key, Some(me), post, parent, body)
}

/// The comment, and those it wakes.
fn speak(
    tx: &Tx,
    key: &str,
    me: Option<&SessionInfo>,
    post: i64,
    parent: Option<i64>,
    body: &str,
) -> Result<i64, Error> {
    let turn = me.map_or(Ok(None), |me| tx.open_turn(me.id))?.map(|t| t.0);
    let id = tx.add_comment(key, post, parent, (me.map(|m| m.member), turn), text(body)?)?;
    for member in woken(tx, me.map(|m| m.member), post, parent, body)? {
        wake(tx, post, member, id, Why::Said, me.is_none())?;
    }
    Ok(id)
}

/// Who a comment wakes: whoever it names, but for its author; else, when it is the boss's, whom it answers.
fn woken(tx: &Tx, author: Option<i64>, post: i64, parent: Option<i64>, body: &str) -> Result<Vec<i64>, Error> {
    let names = model::named(body);
    let there = tx.members_of(post)?;
    let named: Vec<i64> =
        there.iter().filter(|m| names.contains(&m.name) && Some(m.id.0) != author).map(|m| m.id.0).collect();
    if !named.is_empty() || author.is_some() {
        return Ok(named);
    }
    let answered = match parent {
        // the comment that is a piece of work: its owner; any other: its author
        Some(id) => match tx.work(id)? {
            Some(piece) => Some(piece.owner),
            None => tx.comment(id)?.and_then(|c| c.author),
        },
        None => None,
    };
    Ok(vec![answered.unwrap_or(the_post(tx, post)?.moderator).0])
}

/// The member is to look at the comment. An owner who said that its piece is done is at it again.
fn wake(tx: &Tx, post: i64, member: i64, comment: i64, why: Why, boss: bool) -> Result<(), Error> {
    if let Some(piece) = tx.about(comment)?.map_or(Ok(None), |w| tx.work(w))?
        && piece.state == WorkState::Review
        && piece.owner.0 == member
    {
        tx.set_done(piece.id.0, None)?;
    }
    let session = tx.session_in(post, member)?;
    Ok(tx.add_wake(session, Some(comment), why, boss)?)
}

type Solved<'a> = (&'a str, Option<&'a str>, Option<&'a str>, Option<&'a str>);

fn solve(
    tx: &Tx,
    key: &str,
    me: Option<&SessionInfo>,
    post: i64,
    (result, title, section, body): Solved,
) -> Result<i64, Error> {
    let open: Vec<String> =
        tx.works(post)?.iter().filter(|w| w.state != WorkState::Done).map(|w| w.id.0.to_string()).collect();
    if !open.is_empty() {
        let message = format!("not done yet: piece {}; merge or drop what is left first", open.join(", "));
        return Err(refuse(Refusal::Conflict, message));
    }
    if let Some(body) = body {
        // it answers what woke the moderator; what ends a piece's turn is about the whole post
        let turn = me.map_or(Ok(None), |me| tx.open_turn(me.id))?;
        let parent = match turn {
            Some((turn, None)) => tx.woken_by(turn)?,
            _ => None,
        };
        speak(tx, key, me, post, parent, body)?;
    }
    if title.is_some() || section.is_some() {
        let title = title.map_or_else(|| the_post(tx, post).map(|p| p.title), |t| Ok(t.to_string()))?;
        name_post(tx, post, &title, section)?;
    }
    tx.close_post(post, Some(&one_line(result)?))?;
    Ok(post)
}

/// The member of the post, or of the project, with this name.
fn member_called(tx: &Tx, there: &[Member], post: &Post, name: &str) -> Result<i64, Error> {
    let name = name.trim().trim_start_matches('@').to_lowercase();
    let Some(member) = there.iter().find(|m| m.name == name) else {
        let known: Vec<&str> = there.iter().filter(|m| m.id != post.moderator).map(|m| &*m.name).collect();
        let known = if known.is_empty() { "nobody yet, hire someone".into() } else { known.join(", ") };
        return Err(refuse(Refusal::NotFound, format!("no member {name}; there are: {known}")));
    };
    if member.id == post.moderator {
        let name = tx.member(post.moderator.0)?.map(|m| m.name).unwrap_or_default();
        return Err(refuse(Refusal::Invalid, format!("{name} moderates: the pieces are for others")));
    }
    Ok(member.id.0)
}

fn start(
    tx: &Tx,
    key: &str,
    me: Option<&SessionInfo>,
    post: i64,
    (title, body): (&str, &str),
    (owner, helpers): (&str, &[String]),
    after: &[Id],
) -> Result<i64, Error> {
    let there = the_post(tx, post)?;
    if there.state == PostState::Done {
        return Err(refuse(Refusal::Conflict, "this post is solved"));
    }
    let (title, body, members) = (one_line(title)?, text(body)?, tx.members_of(post)?);
    let owner = member_called(tx, &members, &there, owner)?;
    let mut looking_on = Vec::new();
    for name in helpers {
        let helper = member_called(tx, &members, &there, name)?;
        if helper != owner && !looking_on.contains(&helper) {
            looking_on.push(helper);
        }
    }
    let mut first: Vec<Id> = Vec::new();
    for id in after {
        if the_work(tx, id.0)?.post.0 != post {
            return Err(refuse(Refusal::Invalid, format!("piece {} is in another post", id.0)));
        }
        if !first.contains(id) {
            first.push(*id);
        }
    }
    let turn = me.map_or(Ok(None), |me| tx.open_turn(me.id))?.map(|t| t.0);
    // (whoever it names is not woken: its owner is, when it can start)
    let id = tx.add_comment(key, post, None, (me.map(|m| m.member), turn), body)?;
    tx.add_work(id, post, &title, owner, &looking_on, &first)?;
    if the_work(tx, id)?.state == WorkState::Doing {
        wake(tx, post, owner, id, Why::Starts, false)?;
    }
    Ok(id)
}

fn hire(tx: &Tx, post: i64, name: &str, role: &str, stay: bool) -> Result<i64, Error> {
    let project = the_post(tx, post)?.project.0;
    let (name, role) = (name.trim(), one_line(role)?);
    if !model::is_name(name) {
        let message = "a name is one lowercase word of letters, digits and -, up to 24, and starts with a letter";
        return Err(refuse(Refusal::Invalid, message));
    }
    if tx.name_taken(project, name)? {
        return Err(refuse(Refusal::Conflict, format!("{name} is taken in this project; choose another name")));
    }
    let there = tx.members_of(post)?;
    let form = model::free_form(&there.iter().map(|m| &*m.form).collect::<Vec<_>>());
    Ok(tx.add_member(project, (!stay).then_some(post), (name, form), &role)?)
}

/// The piece the session's run is about. Named under the post itself, a member means its only open one.
pub fn its_piece(tx: &Tx, session: i64) -> Result<i64, Error> {
    let none = "this turn is about the post itself, not about a piece of work; ask the moderator which piece it is";
    let none = || refuse(Refusal::Invalid, none);
    let (_, work) = tx.open_turn(session)?.ok_or_else(none)?;
    if let Some(work) = work {
        return Ok(work);
    }
    let me = tx.session(session)?.ok_or_else(none)?;
    let works = tx.works(me.post)?;
    let mut mine = works.iter().filter(|w| w.owner.0 == me.member && w.state != WorkState::Done);
    match (mine.next(), mine.next()) {
        (Some(only), None) => Ok(only.id.0),
        _ => Err(none()),
    }
}

/// The piece ends, and those that waited only for it start. `how`: merged, dropped.
fn finish(tx: &Tx, work: &Work, result: &str, how: (bool, bool)) -> Result<(), Error> {
    for next in tx.close_work(work, result, how)? {
        wake(tx, next.post.0, next.owner.0, next.id.0, Why::Starts, false)?;
    }
    Ok(())
}

/// The owner says that the piece is done. `review`: it has a branch to merge first.
pub fn done(tx: &Tx, work: &Work, result: &str, review: bool) -> Result<(), Error> {
    let result = one_line(result)?;
    if review {
        tx.set_done(work.id.0, Some(&result))?;
    } else {
        finish(tx, work, &result, (false, false))?;
    }
    wake(tx, work.post.0, the_post(tx, work.post.0)?.moderator.0, work.id.0, Why::Done, false)
}

/// The piece's branch is in.
pub fn merged(tx: &Tx, work: &Work) -> Result<(), Error> {
    finish(tx, work, work.result.as_deref().unwrap_or_default(), (true, false))
}

fn name_post(tx: &Tx, post: i64, title: &str, section: Option<&str>) -> Result<i64, Error> {
    let project = the_post(tx, post)?.project;
    let sections = tx.project(project.0)?.map(|p| p.sections).unwrap_or_default();
    if let Some(s) = section
        && !sections.iter().any(|there| there == s)
    {
        return Err(refuse(Refusal::Invalid, format!("no section {s}; there are: {}", sections.join(", "))));
    }
    tx.set_title(post, &one_line(title)?, section)?;
    Ok(post)
}

// ---------------------------------------------------------------- runs

/// A run that just started, or took more: what it is to be told is read in the same write.
pub struct Given {
    pub turn: i64,
    pub session: SessionInfo,
    /// The piece the run is about; `None`: the post itself.
    pub work: Option<i64>,
    pub wakes: Vec<Wake>,
}

pub fn begin(tx: &Tx, ready: &Ready) -> rusqlite::Result<Option<Given>> {
    let Some(session) = tx.session(ready.session)? else { return Ok(None) };
    let wakes = tx.waiting(session.id, ready.work)?;
    let turn = tx.add_turn(&session, ready.work)?;
    Ok(Some(Given { turn, session, work: ready.work, wakes }))
}

/// What came for a session while it runs, about the same thing; the run has it from now on. The rest
/// waits for the next run.
pub fn take(tx: &Tx, session: i64) -> rusqlite::Result<Option<Given>> {
    let (Some(info), Some((turn, work))) = (tx.session(session)?, tx.open_turn(session)?) else { return Ok(None) };
    let wakes = tx.waiting(session, work)?;
    if wakes.is_empty() {
        return Ok(None);
    }
    tx.claim(session, work, turn)?;
    Ok(Some(Given { turn, session: info, work, wakes }))
}

/// The run is over. `unread`: wake-ups it had taken but could not pass on.
pub fn end(store: &Store, session: i64, turn: i64, unread: &[i64], error: Option<&str>) -> Result<(), Error> {
    store.write(|tx| {
        let Some(session) = tx.session(session)? else { return Ok(()) };
        let work = tx.open_turn(session.id)?.and_then(|t| t.1);
        tx.give_back(unread)?;
        tx.end_turn(&session, turn, error)?;
        // a piece that nobody goes on with is the moderator's to look at
        if let Some(work) = work.map_or(Ok(None), |w| tx.work(w))?
            && work.state == WorkState::Doing
            && !session.moderates
            && !tx.in_hand(work.id.0)?
        {
            let moderator = the_post(tx, session.post)?.moderator;
            wake(tx, session.post, moderator.0, work.id.0, Why::Stuck, false)?;
        }
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::schedule;

    struct Bench {
        store: Store,
        _dir: tempfile::TempDir,
        project: i64,
    }

    fn ask(key: &str, act: Act) -> Request {
        Request { key: key.into(), act }
    }

    fn bench() -> Bench {
        let (store, dir) = (Store::memory(), tempfile::tempdir().unwrap());
        let path = dir.path().to_string_lossy().into_owned();
        let project = act(&store, Who::Boss, &ask("p", Act::Project { path })).unwrap().id.0;
        Bench { store, _dir: dir, project }
    }

    impl Bench {
        fn boss(&self, key: &str, what: Act) -> Did {
            act(&self.store, Who::Boss, &ask(key, what)).unwrap()
        }

        fn post(&self) -> i64 {
            self.boss("post", Act::Post { project: Id(self.project), body: "How long?\nmore".into(), origin: None })
                .id
                .0
        }

        fn code(&self, who: Who, what: Act) -> Refusal {
            match act(&self.store, who, &ask("refused", what)) {
                Err(Error::Refused(r)) => r.code,
                other => panic!("{other:?}"),
            }
        }

        fn see(&self, post: i64) -> Sync {
            self.store.sync(&Watch { post: Some(Id(post)), ..Watch::default() }).unwrap()
        }

        fn start(&self) -> Vec<Given> {
            schedule::start(&self.store, 3).unwrap()
        }
    }

    #[test]
    fn a_session_knows_only_what_its_conversation_was_told() {
        let b = bench();
        let post = b.post();
        let run = b.start().remove(0);
        let id = run.session.id;
        let seen = |work| b.store.write(|tx| tx.seen(id, work)).unwrap();
        let tell = |comment| b.store.write(|tx| tx.set_seen(id, None, comment)).unwrap();
        // the engine never had it
        tell(0);
        end(&b.store, id, run.turn, &[], Some("no engine")).unwrap();
        assert_eq!(seen(None), None);

        let run = b.start().remove(0);
        tell(0);
        b.store.write(|tx| tx.handed_over((id, run.turn), "one", 0, "")).unwrap();
        b.store.write(|tx| tx.set_seen(id, Some(7), 9)).unwrap();
        b.store.write(|tx| tx.handed_over((id, run.turn), "one", 5, "")).unwrap();
        assert_eq!((seen(None), seen(Some(7))), (Some(0), Some(9)));
        // its conversation was gone: another one, told only of the post itself
        b.store.write(|tx| tx.handed_over((id, run.turn), "two", 0, "")).unwrap();
        assert_eq!((seen(None), seen(Some(7))), (Some(0), None));
        end(&b.store, id, run.turn, &[], Some("it broke")).unwrap();
        assert_eq!(seen(None), Some(0), "told, whatever came of it");
        assert_eq!(b.see(post).rows.session.len(), 1);
    }

    fn solve(post: i64, result: &str) -> Act {
        Act::Solve { post: Id(post), result: result.into(), title: None, section: None, body: None }
    }

    fn say(post: i64, parent: Option<i64>, body: &str) -> Act {
        Act::Say { post: Id(post), parent: parent.map(Id), body: body.into() }
    }

    #[test]
    fn a_key_known_already_answers_as_the_first_time() {
        let b = bench();
        let post = b.post();
        let first = b.boss("k", say(post, None, "one"));
        b.boss("other", say(post, None, "two"));
        assert_eq!(b.boss("k", say(post, None, "one")), first);
        assert_eq!(b.see(post).rows.comment.len(), 2);
        // a refused one is not remembered: sent again, it is tried again
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("later").to_string_lossy().into_owned();
        let retried = ask("r", Act::Project { path: path.clone() });
        assert!(act(&b.store, Who::Boss, &retried).is_err());
        std::fs::create_dir(&path).unwrap();
        assert!(act(&b.store, Who::Boss, &retried).is_ok());
        // a folder that is a project already
        let path = b.store.sync(&Watch::default()).unwrap().rows.project[0].path.clone();
        assert_eq!(b.boss("again", Act::Project { path }).id.0, b.project);
    }

    #[test]
    fn an_act_is_written_whole_or_not_at_all() {
        let b = bench();
        let before = b.see(0).rev;
        let did =
            b.boss("post", Act::Post { project: Id(b.project), body: "**How** long?\nmore".into(), origin: None });
        assert_eq!(did.rev, Rev(before.0 + 1));
        let all = b.see(did.id.0);
        let post = &all.rows.post[0];
        assert_eq!((post.n, post.title.as_str(), post.state), (1, "How long?", PostState::Doing));
        assert_eq!(all.rows.session[0].state, SessionState::Queued);
        // every row it made has its rev
        let member = all.rows.member.iter().find(|m| m.id == post.moderator).unwrap();
        assert_eq!((member.post, member.rev), (Some(did.id), did.rev));
        assert_eq!((post.rev, all.rows.session[0].rev, all.rev), (did.rev, did.rev, did.rev));
        // a failure after the first of its writes leaves nothing behind
        let failed: Result<(), Error> = b.store.write(|tx| {
            tx.add_post("x", b.project, "t", "b")?;
            Err(refuse(Refusal::Invalid, "late"))
        });
        assert!(failed.is_err());
        assert_eq!(b.see(did.id.0), all);
    }

    #[test]
    fn a_reader_gets_only_what_changed() {
        let b = bench();
        let post = b.post();
        let all = b.see(post);
        assert!(all.reset);
        let watch = Watch { db: Some(all.db.clone()), since: all.rev, post: Some(Id(post)), post_since: all.rev };
        let none = b.store.sync(&watch).unwrap();
        assert!(!none.reset && none.rows == Rows::default());
        b.boss("s", say(post, None, "more"));
        let some = b.store.sync(&watch).unwrap();
        assert_eq!((some.rows.post.len(), some.rows.comment.len(), some.rows.member.len()), (1, 1, 0));
        assert_eq!(some.rows.post[0].last, Some(Line { by: None, text: "more".into() }));
        // another post opened later starts from nothing
        let other = Watch { post_since: Rev(0), ..watch };
        assert_eq!(b.store.sync(&other).unwrap().rows.session.len(), 1);
    }

    #[test]
    fn who_may_do_what() {
        let b = bench();
        let post = b.post();
        let mine = Who::Session(b.see(post).rows.session[0].id.0);
        let second = b.boss("p2", Act::Post { project: Id(b.project), body: "Another".into(), origin: None }).id;
        let title = |title: &str, section: Option<&str>| Act::Title {
            post: Id(post),
            title: title.into(),
            section: section.map(Into::into),
        };
        assert_eq!(b.code(Who::Boss, title("t", None)), Refusal::NotAllowed);
        assert_eq!(b.code(Who::Boss, solve(post, "r")), Refusal::NotAllowed);
        assert_eq!(b.code(mine, solve(second.0, "r")), Refusal::NotAllowed);
        assert_eq!(b.code(mine, say(second.0, None, "hi")), Refusal::NotAllowed);
        assert_eq!(
            b.code(mine, Act::Post { project: Id(b.project), body: "x".into(), origin: None }),
            Refusal::NotAllowed
        );
        assert_eq!(b.code(mine, title("t", Some("nowhere"))), Refusal::Invalid);
        assert_eq!(b.code(Who::Boss, say(99, None, "hi")), Refusal::NotFound);
        assert_eq!(b.code(Who::Boss, say(post, Some(99), "hi")), Refusal::NotFound);
        assert_eq!(b.code(Who::Boss, say(post, None, "  ")), Refusal::Invalid);
        assert_eq!(b.code(Who::Boss, Act::Project { path: "/not/there".into() }), Refusal::Invalid);
        act(&b.store, mine, &ask("t", title(" Length\nof a post ", Some("Question")))).unwrap();
        let p = b.see(post).rows.post.remove(0);
        assert_eq!((p.title.as_str(), p.section.as_deref()), ("Length of a post", Some("Question")));
    }

    #[test]
    fn asked_answered_solved_and_opened_again() {
        let b = bench();
        let post = b.post();
        let given = b.start().remove(0);
        let me = Who::Session(given.session.id);
        let row = b.see(post).rows;
        assert_eq!((row.session[0].state, row.post[0].working.len()), (SessionState::Working, 1));
        let first = act(&b.store, me, &ask("a", say(post, None, "8000"))).unwrap().id;
        act(&b.store, me, &ask("b", solve(post, "8000"))).unwrap();
        end(&b.store, given.session.id, given.turn, &[], None).unwrap();
        let row = b.see(post).rows;
        assert_eq!((row.post[0].state, row.post[0].working.len()), (PostState::Done, 0));
        assert_eq!(row.session[0].state, SessionState::Resting);
        // the boss answers the moderator's comment: open again, and the answer goes under the boss's
        let boss = b.boss("c", say(post, Some(first.0), "And a title?")).id;
        let row = b.see(post).rows;
        assert_eq!((row.post[0].state, row.post[0].result.clone()), (PostState::Doing, None));
        assert_eq!(b.start().len(), 1);
        let answer = act(&b.store, me, &ask("d", say(post, None, "60"))).unwrap().id;
        assert_eq!(b.see(post).rows.comment.iter().find(|c| c.id == answer).unwrap().parent, Some(boss));
    }

    #[test]
    fn a_quick_answer_comes_whole_or_not_at_all() {
        let b = bench();
        let post = b.post();
        let given = b.start().remove(0);
        let me = Who::Session(given.session.id);
        let whole = |section: &str| Act::Solve {
            post: Id(post),
            result: "8000".into(),
            title: Some("Length".into()),
            section: Some(section.into()),
            body: Some("8000 characters".into()),
        };
        let before = b.see(post);
        assert_eq!(b.code(me, whole("nowhere")), Refusal::Invalid);
        assert_eq!(b.see(post), before);
        let did = act(&b.store, me, &ask("w", whole("Question"))).unwrap();
        // sent again, it is done once
        assert_eq!(act(&b.store, me, &ask("w", whole("Question"))).unwrap(), did);
        assert_eq!((did.id, did.rev), (Id(post), Rev(before.rev.0 + 1)));
        let rows = b.see(post).rows;
        let p = &rows.post[0];
        assert_eq!((p.title.as_str(), p.section.as_deref(), p.state), ("Length", Some("Question"), PostState::Done));
        assert_eq!(p.result.as_deref(), Some("8000"));
        let said: Vec<_> = rows.comment.iter().map(|c| (c.key.as_str(), c.body.as_str(), c.rev)).collect();
        assert_eq!(said, [("w", "8000 characters", did.rev)]);
        // asked on: the answer goes under the question, the name stays
        end(&b.store, given.session.id, given.turn, &[], None).unwrap();
        let more = b.boss("more", say(post, None, "And a title?")).id;
        b.start();
        let next = Act::Solve {
            post: Id(post),
            result: "60".into(),
            title: None,
            section: None,
            body: Some("60 characters".into()),
        };
        act(&b.store, me, &ask("n", next)).unwrap();
        let rows = b.see(post).rows;
        assert_eq!((rows.post[0].title.as_str(), rows.comment.last().unwrap().parent), ("Length", Some(more)));
        assert_eq!(rows.post[0].state, PostState::Done);
    }

    #[test]
    fn a_failed_run_is_tried_once_more_then_waits_for_the_boss() {
        let b = bench();
        let post = b.post();
        let state = || {
            let s = b.see(post).rows.session.remove(0);
            (s.state, s.error)
        };
        let first = b.start().remove(0);
        assert_eq!(first.wakes[0].tries, 0);
        // read while it runs: the run has it, it is not done
        b.boss("s", say(post, None, "and this"));
        let more = b.store.write(|tx| take(tx, first.session.id)).unwrap().unwrap();
        assert_eq!(more.wakes.len(), 1);
        end(&b.store, first.session.id, first.turn, &[], Some("broke")).unwrap();
        assert_eq!(state(), (SessionState::Queued, None));
        let second = b.start().remove(0);
        assert_eq!(second.wakes.iter().map(|w| w.tries).collect::<Vec<_>>(), [1, 1], "nothing read is lost");
        end(&b.store, second.session.id, second.turn, &[], Some("broke again")).unwrap();
        assert_eq!(state(), (SessionState::Failed, Some("broke again".into())));
        assert!(b.start().is_empty());
        // the next comment starts it again, with all of it
        b.boss("t", say(post, None, "try again"));
        assert_eq!(state().0, SessionState::Queued);
        assert_eq!(b.start().remove(0).wakes.len(), 3);
    }

    #[test]
    fn what_a_run_could_not_pass_on_waits_for_the_next() {
        let b = bench();
        let post = b.post();
        let run = b.start().remove(0);
        b.boss("s", say(post, None, "too late for this one"));
        let more = b.store.write(|tx| take(tx, run.session.id)).unwrap().unwrap();
        end(&b.store, run.session.id, run.turn, &[more.wakes[0].id], None).unwrap();
        let next = b.start().remove(0);
        assert_eq!((next.wakes.len(), next.wakes[0].tries), (1, 0));
    }

    #[test]
    fn tokens_add_up_over_runs() {
        let b = bench();
        let post = b.post();
        for (key, output) in [("x", 5), ("y", 7)] {
            let run = b.start().remove(0);
            let used = Tokens { input: 1, cached: 100, output };
            b.store.write(|tx| tx.set_tokens((run.session.id, run.turn), used)).unwrap();
            end(&b.store, run.session.id, run.turn, &[], None).unwrap();
            b.boss(key, say(post, None, "next"));
        }
        assert_eq!(b.see(post).rows.session[0].tokens, Tokens { input: 2, cached: 200, output: 12 });
    }

    // ---------------------------------------------------------------- pieces of work

    /// A post whose moderator runs, with kai (standing) and rex (a helper) there.
    struct Split {
        b: Bench,
        post: i64,
        moderator: Who,
        turn: i64,
    }

    fn split() -> Split {
        let b = bench();
        let post = b.post();
        let given = b.start().remove(0);
        let s = Split { b, post, moderator: Who::Session(given.session.id), turn: given.turn };
        s.ask(Act::Hire { post: Id(post), name: "kai".into(), role: "backend".into(), stay: true });
        s.ask(Act::Hire { post: Id(post), name: "rex".into(), role: "tests".into(), stay: false });
        s
    }

    impl Split {
        fn by(&self, who: Who, what: Act) -> Id {
            act(&self.b.store, who, &ask(&crate::store::random(), what)).unwrap().id
        }

        fn ask(&self, what: Act) -> Id {
            self.by(self.moderator, what)
        }

        fn piece(&self, title: &str, owner: &str, after: &[Id]) -> Id {
            self.ask(Act::Start {
                post: Id(self.post),
                title: title.into(),
                body: format!("Do it, and ask @rex about {title}."),
                owner: owner.into(),
                helpers: vec!["@rex".into(), "kai".into()],
                after: after.to_vec(),
            })
        }

        /// The moderator's run ends, so that its wake-ups show.
        fn rest(&self) {
            let Who::Session(id) = self.moderator else { return };
            end(&self.b.store, id, self.turn, &[], None).unwrap();
        }

        /// Who has something waiting: name, why, about which piece.
        fn waiting(&self) -> Vec<(String, Why, Option<i64>)> {
            self.b
                .store
                .write(|tx| {
                    let mut all = Vec::new();
                    for r in tx.ready()? {
                        let member = tx.session(r.session)?.unwrap().member;
                        let name = tx.member(member)?.unwrap().name;
                        all.extend(tx.waiting(r.session, r.work)?.iter().map(|w| (name.clone(), w.why, r.work)));
                    }
                    Ok::<_, rusqlite::Error>(all)
                })
                .unwrap()
        }

        /// The run that starts for the member.
        fn run(&self, name: &str) -> Given {
            let given = self.b.store.write(|tx| {
                for r in tx.ready()? {
                    let member = tx.session(r.session)?.unwrap().member;
                    if tx.member(member)?.unwrap().name == name {
                        return begin(tx, &r);
                    }
                }
                Ok(None)
            });
            given.unwrap().unwrap()
        }

        fn end(&self, given: &Given, error: Option<&str>) {
            end(&self.b.store, given.session.id, given.turn, &[], error).unwrap();
        }

        fn work(&self, id: Id) -> Work {
            self.b.see(self.post).rows.work.into_iter().find(|w| w.id == id).unwrap()
        }

        fn done(&self, id: Id, review: bool) {
            self.b.store.write(|tx| done(tx, &the_work(tx, id.0)?, "It works", review)).unwrap();
        }
    }

    fn is(name: &str, why: Why, work: Option<Id>) -> (String, Why, Option<i64>) {
        (name.into(), why, work.map(|w| w.0))
    }

    #[test]
    fn a_piece_goes_from_its_start_to_the_next() {
        let s = split();
        let first = s.piece("Store", "@kai", &[]);
        let second = s.piece("Tests", "rex", &[first, first]);
        s.rest();
        // its owner alone, whoever its text names; the second one waits
        assert_eq!(s.waiting(), [is("kai", Why::Starts, Some(first))]);
        let w = s.work(second);
        assert_eq!((w.state, &w.after[..], w.helpers.len()), (WorkState::Waiting, &[first][..], 1));
        let helpers: Vec<Id> = s.work(first).helpers;
        assert_eq!(helpers, [w.owner], "an owner does not look on");
        assert_eq!(s.b.see(s.post).rows.post[0].work, [WorkState::Doing, WorkState::Waiting]);

        let kai = s.run("kai");
        let session = s.b.see(s.post).rows.session.into_iter().find(|x| x.id.0 == kai.session.id).unwrap();
        assert_eq!((session.state, session.work), (SessionState::Working, Some(first)));
        // what it says hangs below its piece and wakes nobody
        let said = s.by(Who::Session(kai.session.id), say(s.post, None, "Done, tests pass"));
        assert_eq!(s.work(first).last.unwrap().text, "Done, tests pass");
        assert!(s.waiting().is_empty());
        assert_eq!(s.b.see(s.post).rows.comment.iter().find(|c| c.id == said).unwrap().parent, Some(first));

        s.done(first, true);
        let w = s.work(first);
        assert_eq!((w.state, w.result.as_deref()), (WorkState::Review, Some("It works")));
        s.end(&kai, None);
        assert_eq!(s.waiting(), [is("vic", Why::Done, Some(first))]);
        // not while a piece is open
        assert_eq!(s.b.code(s.moderator, solve(s.post, "r")), Refusal::Conflict);

        let vic = s.run("vic");
        s.b.store.write(|tx| merged(tx, &the_work(tx, first.0)?)).unwrap();
        s.end(&vic, None);
        assert_eq!(s.waiting(), [is("rex", Why::Starts, Some(second))]);
        let rex = s.run("rex");
        s.done(second, false);
        s.end(&rex, None);
        assert_eq!(s.waiting(), [is("vic", Why::Done, Some(second))]);
        // the answer that ends the post is on the post itself, not below the last piece
        s.run("vic");
        s.ask(Act::Solve {
            post: Id(s.post),
            result: "Both".into(),
            title: None,
            section: None,
            body: Some("All there".into()),
        });
        let rows = s.b.see(s.post).rows;
        assert_eq!((rows.comment.last().unwrap().parent, rows.post[0].state), (None, PostState::Done));
        assert_eq!(rows.post[0].work, [WorkState::Done, WorkState::Done]);
    }

    #[test]
    fn who_a_comment_wakes() {
        let s = split();
        let piece = s.piece("Store", "kai", &[]);
        let kai = s.run("kai");
        let kais = s.by(Who::Session(kai.session.id), say(s.post, None, "Is it bytes?"));
        s.end(&kai, None);
        s.rest();
        let vic = s.run("vic");
        s.end(&vic, None);
        let wakes = |parent: Option<Id>, body: &str| {
            s.b.boss(&crate::store::random(), say(s.post, parent.map(|p| p.0), body));
            let names: Vec<String> = s.waiting().into_iter().map(|w| w.0).collect();
            for name in &names {
                s.end(&s.run(name), None);
            }
            // (kai's runs end with the piece not done: the moderator hears of that)
            while s.waiting().iter().any(|w| w.1 == Why::Stuck) {
                s.end(&s.run("vic"), None);
            }
            names
        };
        assert_eq!(wakes(None, "Go on"), ["vic"]);
        assert_eq!(wakes(Some(kais), "Characters"), ["kai"], "whose comment it answers");
        assert_eq!(wakes(Some(piece), "In a file"), ["kai"], "the piece's owner, not the moderator who wrote it");
        assert_eq!(wakes(Some(kais), "@rex which?"), ["rex"], "whom it names instead");
        assert_eq!(wakes(None, "@kai and @rex: `@vic`"), ["kai", "rex"]);
        assert_eq!(wakes(None, "@boss @nobody"), ["vic"]);
        // a member: only whom it names, and never itself
        s.b.boss("again", say(s.post, Some(kais.0), "Go on"));
        let kai = s.run("kai");
        s.by(Who::Session(kai.session.id), say(s.post, None, "I, @kai, ask @rex and @boss"));
        assert_eq!(s.waiting(), [is("rex", Why::Said, Some(piece))]);
    }

    #[test]
    fn a_standing_member_is_brought_in_by_its_name() {
        let s = split();
        s.rest();
        let other = s.b.boss("p2", Act::Post { project: Id(s.b.project), body: "Another".into(), origin: None }).id.0;
        let named = s.b.boss("s2", say(other, None, "@kai @rex look")).id.0;
        let rows = s.b.see(other).rows;
        // (rex is there for the first post only)
        assert_eq!((rows.session.len(), rows.session[1].state), (2, SessionState::Queued));
        assert_eq!(s.waiting().last(), Some(&("kai".into(), Why::Said, None)), "{named}");
    }

    #[test]
    fn a_run_is_about_one_piece() {
        let s = split();
        let (first, second) = (s.piece("Store", "kai", &[]), s.piece("Tests", "kai", &[]));
        let kai = s.run("kai");
        assert_eq!((kai.work, kai.wakes.len()), (Some(first.0), 1));
        s.b.boss("a", say(s.post, Some(second.0), "And this"));
        s.b.boss("b", say(s.post, Some(first.0), "And that"));
        // on the way it gets only what is about the first
        let more = s.b.store.write(|tx| take(tx, kai.session.id)).unwrap().unwrap();
        assert_eq!((more.work, more.wakes.len()), (Some(first.0), 1));
        assert!(s.b.store.write(|tx| take(tx, kai.session.id)).unwrap().is_none());
        s.end(&kai, None);
        let next = s.run("kai");
        assert_eq!((next.work, next.wakes.len()), (Some(second.0), 2));
    }

    #[test]
    fn a_piece_that_nobody_goes_on_with_comes_to_the_moderator() {
        let s = split();
        let piece = s.piece("Store", "kai", &[]);
        s.rest();
        // someone was asked: it goes on
        let kai = s.run("kai");
        s.by(Who::Session(kai.session.id), say(s.post, None, "@rex which file?"));
        s.end(&kai, None);
        assert_eq!(s.waiting(), [is("rex", Why::Said, Some(piece))]);
        // the one asked names nobody
        s.end(&s.run("rex"), None);
        assert_eq!(s.waiting(), [is("vic", Why::Stuck, Some(piece))]);
        let vic = s.run("vic");
        s.by(s.moderator, say(s.post, None, "@kai go on"));
        s.end(&vic, None);
        // a run that breaks is tried again; the second time the moderator hears of it
        s.end(&s.run("kai"), Some("broke"));
        assert_eq!(s.waiting(), [is("kai", Why::Said, Some(piece))]);
        s.end(&s.run("kai"), Some("broke"));
        assert_eq!(s.waiting(), [is("vic", Why::Stuck, Some(piece))]);
        let failed = s.b.see(s.post).rows.session.into_iter().find(|x| x.id.0 == kai.session.id).unwrap();
        assert_eq!((failed.state, failed.error.as_deref()), (SessionState::Failed, Some("broke")));
    }

    #[test]
    fn a_piece_to_be_merged_is_under_way_again_when_its_owner_is_woken() {
        let s = split();
        let piece = s.piece("Store", "kai", &[]);
        let kai = s.run("kai");
        s.done(piece, true);
        s.end(&kai, None);
        s.by(s.moderator, say(s.post, Some(piece.0), "@rex look"));
        assert_eq!(s.work(piece).state, WorkState::Review);
        s.by(s.moderator, say(s.post, Some(piece.0), "@kai one more thing"));
        let w = s.work(piece);
        assert_eq!((w.state, w.result), (WorkState::Doing, None));
        // done stays done
        s.done(piece, false);
        s.by(s.moderator, say(s.post, Some(piece.0), "@kai and?"));
        assert_eq!(s.work(piece).state, WorkState::Done);
        let kai = Who::Session(kai.session.id);
        let over = s.b.store.write(|tx| owns(tx, &asking(tx, kai)?, piece.0).map(drop));
        assert!(matches!(over, Err(Error::Refused(r)) if r.code == Refusal::Conflict));
    }

    #[test]
    fn a_dropped_piece_ends_for_all_but_the_moderator() {
        let s = split();
        let first = s.piece("Store", "kai", &[]);
        let second = s.piece("Tests", "rex", &[first]);
        let kai = s.run("kai");
        s.b.boss("more", say(s.post, Some(first.0), "@kai @rex and?"));
        s.ask(Act::Drop { work: first, result: "Not needed".into() });
        assert_eq!(s.b.store.write(|tx| tx.to_stop()).unwrap(), [kai.session.id]);
        s.end(&kai, None);
        s.rest();
        assert_eq!(s.waiting(), [is("rex", Why::Starts, Some(second))]);
        let w = s.work(first);
        assert_eq!((w.state, w.result.as_deref()), (WorkState::Done, Some("Not needed")));
        assert_eq!(s.b.code(s.moderator, Act::Drop { work: first, result: "r".into() }), Refusal::Conflict);
    }

    #[test]
    fn who_is_asked_about_a_dropped_piece_may_answer() {
        let s = split();
        let piece = s.piece("Store", "kai", &[]);
        let kai = s.run("kai");
        s.ask(Act::Drop { work: piece, result: "Not needed".into() });
        s.end(&kai, None);
        // (times are in milliseconds)
        std::thread::sleep(std::time::Duration::from_millis(5));
        s.b.boss("why", say(s.post, Some(piece.0), "@kai why not?"));
        assert_eq!(s.run("kai").work, Some(piece.0));
        assert!(s.b.store.write(|tx| tx.to_stop()).unwrap().is_empty());
    }

    #[test]
    fn an_owner_named_under_the_post_goes_on_with_its_only_open_piece() {
        let s = split();
        let first = s.piece("Store", "kai", &[]);
        let run = s.run("kai");
        let its = || s.b.store.write(|tx| its_piece(tx, run.session.id)).ok();
        assert_eq!(its(), Some(first.0));
        s.end(&run, None);
        assert_eq!(its(), None, "it does not run");
        s.b.boss("also", say(s.post, None, "@kai this as well"));
        assert_eq!(s.run("kai").work, None);
        assert_eq!(its(), Some(first.0));
        let second = s.piece("Tests", "kai", &[]);
        assert_eq!(its(), None, "which of the two?");
        s.done(first, false);
        assert_eq!(its(), Some(second.0));
    }

    #[test]
    fn after_forty_runs_a_post_waits_for_the_boss() {
        let s = split();
        let piece = s.piece("Store", "kai", &[]);
        s.rest();
        for _ in 0..model::MOST_TURNS - 1 {
            let name = s.waiting().remove(0).0;
            let run = s.run(&name);
            if name == "vic" {
                s.by(s.moderator, say(s.post, Some(piece.0), "@kai go on"));
            }
            s.end(&run, None);
        }
        assert!(s.waiting().is_empty());
        let halted =
            |s: &Split| s.b.see(s.post).rows.session.iter().filter(|x| x.state == SessionState::Halted).count();
        assert_eq!(halted(&s), 1);
        s.b.boss("on", say(s.post, None, "Go on"));
        assert_eq!((halted(&s), s.waiting().len()), (0, 2));
    }

    #[test]
    fn what_is_refused() {
        let s = split();
        let piece = s.piece("Store", "kai", &[]);
        let waits = s.piece("Tests", "rex", &[piece]);
        let kai = Who::Session(s.run("kai").session.id);
        let hire = |name: &str| Act::Hire { post: Id(s.post), name: name.into(), role: "x".into(), stay: false };
        let start = |owner: &str, after: Vec<Id>| Act::Start {
            post: Id(s.post),
            title: "t".into(),
            body: "b".into(),
            owner: owner.into(),
            helpers: vec![],
            after,
        };
        for (who, what, code) in [
            (s.moderator, hire("Two words"), Refusal::Invalid),
            (s.moderator, hire("kai"), Refusal::Conflict),
            (kai, hire("mia"), Refusal::NotAllowed),
            (Who::Boss, start("kai", vec![]), Refusal::NotAllowed),
            (kai, start("kai", vec![]), Refusal::NotAllowed),
            (s.moderator, start("nobody", vec![]), Refusal::NotFound),
            (s.moderator, start("vic", vec![]), Refusal::Invalid),
            (s.moderator, start("kai", vec![Id(999)]), Refusal::NotFound),
            (kai, Act::Drop { work: piece, result: "r".into() }, Refusal::NotAllowed),
        ] {
            assert_eq!(s.b.code(who, what.clone()), code, "{what:?}");
        }
        let owns = |who: Who, work: Id| match s.b.store.write(|tx| owns(tx, &asking(tx, who)?, work.0).map(drop)) {
            Ok(()) => None,
            Err(Error::Refused(r)) => Some(r.code),
            Err(e) => panic!("{e:?}"),
        };
        assert_eq!((owns(kai, piece), owns(s.moderator, piece)), (None, Some(Refusal::NotAllowed)));
        s.b.boss("s", say(s.post, Some(waits.0), "@rex early"));
        let rex = Who::Session(s.run("rex").session.id);
        assert_eq!(owns(rex, waits), Some(Refusal::Conflict), "it waits for another");
    }
}
