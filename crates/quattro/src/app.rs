//! The daemon's service layer: every state change goes through `App`, which
//! updates the store, publishes events and wakes the scheduler. HTTP
//! handlers and the scheduler are thin callers of these methods.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};

use anyhow::{Context, Result, anyhow, bail};
use serde_json::json;
use tokio::sync::{Notify, broadcast, mpsc};

use crate::coded::coded;

use crate::model::{ALL, BOSS, Card, Event, Group, Member, Message, SYSTEM, Seat, parse_mentions, valid_name};
use crate::store::{CardPatch, MemberConfig, MessageExtra, Store};

/// Text one `quattro read` returns at most (the CLI reads an answer up to 64 MiB: room for JSON
/// escaping); older unseen messages are left for `quattro read --before`.
pub const READ_BYTES: usize = 4 << 20;

pub struct Config {
    pub home: PathBuf,
    pub port: u16,
    /// Member turns that may run at the same time, across all groups. Leads are not counted: a
    /// lead can always wake and coordinate.
    pub max_running: usize,
    /// How many topics a member works in at the same time (a lead's desk does not count).
    pub topics_per_member: usize,
    /// The `quattro` members run: its folder goes first on their PATH (crate::cli_copy).
    pub bin: PathBuf,
    /// What every API request must carry (crate::auth).
    pub token: String,
}

/// A running turn the daemon can stop (and, for engines that take it, write to).
pub struct RunHandle {
    pub stop: Arc<Notify>,
    pub run_id: i64,
    /// A lead's turn: outside the cap on running turns (Config::max_running).
    pub lead: bool,
    /// Messages for the turn while it runs; `None` when its engine takes input only at the start.
    pub input: Option<mpsc::UnboundedSender<String>>,
    /// The engine's reports about the turn (engine::reports_turns), passed on to it.
    pub hooks: Option<mpsc::UnboundedSender<serde_json::Value>>,
    /// For an engine that reports when it takes a message: the read cursor to set then (the newest
    /// message handed to the turn; 0 when none waits). Others are read when handed over.
    pub read_upto: Arc<std::sync::atomic::AtomicI64>,
    /// What another daemon needs to follow the turn on, as its engine last reported it (adoptable
    /// engines; `None` until the turn runs outside the daemon).
    pub handoff: Arc<Mutex<Option<serde_json::Value>>>,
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
    /// Pinged whenever someone may need waking.
    pub wake: Notify,
    /// a member's conversation -> its running turn
    pub running: Mutex<HashMap<Seat, RunHandle>>,
    /// a member's conversation -> since when it is idle, while its engine still holds it in memory
    pub idle: Mutex<HashMap<Seat, crate::scheduler::Idle>>,
    /// Handing over to a newer daemon: no new turns; exits once every running turn can be left to
    /// the next daemon (scheduler, [`App::leave_for_successor`]).
    draining: std::sync::atomic::AtomicBool,
    /// IM channels (WeChat …) the boss chats from.
    pub im: crate::im::Hub,
    /// Remote control on the home network (crate::remote).
    pub remote: crate::remote::Remote,
    /// The engines' usage allowances (crate::quota).
    pub quota: crate::quota::Store,
    /// What the leads were told about their members' problems (crate::alerts).
    pub told: crate::alerts::Told,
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

/// Forum mode needs an engine that keeps a conversation per topic.
fn check_topics_engine(member: &str, engine: &str) -> Result<()> {
    if !crate::engine::per_topic(engine) {
        bail!("forum mode works with claude members only so far: @{member} is on {engine}");
    }
    Ok(())
}

/// Who wakes for a message. Pure routing policy:
/// - `@all` wakes every member except the sender;
/// - `@name` wakes that member (never the sender);
/// - a boss message that mentions no member goes to the lead, and so does a member's written into
///   a topic from another conversation (`crossing`: there even the sender's own name is another
///   conversation, which it can wake).
pub fn route<'a>(sender: &str, mentions: &[String], members: &'a [Member], crossing: bool) -> Vec<&'a Member> {
    let everyone = mentions.iter().any(|m| m == ALL);
    let mut targets: Vec<&Member> =
        members.iter().filter(|m| (crossing || m.name != sender) && (everyone || mentions.contains(&m.name))).collect();
    if targets.is_empty() && (sender == BOSS || crossing) {
        targets.extend(members.iter().filter(|m| m.is_lead));
    }
    targets
}

impl App {
    pub fn new(cfg: Config, store: Store) -> Arc<Self> {
        let (events, _) = broadcast::channel(1024);
        let remote = crate::remote::Remote::new(&cfg.home);
        Arc::new_cyclic(|me| Self {
            me: me.clone(),
            cfg,
            store: Mutex::new(store),
            events,
            changes: Default::default(),
            library_edit: Mutex::new(()),
            wake: Notify::new(),
            running: Mutex::new(HashMap::new()),
            idle: Mutex::new(HashMap::new()),
            draining: std::sync::atomic::AtomicBool::new(false),
            im: crate::im::Hub::default(),
            remote,
            quota: Default::default(),
            told: Default::default(),
        })
    }

    /// Starts handing over to a newer daemon; returns how many turns are still running.
    pub fn hand_over(&self) -> usize {
        if !self.draining.swap(true, std::sync::atomic::Ordering::SeqCst) {
            eprintln!("quattro: handing over to a newer daemon (running turns go on there, or finish here first)");
            self.emit(Event::Draining);
        }
        self.wake.notify_one();
        self.running.lock().unwrap_or_else(|e| e.into_inner()).len()
    }

    pub fn draining(&self) -> bool {
        self.draining.load(std::sync::atomic::Ordering::SeqCst)
    }

    /// Leaves the running turns to the next daemon when each can be followed on there (an
    /// adoptable engine that has reported its handoff); false while some turn has to end here
    /// first. The runs stay running with their claimed messages, so nobody is woken twice.
    pub fn leave_for_successor(&self) -> Result<bool> {
        use std::sync::atomic::Ordering;
        let db = self.db();
        let runs = db.running_runs()?;
        let left = {
            let running = self.running.lock().unwrap_or_else(|e| e.into_inner());
            let mut left = vec![];
            for run in &runs {
                // (a turn without a handle is being set up or settled right now: wait for it)
                let Some(h) = running.get(&run.seat()).filter(|h| h.run_id == run.id) else { return Ok(false) };
                let state = h.handoff.lock().unwrap_or_else(|e| e.into_inner()).clone();
                let Some(state) = state.filter(|_| crate::engine::adoptable(&run.engine)) else { return Ok(false) };
                left.push((run.id, state, h.read_upto.load(Ordering::SeqCst)));
            }
            left
        };
        for (run_id, state, read_upto) in left {
            db.set_handoff(run_id, &json!({ "engine": state, "read_upto": read_upto }))?;
        }
        Ok(true)
    }

    pub fn db(&self) -> MutexGuard<'_, Store> {
        self.store.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn subscribe(&self) -> broadcast::Receiver<Event> {
        self.events.subscribe()
    }

    pub fn emit(&self, e: Event) {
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
        let Ok(whole) = self.db().member(m.id) else { return };
        let member = self.with_tokens(whole);
        self.emit(Event::Member { group_id: m.group_id, member });
    }

