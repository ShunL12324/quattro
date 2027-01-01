//! HTTP routes for projects, threads, thread work goals, message moves, and the office view.

use axum::Json;
use axum::extract::{Path, Query, State};
use serde::Deserialize;
use serde_json::{Value, json};

use super::chat::NewMessage;
use super::{ApiResult, AppState, group, ok, yes};
use crate::app::App;
use crate::model::{BOSS, Group, Member};
use crate::store::{MemberConfig, Ready};

#[derive(Default, Deserialize)]
pub(super) struct GroupListQuery {
    #[serde(default)]
    unread_limit: i64,
    /// The threads too (EventsQuery::threads).
    threads: Option<String>,
}

/// Groups plus what the rail needs: the newest message id (for unread) and how many
/// messages wait on the boss.
pub(super) async fn list_groups(State(app): AppState, Query(q): Query<GroupListQuery>) -> ApiResult {
    let db = app.db();
    let mut groups = db.groups()?;
    groups.retain(|g| g.project_id.is_none() || yes(&q.threads));
    ok(groups.iter().map(|g| in_list(&app, &db, g, q.unread_limit)).collect::<anyhow::Result<Vec<_>>>()?)
}

/// A group or a thread as the lists show it.
fn in_list(app: &App, db: &crate::store::Store, g: &Group, unread_limit: i64) -> anyhow::Result<Value> {
    let mut v = serde_json::to_value(g)?;
    v["last_message_id"] = json!(db.last_shown_message_id(g.id)?);
    if unread_limit > 0 {
        v["unread_ids"] = json!(db.unread_ids(g.id, unread_limit.min(100))?);
    }
    v["conversation_snapshot"] = json!(true);
    with_work(app, db, g, &mut v)?;
    v["waiting"] = json!(db.boss_waiting(g.id)?);
    let members = db.members(g.id)?;
    let named = |status: &str| -> Vec<&str> {
        members.iter().filter(|m| m.status == status).map(|m| m.name.as_str()).collect()
    };
    let at_work = named("working");
    v["working"] = json!(at_work.len());
    v["last_mention_id"] = json!(db.last_boss_mention(g.id)?);
    v["at_work"] = json!(at_work);
    // (one that is tried again by itself needs nobody: it waits)
    let (retrying, failed): (Vec<_>, Vec<_>) =
        members.iter().filter(|m| m.status == "error").partition(|m| m.retry.is_some());
    v["failed"] = json!(failed.iter().map(|m| &m.name).collect::<Vec<_>>());
    let again = |m: &&Member| json!({ "name": m.name, "at": m.retry.as_ref().map(|r| &r.at) });
    v["retrying"] = json!(retrying.iter().map(again).collect::<Vec<_>>());
    v["stopped"] = json!(named("stopped"));
    v["waited_for"] = json!(db.waited_for(g.id)?);
    let last = db.last_said(g.id)?;
    v["last_at"] = json!(last.as_ref().map_or(&g.created_at, |m| &m.created_at));
    let line = db.last_aside(g.id)?.into_iter().chain(last).max_by_key(|m| m.id);
    v["last_line"] =
        json!(line.map(|m| json!({ "who": m.sender, "text": m.text.chars().take(LINE).collect::<String>() })));
    Ok(v)
}

/// How a thread stands (`work`), and on a project which of its chats change the same files (`shares`).
fn with_work(app: &App, db: &crate::store::Store, g: &Group, v: &mut Value) -> anyhow::Result<()> {
    if let Some(w) = db.work(g)? {
        v["work"] = serde_json::to_value(w)?;
    }
    if g.project_id.is_none() {
        v["shares"] = serde_json::to_value(app.shares(db, g.id)?)?;
    }
    Ok(())
}

/// How much of the last thing said the lists carry.
const LINE: usize = 200;

#[derive(Deserialize)]
pub(super) struct NewGroup {
    name: String,
    cwd: String,
    #[serde(default)]
    lead: MemberConfig,
}

pub(super) async fn create_group(State(app): AppState, Json(b): Json<NewGroup>) -> ApiResult {
    ok(app.create_group(&b.name, &b.cwd, b.lead)?)
}

