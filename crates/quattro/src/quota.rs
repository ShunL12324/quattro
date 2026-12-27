//! How much of each engine's usage allowance is used, as the engine's own CLI reports it: never
//! from provider APIs, never touching credentials (one account per engine on this computer):
//!   codex — the app-server's `account/rateLimits/updated`, pushed after each model response of a
//!           member's turn, and `account/rateLimits/read` on a one-off app-server (at daemon start
//!           and when the app asks);
//!   agy   — `agy usage --json`, after an Antigravity turn (at most once a minute) and every
//!           [`TICK`] while its members work, at daemon start and when the app asks. It answers at
//!           once but does not exit (observed with 1.5.30), so it is ended once it has answered.
//! Claude Code reports nothing usable while it runs on a gateway or an API key (#card-660).
//!
//! A script of the user's takes the place of an engine's report (crate::usage).
//!
//! One snapshot per engine, sent to the app as `Event::Quota` when it changes and served at
//! `GET /api/quota`.

use crate::engine::Engine;
use std::collections::BTreeMap;
use std::sync::Arc;
use std::sync::PoisonError;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use anyhow::{Context, Result, bail};
use chrono::{DateTime, Utc};
use serde::Serialize;
use serde_json::{Value, json};

use crate::app::App;
use crate::model::Event;

/// How often Antigravity is asked while its members work.
const TICK: Duration = Duration::from_secs(10 * 60);
/// Antigravity is asked after a turn at most this often.
const AFTER_TURN_EVERY: Duration = Duration::from_secs(60);
/// How long an engine may take to answer.
const PROBE_TIMEOUT: Duration = Duration::from_secs(30);

/// A usage window: how much of it is used, and when it starts over.
#[derive(Serialize, Clone, Debug, Default, PartialEq)]
pub struct Window {
    /// The models sharing the window, in the engine's words (Antigravity's model groups, a Codex
    /// limit beside its main one); `None` for the engine's main limit.
    pub group: Option<String>,
    /// "5h", "weekly", or the length as the engine gives it ("24h", "90m").
    pub window: String,
    /// 0-100; `None` when a script gives an amount and no total.
    pub used_pct: Option<i64>,
    pub resets_at: Option<DateTime<Utc>>,
    /// What a script says beside it: "tokens", "usd", "requests" or "percent", and how many.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unit: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub used: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub limit: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub remaining: Option<f64>,
}

/// An engine's allowance as last reported.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Quota {
    pub engine: String,
    pub plan: Option<String>,
    pub credits: Option<f64>,
    pub windows: Vec<Window>,
    /// The engine cannot run turns now (Antigravity: no model group has any allowance left).
    pub limited: bool,
    /// When a limited engine can work again, when known.
    pub limited_until: Option<DateTime<Utc>>,
    pub observed_at: DateTime<Utc>,
    /// From the user's script; `error`: why its last run gave nothing (the numbers are older).
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub script: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<Value>,
}

impl Quota {
    pub(crate) fn new(engine: &str, windows: Vec<Window>) -> Self {
        Self {
            engine: engine.to_string(),
            plan: None,
            credits: None,
            windows,
            limited: false,
            limited_until: None,
            observed_at: Utc::now(),
            script: false,
            error: None,
        }
    }

    /// The same apart from when it was observed.
    fn same(&self, other: &Self) -> bool {
        Self { observed_at: other.observed_at, ..self.clone() } == *other
    }
}

/// The snapshots, and what paces the Antigravity asks.
#[derive(Default)]
pub struct Store {
    quotas: std::sync::Mutex<BTreeMap<String, Quota>>,
    /// Antigravity turns running now, and when one last ran.
    agy_running: AtomicUsize,
    agy_seen: std::sync::Mutex<Option<Instant>>,
    agy_asked: std::sync::Mutex<Option<Instant>>,
    /// Engines being asked now (one ask per engine at a time).
    asking: std::sync::Mutex<std::collections::HashSet<String>>,
}

impl Store {
    pub fn list(&self) -> Vec<Quota> {
        self.quotas.lock().unwrap_or_else(PoisonError::into_inner).values().cloned().collect()
    }

