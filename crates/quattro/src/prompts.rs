//! Prompt text for agents: the standing system rules, the per-turn wake
//! prompt, and the detailed guides served by `quattro guide`.

use std::path::Path;

use crate::model::{BOSS, Card, Group, Member, Message};

const PLAYBOOK: &str = include_str!("../prompts/playbook.md");
const LEAD: &str = include_str!("../prompts/lead.md");

pub const GUIDES: &[(&str, &str)] = &[
    ("board", include_str!("../prompts/guide-board.md")),
    ("worktree", include_str!("../prompts/guide-worktree.md")),
    ("recruit", include_str!("../prompts/guide-recruit.md")),
];

/// Values substituted into `{{key}}` placeholders.
pub struct Vars<'a> {
    pub member: &'a Member,
    pub group: &'a Group,
    /// A folder of the member's own, outside the project (message drafts and other scratch files).
    pub scratch: &'a str,
}

impl Vars<'_> {
    fn render(&self, template: &str) -> String {
        let lead_topics = if self.member.is_lead { "|recruit" } else { "" };
        template
            .replace("{{name}}", &self.member.name)
            .replace("{{role}}", self.member.role.trim().trim_end_matches('.'))
            .replace("{{group}}", &self.group.name)
            .replace("{{cwd}}", &self.group.cwd)
            .replace("{{worktrees}}", &worktrees_dir(&self.group.cwd))
            .replace("{{scratch}}", self.scratch)
            .replace("{{lead_topics}}", lead_topics)
    }
}

/// `<parent>/<repo>.worktrees` next to the project directory.
pub fn worktrees_dir(cwd: &str) -> String {
    let p = Path::new(cwd);
    let name = p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "project".into());
    let parent = p.parent().unwrap_or(p);
    parent.join(format!("{name}.worktrees")).to_string_lossy().replace('\\', "/")
}

/// Standing rules for a member: playbook, lead duties, custom instructions.
pub fn system(v: &Vars) -> String {
    let mut s = v.render(PLAYBOOK);
    if v.member.is_lead {
        s.push('\n');
        s.push_str(&v.render(LEAD));
    }
    let custom = v.member.instructions.trim();
    if !custom.is_empty() {
        s.push_str("\n## Standing instructions\n\n");
        s.push_str(custom);
        s.push('\n');
    }
    s
}

pub fn guide(v: &Vars, topic: &str) -> Option<String> {
    GUIDES.iter().find(|(t, _)| *t == topic).map(|(_, text)| v.render(text))
}

/// One line per message: `► #12 [10:31] boss: text`.
pub fn format_message(m: &Message, for_me: bool) -> String {
    let time = m.created_at.get(11..16).unwrap_or("");
    let marker = if for_me { "►" } else { " " };
    let sender = if m.kind == "system" || m.kind == "note" { "(system)" } else { &m.sender };
    let ask = if m.kind == "ask" { "[decision request] " } else { "" };
    // the boss wrote it on an IM channel (WeChat …): answer there with `--im`
    let via = m.meta.as_ref().and_then(|v| v["via"].as_str()).map(|c| format!("[via {c}] ")).unwrap_or_default();
    // … or on another computer, through remote control
    let on = m.meta.as_ref().and_then(|v| v["device"].as_str()).map(|d| format!("[on {d}] ")).unwrap_or_default();
    // between groups (crate::remote::relay): where it came from, or where this copy went
    let from = m.meta.as_ref().and_then(|v| v.get("from")).map(|f| {
        let place = f["computer"].as_str().map(|c| format!(" on {c}")).unwrap_or_default();
        format!("[from group {}{place}] ", f["group"].as_str().unwrap_or("?"))
    });
    let to = m.meta.as_ref().and_then(|v| v["to"].as_array()).map(|t| {
        let each: Vec<String> = t
            .iter()
            .map(|x| format!("{} ({})", x["address"].as_str().unwrap_or("?"), x["state"].as_str().unwrap_or("?")))
            .collect();
        format!("[sent to {}] ", each.join(", "))
    });
    let on = format!("{on}{}{}", from.unwrap_or_default(), to.unwrap_or_default());
    let text = m.text.trim().replace('\n', "\n      ");
    let reply = m.reply_to.map(|id| format!("(reply to #{id}) ")).unwrap_or_default();
    let files = if m.attachments.is_empty() {
        String::new()
    } else {
        format!("\n      attachments: {}", m.attachments.join(", "))
    };
    format!("{marker} #{} [{time}] {sender}: {via}{on}{ask}{reply}{text}{files}", m.id)
}