#[derive(Default, Deserialize)]
pub(super) struct GroupQuery {
    #[serde(default)]
    conversation: bool,
    /// With the asides, as in `Page`.
    #[serde(default)]
    asides: bool,
    /// Done cards without their bodies (`Card::body_left_out`).
    #[serde(default)]
    pub(super) light: bool,
}

#[derive(serde::Serialize)]
pub(super) struct GroupDetail {
    group: Value,
    members: Vec<Member>,
    cards: Vec<crate::model::Card>,
    #[serde(skip_serializing_if = "Option::is_none")]
    messages: Option<Vec<crate::model::Message>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    asks: Option<Vec<crate::model::Message>>,
}

/// A conversation opens from one coherent read. Serialize its owned rows after releasing the database.
pub(super) async fn show_group(
    State(app): AppState,
    Path(key): Path<String>,
    Query(q): Query<GroupQuery>,
) -> ApiResult<Json<GroupDetail>> {
    let db = app.db();
    let group = db.find_group(&key)?;
    let id = group.id;
    // each with the tokens of its finished turns and its last turn (App::with_tokens), from this same read
    let mut members = db.members(id)?;
    for m in &mut members {
        m.tokens_total = db.member_tokens_done(m.id)?;
        m.last_turn_at = db.member_last_turn(m.id)?;
    }
    let mut shown = serde_json::to_value(&group)?;
    with_work(&app, &db, &group, &mut shown)?;
    Ok(Json(GroupDetail {
        group: shown,
        members,
        cards: if q.light { db.cards_light(id)? } else { db.cards(id)? },
        messages: match (q.conversation, q.asides) {
            (true, true) => Some(db.messages_and_asides(id, 0, None, 200)?),
            (true, false) => Some(db.messages(id, 0, None, 200)?),
            _ => None,
        },
        asks: if q.conversation { Some(db.open_asks(id)?) } else { None },
    }))
}

#[derive(Deserialize)]
pub(super) struct GroupPatch {
    name: Option<String>,
    cwd: Option<String>,
    chain_budget: Option<i64>,
    /// The IM channel to put the group on (`null`: none); absent: unchanged.
    #[serde(default, deserialize_with = "present")]
    im_channel: Option<Option<String>>,
    /// A thread's title, given by the boss or its lead.
    title: Option<String>,
    by: Option<String>,
}

/// A field that is there, even as `null` (`Some(None)`), apart from one that is absent (`None`).
fn present<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<Option<String>>, D::Error> {
    Option::<String>::deserialize(d).map(Some)
}

pub(super) async fn update_group(
    State(app): AppState,
    Path(key): Path<String>,
    Json(b): Json<GroupPatch>,
) -> ApiResult {
    let g = group(&app, &key)?;
    if let Some(title) = b.title {
        return ok(app.title_thread(g.id, b.by.as_deref().unwrap_or(BOSS), &title)?);
    }
    let mut g = app.update_group(g.id, b.name.as_deref(), b.cwd.as_deref(), b.chain_budget)?;
    if let Some(channel) = b.im_channel {
        g = crate::im::bind(&app, g.id, channel.as_deref().filter(|c| !c.is_empty()))?;
    }
    ok(g)
}

/// A project's threads, without main (the project itself); asked in a thread: the same.
pub(super) async fn list_threads(
    State(app): AppState,
    Path(key): Path<String>,
    Query(q): Query<GroupListQuery>,
) -> ApiResult {
    let db = app.db();
    let g = db.find_group(&key)?;
    let threads = db.threads(g.project_id.unwrap_or(g.id))?;
    ok(threads.iter().map(|g| in_list(&app, &db, g, q.unread_limit)).collect::<anyhow::Result<Vec<_>>>()?)
}

/// Who is where in a project: the members of main and of each open thread, with what they do and when
/// they last worked there; asked in a thread: the same.
pub(super) async fn office(State(app): AppState, Path(key): Path<String>) -> ApiResult {
    let db = app.db();
    let g = db.find_group(&key)?;
    ok(db.office(g.project_id.unwrap_or(g.id))?)
}

