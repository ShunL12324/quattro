//! The front desk's memory (the lead in the main chat, where threads are tasks: crate::work). It
//! starts afresh often, and small: its rules, the open threads, the knowledge base, what was said
//! lately between it and the boss, and what it wrote down for itself ([`NOTES`]).
//!
//! A turn begins with a new session when
//! - the conversation it had holds more than [`SMALL`], and it rested for [`REST`] (its engine would
//!   read all of it anew by then, so a small start costs less, not more),
//! - its last turn ended well (else it goes on with what it was at), and
//! - its latest question to the boss is neither open nor answered by what wakes it.
//!
//! The first time it is asked before to write down what only it knows ([`Notice::desk_notes`]), and
//! starts afresh only right after the turn it did that in; the
//! conversation from before is set aside, not ended, and taken up again when threads are only chats.
//! All of it at the beginning of a turn, so never within one; messages and wake-ups are the member's,
//! not the session's, and stay.
//!
//! [`Notice::desk_notes`]: crate::coded::Notice::desk_notes

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use anyhow::Result;

use crate::app::App;
use crate::model::{BOSS, Group, Member, Message, now};
use crate::prompts::format_message;
use crate::store::Store;

/// Tokens in a conversation that are still small. (A new one holds about 40,000 after its first turn.)
const SMALL: i64 = 60_000;
/// Claude keeps a conversation at hand for five minutes.
const REST: chrono::TimeDelta = chrono::TimeDelta::minutes(5);
/// Messages between the boss and the front desk a new session is shown, and how much of each.
const LATELY: i64 = 25;
const EACH: usize = 1500;
/// The document it keeps for itself, and how much of it a new session is shown.
pub const NOTES: &str = "headquarters-notes.md";
/// Its name before: read as long as there is no [`NOTES`].
const OLD_NOTES: &str = "front-desk.md";
const NOTES_SHOWN: usize = 8000;
/// So often it is asked for them without writing any: then it stays in the conversation it has.
const ASKED: i64 = 3;

/// What is kept of the front desk's sessions (`Store::desk`).
#[derive(Default, Clone, Debug, PartialEq, Eq)]
pub struct Kept {
    /// The message that asked it to write down what is under way.
    pub asked: Option<i64>,
    /// How often it was asked since it last wrote.
    pub times: i64,
    /// When it first started afresh; the conversation it had before, and on which engine.
    pub since: Option<String>,
    pub session: Option<String>,
    pub engine: String,
}

/// Which turn of a member took a message.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Taken {
    LastTurn,
    Before,
}

/// With what memory a turn begins.
#[derive(Debug, PartialEq, Eq)]
pub enum Start {
    /// The one it has.
    Same,
    /// The one it has, for the last time: it is asked to write down what is under way.
    Ask,
    /// A new one.
    Fresh,
    /// The one from before the front desk.
    Back,
}

/// Decides it, before the turn takes its messages (`pending`).
pub fn start(db: &Store, home: &Path, g: &Group, m: &Member, pending: &[Message]) -> Result<Start> {
    if g.project.is_some() || !m.is_lead {
        return Ok(Start::Same);
    }
    let kept = db.desk(m.id)?;
    if !g.thread_tasks {
        let back = kept.is_some_and(|k| {
            let before = Member { session_id: k.session.clone(), ..m.clone() };
            k.engine == m.engine && crate::engine::has_conversation(&before)
        });
        return Ok(if back { Start::Back } else { Start::Same });
    }
    if m.session_id.is_none() || asks(db, g, m, pending)? {
        return Ok(Start::Same);
    }
    let first = kept.as_ref().is_none_or(|k| k.since.is_none());
    if let Some((k, id)) = kept.as_ref().and_then(|k| Some((k, k.asked?))).filter(|_| first) {
        match (db.has_read(m.id, id)?, wrote(db, home, g, id)?) {
            (None, _) => return Ok(Start::Same),
            (Some(Taken::LastTurn), true) => return Ok(Start::Fresh),
            // (what it wrote before other turns is old by now: it is asked again, like one that did not)
            (Some(Taken::Before), true) => {}
            (Some(_), false) if k.times >= ASKED => return Ok(Start::Same),
            (Some(_), false) => {}
        }
    }
    let Some((used, ended)) = db.last_context(m.id)? else { return Ok(Start::Same) };
    let rested = chrono::DateTime::parse_from_rfc3339(&ended).is_ok_and(|e| chrono::Utc::now() - e.to_utc() >= REST);
    Ok(match first {
        _ if used <= SMALL || !rested => Start::Same,
        true => Start::Ask,
        false => Start::Fresh,
    })
}