    /// Takes a report; the app hears of it when more than its time changed. `partial`: the report
    /// covers only its own groups (a Codex push names one limit), the others are kept.
    pub fn report(&self, app: &App, q: Quota, partial: bool) {
        // the user's script speaks for the engine
        if app.usage.script(&q.engine).is_none() {
            self.take(app, q, partial);
        }
    }

    /// What the engine's script said.
    pub fn scripted(&self, app: &App, q: Quota) {
        self.take(app, Quota { script: true, ..q }, false);
    }

    /// The engine's script gave nothing: the last good numbers stay, with their age.
    pub fn script_failed(&self, app: &App, engine: &str, error: Value) {
        let mut q = self.of(engine).unwrap_or_else(|| Quota::new(engine, vec![]));
        // (what was used up is not for longer than it said)
        if q.limited_until.is_some_and(|t| t <= Utc::now()) {
            (q.limited, q.limited_until) = (false, None);
        }
        self.take(app, Quota { script: true, error: Some(error), ..q }, false);
    }

    /// The engine's snapshot.
    pub fn of(&self, engine: &str) -> Option<Quota> {
        self.quotas.lock().unwrap_or_else(PoisonError::into_inner).get(engine).cloned()
    }

    /// Nothing is known of the engine any more (its script came or went).
    pub fn forget(&self, app: &App, engine: &str) {
        if self.of(engine).is_some() {
            self.take(app, Quota::new(engine, vec![]), false);
            self.quotas.lock().unwrap_or_else(PoisonError::into_inner).remove(engine);
        }
    }

    fn take(&self, app: &App, mut q: Quota, partial: bool) {
        let changed = {
            let mut quotas = self.quotas.lock().unwrap_or_else(PoisonError::into_inner);
            if partial && let Some(old) = quotas.get(&q.engine) {
                let mut windows: Vec<Window> =
                    old.windows.iter().filter(|w| !q.windows.iter().any(|n| n.group == w.group)).cloned().collect();
                windows.append(&mut q.windows);
                q.windows = windows;
                (q.limited, q.limited_until) = limits(&q.windows, q.limited);
            }
            let was_limited = quotas.get(&q.engine).is_some_and(|old| old.limited);
            // (a script's numbers are shown with their age: a run that finds them the same is told)
            let newer = |old: &Quota| q.script && old.observed_at != q.observed_at;
            let changed = quotas.get(&q.engine).is_none_or(|old| !old.same(&q) || newer(old));
            quotas.insert(q.engine.clone(), q.clone());
            (changed, was_limited)
        };
        let (changed, was_limited) = changed;
        // leads with members on an engine that ran out are told (crate::alerts)
        if q.limited || was_limited {
            let until = q.limited_until.map(|t| t.to_rfc3339());
            crate::alerts::engine_limited(app, &q.engine, q.limited, until.as_deref());
        }
        if changed {
            app.emit(Event::Quota { snapshot: q });
        }
    }

    /// An Antigravity turn starts or ends.
    pub fn agy_turn(&self, running: bool) {
        if running {
            self.agy_running.fetch_add(1, Ordering::SeqCst);
        } else {
            // newer Rust calls this `try_update`, which 1.93 does not have yet
            #[allow(deprecated)]
            let _ = self.agy_running.fetch_update(Ordering::SeqCst, Ordering::SeqCst, |n| n.checked_sub(1));
        }
        *self.agy_seen.lock().unwrap_or_else(PoisonError::into_inner) = Some(Instant::now());
    }

    /// Whether Antigravity members worked within the last tick.
    fn agy_active(&self) -> bool {
        self.agy_running.load(Ordering::SeqCst) > 0
            || self.agy_seen.lock().unwrap_or_else(PoisonError::into_inner).is_some_and(|t| t.elapsed() < TICK)
    }

    /// Whether Antigravity was asked less than `every` ago; else notes that it is asked now.
    fn agy_asked_within(&self, every: Duration) -> bool {
        let mut asked = self.agy_asked.lock().unwrap_or_else(PoisonError::into_inner);
        if asked.is_some_and(|t| t.elapsed() < every) {
            return true;
        }
        *asked = Some(Instant::now());
        false
    }
}

