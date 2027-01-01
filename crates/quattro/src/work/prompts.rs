//! Prompt text for agents: the standing system rules, the per-turn wake
//! prompt, and the detailed guides served by `quattro guide`.

use std::path::Path;

use crate::model::{BOSS, Card, Group, Member, Message, MessageKind, Said, SaidKind, ThreadState, ThreadWork};
use crate::tasks::CardStatus;

const PLAYBOOK: &str = include_str!("../../prompts/playbook.md");
/// What an owner and the lead share: about the boss, other projects, IM channels and the board.
const LEAD: &str = include_str!("../../prompts/lead.md");
/// How work goes, for everyone (crate::work); then for who answers for a thread, and for the lead in
/// Headquarters.
const TASKS: &str = include_str!("../../prompts/tasks.md");
const OWNER: &str = include_str!("../../prompts/owner.md");
const HEADQUARTERS: &str = include_str!("../../prompts/headquarters.md");

const USAGE: &str = include_str!("../../prompts/guide-usage.md");

pub const GUIDES: &[(&str, &str)] = &[
    ("board", include_str!("../../prompts/guide-board.md")),
    ("worktree", include_str!("../../prompts/guide-worktree.md")),
    ("recruit", include_str!("../../prompts/guide-recruit.md")),
    ("usage", USAGE),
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
            // (not a thread's title: a changed system prompt restarts the session, and the title may change)
            .replace("{{group}}", self.group.project_name())
            .replace("{{cwd}}", &self.group.cwd)
            .replace("{{worktrees}}", &worktrees_dir(&self.group.cwd))
            .replace("{{scratch}}", self.scratch)
            .replace("{{lead_topics}}", lead_topics)
    }
}

/// `<parent>/<repo>.worktrees` next to the project directory.
pub fn worktrees_dir(cwd: &str) -> String {
    let p = Path::new(cwd);
    let name = p.file_name().map_or_else(|| "project".into(), |n| n.to_string_lossy().into_owned());
    let parent = p.parent().unwrap_or(p);
    parent.join(format!("{name}.worktrees")).to_string_lossy().replace('\\', "/")
}

