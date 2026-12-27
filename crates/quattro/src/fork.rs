//! What a member brings along into a thread split off from another chat (`Group::origin`), worked
//! out when it is first woken there. Its session there is always one of its own:
//!
//! - out of a thread, which is about one matter: a copy of its session, cut where the thread was
//!   split off (engine::Fork). Not when that is too long, the engine cannot cut there, or the
//!   member never worked there;
//! - else, and always out of a project's main chat, which is about everything: only what was said
//!   around that point and the cards named there.
//!
//! Either way it is told that the work begun there stays there: a copied session otherwise goes on
//! with what it remembers being in the middle of.

use anyhow::Result;
use chrono::{DateTime, FixedOffset};

use crate::model::{Group, Member, Message, Origin};
use crate::prompts::{format_card, format_message};
use crate::store::Store;

/// A session with more than this in its context (tokens) is not copied: it is read again with
/// every step. One close to its engine's own limit is: the engine compacts the copy when it wakes,
/// as it would have the original, and a summary of its own still tells it more than the talk does.
const MAX_CONTEXT: i64 = 400_000;
/// How much of the talk is given: messages up to the point, and after it.
const BEFORE: i64 = 30;
const AFTER: i64 = 10;
/// … when the member has its memory of it: only to show where the point is.
const REMINDED: usize = 6;
/// The most of one message, and of all of them (characters).
const ONE: usize = 1500;
const ALL: usize = 24_000;
const CARDS: usize = 12;

/// Why a member that worked there does not bring its memory.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Why {
    /// its session is too long
    Long,
    /// its engine copies a session only as it is now, and it went on since
    Cut,
    /// copying it failed
    Failed,
}

impl Why {
    pub fn code(self) -> &'static str {
        match self {
            Why::Long => "long",
            Why::Cut => "cut",
            Why::Failed => "failed",
        }
    }
}

/// Where a copy of a session is taken from.
#[derive(Clone, Debug, PartialEq)]
pub struct Source {
    pub session: String,
    /// The split time. Engines that copy whole turns may include the rest of the turn in progress then.
    pub at: DateTime<FixedOffset>,
}

pub enum Memory {
    Copy(Source),
    /// It worked there, and cannot bring it.
    Lost(Why),
    /// There is nothing to bring.
    None,
}

/// When a thread was split off: when the message it was split off at was said, else when it began.
fn point(db: &Store, g: &Group, o: &Origin) -> Result<DateTime<FixedOffset>> {
    let at = match o.message.and_then(|m| db.message(o.thread, m).ok()) {
        Some(m) => m.created_at,
        None => g.created_at.clone(),
    };
    Ok(DateTime::parse_from_rfc3339(&at)?)
}

/// What a member's memory of where the thread came from comes to.
pub fn memory(db: &Store, thread: &Group, member: &Member) -> Result<Memory> {
    let (mut g, mut at) = (thread.clone(), None);
    // (a thread split off from one that was split off itself: the member may have worked only in
    // the first)
    while let Some(o) = g.origin.clone() {
        let there = db.group(o.thread)?;
        if there.project.is_none() {
            break;
        }
        let split = point(db, &g, &o)?;
        let cut = at.map_or(split, |a: DateTime<FixedOffset>| a.min(split));
        at = Some(cut);
        let Some(m) = db.places(member.id)?.into_iter().find(|m| m.group_id == there.id) else { break };
        let (before, after) = db.runs_around(m.id, &cut)?;
        if let (Some(session), Some(last)) = (m.session_id.filter(|_| m.engine == member.engine), before) {
            return Ok(if last.context.is_some_and(|c| c.used > MAX_CONTEXT) {
                Memory::Lost(Why::Long)
            } else if !crate::engine::cuts_sessions(&member.engine) && (after || last.status == "running") {
                Memory::Lost(Why::Cut)
            } else {
                Memory::Copy(Source { session, at: cut })
            });
        }
        g = there;
    }
    Ok(Memory::None)
}

