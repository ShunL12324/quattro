//! Group library actions: writing, batch editing, removing, restoring and wake-up snapshots.

use std::path::PathBuf;
use std::sync::PoisonError;

use anyhow::{Result, bail};

use super::App;
use crate::model::{BOSS, Event, Member};

impl App {
    /// The group's library folder (crate::library): the project's, for all its threads.
    pub fn library_dir(&self, group_id: i64) -> PathBuf {
        crate::library::dir(&self.cfg.home, self.project_main_chat_id(group_id))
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
        let _edit = self.library_edit.lock().unwrap_or_else(PoisonError::into_inner);
        let (doc, change) = crate::library::write(&root, name, body, summary, by, mode)?;
        let action = match change {
            crate::library::Change::Added => "added",
            crate::library::Change::Updated => "updated",
            crate::library::Change::Same => {
                // (asked for its notes, the lead says with this that they are right as they are)
                let project_id = self.project_main_chat_id(group_id);
                if doc.name == crate::work::desk::NOTES && self.db().lead(project_id)?.name == by {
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
        let _edit = self.library_edit.lock().unwrap_or_else(PoisonError::into_inner);
        let undo = crate::library::batch::apply(&self.library_dir(group_id), batch)
            .map_err(crate::coded::library_batch_error)?;
        self.system_message(group_id, crate::coded::Notice::library_batch(by, &undo));
        self.emit(Event::Library { group_id: self.project_main_chat_id(group_id) });
        Ok(undo)
    }

    pub fn library_remove(&self, group_id: i64, name: &str, by: &str) -> Result<crate::library::Doc> {
        self.check_writer(group_id, by)?;
        let _edit = self.library_edit.lock().unwrap_or_else(PoisonError::into_inner);
        let doc = crate::library::remove(&self.library_dir(group_id), name)?;
        self.library_changed(group_id, by, "removed", &doc);
        Ok(doc)
    }

    pub fn library_restore(&self, group_id: i64, name: &str, version: &str, by: &str) -> Result<crate::library::Doc> {
        self.check_writer(group_id, by)?;
        let _edit = self.library_edit.lock().unwrap_or_else(PoisonError::into_inner);
        let (doc, _) = crate::library::restore(&self.library_dir(group_id), name, version, by)?;
        self.library_changed(group_id, by, "restored", &doc);
        Ok(doc)
    }

    fn library_changed(&self, group_id: i64, by: &str, action: &str, doc: &crate::library::Doc) {
        self.system_message(group_id, crate::coded::Notice::library_changed(by, action, &doc.name, &doc.summary));
        self.emit(Event::Library { group_id: self.project_main_chat_id(group_id) });
    }

    /// Indexes a group's library under `library_edit`, paired with a timestamp taken before walking
    /// the directory so concurrent edits are never swallowed by a post-index cursor.
    pub fn library_index_snapshot(&self, group_id: i64) -> Result<(i64, Vec<crate::library::Doc>)> {
        let root = self.library_dir(group_id);
        let _edit = self.library_edit.lock().unwrap_or_else(PoisonError::into_inner);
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
}

/// The "last seen" boundary for a library snapshot: the newest document included in `docs`, capped
/// at `before` (recorded before indexing began) so edits made during or after the walk are not
/// swallowed.
pub(crate) fn library_cursor(docs: &[crate::library::Doc], before: i64) -> i64 {
    docs.iter().map(|d| d.updated_ms).max().unwrap_or(0).min(before)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::app::Config;
    use crate::store::{MemberConfig, Store};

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
}