/// Standing rules for a member: playbook, how work goes, lead duties, custom instructions.
pub fn system(v: &Vars) -> String {
    let mut s = v.render(PLAYBOOK);
    s.push_str(&v.render(TASKS));
    if v.member.is_lead {
        s.push('\n');
        s.push_str(&v.render(if v.group.project_id.is_some() { OWNER } else { HEADQUARTERS }));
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

/// How to write a usage script (crate::engine::usage), for members and the app alike; `file`: the settings.
pub fn usage_guide(file: &Path) -> String {
    let slashes = |p: &Path| p.to_string_lossy().replace('\\', "/");
    USAGE.replace("{{file}}", &slashes(file)).replace("{{dir}}", &slashes(file.parent().unwrap_or(file)))
}

/// One line per message: `► #12 [10:31] boss: text`.
pub fn format_message(m: &Message, for_me: bool) -> String {
    let time = m.created_at.get(11..16).unwrap_or("");
    let marker = if for_me { "►" } else { " " };
    let sender = if matches!(m.kind, MessageKind::System | MessageKind::Note) { "(system)" } else { &m.sender };
    let ask = if m.kind == MessageKind::Ask { "[decision request] " } else { "" };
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
    let on = format!("{on}{}{}{}", from.unwrap_or_default(), to.unwrap_or_default(), about_work(m));
    let text = m.text.trim().replace('\n', "\n      ");
    let text = format!("{text}{}", crate::checks::facts::of_message(m));
    let reply = m.reply_to.map(|id| format!("(reply to #{id}) ")).unwrap_or_default();
    let files = if m.attachments.is_empty() {
        String::new()
    } else {
        format!("\n      attachments: {}", m.attachments.join(", "))
    };
    format!("{marker} #{} [{time}] {sender}: {via}{on}{ask}{reply}{text}{files}", m.id)
}

/// What a message says about the work, and where it went (crate::work).
fn about_work(m: &Message) -> String {
    let Some(meta) = &m.meta else { return String::new() };
    let mut s = crate::im::facts_text(meta);
    if let Ok(step) = serde_json::from_value::<Said>(meta["step"].clone()) {
        let what = match step.kind {
            SaidKind::Finished => "finished".to_string(),
            SaidKind::Question => format!("question, reply with `quattro answer {}`", m.id),
            SaidKind::Answer => step.answers.map_or("answer".into(), |id| format!("answer to #{id}")),
            SaidKind::SentBack => "sent back".into(),
            SaidKind::Problem => "problem".into(),
            SaidKind::Note => "progress".into(),
        };
        let card = step.card.map(|c| format!(", #card-{c}")).unwrap_or_default();
        s.push_str(&format!("[{what}{card}] "));
    }
    if let Some(t) = meta["said_in"].as_i64() {
        s.push_str(&format!("[said in thread #{t}, which goes on here] "));
    }
    if let Some(t) = meta["moved_to"]["thread"].as_i64() {
        s.push_str(&format!("[went to thread #{t}, which answers for it] "));
    }
    if meta["moved_back"] == true {
        s.push_str("[the boss took it back from a thread: it is for this chat] ");
    }
    if meta["where"].is_object() {
        s.push_str("[asked where it belongs, no answer yet] ");
    }
    if meta["stays"] == true {
        s.push_str("[the boss: it is for this chat, no thread; answer it here] ");
    }
    if meta["withdrawn"] == true {
        s.push_str("[taken back by the boss] ");
    }
    s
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

/// The team without what each is doing.
fn format_roster(team: &[Member]) -> String {
    let mut s = format!("- {BOSS}: the human boss\n");
    for m in team {
        s.push_str(&format!("- {}\n", member_head(m)));
    }
    s
}

/// `kai · Backend (claude): what it does`.
fn member_head(m: &Member) -> String {
    let lead = if m.is_lead { ", lead" } else { "" };
    let role = if m.role.trim().is_empty() { String::new() } else { format!(": {}", m.role.trim()) };
    format!("{} ({}{lead}){role}", who(m), m.engine)
}

fn format_team_lines(team: &[Member], verbose: bool, more: impl Fn(&Member) -> (String, String)) -> String {
    let mut s = format!("- {BOSS}: the human boss\n");
    for m in team {
        let state = match (m.status.as_str(), &m.waiting) {
            ("working", _) if verbose && !m.activity.is_empty() => format!("working: {}", m.activity),
            ("working", _) => working_summary(m).to_string(),
            ("idle", Some(w)) => format!("waiting: {}", crate::work::waiting::describe(w)),
            (other, _) => {
                m.retry.as_ref().map_or_else(|| other.to_string(), |r| format!("connection failed, {}", r.told()))
            }
        };
        let (inside, after) = more(m);
        s.push_str(&format!("- {} [{state}{inside}]{after}\n", member_head(m)));
    }
    s
}

/// For a member whose turn a broken connection ended, with what it had done by then.
pub fn try_again(member: &str, run: i64, steps: i64, files: &[&str], posted: &[i64]) -> String {
    let mut s = format!(
        "[for you only] {member}, the connection to your model failed in run #{run}, and your turn ended there."
    );
    if steps > 0 {
        s.push_str(&format!(" Quattro recorded {steps} tool calls of yours since then or in it."));
    }
    if !files.is_empty() {
        s.push_str(&format!(" Files you changed: {}.", files.join(", ")));
    }
    if !posted.is_empty() {
        let ids: Vec<String> = posted.iter().map(|id| format!("#{id}")).collect();
        s.push_str(&format!(" Messages you posted: {}.", ids.join(", ")));
    }
    s.push_str(" What was done and posted stands. Check the session and the results first, and go on only with what remains. No other member needs to take it over.");
    s
}

/// A member as listed: `kai · Backend`, or the name alone without a title.
pub fn who(m: &Member) -> String {
    if m.title.is_empty() { m.name.clone() } else { format!("{} · {}", m.name, m.title) }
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
        let (done, of) = subtasks(c, all);
        s.push_str(&format!(" · subtasks {done}/{of} done"));
    }
    if let Some(p) = c.parent {
        s.push_str(&format!(" · subtask of #card-{p}"));
    }
    s.push_str(&waits(c));
    if let Some(reason) = &c.dropped {
        s.push_str(&format!(" · {reason}"));
    }
    if let Some(o) = &c.open {
        s.push_str(&format!(" · {} (#{} from {})", open_as(o.kind), o.message, o.by));
    }
    s
}

/// What is open on a card, in words.
pub fn open_as(kind: SaidKind) -> &'static str {
    match kind {
        SaidKind::Finished => "finished, not looked at yet",
        SaidKind::Question => "open question",
        SaidKind::Problem => "problem",
        SaidKind::SentBack => "sent back",
        SaidKind::Answer | SaidKind::Note => "",
    }
}

/// How many of a card's subtasks are finished, and of how many (those dropped are in neither).
pub fn subtasks(c: &Card, all: &[Card]) -> (usize, usize) {
    let of: Vec<&Card> = all.iter().filter(|k| c.children.contains(&k.id) && k.dropped.is_none()).collect();
    (of.iter().filter(|k| k.status == CardStatus::Done).count(), of.len())
}

/// The stage a card is in, as it is shown: one given up is not done.
pub fn stage(c: &Card) -> &str {
    if c.dropped.is_some() { "dropped" } else { c.status.as_str() }
}

/// `#card-N [status +flags] title (assignee)`.
pub fn card_head(c: &Card) -> String {
    let who = c.assignee.as_deref().unwrap_or("unassigned");
    let mut flags = String::new();
    for flag in &c.flags {
        flags.push_str(" +");
        flags.push_str(flag);
    }
    format!("#card-{} [{}{flags}] {} ({who})", c.id, stage(c), c.title)
}

/// ` · waits on #card-A, #card-B` while the card waits on unfinished cards.
pub fn waits(c: &Card) -> String {
    if c.waiting_on.is_empty() {
        return String::new();
    }
    let list: Vec<String> = c.waiting_on.iter().map(|w| format!("#card-{w}")).collect();
    format!(" · waits on {}", list.join(", "))
}

/// What the card still waits on, a line for each: which card, how far it is, who has it, since when.
pub fn not_finished(c: &Card, all: &[Card]) -> Vec<String> {
    all.iter()
        .filter(|w| c.waiting_on.contains(&w.id))
        .map(|w| {
            let since = w.since.as_deref().and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok());
            let since =
                since.map(|t| format!(" · since {}", crate::checks::facts::clock(t.timestamp()))).unwrap_or_default();
            format!("not finished yet: {}{since}", format_card(w, all))
        })
        .collect()
}