#[derive(Deserialize)]
pub(super) struct NewThread {
    /// The lead opens it in its own words (App::open_thread): `goal`, `owner`, `after`, `cards`.
    by: Option<String>,
    #[serde(flatten)]
    to: crate::work::To,
    from: Option<ForkFrom>,
    /// The boss's first message in it.
    #[serde(flatten)]
    first: NewMessage,
}

/// Splits the thread off from another chat of the project (App::begin_thread).
#[derive(Deserialize)]
struct ForkFrom {
    thread: i64,
    message: Option<i64>,
}

pub(super) async fn begin_thread(
    State(app): AppState,
    Path(key): Path<String>,
    device: Option<axum::Extension<crate::remote::host::FromDevice>>,
    Json(mut b): Json<NewThread>,
) -> ApiResult {
    let g = group(&app, &key)?;
    if let Some(by) = b.by.as_deref().filter(|by| *by != BOSS) {
        return ok(json!({ "group": app.open_thread(g.id, by, &b.to)?, "message": null }));
    }
    b.first.sent_from(&app, device);
    let from = b.from.as_ref().map(|f| (f.thread, f.message));
    let (group, message) = app.begin_thread(g.id, &b.to.title, from, &b.first.text, &b.first.extra)?;
    ok(json!({ "group": group, "message": message }))
}

/// The threads opened in the same turn as this one, as its owner is told of them.
pub(super) async fn opened_with(State(app): AppState, Path(key): Path<String>) -> ApiResult {
    let g = group(&app, &key)?;
    ok(app.db().opened_with(&g)?)
}

#[derive(Deserialize)]
pub(super) struct WorkPatch {
    by: Option<String>,
    goal: Option<String>,
    owner: Option<String>,
    after: Option<Vec<i64>>,
}

/// What a thread is for, who answers for it, what it waits on (App::update_work).
pub(super) async fn update_work(State(app): AppState, Path(key): Path<String>, Json(b): Json<WorkPatch>) -> ApiResult {
    let g = group(&app, &key)?;
    let by = b.by.as_deref().unwrap_or(BOSS);
    ok(app.update_work(g.id, by, b.goal.as_deref(), b.owner.as_deref(), b.after.as_deref())?)
}

#[derive(Deserialize)]
pub(super) struct Move {
    by: Option<String>,
    #[serde(flatten)]
    to: crate::work::To,
}

/// Moves a message of the boss's to another thread, or into a new one (App::move_message).
pub(super) async fn move_message(
    State(app): AppState,
    Path((key, id)): Path<(String, i64)>,
    Json(b): Json<Move>,
) -> ApiResult {
    let g = group(&app, &key)?;
    let by = b.by.as_deref().unwrap_or(BOSS);
    let (group, message) = app.move_message(g.id, id, by, &b.to)?;
    // (it is moved, whatever becomes of the line to the boss)
    let told = by != BOSS && crate::im::passed_on(&app, &group, &message, b.to.thread.is_none()).await.unwrap_or(false);
    ok(json!({ "group": group, "message": message, "told": told }))
}

#[derive(Deserialize)]
pub(super) struct Where {
    by: String,
    threads: Vec<i64>,
    #[serde(flatten)]
    new: crate::work::To,
}

/// The lead cannot tell where a message belongs (App::ask_where); the boss: here.
pub(super) async fn ask_where(
    State(app): AppState,
    Path((key, id)): Path<(String, i64)>,
    Json(b): Json<Where>,
) -> ApiResult {
    let g = group(&app, &key)?;
    ok(app.ask_where(g.id, id, &b.by, &b.threads, &b.new)?)
}

pub(super) async fn stay_here(State(app): AppState, Path((key, id)): Path<(String, i64)>) -> ApiResult {
    let g = group(&app, &key)?;
    ok(app.stay_here(g.id, id)?)
}

pub(super) async fn undo_move(State(app): AppState, Path((key, id)): Path<(String, i64)>) -> ApiResult {
    let g = group(&app, &key)?;
    ok(app.undo_move(g.id, id)?)
}

