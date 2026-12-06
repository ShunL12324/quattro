//! The daemon's service layer: every state change goes through `App`, which
//! updates the store, publishes events and wakes the scheduler. HTTP
//! handlers and the scheduler are thin callers of these methods.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};

use anyhow::{Result, bail};
use serde_json::json;
use tokio::sync::{Notify, broadcast, mpsc};

use crate::coded::coded;

use crate::model::{ALL, BOSS, Card, Event, Group, Member, Message, SYSTEM, parse_mentions, valid_name};
use crate::store::{CardPatch, MemberConfig, MessageExtra, Store};

pub struct Config {
    pub home: PathBuf,
    pub port: u16,
    /// Turns that may run at the same time, across all groups.
    pub max_running: usize,
    /// Absolute path of this executable, given to agents.
    pub bin: PathBuf,
}

/// A running turn the daemon can stop (and, for engines that take it, write to).
pub struct RunHandle {
    pub stop: Arc<Notify>,
    pub run_id: i64,
    /// Messages for the turn while it runs; `None` when its engine takes input only at the start.
    pub input: Option<mpsc::UnboundedSender<String>>,
    /// The engine's reports about the turn (engine::reports_turns), passed on to it.
    pub hooks: Option<mpsc::UnboundedSender<serde_json::Value>>,
    /// For an engine that reports when it takes a message: the read cursor to set then (the newest
    /// message handed to the turn; 0 when none waits). Others are read when handed over.
    pub read_upto: Arc<std::sync::atomic::AtomicI64>,
}

pub struct App {
    pub cfg: Config,
    store: Mutex<Store>,
    events: broadcast::Sender<Event>,
    /// Pinged whenever someone may need waking.
    pub wake: Notify,
    /// member id -> running turn
    pub running: Mutex<HashMap<i64, RunHandle>>,
    /// member id -> when its last turn ended, while its engine still holds it in memory
    pub idle: Mutex<HashMap<i64, std::time::Instant>>,
    /// Handing over to a newer daemon: no new turns; exits once none is running (scheduler).
    draining: std::sync::atomic::AtomicBool,
    /// IM channels (WeChat …) the boss chats from.
    pub im: crate::im::Hub,
}

