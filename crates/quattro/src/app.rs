//! The daemon's service layer: every state change goes through `App`, which
//! updates the store, publishes events and wakes the scheduler. HTTP
//! handlers and the scheduler are thin callers of these methods.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Instant;

use anyhow::{Context, Result, anyhow, bail};
use serde_json::json;
use tokio::sync::{Notify, broadcast, mpsc};

use crate::coded::coded;

use crate::model::{ALL, BOSS, Card, Event, Group, Member, Message, Origin, SYSTEM, parse_mentions, valid_name};
use crate::store::{CardPatch, MemberConfig, MessageExtra, Store};

/// Text one `quattro read` returns at most (the CLI reads an answer up to 64 MiB: room for JSON
/// escaping); older unseen messages are left for `quattro read --before`.
pub const READ_BYTES: usize = 4 << 20;

pub struct Config {
    pub home: PathBuf,
    pub port: u16,
    /// The most turns at the same time, across all groups (crate::places); 0: none begins.
    pub max_running: usize,
    /// The `quattro` members run: its folder goes first on their PATH (crate::cli_copy).
    pub bin: PathBuf,
    /// What every API request must carry (crate::auth).
    pub token: String,
}

/// A running turn the daemon can stop (and, for engines that take it, write to).
pub struct RunHandle {
    pub stop: Arc<Notify>,
    pub run_id: i64,
    pub group: i64,
    /// The project the group belongs to (a main chat: itself).
    pub project: i64,
    /// When it began, for one whose engine started with it and still grows; `None` when the engine
    /// was in memory before.
    pub begun: Option<Instant>,
    /// Messages for the turn while it runs; `None` when its engine takes input only at the start.
    pub input: Option<mpsc::UnboundedSender<crate::engine::Mail>>,
    /// The engine's reports about the turn (engine::reports_turns), passed on to it.
    pub hooks: Option<mpsc::UnboundedSender<serde_json::Value>>,
    /// The read cursor to set at the next prompt the session takes, for a turn left by a daemon from
    /// before engines reported each message they took ([`App::taken`]); else 0.
    pub read_upto: Arc<std::sync::atomic::AtomicI64>,
    /// What another daemon needs to follow the turn on, as its engine last reported it (`None`
    /// until the engine has the turn).
    pub handoff: Arc<Mutex<Option<serde_json::Value>>>,
    /// The boss pauses while the turn runs (crate::pause).
    pub pausing: Arc<crate::pause::Pausing>,
    /// The member was dismissed while the turn ran: the turn ends without a word (App::dismiss).
    pub dismissed: Arc<std::sync::atomic::AtomicBool>,
}

pub struct App {
    /// Itself, for work it hands to a background task (a leftover scan after a card is done).
    me: std::sync::Weak<App>,
    pub cfg: Config,
    store: Mutex<Store>,
    pub changes: crate::changes::Cache,
    library_edit: Mutex<()>,
    events: broadcast::Sender<Event>,
    /// Which groups are threads, and of which project (Self::project_of, for every event sent).
    threads: Mutex<HashMap<i64, i64>>,
    /// Pinged whenever someone may need waking.
    pub wake: Notify,
    /// member id -> running turn
    pub running: Mutex<HashMap<i64, RunHandle>>,
    /// Members awaiting process cleanup. Resume drains this before allowing new work.
    pub pause_sweeps: Mutex<Vec<Member>>,
    /// member id -> since when it is idle, while its engine still holds it in memory
    pub idle: Mutex<HashMap<i64, crate::scheduler::Idle>>,
    /// Handing over to a newer daemon after an update.
    pub handover: crate::handover::Handover,
    /// IM channels (WeChat …) the boss chats from.
    pub im: crate::im::Hub,
    /// Remote control on the home network (crate::remote).
    pub remote: crate::remote::Remote,
    /// The engines' usage allowances (crate::quota).
    pub quota: crate::quota::Store,
    /// The user's own usage scripts (crate::usage).
    pub usage: crate::usage::Store,
    /// What the leads were told about their members' problems (crate::alerts).
    pub told: crate::alerts::Told,
    /// Whose turn waits for a place (crate::places).
    pub places: crate::places::Places,
    /// How the threads stand, for the app.
    pub work: crate::work::Watch,
}

/// The member's conversation is over: the engine may drop what it keeps for it (a Claude Code
/// background session).
fn forget_session(m: &Member) {
    let m = m.clone();
    tokio::spawn(async move { crate::engine::forget(&m).await });
}

/// A decision's options from `quattro ask --option …`: lettered A, B, C … in order.
fn ask_options(prompt: &str, options: &[String], recommend: Option<&str>) -> Result<crate::model::Ask> {
    if options.len() > 26 {
        bail!("a decision has at most 26 options");
    }
    let options: Vec<crate::model::AskOption> = options
        .iter()
        .zip('A'..='Z')
        .map(|(label, id)| crate::model::AskOption { id: id.to_string(), label: label.trim().to_string() })
        .collect();
    if options.iter().any(|o| o.label.is_empty()) {
        bail!("an option needs its text");
    }
    let recommended = match recommend.map(str::trim).filter(|r| !r.is_empty()) {
        Some(r) => Some(
            options
                .iter()
                .find(|o| o.id.eq_ignore_ascii_case(r))
                .with_context(|| format!("--recommend {r}: there is no option {r}"))?
                .id
                .clone(),
        ),
        None => None,
    };
    Ok(crate::model::Ask { prompt: prompt.to_string(), options, recommended })
}

/// A decision as text, for apps and channels that show only the text: the prompt, then each
/// option on its own line, the recommended one marked with `mark`. The stored text (what members
/// read) is marked in English ([`RECOMMENDED`]); a channel to the boss marks it in its language.
pub fn ask_text(ask: &crate::model::Ask, mark: &str) -> String {
    let mut s = ask.prompt.clone();
    s.push('\n');
    for o in &ask.options {
        let mark = if ask.recommended.as_deref() == Some(o.id.as_str()) { mark } else { "" };
        s.push_str(&format!("\n- {}: {}{mark}", o.id, o.label));
    }
    s
}

/// How the recommended option of a decision is marked in its stored text.
pub const RECOMMENDED: &str = " (recommended)";

/// Where the `@name` at the start of `s` ends (`@scope/package` is no name).
fn name_end(s: &str) -> Option<usize> {
    let rest = s.strip_prefix('@')?;
    let len = rest.find(|c: char| !c.is_ascii_alphanumeric() && c != '-' && c != '_').unwrap_or(rest.len());
    (len > 0 && !rest[len..].starts_with('/')).then_some(len + 1)
}

/// A line as it reads in a title: without the names it begins with (who it is for), and any later
/// name without its `@`.
pub(crate) fn title_line(line: &str) -> String {
    let mut line = line.trim_start();
    while let Some(end) = name_end(line) {
        // (the last three: the full-width comma and colon, and the enumeration comma)
        line = line[end..].trim_start_matches(|c: char| c.is_whitespace() || ",:\u{ff0c}\u{ff1a}\u{3001}".contains(c));
    }
    let mut out = String::new();
    for (i, c) in line.char_indices() {
        let name = !out.ends_with(|c: char| c.is_ascii_alphanumeric()) && name_end(&line[i..]).is_some();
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
    let sentence = if end == 0 { &line } else { &line[..end] };
    match sentence.char_indices().nth(MAX) {
        Some((cut, _)) => format!("{}…", sentence[..cut].trim_end()),
        None => sentence.to_string(),
    }
}

/// Who wakes for a message. Pure routing policy:
/// - `@all` wakes every member except the sender;
/// - `@name` wakes that member (never the sender);
/// - a boss message that mentions no member goes to the lead.
pub fn route<'a>(sender: &str, mentions: &[String], members: &'a [Member]) -> Vec<&'a Member> {
    let everyone = mentions.iter().any(|m| m == ALL);
    let mut targets: Vec<&Member> =
        members.iter().filter(|m| m.name != sender && (everyone || mentions.contains(&m.name))).collect();
    if targets.is_empty() && sender == BOSS {
        targets.extend(members.iter().filter(|m| m.is_lead));
    }
    targets
}

impl App {
    pub fn new(cfg: Config, store: Store) -> Arc<Self> {
        let (events, _) = broadcast::channel(1024);
        let threads = store.groups().unwrap_or_default().iter().filter_map(|g| Some((g.id, g.project?))).collect();
        let remote = crate::remote::Remote::new(&cfg.home);
        Arc::new_cyclic(|me| Self {
            me: me.clone(),
            cfg,
            store: Mutex::new(store),
            events,
            threads: Mutex::new(threads),
            changes: Default::default(),
            library_edit: Mutex::new(()),
            wake: Notify::new(),
            running: Mutex::new(HashMap::new()),
            pause_sweeps: Mutex::default(),
            idle: Mutex::new(HashMap::new()),
            handover: Default::default(),
            im: crate::im::Hub::default(),
            remote,
            quota: Default::default(),
            usage: Default::default(),
            told: Default::default(),
            places: Default::default(),
            work: Default::default(),
        })
    }

    pub fn db(&self) -> MutexGuard<'_, Store> {
        self.store.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn subscribe(&self) -> broadcast::Receiver<Event> {
        self.events.subscribe()
    }

    pub fn emit(&self, e: Event) {
        // (how a thread stands follows from these: crate::work)
        if let Event::Group { .. } | Event::Message { .. } | Event::Member { .. } | Event::Card { .. } = &e
            && let Some(group) = e.group_id()
        {
            self.mark(group);
        }
        let _ = self.events.send(e);
    }

    /// A member's change, as the app shows it (Self::with_tokens). It reads the store: call it with
    /// no store guard held.
    pub fn emit_member(&self, m: &Member) {
        // a member dismissed meanwhile: a late update (a turn winding down) would bring it back
        // into the app's team list
        if self.db().active_member(m.id).is_err() {
            return;
        }
        let member = self.with_tokens(m.clone());
        self.emit(Event::Member { group_id: m.group_id, member });
    }

    /// A member as the app shows it: with the tokens of its finished turns (Member::tokens_total) and
    /// when it last worked (Member::last_turn_at).
    pub fn with_tokens(&self, mut m: Member) -> Member {
        let db = self.db();
        m.tokens_total = db.member_tokens_done(m.id).ok().flatten();
        m.last_turn_at = db.member_last_turn(m.id).ok().flatten();
        drop(db);
        m
    }

    /// Works out again what the group's idle members wait on (crate::waiting): after a turn ends,
    /// a wake-up or a card changes.
    pub fn waiting_changed(&self, group_id: i64) {
        if let Some(app) = self.me.upgrade() {
            crate::waiting::refresh(&app, group_id);
        }
    }

    pub fn runs_dir(&self) -> PathBuf {
        self.cfg.home.join("runs")
    }

    /// What a member's model used: its running turn (steps, tokens, context; `null` when not
    /// working), and its tokens today and in all (`null` when its engine reported none).
    pub fn member_usage(&self, m: &Member) -> Result<serde_json::Value> {
        let run_id = self.running.lock().unwrap_or_else(|e| e.into_inner()).get(&m.id).map(|h| h.run_id);
        let db = self.db();
        let turn = match run_id {
            Some(id) => {
                let r = db.run(id)?;
                json!({ "run": r.id, "steps": r.steps, "tokens": r.tokens, "context": r.context })
            }
            None => serde_json::Value::Null,
        };
        let today = chrono::Local::now().format("%Y-%m-%dT00:00:00").to_string();
        Ok(json!({
            "turn": turn,
            "today": db.member_tokens(m.id, Some(&today))?,
            "total": db.member_tokens(m.id, None)?,
        }))
    }

    /// Members as the API shows them: each with its `usage` (Self::member_usage).
    pub fn members_with_usage(&self, members: Vec<Member>) -> Result<Vec<serde_json::Value>> {
        members
            .into_iter()
            .map(|m| {
                let usage = self.member_usage(&m)?;
                let mut v = serde_json::to_value(self.with_tokens(m))?;
                v["usage"] = usage;
                Ok(v)
            })
            .collect()
    }

    /// A member's own folder outside the project, for message drafts and other scratch files.
    pub fn scratch_dir(&self, member_id: i64) -> PathBuf {
        self.cfg.home.join("members").join(member_id.to_string()).join("scratch")
    }