    /// A member as the app shows it: with the tokens of its finished turns (Member::tokens_total),
    /// and working while it works in any topic.
    pub fn with_tokens(&self, mut m: Member) -> Member {
        if m.status != "working"
            && let Some(busy) =
                self.db().seats(m.id).ok().and_then(|all| all.into_iter().find(|s| s.status == "working"))
        {
            (m.status, m.activity, m.action, m.waiting) = (busy.status, busy.activity, busy.action, None);
        }
        m.tokens_total = self.db().member_tokens_done(m.id).ok().flatten();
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
        let run_id = {
            let running = self.running.lock().unwrap_or_else(|e| e.into_inner());
            let own = running.get(&m.seat());
            own.or_else(|| running.iter().find(|(s, _)| s.member == m.id).map(|(_, h)| h)).map(|h| h.run_id)
        };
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

    /// A conversation's own folder outside the project, for message drafts and other scratch files.
    pub fn scratch_dir(&self, seat: Seat) -> PathBuf {
        seat.dir(&self.cfg.home).join("scratch")
    }

    // ------------------------------------------------------------ groups

    pub fn create_group(&self, name: &str, cwd: &str, lead: MemberConfig) -> Result<Group> {
        let name = name.trim();
        if name.is_empty() {
            return Err(coded("group_name_empty", json!({}), "the group needs a name"));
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
        let g = self.db().update_group(id, name, cwd.as_deref(), chain_budget)?;
        self.emit(Event::Group { group: g.clone() });
        Ok(g)
    }

    pub fn delete_group(&self, id: i64) -> Result<()> {
        let members = self.db().members(id)?;
        for m in &members {
            self.stop(m.id, None);
            self.forget_all(m.id);
        }
        self.db().delete_group(id)?;
        self.changes.remove(id);
        // the group's own files (its library) go with it
        let _ = std::fs::remove_dir_all(self.cfg.home.join("groups").join(id.to_string()));
        self.emit(Event::GroupRemoved { group_id: id });
        Ok(())
    }

    // ------------------------------------------------------------ messages

    /// Posts a message and routes it to whoever it wakes.
    pub fn post(&self, group_id: i64, sender: &str, text: &str, extra: &MessageExtra) -> Result<Message> {
        self.post_waking(group_id, sender, text, extra, &[])
    }

    /// Posts a message; a system notice wakes the members in `notify` (others wake no one).
    fn post_waking(
        &self,
        group_id: i64,
        sender: &str,
        text: &str,
        extra: &MessageExtra,
        notify: &[&str],
    ) -> Result<Message> {
        let mut extra = extra.clone();
        self.place(group_id, sender, &mut extra)?;
        let from = extra.from_topic.unwrap_or(0);
        // the sender's own turn in progress, if it is a member working now (never an older turn)
        if sender != BOSS && sender != SYSTEM {
            let member = self.db().members(group_id)?.into_iter().find(|m| m.name == sender).map(|m| m.id);
            let running = self.running.lock().unwrap_or_else(|e| e.into_inner());
            extra.run_id = member
                .and_then(|id| running.get(&Seat { member: id, topic: from }))
                .map(|h| h.run_id)
                .filter(|id| *id > 0);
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
        let (msg, woken, group, routed) = {
            let db = self.db();
            // a paired computer's message names only files it already sent here
            if extra.remote {
                let cwd = db.group(group_id)?.cwd;
                crate::attachments::check_own(&extra.attachments, std::path::Path::new(&cwd))?;
            }
            let members = db.members(group_id)?;
            if sender != BOSS && sender != SYSTEM && !members.iter().any(|m| m.name == sender) {
                bail!("{sender:?} is not in this group");
            }
            let known = |n: &String| n == BOSS || n == ALL || members.iter().any(|m| &m.name == n);
            // System notices inform; they wake only whom they are for, and never wait on the boss.
            let mut mentions: Vec<String> = if sender == SYSTEM {
                notify.iter().map(|n| n.to_string()).filter(|n| n != BOSS && known(n)).collect()
            } else {
                parse_mentions(text).into_iter().filter(known).collect()
            };
            // Replying to a message wakes its author, as if they had been mentioned.
            if let Some(id) = extra.reply_to {
                let author = db.message(group_id, id)?.sender;
                if (author != sender || from != extra.topic)
                    && members.iter().any(|m| m.name == author)
                    && !mentions.contains(&author)
                {
                    mentions.push(author);
                }
            }
            // A decision request waits under 待你决定 until the boss answers; only the lead asks.
            if extra.ask {
                if !members.iter().any(|m| m.name == sender && m.is_lead) {
                    bail!("only the lead asks the boss for a decision; members bring it to @lead");
                }
                if !mentions.iter().any(|n| n == BOSS) {
                    mentions.insert(0, BOSS.to_string());
                }
            }
            // only the lead reaches the boss on the group's IM channel; the push is marked on the message
            let mut extra = extra.clone();
            if extra.im {
                if !members.iter().any(|m| m.name == sender && m.is_lead) {
                    bail!("only the lead messages the boss on IM; report to @lead");
                }
                // the boss's latest message from a paired computer's IM sends it there; else the
                // group's channel here; else the paired computer the boss last wrote from
                // (crate::im::remote, crate::im::push)
                let last = db.last_boss_message(group_id)?.as_ref().and_then(crate::im::from_device);
                let to = match (last, db.group(group_id)?.im_channel) {
                    (Some(d), _) => Some((Some(d.0), d.1)),
                    (None, Some(c)) => Some((None, c)),
                    (None, None) => db.boss_im_device(group_id)?.map(|(d, c)| (Some(d), c)),
                };
                if let Some((device, c)) = to {
                    let mut meta = json!({ "im": c });
                    if let Some(d) = device {
                        meta["im_device"] = json!(d);
                    }
                    extra.meta = Some(meta);
                }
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
            let msg = db.insert_message(group_id, sender, text, &mentions, kind, extra)?;

            // the boss answers a decision: by its options, or by replying to it
            if sender == BOSS
                && let Some(id) = extra.reply_to
                && db.message(group_id, id)?.answered_by.is_none()
            {
                db.answer(id, msg.id)?;
            }
            // wherever the boss speaks, the group goes on (and the topic it is said in)
            let group = if sender == BOSS {
                if extra.topic != 0 {
                    db.reset_topic_chain(extra.topic)?;
                }
                db.reset_chain(group_id)?;
                Some(db.group(group_id)?)
            } else {
                None
            };
            let mut woken = vec![];
            let mut routed = vec![];
            let agent = sender != BOSS && sender != SYSTEM;
            let mut targets = route(sender, &mentions, &members, agent && from != extra.topic);
            // from an IM the boss talks to the lead: a member it names gets it too, the lead always
            if sender == BOSS
                && extra.meta.as_ref().is_some_and(|m| m.get("via").is_some())
                && let Some(lead) = members.iter().find(|m| m.is_lead)
                && !targets.iter().any(|t| t.id == lead.id)
            {
                targets.push(lead);
            }
            for m in targets {
                let seat = Seat::new(m.id, extra.topic);
                if let Some(member) = db.wake_with(&db.member_at(seat)?, msg.id)? {
                    woken.push(member);
                }
                routed.push(seat);
            }
            (msg, woken, group, routed)
        };
        // a note is for its members only: the app never shows it (crate::alerts)
        if !extra.note {
            self.emit(Event::Message { group_id, message: msg.clone() });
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

    /// Settles which topic a message goes to: a reply goes where the message it answers is (a member
    /// answering another conversation of a member: to that conversation), the rest where it says.
    fn place(&self, group_id: i64, sender: &str, extra: &mut MessageExtra) -> Result<()> {
        let db = self.db();
        let group = db.group(group_id)?;
        if !group.topics_on {
            (extra.topic, extra.from_topic) = (0, None);
            return Ok(());
        }
        let agent = sender != BOSS && sender != SYSTEM;
        if !agent {
            extra.from_topic = None;
        }
        if let Some(id) = extra.reply_to {
            let to = db.message(group_id, id)?;
            // under the comment it answers, whoever wrote that and from where
            extra.topic = to.topic.unwrap_or(0);
        }
        db.check_topic(&group, extra.topic)
    }

    /// The boss opens a topic: the post is its first message, which wakes the lead (or whom it
    /// names) in the topic's own conversation. Without a title the first line stands in for it until
    /// the lead writes one.
    pub fn open_topic(&self, group_id: i64, title: &str, text: &str, extra: &MessageExtra) -> Result<Card> {
        if !self.db().group(group_id)?.topics_on {
            bail!("this group has no topics (forum mode is off)");
        }
        let text = text.trim();
        let first = text.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or("").trim_start_matches('#').trim();
        let title = Some(title.trim()).filter(|t| !t.is_empty()).unwrap_or(first);
        let title: String = title.chars().take(80).collect();
        let card = self.create_card(group_id, BOSS, &title, text, None, None, &[], 0)?;
        let body = if text.is_empty() { &title } else { text };
        let extra = MessageExtra { topic: card.id, reply_to: None, ..extra.clone() };
        self.post(group_id, BOSS, body, &extra)?;
        Ok(card)
    }

    /// The lead files a message of the desk in a topic (Store::forward).
    pub fn forward(&self, group_id: i64, by: &str, id: i64, topic: i64) -> Result<Message> {
        self.require_lead_or_boss(group_id, by)?;
        let (msg, seats) = {
            let db = self.db();
            let to = self.filed_to(&db, group_id, by, id)?;
            (db.forward(group_id, id, topic, &to)?, to.iter().map(|m| Seat::new(m.id, topic)).collect::<Vec<_>>())
        };
        self.filed(group_id, std::slice::from_ref(&msg), &seats);
        Ok(msg)
    }

    /// Whom a filed message wakes in its topic: whom it names (but not again who has handled it at
    /// the desk), else the lead. Refused while someone other than who files it works on it.
    fn filed_to(&self, db: &Store, group_id: i64, by: &str, id: i64) -> Result<Vec<Member>> {
        let m = db.message(group_id, id)?;
        let members = db.members(group_id)?;
        let handled = db.handled_by(id)?;
        if let Some(x) = members.iter().find(|x| x.name != by && handled.contains(&(x.id, false))) {
            bail!("@{} is working on message #{id} now: file it once that turn is over, or stop it first", x.name);
        }
        let mut to: Vec<Member> = route(BOSS, &m.mentions, &members, false).into_iter().cloned().collect();
        to.retain(|x| x.is_lead || !handled.contains(&(x.id, true)));
        if to.is_empty() {
            to.push(db.lead(group_id)?);
        }
        Ok(to)
    }

    fn filed(&self, group_id: i64, messages: &[Message], seats: &[Seat]) {
        for m in messages {
            self.emit(Event::Message { group_id, message: m.clone() });
        }
        self.deliver_live(group_id, seats);
        self.wake.notify_one();
    }

    /// The lead settles a decision the boss answered in plain words.
    pub fn close_ask(&self, group_id: i64, by: &str, ask: i64, answer: i64) -> Result<Message> {
        self.require_lead_or_boss(group_id, by)?;
        let db = self.db();
        if db.message(group_id, ask)?.kind != "ask" {
            bail!("message #{ask} is not a decision");
        }
        if db.message(group_id, answer)?.sender != BOSS {
            bail!("message #{answer} is not from the boss: only what the boss said answers a decision");
        }
        if answer <= ask {
            bail!("message #{answer} is older than decision #{ask}");
        }
        db.answer(ask, answer)?;
        let msg = db.message(group_id, ask)?;
        drop(db);
        self.emit(Event::Message { group_id, message: msg.clone() });
        Ok(msg)
    }

    /// Turns a group's forum mode on or off (Store::topics_enable, topics_disable), with a copy of
    /// the database kept first.
    pub fn set_topics(&self, group_id: i64, on: bool) -> Result<Group> {
        let again = {
            let db = self.db();
            if db.group(group_id)?.topics_on == on {
                return db.group(group_id);
            }
            if on {
                for m in db.members(group_id)? {
                    check_topics_engine(&m.name, &m.engine)?;
                }
                let at = chrono::Local::now().format("%Y%m%d-%H%M%S%3f");
                db.backup(&self.cfg.home.join(format!("before-forum-group-{group_id}-{at}.db")))?;
                let names = ["Features", "Issues", "Design", "Discussion", "Announcements"];
                let sections: Vec<crate::model::Section> =
                    (1..).zip(names).map(|(id, n)| crate::model::Section { id, name: n.into() }).collect();
                db.topics_enable(group_id, &sections)?
            } else {
                db.topics_disable(group_id)?
            }
        };
        for m in again {
            self.emit(Event::Message { group_id, message: m });
        }
        let group = self.db().group(group_id)?;
        self.emit(Event::Group { group: group.clone() });
        self.wake.notify_one();
        Ok(group)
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
        let (msg, lead, revived) = self.db().receive_relay(group_id, &sender, text, &extra, receipt)?;
        self.emit(Event::Message { group_id, message: msg.clone() });
        self.deliver_live(group_id, &[Seat::desk(lead)]);
        if let Some(m) = &revived {
            self.emit_member(m);
        }
        self.wake.notify_one();
        Ok(msg)
    }

    /// Hands routed messages to members whose running turn takes input, so they see them now
    /// rather than next turn: claimed by that run (settled with it) and marked read. A turn that
    /// has just ended refuses them, and they stay pending for the next one.
    pub fn deliver_live(&self, group_id: i64, seats: &[Seat]) {
        // handing over: what arrives now waits for the next daemon, which hands it to the turns it
        // follows on (a message in flight to a turn left behind would be lost)
        if self.draining() {
            return;
        }
        for &seat in seats {
            let target = {
                let running = self.running.lock().unwrap_or_else(|e| e.into_inner());
                running
                    .get(&seat)
                    .and_then(|h| Some((h.run_id, h.input.clone()?, h.hooks.is_some(), h.read_upto.clone())))
            };
            let Some((run_id, tx, reports, read_upto)) = target else { continue };
            let result = (|| -> Result<Option<Member>> {
                let db = self.db();
                let messages = db.pending(seat)?;
                if messages.is_empty() {
                    return Ok(None);
                }
                let ids: Vec<i64> = messages.iter().map(|m| m.id).collect();
                db.claim_ids(seat.member, run_id, &ids)?;
                if tx.send(crate::prompts::live(&messages)).is_err() {
                    db.unclaim_ids(run_id, &ids)?;
                    return Ok(None);
                }
                let upto = db.max_message_id(group_id)?;
                if reports {
                    // read once the member takes it in (its next prompt), not when it reaches the inbox
                    read_upto.fetch_max(upto, std::sync::atomic::Ordering::SeqCst);
                    return Ok(None);
                }
                db.advance_cursor(seat, upto)?;
                Ok(Some(db.member_at(seat)?))
            })();
            match result {
                Ok(Some(member)) => self.emit_member(&member),
                Ok(None) => {}
                Err(e) => eprintln!("quattro: delivering to a running turn: {e:#}"),
            }
        }
    }

    /// A report from a member's Claude Code session (its hooks): passed on to the member's running
    /// turn; a prompt the session takes marks what was handed to it as read.
    pub fn claude_hook(&self, seat: Seat, event: serde_json::Value) {
        let Some((tx, read_upto)) = self
            .running
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&seat)
            .and_then(|h| Some((h.hooks.clone()?, h.read_upto.clone())))
        else {
            return; // no turn running: nothing waits on it (a session finishing after a stop)
        };
        if event["hook_event_name"] == "UserPromptSubmit" {
            let upto = read_upto.swap(0, std::sync::atomic::Ordering::SeqCst);
            if upto > 0 {
                let member = (|| -> Result<Member> {
                    let db = self.db();
                    db.advance_cursor(seat, upto)?;
                    db.member_at(seat)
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

    /// A note for the group's lead only, which wakes it in that topic (crate::alerts).
    pub fn note_to_lead(&self, group_id: i64, topic: i64, text: &str) {
        let lead = match self.db().lead(group_id) {
            Ok(l) => l.name,
            Err(_) => return,
        };
        let extra = MessageExtra { note: true, topic, ..MessageExtra::default() };
        if let Err(e) = self.post_waking(group_id, SYSTEM, text, &extra, &[&lead]) {
            eprintln!("quattro: a note to the lead failed: {e:#}");
        }
    }

    /// A notice that wakes the members it is for.
    pub fn notify(&self, group_id: i64, notice: crate::coded::Notice, to: &[&str]) {
        self.notify_in(group_id, 0, notice, to);
    }

    /// A notice about a card, in the card's topic.
    fn notify_card(&self, group_id: i64, card: &Card, notice: crate::coded::Notice, to: &[&str]) {
        self.notify_in(group_id, card.parent.unwrap_or(card.id), notice, to);
    }

    /// A notice in a topic (0: the desk), waking the members it is for there.
    pub fn notify_in(&self, group_id: i64, topic: i64, notice: crate::coded::Notice, to: &[&str]) {
        let extra = MessageExtra { meta: Some(notice.meta()), topic, ..MessageExtra::default() };
        if let Err(e) = self.post_waking(group_id, SYSTEM, &notice.text, &extra, to) {
            eprintln!("quattro: posting a system message failed: {e:#}");
        }
    }

    /// What a member has not seen yet (the newest from others, within [`READ_BYTES`] of text); marks
    /// it seen and its routed messages read (Store::read_upto). Returns how many were left out too: all older than the
    /// first returned, found with `quattro read --before`.
    pub fn read_unseen(&self, seat: Seat, limit: i64) -> Result<(Vec<Message>, i64)> {
        let db = self.db();
        let m = db.member_at(seat)?;
        let msgs = db.unseen(&m, limit, READ_BYTES)?;
        let total = db.count_unseen(&m)?;
        let upto = db.max_message_id(m.group_id)?;
        db.advance_cursor(seat, upto)?;
        db.read_upto(seat, upto)?;
        Ok((msgs.clone(), total - msgs.len() as i64))
    }

    // ------------------------------------------------------------ library

    /// The group's library folder (crate::library).
    pub fn library_dir(&self, group_id: i64) -> PathBuf {
        crate::library::dir(&self.cfg.home, group_id)
    }

    /// The boss or one of the group's members (who may change the library).
    pub(crate) fn check_writer(&self, group_id: i64, by: &str) -> Result<()> {
        if by != BOSS && !self.db().members(group_id)?.iter().any(|m| m.name == by) {
            bail!("{by:?} is not in this group");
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
            crate::library::Change::Same => return Ok(doc),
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
        self.emit(Event::Library { group_id });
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
        self.emit(Event::Library { group_id });
    }

    /// The library lines a member's wake-up carries: the whole index when its session is new (or it
    /// has never looked), else the documents changed since it last looked; marks it looked now.
    pub fn library_for_wake(&self, m: &Member) -> Option<String> {
        let seen = self.db().library_seen(m.seat()).ok().flatten();
        let docs = crate::library::index(&self.library_dir(m.group_id)).ok()?;
        self.library_looked(m.seat());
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
    /// as changed starts from now.
    pub fn library_looked(&self, seat: Seat) {
        if let Err(e) = self.db().set_library_seen(seat, chrono::Utc::now().timestamp_millis()) {
            eprintln!("quattro: marking the library seen: {e:#}");
        }
    }

    // ------------------------------------------------------------ members

    pub fn member(&self, group_id: i64, name: &str) -> Result<Member> {
        self.db().member_by_name(group_id, name)
    }

    /// Adds a member. Only the lead (or the boss) may recruit.
    pub fn recruit(&self, group_id: i64, by: &str, name: &str, cfg: MemberConfig) -> Result<Member> {
        self.require_lead_or_boss(group_id, by)?;
        if !valid_name(name) {
            return Err(coded(
                "member_name_invalid",
                json!({ "name": name }),
                format!("invalid name {name:?}: lowercase letters, digits, '-' or '_', starting with a letter"),
            ));
        }
        check_engine(cfg.engine.as_deref())?;
        let m = {
            let db = self.db();
            if db.member_by_name(group_id, name).is_ok() {
                return Err(coded(
                    "member_name_taken",
                    json!({ "name": name }),
                    format!("there already is a member named {name}"),
                ));
            }
            if db.group(group_id)?.topics_on {
                check_topics_engine(name, cfg.engine.as_deref().unwrap_or(""))?;
            }
            db.create_member(group_id, name, false, &cfg)?
        };
        self.emit_member(&m);
        self.system_message(
            group_id,
            crate::coded::Notice::member_joined(by, &m.name, &m.engine, m.model.as_deref(), &m.role),
        );
        Ok(m)
    }

    pub fn dismiss(&self, group_id: i64, by: &str, name: &str) -> Result<()> {
        self.require_lead_or_boss(group_id, by)?;
        let m = self.member(group_id, name)?;
        if m.is_lead {
            return Err(coded("lead_not_dismissable", json!({}), "the lead cannot be dismissed"));
        }
        // what it leaves behind goes to the lead (with how to undo it); its temp folder goes
        let left = self.open_leftovers(group_id, &m);
        if !left.is_empty() {
            let lead = self.db().lead(group_id)?.name;
            self.notify(group_id, crate::coded::Notice::leftovers_on_dismiss(&m.name, &lead, &left), &[&lead]);
        }
        for s in self.db().seats(m.id)? {
            let _ = std::fs::remove_dir_all(crate::leftovers::temp_dir(&self.cfg.home, s.seat()));
        }
        // a turn it is on ends without a word: not a failure, not its state (it may come back)
        for (_, h) in self.running.lock().unwrap_or_else(|e| e.into_inner()).iter().filter(|(s, _)| s.member == m.id) {
            h.dismissed.store(true, std::sync::atomic::Ordering::SeqCst);
        }
        self.stop(m.id, None);
        self.forget_all(m.id);
        self.db().remove_member(m.id, by)?;
        // its wake-ups go with it
        self.db().delete_wakeups_of(m.id)?;
        self.emit(Event::MemberRemoved { group_id, name: m.name.clone() });
        self.system_message(group_id, crate::coded::Notice::member_left(by, &m.name));
        Ok(())
    }

    /// The group's dismissed members, with whether each would come back remembering its work.
    pub fn former(&self, group_id: i64) -> Result<Vec<crate::model::FormerMember>> {
        let mut former = self.db().former_members(group_id)?;
        for f in &mut former {
            f.memory = crate::engine::has_conversation(&f.member);
        }
        Ok(former)
    }

    /// Brings a dismissed member back as it was: same id, role, setup and conversation (when its
    /// engine still has it; else it starts a fresh one, and the notice says so). Lead or boss.
    pub fn rejoin(&self, group_id: i64, by: &str, id: i64) -> Result<Member> {
        self.require_lead_or_boss(group_id, by)?;
        let m = {
            let db = self.db();
            if db.group(group_id)?.topics_on {
                let m = db.member(id)?;
                check_topics_engine(&m.name, &m.engine)?;
            }
            let m = db.restore_member(group_id, id)?;
            if m.session_id.is_some() && !crate::engine::has_conversation(&m) {
                db.set_session(m.seat(), None)?;
            }
            db.member(m.id)?
        };
        self.emit_member(&m);
        let memory = m.session_id.is_some();
        self.system_message(group_id, crate::coded::Notice::member_rejoined(by, &m.name, memory));
        Ok(m)
    }

    pub fn configure(&self, group_id: i64, name: &str, cfg: MemberConfig) -> Result<Member> {
        if cfg.engine.is_some() {
            check_engine(cfg.engine.as_deref())?;
        }
        let m = self.member(group_id, name)?;
        if let Some(engine) = cfg.engine.as_deref()
            && self.db().group(group_id)?.topics_on
        {
            check_topics_engine(name, engine)?;
        }
        let m = self.db().configure_member(m.id, &cfg)?;
        self.emit_member(&m);
        Ok(m)
    }

    /// The engine may drop what it keeps for each of the member's conversations.
    fn forget_all(&self, member_id: i64) {
        for s in self.db().seats(member_id).unwrap_or_default() {
            forget_session(&s);
        }
    }

    /// The member's conversations a command is for: one topic's, or all of them.
    fn seats_in(&self, member_id: i64, topic: Option<i64>) -> Result<Vec<Member>> {
        let db = self.db();
        match topic {
            Some(t) => Ok(vec![db.member_at(Seat::new(member_id, t))?]),
            None => db.seats(member_id),
        }
    }

    /// Forgets the member's conversation (in one topic, or all); its next turn there starts fresh.
    pub fn reset_session(&self, group_id: i64, name: &str, topic: Option<i64>) -> Result<Member> {
        let m = self.member(group_id, name)?;
        for s in self.seats_in(m.id, topic)? {
            forget_session(&s);
            self.db().set_session(s.seat(), None)?;
        }
        let m = self.db().member(m.id)?;
        self.emit_member(&m);
        Ok(m)
    }

    /// Lets a failed or stopped member run its pending messages again.
    pub fn retry(&self, group_id: i64, name: &str, topic: Option<i64>) -> Result<Member> {
        let m = self.member(group_id, name)?;
        for s in self.seats_in(m.id, topic)?.iter().filter(|s| s.status != "working") {
            self.db().set_status(s.seat(), "idle", "")?;
        }
        let m = self.db().member(m.id)?;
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
    pub fn reload(&self, group_id: i64, by: &str, name: Option<&str>, topic: i64) -> Result<Member> {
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
        // for itself: the conversation it asks from; asked by the lead: all of them
        let seat = Seat::new(m.id, topic);
        if !own {
            for s in self.seats_in(m.id, None)? {
                self.db().request_reload(s.seat(), false)?;
            }
            return Ok(m);
        }
        self.db().request_reload(seat, true)?;
        // asked outside a turn of its own: woken now
        let running = self.running.lock().unwrap_or_else(|e| e.into_inner()).contains_key(&seat);
        if !running && self.db().take_reload_wake(seat)? {
            self.notify_in(group_id, topic, crate::coded::Notice::reloaded(&m.name), &[&m.name]);
        }
        Ok(m)
    }

    /// Asks the member's running turns to stop (in one topic, or all); false when none runs.
    pub fn stop(&self, member_id: i64, topic: Option<i64>) -> bool {
        let running = self.running.lock().unwrap_or_else(|e| e.into_inner());
        let mut any = false;
        for (_, h) in running.iter().filter(|(s, _)| s.member == member_id && topic.is_none_or(|t| t == s.topic)) {
            h.stop.notify_one();
            any = true;
        }
        any
    }

    fn require_lead_or_boss(&self, group_id: i64, by: &str) -> Result<()> {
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
        let procs = processes();
        let mut by_member = found(&procs, group_id, now);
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
            // (the desk's; a topic's is inside its own folder: Seat::dir)
            if let Some(t) = temp(&temp_dir(&self.cfg.home, m.seat())) {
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
            // (of several turns, the one that began first)
            running.iter().filter(|(s, _)| s.member == member.id).map(|(_, h)| h.run_id).min()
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
        let found =
            |pid: u32| -> Result<crate::leftovers::Found> {
                self.leftovers(group_id, None)?.into_iter().flat_map(|l| l.processes).find(|f| f.pid == pid).ok_or_else(
                    || anyhow!("no process {pid} left by this group's members (`quattro leftover` lists them)"),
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
                let n = crate::leftovers::stop(group_id, f.pid)?;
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
                let topic = app.db().topic_of_card(group_id, card).unwrap_or(0);
                app.notify_in(group_id, topic, notice, &[&member.name]);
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
        from_topic: i64,
    ) -> Result<Card> {
        if title.trim().is_empty() {
            bail!("the card needs a title");
        }
        let assignee = assignee.filter(|a| !a.is_empty());
        let mut handoff = None;
        let card = self.change_cards(group_id, |db| {
            let (card, message) =
                db.create_card(group_id, title.trim(), body, assignee, by, parent, after, from_topic)?;
            handoff = message;
            Ok(card)
        })?;
        if let Some(handoff) = handoff {
            self.emit(Event::Message { group_id, message: handoff.message });
            if let Some(member) = handoff.revived {
                self.emit_member(&member);
            }
            if let Some(seat) = handoff.recipient {
                self.deliver_live(group_id, &[seat]);
                self.wake.notify_one();
            }
        }
        Ok(card)
    }

    /// Changes a card as `by` asks. Only the lead and the boss (or `quattro merge`, as one of them)
    /// close a card: done is what frees the cards waiting on it, and the lead checks the work
    /// first. A card given to someone else wakes them, unless it still waits on other cards.
    pub fn update_card(&self, group_id: i64, by: &str, id: i64, patch: CardPatch) -> Result<Card> {
        if let Some(a) = patch.assignee.as_deref().filter(|a| !a.is_empty()) {
            self.member(group_id, a)?;
        }
        let lead = self.db().lead(group_id)?.name;
        let before = self.db().card(group_id, id)?;
        if patch.status.as_deref() == Some("done") && before.status != "done" && by != BOSS && by != lead {
            return Err(coded(
                "card_done_lead_only",
                json!({ "card": id, "lead": lead }),
                format!(
                    "only the lead closes a card: hand #card-{id} back to @{lead} (what you did, where, how you \
                     checked it); the lead moves it to done or runs quattro merge {id}"
                ),
            ));
        }
        let card = self.change_cards(group_id, |db| db.update_card(group_id, id, &patch))?;
        // given to someone else: they are told, once it can start (a card still waiting on others
        // tells its assignee when it is free)
        if let Some(to) = card.assignee.as_deref()
            && patch.assignee.is_some()
            && before.assignee.as_deref() != Some(to)
            && to != by
            && card.status != "done"
            && card.waiting_on.is_empty()
        {
            let notice = crate::coded::Notice::card_assigned(card.id, &card.title, to);
            self.notify_card(group_id, &card, notice, &[to]);
        }
        // started while its assignee works: that turn works on it (its tokens count for the card)
        if patch.status.as_deref() == Some("doing")
            && card.children.is_empty()
            && let Some(owner) = card.assignee.as_deref()
        {
            let member = self.member(group_id, owner)?;
            let seat = Seat::new(member.id, self.db().topic_of_card(group_id, card.id)?);
            let run = self.running.lock().unwrap_or_else(|e| e.into_inner()).get(&seat).map(|h| h.run_id);
            if let Some(run) = run.filter(|r| *r > 0) {
                self.db().set_run_card(run, Some(card.id))?;
            }
        }
        Ok(card)
    }

    /// Changes cards, then tells the app about every card that changed with it (a parent follows
    /// its subtasks; cards waiting on one that is done are free), and wakes whom it concerns:
    /// - a card done that was the last one another waited on: that card's assignee may start (no
    ///   assignee: the lead is told);
    /// - a parent done because its last subtask is: the lead checks the result.
    fn change_cards(&self, group_id: i64, change: impl FnOnce(&Store) -> Result<Card>) -> Result<Card> {
        let (before, card, after, lead) = {
            let db = self.db();
            let before = db.cards(group_id)?;
            let card = change(&db)?;
            (before, card, db.cards(group_id)?, db.lead(group_id)?.name)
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
        if self.db().group(group_id)?.topics_on {
            // a topic stays open until its lead closes it: told in the topic when its last subtask is done
            for c in after.iter().filter(|c| !c.children.is_empty() && c.status != "done") {
                let open = |id: &i64| after.iter().any(|k| k.id == *id && k.status != "done");
                if finished.iter().any(|d| d.parent == Some(c.id)) && !c.children.iter().any(open) {
                    let notice = crate::coded::Notice::topic_children_done(c.id, &c.title, &lead);
                    self.notify_card(group_id, c, notice, &[&lead]);
                }
            }
        } else {
            for done in finished.iter().filter(|c| !c.children.is_empty()) {
                let notice = crate::coded::Notice::card_children_done(done.id, &done.title, &lead);
                self.notify(group_id, notice, &[&lead]);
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
                let notice = crate::coded::Notice::card_ready(done.id, c.id, &c.title, who);
                self.notify_card(group_id, c, notice, &[who.unwrap_or(&lead)]);
            }
        }
        self.waiting_changed(group_id);
        Ok(card)
    }
}

/// A registered leftover's id (`3` or `#3`).
fn item_id(id: &str) -> Result<i64> {
    id.trim_start_matches('#')
        .parse()
        .map_err(|_| anyhow!("{id:?} is not a leftover id (a number, or p<PID> for a process)"))
}

fn check_engine(engine: Option<&str>) -> Result<()> {
    match engine {
        Some(e) if crate::model::ENGINES.contains(&e) => Ok(()),
        Some(e) => Err(coded(
            "engine_unknown",
            json!({ "engine": e }),
            format!("unknown engine {e:?} (use {})", crate::model::ENGINES.join(", ")),
        )),
        None => Err(coded(
            "engine_required",
            json!({}),
            format!("an engine is required ({})", crate::model::ENGINES.join(", ")),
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
        Ok(m) if m.is_dir() => Ok(shown),
        Ok(_) => Err(coded("dir_not_folder", json!({ "path": shown }), format!("this is not a folder: {shown}"))),
        Err(_) => Err(coded("dir_not_found", json!({ "path": shown }), format!("this folder does not exist: {shown}"))),
    }
}

/// A canonical path without Windows' `\\?\` prefix.
pub fn dunce(p: &std::path::Path) -> String {
    let s = p.to_string_lossy();
    s.strip_prefix(r"\\?\").unwrap_or(&s).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// #card-820: only the lead or the boss closes a card; a card given to someone wakes them.
    #[test]
    fn only_the_lead_closes_a_card_and_a_new_assignee_is_told() {
        let home = std::env::temp_dir().join(format!("quattro-card-guard-{}", std::process::id()));
        let cfg = Config {
            home: home.clone(),
            port: 0,
            max_running: 1,
            topics_per_member: 4,
            bin: PathBuf::new(),
            token: String::new(),
        };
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
        let card = |title: &str, after: &[i64]| app.create_card(g.id, "lead", title, "", None, None, after, 0).unwrap();
        let status = |s: &str| CardPatch { status: Some(s.into()), ..Default::default() };
        let assign = |to: &str| CardPatch { assignee: Some(to.into()), ..Default::default() };
        let told = |m: &Member| {
            app.db()
                .pending(Seat::desk(m.id))
                .unwrap()
                .iter()
                .filter(|x| x.meta.as_ref().is_some_and(|v| v["code"] == "card_assigned"))
                .count()
        };

        // done: a member is refused, with what to do instead; the lead and the boss may
        let a = card("a", &[]);
        app.update_card(g.id, "kai", a.id, status("doing")).unwrap();
        let refused = app.update_card(g.id, "kai", a.id, status("done")).unwrap_err();
        assert!(format!("{refused:#}").contains("hand #card-"), "{refused:#}");
        assert_eq!(app.db().card(g.id, a.id).unwrap().status, "doing");
        app.update_card(g.id, "lead", a.id, status("done")).unwrap();
        let b = card("b", &[]);
        app.update_card(g.id, BOSS, b.id, status("done")).unwrap();
        // a parent still follows its subtasks
        let parent = card("parent", &[]);
        let child = app.create_card(g.id, "lead", "child", "", None, Some(parent.id), &[], 0).unwrap();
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
        // taken by oneself: nobody to wake
        app.update_card(g.id, "mira", c.id, assign("mira")).unwrap();
        assert_eq!(told(&mira), 0);
        // still waiting on another card: told when it is free, not now
        let first = card("first", &[]);
        let later = card("later", &[first.id]);
        app.update_card(g.id, "lead", later.id, assign("kai")).unwrap();
        assert_eq!(told(&kai), 1);
        app.update_card(g.id, "lead", first.id, status("done")).unwrap();
        let ready = app.db().pending(Seat::desk(kai.id)).unwrap();
        assert!(ready.iter().any(|x| x.meta.as_ref().is_some_and(|v| v["code"] == "card_ready")), "{ready:?}");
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
        let file = tmp.join("f.txt");
        std::fs::write(&file, "x").unwrap();
        let code = |e: anyhow::Error| e.downcast_ref::<crate::coded::Coded>().map(|c| c.code);
        assert_eq!(code(project_dir(&file.to_string_lossy()).unwrap_err()), Some("dir_not_folder"));
        assert_eq!(code(project_dir(&tmp.join("nope").to_string_lossy()).unwrap_err()), Some("dir_not_found"));
        assert!(project_dir("  ").is_err());
        let _ = std::fs::remove_dir_all(&tmp);
    }

    fn member(name: &str, lead: bool) -> Member {
        Member {
            id: 0,
            group_id: 1,
            name: name.into(),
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
            topic: 0,
        }
    }

    fn names(v: Vec<&Member>) -> Vec<&str> {
        v.into_iter().map(|m| m.name.as_str()).collect()
    }

    fn handle(run_id: i64, input: Option<mpsc::UnboundedSender<String>>) -> RunHandle {
        RunHandle {
            stop: Arc::default(),
            run_id,
            lead: false,
            input,
            hooks: None,
            read_upto: Arc::default(),
            handoff: Arc::default(),
            dismissed: Arc::default(),
        }
    }

    #[test]
    fn handing_over_leaves_turns_that_can_go_on_and_waits_for_the_rest() {
        let home = std::env::temp_dir().join(format!("quattro-handover-{}", std::process::id()));
        std::fs::create_dir_all(&home).unwrap();
        let cfg = Config {
            home: home.clone(),
            port: 0,
            max_running: 16,
            topics_per_member: 4,
            bin: PathBuf::new(),
            token: String::new(),
        };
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
        app.running.lock().unwrap().insert(Seat::desk(lead.id), handle(lead_run.id, Some(tx)));
        app.hand_over();

        // the engine has not reported how to follow the turn on yet
        assert!(!app.leave_for_successor().unwrap());
        let h = app.running.lock().unwrap().get(&Seat::desk(lead.id)).map(|h| h.handoff.clone()).unwrap();
        *h.lock().unwrap() = Some(json!({ "session": "s1", "offset": 42, "working": true }));

        // a message for the lead now waits for the next daemon instead of going to this turn
        app.post(g.id, BOSS, "@lead one more thing", &MessageExtra::default()).unwrap();
        assert!(rx.try_recv().is_err());
        assert_eq!(app.db().pending(Seat::desk(lead.id)).unwrap().len(), 1);

        // an Antigravity turn cannot go on elsewhere: the handover waits for it
        let kai_run = app.db().create_run(&kai, "").unwrap();
        app.running.lock().unwrap().insert(Seat::desk(kai.id), handle(kai_run.id, None));
        *app.running.lock().unwrap()[&Seat::desk(kai.id)].handoff.lock().unwrap() = Some(json!({}));
        assert!(!app.leave_for_successor().unwrap());
        app.running.lock().unwrap().remove(&Seat::desk(kai.id));
        app.db().finish_run(kai_run.id, "ok", None).unwrap();

        assert!(app.leave_for_successor().unwrap());
        let left = app.db().take_handoffs().unwrap();
        assert_eq!(left.len(), 1);
        assert_eq!(left[0].1["engine"]["offset"], 42);
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn reloads_a_member_asks_for_itself_or_the_lead_asks_for() {
        let home = std::env::temp_dir().join(format!("quattro-reload-{}", std::process::id()));
        std::fs::create_dir_all(&home).unwrap();
        let cfg = Config {
            home: home.clone(),
            port: 0,
            max_running: 16,
            topics_per_member: 4,
            bin: PathBuf::new(),
            token: String::new(),
        };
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
        assert!(app.reload(g.id, "kai", Some("mira"), 0).is_err());
        // the lead reloads another: its next turn reloads, nobody is woken
        assert_eq!(app.reload(g.id, "lead", Some("mira"), 0).unwrap().name, "mira");
        assert!(app.db().pending(Seat::desk(mira.id)).unwrap().is_empty());
        assert!(app.db().take_reload(Seat::desk(mira.id)).unwrap());
        // a member for itself, outside a turn: woken now for a turn that reloads
        app.reload(g.id, "kai", None, 0).unwrap();
        let woken = app.db().pending(Seat::desk(kai.id)).unwrap();
        assert_eq!(woken.len(), 1);
        assert_eq!(woken[0].meta.as_ref().unwrap()["code"], "reloaded");
        assert!(app.db().take_reload(Seat::desk(kai.id)).unwrap());
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn routing() {
        let team = vec![member("lead", true), member("fe", false), member("be", false)];
        let s = |v: &[&str]| v.iter().map(|x| x.to_string()).collect::<Vec<_>>();
        assert_eq!(names(route(BOSS, &[], &team, false)), ["lead"]);
        assert_eq!(names(route(BOSS, &s(&["fe"]), &team, false)), ["fe"]);
        assert_eq!(names(route("fe", &[], &team, false)), Vec::<&str>::new());
        assert_eq!(names(route("fe", &s(&["boss"]), &team, false)), Vec::<&str>::new());
        assert_eq!(names(route("fe", &s(&["all"]), &team, false)), ["lead", "be"]);
        assert_eq!(names(route("fe", &s(&["fe", "be"]), &team, false)), ["be"]);
    }

    /// A group with a lead (claude) and kai, on a fresh app.
    fn team_app(tag: &str) -> (Arc<App>, Group, PathBuf) {
        let home = std::env::temp_dir().join(format!("quattro-{tag}-{}", std::process::id()));
        std::fs::create_dir_all(&home).unwrap();
        let cfg = Config {
            home: home.clone(),
            port: 0,
            max_running: 16,
            topics_per_member: 4,
            bin: PathBuf::new(),
            token: String::new(),
        };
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
        let pending = app.db().pending(Seat::desk(m.id)).unwrap();
        pending.iter().filter_map(|x| x.meta.as_ref()?.get("code")?.as_str().map(String::from)).collect()
    }

    fn set_status(app: &App, g: &Group, id: i64, status: &str) {
        app.update_card(g.id, BOSS, id, CardPatch { status: Some(status.into()), ..Default::default() }).unwrap();
    }

    #[test]
    fn the_last_dependency_done_wakes_the_next_owner_once() {
        let (app, g, home) = team_app("deps");
        let a1 = app.create_card(g.id, "lead", "a1", "", None, None, &[], 0).unwrap();
        let a2 = app.create_card(g.id, "lead", "a2", "", None, None, &[], 0).unwrap();
        let b = app.create_card(g.id, "lead", "b", "", Some("kai"), None, &[a1.id, a2.id], 0).unwrap();
        let c = app.create_card(g.id, "lead", "c", "", None, None, &[a2.id], 0).unwrap();
        let mut events = app.subscribe();

        set_status(&app, &g, a1.id, "done");
        assert!(woken_by(&app, &g, "kai").is_empty(), "b still waits on a2");
        set_status(&app, &g, a2.id, "done");
        assert_eq!(woken_by(&app, &g, "kai"), ["card_ready"]);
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
        assert_eq!(woken_by(&app, &g, "kai").len(), 1);
        let _ = std::fs::remove_dir_all(home);
    }

    #[test]
    fn a_parent_done_tells_the_lead_and_frees_what_waits_on_it() {
        let (app, g, home) = team_app("parent");
        let p = app.create_card(g.id, "lead", "goal", "", None, None, &[], 0).unwrap();
        let k1 = app.create_card(g.id, "lead", "k1", "", Some("kai"), Some(p.id), &[], 0).unwrap();
        let k2 = app.create_card(g.id, "lead", "k2", "", Some("kai"), Some(p.id), &[k1.id], 0).unwrap();
        let next = app.create_card(g.id, "lead", "next", "", Some("kai"), None, &[p.id], 0).unwrap();
        set_status(&app, &g, k1.id, "done");
        assert_eq!(woken_by(&app, &g, "kai"), ["card_assigned", "card_ready"], "k2 can start");
        assert!(woken_by(&app, &g, "lead").is_empty());
        set_status(&app, &g, k2.id, "done");
        assert_eq!(app.db().card(g.id, p.id).unwrap().status, "done");
        assert_eq!(woken_by(&app, &g, "lead"), ["card_children_done"]);
        assert_eq!(woken_by(&app, &g, "kai"), ["card_assigned", "card_ready", "card_ready"], "then `next`");
        assert!(app.db().card(g.id, next.id).unwrap().waiting_on.is_empty());
        let _ = std::fs::remove_dir_all(home);
    }

    #[test]
    fn ready_assignments_post_the_allocated_id_and_only_wake_the_owner() {
        let (app, g, home) = team_app("assign");
        let kai = app.member(g.id, "kai").unwrap();
        app.db().set_status(Seat::desk(kai.id), "stopped", "").unwrap();
        let prerequisite = app.create_card(g.id, "lead", "prep", "", None, None, &[], 0).unwrap();
        set_status(&app, &g, prerequisite.id, "done");
        let card =
            app.create_card(g.id, "lead", "review @lead @all", "", Some("kai"), None, &[prerequisite.id], 0).unwrap();
        let pending = app.db().pending(Seat::desk(kai.id)).unwrap();
        assert_eq!(pending.len(), 1);
        assert_eq!(pending[0].text, format!("@kai #card-{} review @lead @all", card.id));
        assert_eq!(pending[0].mentions, ["kai"]);
        assert_eq!(app.member(g.id, "kai").unwrap().status, "idle");
        assert!(woken_by(&app, &g, "lead").is_empty());
        let own = app.create_card(g.id, "kai", "my follow-up", "", Some("kai"), None, &[], 0).unwrap();
        assert_eq!(app.db().pending(Seat::desk(kai.id)).unwrap().len(), 1);
        let last = app.db().max_message_id(g.id).unwrap();
        assert_eq!(app.db().message(g.id, last).unwrap().text, format!("@kai #card-{} my follow-up", own.id));
        assert!(app.create_card(g.id, "lead", "invalid", "", Some("nobody"), None, &[], 0).is_err());
        assert_eq!(app.db().max_message_id(g.id).unwrap(), last);
        let _ = std::fs::remove_dir_all(home);
    }

    #[test]
    fn bringing_back_says_whether_the_member_remembers() {
        let home = std::env::temp_dir().join(format!("quattro-rejoin-{}", std::process::id()));
        std::fs::create_dir_all(&home).unwrap();
        let cfg = Config {
            home: home.clone(),
            port: 0,
            max_running: 16,
            topics_per_member: 4,
            bin: PathBuf::new(),
            token: String::new(),
        };
        let app = App::new(cfg, Store::memory());
        let g = app.create_group("demo", &home.to_string_lossy(), MemberConfig::default()).unwrap();
        let codex = MemberConfig { engine: Some("codex".into()), role: Some("x".into()), ..Default::default() };
        let claude = MemberConfig { engine: Some("claude".into()), ..Default::default() };
        let cx = app.recruit(g.id, BOSS, "cx", codex).unwrap();
        let cl = app.recruit(g.id, BOSS, "cl", claude).unwrap();
        app.db().set_session(Seat::desk(cx.id), Some("thread-1")).unwrap();
        // a Claude session whose transcript is gone (none exists for this id)
        app.db().set_session(Seat::desk(cl.id), Some("00000000-gone")).unwrap();
        app.db().remove_member(cx.id, "lead").unwrap();
        app.db().remove_member(cl.id, "lead").unwrap();

        let former = app.former(g.id).unwrap();
        let memory = |n: &str| former.iter().find(|f| f.member.name == n).unwrap().memory;
        assert!(memory("cx") && !memory("cl"));

        assert!(app.rejoin(g.id, "cx", cl.id).is_err(), "only the lead or the boss");
        let back = app.rejoin(g.id, "lead", cx.id).unwrap();
        assert_eq!(back.session_id.as_deref(), Some("thread-1"));
        let back = app.rejoin(g.id, BOSS, cl.id).unwrap();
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
    /// A member's wake-up lists the whole library once (new session), then only what changed since
    /// it last looked; every change is told in the chat, and only the group's own people make them.
    #[tokio::test]
    async fn a_library_batch_emits_one_notice_only_on_success() {
        let home = tempfile::tempdir().unwrap();
        let cfg = Config {
            home: home.path().into(),
            port: 0,
            max_running: 1,
            topics_per_member: 4,
            bin: Default::default(),
            token: String::new(),
        };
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
        let cfg = Config {
            home: home.clone(),
            port: 0,
            max_running: 16,
            topics_per_member: 4,
            bin: PathBuf::new(),
            token: String::new(),
        };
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
        app.db().set_session(Seat::desk(otto.id), Some("s1")).unwrap();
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
    /// Registered leftovers: kept with a reason or cleared; a card done while its assignee still has
    /// one wakes the assignee; a dismissed member's go to the lead.
    #[tokio::test(flavor = "multi_thread")]
    async fn leftovers_are_named_when_a_card_is_done_and_on_dismissal() {
        let home = std::env::temp_dir().join(format!("quattro-leftovers-{}", std::process::id()));
        std::fs::create_dir_all(&home).unwrap();
        let cfg = Config {
            home: home.clone(),
            port: 0,
            max_running: 16,
            topics_per_member: 4,
            bin: PathBuf::new(),
            token: String::new(),
        };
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
        let card = app.create_card(g.id, "lead", "t", "", Some("otto"), None, &[], 0).unwrap();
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
        let tmp = crate::leftovers::temp_dir(&home, Seat::desk(app.member(g.id, "otto").unwrap().id));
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

    /// A running turn, as the scheduler keeps it (only what posting looks at).
    fn running(app: &App, member: &Member) -> i64 {
        let run = app.db().create_run(member, "").unwrap();
        let h = RunHandle {
            stop: Arc::default(),
            run_id: run.id,
            lead: member.is_lead,
            input: None,
            hooks: None,
            read_upto: Arc::default(),
            handoff: Arc::default(),
            dismissed: Arc::default(),
        };
        app.running.lock().unwrap().insert(Seat::desk(member.id), h);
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
        assert_eq!(app.post(g.id, "kai", "working", &x).unwrap().run_id, Some(run));
        assert_eq!(app.post(g.id, BOSS, "@kai hi", &x).unwrap().run_id, None);
        assert_eq!(app.post(g.id, "lead", "@kai ok", &x).unwrap().run_id, None, "not someone else's turn");
        app.running.lock().unwrap().remove(&Seat::desk(kai.id));
        assert_eq!(app.post(g.id, "kai", "after", &x).unwrap().run_id, None);
        let _ = std::fs::remove_dir_all(home);
    }

    /// A card started while its assignee works is that turn's card; a card counts the tokens of its
    /// turns, and a parent its subtasks' too.
    #[test]
    fn a_card_counts_the_turns_that_worked_on_it() {
        let (app, g, home) = team_app("card-usage");
        let kai = app.member(g.id, "kai").unwrap();
        let parent = app.create_card(g.id, "lead", "feature", "", Some("lead"), None, &[], 0).unwrap();
        let card = app.create_card(g.id, "lead", "part", "", Some("kai"), Some(parent.id), &[], 0).unwrap();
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
        let none = app.create_card(g.id, "lead", "untouched", "", None, None, &[], 0).unwrap();
        assert_eq!(app.db().card(g.id, none.id).unwrap().usage, None);
        let _ = std::fs::remove_dir_all(home);
    }
}
