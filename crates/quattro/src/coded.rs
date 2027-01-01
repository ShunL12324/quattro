//! Errors and notices the desktop app says in its own language. Each carries a stable code and its
//! values beside the English text: the CLI and the agents read the text, the app translates the code
//! (apps/gui/src/i18n/locales/*/errors.json and notices.json). A new code needs an entry there in
//! every locale; until it has one, the app shows the English text.

use std::fmt;

use serde_json::{Value, json};

use crate::model::{Card, Group};
use crate::wakeups::{Cause, Gap, Kind, Say, Wakeup, clock};

fn count(n: i64, what: &str) -> String {
    format!("{n} {what}{}", if n == 1 { "" } else { "s" })
}

/// Watches that have ended, for a member that may set them again, and as the boss reads them.
fn briefs(watches: &[Wakeup]) -> String {
    watches.iter().map(Wakeup::brief).collect::<Vec<_>>().join("\n- ")
}

fn notes(watches: &[Wakeup]) -> Vec<&str> {
    watches.iter().map(|w| w.note.as_str()).collect()
}

/// `14:10 to 16:30 (the computer was asleep)`.
fn gap_line(gap: &Gap) -> String {
    let why = match gap.cause {
        Some(Cause::Stopped) => " (Quattro was not running, or the computer was off)",
        Some(Cause::Asleep) => " (the computer was asleep)",
        Some(Cause::Paused) => " (the boss had paused)",
        None => "",
    };
    let cut = if gap.cut { "; the check that ran was cut off and is started again" } else { "" };
    format!("{} to {}{why}{cut}", clock(&gap.from), clock(&gap.to))
}

/// An error with a code the app can translate. Raised through anyhow; the API finds it in the chain.
#[derive(Debug)]
pub struct Coded {
    pub code: &'static str,
    pub params: Value,
    message: String,
}

impl fmt::Display for Coded {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for Coded {}

/// An error with a code, its values and the English text.
pub fn coded(code: &'static str, params: Value, message: impl Into<String>) -> anyhow::Error {
    anyhow::Error::new(Coded { code, params, message: message.into() })
}

/// Keep validation codes intact and give filesystem failures a translatable explanation.
pub fn library_batch_error(error: anyhow::Error) -> anyhow::Error {
    if error.downcast_ref::<Coded>().is_some() {
        return error;
    }
    let detail = format!("{error:#}");
    if error.downcast_ref::<std::io::Error>().is_some_and(|e| e.kind() == std::io::ErrorKind::PermissionDenied) {
        coded("library_batch_permission", json!({}), detail)
    } else {
        coded("library_batch_failed", json!({}), detail)
    }
}

/// What a system notice says happened: the code and values the app shows, the English for the agents.
pub struct Notice {
    pub code: &'static str,
    pub params: Value,
    pub text: String,
}

impl Notice {
    /// `meta` as stored with the message: `{ "code": …, "params": … }`.
    pub fn meta(&self) -> Value {
        json!({ "code": self.code, "params": self.params })
    }

    pub fn relay_failed(group: &str, computer: &str, reason: &str) -> Self {
        Self {
            code: "relay_failed",
            params: json!({ "group": group, "computer": computer, "reason": reason }),
            text: format!(
                "Could not receive the message from {group} on {computer}: {reason}. It remains queued for retry."
            ),
        }
    }

    pub fn member_joined(by: &str, member: &str, engine: &str, model: Option<&str>, title: &str, role: &str) -> Self {
        let setup = model.map_or_else(|| engine.to_string(), |m| format!("{engine} · {m}"));
        // (what it does, for an app that does not know titles as well)
        let role = match (title, role) {
            ("", role) => role.to_string(),
            (title, "") => title.to_string(),
            (title, role) => format!("{title}. {role}"),
        };
        let text = if role.is_empty() {
            format!("{by} added {member} ({setup})")
        } else {
            format!("{by} added {member} ({setup}): {role}")
        };
        Self {
            code: "member_joined",
            params: json!({ "by": by, "member": member, "engine": engine, "model": model, "role": role }),
            text,
        }
    }