/// Concise working state for wake-up prompts: action category instead of raw command lines.
fn working_summary(m: &Member) -> &'static str {
    match m.action.as_ref().map(|a| a.kind.as_str()) {
        Some("run") => "working: running command",
        Some("read") => "working: reading",
        Some("edit") => "working: editing",
        Some("search") => "working: searching",
        Some("web") => "working: browsing web",
        Some("write") => "working: writing",
        Some("think") => "working: thinking",
        Some("tool") => "working: using tool",
        Some(_) => "working",
        None => match m.activity.as_str() {
            "starting" => "working: starting",
            "thinking" => "working: thinking",
            _ => "working",
        },
    }
}

/// The team for wake-up prompts: concise action categories instead of raw shell commands.
pub fn format_team(team: &[Member]) -> String {
    format_team_lines(team, false, |_| (String::new(), String::new()))
}

/// The team, one line each with full live activity (`quattro team`); `more` adds to a member's
/// state (inside the brackets) and after it.
pub fn format_team_with(team: &[Member], more: impl Fn(&Member) -> (String, String)) -> String {
    format_team_lines(team, true, more)
}

fn format_team_lines(team: &[Member], verbose: bool, more: impl Fn(&Member) -> (String, String)) -> String {
    let mut s = format!("- {BOSS}: the human boss\n");
    for m in team {
        let lead = if m.is_lead { ", lead" } else { "" };
        let state = match (m.status.as_str(), &m.waiting) {
            ("working", _) if verbose && !m.activity.is_empty() => format!("working: {}", m.activity),
            ("working", _) => working_summary(m).to_string(),
            ("idle", Some(w)) => format!("waiting: {}", crate::waiting::describe(w)),
            (other, _) => other.to_string(),
        };
        let (inside, after) = more(m);
        let role = if m.role.trim().is_empty() { String::new() } else { format!(": {}", m.role.trim()) };
        s.push_str(&format!("- {} ({}{lead}){role} [{state}{inside}]{after}\n", m.name, m.engine));
    }
    s
}

/// A token count in a few characters: `950`, `12.3k`, `1.2M`.
pub fn short_count(n: i64) -> String {
    match n {
        n if n >= 1_000_000 => format!("{:.1}M", n as f64 / 1e6),
        n if n >= 1_000 => format!("{:.1}k", n as f64 / 1e3),
        n => n.to_string(),
    }
}

/// A card in one line, with how far its subtasks are, whose subtask it is and what it still
/// waits on (`all`: the group's cards).
pub fn format_card(c: &Card, all: &[Card]) -> String {
    let mut s = card_head(c);
    if !c.children.is_empty() {
        let done = all.iter().filter(|k| c.children.contains(&k.id) && k.status == "done").count();
        s.push_str(&format!(" · subtasks {done}/{} done", c.children.len()));
    }
    if let Some(p) = c.parent {
        s.push_str(&format!(" · subtask of #card-{p}"));
    }
    s.push_str(&waits(c));
    s
}

/// `#card-N [status +flags] title (assignee)`.
pub fn card_head(c: &Card) -> String {
    let who = c.assignee.as_deref().unwrap_or("unassigned");
    let flags: String = c.flags.iter().map(|f| format!(" +{f}")).collect();
    format!("#card-{} [{}{flags}] {} ({who})", c.id, c.status, c.title)
}

/// ` · waits on #card-A, #card-B` while the card waits on unfinished cards.
pub fn waits(c: &Card) -> String {
    if c.waiting_on.is_empty() {
        return String::new();
    }
    let list: Vec<String> = c.waiting_on.iter().map(|w| format!("#card-{w}")).collect();
    format!(" · waits on {}", list.join(", "))
}

/// Messages for a member that arrive while its turn is running (engines that take input mid-turn).
pub fn live(messages: &[Message]) -> String {
    let mut s = String::from("[quattro] New messages while you work (oldest first):\n");
    for m in messages {
        s.push_str(&format_message(m, true));
        s.push('\n');
    }
    s.push_str("\nReply via `quattro say` (only it is visible), then continue or adjust.\n");
    s
}

