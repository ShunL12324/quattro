//! A member whose connection failed is tried again by itself (store/retry.rs says when).

use std::sync::{Arc, PoisonError};
use std::time::Duration;

use anyhow::Result;

use crate::app::App;

/// Between two members that are tried again: an outage ends for all of them at once.
const TRY_GAP: Duration = Duration::from_secs(4);

/// Lets the next member go whose connection failed and whose time has come (by the clock on the wall: a
/// computer that slept through it does it now).
pub(super) fn begin_due(app: &Arc<App>) -> Result<()> {
    let mut last = app.tried_again.lock().unwrap_or_else(PoisonError::into_inner);
    // (without places nobody is woken)
    if app.cfg.max_running == 0 || last.is_some_and(|t| t.elapsed() < TRY_GAP) {
        return Ok(());
    }
    let due = app.db().due_retries()?;
    for m in due {
        if app.running.lock().unwrap_or_else(PoisonError::into_inner).contains_key(&m.id) {
            continue;
        }
        let begun = app.db().begin_retry(m.id)?;
        if let Some(m) = begun {
            *last = Some(std::time::Instant::now());
            app.emit_member(&m);
            break;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::super::{Turn, prepare, settle};
    use super::*;
    use crate::app::Config;
    use crate::engine::Outcome;
    use crate::model::{BOSS, Group, Member, Message};
    use crate::store::{MemberConfig, MessageExtra, Store};

    const BROKEN: &str = "API Error: 502 {\"error\":\"upstream request failed\"}";

    /// A group with a lead and two members, and a message waiting for kai.
    fn team(name: &str) -> (Arc<App>, Group, Member) {
        let home = std::env::temp_dir().join(format!("quattro-again-{name}-{}", std::process::id()));
        std::fs::create_dir_all(&home).unwrap();
        let cfg = Config { home: home.clone(), port: 0, max_running: 32, bin: PathBuf::new(), token: String::new() };
        let app = App::new(cfg, Store::memory());
        let g = app.db().create_group("demo", &home.to_string_lossy()).unwrap();
        let claude = MemberConfig { engine: Some("claude".into()), ..Default::default() };
        for (who, lead) in [("lead", true), ("kai", false), ("mia", false)] {
            app.db().create_member(g.id, who, lead, &claude).unwrap();
        }
        app.post(g.id, BOSS, "@kai go", &MessageExtra::default()).unwrap();
        let kai = app.member(g.id, "kai").unwrap();
        (app, g, kai)
    }

    fn begin(app: &Arc<App>, m: &Member) -> Turn {
        let m = app.db().member(m.id).unwrap();
        prepare(app, &m).unwrap()
    }

    fn fail(app: &Arc<App>, m: &Member, error: &str) -> Member {
        let t = begin(app, m);
        settle(app, &t, Outcome { error: Some(error.into()), ..Default::default() }, 0);
        app.db().member(m.id).unwrap()
    }

    /// As if the pause were over: whoever goes on now.
    fn time_passes(app: &Arc<App>) -> Vec<String> {
        app.db().retries_due_now();
        *app.tried_again.lock().unwrap() = None;
        begin_due(app).unwrap();
        app.db().members_to_wake().unwrap().into_iter().map(|m| m.name).collect()
    }

    fn told(app: &Arc<App>, g: &Group) -> Vec<Message> {
        let all = app.db().messages(g.id, 0, None, 200).unwrap();
        all.into_iter().filter(|m| m.meta.as_ref().is_some_and(|m| m["code"] == "turn_failed")).collect()
    }

    #[tokio::test]
    async fn five_tries_told_at_both_ends() {
        let (app, g, kai) = team("five");
        for n in 1..=5 {
            let m = fail(&app, &kai, BROKEN);
            let r = m.retry.expect("waits");
            assert_eq!((m.status.as_str(), r.n, r.of), ("error", n, 5));
            let pause = chrono::DateTime::parse_from_rfc3339(&r.at).unwrap().to_utc() - chrono::Utc::now();
            assert_eq!((pause.num_seconds() + 30) / 60, [5, 10, 30, 120, 360][n - 1]);
            assert!(app.db().members_to_wake().unwrap().is_empty(), "not before its time");
            assert_eq!(time_passes(&app), ["kai"]);
            let mine = app.db().pending(kai.id).unwrap();
            assert_eq!(mine.len(), 2, "what it was sent, and one note");
            assert!(mine[0].text.contains("@kai go") && mine[1].text.contains("go on only with what remains"));
            assert_eq!(told(&app, &g).len(), 1);
        }
        let m = fail(&app, &kai, BROKEN);
        assert!(m.status == "error" && m.retry.is_none());
        let told_now = told(&app, &g);
        assert_eq!(told_now.len(), 2);
        let params = |m: &Message| m.meta.as_ref().unwrap()["params"].clone();
        assert_eq!(
            (params(&told_now[0])["retry"]["n"].as_i64(), params(&told_now[1])["tries"].as_i64()),
            (Some(1), Some(5))
        );
        assert_eq!(time_passes(&app), ["lead"], "no further try, and the lead hears of it");
        // a later failure begins anew
        app.retry(g.id, "kai").unwrap();
        assert_eq!(fail(&app, &kai, BROKEN).retry.unwrap().n, 1);
    }

    #[tokio::test]
    async fn a_good_turn_ends_it_and_one_by_hand_uses_up_none() {
        let (app, g, kai) = team("hand");
        fail(&app, &kai, BROKEN);
        time_passes(&app);
        assert_eq!(fail(&app, &kai, BROKEN).retry.unwrap().n, 2);
        // a message tries at once, and there is one turn only
        app.post(g.id, BOSS, "@kai still there?", &MessageExtra::default()).unwrap();
        assert_eq!(app.db().member(kai.id).unwrap().status, "idle");
        let t = begin(&app, &kai);
        assert!(time_passes(&app).is_empty(), "none beside the running one");
        settle(&app, &t, Outcome { error: Some(BROKEN.into()), ..Default::default() }, 0);
        assert_eq!(app.db().member(kai.id).unwrap().retry.unwrap().n, 2, "the same pause again");
        app.retry(g.id, "kai").unwrap();
        let t = begin(&app, &kai);
        settle(&app, &t, Outcome { ok: true, ..Default::default() }, 0);
        assert!(app.db().pending(kai.id).unwrap().is_empty());
        app.post(g.id, BOSS, "@kai more", &MessageExtra::default()).unwrap();
        assert_eq!(fail(&app, &kai, BROKEN).retry.unwrap().n, 1, "begins anew");
    }

    #[tokio::test]
    async fn stop_pause_close_and_dismissal_end_or_hold_it() {
        let (app, g, kai) = team("stop");
        fail(&app, &kai, BROKEN);
        let m = crate::engine::circles::stop(&app, g.id, BOSS, "kai").unwrap();
        assert!(m.status == "stopped" && m.retry.is_none());
        assert!(time_passes(&app).is_empty());

        app.retry(g.id, "kai").unwrap();
        fail(&app, &kai, BROKEN);
        app.db().pause(g.id).unwrap();
        assert!(time_passes(&app).is_empty(), "nothing starts while paused");
        app.db().unpause(g.id).unwrap();
        assert_eq!(time_passes(&app), ["kai"]);

        fail(&app, &kai, BROKEN);
        app.db().remove_member(kai.id, BOSS).unwrap();
        assert!(time_passes(&app).is_empty());
        assert!(app.db().restore_member(g.id, kai.id).unwrap().retry.is_none());
    }

    #[tokio::test]
    async fn in_a_closed_thread_nothing_is_tried() {
        let (app, g, _) = team("closed");
        let (t, _) = app.begin_thread(g.id, "a matter", None, "@kai go", &MessageExtra::default()).unwrap();
        let kai = app.member(t.id, "kai").unwrap();
        let m = fail(&app, &kai, BROKEN);
        assert_eq!(app.db().waited_for(t.id).unwrap(), ["kai"], "it waits");
        assert!(crate::work::prompts::format_team(&[m]).contains("connection failed, tries again at "));
        app.close_thread(t.id, BOSS, "", true).unwrap();
        time_passes(&app);
        assert!(app.db().members_to_wake().unwrap().iter().all(|m| m.id != kai.id));
        assert!(app.db().member(kai.id).unwrap().retry.is_none());
        app.db().reopen_thread(t.id).unwrap();
        let due = app.db().members_to_wake().unwrap();
        assert!(due.iter().any(|m| m.id == kai.id), "what it was sent is there when it is opened again");
    }

    #[tokio::test]
    async fn what_does_not_pass_is_told_as_before() {
        let (app, g, kai) = team("stays");
        let m = fail(&app, &kai, "API Error: 401 invalid key");
        assert!(m.status == "error" && m.retry.is_none());
        let meta = told(&app, &g)[0].meta.clone().unwrap();
        assert!(meta["params"]["retry"].is_null() && meta["params"]["tries"].is_null());
    }

    #[tokio::test]
    async fn many_go_on_one_after_another() {
        let (app, g, kai) = team("many");
        app.post(g.id, BOSS, "@mia go", &MessageExtra::default()).unwrap();
        let mia = app.member(g.id, "mia").unwrap();
        fail(&app, &kai, BROKEN);
        fail(&app, &mia, BROKEN);
        assert_eq!(time_passes(&app), ["kai"]);
        begin_due(&app).unwrap();
        assert_eq!(app.db().members_to_wake().unwrap().len(), 1, "not in the same seconds");
        assert_eq!(time_passes(&app).len(), 2);
    }
}