/// Whether [`NOTES`] was written since a message (the same text again counts: `App::library_write`).
fn wrote(db: &Store, home: &Path, g: &Group, since: i64) -> Result<bool> {
    let asked = chrono::DateTime::parse_from_rfc3339(&db.message(g.id, since)?.created_at)?;
    let doc = read_notes(&crate::library::dir(home, g.id));
    Ok(doc.is_some_and(|(_, r)| r.doc.updated_ms >= asked.timestamp_millis()))
}

fn read_notes(library: &Path) -> Option<(&'static str, crate::library::Read)> {
    [NOTES, OLD_NOTES].into_iter().find_map(|name| Some((name, crate::library::read(library, name).ok()?)))
}

/// Whether its latest question to the boss is open, or one answered just now: what it had in mind
/// counts. (Older ones left open would keep its conversation for good.)
fn asks(db: &Store, g: &Group, m: &Member, pending: &[Message]) -> Result<bool> {
    let last = db.last_ask(g.id, &m.name, i64::MAX)?;
    if last.is_some() && db.open_asks(g.id)?.iter().any(|a| Some(a.id) == last) {
        return Ok(true);
    }
    for x in pending.iter().filter(|x| x.sender == BOSS) {
        let answers = match x.reply_to {
            Some(id) => db.message(g.id, id).is_ok_and(|a| a.kind == "ask" && a.sender == m.name),
            None => match db.last_ask(g.id, &m.name, x.id)? {
                Some(ask) => !db.boss_said_between(g.id, &m.name, ask, x.id)?,
                None => false,
            },
        };
        if answers {
            return Ok(true);
        }
    }
    Ok(false)
}

/// Gives the member the session its turn begins with. (The engine's part, off the store: [`leave`].)
pub fn change(db: &Store, home: &Path, m: &Member, start: &Start) -> Result<()> {
    match start {
        Start::Same | Start::Ask => {}
        Start::Fresh => {
            let kept = db.desk(m.id)?.unwrap_or_default();
            if kept.since.is_none() {
                // what the engine knows of the session goes aside with it
                if let Err(e) = std::fs::copy(state(home, m, ""), state(home, m, ".kept")) {
                    eprintln!("quattro: setting the lead's conversation aside: {e}");
                }
                let first =
                    Kept { since: Some(now()), session: m.session_id.clone(), engine: m.engine.clone(), ..kept };
                db.set_desk(m.id, Some(&first))?;
            }
            db.set_session(m.id, None)?;
        }
        Start::Back => {
            let kept = db.desk(m.id)?.unwrap_or_default();
            std::fs::copy(state(home, m, ".kept"), state(home, m, ""))?;
            db.set_session(m.id, kept.session.as_deref())?;
            db.set_desk(m.id, None)?;
        }
    }
    Ok(())
}

/// Where an engine keeps what it knows of the member's session (crate::engine).
fn state(home: &Path, m: &Member, aside: &str) -> PathBuf {
    home.join("members").join(m.id.to_string()).join(format!("{}{aside}.json", m.engine))
}

/// The process of the session a turn did not go on with (`m`: with that session) goes. `keep`: its
/// conversation is taken up again some day.
pub fn leave(home: &Path, m: &Member, keep: bool) {
    // (Codex and Antigravity: one process for more than this session, which goes on)
    if m.engine != "claude" || m.session_id.is_none() || tokio::runtime::Handle::try_current().is_err() {
        return;
    }
    let (home, m) = (home.to_path_buf(), m.clone());
    tokio::spawn(async move {
        // (one still at work on something in the background gets its time: an hour)
        for _ in 0..60 {
            if crate::engine::park(&m).await {
                break;
            }
            tokio::time::sleep(Duration::from_secs(60)).await;
        }
        if !keep {
            crate::engine::replace(&home, &m).await;
        }
    });
}