/// Whether the windows leave the engine unable to work, and until when (the latest reset of a
/// used-up window). `reported`: the engine said so itself.
fn limits(windows: &[Window], reported: bool) -> (bool, Option<DateTime<Utc>>) {
    let full: Vec<&Window> = windows.iter().filter(|w| w.used_pct >= Some(100)).collect();
    // every group out of allowance (one group's models may still be used while another's are not)
    let groups: std::collections::BTreeSet<&Option<String>> = windows.iter().map(|w| &w.group).collect();
    let all_out = !windows.is_empty() && groups.iter().all(|g| full.iter().any(|w| &w.group == *g));
    let limited = reported || all_out;
    let until = if limited { full.iter().filter_map(|w| w.resets_at).max() } else { None };
    (limited, until)
}

/// "5h", "weekly", else the length in hours or minutes.
fn window_name(mins: i64) -> String {
    match mins {
        300 => "5h".into(),
        10080 => "weekly".into(),
        m if m % 60 == 0 => format!("{}h", m / 60),
        m => format!("{m}m"),
    }
}

/// A share used, between nothing and all of it.
#[expect(clippy::cast_possible_truncation, reason = "from 0 to 100")]
pub(crate) fn percent(n: f64) -> i64 {
    n.clamp(0.0, 100.0) as i64
}

fn at(secs: i64) -> Option<DateTime<Utc>> {
    DateTime::from_timestamp(secs, 0)
}

/// A Codex `RateLimitSnapshot` (`account/rateLimits/updated`, or one of `account/rateLimits/read`).
fn codex_windows(s: &Value) -> Vec<Window> {
    let limit = s["limitId"].as_str().filter(|l| *l != "codex");
    let group = s["limitName"].as_str().or(limit).map(String::from);
    ["primary", "secondary"]
        .iter()
        .filter_map(|k| {
            let w = s.get(*k).filter(|w| w.is_object())?;
            Some(Window {
                group: group.clone(),
                window: w["windowDurationMins"].as_i64().map_or_else(|| (*k).to_string(), window_name),
                used_pct: Some(w["usedPercent"].as_i64()?.clamp(0, 100)),
                resets_at: w["resetsAt"].as_i64().and_then(at),
                ..Default::default()
            })
        })
        .collect()
}

/// A Codex snapshot as a whole report: `snapshots` are the account's limits (one for a push).
pub fn codex(snapshots: &[&Value], usable: Option<bool>) -> Quota {
    let windows = snapshots.iter().flat_map(|s| codex_windows(s)).collect();
    let mut q = Quota::new("codex", windows);
    let main = snapshots.iter().find(|s| s["limitId"].as_str().is_none_or(|l| l == "codex")).or(snapshots.first());
    if let Some(s) = main {
        q.plan = s["planType"].as_str().map(String::from);
        let c = &s["credits"];
        if c["hasCredits"] == true && c["unlimited"] != true {
            q.credits = c["balance"].as_str().and_then(|b| b.parse().ok());
        }
    }
    let reached = snapshots.iter().any(|s| !s["rateLimitReachedType"].is_null()) || usable == Some(false);
    (q.limited, q.limited_until) = limits(&q.windows, reached);
    q
}

/// The answer of `account/rateLimits/read`.
fn codex_read(r: &Value) -> Quota {
    let by_id: Vec<&Value> = r["rateLimitsByLimitId"].as_object().map(|m| m.values().collect()).unwrap_or_default();
    let snapshots = if by_id.is_empty() { vec![&r["rateLimits"]] } else { by_id };
    codex(&snapshots, r["ordinaryUsageAllowed"].as_bool())
}

