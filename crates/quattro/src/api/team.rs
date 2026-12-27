//! HTTP routes for team roster, recruiting, member configuration, dismissal, rejoin, and actions.

use axum::Json;
use axum::extract::{Path, Query, State};
use serde::Deserialize;
use serde_json::json;

use super::{ApiResult, AppState, group, ok};
use crate::model::{BOSS, Member};
use crate::store::MemberConfig;

pub(super) async fn list_members(State(app): AppState, Path(key): Path<String>) -> ApiResult {
    let g = group(&app, &key)?;
    let members = app.db().members(g.id)?;
    ok(app.members_with_usage(members)?)
}

pub(super) async fn show_member(State(app): AppState, Path((key, name)): Path<(String, String)>) -> ApiResult {
    let g = group(&app, &key)?;
    let m = app.member(g.id, &name)?;
    ok(app.members_with_usage(vec![m])?.pop())
}

#[derive(Deserialize)]
pub(super) struct Recruit {
    by: Option<String>,
    /// None: a free one is picked.
    #[serde(default)]
    name: String,
    #[serde(flatten)]
    cfg: MemberConfig,
}

#[derive(Deserialize)]
pub(super) struct NamesQuery {
    #[serde(default)]
    like: String,
    except: Option<String>,
}

/// Free names for a member, and what speaks against the one being typed (crate::names).
pub(super) async fn names(State(app): AppState, Path(key): Path<String>, Query(q): Query<NamesQuery>) -> ApiResult {
    let g = group(&app, &key)?;
    ok(app.names(g.id, &q.like, q.except.as_deref())?)
}

pub(super) async fn recruit(State(app): AppState, Path(key): Path<String>, Json(b): Json<Recruit>) -> ApiResult {
    let g = group(&app, &key)?;
    ok(app.recruit(g.id, b.by.as_deref().unwrap_or(BOSS), &b.name, b.cfg)?)
}

pub(super) async fn configure(
    State(app): AppState,
    Path((key, name)): Path<(String, String)>,
    Json(b): Json<Configure>,
) -> ApiResult {
    let g = group(&app, &key)?;
    ok(app.edit_member(g.id, b.by.as_deref().unwrap_or(BOSS), &name, b.name.as_deref(), b.cfg)?)
}

#[derive(Deserialize)]
pub(super) struct Configure {
    by: Option<String>,
    /// Another name for the member.
    name: Option<String>,
    #[serde(flatten)]
    cfg: MemberConfig,
}

#[derive(Deserialize)]
pub(super) struct By {
    by: Option<String>,
}

/// Dismissed members, the most recently dismissed first.
pub(super) async fn list_former(State(app): AppState, Path(key): Path<String>) -> ApiResult {
    let g = group(&app, &key)?;
    ok(app.former(g.id)?)
}

/// Brings a dismissed member back (lead or boss).
pub(super) async fn rejoin(State(app): AppState, Path((key, id)): Path<(String, i64)>, Json(b): Json<By>) -> ApiResult {
    let g = group(&app, &key)?;
    ok(app.rejoin(g.id, b.by.as_deref().unwrap_or(BOSS), id).await?)
}

pub(super) async fn dismiss(
    State(app): AppState,
    Path((key, name)): Path<(String, String)>,
    Query(q): Query<By>,
) -> ApiResult {
    let g = group(&app, &key)?;
    app.dismiss(g.id, q.by.as_deref().unwrap_or(BOSS), &name)?;
    ok(json!({ "ok": true }))
}

pub(super) async fn member_action(
    State(app): AppState,
    Path((key, name, action)): Path<(String, String, String)>,
    Query(q): Query<By>,
) -> ApiResult {
    let g = group(&app, &key)?;
    let m: Member = match action.as_str() {
        "stop" => crate::engine::circles::stop(&app, g.id, q.by.as_deref().unwrap_or(BOSS), &name)?,
        "retry" => app.retry(g.id, &name)?,
        "reset" => app.reset_session(g.id, &name)?,
        other => return Err(anyhow::anyhow!("unknown action {other:?} (stop, retry, reset)").into()),
    };
    ok(m)
}

#[derive(Deserialize)]
pub(super) struct Reload {
    by: String,
    /// The member to reload (the lead's call); none: `by` itself.
    member: Option<String>,
}