/// For who adds `c`: the open cards its text names without a link either way, and how to link them.
pub fn not_linked(c: &Card, all: &[Card]) -> Option<String> {
    // everything that comes before it, or after it
    let reach = |next: fn(&Card) -> &Vec<i64>| {
        let mut seen = vec![c.id];
        let mut i = 0;
        while let Some(id) = seen.get(i).copied() {
            let new = all.iter().filter(|x| x.id == id).flat_map(next).filter(|n| !seen.contains(n));
            let new: Vec<i64> = new.copied().collect();
            seen.extend(new);
            i += 1;
        }
        seen
    };
    let linked = [reach(|x| &x.after), reach(|x| &x.unblocks)].concat();
    let named: Vec<&Card> = all
        .iter()
        .filter(|x| {
            x.status != CardStatus::Done && !linked.contains(&x.id) && c.parent != Some(x.id) && x.parent != Some(c.id)
        })
        .filter(|x| [&c.title, &c.body].iter().any(|t| crate::work::fork::names_card(t, x.id)))
        .collect();
    if named.is_empty() {
        return None;
    }
    let list = |of: fn(i64) -> String, by: &str| named.iter().map(|x| of(x.id)).collect::<Vec<_>>().join(by);
    Some(format!(
        "names {} without a link. If it cannot be finished before: quattro card link {} --after {}",
        list(|id| format!("#card-{id}"), ", "),
        c.id,
        list(|id| id.to_string(), ",")
    ))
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
    pub for_lead: bool,
    /// Where a thread was split off from (crate::work::fork), if it was.
    pub origin: Option<&'a str>,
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
    /// For the lead: how the work stands (crate::work::right_now).
    pub right_now: Option<String>,
    /// How this thread stands; in Headquarters, for the lead: every open one.
    pub work: Vec<(i64, String, ThreadWork)>,
    /// For a thread's owner: the threads opened in the same turn as it (Store::opened_with).
    pub beside: Vec<String>,
    /// For a member who starts afresh: what it needs to know (crate::work::desk, for a lead in Headquarters)
    /// and what it kept on its tasks (crate::work::kept).
    pub memory: Option<String>,
}