/// The member's conversation is over: the engine may drop what it keeps for it (a Claude Code
/// background session).
fn forget_session(m: &Member) {
    let m = m.clone();
    tokio::spawn(async move { crate::engine::forget(&m).await });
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
        Arc::new(Self {
            cfg,
            store: Mutex::new(store),
            events,
            wake: Notify::new(),
            running: Mutex::new(HashMap::new()),
            idle: Mutex::new(HashMap::new()),
            draining: std::sync::atomic::AtomicBool::new(false),
            im: crate::im::Hub::default(),
        })
    }

    /// Starts handing over to a newer daemon; returns how many turns are still running.
    pub fn hand_over(&self) -> usize {
        if !self.draining.swap(true, std::sync::atomic::Ordering::SeqCst) {
            eprintln!("quattro: handing over to a newer daemon once the running turns finish");
            self.emit(Event::Draining);
        }
        self.wake.notify_one();
        self.running.lock().unwrap_or_else(|e| e.into_inner()).len()
    }

    pub fn draining(&self) -> bool {
        self.draining.load(std::sync::atomic::Ordering::SeqCst)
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

    pub fn emit_member(&self, m: &Member) {
        self.emit(Event::Member { group_id: m.group_id, member: m.clone() });
    }

    pub fn runs_dir(&self) -> PathBuf {
        self.cfg.home.join("runs")
    }

    /// A member's own folder outside the project, for message drafts and other scratch files.
    pub fn scratch_dir(&self, member_id: i64) -> PathBuf {
        self.cfg.home.join("members").join(member_id.to_string()).join("scratch")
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
            self.stop(m.id);
            forget_session(m);
        }
        self.db().delete_group(id)?;
        self.emit(Event::GroupRemoved { group_id: id });
        Ok(())
    }

    // ------------------------------------------------------------ messages

    /// Posts a message and routes it to whoever it wakes.
    pub fn post(&self, group_id: i64, sender: &str, text: &str, extra: &MessageExtra) -> Result<Message> {
        let text = text.trim();
        if text.is_empty() && extra.attachments.is_empty() {
            return Err(coded("message_empty", json!({}), "empty message"));
        }
        let (msg, woken, group, routed) = {
            let db = self.db();
            // local files the text links to are kept with the group, the links pointed at the copies
            let text = &crate::attachments::embed(text, std::path::Path::new(&db.group(group_id)?.cwd))?;
            let members = db.members(group_id)?;
            if sender != BOSS && sender != SYSTEM && !members.iter().any(|m| m.name == sender) {
                bail!("{sender:?} is not in this group");
            }
            let known = |n: &String| n == BOSS || n == ALL || members.iter().any(|m| &m.name == n);
            // System notices inform; they never wake anyone or wait on the boss.
            let mut mentions: Vec<String> =
                if sender == SYSTEM { vec![] } else { parse_mentions(text).into_iter().filter(known).collect() };
            // Replying to a message wakes its author, as if they had been mentioned.
            if let Some(id) = extra.reply_to {
                let author = db.message(group_id, id)?.sender;
                if author != sender && members.iter().any(|m| m.name == author) && !mentions.contains(&author) {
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
                if let Some(c) = db.group(group_id)?.im_channel {
                    extra.meta = Some(json!({ "im": c }));
                }
            }
            let extra = &extra;
            let kind = if sender == SYSTEM {
                "system"
            } else if extra.ask {
                "ask"
            } else {
                "chat"
            };
            let msg = db.insert_message(group_id, sender, text, &mentions, kind, extra)?;

            let group = if sender == BOSS {
                db.reset_chain(group_id)?;
                Some(db.group(group_id)?)
            } else {
                None
            };
            let mut woken = vec![];
            let mut routed = vec![];
            let mut targets = route(sender, &mentions, &members);
            // from an IM the boss talks to the lead: a member it names gets it too, the lead always
            if sender == BOSS
                && extra.meta.as_ref().is_some_and(|m| m.get("via").is_some())
                && let Some(lead) = members.iter().find(|m| m.is_lead)
                && !targets.iter().any(|t| t.id == lead.id)
            {
                targets.push(lead);
            }
            for m in targets {
                db.route(m.id, msg.id)?;
                routed.push(m.id);
                // A new request revives a member that failed or was stopped.
                if m.status == "error" || m.status == "stopped" {
                    woken.push(db.set_status(m.id, "idle", "")?);
                }
            }
            (msg, woken, group, routed)
        };
        self.emit(Event::Message { group_id, message: msg.clone() });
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

    /// Hands routed messages to members whose running turn takes input, so they see them now
    /// rather than next turn: claimed by that run (settled with it) and marked read. A turn that
    /// has just ended refuses them, and they stay pending for the next one.
    fn deliver_live(&self, group_id: i64, member_ids: &[i64]) {
        for &id in member_ids {
            let target = {
                let running = self.running.lock().unwrap_or_else(|e| e.into_inner());
                running
                    .get(&id)
                    .and_then(|h| Some((h.run_id, h.input.clone()?, h.hooks.is_some(), h.read_upto.clone())))
            };
            let Some((run_id, tx, reports, read_upto)) = target else { continue };
            let result = (|| -> Result<Option<Member>> {
                let db = self.db();
                let messages = db.pending(id)?;
                if messages.is_empty() {
                    return Ok(None);
                }
                let ids: Vec<i64> = messages.iter().map(|m| m.id).collect();
                db.claim_ids(id, run_id, &ids)?;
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
                db.advance_cursor(id, upto)?;
                Ok(Some(db.member(id)?))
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
        let extra = MessageExtra { meta: Some(notice.meta()), ..MessageExtra::default() };
        if let Err(e) = self.post(group_id, SYSTEM, &notice.text, &extra) {
            eprintln!("quattro: posting a system message failed: {e:#}");
        }
    }

    /// What a member has not seen yet; marks it seen and its routed messages read.
    pub fn read_unseen(&self, member_id: i64, limit: i64) -> Result<(Vec<Message>, i64)> {
        let db = self.db();
        let m = db.member(member_id)?;
        let msgs: Vec<Message> =
            db.messages(m.group_id, m.cursor, None, limit)?.into_iter().filter(|x| x.sender != m.name).collect();
        let total = db.count_unseen(m.group_id, m.cursor, &m.name)?;
        let upto = db.max_message_id(m.group_id)?;
        db.advance_cursor(m.id, upto)?;
        db.ack_upto(m.id, upto)?;
        Ok((msgs.clone(), total - msgs.len() as i64))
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
        self.stop(m.id);
        forget_session(&m);
        self.db().remove_member(m.id)?;
        self.emit(Event::MemberRemoved { group_id, name: m.name.clone() });
        self.system_message(group_id, crate::coded::Notice::member_left(by, &m.name));
        Ok(())
    }

    pub fn configure(&self, group_id: i64, name: &str, cfg: MemberConfig) -> Result<Member> {
        if cfg.engine.is_some() {
            check_engine(cfg.engine.as_deref())?;
        }
        let m = self.member(group_id, name)?;
        let m = self.db().configure_member(m.id, &cfg)?;
        self.emit_member(&m);
        Ok(m)
    }

    /// Forgets the member's conversation; its next turn starts fresh.
    pub fn reset_session(&self, group_id: i64, name: &str) -> Result<Member> {
        let m = self.member(group_id, name)?;
        forget_session(&m);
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
        self.emit_member(&m);
        self.wake.notify_one();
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

    // ------------------------------------------------------------ cards

    pub fn create_card(
        &self,
        group_id: i64,
        by: &str,
        title: &str,
        body: &str,
        assignee: Option<&str>,
    ) -> Result<Card> {
        if title.trim().is_empty() {
            bail!("the card needs a title");
        }
        let assignee = assignee.filter(|a| !a.is_empty());
        if let Some(a) = assignee {
            self.member(group_id, a)?;
        }
        let c = self.db().create_card(group_id, title.trim(), body, assignee, by)?;
        self.emit(Event::Card { group_id, card: c.clone() });
        Ok(c)
    }

    pub fn update_card(&self, group_id: i64, id: i64, patch: CardPatch) -> Result<Card> {
        if let Some(a) = patch.assignee.as_deref().filter(|a| !a.is_empty()) {
            self.member(group_id, a)?;
        }
        let c = self.db().update_card(group_id, id, &patch)?;
        self.emit(Event::Card { group_id, card: c.clone() });
        Ok(c)
    }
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
            cursor: 0,
            created_at: String::new(),
        }
    }

    fn names(v: Vec<&Member>) -> Vec<&str> {
        v.into_iter().map(|m| m.name.as_str()).collect()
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
}
