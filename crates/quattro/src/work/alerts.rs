//! Notes to a group's lead about its members' problems: a failed turn, an engine that keeps retrying, a context nearly full, an engine out of
//! its usage allowance. A note is a message of kind `note` from the system, routed to the lead
//! (it wakes it, or reaches its running turn) and seen by no one else: the app's chat, its unread
//! counts, search and IM never show it (crate::store filters it out).
//!
//! The same problem is told once: until it changes (another error) or clears (a turn that ends
//! well, a context that shrank, an allowance back). The lead's own problems are not told: it is
//! the one who would read them.

use std::collections::HashMap;
use std::sync::Mutex;
use std::sync::PoisonError;

use crate::app::App;
use crate::model::Member;

/// Context use (percent of the model's window) that is told, and below which that clears.
pub const CONTEXT_FULL: i64 = 90;
const CONTEXT_CLEAR: i64 = 70;
/// API errors the engine retried within one turn before it is told.
pub const RETRIES: u32 = 3;

/// What was told last, by problem (`<member or group>:<kind>`).
#[derive(Default)]
pub struct Told(Mutex<HashMap<String, String>>);

impl Told {
    /// Whether `what` is new for `key` (and remembers it).
    fn first(&self, key: &str, what: &str) -> bool {
        let mut told = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        if told.get(key).is_some_and(|w| w == what) {
            return false;
        }
        told.insert(key.to_string(), what.to_string());
        true
    }

    fn clear(&self, key: &str) {
        self.0.lock().unwrap_or_else(PoisonError::into_inner).remove(key);
    }
}

fn key(member: &Member, kind: &str) -> String {
    format!("m{}:{kind}", member.id)
}

/// Tells the member's lead, once for this problem (`what` tells one from another). Of who answers
/// for a thread, the project's lead hears, in the main chat.
pub(crate) fn tell(app: &App, member: &Member, kind: &str, what: &str, note: String) {
    let thread = {
        let db = app.db();
        Some(member)
            .filter(|m| m.is_lead)
            .and_then(|m| db.group(m.group_id).ok())
            .and_then(|g| Some((g.project_id?, g)))
    };
    let (to, note) = match thread {
        Some((project_id, g)) => {
            let title = g.title.unwrap_or_default();
            (
                project_id,
                format!(
                    "{note} It answers for thread #{} \"{title}\": message it there, not here (`quattro --group {} say …`), or give the thread another owner (`quattro thread owner NAME --thread {}`).",
                    g.id, g.id, g.id
                ),
            )
        }
        None if member.is_lead => return,
        None => (member.group_id, note),
    };
    if app.told.first(&key(member, kind), what) {
        app.note_to_lead(to, &note);
    }
}

/// A member's turn failed (`log`: the run's log).
pub fn failed(app: &App, member: &Member, error: &str, log: &str) {
    let mut note = member_failed(&member.name, error, log);
    let db = app.db();
    let interrupted = db.pending(member.id).ok().and_then(|pending| {
        pending.iter().rev().find_map(|m| {
            if m.sender != crate::model::SYSTEM {
                return None;
            }
            m.meta.as_ref()?["interrupted_run"].as_i64()
        })
    });
    if let Some(run) = interrupted.and_then(|id| db.run(id).ok()).filter(|r| r.member_id == member.id) {
        note.push_str(&format!(
            " Before the interruption Quattro recorded {} tool calls in run #{}.",
            run.steps, run.id
        ));
        if !run.files.is_empty() {
            note.push_str(&format!(" Files changed there: {}.", run.files.join(", ")));
        }
    }
    drop(db);
    tell(app, member, "failed", error, note);
}

/// A member's turn ended well: what was told about its failures and retries is done with.
pub fn turn_ok(app: &App, member: &Member, retried: u32) {
    app.told.clear(&key(member, "failed"));
    if retried == 0 {
        app.told.clear(&key(member, "retry"));
    }
}

/// The engine retried an API error (`count`: retries so far this turn).
pub fn retried(app: &App, member: &Member, count: u32, error: &str) {
    if count == RETRIES {
        tell(app, member, "retry", "", member_retrying(&member.name, count, error));
    }
}

/// How full the member's context is now.
pub fn context(app: &App, member: &Member, used: i64, size: i64) {
    if size <= 0 {
        return;
    }
    let pct = used * 100 / size;
    if pct >= CONTEXT_FULL {
        tell(app, member, "context", "", context_full(&member.name, pct));
    } else if pct < CONTEXT_CLEAR {
        app.told.clear(&key(member, "context"));
    }
}

/// An engine's allowance is used up (`until`: when it is back, when known), or back.
pub fn engine_limited(app: &App, engine: &str, limited: bool, until: Option<&str>) {
    // (told in the main chat only: who is on the engine is the same in every thread)
    let groups = app.db().projects().unwrap_or_default();
    for g in groups {
        let k = format!("g{}:limited:{engine}", g.id);
        if !limited {
            app.told.clear(&k);
            continue;
        }
        let members = app.db().members(g.id).unwrap_or_default();
        let Some(lead) = members.iter().find(|m| m.is_lead) else { continue };
        let affected: Vec<&str> =
            members.iter().filter(|m| !m.is_lead && m.engine == engine).map(|m| m.name.as_str()).collect();
        // a lead on that engine could not take the note
        if affected.is_empty() || lead.engine == engine || !app.told.first(&k, until.unwrap_or("")) {
            continue;
        }
        app.note_to_lead(g.id, &engine_out(engine, until, &affected));
    }
}

// ---------------------------------------------------------------- what the lead reads
// (English, as the rest of the wake prompt; the app never shows these, so they have no notice code)