/// One thread: its number and title, and how it stands.
pub fn format_work(id: i64, title: &str, w: &ThreadWork) -> String {
    let mut s = format!("#{id} {title} · {} · owner {}", w.state, w.owner);
    if w.steps.total > 0 {
        s.push_str(&format!(" · {} of {} tasks done", w.steps.done, w.steps.total));
    }
    if !w.waiting_on.is_empty() {
        let on: Vec<String> = w.waiting_on.iter().map(|t| format!("#{t}")).collect();
        s.push_str(&format!(" · waits on thread {}", on.join(", ")));
    }
    if !w.goal.is_empty() {
        s.push_str(&format!("\n  goal: {}", w.goal.replace('\n', "\n  ")));
    }
    if let Some(r) = &w.reached {
        s.push_str(&format!("\n  result (open until the boss closes it): {}", r.text));
    } else if let Some(n) = &w.note {
        s.push_str(&format!("\n  last: {}: {}", n.who, n.text));
    }
    s
}

/// What stands above the threads opened in the same turn as one ([`format_beside`]).
pub const BESIDE: &str = "Opened in the same turn as this thread; what they cover is their owners' work:";

/// Another thread as the owner of one opened with it is told of it.
pub fn format_beside(t: &Group, w: &ThreadWork) -> String {
    use crate::engine::one_line;
    let mut s = format!("- #{} {} · {} · owner {}", t.id, t.title.as_deref().unwrap_or_default(), w.state, w.owner);
    let stated = w.reached.as_ref().map(|r| r.text.as_str());
    match t.result.as_deref().filter(|_| t.closed_at.is_some()).or(stated) {
        Some(result) => s.push_str(&format!("\n  result: {}", one_line(result, 200))),
        None if w.goal.is_empty() => {}
        None => s.push_str(&format!("\n  goal: {}", one_line(&w.goal, 200))),
    }
    s
}

/// Open threads told in full in a wake-up.
const OPEN_THREADS: usize = 12;

/// How the thread stands, or the open threads as the lead in Headquarters sees them.
fn work(w: &Wake) -> String {
    if w.group.project_id.is_none() {
        // those that may need the lead first; the rest are in `quattro now`
        let turn = |s: &ThreadState| match s {
            ThreadState::Stopped => 0,
            ThreadState::Asks => 1,
            ThreadState::Idle => 2,
            ThreadState::Waits => 3,
            ThreadState::Done | ThreadState::Working | ThreadState::Unknown(_) => 4,
        };
        let mut threads: Vec<_> = w.work.iter().collect();
        threads.sort_by_key(|(id, _, k)| (turn(&k.state), *id));
        let shown = threads.iter().take(OPEN_THREADS);
        let mut list = String::new();
        for (id, t, k) in shown {
            list.push_str("- ");
            list.push_str(&format_work(*id, t, k));
            list.push('\n');
        }
        if threads.len() > OPEN_THREADS {
            list.push_str(&format!("- … and {} more: `quattro now`\n", threads.len() - OPEN_THREADS));
        }
        return format!("## Open threads\n{}\n", if list.is_empty() { "(none)\n" } else { &list });
    }
    let Some((id, title, k)) = w.work.first() else { return String::new() };
    let mut s = format!("## This thread\n{}\n", format_work(*id, title, k));
    if w.for_lead {
        s.push_str("You are its owner: you answer for it.\n");
        if k.goal.is_empty() {
            s.push_str("It has no goal yet: set it with `quattro thread goal \"WHAT IS TRUE WHEN IT IS DONE\"`.\n");
        }
        if !w.beside.is_empty() {
            s.push_str(&format!("\n{BESIDE}\n{}\n", w.beside.join("\n")));
        }
    }
    s.push('\n');
    s
}

