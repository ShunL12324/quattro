//! Project and thread actions: creating, updating, deleting, titling, closing and reopening.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::MutexGuard;
use std::sync::PoisonError;

use anyhow::{Result, bail};
use serde_json::json;

use super::team::check_engine;
use super::{App, forget_session};
use crate::coded::coded;
use crate::model::{BOSS, Event, Group, Member, Message, Origin};
use crate::store::{MemberConfig, MessageExtra};
use crate::tasks::CardStatus;
use crate::text::cut;
use crate::wakeups::Kind;

/// What follows the `@name` at the start of `s` (`@scope/package` is no name).
fn after_name(s: &str) -> Option<&str> {
    let name = s.strip_prefix('@')?;
    let after = name.trim_start_matches(|c: char| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    (after.len() < name.len() && !after.starts_with('/')).then_some(after)
}

/// A line as it reads in a title: without the names it begins with (who it is for), and any later
/// name without its `@`.
pub(crate) fn title_line(line: &str) -> String {
    let mut line = line.trim_start();
    while let Some(after) = after_name(line) {
        // (the last three: the full-width comma and colon, and the enumeration comma)
        line = after.trim_start_matches(|c: char| c.is_whitespace() || ",:\u{ff0c}\u{ff1a}\u{3001}".contains(c));
    }
    let mut out = String::new();
    let mut rest = line.chars();
    loop {
        let here = rest.as_str();
        let Some(c) = rest.next() else { break };
        let name = !out.ends_with(|c: char| c.is_ascii_alphanumeric()) && after_name(here).is_some();
        if !name {
            out.push(c);
        }
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// A thread's title until it is given one: the first sentence of its first message, without who it
/// is for, cut short; the first file's name when there are no words.
fn first_words(text: &str, files: &[String]) -> String {
    const MAX: usize = 40;
    let Some(line) = text.lines().map(title_line).find(|l| !l.is_empty()) else {
        let file = files.first().and_then(|f| f.rsplit(['/', '\\']).next());
        return file.unwrap_or(text.trim()).to_string();
    };
    let mut end = line.len();
    let mut chars = line.char_indices().peekable();
    while let Some((i, c)) = chars.next() {
        // (the first three: the full-width stop, exclamation and question marks)
        let last = matches!(c, '\u{3002}' | '\u{ff01}' | '\u{ff1f}')
            || (matches!(c, '.' | '!' | '?') && chars.peek().is_none_or(|n| n.1 == ' '));
        if last {
            end = i;
            break;
        }
    }
    let sentence = if end == 0 { line.as_str() } else { line.split_at(end).0 };
    match cut(sentence, MAX) {
        Some(start) => format!("{}…", start.trim_end()),
        None => sentence.to_string(),
    }
}

impl App {
    pub fn create_group(&self, name: &str, cwd: &str, lead: MemberConfig) -> Result<Group> {
        let name = name.trim();
        if name.is_empty() {
            return Err(coded("group_name_empty", json!({}), "the project needs a name"));
        }
        let cwd = project_dir(cwd)?;
        let lead = MemberConfig {
            engine: Some(lead.engine.unwrap_or_else(|| "claude".into())),
            // no role of its own: the lead is the lead (the app names it in its language)
            role: Some(lead.role.unwrap_or_default()),
            ..lead
        };
        check_engine(lead.engine.as_deref())?;
        let (group, member) = {
            let db = self.db();
            let g = db.create_group(name, &cwd)?;
            let m = db.create_member(g.id, "lead", true, &lead)?;
            (g, m)
        };
        // (a deleted thread's number may be given again)
        self.thread_ids().remove(&group.id);
        self.emit(Event::Group { group: group.clone() });
        self.emit_member(&member);
        Ok(group)
    }

    pub fn update_group(
        &self,
        project_id: i64,
        name: Option<&str>,
        cwd: Option<&str>,
        chain_budget: Option<i64>,
    ) -> Result<Group> {
        let cwd = cwd.map(project_dir).transpose()?;
        let (g, threads) = {
            let db = self.db();
            if db.group(project_id)?.project_id.is_some() {
                bail!("a thread has its project's name, folder; change them there");
            }
            let g = db.update_group(project_id, name, cwd.as_deref(), chain_budget)?;
            (g, db.threads(project_id)?)
        };
        self.emit(Event::Group { group: g.clone() });
        for group in threads {
            self.emit(Event::Group { group });
        }
        Ok(g)
    }

    pub fn delete_group(&self, id: i64) -> Result<()> {
        // a project's threads go with it
        let (g, threads, waited, paused) = {
            let db = self.db();
            (db.group(id)?, db.threads(id)?, db.waiters(id)?, db.paused_since(id)?.is_some())
        };
        for t in threads {
            self.delete_chat(t.id)?;
        }
        self.delete_chat(id)?;
        if paused {
            crate::daemon::pause::changed(self)?;
        }
        // (those that waited on one that was done were told then)
        if g.closed_at.is_none() {
            self.thread_gone(&g, waited);
        }
        Ok(())
    }

    fn delete_chat(&self, id: i64) -> Result<()> {
        let members = self.db().members(id)?;
        for m in &members {
            self.stop(m.id);
            forget_session(m);
        }
        self.db().delete_group(id)?;
        self.changes.remove(id);
        // the group's own files (its library) go with it
        let _ = std::fs::remove_dir_all(self.cfg.home.join("groups").join(id.to_string()));
        self.emit(Event::GroupRemoved { group_id: id });
        Ok(())
    }

    // ------------------------------------------------------------ threads

    /// A member begins in a thread without its memory of the chat that was split off from.
    pub fn fork_lost(&self, group_id: i64, member: &Member, why: crate::work::fork::Why) {
        self.system_message(group_id, crate::coded::Notice::fork_talk_only(&member.name, why));
        if member.is_lead {
            self.settle_whole(group_id);
        }
    }

    /// The lead did not bring the whole conversation after all.
    fn settle_whole(&self, group_id: i64) {
        let g = {
            let db = self.db();
            let Ok(Some(o)) = db.group(group_id).map(|g| g.origin.filter(|o| o.whole)) else { return };
            db.set_origin(group_id, &Origin { whole: false, ..o })
        };
        if let Ok(group) = g {
            self.emit(Event::Group { group });
        }
    }

    /// Begins a thread of a project: a chat of its own with the same folder and the same people,
    /// each with a conversation of its own there, blank until it is first woken.
    /// It begins with the boss's first message there; without a `title` its title is the start of
    /// that message until the lead gives it one.
    ///
    /// `from`: split off from another chat of the project (the project itself: main), at a message
    /// or as it is now; what its members bring along: crate::work::fork.
    pub fn begin_thread(
        &self,
        project_id: i64,
        title: &str,
        from: Option<(i64, Option<i64>)>,
        text: &str,
        extra: &MessageExtra,
    ) -> Result<(Group, Option<Message>)> {
        let silent = text.trim().is_empty() && extra.attachments.is_empty();
        let title = title.trim();
        if title.is_empty() && silent && from.is_none() {
            return Err(coded("message_empty", json!({}), "a thread begins with a title or a message"));
        }
        let (group, members) = {
            let db = self.db();
            let mut first = if silent { String::new() } else { first_words(text, &extra.attachments) };
            let mut origin = None;
            if let Some((thread, message)) = from {
                let there = db.group(thread)?;
                if there.project_id.unwrap_or(there.id) != project_id {
                    bail!("{} is not a chat of this project", there.name);
                }
                let at = message.map(|m| db.message(thread, m)).transpose()?;
                if silent {
                    first = match &at {
                        Some(m) => first_words(&m.text, &m.attachments),
                        None => there.title.unwrap_or(there.name),
                    };
                }
                origin = Some(Origin { thread, message, whole: false });
            }
            let named = if title.is_empty() { &first } else { title };
            let mut g = db.begin_thread(project_id, named, !title.is_empty(), origin.as_ref())?;
            if let Some(o) = origin
                && let crate::work::fork::Memory::Copy(_) = crate::work::fork::memory(&db, &g, &db.lead(g.id)?)?
            {
                g = db.set_origin(g.id, &Origin { whole: true, ..o })?;
            }
            let members = db.members(g.id)?;
            (g, members)
        };
        self.thread_ids().insert(group.id, project_id);
        self.emit(Event::Group { group: group.clone() });
        for m in &members {
            self.emit_member(m);
        }
        if silent {
            return Ok((group, None));
        }
        match self.post(group.id, BOSS, text, extra) {
            Ok(m) => Ok((group, Some(m))),
            // nothing is kept of a thread that never began
            Err(e) => {
                self.delete_group(group.id)?;
                Err(e)
            }
        }
    }

    pub fn title_thread(&self, id: i64, by: &str, title: &str) -> Result<Group> {
        self.require_lead_or_boss(id, by)?;
        let title = title.trim();
        if title.is_empty() {
            bail!("the thread needs a title");
        }
        let g = {
            let db = self.db();
            // (a lead does not see the other threads; the boss does, and may call two the same)
            if by != BOSS
                && let Some(project_id) = db.group(id)?.project_id
                && db.threads(project_id)?.iter().any(|t| t.id != id && t.title.as_deref() == Some(title))
            {
                bail!("another thread has this title already: give one that says what sets this one apart");
            }
            db.title_thread(id, title)?
        };
        self.emit(Event::Group { group: g.clone() });
        Ok(g)
    }

    /// Closes a thread with what came of it in one line; the chat it came from is told, waking
    /// nobody. While something is unfinished there it is refused with what (`thread_unfinished`),
    /// unless `force`: then its open questions are withdrawn, its turns stopped, its cards left as
    /// they are. The lead never closes over an open question to the boss.
    pub fn close_thread(&self, id: i64, by: &str, result: &str, force: bool) -> Result<Group> {
        self.close_thread_with(id, by, result, force, &[])
    }

    /// `left`: what of its work is not merged or not committed, said with the result (crate::checks::facts).
    pub fn close_thread_with(&self, id: i64, by: &str, result: &str, force: bool, left: &[String]) -> Result<Group> {
        self.require_lead_or_boss(id, by)?;
        let result = Some(result.trim()).filter(|r| !r.is_empty());
        if by != BOSS && result.is_none() {
            bail!("say in one line what came of it");
        }
        let (g, withdrawn, asked, at_work, told, watches) = {
            let db = self.db();
            let g = db.group(id)?;
            let Some(project_id) = g.project_id else {
                return Err(coded("main_stays", json!({}), "the Main thread cannot be closed"));
            };
            if g.closed_at.is_some() {
                return Ok(g);
            }
            if let Some(m) = db.merging(id)? {
                bail!("thread #{} is about to be merged into #{}: neither can be closed before that", m.thread, m.into);
            }
            let asks = db.open_asks(id)?;
            let cards = db.cards(id)?;
            let open: Vec<_> = cards.iter().filter(|c| c.status != CardStatus::Done).collect();
            // (the lead closing it is at work itself)
            let at_work: Vec<Member> =
                db.members(id)?.into_iter().filter(|m| m.status == "working" && m.name != by).collect();
            let blocked = !asks.is_empty() || !open.is_empty() || !at_work.is_empty();
            if blocked && (!force || (by != BOSS && !asks.is_empty())) {
                let names: Vec<&str> = at_work.iter().map(|m| m.name.as_str()).collect();
                let line = |s: &str| s.lines().next().unwrap_or_default().to_string();
                let asks: Vec<_> = asks
                    .iter()
                    .map(|a| json!({ "id": a.id, "text": line(a.ask.as_ref().map_or(&a.text, |x| &x.prompt)) }))
                    .collect();
                let cards: Vec<_> =
                    open.iter().map(|c| json!({ "id": c.id, "title": c.title, "assignee": c.assignee })).collect();
                let mut left = vec![];
                left.extend((!asks.is_empty()).then(|| format!("{} open questions to the boss", asks.len())));
                left.extend((!open.is_empty()).then(|| {
                    let ids: Vec<String> = open.iter().map(|c| format!("#card-{}", c.id)).collect();
                    format!("open cards {}", ids.join(", "))
                }));
                left.extend((!names.is_empty()).then(|| format!("at work: {}", names.join(", "))));
                return Err(coded(
                    "thread_unfinished",
                    json!({ "asks": asks, "cards": cards, "at_work": names }),
                    format!("this thread is not finished ({})", left.join("; ")),
                ));
            }
            let asked = db.asked_cards(id)?;
            let watches: Vec<_> = db.wakeups(id)?.into_iter().filter(|w| w.kind() == Kind::Watch).collect();
            let (g, withdrawn) = db.close_thread(id, result)?;
            // (one that only began to go on in another, or the other in it)
            for m in db.merges()?.iter().filter(|m| m.thread == id || m.into == id) {
                db.end_merge(m.thread)?;
            }
            let asked = db.asked_since(id, &asked)?;
            // where it came from, if that chat still goes on; else main
            let from =
                g.origin.as_ref().and_then(|o| db.goes_on_in(o.thread).ok()).filter(|t| db.check_open(*t).is_ok());
            (g, withdrawn, asked, at_work, from.unwrap_or(project_id), watches)
        };
        for m in &at_work {
            self.stop(m.id);
        }
        for message in withdrawn {
            self.emit(Event::Message { group_id: id, message });
        }
        for card in asked {
            self.emit(Event::Card { group_id: id, card });
        }
        self.emit(Event::Group { group: g.clone() });
        let title = g.title.as_deref().unwrap_or_default();
        self.emit(Event::WakeupsChanged { group_id: id });
        let mut notice = crate::coded::Notice::thread_closed(by, id, title, g.result.as_deref(), &watches);
        if !left.is_empty() {
            notice.params["facts"] = json!(left);
        }
        self.system_message(told, notice);
        // (its lead no longer waits on the questions withdrawn)
        self.waiting_changed(id);
        self.thread_done(id);
        Ok(g)
    }

    /// Opens a closed thread again, as it was: with its result, and what waited there goes on.
    pub fn reopen_thread(&self, id: i64, by: &str) -> Result<Group> {
        if by != BOSS {
            bail!("only the boss reopens a thread");
        }
        let g = {
            let db = self.db();
            db.set_nudged(id, false)?;
            db.reopen_thread(id)?
        };
        self.emit(Event::Group { group: g.clone() });
        self.emit(Event::WakeupsChanged { group_id: id });
        self.wake.notify_one();
        Ok(g)
    }

    /// The project a thread belongs to; `None` for a project.
    pub fn parent_project_id(&self, group_id: i64) -> Option<i64> {
        self.thread_ids().get(&group_id).copied()
    }

    /// Returns the main chat ID for either a project or one of its threads.
    pub fn project_main_chat_id(&self, group_id: i64) -> i64 {
        self.parent_project_id(group_id).unwrap_or(group_id)
    }

    fn thread_ids(&self) -> MutexGuard<'_, HashMap<i64, i64>> {
        self.threads.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// A project directory as the boss typed it, made usable: `~` expanded, relative made absolute,
/// and checked to be a folder. Symlinks are kept (a resolved path reads as "not what I typed").
pub fn project_dir(input: &str) -> Result<String> {
    let input = input.trim();
    if input.is_empty() {
        return Err(coded("dir_empty", json!({}), "enter the project folder"));
    }
    let expanded = match input.strip_prefix('~') {
        Some(rest) if rest.is_empty() || rest.starts_with(['/', '\\']) => {
            let home = dirs::home_dir()
                .ok_or_else(|| coded("home_missing", json!({}), "the home folder could not be found"))?;
            // `home.join("")` would add a trailing separator
            match rest.trim_start_matches(['/', '\\']) {
                "" => home,
                rest => home.join(rest),
            }
        }
        _ => PathBuf::from(input),
    };
    let path = std::path::absolute(&expanded)
        .map_err(|_| coded("dir_invalid", json!({ "path": input }), format!("this path is not valid: {input}")))?;
    let shown = dunce(&path);
    match std::fs::metadata(&path) {
        Ok(m) if m.is_dir() => {
            if std::fs::metadata(&shown).is_ok_and(|m| m.is_dir()) {
                Ok(shown)
            } else {
                Ok(path.to_string_lossy().into_owned())
            }
        }
        Ok(_) => Err(coded("dir_not_folder", json!({ "path": shown }), format!("this is not a folder: {shown}"))),
        Err(_) => Err(coded("dir_not_found", json!({ "path": shown }), format!("this folder does not exist: {shown}"))),
    }
}

/// A canonical path without Windows' `\\?\` prefix (`\\?\UNC\h\s` becomes `\\h\s`).
pub fn dunce(p: &std::path::Path) -> String {
    let s = p.to_string_lossy();
    if let Some(share) =
        s.get(..8).filter(|h| h.eq_ignore_ascii_case(r"\\?\UNC\")).and_then(|_| s.get(8..)).filter(|h| !h.is_empty())
    {
        return format!(r"\\{share}");
    }
    if let Some(rest) = s.strip_prefix(r"\\?\")
        && rest.as_bytes().first().is_some_and(u8::is_ascii_alphabetic)
        && rest.as_bytes().get(1) == Some(&b':')
        && matches!(rest.as_bytes().get(2), None | Some(b'\\' | b'/'))
    {
        return rest.to_string();
    }
    s.into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_thread_without_a_title_is_called_by_its_first_sentence() {
        let title =
            |text: &str, files: &[&str]| first_words(text, &files.iter().map(ToString::to_string).collect::<Vec<_>>());
        assert_eq!(title("@lead  Fix the footer v1.2. Then the rest", &[]), "Fix the footer v1.2");
        assert_eq!(
            title("\n@kai @lead\n\u{6539}\u{9875}\u{811a}\u{3002}\u{8fd8}\u{6709}", &[]),
            "\u{6539}\u{9875}\u{811a}"
        );
        assert_eq!(title(&"word ".repeat(30), &[]).chars().count(), 40);
        assert_eq!(title("", &["C:/p/.quattro/attachments/plan.pdf"]), "plan.pdf");
        assert_eq!(title("@kai", &[]), "@kai");
        // a name inside the sentence is part of it
        assert_eq!(title("@lead, ask @kai to mail a@b.com", &[]), "ask kai to mail a@b.com");
        assert_eq!(
            title("\u{8bf7}\u{53eb} @kai \u{505a}\u{ff1a}\u{65b0}\u{5efa} docs/a.md", &[]),
            "\u{8bf7}\u{53eb} kai \u{505a}\u{ff1a}\u{65b0}\u{5efa} docs/a.md"
        );
        assert_eq!(title("@lead\u{ff0c}\u{53eb}@kai\u{505a}", &[]), "\u{53eb}kai\u{505a}");
        assert_eq!(title("Update @types/node", &[]), "Update @types/node");
        assert_eq!(title("...", &[]), "..");
    }

    #[test]
    fn project_dirs_keep_the_typed_form() {
        let home = dirs::home_dir().unwrap();
        assert_eq!(project_dir("~").unwrap(), dunce(&home));
        let tmp = std::env::temp_dir().join(format!("quattro-dir-{}", std::process::id()));
        std::fs::create_dir_all(&tmp).unwrap();
        // the path as given (absolute), not a resolved one
        assert_eq!(project_dir(&format!("  {}  ", tmp.display())).unwrap(), dunce(&tmp));
        let canon_tmp = std::fs::canonicalize(&tmp).unwrap();
        assert_eq!(project_dir(&canon_tmp.to_string_lossy()).unwrap(), dunce(&canon_tmp));
        let file = tmp.join("f.txt");
        std::fs::write(&file, "x").unwrap();
        let code = |e: anyhow::Error| e.downcast_ref::<crate::coded::Coded>().map(|c| c.code);
        assert_eq!(code(project_dir(&file.to_string_lossy()).unwrap_err()), Some("dir_not_folder"));
        assert_eq!(code(project_dir(&tmp.join("nope").to_string_lossy()).unwrap_err()), Some("dir_not_found"));
        assert!(project_dir("  ").is_err());
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn dunce_handles_extended_drive_and_unc_paths() {
        assert_eq!(dunce(std::path::Path::new(r"\\?\UNC\server\share\repo")), r"\\server\share\repo");
        assert_eq!(dunce(std::path::Path::new(r"\\?\unc\server\share\repo")), r"\\server\share\repo");
        assert_eq!(dunce(std::path::Path::new(r"\\?\UNC\server\share")), r"\\server\share");
        assert_eq!(dunce(std::path::Path::new(r"\\?\C:\Users\Shun\repo")), r"C:\Users\Shun\repo");
        assert_eq!(dunce(std::path::Path::new(r"\\server\share\repo")), r"\\server\share\repo");
        assert_eq!(
            dunce(std::path::Path::new(r"\\?\Volume{01234567-89ab-cdef-0123-456789abcdef}\repo")),
            r"\\?\Volume{01234567-89ab-cdef-0123-456789abcdef}\repo"
        );
        assert_eq!(dunce(std::path::Path::new("/Users/shun/repo")), "/Users/shun/repo");
    }
}