#[derive(Deserialize)]
pub(super) struct Closed {
    by: Option<String>,
    closed: bool,
    #[serde(default)]
    result: String,
    #[serde(default)]
    force: bool,
}

/// Closes a thread or opens it again (App::close_thread).
pub(super) async fn close_thread(State(app): AppState, Path(key): Path<String>, Json(b): Json<Closed>) -> ApiResult {
    let g = group(&app, &key)?;
    let by = b.by.unwrap_or(BOSS.into());
    if !b.closed {
        return ok(app.reopen_thread(g.id, &by)?);
    }
    let close = move || crate::checks::facts::close_thread(&app, &g, &by, &b.result, b.force);
    ok(tokio::task::spawn_blocking(close).await??)
}

#[derive(Deserialize)]
pub(super) struct MergeInto {
    by: Option<String>,
    into: i64,
    /// With both: the owner of `into` has read this thread, and it goes on there.
    goal: Option<String>,
    summary: Option<String>,
    /// It is called off.
    #[serde(default)]
    stop: bool,
}

/// One thread goes on in another (crate::work::merge).
pub(super) async fn merge_thread(State(app): AppState, Path(key): Path<String>, Json(b): Json<MergeInto>) -> ApiResult {
    let g = group(&app, &key)?;
    let by = b.by.unwrap_or(BOSS.into());
    if b.stop {
        app.stop_merge(g.id, b.into, &by)?;
        return ok(json!({}));
    }
    if b.goal.is_none() && b.summary.is_none() {
        return ok(json!({ "asked": app.begin_merge(g.id, b.into, &by)? }));
    }
    let ready = Ready { goal: b.goal.unwrap_or_default(), summary: b.summary.unwrap_or_default() };
    let (group, waits_for) = app.finish_merge(g.id, b.into, &by, &ready)?;
    ok(json!({ "group": group, "waits_for": waits_for }))
}

pub(super) async fn delete_group(State(app): AppState, Path(key): Path<String>) -> ApiResult {
    let g = group(&app, &key)?;
    app.delete_group(g.id)?;
    ok(json!({ "ok": true }))
}

#[cfg(test)]
mod thread_tests {
    use std::time::Duration;

    use axum::http::Method;

    use super::*;
    use crate::store::MessageExtra;

    /// The daemon's API as a window (or, through it, a paired computer) reaches it.
    struct Api {
        client: reqwest::Client,
        base: String,
    }

    impl Api {
        async fn call(&self, method: Method, path: &str, body: Value) -> (u16, Value) {
            let mut req = self.client.request(method.clone(), format!("{}{path}", self.base)).bearer_auth("local");
            if method != Method::GET {
                req = req.json(&body);
            }
            let res = req.send().await.unwrap();
            (res.status().as_u16(), res.json().await.unwrap_or_default())
        }

        async fn get(&self, path: &str) -> Value {
            self.call(Method::GET, path, Value::Null).await.1
        }

        async fn post(&self, path: &str, body: Value) -> (u16, Value) {
            self.call(Method::POST, path, body).await
        }

        /// The event stream's events up to the message `text`.
        async fn events_until(mut stream: reqwest::Response, text: &str) -> Vec<Value> {
            let (mut buf, mut out) = (String::new(), vec![]);
            loop {
                let chunk = tokio::time::timeout(Duration::from_secs(20), stream.chunk()).await.unwrap().unwrap();
                buf.push_str(&String::from_utf8_lossy(&chunk.unwrap()));
                while let Some((line, rest)) = buf.split_once('\n') {
                    let event = line.strip_prefix("data:").and_then(|d| serde_json::from_str::<Value>(d).ok());
                    buf = rest.to_string();
                    let Some(mut e) = event else { continue };
                    if e["kind"] == "remote_event" {
                        e = e["event"].take();
                    }
                    let last = e["message"]["text"] == text;
                    out.push(e);
                    if last {
                        return out;
                    }
                }
            }
        }
    }