/// Where a member woken in a thread is. (Not in the system prompt: a thread is titled later, and a
/// changed system prompt restarts the session.)
fn thread(w: &Wake) -> String {
    let mut s = String::from(
        "This is a thread: one matter of the group, with a chat, board and wake-ups of its own, where every `quattro` \
         command acts. The team, the knowledge base and the project folder are the whole group's; its Main thread and \
         other threads go on beside this one, and you do not see them here.\n",
    );
    if w.for_lead {
        if !w.group.titled {
            s.push_str(
                "It has no title yet: give it a short one with `quattro thread title \"TITLE\"`, naming what sets this \
                 matter apart from others about the same project.\n",
            );
        }
        s.push_str(
            "Once its goal is reached, state the result: `quattro done \"RESULT\"`. The thread stays open: the boss \
             decides when it is closed.\n",
        );
    }
    if let Some(origin) = w.origin {
        s.push_str(if origin.starts_with('#') { "\n" } else { "" });
        s.push_str(origin);
    }
    s.push('\n');
    s
}

pub fn wake(w: &Wake) -> String {
    let mut s = format!("[quattro] You were woken up in \"{}\".\n\n", w.group.name);
    if w.group.project_id.is_some() {
        s.push_str(&thread(w));
    }
    if w.for_lead || w.group.project_id.is_some() {
        s.push_str(&work(w));
    }
    if let Some(m) = &w.memory {
        s.push_str(m);
    }
    // (Right now says who is at work and who waits)
    let team = if w.right_now.is_some() { format_roster(w.team) } else { format_team(w.team) };
    s.push_str(&format!("## Team\n{team}\n"));
    if let Some(r) = &w.right_now {
        s.push_str(r);
        s.push('\n');
    }
    let mut replayed = std::collections::BTreeSet::new();
    for (message, mine) in w.messages {
        if *mine
            && message.sender == crate::model::SYSTEM
            && let Some(ids) = message.meta.as_ref().and_then(|m| m["replayed"].as_array())
        {
            replayed.extend(ids.iter().filter_map(serde_json::Value::as_i64));
        }
    }
    if !replayed.is_empty() {
        let ids: Vec<_> = replayed.iter().map(|id| format!("#{id}")).collect();
        s.push_str(&format!("Resuming your interrupted turn. Messages {} belonged to that turn. Check its session and results before continuing.\n\n", ids.join(", ")));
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
            // (as `quattro tick` counts them, on what can be worked on now)
            if c.waiting_on.is_empty() && !c.handed_in() {
                for p in crate::tasks::checkpoints::numbered(&c.checkpoints) {
                    s.push_str(&format!("  {p}\n"));
                }
                if c.checkpoints.iter().any(|p| !p.done) {
                    s.push_str("  (`quattro tick N` as soon as one is true, before you begin the next)\n");
                }
            }
        }
    }
    s.push_str("\nDecide what to do now. Only `quattro say` is visible to others; your final answer is not.\n");
    s
}

