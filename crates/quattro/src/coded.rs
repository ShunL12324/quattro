//! Errors and notices the desktop app says in its own language. Each carries a stable code and its
//! values beside the English text: the CLI and the agents read the text, the app translates the code
//! (apps/gui/src/i18n/locales/*/errors.json and notices.json). A new code needs an entry there in
//! every locale; until it has one, the app shows the English text.

use std::fmt;

use serde_json::{Value, json};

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

    pub fn member_joined(by: &str, member: &str, engine: &str, model: Option<&str>, role: &str) -> Self {
        let setup = model.map_or_else(|| engine.to_string(), |m| format!("{engine} · {m}"));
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
            Some(fired) => format!("due {due}, fired {fired}: quattro was not running"),
            None => format!("set {set} for {due}"),
        };
        Self {
            code: "wake_time",
            params: json!({ "member": member, "id": id, "note": note, "set": set, "due": due, "late": late, "short": short }),
            text: format!("@{member} wake-up #{id}: {note} ({when})"),
        }
    }

    /// A member's wake-up whose condition holds now, with the tail of the check's output.
    pub fn wake_condition(member: &str, id: i64, note: &str, at: &str, checks: i64, cmd: &str, out: &str) -> Self {
        let mut text = format!("@{member} wake-up #{id}: {note} (condition met at {at} after {checks} checks: {cmd})");
        if !out.is_empty() {
            text.push_str(&format!("\n```\n{out}\n```"));
        }
        Self {
            code: "wake_condition",
            params: json!({ "member": member, "id": id, "note": note, "at": at, "checks": checks, "cmd": cmd, "output": out }),
            text,
        }
    }

    /// A member's wake-up still waiting, whose check fails the same way every time (a check that
    /// cannot work as written: a wrong folder, a missing program): said once, the wake-up stays.
    pub fn wake_check_failing(member: &str, id: i64, note: &str, cmd: &str, code: i32, checks: u32, out: &str) -> Self {
        let mut text = format!(
            "@{member} wake-up #{id} ({note}) is still waiting, but its check `{cmd}` failed the same way {checks} times \
             in a row (exit {code}), so as written it may never fire. Unless that is the expected \"not yet\", cancel it \
             (`quattro wake --cancel {id}`) and set a corrected one."
        );
        if !out.is_empty() {
            text.push_str(&format!("\n```\n{out}\n```"));
        }
        Self {
            code: "wake_check_failing",
            params: json!({ "member": member, "id": id, "note": note, "cmd": cmd, "code": code, "checks": checks, "output": out }),
            text,
        }
    }

    /// A member's wake-up whose check can no longer run (its folder or program is gone).
    pub fn wake_failed(member: &str, id: i64, note: &str, why: &str) -> Self {
        Self {
            code: "wake_failed",
            params: json!({ "member": member, "id": id, "note": note, "why": why }),
            text: format!("@{member} wake-up #{id}: {note}: {why}"),
        }
    }

    pub fn chain_paused(count: i64) -> Self {
        Self {
            code: "chain_paused",
            params: json!({ "count": count }),
            text: format!(
                "Since the boss last spoke, members have woken each other {count} times in a row, so the team has \
                 paused; it carries on when the boss speaks."
            ),
        }
    }

    /// For the lead only (crate::alerts): a member's turn failed.
    pub fn lead_member_failed(member: &str, error: &str, log: &str) -> Self {
        let log_line = if log.is_empty() { String::new() } else { format!(", its run log is {log}") };
        Self {
            code: "lead_member_failed",
            params: json!({ "member": member, "error": error, "log": log }),
            text: format!(
                "[for you only] {member}'s turn failed: {error}. Its messages are kept. To carry on: message @{member} \
                 (that wakes it again), or ask the boss to retry it; `quattro team` shows its state{log_line}."
            ),
        }
    }

    /// For the lead only: a member's engine keeps retrying API errors in one turn.
    pub fn lead_member_retrying(member: &str, count: u32, error: &str) -> Self {
        Self {
            code: "lead_member_retrying",
            params: json!({ "member": member, "count": count, "error": error }),
            text: format!(
                "[for you only] {member}'s engine has retried API errors {count} times in its current turn \
                 (last: {error}). It goes on by itself; if it then fails you are told."
            ),
        }
    }

    /// For the lead only: a member's context is nearly full.
    pub fn lead_context_full(member: &str, pct: i64) -> Self {
        Self {
            code: "lead_context_full",
            params: json!({ "member": member, "percent": pct }),
            text: format!(
                "[for you only] {member}'s context is {pct}% full. It may compact or lose earlier details: keep its \
                 next tasks small and self-contained."
            ),
        }
    }

    /// For the lead only: an engine's usage allowance is used up.
    pub fn lead_engine_limited(engine: &str, until: Option<&str>, members: &[&str]) -> Self {
        let back = until.map(|u| format!(" until {u}")).unwrap_or_default();
        Self {
            code: "lead_engine_limited",
            params: json!({ "engine": engine, "until": until, "members": members }),
            text: format!(
                "[for you only] {engine} has used up its allowance{back}: {} cannot work until then. Give urgent work \
                 to members on another engine.",
                members.join(", ")
            ),
        }
    }

    pub fn turn_failed(member: &str, error: &str) -> Self {
        Self {
            code: "turn_failed",
            params: json!({ "member": member, "error": error }),
            text: format!(
                "{member}'s turn failed: {error}. The messages sent to it are kept: message it, or retry on its page, \
                 to carry on."
            ),
        }
    }

    pub fn card_assigned(card: i64, title: &str, member: &str) -> Self {
        Self {
            code: "card_assigned",
            params: json!({ "card": card, "title": title, "member": member }),
            text: format!("@{member} #card-{card} {title}"),
        }
    }

    /// A card is done, and `card` waited only on it: its assignee (`member`) can start; without
    /// one, the lead is told.
    pub fn card_ready(done: i64, card: i64, title: &str, member: Option<&str>) -> Self {
        let text = match member {
            Some(m) => format!("#card-{done} is done: @{m}, you can start #card-{card} ({title}) now."),
            None => {
                format!("#card-{done} is done: #card-{card} ({title}) can start now, but nobody is assigned to it.")
            }
        };
        Self {
            code: "card_ready",
            params: json!({ "done": done, "card": card, "title": title, "member": member }),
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

    /// A card is done while its assignee still has things running or registered (crate::leftovers).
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
        let n = Notice::member_joined("boss", "kai", "codex", Some("gpt-6"), "");
        assert_eq!(n.text, "boss added kai (codex · gpt-6)");
        assert_eq!(
            n.meta(),
            json!({ "code": "member_joined", "params": {
                "by": "boss", "member": "kai", "engine": "codex", "model": "gpt-6", "role": ""
            }})
        );
        assert!(Notice::member_joined("lead", "noor", "agy", None, "tests").text.ends_with("(agy): tests"));
        assert_eq!(Notice::chain_paused(30).meta()["params"]["count"], 30);
    }

    #[test]
    fn a_coded_error_is_found_through_context() {
        let e = coded("dir_empty", json!({}), "enter the project folder").context("creating the group");
        let c = e.chain().find_map(|x| x.downcast_ref::<Coded>()).expect("coded in the chain");
        assert_eq!(c.code, "dir_empty");
        assert_eq!(format!("{e:#}"), "creating the group: enter the project folder");
    }
}