    // ------------------------------------------------------------ groups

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
        id: i64,
        name: Option<&str>,
        cwd: Option<&str>,
        chain_budget: Option<i64>,
    ) -> Result<Group> {
        let cwd = cwd.map(project_dir).transpose()?;
        let (g, threads) = {
            let db = self.db();
            if db.group(id)?.project.is_some() {
                bail!("a thread has its project's name, folder; change them there");
            }
            let g = db.update_group(id, name, cwd.as_deref(), chain_budget)?;
            (g, db.threads(id)?)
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
            crate::pause::changed(self)?;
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
    pub fn fork_lost(&self, group_id: i64, member: &Member, why: crate::fork::Why) {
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
    /// or as it is now; what its members bring along: crate::fork.
    pub fn begin_thread(
        &self,
        project: i64,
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
                if there.project.unwrap_or(there.id) != project {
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
            let mut g = db.begin_thread(project, named, !title.is_empty(), origin.as_ref())?;
            if let Some(o) = origin
                && let crate::fork::Memory::Copy(_) = crate::fork::memory(&db, &g, &db.lead(g.id)?)?
            {
                g = db.set_origin(g.id, &Origin { whole: true, ..o })?;
            }
            let members = db.members(g.id)?;
            (g, members)
        };
        self.thread_ids().insert(group.id, project);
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
                && let Some(project) = db.group(id)?.project
                && db.threads(project)?.iter().any(|t| t.id != id && t.title.as_deref() == Some(title))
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

    /// `left`: what of its work is not merged or not committed, said with the result (crate::facts).
    pub fn close_thread_with(&self, id: i64, by: &str, result: &str, force: bool, left: &[String]) -> Result<Group> {
        self.require_lead_or_boss(id, by)?;
        let result = Some(result.trim()).filter(|r| !r.is_empty());
        if by != BOSS && result.is_none() {
            bail!("say in one line what came of it");
        }
        let (g, withdrawn, asked, at_work, told) = {
            let db = self.db();
            let g = db.group(id)?;
            let Some(project) = g.project else {
                return Err(coded("main_stays", json!({}), "the Main thread cannot be closed"));
            };
            if g.closed_at.is_some() {
                return Ok(g);
            }
            let asks = db.open_asks(id)?;
            let cards = db.cards(id)?;
            let open: Vec<_> = cards.iter().filter(|c| c.status != "done").collect();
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
            let (g, withdrawn) = db.close_thread(id, result)?;
            let asked = db.asked_since(id, &asked)?;
            // where it came from, if that chat still goes on; else main
            let from = g.origin.as_ref().map(|o| o.thread).filter(|t| db.check_open(*t).is_ok());
            (g, withdrawn, asked, at_work, from.unwrap_or(project))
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
        let mut notice = crate::coded::Notice::thread_closed(by, id, title, result);
        if !left.is_empty() {
            notice.params["facts"] = json!(left);
        }
        self.system_message(told, notice);
        // (its lead no longer waits on the questions withdrawn)
        self.waiting_changed(id);
        self.thread_done(&g);
        Ok(g)
    }

    /// Opens a closed thread again, as it was: what waited there goes on.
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
        self.wake.notify_one();
        Ok(g)
    }

    /// The project a thread belongs to; `None` for a project.
    pub fn project_of(&self, group_id: i64) -> Option<i64> {
        self.thread_ids().get(&group_id).copied()
    }

    /// The project a group belongs to: itself, or a thread's.
    pub fn main_of(&self, group_id: i64) -> i64 {
        self.project_of(group_id).unwrap_or(group_id)
    }

    fn thread_ids(&self) -> MutexGuard<'_, HashMap<i64, i64>> {
        self.threads.lock().unwrap_or_else(|e| e.into_inner())
    }

    // ------------------------------------------------------------ messages

    /// Posts a message and routes it to whoever it wakes.
    pub fn post(&self, group_id: i64, sender: &str, text: &str, extra: &MessageExtra) -> Result<Message> {
        self.post_waking(group_id, sender, text, extra, &[], None)
    }

    /// Posts a message; a system notice wakes the members in `notify` (others wake no one).
    pub(crate) fn post_waking(
        &self,
        group_id: i64,
        sender: &str,
        text: &str,
        extra: &MessageExtra,
        notify: &[&str],
        original: Option<&Message>,
    ) -> Result<Message> {
        let mut extra = extra.clone();
        // the sender's own turn in progress, if it is a member working now (never an older turn)
        if sender != BOSS && sender != SYSTEM {
            let member = self.db().members(group_id)?.into_iter().find(|m| m.name == sender).map(|m| m.id);
            let running = self.running.lock().unwrap_or_else(|e| e.into_inner());
            extra.run_id = member.and_then(|id| running.get(&id)).map(|h| h.run_id).filter(|id| *id > 0);
        }
        let mut text = text.trim().to_string();
        // local files the text links to are kept with the group and the links pointed at the
        // copies, before a decision's prompt is taken from it (the app renders the prompt)
        if !extra.remote {
            let cwd = self.db().group(group_id)?.cwd;
            text = crate::attachments::embed(&text, std::path::Path::new(&cwd))?;
        }
        // a decision with options: the lead's text is the prompt, the options are added for apps
        // and channels that show only the text
        if !extra.options.is_empty() {
            if !extra.ask {
                bail!("options go with a decision request (quattro ask)");
            }
            let ask = ask_options(&text, &extra.options, extra.recommend.as_deref())?;
            text = ask_text(&ask, RECOMMENDED);
            extra.ask_options = Some(ask);
        }
        // the boss picks one of a decision's options
        if let Some(choice) = extra.choice.as_deref() {
            if sender != BOSS {
                bail!("only the boss answers a decision");
            }
            let id = extra.reply_to.context("an answer with a choice replies to the decision")?;
            let asked = self.db().message(group_id, id)?;
            let ask = asked.ask.as_ref().context("that decision has no options to choose from")?;
            let picked = ask
                .options
                .iter()
                .find(|o| o.id.eq_ignore_ascii_case(choice.trim()))
                .with_context(|| format!("decision #{id} has no option {choice:?}"))?;
            if text.is_empty() {
                text = format!("{}: {}", picked.id, picked.label);
            }
            extra.answer = Some(crate::model::Answer { ask: id, choice: picked.id.clone() });
        }
        let text = text.as_str();
        let extra = &extra;
        if text.is_empty() && extra.attachments.is_empty() {
            return Err(coded("message_empty", json!({}), "empty message"));
        }
        let (msg, woken, group, routed, step, asked, moved) = {
            let db = self.db();
            let group_id = match &extra.step {
                Some(s) if s.kind == crate::model::SaidKind::Answer && sender != SYSTEM && sender != BOSS => {
                    db.answer_thread(group_id, s.answers.context("which message do you answer?")?)?
                }
                _ => group_id,
            };
            // (a notice still lands: a wake-up that fires waits there with the rest)
            if sender != SYSTEM {
                db.check_open(group_id)?;
            }
            // a paired computer's message names only files it already sent here
            if extra.remote {
                let cwd = db.group(group_id)?.cwd;
                crate::attachments::check_own(&extra.attachments, std::path::Path::new(&cwd))?;
            }
            let members = db.members(group_id)?;
            if sender != BOSS && sender != SYSTEM && !members.iter().any(|m| m.name == sender) {
                bail!("{sender:?} is not in this project");
            }
            let known = |n: &String| n == BOSS || n == ALL || members.iter().any(|m| &m.name == n);
            // (who was renamed is still reached by the earlier name)
            let now = |n: String| {
                if known(&n) { Some(n) } else { db.member_by_name(group_id, &n).ok().map(|m| m.name) }
            };
            // System notices inform; they wake only whom they are for, and never wait on the boss.
            let named: Vec<String> = if sender == SYSTEM {
                notify.iter().filter(|n| **n != BOSS).filter_map(|n| now(n.to_string())).collect()
            } else {
                parse_mentions(text).into_iter().filter_map(now).collect()
            };
            let mut mentions: Vec<String> = vec![];
            for n in named {
                if !mentions.contains(&n) {
                    mentions.push(n);
                }
            }
            // Replying to a message wakes its author, as if they had been mentioned.
            if let Some(id) = extra.reply_to {
                let author = db.message(group_id, id)?.sender;
                if author != sender && members.iter().any(|m| m.name == author) && !mentions.contains(&author) {
                    mentions.push(author);
                }
            }
            // A decision request waits under 待你决定 until the boss answers; only the lead asks.
            if extra.ask {
                let lead = members.iter().find(|m| m.is_lead);
                if lead.is_none_or(|l| l.name != sender) {
                    let who = lead.map_or("lead", |l| &l.name);
                    // (in a thread its owner asks)
                    let what =
                        if db.group(group_id)?.project.is_some() { "who answers for this thread" } else { "the lead" };
                    bail!("only {who}, {what}, asks the boss for a decision; bring it to @{who}");
                }
                if !mentions.iter().any(|n| n == BOSS) {
                    mentions.insert(0, BOSS.to_string());
                }
            }
            let about = if extra.ask { crate::work::asked_on(&db, group_id, sender, extra.card)? } else { None };
            // only the lead reaches the boss on the group's IM channel; the push is marked on the message
            let mut extra = extra.clone();
            if extra.im {
                if !members.iter().any(|m| m.name == sender && m.is_lead) {
                    bail!("only the lead messages the boss on IM; report to @lead");
                }
                // the boss's latest message from a paired computer's IM sends it there; else the
                // group's channel here; else the paired computer the boss last wrote from
                // (crate::im::remote, crate::im::push)
                let last = db.last_boss_word(group_id)?.as_ref().and_then(crate::im::from_device);
                let to = match (last, db.group(group_id)?.im_channel) {
                    (Some(d), _) => Some((Some(d.0), d.1)),
                    (None, Some(c)) => Some((None, c)),
                    (None, None) => db.boss_im_device_of(group_id)?.map(|(d, c)| (Some(d), c)),
                };
                if let Some((device, c)) = to {
                    let mut meta = json!({ "im": c });
                    if let Some(d) = device {
                        meta["im_device"] = json!(d);
                    }
                    extra.meta = Some(meta);
                }
            }
            if let Some(card) = about {
                extra.meta.get_or_insert_with(|| json!({}))["card"] = json!(card);
            }
            // what a member says about the work wakes whom it is for (crate::work)
            let here = db.group(group_id)?;
            let plan = match &extra.step {
                Some(said) if sender != BOSS && sender != SYSTEM => {
                    Some(crate::work::plan(&db, &here, &members, sender, said, &mentions)?)
                }
                _ => None,
            };
            if let Some(p) = &plan {
                let mut meta = extra.meta.take().unwrap_or_else(|| json!({}));
                meta["step"] = serde_json::to_value(&p.said)?;
                if !extra.facts.is_empty() {
                    meta["facts"] = json!(extra.facts);
                }
                extra.meta = Some(meta);
            }
            let extra = &extra;
            let kind = if extra.note {
                "note"
            } else if sender == SYSTEM {
                "system"
            } else if extra.ask {
                "ask"
            } else {
                "chat"
            };
            // (a question to the boss, or the boss's answer, changes the card it is about)
            let asked = (extra.ask || sender == BOSS).then(|| db.asked_cards(group_id)).transpose()?;
            // Commit the copy, both directions of the move and its deliveries before waking anyone.
            let moving = original.map(|source| db.begin_move(source, &here)).transpose()?;
            let waking = extra.wakeup.map(|id| db.begin_wakeup(id)).transpose()?;
            let msg = db.insert_message(group_id, sender, text, &mentions, kind, extra)?;
            let asked = asked.map(|a| db.asked_since(group_id, &a)).transpose()?.unwrap_or_default();

            let group = if sender == BOSS {
                db.reset_chain(group_id)?;
                Some(db.group(group_id)?)
            } else {
                None
            };
            let mut woken = vec![];
            let mut routed = vec![];
            let mut targets = route(sender, &mentions, &members);
            // (whom it also names hears of it as of any sentence)
            let mut named = vec![];
            if let Some(p) = &plan {
                (targets, named) = members
                    .iter()
                    .filter(|m| p.to.contains(&m.name) || targets.iter().any(|t| t.id == m.id))
                    .partition(|m| p.to.contains(&m.name));
            }
            let stepped = plan.is_some();
            let step = plan.map(|p| crate::work::carry_out(&db, &p, &msg)).transpose()?.flatten();
            let asks_on = about.map(|id| db.card(group_id, id)).transpose()?;
            for card in step.iter().chain(&asks_on) {
                db.turn_does(group_id, sender, card, false)?;
            }
            // moved here: the thread's owner answers for it, whoever it names
            if extra.meta.as_ref().is_some_and(|m| m.get("moved_from").is_some())
                && let Some(lead) = members.iter().find(|m| m.is_lead)
                && !targets.iter().any(|t| t.id == lead.id)
            {
                targets.push(lead);
            }
            let held = crate::work::holds(&db, &here, &members, sender)?
                .then(|| chrono::Utc::now().timestamp_millis() + crate::work::HELD.as_millis() as i64);
            // from an IM the boss talks to the lead: a member it names gets it too, the lead always
            if sender == BOSS
                && extra.meta.as_ref().is_some_and(|m| m.get("via").is_some())
                && let Some(lead) = members.iter().find(|m| m.is_lead)
                && !targets.iter().any(|t| t.id == lead.id)
            {
                targets.push(lead);
            }
            let at_once = stepped || extra.ask;
            let each = targets.into_iter().map(|m| (m, held.filter(|_| !at_once)));
            for (m, held) in each.chain(named.into_iter().map(|m| (m, held))) {
                if let Some(until) = held {
                    db.route_held(m.id, msg.id, until)?;
                }
                if let Some(member) = db.wake_with(m, msg.id)? {
                    woken.push(member);
                }
                if held.is_none() {
                    routed.push(m.id);
                }
            }
            let moved = if let Some((tx, source)) = moving {
                let left = crate::work::link_move(&db, source, &msg)?;
                tx.commit()?;
                Some(left)
            } else {
                None
            };
            if let Some(tx) = waking {
                tx.commit()?;
            }
            (msg, woken, group, routed, step, asked, moved)
        };
        let group_id = msg.group_id;
        if let Some(message) = moved {
            self.emit(Event::Message { group_id: message.group_id, message });
        }
        // a note is for its members only: the app never shows it (crate::alerts)
        if !extra.note {
            self.emit(Event::Message { group_id, message: msg.clone() });
        }
        for card in asked {
            self.emit(Event::Card { group_id, card });
        }
        if let Some(card) = step {
            if card.open.as_ref().is_some_and(|o| o.kind == crate::model::SaidKind::Finished) {
                self.emit(Event::HandedBack { group_id, card: card.id, member: sender.to_string() });
            }
            self.emit(Event::Card { group_id, card });
            self.waiting_changed(group_id);
        }
        self.deliver_live(group_id, &routed);
        for m in &woken {
            self.emit_member(m);
        }
        if let Some(g) = group {
            self.emit(Event::Group { group: g });
        }
        self.wake.notify_one();
        Ok(msg)
    }

    /// A message from another group's lead (crate::remote::relay), `from` = `{group, lead,
    /// computer}` (computer: null when it is this one). It is posted as `lead@<group>` (a name no
    /// member can have), wakes this group's lead only, and counts against the chain budget like
    /// any message from an agent.
    pub fn relay_in(
        &self,
        group_id: i64,
        from: serde_json::Value,
        text: &str,
        attachments: Vec<String>,
        receipt: Option<&str>,
    ) -> Result<Message> {
        let text = text.trim();
        if text.is_empty() && attachments.is_empty() {
            return Err(coded("message_empty", json!({}), "empty message"));
        }
        let sender = format!("lead@{}", from["group"].as_str().unwrap_or("?"));
        let extra = MessageExtra { attachments, meta: Some(json!({ "from": from })), ..MessageExtra::default() };
        // (a thread where nobody works any more: its project's main chat takes it, so it is not lost)
        let group_id = match self.project_of(group_id) {
            Some(project) if self.db().check_open(group_id).is_err() => project,
            _ => group_id,
        };
        let (msg, lead, revived) = self.db().receive_relay(group_id, &sender, text, &extra, receipt)?;
        self.emit(Event::Message { group_id, message: msg.clone() });
        self.deliver_live(group_id, &[lead]);
        if let Some(m) = &revived {
            self.emit_member(m);
        }
        self.wake.notify_one();
        Ok(msg)
    }

    /// Hands routed messages to members whose running turn takes input, so they see them now
    /// rather than next turn: claimed by that run, and read once its engine has taken them
    /// ([`Self::taken`]). A turn that has just ended refuses them, and they stay pending for the next one.
    pub fn deliver_live(&self, group_id: i64, member_ids: &[i64]) {
        // about to leave: what arrives now waits for the next daemon, which hands it to the turns it
        // follows on (a message in flight to a turn left behind would be lost)
        if self.leaving() {
            return;
        }
        // paused: it waits like everything else
        let paused = self.db().paused_since(group_id).is_ok_and(|p| p.is_some());
        if paused {
            return crate::pause::said(self);
        }
        for &id in member_ids {
            let target = {
                let running = self.running.lock().unwrap_or_else(|e| e.into_inner());
                running.get(&id).and_then(|h| Some((h.run_id, h.input.clone()?)))
            };
            let Some((run_id, tx)) = target else { continue };
            let result = (|| -> Result<()> {
                let db = self.db();
                let messages = db.pending(id)?;
                if messages.is_empty() || !self.handover.delivers() {
                    return Ok(());
                }
                let ids: Vec<i64> = messages.iter().map(|m| m.id).collect();
                let upto = db.max_message_id(group_id)?;
                db.claim_ids(id, run_id, &ids)?;
                let mail = crate::engine::Mail { text: crate::prompts::live(&messages), ids: ids.clone(), upto };
                if tx.send(mail).is_err() {
                    db.unclaim_ids(run_id, &ids)?;
                }
                Ok(())
            })();
            if let Err(e) = result {
                eprintln!("quattro: delivering to a running turn: {e:#}");
            }
        }
    }

    /// The engine of a member's running turn has taken messages that came on the way: they are the
    /// turn's now, and read.
    pub fn taken(&self, member_id: i64, run_id: i64, mail: &crate::engine::Mail) {
        if mail.ids.is_empty() {
            return;
        }
        let member = (|| -> Result<Member> {
            let db = self.db();
            db.taken(run_id, &mail.ids)?;
            db.advance_cursor(member_id, mail.upto)?;
            db.member(member_id)
        })();
        match member {
            Ok(m) => self.emit_member(&m),
            Err(e) => eprintln!("quattro: marking a message taken: {e:#}"),
        }
    }

    /// A report from a member's Claude Code session (its hooks): passed on to the member's running
    /// turn.
    pub fn claude_hook(&self, member_id: i64, event: serde_json::Value) {
        let Some((tx, read_upto)) = self
            .running
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&member_id)
            .and_then(|h| Some((h.hooks.clone()?, h.read_upto.clone())))
        else {
            return; // no turn running: nothing waits on it (a session finishing after a stop)
        };
        if event["hook_event_name"] == "UserPromptSubmit" {
            let upto = read_upto.swap(0, std::sync::atomic::Ordering::SeqCst);
            if upto > 0 {
                let member = (|| -> Result<Member> {
                    let db = self.db();
                    db.advance_cursor(member_id, upto)?;
                    db.member(member_id)
                })();
                match member {
                    Ok(m) => self.emit_member(&m),
                    Err(e) => eprintln!("quattro: marking a message read: {e:#}"),
                }
            }
        }
        let _ = tx.send(event);
    }

    /// A notice in the chat: English text for the agents, its code and values for the app.
    pub fn system_message(&self, group_id: i64, notice: crate::coded::Notice) {
        self.notify(group_id, notice, &[]);
    }

    /// A note for the group's lead only, which wakes it (crate::alerts).
    pub fn note_to_lead(&self, group_id: i64, text: &str) {
        let lead = match self.db().lead(group_id) {
            Ok(l) => l.name,
            Err(_) => return,
        };
        let extra = MessageExtra { note: true, ..MessageExtra::default() };
        if let Err(e) = self.post_waking(group_id, SYSTEM, text, &extra, &[&lead], None) {
            eprintln!("quattro: a note to the lead failed: {e:#}");
        }
    }

    /// A notice that wakes the members it is for.
    pub fn notify(&self, group_id: i64, notice: crate::coded::Notice, to: &[&str]) {
        self.notified(group_id, notice, to);
    }

    /// The same, for who asks which message it became.
    pub fn notified(&self, group_id: i64, notice: crate::coded::Notice, to: &[&str]) -> Option<i64> {
        match self.post_notice(group_id, notice, to) {
            Ok(m) => Some(m.id),
            Err(e) => {
                eprintln!("quattro: posting a system message failed: {e:#}");
                None
            }
        }
    }

    pub(crate) fn post_notice(&self, group_id: i64, notice: crate::coded::Notice, to: &[&str]) -> Result<Message> {
        let extra = MessageExtra { meta: Some(notice.meta()), ..MessageExtra::default() };
        self.post_waking(group_id, SYSTEM, &notice.text, &extra, to, None)
    }

    /// What a member has not seen yet (the newest from others, within [`READ_BYTES`] of text); marks
    /// it seen and its routed messages read (Store::read_upto). Returns how many were left out too: all older than the
    /// first returned, found with `quattro read --before`.
    pub fn read_unseen(&self, member_id: i64, limit: i64) -> Result<(Vec<Message>, i64)> {
        let db = self.db();
        let m = db.member(member_id)?;
        let msgs = db.unseen(m.group_id, m.cursor, &m.name, limit, READ_BYTES)?;
        let total = db.count_unseen(m.group_id, m.cursor, &m.name)?;
        let upto = db.max_message_id(m.group_id)?;
        db.advance_cursor(m.id, upto)?;
        db.read_upto(m.id, upto)?;
        Ok((msgs.clone(), total - msgs.len() as i64))
    }

    // ------------------------------------------------------------ library

    /// The group's library folder (crate::library): the project's, for all its threads.
    pub fn library_dir(&self, group_id: i64) -> PathBuf {
        crate::library::dir(&self.cfg.home, self.main_of(group_id))
    }

    /// The boss or one of the group's members (who may change the library).
    pub(crate) fn check_writer(&self, group_id: i64, by: &str) -> Result<()> {
        if by != BOSS && !self.db().members(group_id)?.iter().any(|m| m.name == by) {
            bail!("{by:?} is not in this project");
        }
        Ok(())
    }

    /// Writes a library document; the chat is told (waking nobody) and the app refreshes.
    pub fn library_write(
        &self,
        group_id: i64,
        name: &str,
        body: Option<tempfile::TempPath>,
        summary: Option<&str>,
        by: &str,
        mode: crate::library::Mode,
    ) -> Result<crate::library::Doc> {
        self.check_writer(group_id, by)?;
        let root = self.library_dir(group_id);
        let _edit = self.library_edit.lock().unwrap_or_else(|e| e.into_inner());
        let (doc, change) = crate::library::write(&root, name, body, summary, by, mode)?;
        let action = match change {
            crate::library::Change::Added => "added",
            crate::library::Change::Updated => "updated",
            crate::library::Change::Same => {
                // (asked for its notes, the lead says with this that they are right as they are)
                let main = self.main_of(group_id);
                if doc.name == crate::desk::NOTES && self.db().lead(main)?.name == by {
                    return crate::library::touch(&root, name);
                }
                return Ok(doc);
            }
        };
        self.library_changed(group_id, by, action, &doc);
        Ok(doc)
    }

    pub fn library_batch(
        &self,
        group_id: i64,
        by: &str,
        batch: crate::library::batch::Batch,
    ) -> Result<crate::library::batch::Batch> {
        self.check_writer(group_id, by)?;
        let _edit = self.library_edit.lock().unwrap_or_else(|e| e.into_inner());
        let undo = crate::library::batch::apply(&self.library_dir(group_id), batch)
            .map_err(crate::coded::library_batch_error)?;
        self.system_message(group_id, crate::coded::Notice::library_batch(by, &undo));
        self.emit(Event::Library { group_id: self.main_of(group_id) });
        Ok(undo)
    }

    pub fn library_remove(&self, group_id: i64, name: &str, by: &str) -> Result<crate::library::Doc> {
        self.check_writer(group_id, by)?;
        let _edit = self.library_edit.lock().unwrap_or_else(|e| e.into_inner());
        let doc = crate::library::remove(&self.library_dir(group_id), name)?;
        self.library_changed(group_id, by, "removed", &doc);
        Ok(doc)
    }

    pub fn library_restore(&self, group_id: i64, name: &str, version: &str, by: &str) -> Result<crate::library::Doc> {
        self.check_writer(group_id, by)?;
        let _edit = self.library_edit.lock().unwrap_or_else(|e| e.into_inner());
        let (doc, _) = crate::library::restore(&self.library_dir(group_id), name, version, by)?;
        self.library_changed(group_id, by, "restored", &doc);
        Ok(doc)
    }

    fn library_changed(&self, group_id: i64, by: &str, action: &str, doc: &crate::library::Doc) {
        self.system_message(group_id, crate::coded::Notice::library_changed(by, action, &doc.name, &doc.summary));
        self.emit(Event::Library { group_id: self.main_of(group_id) });
    }

    /// Indexes a group's library under `library_edit`, paired with a timestamp taken before walking
    /// the directory so concurrent edits are never swallowed by a post-index cursor.
    pub fn library_index_snapshot(&self, group_id: i64) -> Result<(i64, Vec<crate::library::Doc>)> {
        let root = self.library_dir(group_id);
        let _edit = self.library_edit.lock().unwrap_or_else(|e| e.into_inner());
        let before = chrono::Utc::now().timestamp_millis();
        let docs = crate::library::index(&root)?;
        Ok((before, docs))
    }

    /// The library lines a member's wake-up carries: the whole index when its session is new (or it
    /// has never looked), else the documents changed since it last looked; marks it looked at the
    /// snapshot boundary taken before indexing.
    pub fn library_for_wake(&self, m: &Member) -> Option<String> {
        self.library_for_wake_with(m, || {})
    }

    fn library_for_wake_with(&self, m: &Member, between: impl FnOnce()) -> Option<String> {
        let seen = self.db().library_seen(m.id).ok().flatten();
        let (before, docs) = self.library_index_snapshot(m.group_id).ok()?;
        between();
        self.library_looked_at(m.id, library_cursor(&docs, before));
        let fresh = m.session_id.is_none() || seen.is_none();
        let shown: Vec<String> = docs
            .iter()
            .filter(|d| fresh || seen.is_some_and(|s| d.updated_ms > s))
            .map(crate::library::format_doc)
            .collect();
        if shown.is_empty() {
            return None;
        }
        let head = if fresh { "## Group library" } else { "## Group library: changed since you last looked" };
        Some(format!("{head} (`quattro lib read NAME`)\n{}\n", shown.join("\n")))
    }

    /// A member looked at the library (its wake-up, or `quattro lib`): what its next wake-up lists
    /// as changed starts from `at_ms`.
    pub fn library_looked_at(&self, member_id: i64, at_ms: i64) {
        if let Err(e) = self.db().set_library_seen(member_id, at_ms) {
            eprintln!("quattro: marking the library seen: {e:#}");
        }
    }

    // ------------------------------------------------------------ members

    pub fn member(&self, group_id: i64, name: &str) -> Result<Member> {
        self.db().member_by_name(group_id, name)
    }

    // Who is on the team, and how each is set up, is the project's: a change made in its main chat
    // or in a thread holds in all of them. Conversation, state and work are each chat's own.

    /// Tells the chat a team change was made in, and the project's main chat.
    fn team_notice(&self, group_id: i64, notice: impl Fn() -> crate::coded::Notice) {
        self.system_message(group_id, notice());
        if let Some(main) = self.project_of(group_id) {
            self.system_message(main, notice());
        }
    }

    /// Names nobody on the team has or had, for a new member or a rename, and what speaks against
    /// `like` (`except`: the member being renamed).
    pub fn names(&self, group_id: i64, like: &str, except: Option<&str>) -> Result<crate::names::Names> {
        let main = self.main_of(group_id);
        let db = self.db();
        let team: Vec<String> =
            db.members(main)?.into_iter().map(|m| m.name).filter(|n| Some(n.as_str()) != except).collect();
        let former = db.former_members(main)?.into_iter().map(|f| f.member.name).collect();
        Ok(crate::names::names(like, team, former))
    }

    /// Adds a member. Only the lead (or the boss) may recruit. Without a name it gets a free one.
    pub fn recruit(&self, group_id: i64, by: &str, name: &str, mut cfg: MemberConfig) -> Result<Member> {
        self.require_lead_or_boss(group_id, by)?;
        let picked = if name.is_empty() { self.names(group_id, "", None)?.suggested.into_iter().next() } else { None };
        let name = picked.as_deref().unwrap_or(name);
        check_name(name)?;
        cfg.title = cfg.title.as_deref().map(member_title).transpose()?;
        check_figure(cfg.figure.as_deref())?;
        check_engine(cfg.engine.as_deref())?;
        let main = self.main_of(group_id);
        let places = {
            let db = self.db();
            if db.has_member(main, name)? {
                return Err(name_taken(name));
            }
            let m = db.create_member(main, name, false, &cfg)?;
            db.place_everywhere(m.id)?;
            db.places(m.id)?
        };
        for m in &places {
            self.emit_member(m);
        }
        let m = self.member(group_id, name)?;
        self.team_notice(group_id, || {
            crate::coded::Notice::member_joined(by, &m.name, &m.engine, m.model.as_deref(), &m.title, &m.role)
        });
        Ok(m)
    }

    pub fn dismiss(&self, group_id: i64, by: &str, name: &str) -> Result<()> {
        self.require_lead_or_boss(group_id, by)?;
        let m = self.member(group_id, name)?;
        let places = self.db().places(m.id)?;
        // (in a thread the lead is whoever answers for it)
        let main = self.main_of(group_id);
        if places.iter().any(|m| m.is_lead && m.group_id == main) {
            return Err(coded("lead_not_dismissable", json!({}), "the lead cannot be dismissed"));
        }
        self.hand_on_threads(&places, by)?;
        for m in &places {
            self.dismiss_from(m, by)?;
        }
        self.team_notice(group_id, || crate::coded::Notice::member_left(by, &m.name));
        Ok(())
    }

    /// Takes a member out of one chat (its row there): the project's main chat or a thread.
    fn dismiss_from(&self, m: &Member, by: &str) -> Result<()> {
        let group_id = m.group_id;
        // what it leaves behind goes to the lead (with how to undo it); its temp folder goes
        let left = self.open_leftovers(group_id, m);
        if !left.is_empty() {
            let lead = self.db().lead(group_id)?.name;
            self.notify(group_id, crate::coded::Notice::leftovers_on_dismiss(&m.name, &lead, &left), &[&lead]);
        }
        let _ = std::fs::remove_dir_all(crate::leftovers::temp_dir(&self.cfg.home, m.id));
        // a turn it is on ends without a word: not a failure, not its state (it may come back)
        if let Some(h) = self.running.lock().unwrap_or_else(|e| e.into_inner()).get(&m.id) {
            h.dismissed.store(true, std::sync::atomic::Ordering::SeqCst);
        }
        self.stop(m.id);
        forget_session(m);
        self.db().remove_member(m.id, by)?;
        // its wake-ups go with it
        self.db().delete_wakeups_of(m.id)?;
        self.emit(Event::MemberRemoved { group_id, name: m.name.clone() });
        Ok(())
    }

    /// The group's dismissed members, with whether each would come back remembering its work.
    pub fn former(&self, group_id: i64) -> Result<Vec<crate::model::FormerMember>> {
        let mut former = self.db().former_members(self.main_of(group_id))?;
        for f in &mut former {
            f.memory = crate::engine::has_conversation(&f.member);
        }
        Ok(former)
    }

    /// Brings a dismissed member back as it was: same id, role, setup and conversation (when its
    /// engine still has it; else it starts a fresh one, and the notice says so). Lead or boss.
    /// `id`: its row in the project's main chat (Self::former).
    pub async fn rejoin(&self, group_id: i64, by: &str, id: i64) -> Result<Member> {
        self.rejoin_with(group_id, by, id, |places| crate::engine::missing_conversations(&places)).await
    }

    async fn rejoin_with<F>(&self, group_id: i64, by: &str, id: i64, find_missing: F) -> Result<Member>
    where
        F: FnOnce(Vec<Member>) -> Vec<(i64, String)> + Send + 'static,
    {
        self.require_lead_or_boss(group_id, by)?;
        let main = self.main_of(group_id);
        let candidates = {
            let db = self.db();
            db.check_restore_member(main, id)?;
            db.person_rows(id)?
        };
        let missing = tokio::task::spawn_blocking(move || find_missing(candidates)).await?;
        let places = {
            let db = self.db();
            db.restore_member(main, id)?;
            db.place_everywhere(id)?;
            for (mid, expected) in &missing {
                db.clear_session_if(*mid, expected)?;
            }
            db.places(id)?
        };
        for m in &places {
            self.emit_member(m);
        }
        let m = places.into_iter().find(|m| m.group_id == group_id).context("the member is not in this project")?;
        let memory = m.session_id.is_some();
        self.team_notice(group_id, || crate::coded::Notice::member_rejoined(by, &m.name, memory));
        Ok(m)
    }

    /// Gives a member another name (lead or boss). Its conversation, cards and turns go on: they are
    /// its row's, and what is written under the old name is rewritten (Store::rename_member).
    #[cfg(test)]
    pub fn rename(&self, group_id: i64, by: &str, name: &str, to: &str) -> Result<Member> {
        self.edit_member(group_id, by, name, Some(to), MemberConfig::default())
    }

    #[cfg(test)]
    pub fn configure(&self, group_id: i64, name: &str, cfg: MemberConfig) -> Result<Member> {
        self.edit_member(group_id, BOSS, name, None, cfg)
    }

    /// Renames (when `to` is `Some`) and updates a member across main and every thread together.
    /// Every field is checked before anything is written or broadcast.
    pub fn edit_member(
        &self,
        group_id: i64,
        by: &str,
        name: &str,
        to: Option<&str>,
        mut cfg: MemberConfig,
    ) -> Result<Member> {
        if to.is_some() {
            self.require_lead_or_boss(group_id, by)?;
        }
        cfg.title = cfg.title.as_deref().map(member_title).transpose()?;
        check_figure(cfg.figure.as_deref())?;
        if cfg.engine.is_some() {
            check_engine(cfg.engine.as_deref())?;
        }
        let main = self.main_of(group_id);
        let (old_name, renamed_to, places) = {
            let db = self.db();
            let m = db.member_by_name(group_id, name)?;
            let new_name = to.filter(|n| *n != m.name);
            let existing = db.places(m.id)?;
            if let Some(new_name) = new_name {
                // (every member's rules say to bring things to @lead)
                if existing.iter().any(|p| p.is_lead && p.group_id == main) {
                    return Err(coded(
                        "lead_not_renamable",
                        json!({}),
                        "the lead keeps its name; give it a title instead",
                    ));
                }
                check_name(new_name)?;
                if db.has_member(main, new_name)? {
                    return Err(name_taken(new_name));
                }
            }
            let person = db.member_by_name(main, &m.name)?.id;
            (m.name, new_name.map(str::to_string), db.edit_member(person, new_name, &cfg)?)
        };
        for p in &places {
            if let Some(new_name) = &renamed_to {
                self.emit(Event::MemberRenamed { group_id: p.group_id, from: old_name.clone(), to: new_name.clone() });
            }
            self.emit_member(p);
        }
        if let Some(new_name) = &renamed_to {
            self.team_notice(group_id, || crate::coded::Notice::member_renamed(by, &old_name, new_name));
        }
        places.into_iter().find(|p| p.group_id == group_id).context("the member is not in this project")
    }

    /// Forgets the member's conversation; its next turn starts fresh.
    pub fn reset_session(&self, group_id: i64, name: &str) -> Result<Member> {
        let m = self.member(group_id, name)?;
        let (home, old) = (self.cfg.home.clone(), m.clone());
        tokio::spawn(async move { crate::engine::replace(&home, &old).await });
        self.db().set_session(m.id, None)?;
        let m = self.db().member(m.id)?;
        self.emit_member(&m);
        Ok(m)
    }

    /// Lets a failed or stopped member run its pending messages again.
    pub fn retry(&self, group_id: i64, name: &str) -> Result<Member> {
        let m = self.member(group_id, name)?;
        if m.status == "working" {
            return Ok(m);
        }
        let m = self.db().set_status(m.id, "idle", "")?;
        self.waiting_changed(group_id);
        self.emit_member(&m);
        self.wake.notify_one();
        Ok(m)
    }

    /// Has a member's engine reload its setup (new MCP servers, skills), keeping its conversation:
    /// it happens when the member's next turn starts (a running one is not cut short).
    /// - a member for itself (`name` empty or its own): once its turn ends it is woken to go on;
    /// - the lead (or the boss) for anyone: no wake, the member's next turn reloads.
    ///
    /// Returns the member.
    pub fn reload(&self, group_id: i64, by: &str, name: Option<&str>) -> Result<Member> {
        let name = name.filter(|n| !n.is_empty() && *n != by);
        let m = match name {
            None => self.member(group_id, by).map_err(|_| anyhow::anyhow!("name the member to reload"))?,
            Some(n) => {
                let lead = self.db().lead(group_id)?;
                if by != BOSS && by != lead.name {
                    bail!("only the lead reloads other members; reload yourself with `quattro reload`");
                }
                self.member(group_id, n)?
            }
        };
        let own = name.is_none();
        self.db().request_reload(m.id, own)?;
        // asked outside a turn of its own: woken now
        let running = self.running.lock().unwrap_or_else(|e| e.into_inner()).contains_key(&m.id);
        if own && !running && self.db().take_reload_wake(m.id)? {
            self.notify(group_id, crate::coded::Notice::reloaded(&m.name), &[&m.name]);
        }
        Ok(m)
    }

    /// Asks a running turn to stop; no-op when the member is not running.
    pub fn stop(&self, member_id: i64) -> bool {
        let running = self.running.lock().unwrap_or_else(|e| e.into_inner());
        match running.get(&member_id) {
            Some(h) => {
                h.stop.notify_one();
                true
            }
            None => false,
        }
    }

    pub(crate) fn require_lead_or_boss(&self, group_id: i64, by: &str) -> Result<()> {
        if by == BOSS {
            return Ok(());
        }
        let lead = self.db().lead(group_id)?;
        if lead.name != by {
            bail!("only the lead can change who is on the team; ask @{}", lead.name);
        }
        Ok(())
    }

    // ------------------------------------------------------------ leftovers

    /// What the group's members (or one of them) left behind: processes still running on this
    /// computer (a scan: tens to hundreds of milliseconds), registered items, temp files.
    pub fn leftovers(&self, group_id: i64, member: Option<&str>) -> Result<Vec<crate::leftovers::Leftovers>> {
        use crate::leftovers::{Leftovers, found, processes, temp, temp_dir};
        let now = chrono::Utc::now().timestamp().max(0) as u64;
        let procs = processes(&self.cfg.home);
        let mut by_member = self.by_current_name(group_id, found(&procs, group_id, now));
        let (rows, members) = {
            let db = self.db();
            (db.leftover_rows(group_id, member)?, db.members(group_id)?)
        };
        let mut out: Vec<Leftovers> = vec![];
        let entry = |out: &mut Vec<Leftovers>, name: &str| -> usize {
            match out.iter().position(|l| l.member == name) {
                Some(i) => i,
                None => {
                    out.push(Leftovers { member: name.to_string(), ..Default::default() });
                    out.len() - 1
                }
            }
        };
        for r in rows {
            let i = entry(&mut out, &r.item.member);
            match r.process {
                // a kept process: its mark goes onto the running one (a mark outlives it by nothing)
                Some((pid, started)) => {
                    let alive = by_member
                        .get_mut(&r.item.member)
                        .and_then(|list| list.iter_mut().find(|f| f.pid == pid && f.start == started));
                    match alive {
                        Some(f) => f.keep = r.item.keep.clone(),
                        None => {
                            let _ = self.db().clear_leftover(group_id, r.item.id);
                        }
                    }
                }
                None => out[i].items.push(r.item),
            }
        }
        for (name, list) in by_member.drain() {
            if member.is_none_or(|m| m == name) {
                let i = entry(&mut out, &name);
                out[i].processes = list;
            }
        }
        for m in members.iter().filter(|m| member.is_none_or(|x| x == m.name)) {
            if let Some(t) = temp(&temp_dir(&self.cfg.home, m.id)) {
                let i = entry(&mut out, &m.name);
                out[i].temp = Some(t);
            }
        }
        out.retain(|l| !l.processes.is_empty() || !l.items.is_empty() || l.temp.is_some());
        out.sort_by(|a, b| a.member.cmp(&b.member));
        Ok(out)
    }

    /// What a member left that is not kept, without what its running turn has in flight.
    fn open_leftovers(&self, group_id: i64, member: &Member) -> Vec<String> {
        let busy_since = {
            let running = self.running.lock().unwrap_or_else(|e| e.into_inner());
            running.get(&member.id).map(|h| h.run_id)
        }
        .and_then(|run| self.db().run(run).ok())
        .and_then(|r| chrono::DateTime::parse_from_rfc3339(&r.started_at).ok())
        .map(|t| t.timestamp().max(0) as u64);
        match self.leftovers(group_id, Some(&member.name)) {
            Ok(list) => list
                .into_iter()
                .flat_map(|mut l| {
                    l.processes.retain(|p| busy_since.is_none_or(|t| p.start < t));
                    l.open()
                })
                .collect(),
            Err(e) => {
                eprintln!("quattro: looking for leftovers: {e:#}");
                vec![]
            }
        }
    }

    /// Processes by the member's name now: they carry the one it had when its turn began.
    pub fn by_current_name(
        &self,
        group_id: i64,
        found: HashMap<String, Vec<crate::leftovers::Found>>,
    ) -> HashMap<String, Vec<crate::leftovers::Found>> {
        let db = self.db();
        let mut out: HashMap<String, Vec<_>> = HashMap::new();
        for (name, list) in found {
            let name = db.member_by_name(group_id, &name).map_or(name, |m| m.name);
            out.entry(name).or_default().extend(list);
        }
        out
    }

    /// Registers something a member left where the daemon cannot see it.
    pub fn add_leftover(
        &self,
        group_id: i64,
        by: &str,
        what: &str,
        place: &str,
        undo: &str,
        card: Option<i64>,
    ) -> Result<crate::leftovers::Item> {
        if by != BOSS {
            self.member(group_id, by)?;
        }
        if what.trim().is_empty() {
            bail!("say what it is");
        }
        let id = self.db().add_leftover(group_id, by, what.trim(), place.trim(), undo.trim(), card)?;
        let row = self.db().leftover_rows(group_id, Some(by))?.into_iter().find(|r| r.item.id == id);
        Ok(row.context("the leftover just registered is gone")?.item)
    }

    /// `keep` (with why), `clear` or `stop` a leftover: `ID` (registered) or `pPID` (a process).
    pub fn leftover_action(&self, group_id: i64, by: &str, id: &str, action: &str, why: &str) -> Result<String> {
        if by != BOSS {
            self.member(group_id, by)?;
        }
        let pid = id
            .strip_prefix('p')
            .map(|p| p.parse::<u32>())
            .transpose()
            .map_err(|_| anyhow!("{id:?}: a process is p<PID>"))?;
        let found = |pid: u32| -> Result<crate::leftovers::Found> {
            self.leftovers(group_id, None)?.into_iter().flat_map(|l| l.processes).find(|f| f.pid == pid).ok_or_else(
                || anyhow!("no process {pid} left by this project's members (`quattro leftover` lists them)"),
            )
        };
        match (action, pid) {
            ("keep", _) if why.trim().is_empty() => bail!("say why it stays (`keep ID \"needed for #card-N\"`)"),
            ("keep", Some(pid)) => {
                let f = found(pid)?;
                self.db().keep_process(group_id, &f.member, f.pid, f.start, &f.name, why.trim())?;
                Ok(format!("kept {}: {}", crate::leftovers::describe_proc(&f), why.trim()))
            }
            ("keep", None) => {
                self.db().keep_leftover(group_id, item_id(id)?, why.trim())?;
                Ok(format!("kept {id}: {}", why.trim()))
            }
            ("clear", None) => {
                self.db().clear_leftover(group_id, item_id(id)?)?;
                Ok(format!("cleared {id}"))
            }
            ("clear", Some(_)) => bail!("a running process is not cleared: `stop` it, or `keep` it with a reason"),
            ("stop", Some(pid)) => {
                let f = found(pid)?;
                let n = crate::leftovers::stop(&self.cfg.home, group_id, f.pid)?;
                Ok(format!("stopped {} ({n} processes with what it started)", crate::leftovers::describe_proc(&f)))
            }
            ("stop", None) => bail!("only a process is stopped (p<PID>); a registered item is `clear`ed once removed"),
            (other, _) => bail!("unknown action {other:?} (keep, clear, stop)"),
        }
    }

    /// After a card is done: its assignee is told what it still has (in the background: a scan).
    fn check_leftovers_on_done(self: &Arc<Self>, group_id: i64, card: i64, member: Member) {
        let app = self.clone();
        tokio::task::spawn_blocking(move || {
            let items = app.open_leftovers(group_id, &member);
            if !items.is_empty() {
                let notice = crate::coded::Notice::leftovers_on_done(card, &member.name, &items);
                app.notify(group_id, notice, &[&member.name]);
            }
        });
    }

    // ------------------------------------------------------------ cards

    #[allow(clippy::too_many_arguments)]
    pub fn create_card(
        &self,
        group_id: i64,
        by: &str,
        title: &str,
        body: &str,
        assignee: Option<&str>,
        parent: Option<i64>,
        after: &[i64],
    ) -> Result<Card> {
        if title.trim().is_empty() {
            bail!("the card needs a title");
        }
        let assignee = assignee.filter(|a| !a.is_empty());
        let mut handoff = None;
        let card = self.change_cards(group_id, by, |db| {
            let (card, message) = db.create_card(group_id, title.trim(), body, assignee, by, parent, after)?;
            handoff = message;
            Ok(card)
        })?;
        if let Some(handoff) = handoff {
            self.emit(Event::Message { group_id, message: handoff.message });
            if let Some(member) = handoff.revived {
                self.emit_member(&member);
            }
            if let Some(id) = handoff.recipient {
                self.deliver_live(group_id, &[id]);
                self.wake.notify_one();
            }
        }
        Ok(card)
    }

    /// Changes a card as `by` asks. The lead and the boss (or `quattro merge`, as one of them) close
    /// any card, its assignee one with nothing to merge. A card given to someone else wakes them,
    /// and tells them what it still waits on; a closed card opened again wakes its assignee.
    pub fn update_card(&self, group_id: i64, by: &str, id: i64, mut patch: CardPatch) -> Result<Card> {
        if let Some(a) = patch.assignee.as_mut().filter(|a| !a.is_empty()) {
            *a = self.member(group_id, a)?.name;
        }
        let lead = self.db().lead(group_id)?.name;
        if patch.dropped.is_some() {
            self.require_planner(group_id, by)?;
        }
        let before = self.db().card(group_id, id)?;
        let member_closing = patch.status.as_deref() == Some("done") && by != BOSS && by != lead;
        let check_owner = |card: &Card| -> Result<()> {
            if card.assignee.as_deref() != Some(by) {
                return Err(coded(
                    "card_done_lead_only",
                    json!({ "card": id, "lead": lead }),
                    format!("#card-{id} is not yours: its assignee or @{lead} closes it"),
                ));
            }
            Ok(())
        };
        if member_closing && before.status != "done" {
            check_owner(&before)?;
            let cwd = self.db().group(group_id)?.cwd;
            if let Some(branch) = crate::facts::unmerged(std::path::Path::new(&cwd), id)? {
                return Err(coded(
                    "card_done_unmerged",
                    json!({ "card": id, "branch": branch, "lead": lead }),
                    format!(
                        "#card-{id} has work on {branch} that is not merged, and merging closes it: hand it back to \
                         @{lead} (what you did, how you checked it), who runs quattro merge {id}"
                    ),
                ));
            }
        }
        let (before, card) = self.change_cards(group_id, by, |db| {
            let current = db.card(group_id, id)?;
            if member_closing && current.status != "done" {
                check_owner(&current)?;
                if before.status == "done" {
                    bail!("#card-{id} was reopened; try closing it again");
                }
            }
            Ok((current, db.update_card(group_id, id, &patch)?))
        })?;
        // given to someone else: they are told, and what it still waits on
        if let Some(to) = card.assignee.as_deref()
            && patch.assignee.is_some()
            && before.assignee.as_deref() != Some(to)
            && to != by
            && card.status != "done"
        {
            let unfinished = crate::prompts::not_finished(&card, &self.db().cards(group_id)?);
            let mut notice = crate::coded::Notice::card_assigned_early(card.id, &card.title, to, unfinished);
            if !patch.facts.is_empty() {
                notice.params["facts"] = json!(patch.facts);
            }
            self.notify(group_id, notice, &[to]);
        } else if let Some(to) = card.assignee.as_deref()
            && before.status == "done"
            && card.status != "done"
            && to != by
        {
            self.notify(group_id, crate::coded::Notice::card_reopened(card.id, &card.title, to, by), &[to]);
        }
        if by != lead
            && before.assignee.as_deref() == Some(by)
            && card.assignee.as_deref() == Some(lead.as_str())
            && card.status != "done"
        {
            self.emit(Event::HandedBack { group_id, card: card.id, member: by.into() });
        }
        // started while its assignee works: that turn works on it (its tokens count for the card)
        if patch.status.as_deref() == Some("doing")
            && card.children.is_empty()
            && let Some(owner) = card.assignee.as_deref()
        {
            let member = self.member(group_id, owner)?;
            let run = self.running.lock().unwrap_or_else(|e| e.into_inner()).get(&member.id).map(|h| h.run_id);
            if let Some(run) = run.filter(|r| *r > 0) {
                self.db().set_run_card(run, Some(card.id))?;
            }
        }
        Ok(card)
    }

    /// Ticks checkpoints of a card (crate::work::tick). Wakes nobody.
    pub fn tick(&self, group_id: i64, by: &str, card: Option<i64>, tick: &crate::outcome::Tick) -> Result<Card> {
        self.change_cards(group_id, by, |db| crate::work::tick(db, group_id, by, card, tick))
    }

    /// Changes cards, then tells the app about every card that changed with it (a parent follows
    /// its subtasks; cards waiting on one that is done are free), and wakes whom it concerns:
    /// - a card done that was the last one another waited on: that card's assignee may start (no
    ///   assignee: the lead is told). One who has begun is woken only when nothing else goes on;
    /// - a parent done because its last subtask is: the lead checks the result;
    /// - a card dropped that its assignee had begun: they stop.
    pub(crate) fn change_cards<T>(
        &self,
        group_id: i64,
        by: &str,
        change: impl FnOnce(&Store) -> Result<T>,
    ) -> Result<T> {
        let (before, changed, after, lead) = {
            let db = self.db();
            let before = db.cards(group_id)?;
            let changed = change(&db)?;
            (before, changed, db.cards(group_id)?, db.lead(group_id)?.name)
        };
        let old = |id: i64| before.iter().find(|c| c.id == id);
        for c in &after {
            if old(c.id).is_none_or(|o| serde_json::to_value(o).ok() != serde_json::to_value(c).ok()) {
                self.emit(Event::Card { group_id, card: c.clone() });
            }
        }
        let finished: Vec<&Card> =
            after.iter().filter(|c| c.status == "done" && old(c.id).is_some_and(|o| o.status != "done")).collect();
        // what the assignee still has running or registered (a card's own work, not its subtasks')
        if let (Some(app), Ok(_)) = (self.me.upgrade(), tokio::runtime::Handle::try_current()) {
            for done in finished.iter().filter(|c| c.children.is_empty()) {
                let member = done.assignee.as_deref().and_then(|a| self.member(group_id, a).ok());
                if let Some(m) = member {
                    app.check_leftovers_on_done(group_id, done.id, m);
                }
            }
        }
        for done in &finished {
            let begun = old(done.id).is_some_and(|o| o.status == "doing");
            if let Some(reason) = &done.dropped {
                if let Some(who) = done.assignee.as_deref().filter(|w| begun && done.children.is_empty() && *w != by) {
                    let notice = crate::coded::Notice::card_dropped(done.id, &done.title, who, by, reason);
                    self.notify(group_id, notice, &[who]);
                }
            } else if !done.children.is_empty() {
                self.notify(group_id, crate::coded::Notice::card_children_done(done.id, &done.title, &lead), &[&lead]);
            }
        }
        // a card freed by several finishing at once is announced once, naming the first of them
        let mut freed = std::collections::HashSet::new();
        for done in &finished {
            for c in after.iter().filter(|c| done.unblocks.contains(&c.id)) {
                let was_waiting = old(c.id).is_some_and(|o| !o.waiting_on.is_empty());
                if c.status == "done" || !c.waiting_on.is_empty() || !was_waiting || !freed.insert(c.id) {
                    continue;
                }
                let who = c.assignee.as_deref();
                if let Some(who) = who.filter(|_| c.status == "doing") {
                    // At work, or handed in: news. (A turn that ends with the card still open is
                    // reminded of it: Store::remind_ready.)
                    let busy = c.open.is_some()
                        || self
                            .member(group_id, who)
                            .is_ok_and(|m| self.running.lock().unwrap_or_else(|e| e.into_inner()).contains_key(&m.id));
                    let notice = crate::coded::Notice::card_free(done, c.id, &c.title, who);
                    self.notify(group_id, notice, if busy { &[] } else { std::slice::from_ref(&who) });
                    continue;
                }
                let notice = crate::coded::Notice::card_ready(done, c.id, &c.title, who);
                self.notify(group_id, notice, &[who.unwrap_or(&lead)]);
            }
        }
        self.waiting_changed(group_id);
        Ok(changed)
    }
}

/// A registered leftover's id (`3` or `#3`).
fn item_id(id: &str) -> Result<i64> {
    id.trim_start_matches('#')
        .parse()
        .map_err(|_| anyhow!("{id:?} is not a leftover id (a number, or p<PID> for a process)"))
}

fn check_name(name: &str) -> Result<()> {
    if valid_name(name) {
        return Ok(());
    }
    Err(coded(
        "member_name_invalid",
        json!({ "name": name }),
        format!("invalid name {name:?}: lowercase letters, digits, '-' or '_', starting with a letter"),
    ))
}

fn name_taken(name: &str) -> anyhow::Error {
    coded("member_name_taken", json!({ "name": name }), format!("there already is a member named {name}"))
}

/// A job title is a word or two beside the name; what the member does in detail is its role.
fn member_title(title: &str) -> Result<String> {
    let title = title.split_whitespace().collect::<Vec<_>>().join(" ");
    if title.chars().count() > MAX_TITLE {
        return Err(coded(
            "member_title_long",
            json!({ "max": MAX_TITLE }),
            format!("a title is one or two words, {MAX_TITLE} characters at most; the rest goes into the role"),
        ));
    }
    Ok(title)
}

/// The longest job title, in characters.
const MAX_TITLE: usize = 24;

fn check_figure(figure: Option<&str>) -> Result<()> {
    match figure {
        Some(f) if !crate::store::figures::known(f) => {
            Err(coded("figure_unknown", json!({ "figure": f }), format!("there is no figure {f:?}")))
        }
        _ => Ok(()),
    }
}

fn check_engine(engine: Option<&str>) -> Result<()> {
    match engine {
        Some(e) if crate::engine::Engine::parse(e).is_some() => Ok(()),
        Some(e) => Err(coded(
            "engine_unknown",
            json!({ "engine": e }),
            format!("unknown engine {e:?} (use {})", crate::engine::Engine::choices()),
        )),
        None => Err(coded(
            "engine_required",
            json!({}),
            format!("an engine is required ({})", crate::engine::Engine::choices()),
        )),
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

/// The "last seen" boundary for a library snapshot: the newest document included in `docs`, capped
/// at `before` (recorded before indexing began) so edits made during or after the walk are not
/// swallowed.
pub(crate) fn library_cursor(docs: &[crate::library::Doc], before: i64) -> i64 {
    docs.iter().map(|d| d.updated_ms).max().unwrap_or(0).min(before)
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
            |text: &str, files: &[&str]| first_words(text, &files.iter().map(|f| f.to_string()).collect::<Vec<_>>());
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

    /// #card-820: only the lead or the boss closes a card; a card given to someone wakes them.
    #[test]
    fn only_the_lead_closes_a_card_and_a_new_assignee_is_told() {
        let home = std::env::temp_dir().join(format!("quattro-card-guard-{}", std::process::id()));
        let cfg = Config { home: home.clone(), port: 0, max_running: 1, bin: PathBuf::new(), token: String::new() };
        let app = App::new(cfg, Store::memory());
        let (g, kai, mira) = {
            let db = app.db();
            let g = db.create_group("demo", ".").unwrap();
            let agy = MemberConfig { engine: Some("agy".into()), ..Default::default() };
            db.create_member(g.id, "lead", true, &agy).unwrap();
            let kai = db.create_member(g.id, "kai", false, &agy).unwrap();
            let mira = db.create_member(g.id, "mira", false, &agy).unwrap();
            (g, kai, mira)
        };
        let card = |title: &str, after: &[i64]| app.create_card(g.id, "lead", title, "", None, None, after).unwrap();
        let status = |s: &str| CardPatch { status: Some(s.into()), ..Default::default() };
        let assign = |to: &str| CardPatch { assignee: Some(to.into()), ..Default::default() };
        let told = |m: &Member| {
            app.db()
                .pending(m.id)
                .unwrap()
                .iter()
                .filter(|x| x.meta.as_ref().is_some_and(|v| v["code"] == "card_assigned"))
                .count()
        };

        // done: of a card that is not theirs a member is refused; the lead and the boss may
        let a = card("a", &[]);
        app.update_card(g.id, "kai", a.id, status("doing")).unwrap();
        let refused = app.update_card(g.id, "kai", a.id, status("done")).unwrap_err();
        assert!(format!("{refused:#}").contains("is not yours"), "{refused:#}");
        assert_eq!(app.db().card(g.id, a.id).unwrap().status, "doing");
        app.update_card(g.id, "lead", a.id, status("done")).unwrap();
        let b = card("b", &[]);
        app.update_card(g.id, BOSS, b.id, status("done")).unwrap();
        // a parent still follows its subtasks
        let parent = card("parent", &[]);
        let child = app.create_card(g.id, "lead", "child", "", None, Some(parent.id), &[]).unwrap();
        app.update_card(g.id, "lead", child.id, status("done")).unwrap();
        assert_eq!(app.db().card(g.id, parent.id).unwrap().status, "done");

        // reassigned: the new assignee is woken, once
        let c = card("c", &[]);
        app.update_card(g.id, "lead", c.id, assign("kai")).unwrap();
        assert_eq!(told(&kai), 1);
        app.update_card(g.id, "lead", c.id, assign("kai")).unwrap();
        assert_eq!(told(&kai), 1, "the same assignee again");
        app.update_card(g.id, "lead", c.id, assign("")).unwrap();
        assert_eq!(told(&kai), 1, "unassigned");
        // handed back: only when the owner itself gives it to the lead
        let mut events = app.events.subscribe();
        let mut handed = || {
            let mut out = vec![];
            while let Ok(e) = events.try_recv() {
                if let Event::HandedBack { card, member, .. } = e {
                    out.push((card, member));
                }
            }
            out
        };
        app.update_card(g.id, "lead", c.id, assign("kai")).unwrap();
        app.update_card(g.id, "mira", c.id, assign("lead")).unwrap();
        assert_eq!(handed(), [], "given by somebody else");
        app.update_card(g.id, "lead", c.id, assign("kai")).unwrap();
        app.update_card(g.id, "kai", c.id, assign("mira")).unwrap();
        assert_eq!(handed(), [], "passed on to another member");
        app.update_card(g.id, "lead", c.id, assign("kai")).unwrap();
        app.update_card(g.id, "kai", c.id, assign("lead")).unwrap();
        app.update_card(g.id, "kai", c.id, assign("lead")).unwrap();
        assert_eq!(handed(), [(c.id, "kai".to_string())], "once");
        app.update_card(g.id, "lead", c.id, assign("")).unwrap();
        let (told_kai, told_mira) = (told(&kai), told(&mira));
        // taken by oneself: nobody to wake
        app.update_card(g.id, "mira", c.id, assign("mira")).unwrap();
        assert_eq!(told(&mira), told_mira);
        // still waiting on another card: told at once, with what is not finished, and when it is free
        let first = card("first", &[]);
        let later = card("later", &[first.id]);
        app.update_card(g.id, "lead", later.id, assign("kai")).unwrap();
        assert_eq!(told(&kai), told_kai + 1);
        let last = app.db().pending(kai.id).unwrap().pop().unwrap();
        let read = crate::prompts::format_message(&last, true);
        assert!(read.contains(&format!("not finished yet: #card-{} [todo] first (unassigned)", first.id)), "{read}");
        app.update_card(g.id, "lead", first.id, status("done")).unwrap();
        let ready = app.db().pending(kai.id).unwrap();
        assert!(ready.iter().any(|x| x.meta.as_ref().is_some_and(|v| v["code"] == "card_ready")), "{ready:?}");
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn a_reopened_card_wakes_its_assignee() {
        let home = std::env::temp_dir().join(format!("quattro-card-reopen-{}", std::process::id()));
        let cfg = Config { home: home.clone(), port: 0, max_running: 1, bin: PathBuf::new(), token: String::new() };
        let app = App::new(cfg, Store::memory());
        let (g, kai, mira) = {
            let db = app.db();
            let g = db.create_group("demo", ".").unwrap();
            let agy = MemberConfig { engine: Some("agy".into()), ..Default::default() };
            db.create_member(g.id, "lead", true, &agy).unwrap();
            let kai = db.create_member(g.id, "kai", false, &agy).unwrap();
            let mira = db.create_member(g.id, "mira", false, &agy).unwrap();
            (g, kai, mira)
        };
        let c = app.create_card(g.id, "lead", "links", "", Some("kai"), None, &[]).unwrap();
        let change = |by: &str, status: &str, to: Option<&str>| {
            let patch = CardPatch { status: Some(status.into()), assignee: to.map(Into::into), ..Default::default() };
            app.update_card(g.id, by, c.id, patch).unwrap();
        };
        let told = |m: &Member, code: &str| {
            let pending = app.db().pending(m.id).unwrap();
            pending.into_iter().filter(|x| x.meta.as_ref().is_some_and(|v| v["code"] == code)).collect::<Vec<_>>()
        };

        change("lead", "doing", None);
        change("lead", "done", None);
        assert!(told(&kai, "card_reopened").is_empty(), "begun and closed: not reopened");
        change(BOSS, "doing", None);
        let woken = told(&kai, "card_reopened");
        assert_eq!(woken.len(), 1);
        assert!(woken[0].text.contains(&format!("boss reopened #card-{} (links)", c.id)), "{}", woken[0].text);
        change("lead", "todo", None);
        assert_eq!(told(&kai, "card_reopened").len(), 1, "it was open already");
        // by its assignee: they know
        change("lead", "done", None);
        change("kai", "doing", None);
        assert_eq!(told(&kai, "card_reopened").len(), 1);
        // reopened for someone else: that one is given it, once
        change("lead", "done", None);
        change("lead", "todo", Some("mira"));
        assert_eq!((told(&mira, "card_assigned").len(), told(&mira, "card_reopened").len()), (1, 0));
        assert_eq!(told(&kai, "card_reopened").len(), 1);
        let _ = std::fs::remove_dir_all(&home);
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

    fn member(name: &str, lead: bool) -> Member {
        Member {
            id: 0,
            group_id: 1,
            name: name.into(),
            title: String::new(),
            figure: String::new(),
            role: String::new(),
            engine: "claude".into(),
            model: None,
            effort: None,
            instructions: String::new(),
            is_lead: lead,
            session_id: None,
            status: "idle".into(),
            activity: String::new(),
            action: None,
            cursor: 0,
            created_at: String::new(),
            waiting: None,
            tokens_total: None,
            last_turn_at: None,
        }
    }

    fn names(v: Vec<&Member>) -> Vec<&str> {
        v.into_iter().map(|m| m.name.as_str()).collect()
    }

    fn handle(run_id: i64, input: Option<mpsc::UnboundedSender<crate::engine::Mail>>) -> RunHandle {
        RunHandle {
            stop: Arc::default(),
            run_id,
            group: 1,
            project: 1,
            begun: None,
            input,
            hooks: None,
            read_upto: Arc::default(),
            handoff: Arc::default(),
            pausing: Arc::default(),
            dismissed: Arc::default(),
        }
    }

    #[test]
    fn handing_over_leaves_turns_that_can_go_on_and_waits_for_the_rest() {
        let home = std::env::temp_dir().join(format!("quattro-handover-{}", std::process::id()));
        std::fs::create_dir_all(&home).unwrap();
        let cfg = Config { home: home.clone(), port: 0, max_running: 16, bin: PathBuf::new(), token: String::new() };
        let app = App::new(cfg, Store::memory());
        let (g, lead, kai) = {
            let db = app.db();
            let g = db.create_group("demo", &home.to_string_lossy()).unwrap();
            let claude = MemberConfig { engine: Some("claude".into()), ..Default::default() };
            let agy = MemberConfig { engine: Some("agy".into()), ..Default::default() };
            let lead = db.create_member(g.id, "lead", true, &claude).unwrap();
            let kai = db.create_member(g.id, "kai", false, &agy).unwrap();
            (g, lead, kai)
        };
        let lead_run = app.db().create_run(&lead, "").unwrap();
        let (tx, mut rx) = mpsc::unbounded_channel();
        app.running.lock().unwrap().insert(lead.id, handle(lead_run.id, Some(tx)));
        app.hand_over();

        // the engine has not reported how to follow the turn on yet
        assert!(!app.leave_for_successor().unwrap());
        let h = app.running.lock().unwrap().get(&lead.id).map(|h| h.handoff.clone()).unwrap();
        *h.lock().unwrap() = Some(json!({ "session": "s1", "offset": 42, "working": true }));

        // a message for the lead now waits for the next daemon instead of going to this turn
        app.post(g.id, BOSS, "@lead one more thing", &MessageExtra::default()).unwrap();
        assert!(rx.try_recv().is_err());
        assert_eq!(app.db().pending(lead.id).unwrap().len(), 1);

        // one whose engine has not said how is waited for
        let kai_run = app.db().create_run(&kai, "").unwrap();
        app.running.lock().unwrap().insert(kai.id, handle(kai_run.id, None));
        assert!(!app.leave_for_successor().unwrap());
        *app.running.lock().unwrap()[&kai.id].handoff.lock().unwrap() = Some(json!({}));
        assert!(app.leave_for_successor().unwrap());
        let left = app.db().take_handoffs().unwrap();
        assert_eq!(left.len(), 2);
        assert_eq!(left[0].1["engine"]["offset"], 42);
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn reloads_a_member_asks_for_itself_or_the_lead_asks_for() {
        let home = std::env::temp_dir().join(format!("quattro-reload-{}", std::process::id()));
        std::fs::create_dir_all(&home).unwrap();
        let cfg = Config { home: home.clone(), port: 0, max_running: 16, bin: PathBuf::new(), token: String::new() };
        let app = App::new(cfg, Store::memory());
        let (g, kai, mira) = {
            let db = app.db();
            let g = db.create_group("demo", &home.to_string_lossy()).unwrap();
            let claude = MemberConfig { engine: Some("claude".into()), ..Default::default() };
            db.create_member(g.id, "lead", true, &claude).unwrap();
            let kai = db.create_member(g.id, "kai", false, &claude).unwrap();
            let mira = db.create_member(g.id, "mira", false, &claude).unwrap();
            (g, kai, mira)
        };
        // a member reloads only itself
        assert!(app.reload(g.id, "kai", Some("mira")).is_err());
        // the lead reloads another: its next turn reloads, nobody is woken
        assert_eq!(app.reload(g.id, "lead", Some("mira")).unwrap().name, "mira");
        assert!(app.db().pending(mira.id).unwrap().is_empty());
        assert!(app.db().take_reload(mira.id).unwrap());
        // a member for itself, outside a turn: woken now for a turn that reloads
        app.reload(g.id, "kai", None).unwrap();
        let woken = app.db().pending(kai.id).unwrap();
        assert_eq!(woken.len(), 1);
        assert_eq!(woken[0].meta.as_ref().unwrap()["code"], "reloaded");
        assert!(app.db().take_reload(kai.id).unwrap());
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn routing() {
        let team = vec![member("lead", true), member("fe", false), member("be", false)];
        let s = |v: &[&str]| v.iter().map(|x| x.to_string()).collect::<Vec<_>>();
        assert_eq!(names(route(BOSS, &[], &team)), ["lead"]);
        assert_eq!(names(route(BOSS, &s(&["fe"]), &team)), ["fe"]);
        assert_eq!(names(route("fe", &[], &team)), Vec::<&str>::new());
        assert_eq!(names(route("fe", &s(&["boss"]), &team)), Vec::<&str>::new());
        assert_eq!(names(route("fe", &s(&["all"]), &team)), ["lead", "be"]);
        assert_eq!(names(route("fe", &s(&["fe", "be"]), &team)), ["be"]);
    }

    /// A group with a lead (claude) and kai, on a fresh app.
    fn team_app(tag: &str) -> (Arc<App>, Group, PathBuf) {
        let home = std::env::temp_dir().join(format!("quattro-{tag}-{}", std::process::id()));
        std::fs::create_dir_all(&home).unwrap();
        let cfg = Config { home: home.clone(), port: 0, max_running: 16, bin: PathBuf::new(), token: String::new() };
        let app = App::new(cfg, Store::memory());
        let g = {
            let db = app.db();
            let g = db.create_group("demo", &home.to_string_lossy()).unwrap();
            let claude = MemberConfig { engine: Some("claude".into()), ..Default::default() };
            db.create_member(g.id, "lead", true, &claude).unwrap();
            db.create_member(g.id, "kai", false, &claude).unwrap();
            g
        };
        (app, g, home)
    }

    /// The system notices routed to a member (what wakes it), by code.
    fn woken_by(app: &App, g: &Group, name: &str) -> Vec<String> {
        let m = app.member(g.id, name).unwrap();
        let pending = app.db().pending(m.id).unwrap();
        pending.iter().filter_map(|x| x.meta.as_ref()?.get("code")?.as_str().map(String::from)).collect()
    }

    fn set_status(app: &App, g: &Group, id: i64, status: &str) {
        app.update_card(g.id, BOSS, id, CardPatch { status: Some(status.into()), ..Default::default() }).unwrap();
    }

    #[test]
    fn the_last_dependency_done_wakes_the_next_owner_once() {
        let (app, g, home) = team_app("deps");
        let a1 = app.create_card(g.id, "lead", "a1", "", None, None, &[]).unwrap();
        let a2 = app.create_card(g.id, "lead", "a2", "", None, None, &[]).unwrap();
        let b = app.create_card(g.id, "lead", "b", "", Some("kai"), None, &[a1.id, a2.id]).unwrap();
        let c = app.create_card(g.id, "lead", "c", "", None, None, &[a2.id]).unwrap();
        let mut events = app.subscribe();

        set_status(&app, &g, a1.id, "done");
        assert_eq!(woken_by(&app, &g, "kai"), ["card_assigned"], "b still waits on a2");
        set_status(&app, &g, a2.id, "done");
        assert_eq!(woken_by(&app, &g, "kai"), ["card_assigned", "card_ready"]);
        // c has no assignee: the lead is told
        assert_eq!(woken_by(&app, &g, "lead"), ["card_ready"]);
        // the waiting cards were sent to the app as they changed
        let mut sent = vec![];
        while let Ok(e) = events.try_recv() {
            if let Event::Card { card, .. } = e {
                sent.push(card.id);
            }
        }
        assert!(sent.contains(&b.id) && sent.contains(&c.id));
        // nothing more for later changes that free nothing
        set_status(&app, &g, a2.id, "done");
        app.update_card(g.id, BOSS, b.id, CardPatch { title: Some("b2".into()), ..Default::default() }).unwrap();
        set_status(&app, &g, b.id, "doing");
        set_status(&app, &g, b.id, "done");
        assert_eq!(woken_by(&app, &g, "kai").len(), 2);
        let _ = std::fs::remove_dir_all(home);
    }

    /// Who began before the last was done is woken by it only when nothing else would go on.
    #[test]
    fn who_has_begun_hears_it_as_news() {
        let (app, g, home) = team_app("begun");
        let kai = app.member(g.id, "kai").unwrap();
        let begun = |title: &str| {
            let first = app.create_card(g.id, "lead", "first", "", None, None, &[]).unwrap();
            let next = app.create_card(g.id, "lead", title, "", Some("kai"), None, &[first.id]).unwrap();
            set_status(&app, &g, next.id, "doing");
            (first.id, next.id)
        };
        let (first, _) = begun("resting");
        set_status(&app, &g, first, "done");
        assert_eq!(woken_by(&app, &g, "kai"), ["card_assigned", "card_free"], "nobody else would go on");

        let (first, next) = begun("handed in");
        let open = crate::model::CardOpen {
            kind: crate::model::SaidKind::Finished,
            by: "kai".into(),
            message: 1,
            text: String::new(),
            at: crate::model::now(),
        };
        app.db().set_card_open(g.id, next, Some(&open)).unwrap();
        let before = app.db().pending(kai.id).unwrap().len();
        set_status(&app, &g, first, "done");
        assert_eq!(app.db().pending(kai.id).unwrap().len(), before);
        let last = app.db().messages(g.id, 0, None, 1).unwrap().pop().unwrap();
        assert_eq!(last.meta.unwrap()["code"], "card_free", "said in the chat");
        let _ = std::fs::remove_dir_all(home);
    }

    #[test]
    fn a_parent_done_tells_the_lead_and_frees_what_waits_on_it() {
        let (app, g, home) = team_app("parent");
        let p = app.create_card(g.id, "lead", "goal", "", None, None, &[]).unwrap();
        let k1 = app.create_card(g.id, "lead", "k1", "", Some("kai"), Some(p.id), &[]).unwrap();
        let k2 = app.create_card(g.id, "lead", "k2", "", Some("kai"), Some(p.id), &[k1.id]).unwrap();
        let next = app.create_card(g.id, "lead", "next", "", Some("kai"), None, &[p.id]).unwrap();
        set_status(&app, &g, k1.id, "done");
        assert_eq!(
            woken_by(&app, &g, "kai"),
            ["card_assigned", "card_assigned", "card_assigned", "card_ready"],
            "k2 can start"
        );
        assert!(woken_by(&app, &g, "lead").is_empty());
        set_status(&app, &g, k2.id, "done");
        assert_eq!(app.db().card(g.id, p.id).unwrap().status, "done");
        assert_eq!(woken_by(&app, &g, "lead"), ["card_children_done"]);
        assert_eq!(woken_by(&app, &g, "kai")[3..], ["card_ready", "card_ready"], "then `next`");
        assert!(app.db().card(g.id, next.id).unwrap().waiting_on.is_empty());
        let _ = std::fs::remove_dir_all(home);
    }

    #[test]
    fn ready_assignments_post_the_allocated_id_and_only_wake_the_owner() {
        let (app, g, home) = team_app("assign");
        let kai = app.member(g.id, "kai").unwrap();
        app.db().set_status(kai.id, "stopped", "").unwrap();
        let prerequisite = app.create_card(g.id, "lead", "prep", "", None, None, &[]).unwrap();
        set_status(&app, &g, prerequisite.id, "done");
        let card =
            app.create_card(g.id, "lead", "review @lead @all", "", Some("kai"), None, &[prerequisite.id]).unwrap();
        let pending = app.db().pending(kai.id).unwrap();
        assert_eq!(pending.len(), 1);
        assert_eq!(pending[0].text, format!("@kai #card-{} review @lead @all", card.id));
        assert_eq!(pending[0].mentions, ["kai"]);
        assert_eq!(app.member(g.id, "kai").unwrap().status, "idle");
        assert!(woken_by(&app, &g, "lead").is_empty());
        let own = app.create_card(g.id, "kai", "my follow-up", "", Some("kai"), None, &[]).unwrap();
        assert_eq!(app.db().pending(kai.id).unwrap().len(), 1);
        let last = app.db().max_message_id(g.id).unwrap();
        assert_eq!(app.db().message(g.id, last).unwrap().text, format!("@kai #card-{} my follow-up", own.id));
        assert!(app.create_card(g.id, "lead", "invalid", "", Some("nobody"), None, &[]).is_err());
        assert_eq!(app.db().max_message_id(g.id).unwrap(), last);
        let _ = std::fs::remove_dir_all(home);
    }

    #[tokio::test]
    async fn bringing_back_says_whether_the_member_remembers() {
        let home = std::env::temp_dir().join(format!("quattro-rejoin-{}", std::process::id()));
        std::fs::create_dir_all(&home).unwrap();
        let cfg = Config { home: home.clone(), port: 0, max_running: 16, bin: PathBuf::new(), token: String::new() };
        let app = App::new(cfg, Store::memory());
        let g = app.create_group("demo", &home.to_string_lossy(), MemberConfig::default()).unwrap();
        let codex = MemberConfig { engine: Some("codex".into()), role: Some("x".into()), ..Default::default() };
        let claude = MemberConfig { engine: Some("claude".into()), ..Default::default() };
        let cx = app.recruit(g.id, BOSS, "cx", codex).unwrap();
        let cl = app.recruit(g.id, BOSS, "cl", claude).unwrap();
        app.db().set_session(cx.id, Some("thread-1")).unwrap();
        // a Claude session whose transcript is gone (none exists for this id)
        app.db().set_session(cl.id, Some("00000000-gone")).unwrap();
        app.db().remove_member(cx.id, "lead").unwrap();
        app.db().remove_member(cl.id, "lead").unwrap();

        let former = app.former(g.id).unwrap();
        let memory = |n: &str| former.iter().find(|f| f.member.name == n).unwrap().memory;
        assert!(memory("cx") && !memory("cl"));

        assert!(app.rejoin(g.id, "cx", cl.id).await.is_err(), "only the lead or the boss");
        let back = app.rejoin(g.id, "lead", cx.id).await.unwrap();
        assert_eq!(back.session_id.as_deref(), Some("thread-1"));
        let back = app.rejoin(g.id, BOSS, cl.id).await.unwrap();
        assert_eq!(back.session_id, None, "a conversation that is gone: a fresh one");
        let notices: Vec<serde_json::Value> = app
            .db()
            .messages(g.id, 0, None, 50)
            .unwrap()
            .into_iter()
            .filter_map(|m| m.meta)
            .filter(|m| m["code"] == "member_rejoined")
            .collect();
        assert_eq!(notices.len(), 2);
        assert_eq!(notices[0]["params"]["memory"], true);
        assert_eq!(notices[1]["params"]["memory"], false);
        assert!(app.member(g.id, "cl").is_ok());
        let _ = std::fs::remove_dir_all(home);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn rejoin_scans_outside_db_lock_and_preserves_changed_sessions() {
        let home = tempfile::tempdir().unwrap();
        let cfg =
            Config { home: home.path().into(), port: 0, max_running: 1, bin: PathBuf::new(), token: String::new() };
        let app = Arc::new(App::new(cfg, Store::memory()));
        let g = app.create_group("demo", &home.path().to_string_lossy(), MemberConfig::default()).unwrap();
        let cl = app
            .recruit(g.id, BOSS, "cl", MemberConfig { engine: Some("claude".into()), ..Default::default() })
            .unwrap();
        let thread = app.begin_thread(g.id, "T", None, "", &MessageExtra::default()).unwrap().0.id;
        let thread_cl = app.member(thread, "cl").unwrap();
        app.db().set_session(cl.id, Some("s-main-gone")).unwrap();
        app.db().set_session(thread_cl.id, Some("s-thread-old")).unwrap();
        app.dismiss(g.id, "lead", "cl").unwrap();

        let (entered_tx, entered_rx) = tokio::sync::oneshot::channel();
        let (release_tx, release_rx) = std::sync::mpsc::channel();
        let app_for_rejoin = app.clone();
        let task = tokio::spawn(async move {
            app_for_rejoin
                .rejoin_with(g.id, "lead", cl.id, move |places| {
                    let _ = entered_tx.send(places.len());
                    let _ = release_rx.recv();
                    places.into_iter().filter_map(|m| m.session_id.map(|s| (m.id, s))).collect()
                })
                .await
        });

        let scanned = tokio::time::timeout(std::time::Duration::from_secs(5), entered_rx).await.unwrap().unwrap();
        assert_eq!(scanned, 2);

        // Database must stay unlocked while the filesystem scan is blocked.
        let members = tokio::time::timeout(std::time::Duration::from_secs(2), async {
            let app = app.clone();
            tokio::task::spawn_blocking(move || app.db().members(g.id).unwrap()).await.unwrap()
        })
        .await
        .expect("rejoin must not hold the database lock while scanning transcripts");
        assert!(!members.is_empty());

        // Simulate a session changing before the scan results are applied.
        app.db().set_session(thread_cl.id, Some("s-thread-new")).unwrap();
        release_tx.send(()).unwrap();

        let back = task.await.unwrap().unwrap();
        assert_eq!(back.session_id, None, "unchanged missing session is cleared");
        assert_eq!(
            app.member(thread, "cl").unwrap().session_id.as_deref(),
            Some("s-thread-new"),
            "changed session must not be overwritten by stale scan result"
        );
    }
    /// A member's wake-up lists the whole library once (new session), then only what changed since
    /// it last looked; every change is told in the chat, and only the group's own people make them.
    #[tokio::test]
    async fn a_library_batch_emits_one_notice_only_on_success() {
        let home = tempfile::tempdir().unwrap();
        let cfg =
            Config { home: home.path().into(), port: 0, max_running: 1, bin: Default::default(), token: String::new() };
        let app = App::new(cfg, Store::memory());
        let group = app.db().create_group("docs", &home.path().to_string_lossy()).unwrap().id;
        let root = app.library_dir(group);
        std::fs::create_dir_all(&root).unwrap();
        for name in ["a.md", "b.md"] {
            std::fs::write(root.join(name), name).unwrap();
        }
        let apply = |ops| app.library_batch(group, BOSS, serde_json::from_value(json!({"ops":ops})).unwrap());
        let collision = apply(json!([{"op":"move","from":"a","to":"b"}])).err().unwrap();
        let err = collision.downcast_ref::<crate::coded::Coded>().unwrap();
        assert_eq!((err.code, &err.params), ("library_destination_exists", &json!({"name":"b.md"})));
        apply(json!([{"op":"move","from":"a","to":"设计/a"},{"op":"move","from":"b","to":"设计/b"}])).unwrap();
        apply(json!([{"op":"move","from":"设计/a","to":"设计/新版"}])).unwrap();
        let undo = apply(json!([{"op":"remove","name":"设计/新版"},{"op":"remove","name":"设计/b"}])).unwrap();
        app.library_batch(group, BOSS, undo).unwrap();
        let rows = app.db().messages(group, 0, None, 20).unwrap();
        let meta: Vec<_> = rows.iter().map(|m| m.meta.as_ref().unwrap()).collect();
        assert_eq!(meta.len(), 4);
        assert_eq!(meta[0], &json!({"code":"library_moved_to", "params":{"by":"boss","count":2,"folder":"设计"}}));
        assert_eq!(meta[1]["code"], "library_renamed");
        assert_eq!(meta[1]["params"]["to"], "设计/新版.md");
        assert_eq!(meta[2]["code"], "library_batch_removed");
        assert_eq!(meta[3]["code"], "library_batch_recovered");
    }

    #[tokio::test]
    async fn the_wake_up_lists_the_library_then_what_changed() {
        use crate::library::Mode;
        let home = std::env::temp_dir().join(format!("quattro-library-wake-{}", std::process::id()));
        std::fs::create_dir_all(&home).unwrap();
        let cfg = Config { home: home.clone(), port: 0, max_running: 16, bin: PathBuf::new(), token: String::new() };
        let app = App::new(cfg, Store::memory());
        let (g, otto) = {
            let db = app.db();
            let g = db.create_group("demo", &home.to_string_lossy()).unwrap();
            let claude = MemberConfig { engine: Some("claude".into()), ..Default::default() };
            db.create_member(g.id, "lead", true, &claude).unwrap();
            (g.clone(), db.create_member(g.id, "otto", false, &claude).unwrap())
        };
        assert_eq!(app.library_for_wake(&otto), None, "an empty library says nothing");
        app.library_write(
            g.id,
            "rules/taste",
            Some(crate::library::test_body(&app.library_dir(g.id), b"flat")),
            Some("the taste"),
            BOSS,
            Mode::Add,
        )
        .unwrap();
        app.library_write(
            g.id,
            "machines/mac",
            Some(crate::library::test_body(&app.library_dir(g.id), b"ssh")),
            Some("the Mac"),
            "lead",
            Mode::Add,
        )
        .unwrap();
        assert!(
            app.library_write(
                g.id,
                "x",
                Some(crate::library::test_body(&app.library_dir(g.id), b"x")),
                Some("x"),
                "stranger",
                Mode::Add
            )
            .is_err()
        );

        // a new session: everything
        let all = app.library_for_wake(&otto).unwrap();
        assert!(all.starts_with("## Group library ("), "{all}");
        assert!(
            all.contains("- machines/mac.md: the Mac (lead,") && all.contains("- rules/taste.md: the taste (boss,")
        );
        // a session that has looked: only what changed after
        app.db().set_session(otto.id, Some("s1")).unwrap();
        let otto = app.db().member(otto.id).unwrap();
        assert_eq!(app.library_for_wake(&otto), None);
        std::thread::sleep(std::time::Duration::from_millis(20));
        app.library_write(
            g.id,
            "rules/taste",
            Some(crate::library::test_body(&app.library_dir(g.id), b"flat, cool")),
            None,
            "lead",
            Mode::Update,
        )
        .unwrap();
        let changed = app.library_for_wake(&otto).unwrap();
        assert!(changed.starts_with("## Group library: changed since you last looked"), "{changed}");
        assert!(changed.contains("rules/taste.md") && !changed.contains("machines/mac.md"), "{changed}");

        let notices: Vec<String> = app.db().messages(g.id, 0, None, 50).unwrap().into_iter().map(|m| m.text).collect();
        assert_eq!(
            notices,
            [
                "boss added the library document rules/taste.md: the taste",
                "lead added the library document machines/mac.md: the Mac",
                "lead updated the library document rules/taste.md: the taste",
            ]
        );
        // the group's files go with the group
        app.delete_group(g.id).unwrap();
        assert!(!app.library_dir(g.id).exists());
        let _ = std::fs::remove_dir_all(home);
    }

    #[tokio::test]
    async fn a_library_edit_during_wake_indexing_appears_next_wake() {
        use crate::library::Mode;
        let home = tempfile::tempdir().unwrap();
        let cfg =
            Config { home: home.path().into(), port: 0, max_running: 1, bin: PathBuf::new(), token: String::new() };
        let app = App::new(cfg, Store::memory());
        let (g, otto) = {
            let db = app.db();
            let g = db.create_group("demo", &home.path().to_string_lossy()).unwrap();
            let claude = MemberConfig { engine: Some("claude".into()), ..Default::default() };
            db.create_member(g.id, "lead", true, &claude).unwrap();
            let otto = db.create_member(g.id, "otto", false, &claude).unwrap();
            db.set_session(otto.id, Some("s1")).unwrap();
            (g, db.member(otto.id).unwrap())
        };
        app.library_write(
            g.id,
            "rules/taste",
            Some(crate::library::test_body(&app.library_dir(g.id), b"v1")),
            Some("taste"),
            "lead",
            Mode::Add,
        )
        .unwrap();
        assert!(app.library_for_wake(&otto).is_some());
        assert_eq!(app.library_for_wake(&otto), None);

        // An edit landing after index read and before cursor write is not in this wake, so it must
        // appear in the next wake rather than being swallowed by a post-index timestamp.
        let during = app.library_for_wake_with(&otto, || {
            std::thread::sleep(std::time::Duration::from_millis(20));
            app.library_write(
                g.id,
                "rules/taste",
                Some(crate::library::test_body(&app.library_dir(g.id), b"v2")),
                None,
                "lead",
                Mode::Update,
            )
            .unwrap();
        });
        assert_eq!(during, None);

        let next = app.library_for_wake(&otto).expect("edit made during wake indexing must appear in the next wake");
        assert!(next.contains("rules/taste.md"), "{next}");
        assert_eq!(app.library_for_wake(&otto), None, "already delivered edit must not repeat");

        // Cursor is also capped at the pre-index boundary even if a later-read doc was newer.
        let docs = vec![
            crate::library::Doc {
                name: "a.md".into(),
                summary: String::new(),
                by: None,
                updated_at: String::new(),
                updated_ms: 1000,
                size: 1,
            },
            crate::library::Doc {
                name: "b.md".into(),
                summary: String::new(),
                by: None,
                updated_at: String::new(),
                updated_ms: 1010,
                size: 1,
            },
        ];
        assert_eq!(library_cursor(&docs, 1005), 1005);
        assert_eq!(library_cursor(&docs[..1], 1005), 1000);
        assert_eq!(library_cursor(&[], 1005), 0);
    }
    /// Registered leftovers: kept with a reason or cleared; a card done while its assignee still has
    /// one wakes the assignee; a dismissed member's go to the lead.
    #[tokio::test(flavor = "multi_thread")]
    async fn leftovers_are_named_when_a_card_is_done_and_on_dismissal() {
        let home = std::env::temp_dir().join(format!("quattro-leftovers-{}", std::process::id()));
        std::fs::create_dir_all(&home).unwrap();
        let cfg = Config { home: home.clone(), port: 0, max_running: 16, bin: PathBuf::new(), token: String::new() };
        let app = App::new(cfg, Store::memory());
        let g = {
            let db = app.db();
            let g = db.create_group("demo", &home.to_string_lossy()).unwrap();
            let claude = MemberConfig { engine: Some("claude".into()), ..Default::default() };
            db.create_member(g.id, "lead", true, &claude).unwrap();
            db.create_member(g.id, "otto", false, &claude).unwrap();
            g
        };
        assert!(app.add_leftover(g.id, "stranger", "x", "", "", None).is_err());
        let a = app.add_leftover(g.id, "otto", "qshot loop in iTerm", "mac", "pkill -f qshot", None).unwrap();
        let b = app.add_leftover(g.id, "otto", "test daemon", "mac", "", Some(1)).unwrap();
        assert!(app.leftover_action(g.id, "otto", &a.id.to_string(), "keep", " ").is_err(), "keep needs a reason");
        app.leftover_action(g.id, "otto", &b.id.to_string(), "keep", "needed for #card-2").unwrap();
        assert!(app.leftover_action(g.id, "otto", "p1", "clear", "").is_err());
        let mine = app.leftovers(g.id, Some("otto")).unwrap();
        assert_eq!(mine[0].items.len(), 2);

        // the card is done: otto is woken with what is not kept
        let card = app.create_card(g.id, "lead", "t", "", Some("otto"), None, &[]).unwrap();
        let done = CardPatch { status: Some("done".into()), ..Default::default() };
        app.update_card(g.id, BOSS, card.id, done).unwrap();
        let notice = async {
            loop {
                let found = app
                    .db()
                    .messages(g.id, 0, None, 50)
                    .unwrap()
                    .into_iter()
                    .find(|m| m.meta.as_ref().is_some_and(|v| v["code"] == "leftovers_on_done"));
                if let Some(m) = found {
                    return m;
                }
                tokio::time::sleep(std::time::Duration::from_millis(50)).await;
            }
        };
        let m = tokio::time::timeout(std::time::Duration::from_secs(10), notice).await.expect("a notice");
        assert_eq!(m.mentions, ["otto"]);
        assert!(m.text.contains("qshot loop in iTerm on mac (undo: pkill -f qshot)"), "{}", m.text);
        assert!(!m.text.contains("test daemon"), "kept ones are not named: {}", m.text);

        // cleared: nothing left to name; dismissed with one left: the lead is told
        app.leftover_action(g.id, "otto", &a.id.to_string(), "clear", "").unwrap();
        app.leftover_action(g.id, "otto", &b.id.to_string(), "keep", "").unwrap_err();
        app.add_leftover(g.id, "otto", "a login item", "this PC", "remove it in Settings", None).unwrap();
        let tmp = crate::leftovers::temp_dir(&home, app.member(g.id, "otto").unwrap().id);
        std::fs::create_dir_all(&tmp).unwrap();
        std::fs::write(tmp.join("x"), "1").unwrap();
        app.dismiss(g.id, "lead", "otto").unwrap();
        let told = app
            .db()
            .messages(g.id, 0, None, 50)
            .unwrap()
            .into_iter()
            .find(|m| m.meta.as_ref().is_some_and(|v| v["code"] == "leftovers_on_dismiss"));
        let told = told.expect("the lead is told");
        assert_eq!(told.mentions, ["lead"]);
        assert!(told.text.contains("a login item on this PC (undo: remove it in Settings)"), "{}", told.text);
        assert!(!tmp.exists(), "its temp folder goes");
        let _ = std::fs::remove_dir_all(home);
    }

    /// Team, setup, library and IM channel are the project's: changed in main or in a thread, they
    /// hold in main and in every thread. Conversations stay each chat's own.
    #[tokio::test]
    async fn a_projects_team_and_library_are_the_same_in_its_threads() {
        let home = tempfile::tempdir().unwrap();
        let cfg =
            Config { home: home.path().into(), port: 0, max_running: 1, bin: PathBuf::new(), token: String::new() };
        let app = App::new(cfg, Store::memory());
        let of = |engine: &str| MemberConfig { engine: Some(engine.into()), ..Default::default() };
        let main = {
            let db = app.db();
            let g = db.create_group("demo", &home.path().to_string_lossy()).unwrap().id;
            db.create_member(g, "lead", true, &of("claude")).unwrap();
            g
        };
        let begin = |title: &str| app.begin_thread(main, title, None, "", &MessageExtra::default()).unwrap().0.id;
        let (a, b) = (begin("A"), begin("B"));
        app.close_thread(b, BOSS, "", false).unwrap();
        let all = [main, a, b];
        let everywhere = |name: &str| all.iter().filter(|g| app.member(**g, name).is_ok()).count();
        let codes = |g: i64| -> Vec<String> {
            let messages = app.db().messages(g, 0, None, 50).unwrap();
            messages.iter().filter_map(|m| Some(m.meta.as_ref()?["code"].as_str()?.to_string())).collect()
        };

        // a member added in a thread is on the team everywhere (a closed thread too), told in both chats
        assert!(app.recruit(a, "kai", "kai", of("codex")).is_err(), "not on the team");
        assert_eq!(app.recruit(a, "lead", "kai", of("codex")).unwrap().group_id, a);
        assert_eq!(everywhere("kai"), 3);
        assert!(app.recruit(main, BOSS, "kai", of("codex")).is_err(), "the name is taken");
        assert_eq!(
            (codes(a), codes(main)),
            (vec!["member_joined".into()], vec!["thread_closed".into(), "member_joined".into()])
        );

        // another setup: everywhere, each keeps its conversation
        for (g, session) in [(main, "in-main"), (a, "in-a")] {
            let id = app.member(g, "kai").unwrap().id;
            app.db().set_session(id, Some(session)).unwrap();
        }
        app.configure(a, "kai", MemberConfig { effort: Some("high".into()), ..Default::default() }).unwrap();
        for (g, session) in [(main, Some("in-main")), (a, Some("in-a")), (b, None)] {
            let m = app.member(g, "kai").unwrap();
            assert_eq!((m.effort.as_deref(), m.session_id.as_deref()), (Some("high"), session));
        }

        // another figure: the same everywhere, one that somebody has too; none that there is not
        let figure = |f: &str| MemberConfig { figure: Some(f.into()), ..of("codex") };
        app.configure(a, "kai", figure("lin")).unwrap();
        assert!([main, a, b].iter().all(|g| app.member(*g, "kai").unwrap().figure == "lin"));
        assert!(app.configure(a, "kai", figure("nobody")).is_err());
        assert!(app.recruit(a, BOSS, "rex", figure("nobody")).is_err() && everywhere("rex") == 0);

        // dismissed in main: gone everywhere; a thread begun meanwhile has them once they are back
        app.dismiss(main, "lead", "kai").unwrap();
        assert_eq!(everywhere("kai"), 0);
        let c = begin("C");
        let former = app.former(a).unwrap();
        assert_eq!((former.len(), former[0].member.group_id), (1, main));
        assert_eq!(app.rejoin(a, BOSS, former[0].member.id).await.unwrap().group_id, a);
        assert_eq!((everywhere("kai"), app.member(c, "kai").is_ok()), (3, true));
        assert!(app.former(main).unwrap().is_empty());

        // the library: one, whichever chat writes; the app is told for the project
        let mut events = app.subscribe();
        let body = |text: &str| {
            use std::io::Write;
            let mut f = tempfile::NamedTempFile::new().unwrap();
            f.write_all(text.as_bytes()).unwrap();
            f.into_temp_path()
        };
        app.library_write(a, "rules", Some(body("x")), Some("the rules"), "kai", crate::library::Mode::Add).unwrap();
        assert_eq!(app.library_dir(a), app.library_dir(main));
        assert_eq!(crate::library::index(&app.library_dir(main)).unwrap().len(), 1);
        let library = std::iter::from_fn(|| events.try_recv().ok()).find(|e| matches!(e, Event::Library { .. }));
        assert_eq!(library.unwrap().group_id(), Some(main));

        // settings of the project reach its threads; a thread has none of its own
        app.update_group(main, Some("shop"), None, Some(7)).unwrap();
        crate::im::bind(&app, main, Some("wechat")).unwrap();
        let g = app.db().group(a).unwrap();
        assert_eq!((g.name.as_str(), g.chain_budget, g.im_channel.as_deref()), ("shop · A", 7, Some("wechat")));
        assert_eq!(app.db().channel_groups("wechat").unwrap().iter().map(|g| g.id).collect::<Vec<_>>(), [main]);
        assert!(crate::im::bind(&app, a, None).is_err() && app.update_group(a, Some("x"), None, None).is_err());

        // a thread deleted takes nothing of the project along
        app.delete_group(a).unwrap();
        assert_eq!(crate::library::index(&app.library_dir(main)).unwrap().len(), 1);
        assert!(app.member(main, "kai").is_ok());
    }

    /// A running turn, as the scheduler keeps it (only what posting looks at).
    fn running(app: &App, member: &Member) -> i64 {
        let run = app.db().create_run(member, "").unwrap();
        let h = RunHandle {
            stop: Arc::default(),
            run_id: run.id,
            group: member.group_id,
            project: member.group_id,
            begun: None,
            input: None,
            hooks: None,
            read_upto: Arc::default(),
            handoff: Arc::default(),
            pausing: Arc::default(),
            dismissed: Arc::default(),
        };
        app.running.lock().unwrap().insert(member.id, h);
        run.id
    }

    /// A decision asked with options carries them (and the text lists them for text-only views);
    /// the boss picks one by its letter.
    #[test]
    fn a_decision_with_options_is_answered_by_one() {
        let (app, g, home) = team_app("ask-options");
        let options = |o: &[&str], rec: Option<&str>| MessageExtra {
            ask: true,
            options: o.iter().map(|s| s.to_string()).collect(),
            recommend: rec.map(String::from),
            ..Default::default()
        };
        let ask = app.post(g.id, "lead", "发新版吗？", &options(&["发 v0.1.20", "先不发"], Some("a"))).unwrap();
        let a = ask.ask.clone().unwrap();
        assert_eq!(a.prompt, "发新版吗？");
        assert_eq!(
            a.options.iter().map(|o| (o.id.as_str(), o.label.as_str())).collect::<Vec<_>>(),
            [("A", "发 v0.1.20"), ("B", "先不发")]
        );
        assert_eq!(a.recommended.as_deref(), Some("A"));
        assert_eq!(ask.text, "发新版吗？\n\n- A: 发 v0.1.20 (recommended)\n- B: 先不发");
        assert!(app.post(g.id, "lead", "q", &options(&["x"], Some("C"))).is_err(), "no option C");
        assert!(
            app.post(g.id, "lead", "q", &MessageExtra { options: vec!["x".into()], ..Default::default() }).is_err()
        );
        assert!(app.post(g.id, "kai", "q", &options(&["x"], None)).is_err(), "only the lead asks");

        // a file the prompt links to is kept with the group, in the prompt as in the text
        let shot = home.join("shot.png");
        std::fs::write(&shot, b"png").unwrap();
        let linked = format!(
            "看图

![对照](<{}>)",
            shot.display()
        );
        let a = app.post(g.id, "lead", &linked, &options(&["好"], None)).unwrap();
        let prompt = a.ask.clone().unwrap().prompt;
        assert!(prompt.contains("](attachment:") && !prompt.contains("shot.png>"), "{prompt}");
        assert!(a.text.starts_with(&prompt), "the text shows the same links");
        let _ = app.post(
            g.id,
            BOSS,
            "",
            &MessageExtra { reply_to: Some(a.id), choice: Some("a".into()), ..Default::default() },
        );

        let pick = |c: &str| MessageExtra { reply_to: Some(ask.id), choice: Some(c.into()), ..Default::default() };
        assert!(app.post(g.id, BOSS, "", &pick("c")).is_err(), "no option C");
        assert!(app.post(g.id, "kai", "", &pick("a")).is_err(), "only the boss answers");
        let answer = app.post(g.id, BOSS, "", &pick("b")).unwrap();
        assert_eq!(answer.answer, Some(crate::model::Answer { ask: ask.id, choice: "B".into() }));
        assert_eq!(answer.text, "B: 先不发");
        assert!(app.db().open_asks(g.id).unwrap().is_empty(), "answered");
        let _ = std::fs::remove_dir_all(home);
    }

    /// A member's message belongs to its turn in progress; with none running, to none (never an
    /// older turn), and the boss's never.
    #[test]
    fn a_message_belongs_to_its_senders_turn_in_progress() {
        let (app, g, home) = team_app("message-run");
        let x = MessageExtra::default();
        let kai = app.member(g.id, "kai").unwrap();
        assert_eq!(app.post(g.id, "kai", "before", &x).unwrap().run_id, None);
        let run = running(&app, &kai);
        assert!(!app.db().run_posted(g.id, run).unwrap());
        assert_eq!(app.post(g.id, "kai", "working", &x).unwrap().run_id, Some(run));
        assert!(app.db().run_posted(g.id, run).unwrap());
        assert_eq!(app.post(g.id, BOSS, "@kai hi", &x).unwrap().run_id, None);
        assert_eq!(app.post(g.id, "lead", "@kai ok", &x).unwrap().run_id, None, "not someone else's turn");
        app.running.lock().unwrap().remove(&kai.id);
        assert_eq!(app.post(g.id, "kai", "after", &x).unwrap().run_id, None);
        let _ = std::fs::remove_dir_all(home);
    }

    /// A card started while its assignee works is that turn's card; a card counts the tokens of its
    /// turns, and a parent its subtasks' too.
    #[test]
    fn a_card_counts_the_turns_that_worked_on_it() {
        let (app, g, home) = team_app("card-usage");
        let kai = app.member(g.id, "kai").unwrap();
        let parent = app.create_card(g.id, "lead", "feature", "", Some("lead"), None, &[]).unwrap();
        let card = app.create_card(g.id, "lead", "part", "", Some("kai"), Some(parent.id), &[]).unwrap();
        let run = running(&app, &kai);
        set_status(&app, &g, card.id, "doing");
        assert_eq!(app.db().run(run).unwrap().card_id, Some(card.id));
        let used = crate::model::Usage { input: 10, cache_read: 100, cache_write: 5, output: 20 };
        app.db().set_run_usage(run, Some(&used), None).unwrap();
        let other = app.db().create_run(&kai, "").unwrap();
        app.db().set_run_card(other.id, Some(card.id)).unwrap();
        let cards = app.db().cards(g.id).unwrap();
        let usage = |id: i64| cards.iter().find(|c| c.id == id).unwrap().usage;
        assert_eq!(usage(card.id), Some(crate::model::CardUsage { tokens: used, runs: 2 }));
        assert_eq!(usage(parent.id), usage(card.id), "the parent adds its subtasks'");
        let none = app.create_card(g.id, "lead", "untouched", "", None, None, &[]).unwrap();
        assert_eq!(app.db().card(g.id, none.id).unwrap().usage, None);
        let _ = std::fs::remove_dir_all(home);
    }
}