/// What a session that does not remember the main chat is told at its beginning: `None` for one that
/// goes on. `shown`: messages its wake-up has anyway.
pub fn told(app: &App, g: &Group, m: &Member, start: &Start, shown: &[i64]) -> Result<Option<String>> {
    let desk = g.project.is_none() && g.thread_tasks && m.is_lead;
    let back = *start == Start::Back;
    let small = desk && m.session_id.is_none();
    if !back && !small {
        return Ok(None);
    }
    let (lately, wakeups) = {
        let db = app.db();
        (db.lately(g.id, &m.name, LATELY)?, db.wakeups(g.id)?)
    };
    let lately: Vec<&Message> = lately.iter().filter(|x| !shown.contains(&x.id)).collect();
    let mut s = String::from(if back {
        "## Your memory\nThreads are only chats again in this project, so you take up the conversation you had before \
         they were tasks. What happened since then you do not remember: see `quattro board`, `quattro thread` and what \
         was said lately.\n"
    } else {
        "## Your memory\nYou begin with a small one, on purpose: this wake-up, and what you look up. What was here \
         before is in the chat (`quattro read --before ID`), the threads and the knowledge base.\n"
    });
    let mut wakes = wakeups.iter().filter(|w| w.member_id == m.id).peekable();
    if wakes.peek().is_some() {
        s.push_str("\n### Wake-ups you have set\n");
        for w in wakes {
            let when = w.due_at.as_deref().map(|t| format!("at {t}: ")).unwrap_or_default();
            s.push_str(&format!("- #{} {when}{}\n", w.id, w.note));
        }
    }
    if let Some((name, notes)) = notes(&app.library_dir(g.id)) {
        let moved = if name == NOTES { String::new() } else { format!(": from now on `{NOTES}`") };
        s.push_str(&format!("\n### What you wrote down for yourself ({name}{moved})\n{notes}\n"));
    }
    if !lately.is_empty() {
        s.push_str("\n### Said lately between the boss and you\n");
        for x in lately {
            let mut x = x.clone();
            if x.text.chars().count() > EACH {
                x.text = x.text.chars().take(EACH).collect::<String>() + " […]";
            }
            s.push_str(&format_message(&x, false));
            s.push('\n');
        }
    }
    s.push('\n');
    Ok(Some(s))
}

fn notes(library: &Path) -> Option<(&'static str, String)> {
    let (name, read) = read_notes(library)?;
    let text = read.text?;
    let cut = text.chars().count() > NOTES_SHOWN;
    let shown: String = text.trim().chars().take(NOTES_SHOWN).collect();
    let shown =
        if cut { format!("{shown}\n[…] (the rest: `quattro lib read {name}`; keep it short)") } else { shown };
    (!shown.is_empty()).then_some((name, shown))
}

impl App {
    /// Asks the lead to write down what only its conversation holds: it starts afresh after that.
    pub(crate) fn ask_desk_notes(&self, g: &Group, lead: &Member) -> Result<()> {
        let asked = self.notified(g.id, crate::coded::Notice::desk_notes(&lead.name, NOTES), &[&lead.name]);
        let db = self.db();
        let times = match db.desk(lead.id)? {
            Some(Kept { asked: Some(id), times, .. }) if !wrote(&db, &self.cfg.home, g, id)? => times,
            _ => 0,
        };
        db.set_desk(lead.id, Some(&Kept { asked, times: times + 1, ..Kept::default() }))
    }

    /// Threads are tasks from now on: a lead with a long conversation is asked at once.
    pub(crate) fn desk_opens(&self, g: &Group) -> Result<()> {
        let lead = {
            let db = self.db();
            let lead = db.lead(g.id)?;
            let long = db.last_context(lead.id)?.is_some_and(|(used, _)| used > SMALL);
            if lead.session_id.is_none() || !long || db.desk(lead.id)?.is_some() {
                return Ok(());
            }
            lead
        };
        self.ask_desk_notes(g, &lead)
    }
}