/// What a member sees when woken.
pub struct Wake<'a> {
    pub group: &'a Group,
    pub team: &'a [Member],
    /// Routed and recent messages, oldest first, with "addressed to me" flags.
    pub messages: &'a [(Message, bool)],
    /// Unseen messages left out of `messages`, all older than `omitted_before`.
    pub omitted: i64,
    pub omitted_before: i64,
    pub my_cards: &'a [Card],
    /// The group's cards (what `my_cards` wait on, their parents).
    pub cards: &'a [Card],
    /// For the lead of a group on an IM channel: the channel and where the boss is (crate::im).
    pub im: Option<String>,
    /// The paired computer the boss's latest message came from (remote control), if any.
    pub boss_on: Option<String>,
    /// The group library's index, or what changed in it since the member last looked (App::library_for_wake).
    pub library: Option<String>,
    /// For the lead: the relay budget, once most of it is spent (`relay`).
    pub relay: Option<String>,
}

/// The lead's line about the relay budget.
pub fn relay(used: i64, budget: i64) -> String {
    format!(
        "Relay budget: members have woken each other {used} of {budget} times since the boss last spoke. At {budget} \
         the team pauses until the boss speaks: bring the chain to a close, or tell the boss before it pauses.\n"
    )
}

pub fn wake(w: &Wake) -> String {
    let mut s = format!("[quattro] You were woken up in \"{}\".\n\n## Team\n{}\n", w.group.name, format_team(w.team));
    if let Some(r) = &w.relay {
        s.push_str(r);
        s.push('\n');
    }
    s.push_str("## New messages (oldest first, ► = addressed to you)\n");
    for (m, mine) in w.messages {
        s.push_str(&format_message(m, *mine));
        s.push('\n');
    }
    if w.omitted > 0 {
        s.push_str(&format!("({} older unseen; `quattro read --before {}`)\n", w.omitted, w.omitted_before));
    }
    if let Some(im) = &w.im {
        s.push('\n');
        s.push_str(im);
    }
    if let Some(d) = &w.boss_on {
        s.push_str(&format!(
            "\n## Boss\n- on {d}, through remote control: local paths do not open there; share files via chat links or --attach\n"
        ));
    }
    if let Some(lib) = &w.library {
        s.push('\n');
        s.push_str(lib);
    }
    if !w.my_cards.is_empty() {
        s.push_str("\n## Your open cards\n");
        for c in w.my_cards {
            s.push_str(&format!("- {}\n", format_card(c, w.cards)));
        }
    }
    s.push_str("\nDecide what to do now. Only `quattro say` is visible to others; your final answer is not.\n");
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    fn member(is_lead: bool) -> Member {
        Member {
            id: 1,
            group_id: 1,
            name: "m".into(),
            role: "r".into(),
            engine: "claude".into(),
            model: None,
            effort: None,
            instructions: String::new(),
            is_lead,
            session_id: None,
            status: "idle".into(),
            activity: String::new(),
            action: None,
            cursor: 0,
            created_at: String::new(),
            waiting: None,
            tokens_total: None,
        }
    }

    fn group() -> Group {
        Group {
            id: 1,
            name: "g".into(),
            cwd: "/p".into(),
            chain_budget: 0,
            chain_used: 0,
            paused: false,
            im_channel: None,
            created_at: String::new(),
        }
    }

    #[test]
    fn system_prompts_fill_every_placeholder() {
        let g = group();
        for lead in [false, true] {
            let m = member(lead);
            let s = system(&Vars { member: &m, group: &g, scratch: "/s" });
            assert!(!s.contains("{{"), "unfilled placeholder (lead: {lead})");
            assert_eq!(s.contains("## Leading the team"), lead);
            assert_eq!(s.contains("## Asking the boss"), lead);
            assert_eq!(s.contains("## Board basics"), lead);
            assert_eq!(s.contains("quattro guide board|worktree|recruit"), lead);
            assert!(!s.contains("collab"), "removed collab guide still mentioned");
        }
    }

    #[test]
    fn wake_team_hides_raw_commands_while_cli_keeps_them() {
        let mut runner = member(false);
        runner.name = "kai".into();
        runner.status = "working".into();
        runner.activity = "Bash: cd C:/repo && git diff HEAD~1 --stat".into();
        runner.action = Some(crate::model::Action::new("run", "cd C:/repo && git diff HEAD~1 --stat"));

        let mut opaque = member(false);
        opaque.name = "mira".into();
        opaque.status = "working".into();
        opaque.activity = "Bash: some unparsed command".into();

        let mut waiter = member(false);
        waiter.name = "kite".into();
        waiter.waiting = Some(crate::model::Waiting {
            kind: "card".into(),
            what: "Board guards".into(),
            since: String::new(),
            until: None,
            wakeup: None,
            card: Some(820),
            pid: None,
        });

        let team = [runner, opaque, waiter];
        let slim = format_team(&team);
        assert!(slim.contains("- kai (claude): r [working: running command]"), "{slim}");
        assert!(!slim.contains("git diff"), "raw command leaked into wake team: {slim}");
        assert!(slim.contains("- mira (claude): r [working]"), "{slim}");
        assert!(!slim.contains("unparsed command"), "raw fallback activity leaked: {slim}");
        assert!(slim.contains("- kite (claude): r [waiting: #card-820 Board guards]"), "{slim}");

        let full = format_team_with(&team, |_| (String::new(), String::new()));
        assert!(full.contains("working: Bash: cd C:/repo && git diff HEAD~1 --stat"), "{full}");
        assert!(full.contains("working: Bash: some unparsed command"), "{full}");
    }

    /// The boss on a paired computer: the message says so, and the wake-up tells what that means.
    #[test]
    fn boss_on_another_computer() {
        let (m, g) = (member(false), group());
        let msg: Message = serde_json::from_value(serde_json::json!({
            "id": 7, "group_id": 1, "sender": "boss", "text": "hi", "mentions": [], "kind": "chat",
            "reply_to": null, "attachments": [], "meta": { "device": "PC-1" }, "created_at": "2026-12-12T11:00:00"
        }))
        .unwrap();
        assert!(format_message(&msg, true).contains("boss: [on PC-1] hi"));
        let woken = |boss_on: Option<String>| {
            wake(&Wake {
                group: &g,
                team: std::slice::from_ref(&m),
                messages: &[(msg.clone(), true)],
                omitted: 0,
                omitted_before: 0,
                my_cards: &[],
                cards: &[],
                im: None,
                boss_on,
                library: None,
                relay: None,
            })
        };
        let s = woken(Some("PC-1".into()));
        assert!(s.contains(
            "## Boss
- on PC-1, through remote control"
        ));
        assert!(!woken(None).contains("## Boss"));
    }

    #[test]
    fn between_groups() {
        let msg = |meta: serde_json::Value| -> Message {
            serde_json::from_value(serde_json::json!({
                "id": 1, "group_id": 1, "sender": "lead@app", "text": "hi", "mentions": [], "kind": "chat",
                "reply_to": null, "attachments": [], "meta": meta, "created_at": "2026-12-12T12:00:00"
            }))
            .unwrap()
        };
        let line = format_message(
            &msg(serde_json::json!({ "from": { "group": "app", "lead": "lead", "computer": "Mac" } })),
            true,
        );
        assert!(line.contains("lead@app: [from group app on Mac] hi"), "{line}");
        let line = format_message(
            &msg(serde_json::json!({ "from": { "group": "app", "lead": "lead", "computer": null } })),
            true,
        );
        assert!(line.contains("[from group app] hi"), "{line}");
        let line = format_message(
            &msg(
                serde_json::json!({ "to": [{ "address": "web", "state": "delivered" }, { "address": "x@pc", "state": "held" }] }),
            ),
            false,
        );
        assert!(line.contains("[sent to web (delivered), x@pc (held)] hi"), "{line}");
    }

    #[test]
    fn guides_fill_every_placeholder() {
        let (m, g) = (member(true), group());
        let v = Vars { member: &m, group: &g, scratch: "/s" };
        assert!(guide(&v, "collab").is_none());
        for (topic, _) in GUIDES {
            assert!(!guide(&v, topic).unwrap().contains("{{"), "unfilled placeholder in guide {topic}");
        }
    }
}
