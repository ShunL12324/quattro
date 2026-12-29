//! Team and member actions: recruiting, dismissing, rejoining, editing, reloading and stopping.

use anyhow::{Context, Result, bail};
use serde_json::json;
use std::sync::PoisonError;

use super::{App, forget_session};
use crate::coded::coded;
use crate::model::{BOSS, Event, Member, valid_name};
use crate::store::MemberConfig;
use crate::wakeups::Kind;

impl App {
    pub fn member(&self, group_id: i64, name: &str) -> Result<Member> {
        self.db().member_by_name(group_id, name)
    }

    // Who is on the team, and how each is set up, is the project's: a change made in its main chat
    // or in a thread holds in all of them. Conversation, state and work are each chat's own.

    /// Tells the chat a team change was made in, and the project's main chat.
    fn team_notice(&self, group_id: i64, notice: impl Fn() -> crate::coded::Notice) {
        self.system_message(group_id, notice());
        if let Some(project_id) = self.parent_project_id(group_id) {
            self.system_message(project_id, notice());
        }
    }

    /// Names nobody on the team has or had, for a new member or a rename, and what speaks against
    /// `like` (`except`: the member being renamed).
    pub fn names(&self, group_id: i64, like: &str, except: Option<&str>) -> Result<crate::names::Names> {
        let project_id = self.project_main_chat_id(group_id);
        let db = self.db();
        let team: Vec<String> =
            db.members(project_id)?.into_iter().map(|m| m.name).filter(|n| Some(n.as_str()) != except).collect();
        let former = db.former_members(project_id)?.into_iter().map(|f| f.member.name).collect();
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
        let project_id = self.project_main_chat_id(group_id);
        let places = {
            let db = self.db();
            if db.has_member(project_id, name)? {
                return Err(name_taken(name));
            }
            let m = db.create_member(project_id, name, false, &cfg)?;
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
        let project_id = self.project_main_chat_id(group_id);
        if places.iter().any(|m| m.is_lead && m.group_id == project_id) {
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
        let watches: Vec<_> = self
            .db()
            .wakeups(group_id)?
            .into_iter()
            .filter(|w| w.kind() == Kind::Watch && w.member_id == m.id)
            .collect();
        if !watches.is_empty() {
            let lead = self.db().lead(group_id)?.name;
            self.notify(group_id, crate::coded::Notice::watches_on_dismiss(&m.name, &lead, &watches), &[&lead]);
        }
        let _ = std::fs::remove_dir_all(crate::runtime::leftovers::temp_dir(&self.cfg.home, m.id));
        // a turn it is on ends without a word: not a failure, not its state (it may come back)
        if let Some(h) = self.running.lock().unwrap_or_else(PoisonError::into_inner).get(&m.id) {
            h.dismissed.store(true, std::sync::atomic::Ordering::SeqCst);
        }
        self.stop(m.id);
        forget_session(m);
        self.db().remove_member(m.id, by)?;
        // its wake-ups go with it
        self.db().delete_wakeups_of(m.id)?;
        self.emit(Event::WakeupsChanged { group_id });
        self.emit(Event::MemberRemoved { group_id, name: m.name.clone() });
        Ok(())
    }

    /// The group's dismissed members, with whether each would come back remembering its work.
    pub fn former(&self, group_id: i64) -> Result<Vec<crate::model::FormerMember>> {
        let mut former = self.db().former_members(self.project_main_chat_id(group_id))?;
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
        let project_id = self.project_main_chat_id(group_id);
        let candidates = {
            let db = self.db();
            db.check_restore_member(project_id, id)?;
            db.person_rows(id)?
        };
        let missing = tokio::task::spawn_blocking(move || find_missing(candidates)).await?;
        let places = {
            let db = self.db();
            db.restore_member(project_id, id)?;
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
        let project_id = self.project_main_chat_id(group_id);
        let (old_name, renamed_to, places) = {
            let db = self.db();
            let m = db.member_by_name(group_id, name)?;
            let new_name = to.filter(|n| *n != m.name);
            let existing = db.places(m.id)?;
            if let Some(new_name) = new_name {
                // (every member's rules say to bring things to @lead)
                if existing.iter().any(|p| p.is_lead && p.group_id == project_id) {
                    return Err(coded(
                        "lead_not_renamable",
                        json!({}),
                        "the lead keeps its name; give it a title instead",
                    ));
                }
                check_name(new_name)?;
                if db.has_member(project_id, new_name)? {
                    return Err(name_taken(new_name));
                }
            }
            let person = db.member_by_name(project_id, &m.name)?.id;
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
        let running = self.running.lock().unwrap_or_else(PoisonError::into_inner).contains_key(&m.id);
        if own && !running && self.db().take_reload_wake(m.id)? {
            self.notify(group_id, crate::coded::Notice::reloaded(&m.name), &[&m.name]);
        }
        Ok(m)
    }

    /// Asks a running turn to stop; no-op when the member is not running.
    pub fn stop(&self, member_id: i64) -> bool {
        let running = self.running.lock().unwrap_or_else(PoisonError::into_inner);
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

pub(super) fn check_engine(engine: Option<&str>) -> Result<()> {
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

#[cfg(test)]
mod tests {
    use std::path::PathBuf;
    use std::sync::Arc;

    use super::*;
    use crate::app::Config;
    use crate::store::{MessageExtra, Store};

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
}
