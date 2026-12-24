//! The rules: who may do what, and who is woken by it. Each act is one write.

use crate::contract::*;
use crate::model::{self, Again, Who};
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
            Act::Post { project, body, origin } => new_post(tx, key, &me, project.0, body, origin.as_ref())?,
            Act::Join { post, into } => {
                if me.is_some() {
                    moderates(tx, &me, post.0)?;
                }
                join(tx, key, me.as_ref(), post.0, into.0)?
            }
            Act::Seen { post } => {
                only_boss(&me)?;
                the_post(tx, post.0)?;
                tx.looked(post.0)?;
                post.0
            }
            Act::Ticked { post } => {
                only_boss(&me)?;
                the_post(tx, post.0)?;
                tx.ticked(post.0)?;
                post.0
            }
            Act::Stop { post, work } => {
                only_boss(&me)?;
                stop(tx, post.0, work.map(|w| w.0))?
            }
            Act::Resume { post, work } => {
                only_boss(&me)?;
                resume(tx, post.0, work.map(|w| w.0))?
            }
            Act::Answer { question, option, body } => {
                only_boss(&me)?;
                answer(tx, key, question.0, *option, body.as_deref())?
            }
            Act::Ask { post, work, body, options, best } => {
                moderates(tx, &me, post.0)?;
                question(tx, key, me.as_ref(), post.0, work.map(|w| w.0), body, (options, *best))?
            }
            Act::Withdraw { question } => {
                let asked = open_question(tx, question.0)?;
                moderates(tx, &me, asked.post.0)?;
                tx.close_question(&asked, None)?;
                question.0
            }
            Act::Member { project, member, name, role, engine, model } => {
                only_boss(&me)?;
                standing(tx, project.0, member.map(|m| m.0), (name, role), *engine, model.as_deref())?
            }
            Act::Leave { member } => {
                only_boss(&me)?;
                leave(tx, member.0)?
            }
            Act::Wait { post, other } => {
                moderates(tx, &me, post.0)?;
                wait(tx, post.0, other.0)?
            }
            Act::Say { post, parent, body } => say(tx, key, me.as_ref(), post.0, parent.map(|p| p.0), body)?,
            Act::Title { post, title, section } => {
                moderates(tx, &me, post.0)?;
                name_post(tx, post.0, title, section.as_deref())?
            }
            Act::Solve { post, result, todo, title, section, body, replaces } => {
                moderates(tx, &me, post.0)?;
                solve(
                    tx,
                    key,
                    me.as_ref(),
                    post.0,
                    (result, title.as_deref(), section.as_deref(), body.as_deref()),
                    todo.as_deref(),
                )?;
                for old in replaces {
                    tx.set_newer(old.0, post.0)?;
                }
                post.0
            }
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
            Act::Move { .. }
            | Act::Remove { .. }
            | Act::Branch { .. }
            | Act::Place { .. }
            | Act::Done { .. }
            | Act::Merge { .. } => {
                return Err(refuse(Refusal::Invalid, "this needs the project's folder"));
            }
        };
        if let Some(me) = &me {
            settle(tx, me.post)?;
        }
        let did = Did { rev: tx.rev, id: Id(id) };
        tx.answer(key, did.clone())?;
        Ok(did)
    })
}