/// The answer of `agy usage --json`.
fn agy(v: &Value) -> Result<Quota> {
    let Some(groups) = v.pointer("/command/data/groups").and_then(Value::as_array) else {
        bail!("agy usage: no quota groups in {}", crate::engine::one_line(&v.to_string(), 200));
    };
    let windows = groups
        .iter()
        .flat_map(|g| {
            let group = g["name"].as_str().map(String::from);
            g["buckets"].as_array().into_iter().flatten().filter_map(move |b| {
                let left = b["remaining_fraction"].as_f64()?;
                Some(Window {
                    group: group.clone(),
                    window: b["window"].as_str().unwrap_or("?").to_string(),
                    used_pct: Some(percent(((1.0 - left) * 100.0).round())),
                    resets_at: b["reset_time"]
                        .as_str()
                        .and_then(|t| DateTime::parse_from_rfc3339(t).ok())
                        .map(|t| t.with_timezone(&Utc)),
                    ..Default::default()
                })
            })
        })
        .collect();
    let mut q = Quota::new("agy", windows);
    (q.limited, q.limited_until) = limits(&q.windows, false);
    Ok(q)
}

/// Asks Codex on a one-off app-server.
async fn ask_codex() -> Result<Quota> {
    let mut s = crate::engine::catalog::Session::start("codex", &["app-server"]).await?;
    s.send(&json!({ "id": 1, "method": "initialize", "params": { "clientInfo": { "name": "quattro", "version": env!("CARGO_PKG_VERSION") } } })).await?;
    s.until(|v| (v["id"] == 1).then_some(())).await?;
    s.send(&json!({ "method": "initialized" })).await?;
    s.send(&json!({ "id": 2, "method": "account/rateLimits/read" })).await?;
    let resp = s.until(|v| (v["id"] == 2).then(|| v.clone())).await?;
    if let Some(e) = resp.get("error") {
        bail!("codex account/rateLimits/read: {}", e["message"].as_str().unwrap_or("failed"));
    }
    Ok(codex_read(&resp["result"]))
}

/// Asks Antigravity, then ends the command (it does not exit by itself).
async fn ask_agy() -> Result<Quota> {
    let mut s = crate::engine::catalog::Session::start("agy", &["usage", "--json"]).await?;
    let answer = s.until(|v| v.get("command").map(|_| v.clone())).await?;
    agy(&answer)
}

/// Asks the engine and takes its answer (none while another ask of it runs).
pub(crate) async fn ask(app: &Arc<App>, engine: &str) {
    if app.usage.script(engine).is_some() {
        return;
    }
    match Engine::parse(engine) {
        Some(Engine::Codex) => ask_once(app, engine, ask_codex()).await,
        Some(Engine::Agy) => ask_once(app, engine, ask_agy()).await,
        Some(Engine::Claude) | None => {}
    }
}

async fn ask_once(app: &App, engine: &str, query: impl Future<Output = Result<Quota>>) {
    struct Asking<'a>(&'a Store, &'a str);
    impl Drop for Asking<'_> {
        fn drop(&mut self) {
            self.0.asking.lock().unwrap_or_else(PoisonError::into_inner).remove(self.1);
        }
    }
    if !app.quota.asking.lock().unwrap_or_else(PoisonError::into_inner).insert(engine.to_string()) {
        return;
    }
    let _asking = Asking(&app.quota, engine);
    let asked = tokio::time::timeout(PROBE_TIMEOUT, query).await;
    match asked.context("no answer in time").and_then(|r| r) {
        Ok(q) => app.quota.report(app, q, false),
        Err(e) => eprintln!("quattro: {engine} quota: {e:#}"),
    }
}

/// Asks every engine with a quota that a member uses and runs the user's scripts, and waits for
/// the answers.
pub async fn refresh(app: &Arc<App>) {
    let scripts = Engine::names().filter(|e| app.usage.script(e).is_some());
    let scripts = futures_util::future::join_all(scripts.map(|e| crate::usage::check(app, e)));
    tokio::join!(scripts, ask_all(app));
}

async fn ask_all(app: &Arc<App>) {
    let used = engines_in_use(app);
    for kind in Engine::all().filter(|kind| used.iter().any(|u| u == kind.name())) {
        match kind {
            Engine::Claude => continue,
            Engine::Codex => {}
            Engine::Agy => {
                // noted as asked now (the pace of the asks after turns counts from here)
                app.quota.agy_asked_within(Duration::ZERO);
            }
        }
        ask(app, kind.name()).await;
    }
}