    pub fn member_renamed(by: &str, from: &str, to: &str) -> Self {
        Self {
            code: "member_renamed",
            params: json!({ "by": by, "from": from, "to": to }),
            text: format!("{by} renamed {from} to {to}: from now on mention @{to}"),
        }
    }

    pub fn member_left(by: &str, member: &str) -> Self {
        Self {
            code: "member_left",
            params: json!({ "by": by, "member": member }),
            text: format!("{by} dismissed {member}"),
        }
    }

    /// A dismissed member is back; `memory`: it resumes its earlier conversation.
    pub fn member_rejoined(by: &str, member: &str, memory: bool) -> Self {
        let text = if memory {
            format!("{by} brought {member} back; it remembers its earlier work.")
        } else {
            format!("{by} brought {member} back; its earlier conversation is gone, so it starts fresh.")
        };
        Self { code: "member_rejoined", params: json!({ "by": by, "member": member, "memory": memory }), text }
    }

    /// A member reloaded its engine setup and is woken to go on.
    pub fn reloaded(member: &str) -> Self {
        Self {
            code: "reloaded",
            params: json!({ "member": member }),
            text: format!("@{member}: your MCP servers and skills are reloaded; the new ones are ready. Go on."),
        }
    }

    /// A member's wake-up at a time (crate::wakeups); `late`: when it fired, if no daemon ran when
    /// it was due.
    pub fn wake_time(
        member: &str,
        id: i64,
        note: &str,
        set: &str,
        due: &str,
        late: Option<String>,
        short: bool,
    ) -> Self {
        let when = match &late {
            Some(fired) => format!("due {due}, fired {fired}: Quattro was not running"),
            None => format!("set {set} for {due}"),
        };
        Self {
            code: "wake_time",
            params: json!({ "member": member, "id": id, "note": note, "set": set, "due": due, "late": late, "short": short }),
            text: format!("@{member} wake-up #{id}: {note} ({when})"),
        }
    }

    /// The same, late because the boss had paused.
    pub fn of_pause(mut self) -> Self {
        self.params["paused"] = json!(true);
        self.text = self.text.replace("Quattro was not running", "the boss had paused");
        self
    }

    /// What came of the checks of a member's wake-up (crate::wakeups::Say), in one message: `w` as it
    /// stands after them.
    pub fn wake_said(w: &Wakeup, say: &Say) -> Self {
        let cmd = w.command();
        let at = |t: Option<&str>| t.map(clock).unwrap_or_default();
        let last = at(w.last_at.as_deref());
        let over = w.over_after(say);
        let mut said = vec![];
        let mut out = "";
        let mut params = json!({ "member": w.member, "id": w.id, "note": w.note, "cmd": cmd });
        let mut code = "wake_works";
        if let Some((from, to)) = &say.recovered {
            let (from, to) = (clock(from), clock(to));
            said.push(format!("its check works again, it failed from {from} to {to}"));
            (params["from"], params["to"]) = (json!(from), json!(to));
        }
        if !say.reports.is_empty() {
            code = "wake_report";
            said.push("its check reports the lines below".to_string());
            params["lines"] = json!(say.reports);
        }
        if let Some(fault) = w.state.fault.as_ref().filter(|_| say.fault) {
            code = "wake_fault";
            let since = clock(&fault.since);
            let hours = fault.again_hours();
            out = w.last_out.as_deref().unwrap_or_default();
            said.push(format!(
                "its check fails since {since}, {} in a row, last: {}: `{cmd}`; the wake-up goes on, and you are told \
                 when the check works, or in {hours}h that it still fails",
                count(fault.count, "check"),
                fault.what
            ));
            (params["since"], params["what"], params["checks"]) = (json!(since), json!(fault.what), json!(fault.count));
        }
        if let Some(met) = &say.met {
            code = "wake_condition";
            out = met;
            said.push(if w.kind() == Kind::Watch {
                format!(
                    "exit 0 at {last}: `{cmd}`; the watch goes on, silent while the next checks exit 0 with the same output"
                )
            } else {
                format!("condition met at {last} after {}: {cmd}", count(w.checks, "check"))
            });
            (params["at"], params["checks"], params["output"]) = (json!(last), json!(w.checks), json!(met));
        }
        if say.ended {
            code = "wake_ended";
            let until = at(w.until.as_deref());
            said.push(format!("the watch has ended: it was set until {until}: `{cmd}`"));
            params["until"] = json!(until);
        }
        if over {
            for gap in &w.state.gaps {
                said.push(format!("no check could run from {}", gap_line(gap)));
            }
        }
        let mut text = format!("@{} wake-up #{}: {} ({})", w.member, w.id, w.note, said.join("; "));
        for line in &say.reports {
            text.push_str(&format!("\n- {line}"));
        }
        if !out.is_empty() {
            text.push_str(&format!("\n```\n{out}\n```"));
        }
        Self { code, params, text }
    }

