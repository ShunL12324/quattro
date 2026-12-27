//! The daemon's service layer: every state change goes through `App`, which
//! updates the store, publishes events and wakes the scheduler. HTTP
//! handlers and the scheduler are thin callers of these methods.

mod leftovers;
mod library;
mod projects;
mod tasks;
mod team;

pub(crate) use library::library_cursor;
pub use projects::dunce;
pub(crate) use projects::title_line;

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
pub(super) fn forget_session(m: &Member) {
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
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;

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
    pub(super) fn team_app(tag: &str) -> (Arc<App>, Group, PathBuf) {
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
    pub(super) fn running(app: &App, member: &Member) -> i64 {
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
}