/// What a member first woken in a thread is told of where it came from; `copied`: it has its memory
/// of it.
pub fn told(db: &Store, thread: &Group, copied: bool) -> Result<Option<String>> {
    let Some(o) = &thread.origin else { return Ok(None) };
    let there = db.group(o.thread)?;
    let place = place(&there);
    let at = o.message.map(|m| format!(" at message #{m} (marked ► below)")).unwrap_or_default();
    let mut s = format!("## Where this thread comes from\nIt was split off from {place}{at}. ");
    s.push_str(if copied {
        "You are a copy of the session that worked there, and remember it up to that point; the original goes on \
         there, and neither sees what the other does from here on.\n"
    } else {
        "You do not remember what was said there; the messages around that point are below.\n"
    });
    s.push_str(&format!(
        "- What was begun there stays there: its tasks, cards, branches, worktrees, unfinished files, processes and \
         wake-ups. Do not go on with them, change them, clean them up or report on them, even where you remember them \
         as yours or half done.\n\
         - What the boss asks for here is new work, even where it is about the same files: give it a card here, and a \
         branch and worktree of its own.\n\
         - Use the scratch and temp folders and the member name you have here; those you may know from there belong to \
         the original.\n\
         - To look up more of what was said there: `quattro --group {} read --before MESSAGE_ID`.\n",
        there.id
    ));
    let talk = talk(db, thread, o, if copied { REMINDED } else { usize::MAX })?;
    if !talk.is_empty() {
        s.push_str("\n### Said there (oldest first)\n");
        for m in &talk {
            let mut m = m.clone();
            if let Some((cut, _)) = m.text.char_indices().nth(ONE) {
                m.text = format!("{} […]", &m.text[..cut]);
            }
            s.push_str(&format_message(&m, Some(m.id) == o.message));
            s.push('\n');
        }
        let all = db.cards(there.id)?;
        let named: Vec<_> = all.iter().filter(|c| talk.iter().any(|m| names_card(&m.text, c.id))).take(CARDS).collect();
        if !named.is_empty() {
            s.push_str(&format!(
                "\n### Cards named there (theirs; `quattro --group {} card show ID` for the whole)\n",
                there.id
            ));
            for c in named {
                s.push_str(&format!("- {}\n", format_card(c, &all)));
            }
        }
    }
    Ok(Some(s))
}

/// The line every later wake-up in such a thread carries.
pub fn line(db: &Store, thread: &Group) -> Option<String> {
    let there = db.group(thread.origin.as_ref()?.thread).ok()?;
    Some(format!("It was split off from {}; work begun there stays there.\n", place(&there)))
}

fn place(g: &Group) -> String {
    match &g.title {
        Some(t) if g.project.is_some() => format!("the thread \"{t}\" (group {})", g.id),
        _ => format!("the group's Main thread (group {})", g.id),
    }
}

/// `#card-N` in a text, not the start of a longer number.
pub fn names_card(text: &str, id: i64) -> bool {
    let name = format!("#card-{id}");
    text.match_indices(&name).any(|(i, _)| !text[i + name.len()..].starts_with(|c: char| c.is_ascii_digit()))
}

/// The messages around the point a thread was split off at (notices left out), oldest first: at
/// most `limit`, within [`ALL`] characters, the nearest first.
fn talk(db: &Store, thread: &Group, o: &Origin, limit: usize) -> Result<Vec<Message>> {
    let mut size = 0;
    let mut fits = |m: &Message| {
        size += m.text.chars().count().min(ONE);
        size <= ALL
    };
    let until = &thread.created_at;
    let mut near = db.said_before(o.thread, o.message.unwrap_or(i64::MAX), until, BEFORE)?;
    let keep = near.iter().rev().take(limit).take_while(|m| fits(m)).count();
    near.drain(..near.len() - keep);
    if let Some(at) = o.message.filter(|_| limit > REMINDED) {
        near.extend(db.said_after(o.thread, at, until, AFTER)?.into_iter().take_while(|m| fits(m)));
    }
    Ok(near)
}