/// The whole of it for one turn, before its messages are taken: the member as it begins, and how.
pub fn begin(app: &Arc<App>, db: &Store, g: &Group, m: &Member, pending: &[Message]) -> (Member, Start) {
    let begun = (|| -> Result<(Member, Start)> {
        let start = start(db, &app.cfg.home, g, m, pending)?;
        change(db, &app.cfg.home, m, &start)?;
        if !g.thread_tasks {
            // a turn where threads are only chats: the next switch-on begins from the start
            db.set_desk(m.id, None)?;
        }
        Ok((db.member(m.id)?, start))
    })();
    match begun {
        Ok((now, start)) => {
            if matches!(start, Start::Fresh | Start::Back) {
                let kept = db.desk(m.id).ok().flatten().is_some_and(|k| k.session == m.session_id);
                leave(&app.cfg.home, m, kept);
            }
            (now, start)
        }
        // (it goes on with what it has: nothing depends on this)
        Err(e) => {
            eprintln!("quattro: the front desk's memory: {e:#}");
            (m.clone(), Start::Same)
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::app::Config;
    use crate::model::ContextUse;
    use crate::scheduler::prepare;
    use crate::store::{MemberConfig, MessageExtra};

    struct Demo {
        app: Arc<App>,
        home: PathBuf,
        g: i64,
        lead: i64,
    }

    impl Drop for Demo {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.home);
        }
    }

    /// A lead (on an engine that is not started for this) in the session "old", its file with it.
    fn demo(name: &str) -> Demo {
        let home = std::env::temp_dir().join(format!("quattro-desk-{name}-{}", std::process::id()));
        std::fs::create_dir_all(&home).unwrap();
        let cfg = Config { home: home.clone(), port: 0, max_running: 16, bin: PathBuf::new(), token: String::new() };
        let app = App::new(cfg, Store::memory());
        let (g, lead) = {
            let db = app.db();
            let g = db.create_group("demo", &home.to_string_lossy()).unwrap();
            let agy = MemberConfig { engine: Some("agy".into()), ..Default::default() };
            let lead = db.create_member(g.id, "lead", true, &agy).unwrap();
            db.create_member(g.id, "kai", false, &agy).unwrap();
            db.set_session(lead.id, Some("old")).unwrap();
            (g.id, lead)
        };
        let d = Demo { app, home, g, lead: lead.id };
        std::fs::create_dir_all(state(&d.home, &lead, "").parent().unwrap()).unwrap();
        d.engine_has("old");
        d
    }

    impl Demo {
        fn lead(&self) -> Member {
            self.app.db().member(self.lead).unwrap()
        }

        fn engine_has(&self, session: &str) {
            std::fs::write(state(&self.home, &self.lead(), ""), session).unwrap();
        }

        fn engine_file(&self) -> String {
            std::fs::read_to_string(state(&self.home, &self.lead(), "")).unwrap()
        }

        fn boss(&self, text: &str) -> i64 {
            self.app.post(self.g, BOSS, text, &MessageExtra::default()).unwrap().id
        }

        /// How a turn of a member would begin now.
        fn start(&self, id: i64) -> Start {
            let db = self.app.db();
            let m = db.member(id).unwrap();
            start(&db, &self.home, &db.group(m.group_id).unwrap(), &m, &db.pending(id).unwrap()).unwrap()
        }

        /// One whole turn of the lead: the session it began with, what it was told, the messages it
        /// took. It ends with this much context, so long ago; a new session gets the name `then`.
        fn turn(&self, used: i64, minutes_ago: i64, then: &str) -> (Option<String>, String, Vec<i64>) {
            let took = self.app.db().pending(self.lead).unwrap().iter().map(|m| m.id).collect();
            let t = prepare(&self.app, &self.lead()).unwrap();
            let had = self.lead().session_id;
            {
                let db = self.app.db();
                if had.is_none() {
                    db.set_session(self.lead, Some(then)).unwrap();
                }
                db.set_run_usage(t.run.id, None, Some(&ContextUse { used, size: None })).unwrap();
                db.finish_run(t.run.id, "ok", None).unwrap();
                db.ack_run(t.run.id).unwrap();
                db.set_status(self.lead, "idle", "").unwrap();
            }
            if had.is_none() {
                self.engine_has(then);
            }
            self.ended(minutes_ago);
            (had, t.prompt, took)
        }

        fn ended(&self, minutes_ago: i64) {
            let at = (chrono::Utc::now() - chrono::Duration::minutes(minutes_ago)).to_rfc3339();
            self.app.db().sql(&format!("UPDATE runs SET ended_at = '{at}'"));
        }

        /// The lead writes its notes.
        fn wrote(&self, text: &str) {
            let mut body = tempfile::NamedTempFile::new_in(&self.home).unwrap();
            std::io::Write::write_all(&mut body, text.as_bytes()).unwrap();
            let library = self.app.library_dir(self.g);
            let _ = std::fs::remove_file(library.join(NOTES));
            let add = crate::library::Mode::Add;
            crate::library::write(&library, NOTES, Some(body.into_temp_path()), Some("s"), "lead", add).unwrap();
        }

        /// The question for the notes that waits for the lead.
        fn asked(&self) -> bool {
            let db = self.app.db();
            let waits = db.pending(self.lead).unwrap();
            waits.iter().any(|m| m.meta.as_ref().is_some_and(|v| v["code"] == "desk_notes"))
        }

        fn waits(&self) -> Vec<i64> {
            self.app.db().pending(self.lead).unwrap().iter().map(|m| m.id).collect()
        }
    }

    #[tokio::test]
    async fn the_front_desk_starts_afresh_only_when_long_and_at_rest() {
        let d = demo("when");
        d.boss("hello");
        d.turn(150_000, 60, "");
        d.boss("again");
        assert_eq!(d.start(d.lead), Start::Same, "threads are only chats");
        // (switched on without the question at once, which has its own test)
        d.app.db().set_thread_tasks(d.g, true).unwrap();
        assert_eq!(d.start(d.lead), Start::Ask, "the first time it writes down what is under way");

        let first =
            Kept { since: Some(now()), session: Some("before".into()), engine: "agy".into(), ..Default::default() };
        d.app.db().set_desk(d.lead, Some(&first)).unwrap();
        assert_eq!(d.start(d.lead), Start::Fresh);
        d.ended(2);
        assert_eq!(d.start(d.lead), Start::Same, "only just at rest");
        d.ended(60);
        d.app.db().sql("UPDATE runs SET status = 'failed'");
        assert_eq!(d.start(d.lead), Start::Same, "it goes on with what it was at");
        d.app.db().sql("UPDATE runs SET status = 'ok'");
        d.app.db().sql(r#"UPDATE runs SET context = '{"used":60000,"size":null}'"#);
        assert_eq!(d.start(d.lead), Start::Same, "small");
        d.app.db().sql(r#"UPDATE runs SET context = '{"used":60001,"size":null}'"#);
        assert_eq!(d.start(d.lead), Start::Fresh);

        // its question is open, or answered by what wakes it
        let extra = MessageExtra { ask: true, ..Default::default() };
        let ask = d.app.post(d.g, "lead", "blue or green?", &extra).unwrap().id;
        assert_eq!(d.start(d.lead), Start::Same, "asks");
        d.boss("blue");
        assert_eq!(d.start(d.lead), Start::Same, "answered");
        d.app.db().sql("UPDATE inbox SET acked = 1");
        d.app.post(d.g, "lead", "blue it is", &MessageExtra::default()).unwrap();
        d.boss("thanks");
        assert_eq!(d.start(d.lead), Start::Fresh);
        d.app.post(d.g, BOSS, "no, green", &MessageExtra { reply_to: Some(ask), ..Default::default() }).unwrap();
        assert_eq!(d.start(d.lead), Start::Same, "a later answer to it");

        // nobody else: another member, and who answers for a thread
        let kai = d.app.member(d.g, "kai").unwrap();
        d.app.db().sql(&format!("UPDATE members SET session_id = 'k' WHERE id = {}", kai.id));
        d.app.db().sql(&format!("UPDATE runs SET member_id = {}", kai.id));
        assert_eq!(d.start(kai.id), Start::Same);
        let to = crate::work::To { title: "t".into(), goal: "g".into(), ..Default::default() };
        let t = d.app.open_thread(d.g, "lead", &to).unwrap().id;
        let owner = d.app.db().lead(t).unwrap().id;
        d.app.db().sql(&format!("UPDATE members SET session_id = 'o' WHERE id = {owner}"));
        d.app.db().sql(&format!("UPDATE runs SET member_id = {owner}"));
        assert_eq!(d.start(owner), Start::Same);
    }

    #[tokio::test]
    async fn no_message_or_wake_up_is_lost_by_a_small_start() {
        let d = demo("lost");
        let said = d.boss("the footer must be blue");
        d.turn(150_000, 60, "");
        let later = crate::wakeups::New {
            group_id: d.g,
            member_id: d.lead,
            member: "lead".into(),
            note: "look at the build".into(),
            due_at: Some("2099-01-01T00:00:00+00:00".into()),
            cmd: None,
            cwd: None,
            every: 0,
            card: None,
        };
        let wake = d.app.db().add_wakeup(&later).unwrap().id;

        // switched on: a long conversation is asked at once, once
        d.app.set_thread_tasks(d.g, true).unwrap();
        let asked = d.waits();
        assert_eq!(d.app.db().message(d.g, asked[0]).unwrap().meta.unwrap()["code"], "desk_notes");
        d.app.set_thread_tasks(d.g, true).unwrap();
        assert_eq!(d.waits(), asked);
        let (had, prompt, _) = d.turn(151_000, 0, "");
        assert_eq!((had.as_deref(), prompt.contains("## Your memory")), (Some("old"), false));

        // … and the next turn is small, though it has not rested: with what waits, and what it wrote
        d.wrote("promised: a page by noon");
        let new = d.boss("and a menu");
        let (had, prompt, took) = d.turn(70_000, 1, "small");
        assert_eq!((had, took), (None, vec![new]));
        for has in ["and a menu", "the footer must be blue", "look at the build", "promised: a page by noon"] {
            assert_eq!(prompt.matches(has).count(), 1, "{has}: {prompt}");
        }
        assert!(prompt.find("the footer must be blue") < prompt.find("and a menu"));
        assert!(d.waits().is_empty() && said < new);
        assert_eq!(d.app.db().wakeups(d.g).unwrap()[0].id, wake);

        // it goes on while it is in use, and starts anew after a rest
        d.boss("one");
        assert_eq!(d.turn(80_000, 60, "").0.as_deref(), Some("small"));
        d.boss("two");
        assert_eq!(d.turn(50_000, 60, "small-2").0, None);
        assert_eq!(d.app.db().desk(d.lead).unwrap().unwrap().session.as_deref(), Some("old"), "the first is kept");

        // switched off: the conversation from before, told what it missed
        d.app.set_thread_tasks(d.g, false).unwrap();
        let back = d.boss("three");
        let (had, prompt, took) = d.turn(150_000, 60, "");
        assert_eq!((had.as_deref(), took, d.engine_file().as_str()), (Some("old"), vec![back], "old"));
        assert!(prompt.contains("take up the conversation you had before"));
        d.boss("four");
        assert_eq!(d.start(d.lead), Start::Same);
        assert_eq!(d.app.db().desk(d.lead).unwrap(), None);
    }

    #[tokio::test]
    async fn asked_within_a_turn_it_has_the_note_in_that_turn_or_the_next() {
        let d = demo("ask");
        d.boss("hello");
        d.turn(150_000, 60, "");
        d.app.db().set_thread_tasks(d.g, true).unwrap();
        d.boss("go");
        assert_eq!(d.turn(150_000, 60, "").0.as_deref(), Some("old"));
        let asked = d.waits();
        assert_eq!(asked.len(), 1, "the note waits: this turn did not take it");
        let (had, _, took) = d.turn(150_000, 60, "");
        assert_eq!((had.as_deref(), took), (Some("old"), asked));
        d.wrote("nothing promised");
        d.boss("next");
        assert_eq!(d.start(d.lead), Start::Fresh);
    }

    #[tokio::test]
    async fn a_first_small_start_needs_notes_just_written() {
        let d = demo("notes");
        d.boss("hello");
        d.turn(150_000, 60, "");
        d.wrote("from long ago");
        let long_ago = std::time::SystemTime::now() - Duration::from_secs(3600);
        let file = d.app.library_dir(d.g).join(NOTES);
        std::fs::File::options().append(true).open(&file).unwrap().set_modified(long_ago).unwrap();
        d.app.set_thread_tasks(d.g, true).unwrap();
        assert!(d.asked());
        d.turn(150_000, 60, "");

        // it wrote, but then went on in the conversation (its question was open): asked again
        d.wrote("day one");
        d.boss("one");
        assert_eq!(d.start(d.lead), Start::Fresh);
        let ask = MessageExtra { ask: true, ..Default::default() };
        d.app.post(d.g, "lead", "blue or green?", &ask).unwrap();
        d.boss("green");
        assert_eq!(d.turn(150_000, 60, "").0.as_deref(), Some("old"));
        d.boss("two");
        assert_eq!(d.start(d.lead), Start::Ask, "the notes are old");
        d.turn(150_000, 60, "");
        assert!(d.asked());
        d.turn(150_000, 60, "");

        // not written: asked twice more, then it stays as it is
        for again in [true, true, false, false] {
            d.boss("go on");
            assert_eq!(d.start(d.lead), if again { Start::Ask } else { Start::Same });
            assert_eq!(d.turn(150_000, 60, "").0.as_deref(), Some("old"));
            assert_eq!(d.asked(), again);
            if again {
                d.turn(150_000, 60, "");
            }
        }
    }

    #[test]
    fn notes_under_the_old_name_are_found_until_there_are_new_ones() {
        let library = tempfile::tempdir().unwrap();
        let write = |name: &str, text: &str| {
            let body = crate::library::test_body(library.path(), text.as_bytes());
            let add = crate::library::Mode::Add;
            crate::library::write(library.path(), name, Some(body), Some("s"), "lead", add).unwrap();
        };
        assert!(notes(library.path()).is_none());
        write(OLD_NOTES, "from before");
        assert_eq!(notes(library.path()), Some((OLD_NOTES, "from before".into())));
        write(NOTES, "new");
        assert_eq!(notes(library.path()), Some((NOTES, "new".into())));
    }

    #[tokio::test]
    async fn the_same_notes_again_are_an_answer() {
        let d = demo("same");
        d.boss("hello");
        d.turn(150_000, 60, "");
        d.wrote("all of it");
        let file = d.app.library_dir(d.g).join(NOTES);
        let long_ago = std::time::SystemTime::now() - Duration::from_secs(3600);
        std::fs::File::options().append(true).open(&file).unwrap().set_modified(long_ago).unwrap();
        d.app.set_thread_tasks(d.g, true).unwrap();
        assert!(d.asked());
        d.turn(150_000, 60, "");
        d.boss("next");
        assert_eq!(d.start(d.lead), Start::Ask, "the notes are old");

        let before = std::fs::read(&file).unwrap();
        let body = crate::library::test_body(&d.app.library_dir(d.g), b"all of it");
        d.app.library_write(d.g, NOTES, Some(body), None, "lead", crate::library::Mode::Update).unwrap();
        assert_eq!(std::fs::read(&file).unwrap(), before);
        assert_eq!(d.start(d.lead), Start::Fresh);
    }

    #[tokio::test]
    async fn a_question_long_forgotten_does_not_keep_it_big() {
        let d = demo("forgotten");
        d.boss("hello");
        d.turn(150_000, 60, "");
        d.app.db().set_thread_tasks(d.g, true).unwrap();
        let ask = |text: &str| {
            let extra = MessageExtra { ask: true, ..Default::default() };
            d.app.post(d.g, "lead", text, &extra).unwrap();
        };
        ask("which name?");
        ask("blue or green?");
        d.app.post(d.g, "lead", "the menu is done meanwhile", &MessageExtra::default()).unwrap();
        d.boss("blue");
        assert_eq!(d.start(d.lead), Start::Same, "answered just now, though it said something since");
        d.app.db().sql("UPDATE inbox SET acked = 1");
        d.boss("thanks");
        assert_eq!(d.app.db().open_asks(d.g).unwrap().len(), 1, "the first is still open");
        assert_eq!(d.start(d.lead), Start::Ask);
    }

    #[tokio::test]
    async fn switched_off_nothing_is_kept_for_the_next_time() {
        // the lead got another engine meanwhile; and one that was asked, but did not start afresh yet
        let other =
            Kept { since: Some(now()), session: Some("s".into()), engine: "claude".into(), ..Default::default() };
        let asked = Kept { asked: Some(1), times: 1, ..Default::default() };
        for (name, kept) in [("engine", other), ("asked", asked)] {
            let d = demo(name);
            d.boss("hello");
            d.turn(150_000, 60, "");
            d.app.db().set_desk(d.lead, Some(&kept)).unwrap();
            // off and on with no turn between: as it was
            d.app.set_thread_tasks(d.g, true).unwrap();
            assert_eq!(d.app.db().desk(d.lead).unwrap(), Some(kept));
            d.app.set_thread_tasks(d.g, false).unwrap();
            d.boss("go");
            assert_eq!(d.turn(150_000, 60, "").0.as_deref(), Some("old"));
            assert_eq!(d.app.db().desk(d.lead).unwrap(), None);

            d.app.set_thread_tasks(d.g, true).unwrap();
            assert!(d.asked(), "{name}: as the first time");
            d.turn(150_000, 60, "");
            d.wrote("all of it");
            d.boss("next");
            assert_eq!(d.turn(50_000, 0, "small").0, None);
            assert_eq!(d.app.db().desk(d.lead).unwrap().unwrap().session.as_deref(), Some("old"), "set aside");
        }
    }

    #[test]
    fn where_it_belongs_is_shown_until_the_boss_says() {
        let d = demo("where");
        d.app.db().sql("UPDATE members SET session_id = NULL");
        d.app.set_thread_tasks(d.g, true).unwrap();
        let to = |title: &str, owner: &str| crate::work::To {
            title: title.into(),
            goal: format!("{title} is right."),
            owner: Some(owner.into()),
            ..Default::default()
        };
        let footer = d.app.open_thread(d.g, "lead", &to("Footer", "kai")).unwrap().id;
        let meta = |id: i64| d.app.db().message(d.g, id).unwrap().meta.unwrap_or_default();
        let quiet = || d.app.db().sql("UPDATE inbox SET acked = 1");

        let m = d.boss("the links are wrong");
        let new = to("Links", "kai");
        assert!(d.app.ask_where(d.g, m, "kai", &[footer], &new).is_err(), "only the front desk");
        assert!(d.app.ask_where(d.g, m, "lead", &[], &new).is_err());
        assert!(d.app.ask_where(d.g, m, "lead", &[d.g], &new).is_err());
        d.app.ask_where(d.g, m, "lead", &[footer], &new).unwrap();
        quiet();
        assert_eq!((&meta(m)["where"]["threads"], &meta(m)["where"]["title"]), (&json!([footer]), &json!("Links")));

        // "New thread": the one it had in mind; the front desk is not woken
        let (g, there) = d.app.move_message(d.g, m, BOSS, &crate::work::To::default()).unwrap();
        assert_eq!(g.title.as_deref(), Some("Links"));
        let w = d.app.db().work(&g).unwrap().unwrap();
        assert_eq!((w.owner.as_str(), w.goal.as_str()), ("kai", "Links is right."));
        assert!(meta(m).get("where").is_none() && there.meta.unwrap().get("where").is_none());
        assert!(d.waits().is_empty());

        // an open one, while the turn that asked still runs
        let m = d.boss("the links are blue");
        d.app.ask_where(d.g, m, "lead", &[footer], &new).unwrap();
        let lead = d.lead();
        let run = d.app.db().create_run(&lead, "").unwrap();
        d.app.db().claim(d.lead, run.id).unwrap();
        let (g, _) =
            d.app.move_message(d.g, m, BOSS, &crate::work::To { thread: Some(footer), ..Default::default() }).unwrap();
        assert_eq!((g.id, d.waits()), (footer, vec![]));
        d.app.db().ack_run(run.id).unwrap();

        // "Keep it here": the front desk's again, though it had read it
        let m = d.boss("what is a footer?");
        d.app.ask_where(d.g, m, "lead", &[footer], &new).unwrap();
        quiet();
        d.app.stay_here(d.g, m).unwrap();
        assert_eq!((d.waits(), meta(m).get("where")), (vec![m], None));
        let again = d.app.db().message(d.g, m).unwrap();
        assert!(format_message(&again, true).contains("it is for this chat"));
        assert!(d.app.stay_here(d.g, m).is_err(), "once");
    }
}
