//! Chat and message actions: posting, routing, decisions, live delivery, notices and reading.

use anyhow::{Context, Result, bail};
use serde_json::json;
use std::sync::PoisonError;

use super::App;
use crate::coded::coded;
use crate::model::{ALL, BOSS, Card, Event, Group, Member, Message, MessageKind, SYSTEM, parse_mentions};
use crate::store::{MessageExtra, Store, Told};

/// Text one `quattro read` returns at most (the CLI reads an answer up to 64 MiB: room for JSON
/// escaping); older unseen messages are left for `quattro read --before`.
pub const READ_BYTES: usize = 4 << 20;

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
        let (text, extra) = self.prepare_post(group_id, sender, text, extra)?;
        let outcome = self.store_post(group_id, sender, &text, &extra, notify, original)?;
        let msg = outcome.msg.clone();
        self.broadcast_post(outcome, extra.note);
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
        // (merged into another: that one takes it; a thread where nobody works any more: its project's
        // main chat, so it is not lost)
        let group_id = self.db().goes_on_in(group_id)?;
        let group_id = match self.parent_project_id(group_id) {
            Some(project_id) if self.db().check_open(group_id).is_err() => project_id,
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
            return crate::daemon::pause::said(self);
        }
        for &id in member_ids {
            let target = {
                let running = self.running.lock().unwrap_or_else(PoisonError::into_inner);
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
                let mail = crate::engine::Mail { text: crate::work::prompts::live(&messages), ids: ids.clone(), upto };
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
            .unwrap_or_else(PoisonError::into_inner)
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

    /// A note for the group's lead only, which wakes it (crate::work::alerts).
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

    /// A notice is saved ([`Store::tell`]): the app hears of it, and whom it is for.
    pub(crate) fn told(&self, t: Told) {
        let group_id = t.msg.group_id;
        self.emit(Event::Message { group_id, message: t.msg });
        self.deliver_live(group_id, &t.to);
        for m in &t.woken {
            self.emit_member(m);
        }
        self.wake.notify_one();
    }

    /// What a member has not seen yet (the newest from others, within [`READ_BYTES`] of text); marks
    /// it seen and its routed messages read (Store::read_upto). Returns how many were left out too: all older than the
    /// first returned, found with `quattro read --before`. What came along unread from a thread merged into
    /// this one is all among them: it is in no page of this chat.
    pub fn read_unseen(&self, member_id: i64, limit: i64) -> Result<(Vec<Message>, i64)> {
        let db = self.db();
        let m = db.member(member_id)?;
        let msgs = db.unseen(m.group_id, m.cursor, &m.name, limit, READ_BYTES)?;
        let mut came = db.pending(m.id)?;
        came.retain(|p| p.group_id != m.group_id);
        let total = db.count_unseen(m.group_id, m.cursor, &m.name)?;
        let upto = db.max_message_id(m.group_id)?;
        db.advance_cursor(m.id, upto)?;
        let ids: Vec<i64> = came.iter().map(|p| p.id).collect();
        db.read_upto(m.id, upto, &ids)?;
        let left = total - i64::try_from(msgs.len())?;
        came.extend(msgs);
        came.sort_by_key(|p| p.id);
        Ok((came, left))
    }

    fn prepare_post(
        &self,
        group_id: i64,
        sender: &str,
        text: &str,
        extra: &MessageExtra,
    ) -> Result<(String, MessageExtra)> {
        let mut extra = extra.clone();
        // the sender's own turn in progress, if it is a member working now (never an older turn)
        if sender != BOSS && sender != SYSTEM {
            let member = self.db().members(group_id)?.into_iter().find(|m| m.name == sender).map(|m| m.id);
            let running = self.running.lock().unwrap_or_else(PoisonError::into_inner);
            extra.run_id = member.and_then(|id| running.get(&id)).map(|h| h.run_id).filter(|id| *id > 0);
        }
        let mut text = text.trim().to_string();
        // local files the text links to are kept with the group and the links pointed at the
        // copies, before a decision's prompt is taken from it (the app renders the prompt)
        if !extra.remote {
            let cwd = self.db().group(group_id)?.cwd;
            text = crate::files::attachments::embed(&text, std::path::Path::new(&cwd))?;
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
        if text.is_empty() && extra.attachments.is_empty() {
            return Err(coded("message_empty", json!({}), "empty message"));
        }
        Ok((text, extra))
    }

    fn store_post(
        &self,
        group_id: i64,
        sender: &str,
        text: &str,
        extra: &MessageExtra,
        notify: &[&str],
        original: Option<&Message>,
    ) -> Result<PostOutcome> {
        let db = self.db();
        let (group_id, members) = check_post_access(&db, group_id, sender, extra)?;
        let mentions = resolve_mentions(&db, group_id, sender, text, extra, &members, notify)?;
        let about = if extra.ask { crate::work::asked_on(&db, group_id, sender, extra.card)? } else { None };
        let mut extra = extra.clone();
        apply_im_meta(&db, group_id, sender, &members, &mut extra)?;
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
        if plan.as_ref().is_some_and(|p| p.reached) && text.is_empty() {
            bail!("say in one line what came of it");
        }
        if let Some(p) = &plan {
            let mut meta = extra.meta.take().unwrap_or_else(|| json!({}));
            meta["step"] = serde_json::to_value(&p.said)?;
            if !extra.facts.is_empty() {
                meta["facts"] = json!(extra.facts);
            }
            extra.meta = Some(meta);
        }
        let kind = message_kind(sender, &extra);
        // (a question to the boss, or the boss's answer, changes the card it is about)
        let asked = (extra.ask || sender == BOSS).then(|| db.asked_cards(group_id)).transpose()?;
        // Commit the copy, both directions of the move and its deliveries before waking anyone.
        let moving = original.map(|source| db.begin_move(source, &here)).transpose()?;
        let waking = (!extra.wakeups.is_empty()).then(|| db.begin_wakeups(&extra.wakeups)).transpose()?;
        let msg = db.insert_message(group_id, sender, text, &mentions, kind, &extra)?;
        let mut asked = asked.map(|a| db.asked_since(group_id, &a)).transpose()?.unwrap_or_default();
        if sender == BOSS {
            crate::work::answered(&db, &mut asked)?;
        }
        let group = if sender == BOSS {
            db.reset_chain(group_id)?;
            Some(db.group(group_id)?)
        } else {
            None
        };
        let reached = plan.as_ref().is_some_and(|p| p.reached);
        let about_card = plan.as_ref().and_then(|p| p.card.as_ref()).map(|(id, _)| *id).or(about);
        let before = about_card.map(|_| db.cards(group_id)).transpose()?;
        let step = plan.as_ref().map(|p| crate::work::carry_out(&db, p, &msg)).transpose()?.flatten();
        // (so the answer does not put the card back among those nobody has begun)
        let asks_on = about.map(|id| crate::work::begin(&db, sender, db.card(group_id, id)?)).transpose()?;
        for card in step.iter().chain(&asks_on) {
            db.turn_does(group_id, sender, card, false)?;
        }
        let changed = match before {
            Some(before) => super::tasks::changed_cards(&before, &db.cards(group_id)?),
            None => vec![],
        };
        let plan_to = plan.as_ref().map(|p| p.to.as_slice());
        let (woken, routed) = route_deliveries(&db, &here, &members, &msg, &extra, plan_to)?;
        let moved = match moving {
            Some((tx, source)) => {
                let left = crate::work::link_move(&db, source, &msg)?;
                tx.commit()?;
                Some(left)
            }
            None => None,
        };
        if let Some(tx) = waking {
            for claim in &extra.wakeups {
                db.record_wakeup(&claim.was, &msg)?;
            }
            tx.commit()?;
        }
        Ok(PostOutcome { msg, woken, group, routed, step, changed, asked, moved, reached })
    }

    fn broadcast_post(&self, outcome: PostOutcome, note: bool) {
        let group_id = outcome.msg.group_id;
        // (an answer of the boss's ends a wait before the asker's next turn, which may be long in coming)
        let waits = outcome.step.is_some() || outcome.msg.sender == BOSS || outcome.msg.kind == MessageKind::Ask;
        if let Some(message) = outcome.moved {
            self.emit(Event::Message { group_id: message.group_id, message });
        }
        // a note is for its members only: the app never shows it (crate::work::alerts)
        if !note {
            self.emit(Event::Message { group_id, message: outcome.msg.clone() });
        }
        for card in outcome.asked {
            self.emit(Event::Card { group_id, card });
        }
        if let Some(card) = outcome.step
            && card.open.as_ref().is_some_and(|o| o.kind == crate::model::SaidKind::Finished)
        {
            self.emit(Event::HandedBack { group_id, card: card.id, member: outcome.msg.sender.clone() });
        }
        self.emit_cards(outcome.changed);
        if outcome.reached {
            self.thread_done(group_id);
        }
        self.deliver_live(group_id, &outcome.routed);
        for m in &outcome.woken {
            self.emit_member(m);
        }
        if let Some(g) = outcome.group {
            self.emit(Event::Group { group: g });
        }
        // after the woken members' events, which were read before this
        if waits {
            self.waiting_changed(group_id);
        }
        self.wake.notify_one();
    }
}

struct PostOutcome {
    msg: Message,
    woken: Vec<Member>,
    group: Option<Group>,
    routed: Vec<i64>,
    step: Option<Card>,
    /// `step`, and the cards that changed with it.
    changed: Vec<Card>,
    asked: Vec<Card>,
    moved: Option<Message>,
    reached: bool,
}

fn message_kind(sender: &str, extra: &MessageExtra) -> MessageKind {
    if extra.note {
        MessageKind::Note
    } else if sender == SYSTEM {
        MessageKind::System
    } else if extra.ask {
        MessageKind::Ask
    } else {
        MessageKind::Chat
    }
}

fn check_post_access(db: &Store, group_id: i64, sender: &str, extra: &MessageExtra) -> Result<(i64, Vec<Member>)> {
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
        crate::files::attachments::check_own(&extra.attachments, std::path::Path::new(&cwd))?;
    }
    let members = db.members(group_id)?;
    if sender != BOSS && sender != SYSTEM && !members.iter().any(|m| m.name == sender) {
        bail!("{sender:?} is not in this project");
    }
    Ok((group_id, members))
}

fn resolve_mentions(
    db: &Store,
    group_id: i64,
    sender: &str,
    text: &str,
    extra: &MessageExtra,
    members: &[Member],
    notify: &[&str],
) -> Result<Vec<String>> {
    let known = |n: &String| n == BOSS || n == ALL || members.iter().any(|m| &m.name == n);
    // (who was renamed is still reached by the earlier name)
    let now = |n: String| if known(&n) { Some(n) } else { db.member_by_name(group_id, &n).ok().map(|m| m.name) };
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
                if db.group(group_id)?.project_id.is_some() { "who answers for this thread" } else { "the lead" };
            bail!("only {who}, {what}, asks the boss for a decision; bring it to @{who}");
        }
        if !mentions.iter().any(|n| n == BOSS) {
            mentions.insert(0, BOSS.to_string());
        }
    }
    Ok(mentions)
}