    /// The time none of these watches of one member could be checked.
    pub fn wake_gap(of: &[(&Wakeup, &Gap)]) -> Self {
        let (first, gap) = of[0];
        let lines: Vec<String> =
            of.iter().map(|(w, g)| format!("- #{} {}: from {}", w.id, w.note, gap_line(g))).collect();
        let from = of.iter().map(|(_, g)| g.from.as_str()).min().unwrap_or_default();
        Self {
            code: "wake_gap",
            params: json!({
                "member": first.member, "notes": of.iter().map(|(w, _)| format!("#{} {}", w.id, w.note)).collect::<Vec<_>>(),
                "from": clock(from), "to": clock(&gap.to), "cause": gap.cause,
            }),
            text: format!(
                "@{} your watches could not be checked for a while; they are now:\n{}",
                first.member,
                lines.join("\n")
            ),
        }
    }

    /// A member was dismissed, and its watches ended with it: the lead sees to them.
    pub fn watches_on_dismiss(member: &str, lead: &str, watches: &[Wakeup]) -> Self {
        Self {
            code: "watches_on_dismiss",
            params: json!({ "member": member, "watches": notes(watches) }),
            text: format!("@{lead} the watches of {member} have ended with it:\n- {}", briefs(watches)),
        }
    }

    /// Sent only to the member who owned the interrupted work.
    pub fn resume_turn(member: &str, since: &str, command: Option<&str>, paused: bool) -> Self {
        let seconds = chrono::DateTime::parse_from_rfc3339(since)
            .map(|t| (chrono::Utc::now() - t.to_utc()).num_seconds().max(0))
            .unwrap_or_default();
        let reason = if paused {
            let hours = seconds / 3600;
            let minutes = seconds / 60 % 60;
            let elapsed = if hours > 0 {
                format!("{hours} h {minutes} min")
            } else if minutes > 0 {
                format!("{minutes} min")
            } else {
                format!("{seconds} s")
            };
            format!("after a pause of {elapsed} (since {since})")
        } else {
            format!("after a daemon interruption detected at {since}")
        };
        let label = if paused { "Ended by the pause" } else { "Last reported command" };
        let last = command.map(|c| format!(" {label}: {c}.")).unwrap_or_default();
        Self {
            code: "resume_turn",
            params: json!({ "member": member, "since": since, "seconds": seconds, "paused": paused, "command": command }),
            text: format!(
                "{member} will continue {reason}. The interrupted request is the same job. Check the session and existing results first, and continue only what remains. No other member needs to take it over.{last}"
            ),
        }
    }

    /// `run`: the turn that failed, `card` the task it was on (id and title).
    pub fn turn_failed(member: &str, error: &str, run: &crate::model::Run, card: Option<(i64, &str)>) -> Self {
        let at = |t: &str| chrono::DateTime::parse_from_rfc3339(t).ok();
        let seconds = run.ended_at.as_deref().and_then(at).zip(at(&run.started_at));
        let seconds = seconds.map(|(end, start)| (end - start).num_seconds().max(0));
        let card = card.map(|(id, title)| json!({ "id": id, "title": title }));
        Self {
            code: "turn_failed",
            params: json!({ "member": member, "error": error, "run": run.id, "seconds": seconds, "card": card }),
            text: format!(
                "{member}'s turn failed: {error}. The messages sent to it are kept: message it, or retry on its page, \
                 to carry on."
            ),
        }
    }