/// The first line with Chinese, Japanese or Korean script, or full-width / CJK punctuation
/// (「」，。：、（）…): what Quattro injects is English ([prompt-english]; the user's own words are
/// passed on as written).
#[cfg(test)]
pub(crate) fn non_english(text: &str) -> Option<&str> {
    let cjk = |c: char| {
        matches!(c,
            '\u{2E80}'..='\u{2FDF}' // radicals
            | '\u{3000}'..='\u{303F}' // CJK symbols and punctuation
            | '\u{3040}'..='\u{31FF}' // kana, bopomofo
            | '\u{3400}'..='\u{4DBF}' | '\u{4E00}'..='\u{9FFF}' | '\u{F900}'..='\u{FAFF}' // ideographs
            | '\u{AC00}'..='\u{D7AF}' // hangul
            | '\u{FE30}'..='\u{FE4F}' // CJK compatibility forms
            | '\u{FF00}'..='\u{FFEF}' // full-width forms
        )
    };
    text.lines().find(|l| l.chars().any(cjk))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn templates_are_english() {
        let (g, lead, member) = (group(), member(true), member(false));
        let mut texts: Vec<(String, String)> =
            vec![("playbook.md".into(), PLAYBOOK.into()), ("lead.md".into(), LEAD.into())];
        texts.extend(GUIDES.iter().map(|(t, s)| (format!("guide {t}"), s.to_string())));
        for m in [&lead, &member] {
            let v = Vars { member: m, group: &g, scratch: "/s" };
            texts.push((format!("system (lead: {})", m.is_lead), system(&v)));
        }
        texts.push(("live".into(), live(&[])));
        for (what, text) in texts {
            assert_eq!(non_english(&text), None, "{what}");
        }
        assert!(non_english("plain - text \u{2014} \"quoted\" \u{2026}").is_none(), "English typography is fine");
        for s in ["中文", "a\u{FF0C}b", "\u{300C}x\u{300D}", "x\u{3002}", "\u{FF08}y\u{FF09}"] {
            assert!(non_english(s).is_some(), "{s}");
        }
    }

    /// The daemon's own strings outside tests and comments: none in Chinese. Allowed: the IM
    /// channels (they talk to the boss in the boss's language) and the listed exceptions.
    #[test]
    fn daemon_strings_are_english() {
        // (file, text on the line, why)
        const ALLOWED: &[(&str, &str, &str)] = &[
            ("store/schema.rs", "\u{8d1f}\u{8d23}\u{4eba}", "migration: clears an old default lead role"),
            ("engine/asides.rs", "\u{5b8c}\u{6210}", "words read, not said: a member's bare 'done'"),
        ];
        let src = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut stack = vec![src.clone()];
        let mut found = vec![];
        while let Some(dir) = stack.pop() {
            for e in std::fs::read_dir(&dir).unwrap().flatten() {
                let path = e.path();
                let rel = path.strip_prefix(&src).unwrap().to_string_lossy().replace('\\', "/");
                if path.is_dir() {
                    if rel != "im" {
                        stack.push(path);
                    }
                    continue;
                }
                if path.extension().is_none_or(|x| x != "rs") {
                    continue;
                }
                let text = std::fs::read_to_string(&path).unwrap();
                let code = text
                    .split("#[cfg(test)]\npub(crate) mod tests")
                    .next()
                    .unwrap_or("")
                    .split("#[cfg(test)]\nmod tests")
                    .next()
                    .unwrap_or("");
                for line in code.lines().map(str::trim).filter(|l| !l.starts_with("//")) {
                    let line = line.split(" // ").next().unwrap_or(line);
                    if non_english(line).is_some() && !ALLOWED.iter().any(|(f, t, _)| *f == rel && line.contains(t)) {
                        found.push(format!("{rel}: {line}"));
                    }
                }
            }
        }
        assert!(found.is_empty(), "non-English daemon strings:\n{}", found.join("\n"));
    }

    fn member(is_lead: bool) -> Member {
        Member {
            id: 1,
            group_id: 1,
            name: "m".into(),
            title: String::new(),
            figure: String::new(),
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
            retry: None,
            tokens_total: None,
            last_turn_at: None,
        }
    }

    fn group() -> Group {
        Group {
            thread_tasks: true,
            id: 1,
            name: "g".into(),
            cwd: "/p".into(),
            chain_budget: 0,
            chain_used: 0,
            im_channel: None,
            created_at: String::new(),
            project_id: None,
            title: None,
            titled: true,
            threads: false,
            split: false,
            closed_at: None,
            result: None,
            origin: None,
            merged_into: None,
            merging_into: None,
        }
    }

    /// Woken in a thread, a member is told so, its lead also how to title it and state its result; in a group
    /// itself nothing is added.
    #[test]
    fn a_member_woken_in_a_thread_is_told_so() {
        let m = member(true);
        let of = |g: &Group, for_lead: bool| {
            wake(&Wake {
                group: g,
                for_lead,
                origin: None,
                team: std::slice::from_ref(&m),
                messages: &[],
                omitted: 0,
                omitted_before: 0,
                my_cards: &[],
                cards: &[],
                im: None,
                boss_on: None,
                library: None,
                right_now: None,
                work: vec![],
                beside: vec![],
                memory: None,
            })
        };
        let new = Group { project_id: Some(1), title: Some("Footer".into()), titled: false, ..group() };
        let titled = Group { titled: true, ..new.clone() };
        assert!(!of(&group(), false).contains("thread") && !of(&group(), true).contains("This is a thread"));
        assert!(of(&new, false).contains("This is a thread") && !of(&new, false).contains("quattro thread"));
        assert!(of(&new, true).contains("quattro thread title") && of(&new, true).contains("quattro done"));
        assert!(!of(&new, true).contains("quattro thread close"));
        assert!(!of(&titled, true).contains("quattro thread title"));
    }

    /// A thread given another title goes on in the same sessions: their system prompt is the same.
    #[test]
    fn a_threads_title_is_not_in_the_system_prompt() {
        let m = member(true);
        let of = |g: &Group| system(&Vars { member: &m, group: g, scratch: "/s" });
        let untitled = of(&Group { project_id: Some(1), ..group() });
        for (title, name) in [("Footer", "g · Footer"), ("Footer", "g · Footer (2)"), ("a · b", "g · a · b")] {
            let g = Group { project_id: Some(1), title: Some(title.into()), name: name.into(), ..group() };
            assert_eq!(of(&g), untitled);
        }
    }

    /// Everyone's rules; then the lead's brief in Headquarters, the owner's in a thread.
    #[test]
    fn who_answers_for_the_work_has_a_brief_of_their_own() {
        let of = |lead: bool, project_id: Option<i64>| {
            system(&Vars { member: &member(lead), group: &Group { project_id, ..group() }, scratch: "/s" })
        };
        let headings = |s: &str| -> Vec<String> {
            s.lines().filter_map(|l| l.strip_prefix("## ")).skip(4).map(String::from).collect()
        };
        let both = ["Asking the boss", "Cross-group coordination", "IM channels", "Board basics"];
        let tasks = "Threads and tasks";
        assert_eq!(headings(&of(false, None)), [tasks]);
        assert_eq!(of(false, Some(1)), of(false, None));
        assert_eq!(headings(&of(true, None)), [&[tasks, "Main thread"][..], &both].concat());
        assert_eq!(headings(&of(true, Some(1))), [&[tasks, "Answering for this thread"][..], &both].concat());
        for s in [of(true, None), of(true, Some(1))] {
            assert!(!s.contains("{{") && non_english(&s).is_none());
            assert!(s.contains("answer and ask there without `--im`"));
            assert!(s.contains("one push for a result or problem the boss is waiting for"));
        }

        // the wake-up: the lead sees every open thread, a member in a thread its own
        let work = ThreadWork {
            goal: "It is right.".into(),
            outcome: Some("It is right.".into()),
            owner: "kai".into(),
            state: ThreadState::Working,
            since: String::new(),
            note: None,
            steps: crate::model::Steps { done: 1, total: 4 },
            holders: vec![],
            after: vec![],
            waiting_on: vec![7],
            to_boss: None,
            blocked: None,
            reached: None,
        };
        let m = member(true);
        let g = group();
        let of = |g: &Group, for_lead: bool| {
            wake(&Wake {
                group: g,
                for_lead,
                origin: None,
                team: std::slice::from_ref(&m),
                messages: &[],
                omitted: 0,
                omitted_before: 0,
                my_cards: &[],
                cards: &[],
                im: None,
                boss_on: None,
                library: None,
                right_now: None,
                work: vec![(5, "Footer".into(), work.clone())],
                beside: vec!["- #6 Header".into()],
                memory: None,
            })
        };
        let line = "#5 Footer · working · owner kai · 1 of 4 tasks done · waits on thread #7\n  goal: It is right.";
        assert!(of(&g, true).contains(&format!("## Open threads\n- {line}")));
        assert!(!of(&g, false).contains("Open threads"));
        let thread = Group { project_id: Some(1), ..g.clone() };
        assert!(of(&thread, false).contains(&format!("## This thread\n{line}")));
        assert!(of(&thread, true).contains("You are its owner"));
        assert!(of(&thread, true).contains(&format!("\n{BESIDE}\n- #6 Header\n")));
        assert!(!of(&thread, false).contains(BESIDE) && !of(&g, true).contains(BESIDE));
    }

    /// What cannot be taken back, whose work it is, secrets and what is visible: told to everyone,
    /// in Headquarters and in a thread, together with who brings a decision to the boss.
    #[test]
    fn everyone_is_told_what_stays_fixed() {
        for (lead, project_id) in [(false, None), (true, None), (false, Some(1)), (true, Some(1))] {
            let s = system(&Vars { member: &member(lead), group: &Group { project_id, ..group() }, scratch: "/s" });
            for said in
                ["Only `quattro say`", "What cannot be undone", "you did not make", "Secrets", "only the boss can"]
            {
                assert!(s.contains(said), "{said} (lead: {lead}, thread: {project_id:?})");
            }
        }
    }

    #[test]
    fn system_prompts_fill_every_placeholder() {
        let g = group();
        for lead in [false, true] {
            let m = member(lead);
            let s = system(&Vars { member: &m, group: &g, scratch: "/s" });
            assert!(!s.contains("{{"), "unfilled placeholder (lead: {lead})");
            assert!(s.contains("quattro say --file PATH") && s.contains("posted #N"));
            assert!(!s.contains("<<'EOF'"));
            assert_eq!(s.contains("## Asking the boss"), lead);
            assert_eq!(s.contains("## Board basics"), lead);
            assert_eq!(s.contains("quattro guide board|worktree|usage|recruit"), lead);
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
                for_lead: false,
                origin: None,
                team: std::slice::from_ref(&m),
                messages: &[(msg.clone(), true)],
                omitted: 0,
                omitted_before: 0,
                my_cards: &[],
                cards: &[],
                im: None,
                boss_on,
                library: None,
                right_now: None,
                work: vec![],
                beside: vec![],
                memory: None,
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

    /// A new card that names an open card without a link says so, and how to link it.
    #[test]
    fn a_new_card_hears_what_it_names_without_a_link() {
        let db = crate::store::Store::memory();
        let g = db.create_group("shop", "/p").unwrap().id;
        let config = crate::store::MemberConfig { engine: Some("claude".into()), ..Default::default() };
        db.create_member(g, "lead", true, &config).unwrap();
        let add = |body: &str, parent: Option<i64>, after: &[i64]| {
            db.create_card(g, "Step", body, None, "lead", parent, after).unwrap().0.id
        };
        let hint = |id: i64| {
            let all = db.cards(g).unwrap();
            not_linked(all.iter().find(|c| c.id == id).unwrap(), &all)
        };
        let a = add("", None, &[]);
        let b = add("", None, &[a]);
        let other = add("", None, &[]);
        let c = add(&format!("Uses #card-{a} and #card-{other}, not #card-{a}99."), None, &[]);
        assert_eq!(
            hint(c).unwrap(),
            format!(
                "names #card-{a}, #card-{other} without a link. If it cannot be finished before: quattro card link {c} \
                 --after {a},{other}"
            )
        );
        // linked, also through another card; its parent; itself; nothing named
        assert_eq!(hint(add(&format!("#card-{a} #card-{b}"), None, &[b])), None);
        assert_eq!(hint(add(&format!("part of #card-{other}"), Some(other), &[])), None);
        assert_eq!(hint(b), None);
        // finished
        db.sql(&format!("UPDATE cards SET status = 'done' WHERE id IN ({a}, {other})"));
        assert_eq!(hint(c), None);
    }

    #[test]
    fn guides_fill_every_placeholder() {
        let (m, g) = (member(true), group());
        let v = Vars { member: &m, group: &g, scratch: "/s" };
        assert!(guide(&v, "collab").is_none());
        assert!(!usage_guide(Path::new("/h/settings.json")).contains("{{"));
        for (topic, _) in GUIDES.iter().filter(|(t, _)| *t != "usage") {
            assert!(!guide(&v, topic).unwrap().contains("{{"), "unfilled placeholder in guide {topic}");
        }
    }
}