/// A member's engine reloads its setup (MCP servers, skills) when its next turn starts (App::reload).
pub(super) async fn reload(State(app): AppState, Path(key): Path<String>, Json(b): Json<Reload>) -> ApiResult {
    let g = group(&app, &key)?;
    ok(app.reload(g.id, &b.by, b.member.as_deref())?)
}

#[cfg(test)]
mod tests {
    use serde_json::Value;

    use super::*;
    use crate::api::router;
    use crate::app::App;
    use crate::model::Event;
    use crate::store::MessageExtra;

    /// A combined rename and configuration request checks every field before saving or telling
    /// anybody: an invalid title, figure, engine or name leaves the member untouched.
    #[tokio::test]
    async fn combined_rename_and_configure_is_atomic() {
        let home = tempfile::tempdir().unwrap();
        let cfg = crate::app::Config {
            home: home.path().into(),
            port: 0,
            max_running: 1,
            bin: std::path::PathBuf::new(),
            token: "local".into(),
        };
        let app = App::new(cfg, crate::store::Store::memory());
        let g = app
            .create_group(
                "demo",
                &home.path().to_string_lossy(),
                MemberConfig { engine: Some("claude".into()), ..Default::default() },
            )
            .unwrap();
        app.recruit(g.id, BOSS, "kai", MemberConfig { engine: Some("codex".into()), ..Default::default() }).unwrap();
        let thread = app.begin_thread(g.id, "T", None, "", &MessageExtra::default()).unwrap().0.id;

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}/api/groups/demo/members", listener.local_addr().unwrap());
        let server = tokio::spawn(axum::serve(listener, router(app.clone())).into_future());
        let client = reqwest::Client::new();
        let patch = |name: &str, body: Value| {
            let url = format!("{base}/{name}");
            let client = client.clone();
            async move {
                let res = client.patch(url).bearer_auth("local").json(&body).send().await.unwrap();
                (res.status().as_u16(), res.json::<Value>().await.unwrap_or_default())
            }
        };

        let mut events = app.subscribe();
        // Combined CLI payload: valid rename with an invalid title, figure or engine must change nothing.
        for bad in [
            json!({ "by": "lead", "name": "noa", "title": "everything that has to do with tests" }),
            json!({ "by": "lead", "name": "noa", "figure": "nobody" }),
            json!({ "by": "lead", "name": "noa", "engine": "unknown-engine" }),
        ] {
            let (status, _) = patch("kai", bad).await;
            assert_ne!(status, 200);
            assert!(app.member(g.id, "kai").is_ok() && app.member(thread, "kai").is_ok());
            assert!(app.member(g.id, "noa").is_err());
        }
        // Invalid rename with a valid config must also leave config untouched.
        let (status, _) = patch("kai", json!({ "by": "lead", "name": "lead", "title": "QA" })).await;
        assert_ne!(status, 200);
        assert_eq!(app.member(g.id, "kai").unwrap().title, "");

        let seen: Vec<_> = std::iter::from_fn(|| events.try_recv().ok()).collect();
        assert!(seen.is_empty(), "failed edits must emit no events: {seen:?}");
        let rename_notices = |gid: i64| {
            app.db()
                .messages(gid, 0, None, 50)
                .unwrap()
                .into_iter()
                .filter(|m| m.meta.as_ref().is_some_and(|v| v["code"] == "member_renamed"))
                .count()
        };
        assert_eq!((rename_notices(g.id), rename_notices(thread)), (0, 0));

        // Now a valid combined rename + configure commits both together and broadcasts once.
        let (status, body) =
            patch("kai", json!({ "by": "lead", "name": "noa", "title": "QA", "effort": "high" })).await;
        assert_eq!(status, 200, "{body}");
        assert_eq!((&body["name"], &body["title"], &body["effort"]), (&json!("noa"), &json!("QA"), &json!("high")));
        for gid in [g.id, thread] {
            let m = app.member(gid, "noa").unwrap();
            assert_eq!((m.name.as_str(), m.title.as_str(), m.effort.as_deref()), ("noa", "QA", Some("high")));
        }
        let seen: Vec<_> = std::iter::from_fn(|| events.try_recv().ok()).collect();
        assert!(
            seen.iter().any(|e| matches!(e, Event::MemberRenamed { from, to, .. } if from == "kai" && to == "noa"))
        );
        assert!(
            seen.iter()
                .any(|e| matches!(e, Event::Member { member, .. } if member.name == "noa" && member.title == "QA"))
        );
        assert_eq!(rename_notices(g.id), 1);

        server.abort();
    }
}