    /// It is tried again by itself (`retry`), or was so often in vain (`tries`).
    pub fn with_tries(mut self, retry: Option<&crate::model::Retry>, tries: Option<usize>) -> Self {
        self.params["retry"] = json!(retry);
        self.params["tries"] = json!(tries);
        let (member, error) = (&self.params["member"], &self.params["error"]);
        let member = member.as_str().unwrap_or_default();
        let error = error.as_str().unwrap_or_default().trim_end_matches('.');
        if let Some(r) = retry {
            self.text = format!(
                "{member}'s connection failed: {error}. It tries again by itself at {}, and up to {} times with longer \
                 pauses. To try at once, message it or retry on its page.",
                r.clock(),
                r.of
            );
        } else if let Some(n) = tries {
            self.text = format!(
                "{member}'s connection still fails after {n} more tries: {error}. The messages sent to it are kept: \
                 message it, or retry on its page, to carry on."
            );
        }
        self
    }

    pub fn card_assigned(card: i64, title: &str, member: &str) -> Self {
        Self {
            code: "card_assigned",
            params: json!({ "card": card, "title": title, "member": member }),
            text: format!("@{member} #card-{card} {title}"),
        }
    }

    /// The same for a card that still waits: on what (`unfinished`: crate::work::prompts::not_finished).
    pub fn card_assigned_early(card: i64, title: &str, member: &str, mut unfinished: Vec<String>) -> Self {
        let mut notice = Self::card_assigned(card, title, member);
        if !unfinished.is_empty() {
            unfinished.push(
                "whether to begin before that is your call; if you have not begun when the last is done, you are woken"
                    .into(),
            );
            notice.params["facts"] = json!(unfinished);
        }
        notice
    }

    /// The same for a card its giver wants begun although it still waits (`waits`: on which cards).
    pub fn card_begin_now(card: i64, title: &str, member: &str, waits: &[i64], mut unfinished: Vec<String>) -> Self {
        let mut notice = Self::card_assigned(card, title, member);
        if !waits.is_empty() {
            let on: Vec<String> = waits.iter().map(|a| format!("#card-{a}")).collect();
            let are = if on.len() == 1 { "is" } else { "are" };
            let begin = format!(
                "begin now, do not wait: this work can start already. It only cannot be finished before {} {are}",
                on.join(", ")
            );
            unfinished.insert(0, begin);
            notice.params["facts"] = json!(unfinished);
        }
        notice
    }

    /// A card its assignee had begun is given up: they stop.
    pub fn card_dropped(card: i64, title: &str, member: &str, by: &str, reason: &str) -> Self {
        Self {
            code: "card_dropped",
            params: json!({ "card": card, "title": title, "member": member, "by": by, "reason": reason }),
            text: format!("@{member} {by} dropped #card-{card} ({title}), it is not needed any more: {reason}"),
        }
    }

    /// A card that was closed is open again: its assignee goes on with it.
    pub fn card_reopened(card: i64, title: &str, member: &str, by: &str) -> Self {
        Self {
            code: "card_reopened",
            params: json!({ "card": card, "title": title, "member": member, "by": by }),
            text: format!("@{member} {by} reopened #card-{card} ({title}): it is not finished, and it is yours again."),
        }
    }

    /// A card is done (or dropped), and `card`, begun before that by `member`, waits on nothing any more.
    pub fn card_free(done: &Card, card: i64, title: &str, member: &str) -> Self {
        let (done, dropped) = (done.id, done.dropped.is_some());
        let is = if dropped { "dropped" } else { "done" };
        Self {
            code: "card_free",
            params: json!({ "done": done, "dropped": dropped, "card": card, "title": title, "member": member }),
            text: format!(
                "#card-{done} is {is}: #card-{card} ({title}), which {member} has begun, waits on nothing now."
            ),
        }
    }

    /// A card is done (or dropped), and `card` waited only on it: its assignee (`member`) can start;
    /// without one, the lead is told.
    pub fn card_ready(done: &Card, card: i64, title: &str, member: Option<&str>) -> Self {
        let (done, dropped) = (done.id, done.dropped.is_some());
        let is = if dropped { "dropped" } else { "done" };
        let text = match member {
            Some(m) => format!("#card-{done} is {is}: @{m}, you can start #card-{card} ({title}) now."),
            None => {
                format!("#card-{done} is {is}: #card-{card} ({title}) can start now, but nobody is assigned to it.")
            }
        };
        Self {
            code: "card_ready",
            params: json!({ "done": done, "dropped": dropped, "card": card, "title": title, "member": member }),
            text,
        }
    }