fn member_failed(member: &str, error: &str, log: &str) -> String {
    let log_line = if log.is_empty() { String::new() } else { format!(", its run log is {log}") };
    format!(
        "[for you only] {member}'s turn failed: {error}. Its messages are kept. To carry on: message @{member} \
             (that wakes it again), or ask the boss to retry it; `quattro team` shows its state{log_line}."
    )
}

fn member_retrying(member: &str, count: u32, error: &str) -> String {
    format!(
        "[for you only] {member}'s engine has retried API errors {count} times in its current turn \
             (last: {error}). It goes on by itself; you will be notified if it fails."
    )
}

fn context_full(member: &str, pct: i64) -> String {
    format!(
        "[for you only] {member}'s context is {pct}% full. It may compact or lose earlier details: keep its \
             next tasks small and self-contained."
    )
}

fn engine_out(engine: &str, until: Option<&str>, members: &[&str]) -> String {
    let back = until.map(|u| format!(" until {u}")).unwrap_or_default();
    format!(
        "[for you only] {engine} has used up its allowance{back}: {} cannot work until then. Give urgent work \
             to members on another engine.",
        members.join(", ")
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::MessageKind;
    use crate::store::{MemberConfig, Store};

    fn setup() -> (std::sync::Arc<App>, Member, Member) {
        let home = std::env::temp_dir().join(format!("quattro-alerts-unit-{}", std::process::id()));
        let cfg = crate::app::Config { home, port: 0, max_running: 1, bin: Default::default(), token: String::new() };
        let app = App::new(cfg, Store::memory());
        let (lead, kai) = {
            let db = app.db();
            let g = db.create_group("demo", ".").unwrap();
            let claude = MemberConfig { engine: Some("claude".into()), ..Default::default() };
            let codex = MemberConfig { engine: Some("codex".into()), ..Default::default() };
            let lead = db.create_member(g.id, "lead", true, &claude).unwrap();
            let kai = db.create_member(g.id, "kai", false, &codex).unwrap();
            (lead, kai)
        };
        (app, lead, kai)
    }

    fn notes(app: &App, lead: &Member) -> Vec<String> {
        app.db().pending(lead.id).unwrap().into_iter().filter(|m| m.kind == MessageKind::Note).map(|m| m.text).collect()
    }

    #[test]
    fn a_restart_wakes_only_the_owner_and_a_failed_resume_reports_prior_progress() {
        let (app, lead, kai) = setup();
        let db = app.db();
        let msg =
            db.insert_message(kai.group_id, "boss", "finish", &[], MessageKind::Chat, &Default::default()).unwrap();
        db.route(kai.id, msg.id).unwrap();
        let run = db.create_run(&kai, "").unwrap();
        db.claim(kai.id, run.id).unwrap();
        db.set_status(kai.id, "working", "").unwrap();
        db.set_activity(kai.id, "running", Some(&crate::model::Action::new("run", "cargo test"))).unwrap();
        db.set_run_stats(run.id, 2, &["receipt.txt".into()]).unwrap();
        db.recover_interrupted().unwrap();
        assert!(db.pending(lead.id).unwrap().is_empty());
        let pending = db.pending(kai.id).unwrap();
        assert_eq!(pending.len(), 2);
        assert!(pending[1].text.contains("Last reported command: cargo test"));
        assert_eq!(pending[1].meta.as_ref().unwrap()["replayed"], serde_json::json!([msg.id]));
        drop(db);
        failed(&app, &kai, "resume unavailable", "");
        let n = notes(&app, &lead);
        assert_eq!(n.len(), 1);
        assert!(n[0].contains("resume unavailable") && n[0].contains("2 tool calls") && n[0].contains("receipt.txt"));
    }

    #[test]
    fn warnings_are_told_once_until_they_clear() {
        let (app, lead, kai) = setup();
        // retries: from the third in a turn, once
        for n in 1..=5 {
            retried(&app, &kai, n, "stream disconnected");
        }
        // context: from 90 %, once, again after it fell below 70 %
        for used in [80, 91, 95, 50, 92] {
            context(&app, &kai, used, 100);
        }
        let n = notes(&app, &lead);
        assert_eq!(n.iter().filter(|t| t.contains("retried API errors 3 times")).count(), 1, "{n:?}");
        assert_eq!(n.iter().filter(|t| t.contains("context is")).count(), 2, "{n:?}");
        // a turn with retries keeps the retry note told; one without clears it
        turn_ok(&app, &kai, 4);
        retried(&app, &kai, 3, "x");
        turn_ok(&app, &kai, 0);
        retried(&app, &kai, 3, "x");
        assert_eq!(notes(&app, &lead).iter().filter(|t| t.contains("retried")).count(), 2);
    }

    #[test]
    fn an_engine_out_of_allowance_is_told_to_leads_with_members_on_it() {
        let (app, lead, _) = setup();
        engine_limited(&app, "codex", true, Some("2026-12-20T08:00:00+00:00"));
        engine_limited(&app, "codex", true, Some("2026-12-20T08:00:00+00:00"));
        // an engine no member of the group uses: nothing
        engine_limited(&app, "agy", true, None);
        // once for the project, in main: not again in each of its threads
        let t = app.db().begin_thread(lead.group_id, "Footer", true, None).unwrap();
        engine_limited(&app, "codex", true, Some("2026-12-20T08:00:00+00:00"));
        let there = app.db().lead(t.id).unwrap();
        assert!(notes(&app, &there).is_empty());
        let n = notes(&app, &lead);
        assert_eq!(n.len(), 1, "{n:?}");
        assert!(n[0].contains("codex has used up its allowance until 2026-12-20") && n[0].contains("kai"), "{}", n[0]);
        // back, then out again: told again
        engine_limited(&app, "codex", false, None);
        engine_limited(&app, "codex", true, None);
        assert_eq!(notes(&app, &lead).len(), 2);
    }
}
