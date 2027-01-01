//! Team membership, member settings and session state.

use std::path::Path;

use anyhow::{Context, Result};
use rusqlite::{OptionalExtension, Row, params};
use serde_json::json;

use super::{Store, figures};
use crate::coded::coded;
use crate::model::{FormerMember, Member, now};

pub(super) const MEMBER_COLS: &str = "id, group_id, name, title, figure, role, engine, model, effort, instructions, is_lead, session_id, status, activity, action, cursor, created_at, waiting, retry";

pub(super) fn member_row(r: &Row) -> rusqlite::Result<Member> {
    let status: String = r.get("status")?;
    let retry = super::retry::shown(&status, r.get::<_, Option<String>>("retry")?.as_deref());
    Ok(Member {
        id: r.get("id")?,
        group_id: r.get("group_id")?,
        name: r.get("name")?,
        title: r.get("title")?,
        figure: r.get("figure")?,
        role: r.get("role")?,
        engine: r.get("engine")?,
        model: r.get("model")?,
        effort: r.get("effort")?,
        instructions: r.get("instructions")?,
        is_lead: r.get("is_lead")?,
        session_id: r.get("session_id")?,
        status,
        activity: r.get("activity")?,
        action: r.get::<_, Option<String>>("action")?.and_then(|a| serde_json::from_str(&a).ok()),
        cursor: r.get("cursor")?,
        created_at: r.get("created_at")?,
        waiting: r.get::<_, Option<String>>("waiting")?.and_then(|w| serde_json::from_str(&w).ok()),
        retry,
        tokens_total: None,
        last_turn_at: None,
    })
}

/// Fields of a member that can be set on creation or edited later.
#[derive(Default, Clone, serde::Deserialize)]
pub struct MemberConfig {
    pub title: Option<String>,
    /// Who the app draws for it (App checks it); a new member without one gets a free one.
    pub figure: Option<String>,
    pub role: Option<String>,
    pub engine: Option<String>,
    /// `Some("")` clears the model (use the engine default).
    pub model: Option<String>,
    /// `Some("")` clears the effort (use the engine default).
    pub effort: Option<String>,
    pub instructions: Option<String>,
}

impl Store {
    pub fn members(&self, group_id: i64) -> Result<Vec<Member>> {
        let sql =
            format!("SELECT {MEMBER_COLS} FROM members WHERE group_id = ? AND removed = 0 ORDER BY is_lead DESC, id");
        let mut st = self.conn.prepare(&sql)?;
        Ok(st.query_map([group_id], member_row)?.collect::<rusqlite::Result<_>>()?)
    }