/// The session that asks; `None`: the boss.
pub fn asking(tx: &Tx, who: Who) -> Result<Option<SessionInfo>, Error> {
    match who {
        Who::Boss => Ok(None),
        Who::Session(id) => {
            let me = tx.session(id)?.ok_or_else(|| refuse(Refusal::Unknown, "this session is over: end your turn"))?;
            let member = tx.member(me.member)?.filter(|m| !m.left).ok_or_else(|| {
                refuse(Refusal::Unknown, "you are not a member of this project any more: end your turn")
            })?;
            if tx.removing(member.project)?.is_some() {
                return Err(refuse(Refusal::Gone, "the project is being removed: end your turn"));
            }
            Ok(Some(me))
        }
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
        return Err(refuse(
            Refusal::Conflict,
            format!("piece {} is done; more to do is a new piece, which the moderator starts", work.id.0),
        ));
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
    if tx.waits(work)? {
        let message = format!("piece {work} waits for others: end your turn, you are woken when it can start");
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

pub fn folder(path: &str) -> Result<(String, String), Error> {
    let not_there = || refuse(Refusal::Invalid, format!("there is no folder {path}"));
    let real = std::fs::canonicalize(text(path)?).map_err(|_| not_there())?;
    if !real.is_dir() {
        return Err(not_there());
    }
    let path = model::plain_path(&real);
    let name = real.file_name().map_or_else(|| path.clone(), |n| n.to_string_lossy().into_owned());
    Ok((name, path))
}

pub fn same_folder(a: &str, b: &str) -> bool {
    if cfg!(windows) { a.to_lowercase() == b.to_lowercase() } else { a == b }
}

fn project(tx: &Tx, path: &str) -> Result<i64, Error> {
    let (name, path) = folder(path)?;
    if let Some(id) = tx.project_at(&path)? {
        if tx.removing(id)?.is_some() {
            return Err(refuse(Refusal::Conflict, "the project is still being removed; add it again in a moment"));
        }
        if tx.project(id.0)?.is_none() {
            tx.set_removed(id, false)?;
            if let Some(project) = tx.project(id.0)? {
                tx.check_folder(&project)?;
            }
        }
        return Ok(id.0);
    }
    Ok(tx.add_project(&name, &path, &SECTIONS)?)
}

/// The boss posts anything; a moderator only what the boss wrote in its post and is another matter.
fn new_post(
    tx: &Tx,
    key: &str,
    me: &Option<SessionInfo>,
    project: i64,
    body: &str,
    origin: Option<&Origin>,
) -> Result<i64, Error> {
    if tx.project(project)?.is_none() {
        return Err(refuse(Refusal::NotFound, format!("no project {project}")));
    }
    if let Some(me) = me {
        let from = origin.ok_or_else(|| refuse(Refusal::NotAllowed, "only the boss starts a post of its own"))?;
        moderates(tx, &Some(me.clone()), from.post.0)?;
    }
    let mut body = body.trim().to_string();
    let mut author = me.as_ref().map(|m| m.member);
    if let Some(from) = origin {
        let there = the_post(tx, from.post.0)?;
        if there.project.0 != project {
            return Err(refuse(Refusal::Invalid, "that is in another project"));
        }
        let (by, words) = match from.comment {
            None => (there.author, there.body),
            Some(id) => {
                let said = tx.comment(id.0)?.filter(|c| c.post == from.post);
                let said =
                    said.ok_or_else(|| refuse(Refusal::NotFound, format!("no comment {} in that post", id.0)))?;
                (said.author, said.body)
            }
        };
        if me.is_some() && by.is_some() {
            let message = "only what the boss wrote is split off; mention the rest, and the boss may do it";
            return Err(refuse(Refusal::NotAllowed, message));
        }
        if body.is_empty() {
            (body, author) = (words, None);
        }
    }
    let body = text(&body)?;
    let (post, moderator) = tx.add_post(key, project, (&model::plain_line(body, 120), body), author, origin)?;
    let session = tx.session_in(post, moderator)?;
    tx.add_wake(session, None, Why::Said, me.is_none())?;
    Ok(post)
}

/// The post is about the same as the other one, which gets its text and goes on with it.
fn join(tx: &Tx, key: &str, me: Option<&SessionInfo>, post: i64, into: i64) -> Result<i64, Error> {
    let (from, to) = (the_post(tx, post)?, the_post(tx, into)?);
    if post == into || from.project != to.project {
        return Err(refuse(Refusal::Invalid, "a post is joined to another one of its project"));
    }
    if let Some((n, on)) = from.joined.map(|on| (from.n, on)).or(to.joined.map(|on| (to.n, on))) {
        let on = the_post(tx, on.0)?.n;
        return Err(refuse(Refusal::Conflict, format!("#{n} was joined to #{on} already, which goes on with it")));
    }
    if me.is_some() && from.origin.as_ref().is_some_and(|o| o.post == to.id) {
        let message = format!("this post was split off from #{} because it is another matter", to.n);
        return Err(refuse(Refusal::Conflict, message));
    }
    all_done(tx, post)?;
    tx.forget_post(post, me.map(|m| m.id))?;
    if let Some(me) = me {
        tx.dealt_with(me.id, None)?;
    }
    tx.join_post(post, into)?;
    for next in tx.who_waits_on(post)?.iter().filter(|p| p.id.0 != into) {
        tx.set_waits_on(next.id.0, Some(into))?;
        // (each would wait for the other: the one that got the text goes on, else the one that waits for it)
        if tx.waits_through(into, next.id.0)? {
            if tx.waits_on(into)?.is_some() {
                tx.waits_no_more(into)?;
            } else {
                go_first(tx, next)?;
            }
        }
    }
    make_way(tx, post, true)?;
    // (with whatever the boss added to it since)
    let added = tx.comments(post)?.into_iter().filter(|(c, _)| c.author.is_none()).map(|(c, _)| c.body);
    let words: Vec<String> = std::iter::once(from.body).chain(added).collect();
    let body = format!("#{}\n\n{}", from.n, words.join("\n\n"));
    let id = tx.add_comment(key, into, None, (from.author.map(|a| a.0), None), &body)?;
    if to.state == PostState::Done {
        tx.close_post(into, None, None)?;
    }
    if me.is_none() {
        tx.go_on(into, None)?;
    }
    wake(tx, into, to.moderator.0, id, Why::Said, me.is_none())?;
    Ok(id)
}

pub fn all_done(tx: &Tx, post: i64) -> Result<(), Error> {
    let open: Vec<String> =
        tx.works(post)?.iter().filter(|w| w.state != WorkState::Done).map(|w| w.id.0.to_string()).collect();
    if !open.is_empty() {
        let message = format!(
            "not done yet: piece {}. End your turn if someone is on it: you are woken when all are done. Else name its \
             owner to go on, merge it if it is to be merged, or drop it",
            open.join(", ")
        );
        return Err(refuse(Refusal::Conflict, message));
    }
    Ok(())
}

// ---------------------------------------------------------------- stops

fn stop(tx: &Tx, post: i64, work: Option<i64>) -> Result<i64, Error> {
    let there = the_post(tx, post)?;
    open_piece(tx, post, work)?;
    if there.state == PostState::Done {
        // (nothing goes on in it but a last word)
        tx.end_runs(post, None)?;
    } else {
        tx.stop(post, work)?;
        stands_still(tx, post)?;
    }
    Ok(post)
}

/// If a piece is named, it is one of the post's that can go on.
fn open_piece(tx: &Tx, post: i64, work: Option<i64>) -> Result<(), Error> {
    let Some(work) = work else { return Ok(()) };
    let piece = the_work(tx, work)?;
    if piece.post.0 != post {
        return Err(refuse(Refusal::Invalid, format!("piece {work} is in another post")));
    }
    not_over(&piece)
}

fn resume(tx: &Tx, post: i64, work: Option<i64>) -> Result<i64, Error> {
    the_post(tx, post)?;
    open_piece(tx, post, work)?;
    tx.go_on(post, work)?;
    tx.try_again(post, work)?;
    tx.waits_no_more(post)?;
    let there = the_post(tx, post)?;
    if there.state == PostState::Halted {
        let session = tx.session_in(post, there.moderator.0)?;
        tx.add_wake(session, None, Why::Idle, true)?;
    }
    Ok(post)
}

/// The post needs what the other one is making.
fn wait(tx: &Tx, post: i64, other: i64) -> Result<i64, Error> {
    let (this, that) = (the_post(tx, post)?, the_post(tx, other)?);
    if post == other || this.project != that.project {
        return Err(refuse(Refusal::Invalid, "a post waits for another one of its project"));
    }
    if that.state == PostState::Done {
        let message = format!("#{} is solved already: go on with what is there", that.n);
        return Err(refuse(Refusal::Conflict, message));
    }
    if tx.waits_through(other, post)? {
        let what = if tx.works_there(this.project.0)? == Some(post) {
            "for what this one changed in the project's folder. Commit that and go on without the other; if you \
             cannot, ask the boss"
        } else {
            "go on without it"
        };
        let message = format!("#{} waits for this post itself: {what}", that.n);
        return Err(refuse(Refusal::Conflict, message));
    }
    tx.set_waits_on(post, Some(other))?;
    Ok(post)
}

/// The post waits no more, and its moderator takes it up: what it waited for waits for it.
pub fn go_first(tx: &Tx, post: &Post) -> Result<(), Error> {
    tx.waits_no_more(post.id.0)?;
    let session = tx.session_in(post.id.0, post.moderator.0)?;
    Ok(tx.add_wake(session, None, Why::Idle, false)?)
}

/// Whoever waits because the post worked in the project's folder tries again: it is through (`over`), or for
/// now nobody goes on with it.
fn make_way(tx: &Tx, post: i64, over: bool) -> Result<(), Error> {
    if over {
        tx.waits_no_more(post)?;
        for next in tx.who_waits_on(post)? {
            tx.set_waits_on(next.id.0, None)?;
            let session = tx.session_in(next.id.0, next.moderator.0)?;
            tx.add_wake(session, None, Why::Ready, false)?;
        }
    }
    let project = the_post(tx, post)?.project.0;
    if tx.works_there(project)? != Some(post) {
        return Ok(());
    }
    if over {
        tx.set_works_there(post, false)?;
    }
    for next in tx.waiting_posts(project)? {
        tx.set_waits(next.id.0, false)?;
        let session = tx.session_in(next.id.0, next.moderator.0)?;
        tx.add_wake(session, None, Why::Free, false)?;
    }
    Ok(())
}

/// Whoever waits for a post that nobody goes on with waits no more, whoever was the last at it. One that was stopped
/// may still write until its last run has ended.
fn stands_still(tx: &Tx, post: i64) -> Result<(), Error> {
    let there = the_post(tx, post)?;
    if there.state == PostState::Doing || !there.working.is_empty() { Ok(()) } else { make_way(tx, post, false) }
}

/// No open post is left lying: when nobody is at it, nobody will be and nothing is asked, its moderator is
/// woken once; if that changes nothing, it stays halted and the boss hears of it.
fn settle(tx: &Tx, post: i64) -> Result<(), Error> {
    let there = the_post(tx, post)?;
    if there.state != PostState::Halted
        || tx.stopped_by_boss(post)?
        || tx.project(there.project.0)?.is_some_and(|p| p.missing)
    {
        return Ok(());
    }
    if tx.can_be_told(post)? {
        let session = tx.session_in(post, there.moderator.0)?;
        tx.add_wake(session, None, Why::Idle, false)?;
    } else {
        tx.news(post)?;
    }
    Ok(())
}

// ---------------------------------------------------------------- questions

fn open_question(tx: &Tx, id: i64) -> Result<Question, Error> {
    let asked = tx.question(id)?.ok_or_else(|| refuse(Refusal::NotFound, format!("no question {id}")))?;
    if asked.state != QuestionState::Open {
        return Err(refuse(Refusal::Conflict, format!("question {id} is not asked any more")));
    }
    Ok(asked)
}

fn question(
    tx: &Tx,
    key: &str,
    me: Option<&SessionInfo>,
    post: i64,
    work: Option<i64>,
    body: &str,
    (options, best): (&[String], Option<i64>),
) -> Result<i64, Error> {
    if the_post(tx, post)?.state == PostState::Done {
        return Err(refuse(
            Refusal::Conflict,
            "this post is solved, and only a comment of the boss's opens it again; say what is left with `quattro say`",
        ));
    }
    if let Some(work) = work {
        let piece = the_work(tx, work)?;
        if piece.post.0 != post {
            return Err(refuse(Refusal::Invalid, format!("piece {work} is in another post")));
        }
        not_over(&piece)?;
    }
    let options = options.iter().map(|o| one_line(o)).collect::<Result<Vec<_>, _>>()?;
    if options.len() == 1 || options.len() > 4 {
        return Err(refuse(Refusal::Invalid, "give two to four options, or none"));
    }
    if best.is_some_and(|b| usize::try_from(b).map_or(true, |b| b >= options.len())) {
        return Err(refuse(Refusal::Invalid, "the best one is not among the options"));
    }
    // it is about the piece only when it says so
    let parent = match (work, me.map_or(Ok(None), |me| tx.open_turn(me.id))?) {
        (None, Some((turn, None))) => tx.woken_by(turn)?,
        _ => work,
    };
    let id = speak(tx, key, me, post, parent, body, &[])?;
    tx.add_question(id, post, &options, best)?;
    tx.news(post)?;
    Ok(id)
}

fn answer(tx: &Tx, key: &str, question: i64, option: Option<i64>, body: Option<&str>) -> Result<i64, Error> {
    let asked = open_question(tx, question)?;
    let picked = match option {
        Some(n) => {
            let picked = usize::try_from(n).ok().and_then(|n| asked.options.get(n));
            Some(picked.ok_or_else(|| refuse(Refusal::Invalid, format!("there is no option {n}")))?)
        }
        None => None,
    };
    let body = body.map(str::trim).filter(|b| !b.is_empty()).or(picked.map(|p| &**p)).unwrap_or_default();
    boss_says(tx, key, asked.post.0, Some(question), body, option)
}

/// The boss's comment. It opens a post that is done, lets go on what the boss stopped, and answers the question
/// it hangs on.
fn boss_says(
    tx: &Tx,
    key: &str,
    post: i64,
    parent: Option<i64>,
    body: &str,
    option: Option<i64>,
) -> Result<i64, Error> {
    if the_post(tx, post)?.state == PostState::Done {
        tx.close_post(post, None, None)?;
    }
    let asked = parent.map_or(Ok(None), |p| tx.question(p))?.filter(|q| q.state == QuestionState::Open);
    let mut waited = Vec::new();
    if let (Some(q), Some(parent)) = (&asked, parent) {
        waited.extend(tx.comment(parent)?.and_then(|c| c.author));
        waited.extend(q.work.map_or(Ok(None), |w| tx.work(w.0))?.map(|w| w.owner));
    }
    let waited: Vec<i64> = waited.iter().map(|m| m.0).collect();
    let id = speak(tx, key, None, post, parent, body, &waited)?;
    if let Some(q) = asked {
        tx.close_question(&q, Some((id, option)))?;
    }
    tx.go_on(post, tx.about(id)?)?;
    Ok(id)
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
    let Some(me) = me else { return boss_says(tx, key, post, parent, body, None) };
    if me.post != post {
        return Err(refuse(Refusal::NotAllowed, "you are in another post"));
    }
    // it answers what woke it unless it says otherwise
    let parent = match (parent, tx.open_turn(me.id)?) {
        (None, Some((turn, _))) => tx.woken_by(turn)?,
        _ => parent,
    };
    let id = speak(tx, key, Some(me), post, parent, body, &[])?;
    // it speaks to the boss: the moderator on the post itself, others when they say so
    let answers_boss = parent.map_or(Ok(None), |p| tx.comment(p))?.is_some_and(|c| c.author.is_none());
    let on_the_post = there.moderator.0 == me.member && tx.about(id)?.is_none();
    if on_the_post || answers_boss || model::named(body).iter().any(|n| n == "boss") {
        tx.news(post)?;
    }
    Ok(id)
}

/// The comment, and those it wakes; `also`: whoever waited for it.
fn speak(
    tx: &Tx,
    key: &str,
    me: Option<&SessionInfo>,
    post: i64,
    parent: Option<i64>,
    body: &str,
    also: &[i64],
) -> Result<i64, Error> {
    let turn = me.map_or(Ok(None), |me| tx.open_turn(me.id))?.map(|t| t.0);
    let id = tx.add_comment(key, post, parent, (me.map(|m| m.member), turn), text(body)?)?;
    let mut woken = woken(tx, me.map(|m| m.member), post, parent, body)?;
    for member in also {
        if !woken.contains(member) {
            woken.push(*member);
        }
    }
    for member in woken {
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
    let answered = answered.filter(|m| there.iter().any(|t| t.id == *m));
    Ok(vec![answered.unwrap_or(the_post(tx, post)?.moderator).0])
}

/// The member is to look at the comment. An owner who said that its piece is done is at it again. What was for
/// a member who left is the moderator's.
fn wake(tx: &Tx, post: i64, member: i64, comment: i64, why: Why, boss: bool) -> Result<(), Error> {
    if tx.member(member)?.is_none_or(|m| m.left) {
        let why = if why == Why::Starts { Why::Stuck } else { why };
        let session = tx.session_in(post, the_post(tx, post)?.moderator.0)?;
        return Ok(tx.add_wake(session, Some(comment), why, boss)?);
    }
    if let Some(piece) = tx.about(comment)?.map_or(Ok(None), |w| tx.work(w))?
        && piece.state != WorkState::Done
        && piece.result.is_some()
        && piece.owner.0 == member
    {
        tx.set_done(piece.id.0, None)?;
    }
    let session = tx.session_in(post, member)?;
    Ok(tx.add_wake(session, Some(comment), why, boss)?)
}

/// Its pieces are done, no other post goes on with it, and nobody has words of the boss still to hear.
pub fn can_be_solved(tx: &Tx, me: Option<&SessionInfo>, post: i64) -> Result<(), Error> {
    if let Some(into) = the_post(tx, post)?.joined {
        let n = the_post(tx, into.0)?.n;
        return Err(refuse(Refusal::Conflict, format!("this post was joined to #{n}, which goes on with it")));
    }
    all_done(tx, post)?;
    if let Some(me) = me
        && tx.open_turn(me.id)?.is_some()
        && !tx.unread(me.id, None)?.is_empty()
    {
        return Err(refuse(Refusal::Conflict, "not solved yet: something was written to you meanwhile"));
    }
    if let Some((member, comment)) = tx.boss_unread(post, me.map(|m| m.id))?.first() {
        let name = tx.member(*member)?.map(|m| m.name).unwrap_or_default();
        let message = format!(
            "not solved yet: the boss just wrote to {name} (comment {comment}). End your turn; you are woken when \
             nobody is at it any more"
        );
        return Err(refuse(Refusal::Conflict, message));
    }
    Ok(())
}

type Solved<'a> = (&'a str, Option<&'a str>, Option<&'a str>, Option<&'a str>);

fn solve(
    tx: &Tx,
    key: &str,
    me: Option<&SessionInfo>,
    post: i64,
    (result, title, section, body): Solved,
    todo: Option<&str>,
) -> Result<i64, Error> {
    can_be_solved(tx, me, post)?;
    if let Some(body) = body {
        // it answers what woke the moderator; what ends a piece's turn is about the whole post
        let turn = me.map_or(Ok(None), |me| tx.open_turn(me.id))?;
        let parent = match turn {
            Some((turn, None)) => tx.woken_by(turn)?,
            _ => None,
        };
        // (whom it names has nothing to do any more)
        let turn = me.map_or(Ok(None), |me| tx.open_turn(me.id))?.map(|t| t.0);
        tx.add_comment(key, post, parent, (me.map(|m| m.member), turn), text(body)?)?;
    }
    if title.is_some() || section.is_some() {
        let title = title.map_or_else(|| the_post(tx, post).map(|p| p.title), |t| Ok(t.to_string()))?;
        name_post(tx, post, &title, section)?;
    }
    tx.close_post(post, Some(&one_line(result)?), todo.map(one_line).transpose()?.as_deref())?;
    if let Some(me) = me {
        tx.dealt_with(me.id, None)?;
    }
    make_way(tx, post, true)?;
    tx.news(post)?;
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
        return Err(refuse(
            Refusal::Conflict,
            "this post is solved, and only a comment of the boss's opens it again; say what is left with `quattro say`",
        ));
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
    if !tx.waits(id)? {
        wake(tx, post, owner, id, Why::Starts, false)?;
    }
    Ok(id)
}

/// The name, if a member of the project can have it (`me`: who has it already).
fn free_name<'a>(tx: &Tx, project: i64, name: &'a str, me: Option<i64>) -> Result<&'a str, Error> {
    let name = name.trim();
    if !model::is_name(name) {
        let message = "a name is one lowercase word of letters, digits and -, up to 24, and starts with a letter";
        return Err(refuse(Refusal::Invalid, message));
    }
    if tx.name_taken(project, name, me)? {
        return Err(refuse(Refusal::Conflict, format!("{name} is taken in this project; choose another name")));
    }
    Ok(name)
}

fn hire(tx: &Tx, post: i64, name: &str, role: &str, stay: bool) -> Result<i64, Error> {
    let project = the_post(tx, post)?.project.0;
    let (name, role) = (free_name(tx, project, name, None)?, one_line(role)?);
    let there = tx.members_of(post)?;
    let form = model::free_form(&there.iter().map(|m| &*m.form).collect::<Vec<_>>());
    Ok(tx.add_member(project, (!stay).then_some(post), (name, form), &role)?)
}

/// The boss's word on a standing member; `member` is `None`: a new one.
fn standing(
    tx: &Tx,
    project: i64,
    member: Option<i64>,
    (name, role): (&str, &str),
    engine: Engine,
    model: Option<&str>,
) -> Result<i64, Error> {
    if tx.project(project)?.is_none() {
        return Err(refuse(Refusal::NotFound, format!("no project {project}")));
    }
    let there = tx.standing_members(project)?;
    if let Some(id) = member
        && !there.iter().any(|m| m.id.0 == id)
    {
        return Err(refuse(Refusal::NotFound, format!("no standing member {id} in this project")));
    }
    let (name, role) = (free_name(tx, project, name, member)?, one_line(role)?);
    let id = match member {
        Some(id) => id,
        None => {
            let form = model::free_form(&there.iter().map(|m| &*m.form).collect::<Vec<_>>());
            tx.add_member(project, None, (name, form), &role)?
        }
    };
    tx.set_member(id, name, &role, engine, model.map(str::trim).filter(|m| !m.is_empty()))?;
    Ok(id)
}

/// Its runs end, and the moderators of its pieces are told.
fn leave(tx: &Tx, member: i64) -> Result<i64, Error> {
    let there = tx.member(member)?.filter(|m| !m.left);
    let there = there.ok_or_else(|| refuse(Refusal::NotFound, format!("no member {member}")))?;
    if there.role.is_none() {
        return Err(refuse(
            Refusal::Conflict,
            format!("{} moderates a post, which cannot go on without it", there.name),
        ));
    }
    let posts = tx.open_posts_of(member)?;
    tx.leave(member)?;
    for post in posts {
        let moderator = the_post(tx, post)?.moderator.0;
        for piece in tx.works(post)?.iter().filter(|w| w.owner.0 == member && w.state != WorkState::Done) {
            // (one that is to be merged needs no owner, one that waits is told of when it can start)
            if piece.state != WorkState::Review && !tx.waits(piece.id.0)? {
                wake(tx, post, moderator, piece.id.0, Why::Stuck, false)?;
            }
        }
        settle(tx, post)?;
    }
    Ok(member)
}

/// The member's own piece that the session's run is about. Named under the post itself, a member means its
/// only open one; at someone else's piece it has to say which: it may only be done with its answer.
pub fn its_piece(tx: &Tx, session: i64) -> Result<i64, Error> {
    let none = || refuse(Refusal::Invalid, "you have no open piece of work here; answer with `quattro say`");
    let (_, about) = tx.open_turn(session)?.ok_or_else(none)?;
    let me = tx.session(session)?.ok_or_else(none)?;
    if me.moderates {
        let message = "a piece is done when its owner says so; you end the post with `quattro solve`";
        return Err(refuse(Refusal::NotAllowed, message));
    }
    let works = tx.works(me.post)?;
    let mine: Vec<_> = works.iter().filter(|w| w.owner.0 == me.member && w.state != WorkState::Done).collect();
    let own: Vec<_> = mine.iter().map(|w| format!("`quattro done --piece {}`", w.id.0)).collect();
    let own = own.join(", ");
    if let Some(about) = about {
        if the_work(tx, about)?.owner.0 == me.member {
            return Ok(about);
        }
        let hint = if own.is_empty() { own } else { format!(". Your own is done with {own}") };
        return Err(refuse(
            Refusal::NotAllowed,
            format!(
                "this turn is about piece {about}, which is someone else's: change no files, answer with `quattro say`{hint}"
            ),
        ));
    }
    match mine[..] {
        [only] => Ok(only.id.0),
        [] => Err(none()),
        _ => Err(refuse(
            Refusal::Invalid,
            format!(
                "this turn is about the post itself, and you have several pieces. One that is done: {own}. To change \
                 files, ask the moderator to name you at the piece"
            ),
        )),
    }
}

/// The piece ends, and those that waited only for it start. `how`: merged, dropped.
fn finish(tx: &Tx, work: &Work, result: &str, how: (bool, bool)) -> Result<(), Error> {
    tx.forget_start(work.id.0)?;
    for next in tx.close_work(work, result, how)? {
        wake(tx, next.post.0, next.owner.0, next.id.0, Why::Starts, false)?;
    }
    Ok(())
}

/// What became of a piece's branch when its owner was done.
#[derive(Clone, Copy, PartialEq)]
pub enum Went {
    /// There is nothing on one.
    Nowhere,
    In,
    /// It is the moderator's to merge.
    NotYet,
}

/// What was written to the session meanwhile and its run did not hear yet: about the post itself or its piece
/// `work`, or (`None`) anything in the post. It is this run's now: once the piece is done, its owner has no
/// folder to do it in, and in a solved post nothing can be started.
pub fn unheard(tx: &Tx, me: &Option<SessionInfo>, work: Option<i64>) -> Result<Option<String>, Error> {
    let Some(me) = me else { return Ok(None) };
    let Some((turn, _)) = tx.open_turn(me.id)? else { return Ok(None) };
    let waiting = tx.unread(me.id, work)?;
    if waiting.is_empty() {
        return Ok(None);
    }
    tx.read(me.id, turn, &waiting)?;
    let mut told = match work {
        Some(_) => {
            "not done yet: this was written to you meanwhile. Do what is about your piece, then say again \
             that it is done."
        }
        None => "not solved yet: this was written to you meanwhile. Deal with it, then solve the post again.",
    }
    .to_string();
    for (_, comment) in waiting {
        if let Some(c) = tx.comment(comment)? {
            let author = c.author.map_or(Ok(None), |m| tx.member(m.0))?.map_or("boss".into(), |m| m.name);
            told += &format!("\n\nComment {comment}, from {author}:\n\n{}", c.body);
        }
    }
    Ok(Some(told))
}

/// The owner says that the piece is done. The moderator hears of it when it is needed: for this one, or because
/// nobody is at another.
pub fn done(tx: &Tx, work: &Work, result: &str, went: Went) -> Result<(), Error> {
    let result = one_line(result)?;
    tx.dealt_with(tx.session_in(work.post.0, work.owner.0)?, Some(work.id.0))?;
    if went == Went::NotYet {
        tx.set_done(work.id.0, Some(&result))?;
    } else {
        finish(tx, work, &result, (went == Went::In, false))?;
        if tx.works(work.post.0)?.iter().any(|w| w.state == WorkState::Doing && !w.stopped) {
            return Ok(());
        }
    }
    wake(tx, work.post.0, the_post(tx, work.post.0)?.moderator.0, work.id.0, Why::Done, false)
}

/// The piece's branch is in.
pub fn merged(tx: &Tx, work: &Work) -> Result<(), Error> {
    finish(tx, work, work.result.as_deref().unwrap_or_default(), (true, false))?;
    settle(tx, work.post.0)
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
    let mut work = ready.work;
    // It was at a piece of its own when its last run was stopped or broke off: it goes on there, and hears in the
    // same run what was written to it about the post meanwhile. In a run about the post it would not know where it
    // had been, and go on in the project's folder.
    if let Some(cut) = tx.broken_off(session.id)?
        && work.is_none_or(|w| w == cut)
    {
        tx.hear_at(session.id, cut)?;
        work = Some(cut);
    }
    let wakes = tx.waiting(session.id, work)?;
    let turn = tx.add_turn(&session, work)?;
    Ok(Some(Given { turn, session, work, wakes }))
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

/// The run is over.
pub fn end(store: &Store, session: i64, turn: i64, error: Option<&str>) -> Result<(), Error> {
    over(store, session, turn, error.map(|e| (e, Again::Once)))
}

/// The run is over; with an error, what it waits for.
pub fn over(store: &Store, session: i64, turn: i64, error: Option<(&str, Again)>) -> Result<(), Error> {
    store.write(|tx| {
        let Some(session) = tx.session(session)? else { return Ok(()) };
        let work = tx.open_turn(session.id)?.and_then(|t| t.1);
        let project = tx.project_of_post(session.post)?;
        if error.is_some()
            && let Some(project) = &project
        {
            tx.check_folder(project)?;
        }
        tx.end_turn(&session, turn, error)?;
        if let Some(project) = project
            && let Some(key) = tx.removing(project.id)?
        {
            if !tx.has_open_turn(project.id)? {
                tx.finish_removal(project.id, &key)?;
            }
            return Ok(());
        }
        // what the boss said to a member who cannot be reached is the moderator's, or nobody would ever hear it
        if !session.moderates {
            for comment in tx.give_up(session.id)? {
                wake(tx, session.post, the_post(tx, session.post)?.moderator.0, comment, Why::Lost, true)?;
            }
        }
        // a piece that nobody goes on with is the moderator's to look at, and so is the post
        if let Some(work) = work.map_or(Ok(None), |w| tx.work(w))?
            && work.state == WorkState::Doing
            && !session.moderates
            && !tx.in_hand(work.id.0)?
        {
            let moderator = the_post(tx, session.post)?.moderator;
            wake(tx, session.post, moderator.0, work.id.0, Why::Stuck, false)?;
        }
        settle(tx, session.post)?;
        stands_still(tx, session.post)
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
        end(&b.store, id, run.turn, Some("no engine")).unwrap();
        assert_eq!(seen(None), None);

        let run = b.start().remove(0);
        tell(0);
        b.store.write(|tx| tx.handed_over((id, run.turn), (Engine::Claude, "one", "/project"), 0, "")).unwrap();
        b.store.write(|tx| tx.set_seen(id, Some(7), 9)).unwrap();
        b.store.write(|tx| tx.handed_over((id, run.turn), (Engine::Claude, "one", "/project"), 5, "")).unwrap();
        assert_eq!((seen(None), seen(Some(7))), (Some(0), Some(9)));
        // its conversation was gone: another one, told only of the post itself
        b.store.write(|tx| tx.handed_over((id, run.turn), (Engine::Claude, "two", "/project"), 0, "")).unwrap();
        assert_eq!((seen(None), seen(Some(7))), (Some(0), None));
        end(&b.store, id, run.turn, Some("it broke")).unwrap();
        assert_eq!(seen(None), Some(0), "told, whatever came of it");
        assert_eq!(b.see(post).rows.session.len(), 1);
    }

    fn solve(post: i64, result: &str) -> Act {
        Act::Solve {
            post: Id(post),
            result: result.into(),
            todo: None,
            title: None,
            section: None,
            body: None,
            replaces: vec![],
        }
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
            tx.add_post("x", b.project, ("t", "b"), None, None)?;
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
        let watch =
            Watch { db: Some(all.db.clone()), since: all.rev, post: Some(Id(post)), post_since: all.rev, front: false };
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
        end(&b.store, given.session.id, given.turn, None).unwrap();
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
            todo: Some("Try it on a Mac".into()),
            title: Some("Length".into()),
            section: Some(section.into()),
            body: Some("8000 characters".into()),
            replaces: vec![],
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
        assert_eq!(p.todo.as_deref(), Some("Try it on a Mac"));
        let said: Vec<_> = rows.comment.iter().map(|c| (c.key.as_str(), c.body.as_str(), c.rev)).collect();
        assert_eq!(said, [("w", "8000 characters", did.rev)]);
        // asked on: the answer goes under the question, the name stays
        end(&b.store, given.session.id, given.turn, None).unwrap();
        let more = b.boss("more", say(post, None, "And a title?")).id;
        assert_eq!(b.see(post).rows.post[0].todo, None);
        let run = b.start().remove(0);
        let next = Act::Solve {
            post: Id(post),
            result: "60".into(),
            todo: Some("Check the title".into()),
            title: None,
            section: None,
            body: Some("60 characters".into()),
            replaces: vec![],
        };
        act(&b.store, me, &ask("n", next)).unwrap();
        let rows = b.see(post).rows;
        assert_eq!((rows.post[0].title.as_str(), rows.comment.last().unwrap().parent), ("Length", Some(more)));
        assert_eq!(rows.post[0].todo.as_deref(), Some("Check the title"));
        assert_eq!(b.code(me, Act::Ticked { post: Id(post) }), Refusal::NotAllowed);
        end(&b.store, run.session.id, run.turn, None).unwrap();
        b.boss("tick", Act::Ticked { post: Id(post) });
        let after = b.see(post).rows;
        assert_eq!((after.post[0].state, after.post[0].todo.as_deref()), (PostState::Done, None));
        assert_eq!(after.comment, rows.comment);
        assert!(b.start().is_empty());
    }

    #[test]
    fn a_run_without_the_service_waits_for_it_and_never_for_the_boss() {
        let b = bench();
        let post = b.post();
        let row = || b.see(post).rows.post.remove(0);
        // (its pause is over)
        let later = || b.store.write(|tx| tx.pauses_are_over()).unwrap();
        let fails = |again: Again| {
            let run = b.start().remove(0);
            over(&b.store, run.session.id, run.turn, Some(("away", again))).unwrap();
            assert!(b.start().is_empty(), "not before its pause is over");
            row().retry_at.unwrap().0 - row().active_at.0
        };
        let first = fails(Again::Away);
        for _ in 0..2 * model::MOST_TURNS {
            later();
            fails(Again::Away);
        }
        assert!(first < 60_000 && row().state == PostState::Doing && row().error.as_deref() == Some("away"));
        later();
        assert!(fails(Again::Away) >= 600_000);
        // more for it does not start it, but the boss's word does; an error of the work still counts
        b.boss("s", say(post, None, "now"));
        assert_eq!((row().retry_at, row().error), (None, None));
        let run = b.start().remove(0);
        assert_eq!(run.wakes.len(), 2);
        end(&b.store, run.session.id, run.turn, Some("broke")).unwrap();
        let run = b.start().remove(0);
        over(&b.store, run.session.id, run.turn, Some(("used up", Again::Quota(Ms(i64::MAX / 2))))).unwrap();
        assert!(row().retry_at.unwrap().0 > i64::MAX / 2);
        later();
        let run = b.start().remove(0);
        end(&b.store, run.session.id, run.turn, Some("broke")).unwrap();
        assert_eq!((row().state, row().retry_at, row().error.as_deref()), (PostState::Halted, None, Some("broke")));
    }

    #[test]
    fn a_quota_that_nobody_knows_the_end_of_is_tried_now_and_then_for_a_week() {
        const HOUR: i64 = 3_600_000;
        let b = bench();
        let post = b.post();
        let row = || b.see(post).rows.post.remove(0);
        let fails = || {
            b.store.write(|tx| tx.pauses_are_over()).unwrap();
            let run = b.start().remove(0);
            over(&b.store, run.session.id, run.turn, Some(("used up", Again::UsedUp))).unwrap();
            assert!(b.start().is_empty());
            row().retry_at.map(|at| (at.0 - row().active_at.0) / HOUR)
        };
        let waits: Vec<i64> = std::iter::from_fn(fails).take(1000).collect();
        assert!(waits[..6].iter().all(|w| *w == 1) && waits[6..].iter().all(|w| *w == 3), "{waits:?}");
        let days = waits.iter().sum::<i64>() / 24;
        assert!((7..10).contains(&days), "{days} days");
        assert_eq!((row().state, row().error.as_deref()), (PostState::Halted, Some("used up")));
        // the boss lets it go on: at once, and as patiently as before
        b.boss("r", Act::Resume { post: Id(post), work: None });
        assert_eq!(fails(), Some(1));
        b.boss("now", Act::Resume { post: Id(post), work: None });
        assert_eq!((row().state, row().retry_at), (PostState::Doing, None));
        assert_eq!(b.start().len(), 1);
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
        end(&b.store, first.session.id, first.turn, Some("broke")).unwrap();
        assert_eq!(state(), (SessionState::Queued, None));
        let second = b.start().remove(0);
        assert_eq!(second.wakes.iter().map(|w| w.tries).collect::<Vec<_>>(), [1, 1], "nothing read is lost");
        end(&b.store, second.session.id, second.turn, Some("broke again")).unwrap();
        assert_eq!(state(), (SessionState::Failed, Some("broke again".into())));
        assert!(b.start().is_empty());
        // the next comment starts it again, with all of it
        b.boss("t", say(post, None, "try again"));
        assert_eq!(state().0, SessionState::Queued);
        assert_eq!(b.start().remove(0).wakes.len(), 3);
    }

    #[test]
    fn what_its_engine_did_not_take_waits_for_the_next_run() {
        let b = bench();
        let post = b.post();
        let run = b.start().remove(0);
        let (id, turn) = (run.session.id, run.turn);
        b.store.write(|tx| tx.handed_over((id, turn), (Engine::Claude, "talk", "/project"), 0, "")).unwrap();
        b.store.write(|tx| tx.set_seen(id, None, 0)).unwrap();
        // two on the way, one after the other; each time the session is told all there is
        let said = |key: &str| {
            let comment = b.boss(key, say(post, None, key));
            let given = b.store.write(|tx| -> rusqlite::Result<_> {
                let given = take(tx, id)?.unwrap();
                tx.on_the_way(id, None, &given.wakes)?;
                tx.sent(&given.wakes, key)?;
                tx.set_seen(id, None, comment.id.0)?;
                Ok(given.wakes[0].id)
            });
            (comment, given.unwrap())
        };
        let ((first, taken), (_, lost)) = (said("one"), said("two"));
        b.store.write(|tx| tx.taken(turn, &[taken])).unwrap();
        // (a core that starts now asks the engine for it)
        let left = b.store.write(|tx| tx.not_taken(turn)).unwrap();
        assert_eq!(left, [crate::engine::Sent { wakes: vec![lost], text: "two".into() }]);
        end(&b.store, id, turn, None).unwrap();
        assert_eq!(b.store.write(|tx| tx.seen(id, None)).unwrap(), Some(first.id.0), "it does not know the second");
        let next = b.start().remove(0);
        assert_eq!(next.wakes.iter().map(|w| (w.id, w.tries)).collect::<Vec<_>>(), [(lost, 0)]);
        assert!(next.wakes[0].maybe_seen);
        // (told late: that run is over)
        b.store.write(|tx| tx.taken(turn, &[lost])).unwrap();
        end(&b.store, id, next.turn, None).unwrap();
        assert!(b.start().iter().flat_map(|g| &g.wakes).all(|w| w.why == Why::Idle), "nothing is told again");
    }

    #[test]
    fn tokens_add_up_over_runs() {
        let b = bench();
        let post = b.post();
        for (key, output) in [("x", 5), ("y", 7)] {
            let run = b.start().remove(0);
            let used = Tokens { input: 1, cached: 100, output };
            b.store.write(|tx| tx.set_tokens((run.session.id, run.turn), used)).unwrap();
            end(&b.store, run.session.id, run.turn, None).unwrap();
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
            end(&self.b.store, id, self.turn, None).unwrap();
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
            end(&self.b.store, given.session.id, given.turn, error).unwrap();
        }

        fn session(&self) -> SessionInfo {
            let Who::Session(id) = self.moderator else { panic!() };
            self.b.store.write(|tx| tx.session(id)).unwrap().unwrap()
        }

        fn work(&self, id: Id) -> Work {
            self.b.see(self.post).rows.work.into_iter().find(|w| w.id == id).unwrap()
        }

        fn done(&self, id: Id, review: bool) {
            let went = if review { Went::NotYet } else { Went::Nowhere };
            self.b.store.write(|tx| done(tx, &the_work(tx, id.0)?, "It works", went)).unwrap();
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
        assert_eq!(s.b.see(s.post).rows.post[0].last, None, "what is to be done is no news");

        let kai = s.run("kai");
        let session = s.b.see(s.post).rows.session.into_iter().find(|x| x.id.0 == kai.session.id).unwrap();
        assert_eq!((session.state, session.work), (SessionState::Working, Some(first)));
        let post = &s.b.see(s.post).rows.post[0];
        assert_eq!(post.working, [session.member]);
        assert_eq!(post.working_on[&session.member], "Store");
        // what it says hangs below its piece and wakes nobody
        let said = s.by(Who::Session(kai.session.id), say(s.post, None, "Done, tests pass"));
        assert_eq!(s.work(first).last.unwrap().text, "Done, tests pass");
        assert!(s.waiting().is_empty());
        assert_eq!(s.b.see(s.post).rows.comment.iter().find(|c| c.id == said).unwrap().parent, Some(first));

        s.done(first, true);
        let w = s.work(first);
        assert_eq!((w.state, w.result.as_deref()), (WorkState::Review, Some("It works")));
        assert!(w.done_at.is_some());
        s.end(&kai, None);
        assert!(s.b.see(s.post).rows.post[0].working_on.is_empty());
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
            todo: None,
            title: None,
            section: None,
            body: Some("All there".into()),
            replaces: vec![],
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
        // (it looks at the piece, then at the post, and leaves both)
        s.end(&s.run("vic"), None);
        s.end(&s.run("vic"), None);
        let wakes = |parent: Option<Id>, body: &str| {
            s.b.boss(&crate::store::random(), say(s.post, parent.map(|p| p.0), body));
            let names: Vec<String> = s.waiting().into_iter().map(|w| w.0).collect();
            for name in &names {
                s.end(&s.run(name), None);
            }
            // (whenever nobody goes on, the moderator hears of that)
            while s.waiting().iter().any(|w| matches!(w.1, Why::Stuck | Why::Idle)) {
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
        // (the moderator owns none)
        let vic = s.b.store.write(|tx| {
            let Who::Session(id) = s.moderator else { panic!() };
            its_piece(tx, id)
        });
        assert!(vic.is_err());
        s.done(first, false);
        assert_eq!(its(), Some(second.0));
    }

    #[test]
    fn at_someone_elses_piece_a_member_says_which_of_its_own_is_done() {
        let s = split();
        let own = s.piece("Store", "kai", &[]);
        let other = s.piece("Tests", "rex", &[]);
        let run = s.run("kai");
        s.end(&run, None);
        s.b.boss("look", say(s.post, Some(other.0), "@kai look"));
        let run = s.run("kai");
        assert_eq!(run.work, Some(other.0));
        let refused = || match s.b.store.write(|tx| its_piece(tx, run.session.id)) {
            Err(Error::Refused(r)) => r.message,
            did => panic!("{did:?}"),
        };
        assert!(refused().contains(&format!("quattro done --piece {}`", own.0)), "{}", refused());
        s.done(own, false);
        assert!(refused().contains("quattro say"), "{}", refused());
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

    // ---------------------------------------------------------------- posts split off and joined

    fn from(project: i64, post: i64, comment: Option<Id>, body: &str) -> Act {
        Act::Post { project: Id(project), body: body.into(), origin: Some(Origin { post: Id(post), comment }) }
    }

    fn words(post: i64, work: Option<Id>, options: &[&str], best: Option<i64>) -> Act {
        let options = options.iter().map(|o| o.to_string()).collect();
        Act::Ask { post: Id(post), work, body: "Which?".into(), options, best }
    }

    #[test]
    fn something_else_becomes_a_post_of_its_own() {
        let s = split();
        let (post, project) = (s.post, s.b.project);
        let more = s.b.boss("more", say(post, None, "And links\nplease")).id;
        let mine = s.ask(say(post, None, "Emoji count as two"));
        s.end(&Given { turn: s.turn, session: s.session(), work: None, wakes: vec![] }, None);
        let before = s.waiting().len();
        // the boss, any comment, with words or without
        let bare = s.b.boss("bare", from(project, post, Some(mine), " ")).id;
        let row = |id: Id| s.b.see(id.0).rows.post.into_iter().find(|p| p.id == id).unwrap();
        assert_eq!((row(bare).body.as_str(), row(bare).author), ("Emoji count as two", None));
        assert_eq!(row(bare).origin, Some(Origin { post: Id(post), comment: Some(mine) }));
        s.b.boss("worded", from(project, post, None, "Something near"));
        // each wakes its own moderator, never the old one
        assert_eq!(s.waiting().len(), before + 2);
        // a moderator, only what the boss wrote
        let links = s.ask(from(project, post, Some(more), ""));
        assert_eq!((row(links).title.as_str(), row(links).author), ("And links", None));
        let told = s.ask(from(project, post, Some(more), "Links in posts"));
        assert_eq!(row(told).author, Some(Id(s.session().member)));
        assert!(row(told).seen_at.is_none() && row(links).seen_at.is_some());
        let theirs = Who::Session(s.b.see(told.0).rows.session[0].id.0);
        for (who, what, code) in [
            (s.moderator, from(project, post, Some(mine), "x"), Refusal::NotAllowed),
            (s.moderator, from(project, bare.0, None, "x"), Refusal::NotAllowed),
            (theirs, from(project, told.0, None, "x"), Refusal::NotAllowed),
            (Who::Boss, from(project, bare.0, Some(mine), "x"), Refusal::NotFound),
            (Who::Boss, from(99, post, None, "x"), Refusal::NotFound),
        ] {
            assert_eq!(s.b.code(who, what.clone()), code, "{what:?}");
        }
        // its new moderator does not put it back; the boss may
        let back = || Act::Join { post: told, into: Id(post) };
        assert_eq!(s.b.code(theirs, back()), Refusal::Conflict);
        s.b.boss("back", back());
        let split_off = s.b.store.write(|tx| tx.split_off(post)).unwrap();
        assert_eq!(split_off.len(), 4);
    }

    #[test]
    fn two_posts_about_the_same_thing_become_one() {
        let b = bench();
        let post = |key: &str, body: &str| {
            b.boss(key, Act::Post { project: Id(b.project), body: body.into(), origin: None }).id
        };
        let (old, new) = (post("a", "Links"), post("b", "Links again"));
        let runs = b.start();
        let who = |n: usize| Who::Session(runs[n].session.id);
        act(&b.store, who(0), &ask("s", solve(old.0, "Done"))).unwrap();
        end(&b.store, runs[0].session.id, runs[0].turn, None).unwrap();
        // its moderator finds that it is the same: the old one opens and has it
        let join = |post: Id, into: Id| Act::Join { post, into };
        assert_eq!(b.code(who(0), join(new, old)), Refusal::NotAllowed);
        assert_eq!(b.code(who(1), join(new, new)), Refusal::Invalid);
        let said = act(&b.store, who(1), &ask("j", join(new, old))).unwrap().id;
        end(&b.store, runs[1].session.id, runs[1].turn, None).unwrap();
        let state = |id: Id| b.see(id.0).rows.post.into_iter().find(|p| p.id == id).unwrap();
        assert_eq!((state(new).state, state(new).joined), (PostState::Done, Some(old)));
        assert_eq!((state(old).state, state(old).last.unwrap().by), (PostState::Doing, None));
        let comment = b.see(old.0).rows.comment.into_iter().find(|c| c.id == said).unwrap();
        assert_eq!((comment.body.as_str(), comment.author), ("#2\n\nLinks again", None));
        assert_eq!(b.start().remove(0).session.post, old.0);
        // not into one that was joined itself, and not twice
        let third = post("c", "Links!");
        assert_eq!(b.code(Who::Boss, join(third, new)), Refusal::Conflict);
        assert_eq!(b.code(Who::Boss, join(new, third)), Refusal::Conflict);
        // the boss writes in it: open again
        b.boss("again", say(new.0, None, "No, another thing"));
        assert_eq!((state(new).state, state(new).joined), (PostState::Doing, None));
    }

    #[test]
    fn a_later_post_marks_the_result_it_changed() {
        let b = bench();
        let post = |key: &str| b.boss(key, Act::Post { project: Id(b.project), body: key.into(), origin: None }).id;
        let (old, new, open) = (post("old"), post("new"), post("open"));
        let runs = b.start();
        let who = |n: usize| Who::Session(runs[n].session.id);
        let newer = |id: Id| b.see(id.0).rows.post.into_iter().find(|p| p.id == id).unwrap().newer;
        act(&b.store, who(0), &ask("1", solve(old.0, "By hand"))).unwrap();
        end(&b.store, runs[0].session.id, runs[0].turn, None).unwrap();
        let mut by_itself = solve(new.0, "By itself");
        if let Act::Solve { replaces, .. } = &mut by_itself {
            *replaces = vec![old, new, open];
        }
        act(&b.store, who(1), &ask("2", by_itself)).unwrap();
        // only one that was solved, and never itself
        assert_eq!([old, new, open].map(newer), [Some(new), None, None]);
        // what it comes to after that is the newest
        b.boss("again", say(old.0, None, "And now?"));
        assert_eq!(newer(old), Some(new));
        let again = b.start().into_iter().find(|r| r.session.post == old.0).unwrap();
        act(&b.store, Who::Session(again.session.id), &ask("3", solve(old.0, "Both"))).unwrap();
        assert_eq!(newer(old), None);
    }

    // ---------------------------------------------------------------- questions, stops, coming back

    #[test]
    fn a_question_waits_for_the_boss_and_its_answer_wakes_who_waits() {
        let s = split();
        let post = || s.b.see(s.post).rows.post.remove(0);
        let piece = s.piece("Store", "kai", &[]);
        let next = s.piece("Tests", "rex", &[piece]);
        let kai = s.run("kai");
        let about = s.ask(words(s.post, Some(piece), &["Bytes", "Characters"], Some(1)));
        assert_eq!((s.work(piece).state, post().state), (WorkState::Asking, PostState::Asking));
        assert_eq!(post().last.unwrap().text, "Which?");
        // what does not hang on it goes on; its owner can be done, the merge waits
        s.done(piece, true);
        s.end(&kai, None);
        assert_eq!(s.work(piece).state, WorkState::Asking);
        s.rest();
        s.end(&s.run("vic"), None);
        assert!(s.waiting().is_empty() && post().state == PostState::Asking, "nobody is told: the boss is asked");
        let answered = |option: Option<i64>, body: Option<&str>| Act::Answer {
            question: about,
            option,
            body: body.map(Into::into),
        };
        assert_eq!(s.b.code(Who::Boss, answered(Some(2), None)), Refusal::Invalid);
        assert_eq!(s.b.code(Who::Boss, answered(None, None)), Refusal::Invalid);
        assert_eq!(s.b.code(s.moderator, answered(Some(0), None)), Refusal::NotAllowed);
        let said = s.b.boss("answer", answered(Some(0), None)).id;
        let q = s.b.see(s.post).rows.question.remove(0);
        assert_eq!((q.state, q.picked, q.answer), (QuestionState::Answered, Some(0), Some(said)));
        assert_eq!(s.b.see(s.post).rows.comment.last().unwrap().body, "Bytes");
        assert_eq!(s.waiting(), [is("vic", Why::Said, Some(piece)), is("kai", Why::Said, Some(piece))]);
        assert_eq!(
            (s.work(piece).state, post().state),
            (WorkState::Doing, PostState::Doing),
            "its owner is at it again"
        );
        assert_eq!(s.b.code(Who::Boss, answered(Some(0), None)), Refusal::Conflict);

        // a comment on it is an answer too; a new question takes the place of the one before
        let first = s.ask(words(s.post, None, &[], None));
        let second = s.ask(words(s.post, None, &[], None));
        let states = || s.b.see(s.post).rows.question.iter().map(|q| q.state).collect::<Vec<_>>()[1..].to_vec();
        assert_eq!(states(), [QuestionState::Withdrawn, QuestionState::Open]);
        s.b.boss("on the old one", say(s.post, Some(first.0), "Never mind"));
        assert_eq!(states()[1], QuestionState::Open);
        s.b.boss("on it", say(s.post, Some(second.0), "@rex decides"));
        assert_eq!(states()[1], QuestionState::Answered);
        assert!(s.waiting().contains(&is("rex", Why::Said, None)) && s.waiting().contains(&is("vic", Why::Said, None)));

        // a piece whose question is open starts when it can, and dropped it asks no more
        s.ask(words(s.post, Some(next), &[], None));
        s.ask(Act::Drop { work: piece, result: "No".into() });
        assert!(s.waiting().contains(&is("rex", Why::Starts, Some(next))));
        s.ask(Act::Drop { work: next, result: "No".into() });
        assert_eq!(states()[2], QuestionState::Withdrawn);
        let open = s.ask(words(s.post, None, &[], None));
        s.ask(Act::Withdraw { question: open });
        assert_eq!(s.b.code(s.moderator, Act::Withdraw { question: open }), Refusal::Conflict);
        s.ask(words(s.post, None, &[], None));
        // (not before rex has heard what the boss wrote)
        assert_eq!(s.b.code(s.moderator, solve(s.post, "Done")), Refusal::Conflict);
        s.end(&s.run("rex"), None);
        s.ask(solve(s.post, "Done"));
        assert_eq!((post().state, states()[4]), (PostState::Done, QuestionState::Withdrawn));
        for (options, best) in [(&["one"][..], None), (&["a", "b", "c", "d", "e"], None), (&["a", "b"], Some(2))] {
            let what = words(s.post, None, options, best);
            assert!([Refusal::Invalid, Refusal::Conflict].contains(&s.b.code(s.moderator, what)));
        }
    }

    #[test]
    fn what_the_boss_stops_waits_until_they_let_it_go_on() {
        let s = split();
        let post = || s.b.see(s.post).rows.post.remove(0);
        let (first, second) = (s.piece("Store", "kai", &[]), s.piece("Tests", "rex", &[]));
        let (kai, rex) = (s.run("kai"), s.run("rex"));
        let to_stop = || s.b.store.write(|tx| tx.to_stop()).unwrap();
        // one piece: the others go on, and the moderator does not take it up
        s.b.boss("one", Act::Stop { post: Id(s.post), work: Some(first) });
        assert_eq!(to_stop(), [kai.session.id]);
        s.end(&kai, Some("killed"));
        s.rest();
        assert!(s.waiting().is_empty());
        let session = |id: i64| s.b.see(s.post).rows.session.into_iter().find(|x| x.id.0 == id).unwrap();
        assert_eq!((session(kai.session.id).state, session(kai.session.id).error), (SessionState::Halted, None));
        s.done(second, false);
        s.end(&rex, None);
        s.end(&s.run("vic"), None);
        assert_eq!((post().state, post().news), (PostState::Halted, false), "the boss knows");
        // a word on another piece leaves it stopped, one on it does not
        s.b.boss("other", say(s.post, Some(second.0), "Thanks"));
        s.end(&s.run("rex"), None);
        assert_eq!(post().state, PostState::Halted);
        assert!(s.work(first).stopped && !s.work(second).stopped);
        let before = s.work(first).rev;
        s.b.boss("it", Act::Resume { post: Id(s.post), work: Some(first) });
        assert!(!s.work(first).stopped && s.work(first).rev > before);
        s.b.boss("once more", Act::Stop { post: Id(s.post), work: Some(first) });
        s.b.boss("it said", say(s.post, Some(first.0), "Go on"));
        assert!(!s.work(first).stopped);
        let kai = s.run("kai");
        assert_eq!((kai.wakes.len(), kai.wakes[0].cut, kai.wakes[0].tries), (2, true, 0));
        // all of it
        s.b.boss("all", Act::Stop { post: Id(s.post), work: None });
        s.b.boss("again", Act::Stop { post: Id(s.post), work: None });
        assert_eq!((to_stop(), post().state), (vec![kai.session.id], PostState::Halted));
        s.end(&kai, None);
        assert!(s.waiting().is_empty());
        s.b.boss("on", Act::Resume { post: Id(s.post), work: None });
        assert_eq!((s.waiting().len(), post().state), (2, PostState::Doing));
        s.end(&s.run("kai"), None);
        s.b.boss("last", Act::Stop { post: Id(s.post), work: None });
        s.b.boss("comment", say(s.post, None, "Go on"));
        assert_eq!(s.waiting(), [is("vic", Why::Stuck, Some(first)), is("vic", Why::Said, None)]);
    }

    #[test]
    fn who_was_stopped_at_its_piece_goes_on_there_with_what_was_written_meanwhile() {
        let s = split();
        let first = s.piece("Store", "kai", &[]);
        let kai = s.run("kai");
        s.b.boss("said", say(s.post, None, "@kai And the buttons?"));
        s.b.boss("stop", Act::Stop { post: Id(s.post), work: None });
        s.end(&kai, None);
        s.b.boss("on", Act::Resume { post: Id(s.post), work: None });
        let kai = s.run("kai");
        assert_eq!(kai.work, Some(first.0));
        assert_eq!(
            kai.wakes.iter().map(|w| (w.why, w.cut)).collect::<Vec<_>>(),
            [(Why::Starts, true), (Why::Said, false)]
        );
        s.end(&kai, None);
        assert!(!s.waiting().iter().any(|(name, ..)| name == "kai"));
    }

    #[test]
    fn a_piece_done_in_another_run_is_not_started_again() {
        let s = split();
        let first = s.piece("Store", "kai", &[]);
        let kai = s.run("kai");
        s.b.boss("said", say(s.post, None, "@kai And the buttons?"));
        s.b.boss("stop", Act::Stop { post: Id(s.post), work: None });
        s.end(&kai, None);
        s.b.boss("on", Act::Resume { post: Id(s.post), work: None });
        assert!(s.waiting().contains(&is("kai", Why::Starts, Some(first))));
        // (it hears of the comment first, and does its piece as well)
        s.done(first, false);
        assert!(!s.waiting().iter().any(|(_, why, _)| *why == Why::Starts), "{:?}", s.waiting());
    }

    #[test]
    fn a_post_that_nobody_goes_on_with_wakes_its_moderator_once() {
        let b = bench();
        let post = b.post();
        let row = || b.see(post).rows.post.remove(0);
        let run = |error: Option<&str>| {
            let run = b.start().remove(0);
            let why = run.wakes.last().unwrap().why;
            end(&b.store, run.session.id, run.turn, error).unwrap();
            why
        };
        assert_eq!((run(None), row().state, row().news), (Why::Said, PostState::Doing, false));
        assert_eq!((run(None), row().state, row().news), (Why::Idle, PostState::Halted, true));
        assert!(b.start().is_empty());
        b.boss("seen", Act::Seen { post: Id(post) });
        assert!(!row().news && row().seen_at.is_some());
        // let go on, it is told again; a failure is the boss's to look at at once
        b.boss("on", Act::Resume { post: Id(post), work: None });
        assert_eq!((run(Some("no quota")), run(Some("no quota"))), (Why::Idle, Why::Idle));
        assert_eq!((row().state, row().news, row().error.as_deref()), (PostState::Halted, true, Some("no quota")));
        b.boss("on again", Act::Resume { post: Id(post), work: None });
        assert_eq!(row().error, None, "it is tried again");
        assert_eq!((run(None), row().state, row().error), (Why::Idle, PostState::Halted, None));
    }

    #[test]
    fn a_member_who_leaves_takes_nothing_along() {
        let s = split();
        let (first, next) = (s.piece("Store", "kai", &[]), s.piece("Tests", "kai", &[Id(1)]));
        assert_eq!(first, Id(1));
        let member = |name: &str| s.b.see(s.post).rows.member.into_iter().find(|m| m.name == name).unwrap();
        let kai = s.run("kai");
        let said = s.by(Who::Session(kai.session.id), say(s.post, None, "Which file?"));
        let what = |member: Option<Id>, name: &str| Act::Member {
            project: Id(s.b.project),
            member,
            name: name.into(),
            role: "backend".into(),
            engine: Engine::Codex,
            model: Some(" ".into()),
        };
        assert_eq!(s.b.code(Who::Boss, what(Some(member("rex").id), "rexx")), Refusal::NotFound, "a helper");
        assert_eq!(s.b.code(Who::Boss, what(None, "kai")), Refusal::Conflict);
        s.b.boss("same", what(Some(member("kai").id), "kai"));
        assert_eq!((member("kai").engine, member("kai").model), (Engine::Codex, None));

        s.rest();
        assert_eq!(s.b.code(Who::Boss, Act::Leave { member: member("vic").id }), Refusal::Conflict);
        s.b.boss("leave", Act::Leave { member: member("kai").id });
        assert!(member("kai").left);
        assert_eq!(s.b.store.write(|tx| tx.to_stop()).unwrap(), [kai.session.id]);
        assert_eq!(s.b.code(Who::Session(kai.session.id), say(s.post, None, "x")), Refusal::Unknown);
        s.end(&kai, None);
        assert_eq!(s.waiting(), [is("vic", Why::Stuck, Some(first))]);
        // what was for it is the moderator's
        s.b.boss("to it", say(s.post, Some(said.0), "@kai that one"));
        assert_eq!(s.waiting().last(), Some(&is("vic", Why::Said, Some(first))));
        s.ask(Act::Drop { work: first, result: "Gone".into() });
        assert_eq!(s.waiting().last(), Some(&is("vic", Why::Stuck, Some(next))));
        // its name is free again
        let new = s.b.boss("new", what(None, "kai")).id;
        assert_ne!(new, kai_id(&s));
    }

    #[test]
    fn what_ends_outside_a_run_leaves_no_post_lying_either() {
        // the one who was to go on leaves before its run starts
        for piece in [true, false] {
            let s = split();
            let about = piece.then(|| s.piece("Store", "kai", &[]));
            if !piece {
                s.b.boss("named", say(s.post, None, "@kai have a look"));
            }
            s.rest();
            assert_eq!(s.waiting().len(), 1);
            let kai = s.b.see(s.post).rows.member.into_iter().find(|m| m.name == "kai").unwrap().id;
            s.b.boss("leave", Act::Leave { member: kai });
            assert_eq!(s.waiting(), [is("vic", if piece { Why::Stuck } else { Why::Idle }, about)]);
        }
        // a question taken back when its moderator's run is over
        let s = split();
        let asked = s.ask(words(s.post, None, &[], None));
        s.rest();
        assert!(s.waiting().is_empty());
        s.ask(Act::Withdraw { question: asked });
        assert_eq!(s.waiting(), [is("vic", Why::Idle, None)]);
    }

    fn kai_id(s: &Split) -> Id {
        s.b.see(s.post).rows.member.iter().find(|m| m.name == "kai" && m.left).unwrap().id
    }

    #[test]
    fn a_new_engine_starts_a_new_conversation() {
        let b = bench();
        b.post();
        let run = b.start().remove(0);
        let session = || b.store.write(|tx| tx.session(run.session.id)).unwrap().unwrap();
        b.store
            .write(|tx| tx.handed_over((run.session.id, run.turn), (Engine::Claude, "one", "/project"), 0, ""))
            .unwrap();
        assert_eq!(session().talk_on(Engine::Claude), Some("one"));
        b.store.write(|tx| tx.set_member(run.session.member, "vic", "r", Engine::Agy, None)).unwrap();
        assert_eq!(session().talk_on(Engine::Agy), None);
        // the old one is known still, to follow it to its end and to put it away
        assert_eq!((session().engine, session().engine_ref.as_deref()), (Engine::Claude, Some("one")));
    }

    /// Whatever happens, an open post has somebody at work or queued, or a question, or it is halted for a
    /// reason. The members do at random what members can do.
    #[test]
    fn no_open_post_is_left_lying() {
        std::thread::scope(|s| {
            for part in 0..4 {
                s.spawn(move || (1..=6).for_each(|n| Any::new(part * 6 + n).go()));
            }
        });
    }

    struct Any {
        b: Bench,
        seed: u64,
        dice: u64,
        did: Vec<String>,
    }

    impl Any {
        fn new(seed: u64) -> Self {
            Self { b: bench(), seed, dice: seed.wrapping_mul(0x9E37_79B9_7F4A_7C15), did: vec![] }
        }

        fn roll(&mut self, sides: usize) -> usize {
            self.dice ^= self.dice << 13;
            self.dice ^= self.dice >> 7;
            self.dice ^= self.dice << 17;
            usize::try_from(self.dice % sides as u64).unwrap()
        }

        fn one<T: Clone>(&mut self, of: &[T]) -> Option<T> {
            if of.is_empty() { None } else { Some(of[self.roll(of.len())].clone()) }
        }

        /// What makes no sense just now is refused; that is fine.
        fn act(&mut self, who: Who, what: Act) {
            let tried = act(&self.b.store, who, &ask(&crate::store::random(), what.clone()));
            if let Err(Error::Broken(e)) = &tried {
                panic!("seed {}: {what:?}: {e:#}", self.seed);
            }
            if tried.is_ok() {
                self.did.push(format!("{who:?}: {what:?}"));
            }
        }

        fn go(&mut self) {
            for _ in 0..90 {
                match self.roll(10) {
                    0..3 => self.boss(),
                    3..5 => {
                        self.b.start();
                    }
                    _ => self.member(),
                }
                self.check();
            }
            // left alone, every post comes to a halt
            for _ in 0..600 {
                self.b.start();
                let open = self.b.store.open_turns().unwrap();
                if open.is_empty() {
                    break;
                }
                for t in open {
                    end(&self.b.store, t.session, t.turn, None).unwrap();
                    self.check();
                }
            }
            let posts = self.b.see(0).rows.post;
            assert!(posts.iter().all(|p| p.state != PostState::Doing), "seed {}", self.seed);
        }

        fn boss(&mut self) {
            let posts: Vec<Id> = self.b.see(0).rows.post.iter().map(|p| p.id).collect();
            let project = Id(self.b.project);
            let Some(post) = self.one(&posts) else {
                return self.act(Who::Boss, Act::Post { project, body: "First".into(), origin: None });
            };
            let rows = self.b.see(post.0).rows;
            let comments: Vec<Id> = rows.comment.iter().map(|c| c.id).collect();
            let works: Vec<Id> = rows.work.iter().map(|w| w.id).collect();
            let parent = if self.roll(3) == 0 { None } else { self.one(&comments) };
            let work = if self.roll(2) == 0 { None } else { self.one(&works) };
            let what = match self.roll(11) {
                0..3 => say(post.0, parent.map(|c| c.0), ["Go on", "@kai this", "@rex and @kai"][self.roll(3)]),
                3 if posts.len() < 6 => from(project.0, post.0, parent, "Another"),
                4 => Act::Join { post, into: self.one(&posts).unwrap() },
                5 | 6 => Act::Stop { post, work },
                7 => Act::Resume { post, work: None },
                8 => match rows.question.last() {
                    Some(q) => Act::Answer { question: q.id, option: None, body: Some("This".into()) },
                    None => Act::Seen { post },
                },
                9 => {
                    // (those with something to do: the others leave nothing behind)
                    let has_part = |m: &&Member| m.role.is_some() && rows.session.iter().any(|s| s.member == m.id);
                    let members: Vec<Id> = rows.member.iter().filter(has_part).map(|m| m.id).collect();
                    let Some(member) = self.one(&members) else { return };
                    Act::Leave { member }
                }
                _ => Act::Member {
                    project,
                    member: None,
                    name: "kai".into(),
                    role: "all".into(),
                    engine: Engine::Claude,
                    model: None,
                },
            };
            self.act(Who::Boss, what);
        }

        /// Someone who runs does something, or its run ends, or the core starts again.
        fn member(&mut self) {
            let open = self.b.store.open_turns().unwrap();
            let Some(t) = self.one(&open) else { return };
            let me = self.b.store.write(|tx| tx.session(t.session)).unwrap().unwrap();
            let (who, post) = (Who::Session(me.id), Id(me.post));
            let rows = self.b.see(post.0).rows;
            let works: Vec<Id> = rows.work.iter().map(|w| w.id).collect();
            let comments: Vec<Id> = rows.comment.iter().map(|c| c.id).collect();
            let (work, comment) = (self.one(&works), self.one(&comments));
            let store = |b: &Bench, f: &dyn Fn(&Tx) -> Result<(), Error>| {
                if let Err(Error::Broken(e)) = b.store.write(|tx| f(tx)) {
                    panic!("{e:#}");
                }
            };
            match self.roll(16) {
                0..4 => end(&self.b.store, me.id, t.turn, None).unwrap(),
                4 => end(&self.b.store, me.id, t.turn, Some("broke")).unwrap(),
                5 => {
                    for t in &open {
                        end(&self.b.store, t.session, t.turn, Some("never reached its engine")).unwrap();
                    }
                }
                6 => self.act(who, say(post.0, None, "@kai @rex what now?")),
                7 => self.act(who, say(post.0, None, "So it is")),
                8 if !me.moderates => {
                    let went = [Went::NotYet, Went::In, Went::Nowhere][self.roll(3)];
                    if let Some(w) = work {
                        store(&self.b, &|tx| done(tx, &owns(tx, &asking(tx, who)?, w.0)?, "Done", went));
                    }
                }
                8 | 9 => {
                    let name = ["kai", "rex"][self.roll(2)].to_string();
                    self.act(who, Act::Hire { post, name: name.clone(), role: "x".into(), stay: t.turn % 3 == 0 });
                    let after = work.into_iter().filter(|w| w.0 % 2 == 0).collect();
                    let (title, body, helpers) = ("Piece".into(), "Do it".into(), vec![]);
                    self.act(who, Act::Start { post, title, body, owner: name, helpers, after });
                }
                10 => self.act(who, words(post.0, work.filter(|w| w.0 % 2 == 0), &[], None)),
                11 => {
                    if let Some(q) = rows.question.last() {
                        self.act(who, Act::Withdraw { question: q.id });
                    }
                }
                12 => {
                    if let Some(work) = work {
                        self.act(who, Act::Drop { work, result: "No".into() });
                    }
                }
                13 => {
                    if let (Some(w), true) = (rows.work.iter().find(|w| w.state == WorkState::Review), me.moderates) {
                        store(&self.b, &|tx| merged(tx, w));
                    }
                }
                14 => self.act(who, from(self.b.project, post.0, comment, "")),
                _ => self.act(who, solve(post.0, "Done")),
            }
        }

        fn check(&self) {
            for post in self.b.see(0).rows.post {
                let rows = self.b.see(post.id.0).rows;
                let at_it = !post.working.is_empty() || rows.session.iter().any(|s| s.state == SessionState::Queued);
                let asked = rows.question.iter().any(|q| q.state == QuestionState::Open);
                let reason = self.b.store.write(|tx| {
                    Ok::<_, rusqlite::Error>(tx.stopped_by_boss(post.id.0)? || !tx.can_be_told(post.id.0)?)
                });
                let holds = match post.state {
                    PostState::Asking => asked,
                    PostState::Doing => at_it && !asked,
                    PostState::Halted => reason.unwrap() && !asked,
                    PostState::Done => !asked,
                };
                let last = &self.did[self.did.len().saturating_sub(12)..];
                assert!(holds, "seed {}: {post:?}\n{:?}\nafter {last:#?}", self.seed, rows.session);
            }
        }
    }

    #[test]
    fn what_is_solved_is_not_done_again_because_the_run_broke_off_after_it() {
        let s = split();
        crate::pieces::Pieces::new(s.b._dir.path())
            .act(&s.b.store, s.moderator, &ask("finished", solve(s.post, "Finished")))
            .unwrap();
        let me = s.session();
        end(&s.b.store, me.id, s.turn, Some("engine disappeared")).unwrap();
        assert_eq!(s.b.see(s.post).rows.post[0].state, PostState::Done);
        assert!(s.waiting().is_empty(), "already solved, scheduled again: {:?}", s.waiting());
    }

    #[test]
    fn a_question_about_a_finished_piece_outlives_a_stop() {
        let s = split();
        let piece = s.piece("Export", "kai", &[]);
        let owner = s.run("kai");
        s.done(piece, false);
        s.end(&owner, None);
        s.b.boss("question", say(s.post, Some(piece.0), "Which units did you use?"));
        let question = s.run("kai");
        assert_eq!(question.work, Some(piece.0));
        s.b.boss("stop", Act::Stop { post: Id(s.post), work: None });
        // The run was stopped at the launch gate before its engine got the question.
        s.b.store.write(|tx| tx.never_began((question.session.id, question.turn))).unwrap();
        s.end(&question, None);
        s.b.boss("on", Act::Resume { post: Id(s.post), work: None });
        assert!(s.waiting().contains(&is("kai", Why::Said, Some(piece))), "lost question: {:?}", s.waiting());
    }

    #[test]
    fn what_the_boss_said_to_one_who_fails_is_the_moderators() {
        let s = split();
        s.b.boss("question", say(s.post, None, "@kai Attach the receipt before closing."));
        for _ in 0..2 {
            let k = s.run("kai");
            s.end(&k, Some("engine could not start"));
        }
        let pieces = crate::pieces::Pieces::new(s.b._dir.path());
        let result = pieces.act(&s.b.store, s.moderator, &ask("finished", solve(s.post, "Done")));
        let Err(Error::Refused(r)) = result else { panic!("solved without them: {result:?}") };
        assert!(r.message.contains("Attach the receipt"), "{}", r.message);
        // it has them now
        pieces.act(&s.b.store, s.moderator, &ask("finished now", solve(s.post, "Done"))).unwrap();
    }

    #[test]
    fn a_post_is_not_solved_before_the_engine_has_what_the_boss_said() {
        let s = split();
        s.b.boss("question", say(s.post, None, "@kai Attach the receipt before closing."));
        let k = s.run("kai");
        assert!(k.session.engine_ref.is_none());
        let pieces = crate::pieces::Pieces::new(s.b._dir.path());
        let result = pieces.act(&s.b.store, s.moderator, &ask("finished", solve(s.post, "Done")));
        assert!(result.is_err(), "{result:?}");
        let given = (Engine::Codex, "c1", "/there");
        s.b.store.write(|tx| tx.handed_over((k.session.id, k.turn), given, 0, "v1")).unwrap();
        // (written down before the engine is given it)
        assert!(pieces.act(&s.b.store, s.moderator, &ask("too soon", solve(s.post, "Done"))).is_err());
        s.b.store.write(|tx| tx.heard(k.turn)).unwrap();
        pieces.act(&s.b.store, s.moderator, &ask("finished now", solve(s.post, "Done"))).unwrap();
    }

    #[test]
    fn going_on_with_one_piece_leaves_the_others_as_they_are() {
        let s = split();
        let a = s.piece("First", "kai", &[]);
        let b = s.piece("Second", "rex", &[]);
        for _ in 0..2 {
            let k = s.run("kai");
            s.end(&k, Some("engine could not start"));
        }
        s.b.boss("stop", Act::Stop { post: Id(s.post), work: Some(b) });
        assert!(!s.waiting().contains(&is("kai", Why::Starts, Some(a))));
        s.b.boss("on", Act::Resume { post: Id(s.post), work: Some(b) });
        assert!(
            !s.waiting().contains(&is("kai", Why::Starts, Some(a))),
            "also restarted first piece: {:?}",
            s.waiting()
        );
    }

    fn moderator_of(s: &Split, post: Id) -> Given {
        s.b.store
            .write(|tx| {
                let ready = tx.ready()?.into_iter().find(|r| r.post == post.0 && r.moderates).unwrap();
                begin(tx, &ready)
            })
            .unwrap()
            .unwrap()
    }

    #[test]
    fn a_free_folder_does_not_end_the_wait_for_another_post() {
        let s = split();
        let post =
            |body: &str| s.b.boss(body, Act::Post { project: Id(s.b.project), body: body.into(), origin: None }).id;
        let (holder, prerequisite) = (post("uses folder"), post("makes input"));
        let h = moderator_of(&s, holder);
        let pieces = crate::pieces::Pieces::new(s.b._dir.path());
        pieces.act(&s.b.store, Who::Session(h.session.id), &ask("take", Act::Place { post: holder })).unwrap();
        assert!(pieces.act(&s.b.store, s.moderator, &ask("also", Act::Place { post: Id(s.post) })).is_err());
        assert_eq!(s.b.store.write(|tx| tx.post(s.post)).unwrap().unwrap().waits_for, Some(holder));
        s.ask(Act::Wait { post: Id(s.post), other: prerequisite });
        pieces.act(&s.b.store, Who::Session(h.session.id), &ask("made", solve(holder.0, "Folder available"))).unwrap();
        assert_eq!(
            s.b.store.write(|tx| tx.waits_on(s.post)).unwrap(),
            Some(prerequisite.0),
            "unrelated input is still outstanding"
        );
    }

    #[test]
    fn a_stopped_post_makes_way_whoever_was_the_last_at_it() {
        let s = split();
        let follower =
            s.b.boss("next", Act::Post { project: Id(s.b.project), body: "Needs folder".into(), origin: None }).id;
        let f = moderator_of(&s, follower);
        let pieces = crate::pieces::Pieces::new(s.b._dir.path());
        pieces.act(&s.b.store, s.moderator, &ask("take", Act::Place { post: Id(s.post) })).unwrap();
        assert!(
            pieces.act(&s.b.store, Who::Session(f.session.id), &ask("also", Act::Place { post: follower })).is_err()
        );
        assert_eq!(s.b.store.write(|tx| tx.post(follower.0)).unwrap().unwrap().waits_for, Some(Id(s.post)));
        end(&s.b.store, f.session.id, f.turn, None).unwrap();
        s.piece("Current", "kai", &[]);
        let k = s.run("kai");
        s.rest();
        s.b.boss("stop", Act::Stop { post: Id(s.post), work: None });
        s.end(&k, None);
        let next = s.b.store.write(|tx| tx.post(follower.0)).unwrap().unwrap();
        assert_eq!(s.b.store.write(|tx| tx.post(s.post)).unwrap().unwrap().state, PostState::Halted);
        assert_ne!(next.waits_for, Some(Id(s.post)), "waits on a halted post with no moderator running");
    }

    #[test]
    fn whose_time_comes_just_after_the_look_is_not_forgotten() {
        let b = bench();
        let _ = b.post();
        let k = b.start().remove(0);
        over(&b.store, k.session.id, k.turn, Some(("offline", Again::Away))).unwrap();
        assert!(b.start().is_empty());
        b.store.write(|tx| tx.pauses_are_over()).unwrap();
        let next = |looked: i64| b.store.write(|tx| tx.next_try(Ms(looked))).unwrap();
        assert_eq!(next(-1), Some(std::time::Duration::ZERO), "not over yet at the last look");
        assert_eq!(next(1), None, "there was no place for it then: what ends a run makes one");
    }

    #[test]
    fn a_piece_that_is_done_is_not_done_again_because_the_run_broke_off_after_it() {
        let s = split();
        let piece = s.piece("Export", "kai", &[]);
        let owner = s.run("kai");
        s.done(piece, true);
        s.end(&owner, Some("engine disappeared"));
        s.rest();
        assert_eq!(s.waiting(), [is("vic", Why::Done, Some(piece))]);
    }

    #[test]
    fn a_moderator_is_told_who_did_not_hear_the_boss_and_why() {
        let s = split();
        let said = s.b.boss("question", say(s.post, None, "@kai Attach the receipt.")).id;
        s.rest();
        for _ in 0..2 {
            let k = s.run("kai");
            s.end(&k, Some("engine could not start"));
        }
        assert_eq!(s.waiting(), [is("vic", Why::Lost, None)]);
        let vic = s.run("vic");
        let news = s.b.store.write(|tx| {
            Ok::<_, anyhow::Error>(crate::run::thread(tx, s.b._dir.path(), s.post, &vic.session, None)?.all(&vic.wakes))
        });
        let news = news.unwrap();
        let told =
            format!("Comment {} of the boss was for kai, whose turns about it failed: engine could not start", said.0);
        assert!(news.contains(&told) && news.contains("Attach the receipt."), "{news}");
    }

    #[test]
    fn a_stopped_post_keeps_its_folder_until_its_last_run_has_ended() {
        let s = split();
        let next = s.b.boss("next", Act::Post { project: Id(s.b.project), body: "Next".into(), origin: None }).id;
        let run = moderator_of(&s, next);
        let p = crate::pieces::Pieces::new(s.b._dir.path());
        let place = |who, id, key| p.act(&s.b.store, who, &ask(key, Act::Place { post: id }));
        place(s.moderator, Id(s.post), "take").unwrap();
        s.b.boss("stop", Act::Stop { post: Id(s.post), work: None });
        assert!(place(Who::Session(run.session.id), next, "too soon").is_err(), "it may still write there");
        s.end(&run, None);
        assert!(s.waiting().is_empty());
        s.rest();
        assert_eq!(s.waiting().iter().map(|w| w.1).collect::<Vec<_>>(), [Why::Free]);
        let run = moderator_of(&s, next);
        place(Who::Session(run.session.id), next, "now").unwrap();
    }

    #[test]
    fn a_request_asked_again_is_refused_with_the_same_words() {
        let s = split();
        let p = crate::pieces::Pieces::new(s.b._dir.path());
        let piece = s.piece("Export", "kai", &[]);
        let kai = Who::Session(s.run("kai").session.id);
        let twice = |who, request: Request| {
            for _ in 0..2 {
                let Err(Error::Refused(r)) = p.act(&s.b.store, who, &request) else { panic!("it went through") };
                assert!(r.message.contains("Attach the receipt"), "{}", r.message);
            }
        };
        s.b.boss("about it", say(s.post, Some(piece.0), "Attach the receipt first."));
        let done = || Act::Done { work: piece, result: "Exported".into() };
        twice(kai, ask("done", done()));
        p.act(&s.b.store, kai, &ask("done now", done())).unwrap();
        s.b.boss("more", say(s.post, None, "Attach the receipt to the post."));
        twice(s.moderator, ask("solved", solve(s.post, "Done")));
        p.act(&s.b.store, s.moderator, &ask("solved now", solve(s.post, "Done"))).unwrap();
    }
}