fn apply_im_meta(db: &Store, group_id: i64, sender: &str, members: &[Member], extra: &mut MessageExtra) -> Result<()> {
    if !extra.im {
        return Ok(());
    }
    // only the lead reaches the boss on the group's IM channel; the push is marked on the message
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
    Ok(())
}

fn route_deliveries(
    db: &Store,
    here: &Group,
    members: &[Member],
    msg: &Message,
    extra: &MessageExtra,
    plan_to: Option<&[String]>,
) -> Result<(Vec<Member>, Vec<i64>)> {
    let sender = msg.sender.as_str();
    let mut woken = vec![];
    let mut routed = vec![];
    let mut targets = route(sender, &msg.mentions, members);
    // (whom it also names hears of it as of any sentence)
    let mut named = vec![];
    if let Some(to) = plan_to {
        (targets, named) = members
            .iter()
            .filter(|m| to.contains(&m.name) || targets.iter().any(|t| t.id == m.id))
            .partition(|m| to.contains(&m.name));
    }
    // moved here: the thread's owner answers for it, whoever it names
    if extra.meta.as_ref().is_some_and(|m| m.get("moved_from").is_some())
        && let Some(lead) = members.iter().find(|m| m.is_lead)
        && !targets.iter().any(|t| t.id == lead.id)
    {
        targets.push(lead);
    }
    let held = crate::work::holds(db, here, members, sender)?
        .then(|| (chrono::Utc::now() + crate::work::HELD).timestamp_millis());
    // from an IM the boss talks to the lead: a member it names gets it too, the lead always
    if sender == BOSS
        && extra.meta.as_ref().is_some_and(|m| m.get("via").is_some())
        && let Some(lead) = members.iter().find(|m| m.is_lead)
        && !targets.iter().any(|t| t.id == lead.id)
    {
        targets.push(lead);
    }
    let at_once = plan_to.is_some() || extra.ask;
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
    Ok((woken, routed))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app::tests::{running, team_app};
    use crate::tasks::CardStatus;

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
            retry: None,
            tokens_total: None,
            last_turn_at: None,
        }
    }

    fn names(v: Vec<&Member>) -> Vec<&str> {
        v.into_iter().map(|m| m.name.as_str()).collect()
    }

    #[test]
    fn routing() {
        let team = vec![member("lead", true), member("fe", false), member("be", false)];
        let s = |v: &[&str]| v.iter().map(ToString::to_string).collect::<Vec<_>>();
        assert_eq!(names(route(BOSS, &[], &team)), ["lead"]);
        assert_eq!(names(route(BOSS, &s(&["fe"]), &team)), ["fe"]);
        assert_eq!(names(route("fe", &[], &team)), Vec::<&str>::new());
        assert_eq!(names(route("fe", &s(&["boss"]), &team)), Vec::<&str>::new());
        assert_eq!(names(route("fe", &s(&["all"]), &team)), ["lead", "be"]);
        assert_eq!(names(route("fe", &s(&["fe", "be"]), &team)), ["be"]);
    }

    /// A decision asked with options carries them (and the text lists them for text-only views);
    /// the boss picks one by its letter.
    #[test]
    fn a_decision_with_options_is_answered_by_one() {
        let (app, g, home) = team_app("ask-options");
        let options = |o: &[&str], rec: Option<&str>| MessageExtra {
            ask: true,
            options: o.iter().map(ToString::to_string).collect(),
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

    /// Once the boss has answered, the asker stops waiting on them, though its next turn has not
    /// started (paused, queued); an answer to someone else leaves it waiting.
    #[test]
    fn an_answered_question_is_not_waited_on_any_more() {
        let (app, g, home) = team_app("ask-answered");
        let kind = || app.member(g.id, "lead").unwrap().waiting.map(|w| w.kind);
        let ask = || app.post(g.id, "lead", "ship it?", &MessageExtra { ask: true, ..Default::default() }).unwrap();
        let first = ask();
        assert_eq!(kind().as_deref(), Some("boss"));
        app.post(g.id, BOSS, "@kai look at this", &MessageExtra::default()).unwrap();
        assert_eq!(kind().as_deref(), Some("boss"), "not an answer");

        let mut events = app.events.subscribe();
        app.post(g.id, BOSS, "yes", &MessageExtra { reply_to: Some(first.id), ..Default::default() }).unwrap();
        assert_eq!(kind(), None);
        let mut told = None;
        while let Ok(e) = events.try_recv() {
            if let Event::Member { member, .. } = e
                && member.name == "lead"
            {
                told = Some(member.waiting.is_none());
            }
        }
        assert_eq!(told, Some(true), "the app hears of it");

        ask();
        assert_eq!(kind().as_deref(), Some("boss"));
        app.post(g.id, BOSS, "go on", &MessageExtra::default()).unwrap();
        assert_eq!(kind(), None, "a plain message answers too");
        let _ = std::fs::remove_dir_all(home);
    }

    /// Who asks the boss about a card of their own has begun it: answered, it is not "to do" again. Of
    /// somebody else's card the question says nothing.
    #[test]
    fn a_card_its_member_asks_about_has_begun() {
        let (app, g, home) = team_app("ask-begins");
        let card = |who, parent| app.create_card(g.id, "lead", "Fees", "", Some(who), parent, &[]).unwrap().id;
        let ask = |card| {
            let x = MessageExtra { ask: true, card: Some(card), ..Default::default() };
            app.post(g.id, "lead", "flat fee?", &x).unwrap()
        };
        let status = |id| app.db().card(g.id, id).unwrap().status;
        let parent = card("lead", None);
        let one = card("lead", Some(parent));
        let kais = card("kai", None);
        ask(kais);
        assert_eq!(status(kais), CardStatus::Todo);

        let mut events = app.events.subscribe();
        let asked = ask(one);
        assert_eq!((status(one), status(parent)), (CardStatus::Doing, CardStatus::Doing));
        let mut told = std::collections::HashMap::new();
        while let Ok(e) = events.try_recv() {
            if let Event::Card { card, .. } = e {
                told.insert(card.id, card.status);
            }
        }
        assert_eq!((told.get(&one), told.get(&parent)), (Some(&CardStatus::Doing), Some(&CardStatus::Doing)));

        app.post(g.id, BOSS, "yes", &MessageExtra { reply_to: Some(asked.id), ..Default::default() }).unwrap();
        assert_eq!(status(one), CardStatus::Doing);
        let _ = std::fs::remove_dir_all(home);
    }

    /// The boss's answer takes the hand-set "needs" off the card it was about, however it is given,
    /// unless another question about it is still open. A flag nobody asked about stays.
    #[test]
    fn an_answer_takes_needs_off_its_card() {
        let (app, g, home) = team_app("ask-needs");
        let card = || {
            let id = app.create_card(g.id, "lead", "Fees", "", Some("kai"), None, &[]).unwrap().id;
            let flags = Some(vec!["blocked".into(), "needs".into()]);
            app.update_card(g.id, "lead", id, crate::store::CardPatch { flags, ..Default::default() }).unwrap();
            id
        };
        let ask = |card| {
            let options = vec!["flat".into(), "by weight".into()];
            let x = MessageExtra { ask: true, card: Some(card), options, ..Default::default() };
            app.post(g.id, "lead", "which fee?", &x).unwrap().id
        };
        let answer = |text: &str, reply_to, choice: Option<&str>| {
            let x = MessageExtra { reply_to, choice: choice.map(Into::into), ..Default::default() };
            app.post(g.id, BOSS, text, &x).unwrap()
        };
        let flags = |id| app.db().card(g.id, id).unwrap().flags;
        let (kept, gone) = (["blocked", "needs"], ["blocked"]);

        let (other, one) = (card(), card());
        let first = ask(one);
        let second = ask(one);
        assert_eq!(flags(one), kept, "asking takes nothing off");
        answer("@kai look at this", None, None);
        assert_eq!(flags(one), kept, "not an answer");
        answer("", Some(second), Some("a"));
        assert_eq!(flags(one), kept, "one is still open");
        let mut events = app.events.subscribe();
        answer("flat, for now", Some(first), None);
        assert_eq!(flags(one), gone);
        let mut told = None;
        while let Ok(e) = events.try_recv() {
            if let Event::Card { card, .. } = e
                && card.id == one
            {
                told = Some(card.flags);
            }
        }
        assert_eq!(told.as_deref(), Some(&["blocked".to_string()][..]), "the app hears of it");

        let two = card();
        ask(two);
        answer("go on", None, None);
        assert_eq!(flags(two), gone, "a plain message answers too");
        let three = card();
        let asked = ask(three);
        answer("but tell them", Some(asked), Some("b"));
        assert_eq!(flags(three), gone, "an option with a note, as from the phone");
        assert_eq!(flags(other), kept, "nobody asked about it");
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