    /// The members of a project in main and in every open thread, each with its last turn there
    /// (Member::last_turn_at): what the office shows, in one read.
    pub fn office(&self, project_id: i64) -> Result<Vec<Member>> {
        let sql = format!(
            "SELECT {MEMBER_COLS}, (SELECT COALESCE(ended_at, started_at) FROM runs WHERE member_id = members.id
                                    ORDER BY started_at DESC LIMIT 1) AS last_turn
             FROM members WHERE removed = 0 AND group_id IN
               (SELECT id FROM groups WHERE id = ?1 OR (project = ?1 AND closed_at IS NULL))
             ORDER BY group_id, is_lead DESC, id"
        );
        let read = |r: &Row| Ok(Member { last_turn_at: r.get("last_turn")?, ..member_row(r)? });
        Ok(self.conn.prepare(&sql)?.query_map([project_id], read)?.collect::<rusqlite::Result<_>>()?)
    }

    /// The models the engine's members use (None: the engine's default), each once.
    pub fn engine_models(&self, engine: &str) -> Result<Vec<Option<String>>> {
        let sql = "SELECT DISTINCT NULLIF(model, '') FROM members WHERE engine = ? AND removed = 0 ORDER BY 1";
        Ok(self.conn.prepare(sql)?.query_map([engine], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?)
    }

    /// Whether a member of the engine is at work.
    pub fn engine_at_work(&self, engine: &str) -> Result<bool> {
        let sql = "SELECT EXISTS (SELECT 1 FROM members WHERE engine = ? AND removed = 0 AND status = 'working')";
        Ok(self.conn.query_row(sql, [engine], |r| r.get(0))?)
    }

    pub fn member(&self, id: i64) -> Result<Member> {
        let sql = format!("SELECT {MEMBER_COLS} FROM members WHERE id = ?");
        self.conn.query_row(&sql, [id], member_row).optional()?.with_context(|| format!("no member {id}"))
    }

    /// The member while it is on the team (not dismissed).
    pub fn active_member(&self, id: i64) -> Result<Member> {
        let sql = format!("SELECT {MEMBER_COLS} FROM members WHERE id = ? AND removed = 0");
        self.conn.query_row(&sql, [id], member_row).optional()?.with_context(|| format!("no member {id} on the team"))
    }

    /// The member of that name, or whose earlier name it was.
    pub fn member_by_name(&self, group_id: i64, name: &str) -> Result<Member> {
        let sql = format!("SELECT {MEMBER_COLS} FROM members WHERE group_id = ? AND name = ? AND removed = 0");
        let now = self.conn.query_row(&sql, params![group_id, name], member_row).optional()?;
        now.map_or_else(|| self.member_once_named(group_id, name), |m| Ok(Some(m)))?
            .with_context(|| format!("no member named {name:?}"))
    }

    pub fn lead(&self, group_id: i64) -> Result<Member> {
        let sql = format!("SELECT {MEMBER_COLS} FROM members WHERE group_id = ? AND is_lead = 1 AND removed = 0");
        self.conn.query_row(&sql, [group_id], member_row).optional()?.context("the project has no lead")
    }

    // Deleting the last project frees its row IDs, but its members' folders survive.
    pub(super) fn next_member_id(&self) -> Result<i64> {
        let mut id: i64 = self.conn.query_row("SELECT COALESCE(MAX(id), 0) + 1 FROM members", [], |r| r.get(0))?;
        if let Some(home) = self.conn.path().and_then(|file| Path::new(file).parent()) {
            let members = home.join("members");
            while members.join(id.to_string()).try_exists()? {
                id += 1;
            }
        }
        Ok(id)
    }

    pub fn create_member(&self, group_id: i64, name: &str, is_lead: bool, cfg: &MemberConfig) -> Result<Member> {
        let engine = cfg.engine.as_deref().context("engine is required")?;
        // A new member starts having seen everything posted before it joined.
        let cursor = self.max_message_id(group_id)?;
        self.conn.execute(
            "INSERT INTO members (id, group_id, name, title, figure, role, engine, model, effort, instructions, is_lead, cursor, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            params![
                self.next_member_id()?,
                group_id,
                name,
                cfg.title.as_deref().unwrap_or(""),
                cfg.figure.as_deref().unwrap_or(""),
                cfg.role.as_deref().unwrap_or(""),
                engine,
                cfg.model.as_deref().filter(|m| !m.is_empty()),
                cfg.effort.as_deref().filter(|e| !e.is_empty()),
                cfg.instructions.as_deref().unwrap_or(""),
                is_lead,
                cursor,
                now()
            ],
        )?;
        let id = self.conn.last_insert_rowid();
        figures::fill(&self.conn)?;
        self.member(id)
    }

    pub fn configure_member(&self, id: i64, cfg: &MemberConfig) -> Result<Member> {
        let before = self.member(id)?;
        if let Some(v) = &cfg.title {
            self.conn.execute("UPDATE members SET title = ? WHERE id = ?", params![v, id])?;
        }
        if let Some(v) = &cfg.figure {
            self.conn.execute("UPDATE members SET figure = ? WHERE id = ?", params![v, id])?;
        }
        if let Some(v) = &cfg.role {
            self.conn.execute("UPDATE members SET role = ? WHERE id = ?", params![v, id])?;
        }
        if let Some(v) = &cfg.engine {
            self.conn.execute("UPDATE members SET engine = ? WHERE id = ?", params![v, id])?;
            if *v != before.engine {
                // Another engine cannot resume this conversation.
                self.set_session(id, None)?;
            }
        }
        if let Some(v) = &cfg.model {
            let model = Some(v.as_str()).filter(|m| !m.is_empty());
            self.conn.execute("UPDATE members SET model = ? WHERE id = ?", params![model, id])?;
        }
        if let Some(v) = &cfg.effort {
            let effort = Some(v.as_str()).filter(|e| !e.is_empty());
            self.conn.execute("UPDATE members SET effort = ? WHERE id = ?", params![effort, id])?;
        }
        if let Some(v) = &cfg.instructions {
            self.conn.execute("UPDATE members SET instructions = ? WHERE id = ?", params![v, id])?;
        }
        self.member(id)
    }

    /// Dismisses a member: it leaves the team but its record (setup, conversation) is kept, so it
    /// can be brought back (`restore_member`).
    pub fn remove_member(&self, id: i64, by: &str) -> Result<()> {
        self.conn.execute(
            "UPDATE members SET removed = 1, removed_at = ?, removed_by = ?, retry = NULL WHERE id = ?",
            params![now(), by, id],
        )?;
        self.conn.execute("DELETE FROM inbox WHERE member_id = ?", [id])?;
        Ok(())
    }

    /// A group's dismissed members, the most recently dismissed first (`memory` is left false:
    /// whether a conversation is still there is the engine's to say).
    pub fn former_members(&self, group_id: i64) -> Result<Vec<FormerMember>> {
        let cols: String = MEMBER_COLS.split(", ").map(|c| format!("m.{c}")).collect::<Vec<_>>().join(", ");
        let sql = format!(
            "SELECT {cols}, m.removed_at, m.removed_by,
                    (SELECT MAX(r.started_at) FROM runs r WHERE r.member_id = m.id) AS last_run_at
             FROM members m WHERE m.group_id = ? AND m.removed = 1
             ORDER BY m.removed_at IS NULL, m.removed_at DESC, m.id DESC"
        );
        let mut st = self.conn.prepare(&sql)?;
        let rows = st.query_map([group_id], |r| {
            Ok(FormerMember {
                member: member_row(r)?,
                removed_at: r.get("removed_at")?,
                removed_by: r.get("removed_by")?,
                last_run_at: r.get("last_run_at")?,
                memory: false,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Checks that `id` is a dismissed member in `group_id` whose name is free to restore.
    pub fn check_restore_member(&self, group_id: i64, id: i64) -> Result<Member> {
        let m = self
            .former_members(group_id)?
            .into_iter()
            .find(|f| f.member.id == id)
            .with_context(|| format!("no former member {id} in this project"))?
            .member;
        if self.has_member(group_id, &m.name)? {
            return Err(coded(
                "member_name_taken",
                json!({ "name": m.name }),
                format!("there already is a member named {}: dismiss or rename it first", m.name),
            ));
        }
        Ok(m)
    }

    /// Brings a dismissed member back as it was (same id, setup and conversation), idle, having
    /// seen the chat so far. Refused while an active member has its name.
    pub fn restore_member(&self, group_id: i64, id: i64) -> Result<Member> {
        self.check_restore_member(group_id, id)?;
        let seen = self.max_message_id(group_id)?;
        self.conn.execute(
            "UPDATE members SET removed = 0, removed_at = NULL, removed_by = NULL, status = 'idle', activity = '',
             cursor = ? WHERE id = ?",
            params![seen, id],
        )?;
        figures::fill(&self.conn)?;
        self.member(id)
    }

    /// The member's engine reloads its setup (MCP servers, skills) when its next turn starts;
    /// `wake`: the member is woken for that turn once its current one ends.
    pub fn request_reload(&self, id: i64, wake: bool) -> Result<()> {
        let level = if wake { 2 } else { 1 };
        self.conn.execute("UPDATE members SET reload = MAX(reload, ?) WHERE id = ?", params![level, id])?;
        Ok(())
    }

    /// The member's turn ended: whether it is to be woken for its reload (asked once).
    pub fn take_reload_wake(&self, id: i64) -> Result<bool> {
        Ok(self.conn.execute("UPDATE members SET reload = 1 WHERE id = ? AND reload = 2", [id])? > 0)
    }

    /// Whether the member's turn starting now reloads its setup (the request is taken).
    pub fn take_reload(&self, id: i64) -> Result<bool> {
        Ok(self.conn.execute("UPDATE members SET reload = 0 WHERE id = ? AND reload = 1", [id])? > 0)
    }

    pub fn set_status(&self, id: i64, status: &str, activity: &str) -> Result<Member> {
        self.conn.execute(
            // a dismissed member keeps the state it left with (a turn ending after it is not its own)
            "UPDATE members SET status = ?, activity = ?, action = NULL, waiting = NULL WHERE id = ? AND removed = 0",
            params![status, activity, id],
        )?;
        self.member(id)
    }

    /// What an idle member waits on (crate::work::waiting); the member when it changed. A member that
    /// is not idle (any more) is left as it is.
    pub fn set_waiting(&self, id: i64, waiting: Option<&crate::model::Waiting>) -> Result<Option<Member>> {
        let w = waiting.map(serde_json::to_string).transpose()?;
        let n = self.conn.execute(
            "UPDATE members SET waiting = ?1 WHERE id = ?2 AND status = 'idle' AND waiting IS NOT ?1",
            params![w, id],
        )?;
        Ok(if n > 0 { Some(self.member(id)?) } else { None })
    }

    /// What the member is doing now: its line, and the same as an action. A step reported again
    /// keeps the time it began.
    pub fn set_activity(&self, id: i64, activity: &str, action: Option<&crate::model::Action>) -> Result<Member> {
        let before = self.member(id)?.action;
        let action = action.map(|a| {
            let since = before.filter(|b| b.same(a)).and_then(|b| b.since).unwrap_or_else(now);
            crate::model::Action { since: Some(since), ..a.clone() }
        });
        self.conn.execute(
            "UPDATE members SET activity = ?, action = ? WHERE id = ? AND removed = 0",
            params![activity, action.as_ref().map(serde_json::to_string).transpose()?, id],
        )?;
        self.member(id)
    }

    pub fn set_session(&self, id: i64, session: Option<&str>) -> Result<()> {
        self.conn.execute("UPDATE members SET session_id = ? WHERE id = ?", params![session, id])?;
        Ok(())
    }

    /// Clears a member's session only while it still equals `expected`.
    pub fn clear_session_if(&self, id: i64, expected: &str) -> Result<bool> {
        Ok(self
            .conn
            .execute("UPDATE members SET session_id = NULL WHERE id = ? AND session_id = ?", params![id, expected])?
            > 0)
    }

    pub fn library_seen(&self, id: i64) -> Result<Option<i64>> {
        Ok(self.conn.query_row("SELECT library_seen FROM members WHERE id = ?", [id], |r| r.get(0))?)
    }

    pub fn set_library_seen(&self, id: i64, ms: i64) -> Result<()> {
        self.conn.execute(
            "UPDATE members SET library_seen = MAX(COALESCE(library_seen, 0), ?) WHERE id = ?",
            params![ms, id],
        )?;
        Ok(())
    }

    pub fn advance_cursor(&self, id: i64, to: i64) -> Result<()> {
        self.conn.execute("UPDATE members SET cursor = MAX(cursor, ?) WHERE id = ?", params![to, id])?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::MemberConfig;
    use crate::model::MessageKind;
    use crate::store::{MessageExtra, tests::setup};

    #[test]
    fn a_reload_is_taken_by_the_next_turn_only() {
        let (s, _, lead) = setup();
        assert!(!s.take_reload(lead.id).unwrap());
        s.request_reload(lead.id, true).unwrap();
        s.request_reload(lead.id, false).unwrap();
        assert!(s.take_reload_wake(lead.id).unwrap(), "asked for itself: woken");
        assert!(!s.take_reload_wake(lead.id).unwrap(), "woken once");
        assert!(s.take_reload(lead.id).unwrap(), "the next turn reloads");
        assert!(!s.take_reload(lead.id).unwrap(), "once");
        s.request_reload(lead.id, false).unwrap();
        assert!(!s.take_reload_wake(lead.id).unwrap(), "reloaded by someone else: not woken");
    }

    #[test]
    fn a_dismissed_member_comes_back_as_it_was() {
        let (s, g, lead) = setup();
        let cfg = MemberConfig {
            engine: Some("codex".into()),
            model: Some("gpt-x".into()),
            effort: Some("high".into()),
            title: Some("Backend".into()),
            figure: Some("mei".into()),
            role: Some("daemon".into()),
            instructions: Some("be brief".into()),
        };
        let kai = s.create_member(g.id, "kai", false, &cfg).unwrap();
        s.set_session(kai.id, Some("thread-1")).unwrap();
        let run = s.create_run(&kai, "").unwrap();
        s.remove_member(kai.id, "lead").unwrap();
        assert!(s.member_by_name(g.id, "kai").is_err());

        let former = s.former_members(g.id).unwrap();
        assert_eq!(former.len(), 1);
        assert_eq!(former[0].member.id, kai.id);
        assert_eq!(former[0].removed_by.as_deref(), Some("lead"));
        assert!(former[0].removed_at.is_some());
        assert_eq!(former[0].last_run_at.as_deref(), Some(run.started_at.as_str()));

        let msg =
            s.insert_message(g.id, "boss", "meanwhile", &[], MessageKind::Chat, &MessageExtra::default()).unwrap();
        let back = s.restore_member(g.id, kai.id).unwrap();
        assert_eq!(back.id, kai.id);
        assert_eq!(back.session_id.as_deref(), Some("thread-1"), "same conversation");
        assert_eq!(
            (back.engine.as_str(), back.model.as_deref(), back.effort.as_deref()),
            ("codex", Some("gpt-x"), Some("high"))
        );
        assert_eq!((back.role.as_str(), back.instructions.as_str()), ("daemon", "be brief"));
        assert_eq!((back.title.as_str(), back.figure.as_str()), ("Backend", "mei"));
        assert_eq!(back.status, "idle");
        assert_eq!(back.cursor, msg.id, "it starts from now, not with a backlog");
        assert!(s.former_members(g.id).unwrap().is_empty());
        assert!(s.restore_member(g.id, lead.id).is_err(), "only former members");
    }

    #[test]
    fn a_name_in_use_cannot_come_back() {
        let (s, g, _) = setup();
        let cfg = MemberConfig { engine: Some("claude".into()), ..Default::default() };
        let old = s.create_member(g.id, "kai", false, &cfg).unwrap();
        s.remove_member(old.id, "boss").unwrap();
        let new = s.create_member(g.id, "kai", false, &cfg).unwrap();
        let e = s.restore_member(g.id, old.id).unwrap_err();
        assert_eq!(e.downcast_ref::<crate::coded::Coded>().map(|c| c.code), Some("member_name_taken"));
        // once the name is free again, the older kai can come back; both are listed meanwhile
        s.remove_member(new.id, "boss").unwrap();
        let former = s.former_members(g.id).unwrap();
        assert_eq!(former.iter().map(|f| f.member.id).collect::<Vec<_>>(), [new.id, old.id], "latest first");
        assert_eq!(s.restore_member(g.id, old.id).unwrap().id, old.id);
    }
}
