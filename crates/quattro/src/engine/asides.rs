//! What a member says while it works: the words its model writes between its steps, kept in the chat
//! as `aside` messages (store/asides.rs). Not its thinking, not what tools print, and not its last
//! words: a member reports with `quattro say`, and its last words repeat that report.

use std::sync::{Mutex, PoisonError};

use crate::app::App;
use crate::engine::Activity;
use crate::model::Event;

/// The most of one that is kept.
const MAX_CHARS: usize = 2000;

/// The asides of one running turn. Words are held until the turn goes on after them: only then are
/// they not its last.
pub struct Asides<'a> {
    app: &'a App,
    group_id: i64,
    member: &'a str,
    run_id: i64,
    held: Mutex<Vec<String>>,
}

impl<'a> Asides<'a> {
    pub fn new(app: &'a App, group_id: i64, member: &'a str, run_id: i64) -> Self {
        Self { app, group_id, member, run_id, held: Mutex::default() }
    }

    /// The model wrote this, whole.
    pub fn said(&self, text: &str) {
        if let Some(text) = worth_keeping(text) {
            self.held().push(text);
        }
    }

    /// The agent does this now: words before it were not its last.
    pub fn next(&self, a: &Activity) {
        if a.action.kind == "write" {
            return;
        }
        for text in std::mem::take(&mut *self.held()) {
            // the store is let go before the event
            let kept = self.app.db().add_aside(self.group_id, self.member, self.run_id, &text);
            match kept {
                Ok(message) => self.app.emit(Event::Aside { group_id: self.group_id, message }),
                Err(e) => eprintln!("quattro: keeping what {} said: {e:#}", self.member),
            }
        }
    }

    fn held(&self) -> std::sync::MutexGuard<'_, Vec<String>> {
        self.held.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// The text as it is kept; `None` for one that says nothing ("done", a lone sign).
fn worth_keeping(text: &str) -> Option<String> {
    let text = text.trim();
    let words = text.trim_matches(|c: char| !c.is_alphanumeric()).to_lowercase();
    if matches!(words.as_str(), "" | "done" | "ok" | "okay" | "完成" | "已完成" | "好" | "好的") {
        return None;
    }
    if text.chars().count() <= MAX_CHARS {
        return Some(text.to_string());
    }
    let cut: String = text.chars().take(MAX_CHARS).collect();
    Some(format!("{}…", cut.trim_end()))
}

#[cfg(test)]
pub(crate) mod tests {
    use std::path::PathBuf;

    use super::*;
    use crate::app::Config;
    use crate::engine::TurnCtx;
    use crate::model::MessageKind;
    use crate::store::{MemberConfig, Store};

    /// Runs `turn` as a member's turn on the engine reporting as the
    /// scheduler has it, and gives the asides kept, as the app was told of them.
    pub(crate) async fn replay(engine: &str, turn: impl AsyncFnOnce(TurnCtx<'_>)) -> Vec<String> {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().to_path_buf();
        let cfg = Config { home: home.clone(), port: 0, max_running: 4, bin: PathBuf::new(), token: String::new() };
        let app = App::new(cfg, Store::memory());
        let member = {
            let db = app.db();
            let g = db.create_group("demo", &home.to_string_lossy()).unwrap();
            let on = MemberConfig { engine: Some(engine.into()), ..Default::default() };
            db.create_member(g.id, "kai", true, &on).unwrap()
        };
        let mut events = app.subscribe();
        let asides = Asides::new(&app, member.group_id, &member.name, 7);
        turn(TurnCtx {
            member: &member,
            group_name: "demo",
            cwd: &home,
            home: &home,
            system: "",
            prompt: "go",
            session: None,
            run_dir: &home,
            log: &home.join("output.log"),
            env: &[],
            stop: &tokio::sync::Notify::new(),
            live: None,
            taken: &|_| {},
            hooks: None,
            activity: &|a| asides.next(&a),
            said: &|text| asides.said(text),
            posted: &|| Ok(false),
            step: &|_| {},
            usage: &|_, _| {},
            quota: &|_| {},
            kept: &|| None,
            retried: &|_| {},
            started: &|_| {},
            handoff: &|_| {},
            reload: false,
            adopt: None,
            fork: None,
        })
        .await;
        let mut told = vec![];
        while let Ok(e) = events.try_recv() {
            let Event::Aside { message, .. } = e else { continue };
            assert_eq!((message.sender.as_str(), message.kind.as_str(), message.run_id), ("kai", "aside", Some(7)));
            told.push(message.text);
        }
        let kept = app.db().messages_and_asides(member.group_id, 0, None, 100).unwrap();
        assert_eq!(kept.into_iter().filter(|m| m.kind == MessageKind::Aside).map(|m| m.text).collect::<Vec<_>>(), told);
        told
    }

    #[test]
    fn empty_words_are_left_out_and_long_ones_cut() {
        for nothing in ["", " \n", "done", "Done.", "**Done**", "OK!", "好的。", "…"] {
            assert_eq!(worth_keeping(nothing), None, "{nothing:?}");
        }
        assert_eq!(
            worth_keeping(" Done with the parser, now its tests.\n").unwrap(),
            "Done with the parser, now its tests."
        );
        assert_eq!(worth_keeping("两行\n都留").unwrap(), "两行\n都留");
        let long = worth_keeping(&"长".repeat(MAX_CHARS + 1)).unwrap();
        assert_eq!(long.chars().count(), MAX_CHARS + 1);
        assert!(long.ends_with('…'));
    }
}