    /// Summarize the completed operation using the normalized paths in its inverse.
    pub fn library_batch(by: &str, undo: &crate::library::batch::Batch) -> Self {
        use crate::library::batch::Op;
        fn folder(name: &str) -> &str {
            name.rsplit_once('/').map_or("", |(dir, _)| dir)
        }

        let ops = &undo.ops;
        let count = ops.len();
        let docs = if count == 1 { "document" } else { "documents" };
        let params = json!({ "by": by, "count": count });
        match ops.as_slice() {
            [Op::Move { from: new, to: old, .. }] if folder(new) == folder(old) => Self {
                code: "library_renamed",
                params: json!({ "by": by, "from": old, "to": new }),
                text: format!("{by} renamed {old} to {new}"),
            },
            [Op::Move { .. }, ..]
                if ops.iter().all(|op| matches!(op, Op::Move { from, to, .. } if folder(from) == folder(to))) =>
            {
                Self { code: "library_batch_renamed", params, text: format!("{by} renamed {count} library {docs}") }
            }
            [Op::Move { from, .. }, ..] if ops.iter().all(|op| matches!(op, Op::Move { .. })) => {
                let dest = folder(from);
                if ops.iter().all(|op| matches!(op, Op::Move { from, .. } if folder(from) == dest)) {
                    let target = if dest.is_empty() { "the library root" } else { dest };
                    Self {
                        code: "library_moved_to",
                        params: json!({ "by": by, "count": count, "folder": dest }),
                        text: format!("{by} moved {count} library {docs} to {target}"),
                    }
                } else {
                    Self { code: "library_batch_moved", params, text: format!("{by} moved {count} library {docs}") }
                }
            }
            _ if ops.iter().all(|op| matches!(op, Op::Recover { .. })) => {
                Self { code: "library_batch_removed", params, text: format!("{by} removed {count} library {docs}") }
            }
            _ if ops.iter().all(|op| matches!(op, Op::Remove { .. })) => {
                Self { code: "library_batch_recovered", params, text: format!("{by} restored {count} library {docs}") }
            }
            _ => {
                Self { code: "library_batch_organized", params, text: format!("{by} organized {count} library {docs}") }
            }
        }
    }

    /// A library document was `added`, `updated`, `removed` or `restored` (code `library_<action>`).
    pub fn library_changed(by: &str, action: &str, name: &str, summary: &str) -> Self {
        let params = json!({ "by": by, "name": name, "summary": summary });
        let what = if summary.is_empty() { String::new() } else { format!(": {summary}") };
        let text = format!("{by} {action} the library document {name}{what}");
        match action {
            "added" => Self { code: "library_added", params, text },
            "updated" => Self { code: "library_updated", params, text },
            "removed" => Self { code: "library_removed", params, text },
            _ => Self { code: "library_restored", params, text },
        }
    }

    /// A card is done while its assignee still has things running or registered (crate::runtime::leftovers).
    pub fn leftovers_on_done(card: i64, member: &str, items: &[String]) -> Self {
        Self {
            code: "leftovers_on_done",
            params: json!({ "card": card, "member": member, "items": items }),
            text: format!(
                "#card-{card} is done, but @{member} still has: {}. Stop or clear them (`quattro leftover`), or keep \
                 them with a reason.",
                items.join("; ")
            ),
        }
    }

    /// A member was dismissed and left these behind: the lead sees to them.
    pub fn leftovers_on_dismiss(member: &str, lead: &str, items: &[String]) -> Self {
        Self {
            code: "leftovers_on_dismiss",
            params: json!({ "member": member, "items": items }),
            text: format!(
                "{member} left these behind: {}. @{lead}: stop or clear them (`quattro leftover --member {member}`).",
                items.join("; ")
            ),
        }
    }