    /// From a window here and from a paired computer. An older version of either still sends the switch
    /// that turned Headquarters on and off: it is taken and changes nothing.
    #[test]
    fn a_thread_is_shown_changed_and_moved_to() {
        crate::remote::host::tests::with_pair(async |pair| {
            for (app, root) in [(&pair.guest, ""), (&pair.host, "/r/1")] {
                let api = Api { client: reqwest::Client::new(), base: format!("{}{root}", pair.base) };
                tokio::spawn(crate::work::follow(app.clone()));
                let events = Api { client: reqwest::Client::new(), base: pair.base.clone() };
                let events = events.client.get(format!("{}/events?threads=true", events.base)).bearer_auth("local");
                let events = events.send().await.unwrap();
                let said = api.post("/groups/g/messages", json!({ "text": "The footer is wrong." })).await.1;
                let path = format!("/groups/g/messages/{}/move", said["id"]);
                for on in [false, true] {
                    let (status, g) = api.call(Method::PATCH, "/groups/g", json!({ "thread_tasks": on })).await;
                    assert_eq!((status, &g["thread_tasks"]), (200, &json!(true)), "{g}");
                }

                let (status, moved) = api.post(&path, json!({ "title": "Footer", "goal": "It is right." })).await;
                assert_eq!(status, 200, "{moved}");
                let t = moved["group"]["id"].as_i64().unwrap();
                assert_eq!(moved["message"]["meta"]["moved_from"]["message"], said["id"]);
                let work = api.get(&format!("/groups/{t}")).await["group"]["work"].clone();
                assert_eq!((&work["goal"], &work["owner"]), (&json!("It is right."), &json!("lead")));
                assert_eq!(api.get("/groups/g/threads").await[0]["work"], work);
                let change = json!({ "goal": "Blue.", "after": [] });
                let (status, work) = api.call(Method::PATCH, &format!("/groups/{t}/work"), change).await;
                assert_eq!((status, &work["goal"]), (200, &json!("Blue.")), "{work}");

                // what a member says about the work, and what an owner opens in its own words
                let note = json!({ "kind": "note" });
                let step = serde_json::from_value(json!({ "text": "on it", "step": note })).unwrap();
                let m = app.post(t, "lead", "on it", &step).unwrap();
                assert_eq!(m.meta.unwrap()["step"], note);

                // the lists say whose turn failed, and whom somebody stopped
                for (status, lists) in
                    [("error", [json!(["lead"]), json!([])]), ("stopped", [json!([]), json!(["lead"])])]
                {
                    let lead = app.db().members(t).unwrap()[0].id;
                    app.db().set_status(lead, status, "").unwrap();
                    let listed = api.get("/groups/g/threads").await[0].clone();
                    assert_eq!([&listed["failed"], &listed["stopped"]], [&lists[0], &lists[1]], "{listed}");
                    app.db().set_status(lead, "idle", "").unwrap();
                }
                if root.is_empty() {
                    let own = json!({ "by": "lead", "title": "Header", "goal": "It is there.", "after": [t] });
                    let (status, own) = api.post("/groups/g/threads", own).await;
                    assert_eq!((status, &own["group"]["title"]), (200, &json!("Header")), "{own}");
                }

                let (status, back) = api.call(Method::DELETE, &path, json!({})).await;
                assert_eq!((status, &back["meta"]["moved_to"]), (200, &Value::Null), "{back}");
                tokio::time::sleep(Duration::from_millis(300)).await;
                api.post("/groups/g/messages", json!({ "text": "the end" })).await;
                let seen = Api::events_until(events, "the end").await;
                let told: Vec<_> = seen.iter().filter(|e| e["kind"] == "work" && e["group_id"] == t).collect();
                assert!(told.iter().any(|e| e["work"]["goal"] == "Blue."), "{told:?}");
            }
        });
    }

