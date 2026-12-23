//! The rules: who may do what, and who is woken by it. Each act is one write.

use crate::contract::*;
use crate::model::{self, Who};
use crate::store::{SessionInfo, Store, Tx, Wake};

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

pub fn refuse(code: Refusal, message: impl Into<String>) -> Error {
    Error::Refused(Refused { code, message: message.into() })
}

/// Does what is asked, once: the same key again gets the first answer.
pub fn act(store: &Store, who: Who, request: &Request) -> Result<Did, Error> {
    let key = request.key.trim();
    if key.is_empty() {
        return Err(refuse(Refusal::Invalid, "no key"));
    }
    store.write(|tx| {
        if let Some(did) = tx.answered(key)? {
            return Ok(did);
        }
        let me = match who {
            Who::Boss => None,
            Who::Session(id) => Some(tx.session(id)?.ok_or_else(|| refuse(Refusal::Unknown, "this session is over"))?),
        };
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
                if let Some(body) = body {
                    say(tx, key, me.as_ref(), post.0, None, body)?;
                }
                if title.is_some() || section.is_some() {
                    let title = title.clone().map_or_else(|| the_post(tx, post.0).map(|p| p.title), Ok)?;
                    name_post(tx, post.0, &title, section.as_deref())?;
                }
                tx.close_post(post.0, Some(&one_line(result)?))?;
                post.0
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
            Act::Start { .. }
            | Act::Branch { .. }
            | Act::Done { .. }
            | Act::Merge { .. }
            | Act::Drop { .. }
            | Act::Hire { .. } => {
                return Err(refuse(Refusal::Invalid, "pieces of work come with step 2"));
            }
        };
        let did = Did { rev: tx.rev, id: Id(id) };
        tx.answer(key, did.clone())?;
        Ok(did)
    })
}

fn only_boss(me: &Option<SessionInfo>) -> Result<(), Error> {
    if me.is_some() { Err(refuse(Refusal::NotAllowed, "only the boss does this")) } else { Ok(()) }
}

fn the_post(tx: &Tx, id: i64) -> Result<Post, Error> {
    tx.post(id)?.ok_or_else(|| refuse(Refusal::NotFound, format!("no post {id}")))
}

fn moderates(tx: &Tx, me: &Option<SessionInfo>, post: i64) -> Result<(), Error> {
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
fn one_line(s: &str) -> Result<String, Error> {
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
    tx.add_wake(session, None)?;
    Ok(post)
}

fn say(tx: &Tx, key: &str, me: Option<&SessionInfo>, post: i64, parent: Option<i64>, body: &str) -> Result<i64, Error> {
    let there = the_post(tx, post)?;
    let body = text(body)?;
    let answered = match parent {
        Some(id) => Some(tx.comment(id)?.ok_or_else(|| refuse(Refusal::NotFound, format!("no comment {id}")))?),
        None => None,
    };
    if answered.as_ref().is_some_and(|c| c.post.0 != post) {
        return Err(refuse(Refusal::Invalid, format!("comment {} is in another post", parent.unwrap_or(0))));
    }
    if let Some(me) = me {
        if me.post != post {
            return Err(refuse(Refusal::NotAllowed, "you are in another post"));
        }
        // it answers what woke it unless it says otherwise
        let turn = tx.open_turn(me.id)?;
        let parent = match (parent, turn) {
            (None, Some(turn)) => tx.woken_by(turn)?,
            _ => parent,
        };
        return Ok(tx.add_comment(key, post, parent, (Some(me.member), turn), body)?);
    }
    let id = tx.add_comment(key, post, parent, (None, None), body)?;
    if there.state == PostState::Done {
        tx.close_post(post, None)?;
    }
    // whoever the boss answers, else the moderator
    let member = answered.and_then(|c| c.author).unwrap_or(there.moderator);
    let session = tx.session_in(post, member.0)?;
    tx.add_wake(session, Some(id))?;
    Ok(id)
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
    pub wakes: Vec<Wake>,
}

pub fn begin(tx: &Tx, session: i64) -> rusqlite::Result<Option<Given>> {
    let Some(session) = tx.session(session)? else { return Ok(None) };
    let wakes = tx.waiting(session.id)?;
    let turn = tx.add_turn(&session)?;
    Ok(Some(Given { turn, session, wakes }))
}

/// What came for a session while it runs; the run has it from now on.
pub fn take(tx: &Tx, session: i64) -> rusqlite::Result<Option<Given>> {
    let (Some(info), Some(turn)) = (tx.session(session)?, tx.open_turn(session)?) else { return Ok(None) };
    let wakes = tx.waiting(session)?;
    if wakes.is_empty() {
        return Ok(None);
    }
    tx.claim(session, turn)?;
    Ok(Some(Given { turn, session: info, wakes }))
}

/// The run is over. `unread`: wake-ups it had taken but could not pass on.
pub fn end(store: &Store, session: i64, turn: i64, unread: &[i64], error: Option<&str>) -> rusqlite::Result<()> {
    store.write(|tx| {
        let Some(session) = tx.session(session)? else { return Ok(()) };
        tx.give_back(unread)?;
        tx.end_turn(&session, turn, error)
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
}