    /// A member first woken in a thread split off from another does not bring its memory of it
    /// (crate::work::fork::Why): it begins with what was said there around that point.
    pub fn fork_talk_only(member: &str, why: crate::work::fork::Why) -> Self {
        use crate::work::fork::Why;
        let reason = match why {
            Why::Long => "is too long to copy",
            Why::Cut => "cannot be copied up to that point",
            Why::Failed => "could not be copied",
        };
        Self {
            code: "fork_talk_only",
            params: json!({ "member": member, "why": why.code() }),
            text: format!(
                "{member}'s conversation in the thread this one was split off from {reason}: it begins here with what \
                 was said around that point."
            ),
        }
    }

    /// A thread is closed: said where it came from (the project's main chat, or another thread).
    /// `watches`: what ended with it.
    pub fn thread_closed(by: &str, thread: i64, title: &str, result: Option<&str>, watches: &[Wakeup]) -> Self {
        let mut what = result.map(|r| format!(": {r}")).unwrap_or_default();
        if !watches.is_empty() {
            what.push_str(&format!("\nIts watches ended with it:\n- {}", briefs(watches)));
        }
        Self {
            code: "thread_closed",
            params: json!({ "by": by, "thread": thread, "title": title, "result": result, "watches": notes(watches) }),
            text: format!("{by} closed the thread \"{title}\"{what}"),
        }
    }

    /// Two threads are to be one: whoever has work in the one that closes writes down what they know, as
    /// they begin without it in the other.
    pub fn thread_merge_asked(by: &str, from: &Group, into: &Group, reader: &str, who: &[&str]) -> Self {
        let (title, into_title) =
            (from.title.as_deref().unwrap_or_default(), into.title.as_deref().unwrap_or_default());
        let names: Vec<String> = who.iter().map(|w| format!("@{w}")).collect();
        Self {
            code: "thread_merge_asked",
            params: json!({ "by": by, "thread": from.id, "title": title, "into": into.id, "into_title": into_title }),
            text: format!(
                "{} this thread is to go on in thread #{} \"{into_title}\" ({by}, for the boss). You go on there without \
                 what you remember from here, so bring what you do now to a point where it can rest, and write down what \
                 nobody could read here: done, decided and why, tried in vain, next. On each task you have begun with \
                 `quattro note --keep \"…\" --card N`; what is about the thread, its owner with `quattro note \"…\"`. \
                 Then end your turn: {reader}, who answers for #{}, reads all of it and brings the two together.",
                names.join(" "),
                into.id,
                into.id
            ),
        }
    }

    /// … and the owner of the one that goes on reads it.
    pub fn thread_merge_read(by: &str, from: &Group, into: i64, owner: &str) -> Self {
        let (a, title) = (from.id, from.title.as_deref().unwrap_or_default());
        Self {
            code: "thread_merge_read",
            params: json!({ "by": by, "thread": a, "title": title }),
            text: format!(
                "@{owner} thread #{a} \"{title}\" is to go on in this one ({by}, for the boss), and you bring them \
                 together. Whoever worked there has written down what they know.\n\
                 1. Read thread #{a}: its chat (`quattro --group {a} read --before 999999999`, then further back), its tasks \
                 (`quattro --group {a} board`) and the notes on those that are open (`quattro --group {a} card show N`).\n\
                 2. `quattro thread merge {a} {into} --goal \"WHAT IS TRUE WHEN BOTH ARE DONE\" \"SUMMARY\"`. The summary is what \
                 matters from thread #{a} here: what is done, decided and why, and still open. Its first line is one plain sentence \
                 for the boss. All tasks, unread messages, open questions and wake-ups come over then, and thread #{a} closes.\n\
                 3. Make one plan of the tasks of both."
            ),
        }
    }