    /// A thread from its first message to its end, from a window here and from a paired computer;
    /// what does not ask for threads (an older window, an older paired computer) goes on with main.
    #[test]
    #[expect(
        clippy::too_many_lines,
        reason = "the same thread and its messages must survive the entire close and reopen sequence"
    )]
    fn a_thread_is_begun_closed_and_opened_again() {
        crate::remote::host::tests::with_pair(async |pair| {
            for (app, root, paired) in [(&pair.guest, "", false), (&pair.host, "/r/1", true)] {
                let api = Api { client: reqwest::Client::new(), base: format!("{}{root}", pair.base) };
                let streams = Api { client: reqwest::Client::new(), base: pair.base.clone() };
                // an older window's switch: nothing changes
                let (status, g) = api.call(Method::PATCH, "/groups/g", json!({ "threads": false })).await;
                assert_eq!(status, if paired { 403 } else { 200 }, "{g}");
                assert!(paired || g["threads"] == true, "{g}");
                let stream =
                    |q: &str| streams.client.get(format!("{}/events{q}", streams.base)).bearer_auth("local").send();
                let (older, newer) = (stream("").await.unwrap(), stream("?threads=true").await.unwrap());

                let (status, begun) =
                    api.post("/groups/g/threads", json!({ "text": "@lead Fix the footer. Then the header." })).await;
                assert_eq!(status, 200, "{begun}");
                let t = begun["group"]["id"].as_i64().unwrap();
                assert_eq!(
                    (&begun["group"]["title"], &begun["group"]["titled"]),
                    (&json!("Fix the footer"), &json!(false))
                );
                assert_eq!(begun["message"]["group_id"], t);
                assert_ne!(api.post("/groups/g/threads", json!({ "text": " " })).await.0, 200);
                let bad = json!({ "text": "x", "reply_to": 999 });
                assert_ne!(api.post("/groups/g/threads", bad).await.0, 200);

                // the lists
                let ids =
                    |v: &Value| v.as_array().unwrap().iter().map(|g| g["id"].as_i64().unwrap()).collect::<Vec<_>>();
                assert_eq!(ids(&api.get("/groups?unread_limit=9").await), [1], "main only, unless asked");
                let all = api.get("/groups?threads=true").await;
                assert_eq!(ids(&all), [1, t], "nothing is kept of a thread that could not begin");
                assert_eq!(all[1], api.get("/groups/g/threads").await[0]);
                assert_eq!((&all[1]["project"], &all[1]["working"]), (&json!(1), &json!(0)));
                assert_eq!((&all[1]["at_work"], &all[1]["waited_for"]), (&json!([]), &json!(["lead"])));
                assert_eq!(
                    all[1]["last_line"],
                    json!({ "who": "boss", "text": "@lead Fix the footer. Then the header." })
                );

                let office = api.get("/groups/g/office").await;
                let rooms = |o: &Value| {
                    o.as_array().unwrap().iter().map(|m| m["group_id"].as_i64().unwrap()).collect::<Vec<_>>()
                };
                assert_eq!(rooms(&office), [1, t], "the lead in main and in the thread");
                assert_eq!((&office[1]["status"], &office[1]["last_turn_at"]), (&json!("idle"), &Value::Null));

                let thread = format!("/groups/{t}");
                let named = api.call(Method::PATCH, &thread, json!({ "title": "Footer" })).await.1;
                assert_eq!((&named["name"], &named["titled"]), (&json!("g · Footer"), &json!(true)));
                assert_ne!(api.call(Method::PATCH, "/groups/g", json!({ "title": "Footer" })).await.0, 200);

                // split off from it, or from main at a message; not from what is not there
                let said = begun["message"]["id"].clone();
                let split = |from: Value| json!({ "from": from });
                let (status, from) = api.post("/groups/g/threads", split(json!({ "thread": t }))).await;
                assert_eq!((status, &from["group"]["title"]), (200, &json!("(2) Footer")), "{from}");
                assert_eq!(from["message"], Value::Null);
                assert_eq!(from["group"]["origin"], json!({ "thread": t, "message": null, "whole": false }));
                let at = split(json!({ "thread": t, "message": said }));
                let (_, from) = api.post("/groups/g/threads", at).await;
                assert_eq!(from["group"]["title"], "Fix the footer");
                // a lead cannot see that a title is taken: it is told; the boss may give it twice
                let other = from["group"]["id"].as_i64().unwrap();
                assert!(app.title_thread(other, "lead", "Footer").is_err());
                assert!(app.title_thread(other, BOSS, "Footer").is_ok());
                assert!(app.title_thread(other, "lead", "Footer links").is_ok());
                assert_eq!(from["group"]["origin"]["message"], said);
                for wrong in [json!({ "thread": 1, "message": said }), json!({ "thread": 999 })] {
                    assert_ne!(api.post("/groups/g/threads", split(wrong)).await.0, 200);
                }

                // unfinished: refused with what is, until the boss says so
                let ask = MessageExtra { ask: true, ..Default::default() };
                let asked = app.post(t, "lead", "Blue or green?", &ask).unwrap().id;
                let card = app.create_card(t, "lead", "Paint it", "", None, None, &[]).unwrap().id;
                let closed = format!("{thread}/closed");
                let close = |force: bool| json!({ "closed": true, "result": "Footer is blue", "force": force });
                let (status, why) = api.post(&closed, close(false)).await;
                assert_eq!((status, &why["code"]), (409, &json!("thread_unfinished")));
                assert_eq!(why["params"]["asks"], json!([{ "id": asked, "text": "Blue or green?" }]));
                assert_eq!(why["params"]["cards"], json!([{ "id": card, "title": "Paint it", "assignee": null }]));
                assert!(app.close_thread(t, "lead", "done", true).is_err(), "not over a question to the boss");
                assert_ne!(api.post("/groups/g/closed", close(true)).await.0, 200, "main stays");
                let (status, g) = api.post(&closed, close(true)).await;
                assert_eq!((status, &g["result"]), (200, &json!("Footer is blue")));
                assert!(g["closed_at"].is_string());
                assert!(!rooms(&api.get("/groups/g/office").await).contains(&t), "a closed thread has no room");
                assert_eq!(api.get(&format!("{thread}/asks")).await, json!([]));
                assert_eq!(app.db().message(t, asked).unwrap().meta.unwrap()["withdrawn"], true);
                let told = app.db().messages(1, 0, None, 1).unwrap().pop().unwrap();
                assert_eq!(told.meta.unwrap()["code"], "thread_closed");
                assert!(app.db().waited_for(1).unwrap().is_empty(), "nobody is woken");

                // closed: nothing goes on there, whatever the window knows
                let refused = async |code: &str| {
                    let writes = [
                        (Method::POST, "/messages", json!({ "text": "@lead go" })),
                        (Method::POST, "/cards", json!({ "title": "x", "by": "boss" })),
                        (Method::PATCH, "", json!({ "title": "x" })),
                        (Method::POST, "/reload", json!({ "by": "boss", "name": "lead" })),
                    ];
                    for (method, path, body) in writes {
                        let (_, e) = api.call(method, &format!("{thread}{path}"), body).await;
                        assert_eq!(e["code"], code, "{path}: {e}");
                    }
                    assert!(app.db().members_to_wake().unwrap().iter().all(|m| m.group_id != t));
                    assert!(!api.get(&format!("{thread}/messages")).await.as_array().unwrap().is_empty());
                };
                refused("thread_closed").await;
                assert_eq!(api.post(&closed, json!({ "closed": false })).await.0, 200);
                assert!(app.db().members_to_wake().unwrap().iter().any(|m| m.group_id == t), "it goes on");

                assert_eq!(api.post("/groups/g/messages", json!({ "text": "still here" })).await.0, 200);

                // the event streams: threads only for who asked
                let seen = Api::events_until(older, "still here").await;
                assert!(seen.iter().any(|e| e["message"]["meta"]["code"] == "thread_closed"), "main's own");
                let of_thread = |e: &&Value| e["project"] == 1;
                assert!(seen.iter().all(|e| e.get("project").is_none() && e["group_id"] != t && e["group"]["id"] != t));
                let seen = Api::events_until(newer, "still here").await;
                let kinds: Vec<&str> = seen.iter().filter(of_thread).filter_map(|e| e["kind"].as_str()).collect();
                for kind in ["group", "member", "message", "card", "group_removed"] {
                    assert!(kinds.contains(&kind), "{kind}: {kinds:?}");
                }
            }
        });
    }
}