/// An Antigravity turn ended: asked again, at most once a minute.
pub fn after_agy_turn(app: &Arc<App>) {
    if app.quota.agy_asked_within(AFTER_TURN_EVERY) {
        return;
    }
    let app = app.clone();
    tokio::spawn(async move { ask(&app, "agy").await });
}

fn engines_in_use(app: &App) -> Vec<String> {
    let db = app.db();
    let groups = db.groups().unwrap_or_default();
    let mut engines: Vec<String> =
        groups.iter().flat_map(|g| db.members(g.id).unwrap_or_default()).map(|m| m.engine).collect();
    engines.sort();
    engines.dedup();
    engines
}

/// At start: every engine in use is asked; then Antigravity again every tick while its members work.
pub fn start(app: &Arc<App>) {
    let app = app.clone();
    tokio::spawn(async move {
        refresh(&app).await;
        loop {
            tokio::time::sleep(TICK).await;
            if app.quota.agy_active() && !app.quota.agy_asked_within(TICK / 2) {
                ask(&app, "agy").await;
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn cancelling_a_refresh_allows_an_immediate_retry() {
        let home = tempfile::tempdir().unwrap();
        let cfg = crate::app::Config {
            home: home.path().to_owned(),
            port: 0,
            max_running: 1,
            bin: Default::default(),
            token: String::new(),
        };
        let app = App::new(cfg, crate::store::Store::memory());
        for engine in ["agy", "codex"] {
            let mut first = Box::pin(ask_once(&app, engine, std::future::pending()));
            assert!(futures_util::poll!(&mut first).is_pending());
            ask_once(&app, engine, async { panic!("concurrent probe") }).await;
            drop(first);
            let q = Quota::new(engine, vec![]);
            ask_once(&app, engine, std::future::ready(Ok(q.clone()))).await;
            assert_eq!(app.quota.of(engine), Some(q));
        }
    }

    /// Asks the engines installed here (`cargo test -p quattro quota -- --ignored`).
    #[tokio::test]
    #[ignore = "asks the real Codex and Antigravity CLIs"]
    async fn asks_the_installed_engines() {
        let codex = ask_codex().await.unwrap();
        assert!(!codex.windows.is_empty(), "{codex:?}");
        let agy = ask_agy().await.unwrap();
        assert!(!agy.windows.is_empty(), "{agy:?}");
        println!("{}", serde_json::to_string_pretty(&[codex, agy]).unwrap());
    }

    #[test]
    fn codex_read_as_observed() {
        // codex-cli 0.177.3, a Pro account (#card-660)
        let r = json!({"ordinaryUsageAllowed": true, "rateLimits": {"limitId": "codex", "limitName": null, "primary": {"usedPercent": 35, "windowDurationMins": 10080, "resetsAt": 1797910567}, "secondary": null, "credits": {"hasCredits": true, "unlimited": false, "balance": "62500.0000000000"}, "planType": "pro", "rateLimitReachedType": null},
            "rateLimitsByLimitId": {"codex": {"limitId": "codex", "limitName": null, "primary": {"usedPercent": 35, "windowDurationMins": 10080, "resetsAt": 1797910567}, "secondary": null, "credits": {"hasCredits": true, "unlimited": false, "balance": "62500.0000000000"}, "planType": "pro", "rateLimitReachedType": null}}});
        let q = codex_read(&r);
        assert_eq!(q.plan.as_deref(), Some("pro"));
        assert_eq!(q.credits, Some(62500.0));
        assert_eq!(
            q.windows,
            vec![Window {
                group: None,
                window: "weekly".into(),
                used_pct: Some(35),
                resets_at: at(1797910567),
                ..Default::default()
            }]
        );
        assert!(!q.limited && q.limited_until.is_none());
    }

    #[test]
    fn codex_limit_reached() {
        let s = json!({"limitId": "codex", "primary": {"usedPercent": 100, "windowDurationMins": 300, "resetsAt": 1797900000}, "secondary": {"usedPercent": 60, "windowDurationMins": 10080, "resetsAt": 1797910567}, "rateLimitReachedType": "rate_limit_reached"});
        let q = codex(&[&s], None);
        assert_eq!(q.windows.iter().map(|w| w.window.as_str()).collect::<Vec<_>>(), ["5h", "weekly"]);
        assert!(q.limited);
        assert_eq!(q.limited_until, at(1797900000));
    }

    #[test]
    fn agy_usage_as_observed() {
        // agy 1.5.30 (#card-660), shortened
        let v = json!({"status": "SUCCESS", "command": {"name": "usage", "data": {"groups": [
            {"name": "Gemini Models", "buckets": [
                {"id": "gemini-weekly", "window": "weekly", "remaining_fraction": 0.4647085964679718, "reset_time": "2026-12-20T04:03:49Z"},
                {"id": "gemini-5h", "window": "5h", "remaining_fraction": 0.0, "reset_time": "2026-12-16T22:30:16Z"}]},
            {"name": "Claude and GPT models", "buckets": [
                {"id": "3p-weekly", "window": "weekly", "remaining_fraction": 1},
                {"id": "3p-5h", "window": "5h", "remaining_fraction": 1}]}]}}});
        let q = agy(&v).unwrap();
        assert_eq!(q.windows.len(), 4);
        assert_eq!(q.windows[0].used_pct, Some(54));
        assert_eq!(q.windows[1].used_pct, Some(100));
        assert_eq!(q.windows[1].resets_at.unwrap().to_rfc3339(), "2026-12-16T22:30:16+00:00");
        assert_eq!(
            q.windows[2],
            Window {
                group: Some("Claude and GPT models".into()),
                window: "weekly".into(),
                used_pct: Some(0),
                resets_at: None,
                ..Default::default()
            }
        );
        // one group used up, the other not: the engine still works
        assert!(!q.limited);
        assert!(agy(&json!({"status": "ERROR"})).is_err());
    }

    #[test]
    fn every_group_used_up_limits_until_the_latest_reset() {
        let w = |g: &str, pct, reset| Window {
            group: Some(g.into()),
            window: "5h".into(),
            used_pct: Some(pct),
            resets_at: at(reset),
            ..Default::default()
        };
        assert_eq!(limits(&[w("a", 100, 10), w("b", 100, 20)], false), (true, at(20)));
        assert_eq!(limits(&[w("a", 100, 10), w("b", 99, 20)], false), (false, None));
        assert_eq!(limits(&[], false), (false, None));
    }

    #[test]
    fn a_push_replaces_only_its_own_limit() {
        let home = std::env::temp_dir().join(format!("quattro-quota-{}", std::process::id()));
        let cfg = crate::app::Config { home, port: 0, max_running: 1, bin: Default::default(), token: String::new() };
        let app = App::new(cfg, crate::store::Store::memory());
        let main =
            json!({"limitId": "codex", "primary": {"usedPercent": 10, "windowDurationMins": 10080}, "planType": "pro"});
        let other =
            json!({"limitId": "spark", "limitName": "Spark", "primary": {"usedPercent": 5, "windowDurationMins": 300}});
        let mut events = app.subscribe();
        app.quota.report(&app, codex(&[&main, &other], Some(true)), false);
        assert!(matches!(events.try_recv(), Ok(Event::Quota { .. })));
        let pushed =
            json!({"limitId": "codex", "primary": {"usedPercent": 12, "windowDurationMins": 10080}, "planType": "pro"});
        app.quota.report(&app, codex(&[&pushed], None), true);
        let q = &app.quota.list()[0];
        assert_eq!(
            q.windows.iter().map(|w| (w.group.as_deref(), w.used_pct)).collect::<Vec<_>>(),
            [(Some("Spark"), Some(5)), (None, Some(12))]
        );
        assert!(matches!(events.try_recv(), Ok(Event::Quota { .. })));
        // the same again: only its time changed, the app is not told
        app.quota.report(&app, codex(&[&pushed], None), true);
        assert!(events.try_recv().is_err());
    }
}