    /// A thread went on in another: said in both and in the project's main chat. `to`: who answers for the
    /// one that goes on, woken with what came with it.
    pub fn thread_merged(by: &str, from: &Group, into: &Group, summary: &str, to: Option<(&str, &str)>) -> Self {
        let (a, b) = (from.id, into.id);
        let (title, into_title) =
            (from.title.as_deref().unwrap_or_default(), into.title.as_deref().unwrap_or_default());
        let text = match to {
            Some((owner, came)) => format!(
                "@{owner} thread #{a} \"{title}\" goes on in this one now.\nCame with it: {came}\n\nFrom thread #{a}: {summary}"
            ),
            None => format!("Thread #{a} \"{title}\" goes on in thread #{b} \"{into_title}\" ({by}): {summary}"),
        };
        let params = json!({
            "by": by, "thread": a, "title": title, "into": b, "into_title": into_title, "summary": summary
        });
        Self { code: "thread_merged", params, text }
    }

    /// A thread has another owner: the new one is woken.
    pub fn thread_owner(by: &str, member: &str, before: &str) -> Self {
        Self {
            code: "thread_owner",
            params: json!({ "by": by, "member": member, "before": before }),
            text: format!(
                "@{member} you answer for this thread from now on (given by {by}, before you {before}): read what was \
                 said here and its tasks, then take it to its goal."
            ),
        }
    }

    /// The lead began a thread for its owner.
    pub fn thread_opened(by: &str, owner: &str, goal: &str, waits: bool) -> Self {
        let when = if waits { " It waits on other threads first: you are woken when they are done." } else { "" };
        Self {
            code: "thread_opened",
            params: json!({ "by": by, "owner": owner, "goal": goal }),
            text: format!("@{owner} {by} opened this thread and you answer for it. Goal: {goal}{when}"),
        }
    }

    /// The boss set the thread's goal.
    pub fn thread_goal(owner: &str, goal: &str) -> Self {
        Self {
            code: "thread_goal",
            params: json!({ "owner": owner, "goal": goal }),
            text: format!("@{owner} the boss set this thread's goal: {goal}"),
        }
    }

    /// The last thread this one waited on is closed or has its result.
    pub fn thread_ready(owner: &str, title: &str, result: Option<&str>) -> Self {
        let what = result.map(|r| format!(": {r}")).unwrap_or_default();
        Self {
            code: "thread_ready",
            params: json!({ "owner": owner, "title": title, "result": result }),
            text: format!("@{owner} the thread \"{title}\" is done{what}\nThis one waited on it and can go on now."),
        }
    }

    /// The last thread this one waited on was deleted before it was done.
    pub fn thread_gone(owner: &str, title: &str) -> Self {
        Self {
            code: "thread_gone",
            params: json!({ "owner": owner, "title": title }),
            text: format!(
                "@{owner} the thread \"{title}\" was deleted before it was done. This one waited on it: go on without \
                 it if you can, else ask the boss (`quattro ask`)."
            ),
        }
    }

    /// Nothing goes on in the thread and it has no result: its owner is woken, once.
    pub fn thread_still(owner: &str, goal: &str) -> Self {
        Self {
            code: "thread_still",
            params: json!({ "owner": owner }),
            text: format!(
                "@{owner} this thread stands still: nobody works in it, nothing is awaited, and it has no result. Its \
                 goal: {goal}\nReached: `quattro done \"RESULT\"`; it stays open for the boss. Not reached: go on. Waiting: say on what, with \
                 `quattro ask` (the boss), `quattro thread after` (another thread) or `quattro wake` (a time, a program). \
                 Left as it is, the boss sees it as stopped; you are not woken for this again."
            ),
        }
    }

    /// Two threads change the same files. `later`: said in the one begun later, whose owner is woken.
    pub fn same_files(owner: &str, later: bool, other: (i64, &str, &str), files: &[&str]) -> Self {
        const NAMED: usize = 5;
        let (id, title, theirs) = other;
        let more = files.len().saturating_sub(NAMED);
        let mut list = files.iter().take(NAMED).map(|f| format!("`{f}`")).collect::<Vec<_>>().join(", ");
        if more > 0 {
            list.push_str(&format!(" and {more} more"));
        }
        let text = if later {
            format!(
                "@{owner} this thread and thread #{id} \"{title}\" ({theirs}), begun earlier, change the same files: \
                 {list}. No reason to wait: whoever merges second solves the conflict, if there is one, and runs the \
                 checks once on the merged state."
            )
        } else {
            format!(
                "Thread #{id} \"{title}\" ({theirs}), begun later, changes the same files as this one: {list}. Its owner \
                 knows. No reason to wait: whoever merges second solves the conflict, if there is one, and runs the \
                 checks once on the merged state."
            )
        };
        Self {
            code: "same_files",
            params: json!({ "thread": id, "title": title, "files": files.iter().take(NAMED).collect::<Vec<_>>(), "more": more }),
            text,
        }
    }

    /// The boss: a message whose place was asked for is for the lead of Headquarters, still at that turn.
    pub fn message_stays(owner: &str, id: i64) -> Self {
        Self {
            code: "message_stays",
            params: json!({ "id": id }),
            text: format!("@{owner} the boss says that #{id} belongs in this chat, in no thread: answer it here."),
        }
    }

    /// The conversation of the lead in Headquarters got long: before it starts afresh for the first time it writes down
    /// what only that holds. `file`: the document it keeps for itself.
    pub fn desk_notes(owner: &str, file: &str) -> Self {
        Self {
            code: "desk_notes",
            params: json!({ "owner": owner }),
            text: format!(
                "@{owner} you lead the Main thread now, this project's main chat, and start with a small memory from your next turn on. Write down \
                 what is under way and stands nowhere else, in the knowledge base as `{file}` (`quattro lib add {file} \
                 --summary \"…\"`, or `update`; under 6,000 characters): what you promised the boss, what you wait for, \
                 what each of your wake-ups is about, open cards that need a word, and decisions not in the knowledge \
                 base yet. You are shown it at every new start. The chat, threads, cards and wake-ups stay as they are: \
                 do not copy them. If the document is there and right as it is, run `update` with the same text all \
                 the same: that is your answer to this. No message to the boss about this."
            ),
        }
    }

    /// A message somebody is at work on went to another thread.
    pub fn message_moved(members: &[&str], id: i64, title: &str) -> Self {
        let mut to = String::new();
        for member in members {
            to.push('@');
            to.push_str(member);
            to.push(' ');
        }
        Self {
            code: "message_moved",
            params: json!({ "id": id, "title": title }),
            text: format!("{to}#{id} went to the thread \"{title}\", which answers for it now: leave it to that one."),
        }
    }

    /// The boss took back a message that was moved here.
    pub fn message_taken_back(owner: &str, id: i64) -> Self {
        Self {
            code: "message_taken_back",
            params: json!({ "id": id }),
            text: format!(
                "@{owner} the boss took #{id} back from this thread: stop what was begun for it and leave its files \
                 as they are."
            ),
        }
    }

    /// A message moved away counts here again, while the lead is still at the turn it came in with.
    pub fn message_moved_back(owner: &str, id: i64) -> Self {
        Self {
            code: "message_moved_back",
            params: json!({ "id": id }),
            text: format!(
                "@{owner} the boss took #{id} back from the thread it went to: it is for this chat after all."
            ),
        }
    }

    /// Every subtask of a card is done, so the card is too: the lead checks the result.
    pub fn card_children_done(card: i64, title: &str, lead: &str) -> Self {
        Self {
            code: "card_children_done",
            params: json!({ "card": card, "title": title }),
            text: format!(
                "All subtasks of #card-{card} ({title}) are done, so it is done too: @{lead}, check the result."
            ),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn notices_carry_their_code_and_values_beside_the_english() {
        let n = Notice::member_joined("boss", "kai", "codex", Some("gpt-6"), "", "");
        assert_eq!(n.text, "boss added kai (codex · gpt-6)");
        assert_eq!(
            n.meta(),
            json!({ "code": "member_joined", "params": {
                "by": "boss", "member": "kai", "engine": "codex", "model": "gpt-6", "role": ""
            }})
        );
        assert!(Notice::member_joined("lead", "noor", "agy", None, "QA", "tests").text.ends_with("(agy): QA. tests"));
    }

    #[test]
    fn a_coded_error_is_found_through_context() {
        let e = coded("dir_empty", json!({}), "enter the project folder").context("creating the group");
        let c = e.chain().find_map(|x| x.downcast_ref::<Coded>()).expect("coded in the chain");
        assert_eq!(c.code, "dir_empty");
        assert_eq!(format!("{e:#}"), "creating the group: enter the project folder");
    }
}
