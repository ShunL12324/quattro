//! Token accounting. The run, the counters needed when resuming it, and the
//! hourly breakdown always advance in one transaction.
use std::collections::{BTreeMap, HashMap};
use std::path::Path;

use anyhow::{Context, Result};
use chrono::{DateTime, Datelike, Days, Local, NaiveDate, NaiveTime, TimeDelta, TimeZone, Timelike};
use rusqlite::{Connection, OpenFlags, OptionalExtension, params};
use serde::{Deserialize, Serialize};

use super::Store;
use crate::model::{ContextUse, Run, TokenReport, Usage};

impl Store {
    pub fn needs_counters(&self, id: i64) -> Result<bool> {
        Ok(!self.conn.prepare("SELECT 1 FROM token_counters WHERE run_id = ?")?.exists([id])?)
    }

    pub fn restore_counters(&self, id: i64, counters: HashMap<String, Usage>) -> Result<()> {
        let tx = self.conn.unchecked_transaction()?;
        for (key, value) in counters {
            tx.prepare_cached("INSERT OR IGNORE INTO token_counters VALUES (?, ?, ?)")?.execute(params![
                id,
                key,
                serde_json::to_string(&value)?
            ])?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn record_usage(&self, id: i64, report: Option<TokenReport<'_>>, context: Option<ContextUse>) -> Result<Run> {
        self.record_at(id, report, context, Local::now())
    }

    fn record_at(
        &self,
        id: i64,
        report: Option<TokenReport<'_>>,
        context: Option<ContextUse>,
        at: DateTime<Local>,
    ) -> Result<Run> {
        let tx = self.conn.unchecked_transaction()?;
        let (tokens, previous): (Option<String>, Option<String>) =
            tx.query_row("SELECT tokens, context FROM runs WHERE id = ?", [id], |r| Ok((r.get(0)?, r.get(1)?)))?;
        let mut tokens: Option<Usage> = tokens.as_deref().map(serde_json::from_str).transpose()?;
        let context = context.or_else(|| previous.and_then(|c| serde_json::from_str(&c).ok()));
        if let Some(report) = report {
            let before: Option<String> = tx
                .query_row(
                    "SELECT total FROM token_counters WHERE run_id = ? AND counter = ?",
                    params![id, report.counter],
                    |r| r.get(0),
                )
                .optional()?;
            let (delta, high) = if let Some(ref before) = before {
                let mut high: Usage = serde_json::from_str(before)?;
                let delta = report.total.since(&high);
                high.add(&delta);
                (delta, high)
            } else {
                (report.first, report.total)
            };
            if before.is_none() || !delta.is_zero() {
                tx.execute(
                    "INSERT OR REPLACE INTO token_counters VALUES (?, ?, ?)",
                    params![id, report.counter, serde_json::to_string(&high)?],
                )?;
            }
            if !delta.is_zero() {
                // A turn in flight during the first upgrade may already have
                // a total. Keep its old part exactly once at the start hour.
                if let Some(old) = tokens
                    && !tx.prepare_cached("SELECT 1 FROM token_hours WHERE run_id = ?")?.exists([id])?
                {
                    let start: String = tx.query_row("SELECT started_at FROM runs WHERE id = ?", [id], |r| r.get(0))?;
                    add_hour(&tx, id, start.parse()?, "", old)?;
                }
                add_hour(&tx, id, at, report.model.unwrap_or_default(), delta)?;
                tokens.get_or_insert_default().add(&delta);
            }
        }
        let run = self.set_run_usage(id, tokens.as_ref(), context.as_ref())?;
        tx.commit()?;
        Ok(run)
    }

    /// Antigravity's ended turns without a count, until [`Self::tokens_filled`] (crate::engine::agy_tokens).
    pub fn turns_to_fill(&self) -> Result<Vec<i64>> {
        let version: i64 = self.conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        if version >= FILLED {
            return Ok(vec![]);
        }
        let mut st = self
            .conn
            .prepare("SELECT id FROM runs WHERE engine = 'agy' AND tokens IS NULL AND ended_at IS NOT NULL")?;
        Ok(st.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?)
    }

    /// Counts a turn that ended without one, at the hour it began.
    pub fn fill_tokens(&self, id: i64, used: Usage, model: Option<&str>) -> Result<()> {
        let tx = self.conn.unchecked_transaction()?;
        let sql = "UPDATE runs SET tokens = ? WHERE id = ? AND tokens IS NULL RETURNING started_at";
        let start: Option<String> =
            tx.query_row(sql, params![serde_json::to_string(&used)?, id], |r| r.get(0)).optional()?;
        if let Some(start) = start {
            let start: DateTime<Local> = start.parse()?;
            add_hour(&tx, id, start, model.unwrap_or_default(), used)?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn tokens_filled(&self) -> Result<()> {
        let version: i64 = self.conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        if version < FILLED {
            self.conn.execute_batch(&format!("PRAGMA user_version = {FILLED};"))?;
        }
        Ok(())
    }
}

/// The database's version once Antigravity's earlier turns are counted. (Done while the daemon runs, after
/// every step of `schema::migrate`: a later step there needs a higher one.)
const FILLED: i64 = 6;

fn add_hour(conn: &Connection, id: i64, at: DateTime<Local>, model: &str, delta: Usage) -> Result<()> {
    let hour = at.timestamp() - i64::from(at.minute() * 60 + at.second());
    conn.execute(
        "INSERT INTO token_hours VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(run_id, hour, model) DO UPDATE SET input = input + excluded.input,
             cache_read = cache_read + excluded.cache_read, cache_write = cache_write + excluded.cache_write,
             output = output + excluded.output",
        params![id, hour, model, delta.input, delta.cache_read, delta.cache_write, delta.output],
    )?;
    Ok(())
}

#[derive(Deserialize)]
pub struct Query {
    pub range: Range,
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Range {
    Today,
    #[serde(rename = "7d")]
    Seven,
    #[serde(rename = "30d")]
    Thirty,
    All,
}

#[derive(Serialize)]
pub struct Statistics {
    range: Range,
    from: DateTime<Local>,
    to: DateTime<Local>,
    bucket: &'static str,
    total: Usage,
    turns: usize,
    unreported: usize,
    buckets: Vec<DateTime<Local>>,
    engines: Vec<Engine>,
    models: Vec<Model>,
    threads: Vec<Thread>,
    first: Option<DateTime<Local>>,
    models_since: Option<DateTime<Local>>,
}

#[derive(Serialize, Default)]
struct Engine {
    engine: String,
    total: Usage,
    turns: usize,
    unreported: usize,
    series: Vec<Usage>,
}

#[derive(Serialize)]
struct Model {
    engine: String,
    model: Option<String>,
    total: Usage,
}

#[derive(Serialize)]
struct Thread {
    group_id: i64,
    project_id: i64,
    project: String,
    title: Option<String>,
    closed: bool,
    total: Usage,
    engines: Vec<ThreadEngine>,
    unreported: usize,
}

#[derive(Serialize)]
struct ThreadEngine {
    engine: String,
    total: Usage,
}

// Resolve each midnight separately: a day is not always 24 hours. Where
// midnight is skipped use the first representable minute of that date.
fn midnight(date: NaiveDate) -> Result<DateTime<Local>> {
    let start = date.and_time(NaiveTime::MIN);
    (0..=1440)
        .find_map(|m| Local.from_local_datetime(&(start + TimeDelta::minutes(m))).earliest())
        .context("no local start of day")
}

fn timeline(
    range: Range,
    now: DateTime<Local>,
    oldest: Option<DateTime<Local>>,
) -> Result<(&'static str, Vec<DateTime<Local>>)> {
    let today = now.date_naive();
    let mut date = match range {
        Range::Today => today,
        Range::Seven => today - Days::new(6),
        Range::Thirty => today - Days::new(29),
        Range::All => oldest.map_or(today, |t| t.date_naive().min(today)),
    };
    let mut times = Vec::new();
    if matches!(range, Range::Today | Range::Seven) {
        let mut at = midnight(date)?;
        while at <= now {
            times.push(at);
            at += TimeDelta::hours(1);
        }
        return Ok(("hour", times));
    }
    let weekly = (today - date).num_days() >= 180;
    if weekly {
        date -= TimeDelta::days(i64::from(date.weekday().num_days_from_monday()));
    }
    while date <= today {
        let at = midnight(date)?;
        if times.last() != Some(&at) {
            times.push(at);
        }
        date += TimeDelta::days(if weekly { 7 } else { 1 });
    }
    Ok((if weekly { "week" } else { "day" }, times))
}

/// Read a single snapshot through a separate WAL reader. A long history
/// never takes the mutex used by the scheduler, chat and other API calls.
pub fn read(path: &Path, range: Range) -> Result<Statistics> {
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    let tx = conn.unchecked_transaction()?;
    summarize(&tx, range, Local::now())
}

fn summarize(conn: &Connection, range: Range, now: DateTime<Local>) -> Result<Statistics> {
    let oldest = earliest_timestamp(conn, "SELECT min(unixepoch(started_at)) FROM runs")?;
    let first = earliest_timestamp(conn, "SELECT min(unixepoch(started_at)) FROM runs WHERE tokens IS NOT NULL")?;
    // (not Antigravity's: its earlier turns were counted later, some with their model)
    let models_since = earliest_timestamp(
        conn,
        "SELECT min(h.hour) FROM token_hours h JOIN runs r ON r.id = h.run_id WHERE h.model != '' AND r.engine != 'agy'",
    )?;
    let (bucket, buckets) = timeline(range, now, oldest)?;
    let from = buckets[0];
    let mut threads = load_threads(conn)?;
    let (total, engines, models) = collect_usage(conn, range, from, now, &buckets, &mut threads)?;
    let (turns, unreported, engines, models, threads) = finalize_breakdowns(engines, models, threads);
    Ok(Statistics {
        range,
        from,
        to: now,
        bucket,
        total,
        turns,
        unreported,
        buckets,
        engines,
        models,
        threads,
        first,
        models_since,
    })
}

fn earliest_timestamp(conn: &Connection, sql: &str) -> Result<Option<DateTime<Local>>> {
    let t: Option<i64> = conn.query_row(sql, [], |r| r.get(0))?;
    Ok(t.and_then(|t| Local.timestamp_opt(t, 0).single()))
}

fn load_threads(conn: &Connection) -> Result<HashMap<i64, Thread>> {
    let mut threads = HashMap::new();
    let mut groups = conn.prepare(
        "SELECT g.id, p.id, p.name, CASE WHEN g.project IS NOT NULL THEN coalesce(g.title, g.name) END,
                g.closed_at IS NOT NULL
         FROM groups g JOIN groups p ON p.id = coalesce(g.project, g.id)",
    )?;
    for row in groups.query_map([], |r| {
        Ok(Thread {
            group_id: r.get(0)?,
            project_id: r.get(1)?,
            project: r.get(2)?,
            title: r.get(3)?,
            closed: r.get(4)?,
            total: Usage::default(),
            engines: Vec::new(),
            unreported: 0,
        })
    })? {
        let t = row?;
        threads.insert(t.group_id, t);
    }
    Ok(threads)
}

fn collect_usage(
    conn: &Connection,
    range: Range,
    from: DateTime<Local>,
    now: DateTime<Local>,
    buckets: &[DateTime<Local>],
    threads: &mut HashMap<i64, Thread>,
) -> Result<(Usage, BTreeMap<String, Engine>, Vec<Model>)> {
    // Scan the runs_started index for all history, skipping the bulky step
    // and file lists. For shorter windows seek just the runs that started
    // or reported in range. Both orders keep one run's hours together.
    // Only a legacy run with no matching hours uses the old JSON.
    let window = if matches!(range, Range::All) {
        "ORDER BY unixepoch(r.started_at), r.id"
    } else {
        "AND r.id IN (SELECT id FROM runs WHERE unixepoch(started_at) BETWEEN ?1 AND ?2
                      UNION ALL SELECT run_id FROM token_hours WHERE hour BETWEEN ?1 AND ?2)
         ORDER BY r.id"
    };
    let mut statement = conn.prepare(&format!(
        "SELECT r.id, r.group_id, r.engine, coalesce(h.hour, unixepoch(r.started_at)), r.ended_at IS NOT NULL,
                CASE WHEN h.run_id IS NULL THEN r.tokens END, h.model, h.input, h.cache_read, h.cache_write, h.output
         FROM runs r LEFT JOIN token_hours h ON h.run_id = r.id
         WHERE coalesce(h.hour, unixepoch(r.started_at)) BETWEEN ?1 AND ?2 {window}"
    ))?;
    let mut rows = statement.query(params![from.timestamp(), now.timestamp()])?;
    let mut engines = BTreeMap::<String, Engine>::new();
    let mut models = Vec::<Model>::new();
    let mut previous = None;
    let mut total = Usage::default();
    let boundaries: Vec<_> = buckets.iter().map(DateTime::timestamp).collect();
    while let Some(row) = rows.next()? {
        let thread = threads.get_mut(&row.get::<_, i64>(1)?).context("missing project for turn")?;
        let name = row.get_ref(2)?.as_str()?;
        let engine = engines.entry(name.to_string()).or_insert_with(|| Engine {
            engine: name.to_string(),
            series: vec![Usage::default(); buckets.len()],
            ..Default::default()
        });
        let known = thread.engines.iter().position(|e| e.engine == name);
        if known.is_none() {
            thread.engines.push(ThreadEngine { engine: name.to_string(), total: Usage::default() });
        }
        let at = known.unwrap_or(thread.engines.len() - 1);
        let thread_engine = &mut thread.engines[at];
        let (model, used) = if let Some(model) = row.get_ref(6)?.as_str_or_null()? {
            let id = row.get::<_, i64>(0)?;
            engine.turns += usize::from(previous.replace(id) != Some(id));
            let used =
                Usage { input: row.get(7)?, cache_read: row.get(8)?, cache_write: row.get(9)?, output: row.get(10)? };
            ((!model.is_empty()).then_some(model), used)
        } else {
            engine.turns += 1;
            let Some(tokens) = row.get_ref(5)?.as_str_or_null()?.and_then(|s| serde_json::from_str::<Usage>(s).ok())
            else {
                if row.get::<_, bool>(4)? {
                    engine.unreported += 1;
                    thread.unreported += 1;
                }
                continue;
            };
            (None, tokens)
        };
        let at: i64 = row.get(3)?;
        let index = boundaries.partition_point(|t| *t <= at) - 1;
        engine.series[index].add(&used);
        engine.total.add(&used);
        thread_engine.total.add(&used);
        thread.total.add(&used);
        total.add(&used);
        if let Some(m) = models.iter_mut().find(|m| m.engine == name && m.model.as_deref() == model) {
            m.total.add(&used);
        } else {
            models.push(Model { engine: name.to_string(), model: model.map(String::from), total: used });
        }
    }
    Ok((total, engines, models))
}

fn finalize_breakdowns(
    engines: BTreeMap<String, Engine>,
    mut models: Vec<Model>,
    threads: HashMap<i64, Thread>,
) -> (usize, usize, Vec<Engine>, Vec<Model>, Vec<Thread>) {
    let mut threads: Vec<_> = threads.into_values().filter(|t| !t.engines.is_empty()).collect();
    let mut engines: Vec<_> = engines.into_values().collect();
    let turns = engines.iter().map(|e| e.turns).sum();
    let unreported = engines.iter().map(|e| e.unreported).sum();
    for t in &mut threads {
        t.engines.sort_by_key(|e| (-e.total.total(), e.engine.clone()));
    }
    threads.sort_by_key(|t| (-t.total.total(), t.group_id));
    engines.sort_by_key(|e| -e.total.total());
    models.sort_by(|a, b| {
        b.total.total().cmp(&a.total.total()).then_with(|| (&a.engine, &a.model).cmp(&(&b.engine, &b.model)))
    });
    (turns, unreported, engines, models, threads)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::MemberConfig;

    fn at(day: u32, hour: u32) -> DateTime<Local> {
        Local.with_ymd_and_hms(2026, 12, day, hour, 20, 0).earliest().unwrap()
    }

    fn turn(s: &Store, group: i64, engine: &str, start: DateTime<Local>) -> i64 {
        let cfg = MemberConfig { engine: Some(engine.to_string()), ..Default::default() };
        let m = s.create_member(group, engine, false, &cfg).unwrap();
        let run = s.create_run(&m, "").unwrap();
        s.conn.execute("UPDATE runs SET started_at = ? WHERE id = ?", params![start.to_rfc3339(), run.id]).unwrap();
        run.id
    }

    fn sum(items: impl Iterator<Item = Usage>) -> Usage {
        items.fold(Usage::default(), |mut t, u| {
            t.add(&u);
            t
        })
    }

    fn reconciles(stats: &Statistics) {
        assert_eq!(stats.total, sum(stats.engines.iter().map(|e| e.total)));
        assert_eq!(stats.total, sum(stats.models.iter().map(|m| m.total)));
        assert_eq!(stats.total, sum(stats.threads.iter().map(|t| t.total)));
        for t in &stats.threads {
            assert_eq!(t.total, sum(t.engines.iter().map(|e| e.total)));
        }
        for e in &stats.engines {
            assert_eq!(e.series.len(), stats.buckets.len());
            assert_eq!(e.total, sum(e.series.iter().copied()));
        }
    }

    #[test]
    fn hourly_growth_survives_replay_and_handover() -> Result<()> {
        let home = tempfile::tempdir()?;
        let path = home.path().join("test.db");
        let s = Store::open(&path)?;
        let project = s.create_group("first", "/first")?;
        let thread = s.begin_thread(project.id, "work", true, None)?;
        let other = s.create_group("second", "/second")?;
        let claude = turn(&s, thread.id, "claude", at(10, 23));
        let a = Usage { input: 20, cache_read: 500, cache_write: 10, output: 4 };
        let report = TokenReport { counter: "response", model: Some("A"), total: a, first: a };
        s.record_at(claude, Some(report), None, at(10, 23))?;
        let codex = turn(&s, project.id, "codex", at(11, 0));
        let b = Usage { input: 2, cache_read: 8000, cache_write: 0, output: 3 };
        let counts = TokenReport {
            counter: "session",
            total: Usage { input: 1000, output: 80, ..b },
            first: b,
            model: Some("C"),
        };
        s.record_at(codex, Some(counts), None, at(11, 0))?;
        drop(s);

        let s = Store::open(&path)?;
        s.record_at(codex, Some(counts), None, at(11, 1))?;
        let next = TokenReport { total: Usage { input: 1004, ..counts.total }, ..counts };
        s.record_at(codex, Some(next), None, at(11, 2))?;
        let grown = Usage { output: 34, ..a };
        let more = TokenReport { total: grown, first: grown, ..report };
        for r in [report, more, more, report, more] {
            s.record_at(claude, Some(r), None, at(11, 1))?;
        }
        s.record_at(claude, Some(TokenReport { counter: "second", model: Some("B"), ..report }), None, at(11, 4))?;
        s.finish_run(claude, "ok", None)?;
        s.finish_run(codex, "ok", None)?;
        assert!(!s.conn.prepare("SELECT 1 FROM token_counters")?.exists([])?);
        s.close_thread(thread.id, Some("done"))?;
        let agy = turn(&s, other.id, "agy", at(11, 6));
        s.record_at(agy, None, Some(ContextUse { used: 42, size: None }), at(11, 6))?;
        s.finish_run(agy, "ok", None)?;
        turn(&s, other.id, "claude", at(11, 7)); // still running
        let day = summarize(&s.conn, Range::Today, at(11, 8))?;
        reconciles(&day);
        // 1 Codex call + its growth of 4 input, 30 more output from A, 1 call to B.
        assert_eq!(day.total, Usage { input: 26, cache_read: 8500, cache_write: 10, output: 37 });
        assert_eq!((day.turns, day.unreported, day.models.len()), (4, 1, 3));
        assert_eq!((day.engines[1].engine.as_str(), day.engines[1].turns), ("claude", 2));
        assert_eq!(day.engines[1].series[1], Usage { output: 30, ..Default::default() });
        assert_eq!(day.engines[1].series[3], Usage::default());
        assert_eq!(day.engines[1].series[4], a);
        assert_eq!((day.engines[2].engine.as_str(), day.engines[2].unreported), ("agy", 1));
        // Sorted by everything used: Codex read far more from the cache.
        assert_eq!(day.engines[0].engine, "codex");
        assert!(day.threads[0].title.is_none());
        assert_eq!(day.threads[1].title.as_deref(), Some("work"));
        assert!(day.threads[1].closed);
        assert_eq!(day.threads[1].project, "first");
        assert_eq!(day.threads[2].unreported, 1);
        for range in [Range::Seven, Range::Thirty, Range::All] {
            let stats = summarize(&s.conn, range, at(11, 8))?;
            reconciles(&stats);
            assert_eq!(stats.turns, 4);
            assert_eq!(stats.total, sum([day.total, a].into_iter()));
            assert_eq!(stats.models[0].model.as_deref(), Some("C"));
            assert_eq!(stats.models[1].model.as_deref(), Some("A"));
            assert_eq!(stats.models[1].total, grown);
            assert_eq!(stats.first, Some(at(10, 23)));
            assert_eq!(stats.models_since, Some(at(10, 23).with_minute(0).unwrap()));
        }
        Ok(())
    }

    #[test]
    fn upgrade_keeps_old_totals_and_unknown_models() -> Result<()> {
        let home = tempfile::tempdir()?;
        let path = home.path().join("old.db");
        let s = Store::open(&path)?;
        let empty = summarize(&s.conn, Range::All, at(11, 8))?;
        assert_eq!((empty.turns, empty.first, empty.models_since), (0, None, None));
        assert!(empty.threads.is_empty());
        s.sql("DROP TRIGGER forget_token_counters; DROP TABLE token_counters; DROP TABLE token_hours; DROP INDEX runs_started;");
        let p = s.create_group("old", "/old")?;
        let old = turn(&s, p.id, "claude", at(10, 0));
        let active = turn(&s, p.id, "codex", at(10, 1));
        let a = Usage { input: 7, output: 3, ..Default::default() };
        for id in [old, active] {
            s.set_run_usage(id, Some(&a), None)?;
        }
        s.finish_run(old, "ok", None)?;
        drop(s);
        let s = Store::open(&path)?;
        let before = summarize(&s.conn, Range::All, at(11, 8))?;
        assert_eq!(before.total.total(), 20);
        assert!(before.models.iter().all(|m| m.model.is_none()));
        assert!(before.models_since.is_none());
        assert!(s.needs_counters(active)?);
        let log = home.path().join("output.log");
        std::fs::write(
            &log,
            r#"{"method":"thread/tokenUsage/updated","params":{"threadId":"thread","tokenUsage":{"last":{"inputTokens":7,"outputTokens":3},"total":{"inputTokens":70,"outputTokens":30}}}}"#,
        )?;
        let counters = crate::engine::old_counters(&log, "codex", a).unwrap();
        s.restore_counters(active, counters)?;
        let prior = TokenReport {
            counter: "thread",
            model: Some("new"),
            first: a,
            total: Usage { input: 70, output: 30, ..Default::default() },
        };
        s.record_at(active, Some(prior), None, at(11, 0))?;
        assert_eq!(s.run(active)?.tokens, Some(a));
        let r = TokenReport { total: Usage { input: 77, output: 33, ..Default::default() }, ..prior };
        s.record_at(active, Some(r), None, at(11, 1))?;
        s.record_at(active, Some(r), None, at(11, 2))?;
        let after = summarize(&s.conn, Range::All, at(11, 8))?;
        reconciles(&after);
        assert_eq!((after.turns, after.total.total()), (2, 30));
        assert_eq!(s.run(active)?.tokens.unwrap().total(), 20);
        assert_eq!(summarize(&s.conn, Range::Today, at(11, 8))?.total, a);
        assert_eq!(summarize(&s.conn, Range::All, at(11, 8) + Days::new(190))?.bucket, "week");
        Ok(())
    }

    #[test]
    fn earlier_turns_are_filled_in_once() -> Result<()> {
        let s = Store::memory();
        let p = s.create_group("old", "/old")?;
        let [silent, counted, active] =
            [(1, "agy"), (2, "agy"), (3, "agy")].map(|(h, e)| turn(&s, p.id, &format!("{e}{h}"), at(10, h)));
        s.sql("UPDATE runs SET engine = 'agy'");
        let (a, b) = (Usage { input: 7, output: 3, ..Default::default() }, Usage { input: 1, ..Default::default() });
        s.record_at(counted, Some(TokenReport { counter: "turn", total: b, first: b, model: None }), None, at(10, 2))?;
        s.finish_run(silent, "ok", None)?;
        s.finish_run(counted, "ok", None)?;
        assert_eq!(s.turns_to_fill()?, [silent]);
        for id in [silent, silent, counted] {
            s.fill_tokens(id, a, Some("m"))?;
        }
        let day = summarize(&s.conn, Range::Today, at(10, 8))?;
        reconciles(&day);
        assert_eq!((day.total.total(), day.turns, day.unreported), (11, 3, 0));
        assert_eq!((day.engines[0].series[1], day.engines[0].series[2]), (a, b));
        s.finish_run(active, "ok", None)?;
        assert_eq!(s.turns_to_fill()?, [active]);
        s.tokens_filled()?;
        assert!(s.turns_to_fill()?.is_empty());
        Ok(())
    }

    #[test]
    #[ignore = "timing on an optimized build"]
    fn history_100k() -> Result<()> {
        let home = tempfile::tempdir()?;
        let path = home.path().join("history.db");
        let s = Store::open(&path)?;
        let p = s.create_group("demo", "/demo")?;
        let m = s.create_member(
            p.id,
            "member",
            true,
            &MemberConfig { engine: Some("claude".into()), ..Default::default() },
        )?;
        s.conn.execute(
            "WITH RECURSIVE n(i) AS (VALUES (1) UNION ALL SELECT i+1 FROM n WHERE i<100000)
             INSERT INTO runs(id, group_id, member_id, member, engine, started_at, ended_at, tokens)
             SELECT i, ?1, ?2, 'member', CASE i%2 WHEN 0 THEN 'claude' ELSE 'codex' END,
                strftime('%Y-%m-%dT%H:%M:%SZ','now','-'||i||' minutes'), datetime('now'), ?3 FROM n",
            params![p.id, m.id, r#"{"input":40,"output":9,"cache_read":8000,"cache_write":5}"#],
        )?;
        for mode in ["legacy", "hourly"] {
            if mode == "hourly" {
                s.sql(
                    "INSERT INTO token_hours SELECT id, unixepoch(started_at)/3600*3600, 'model'||id%6,
                    40, 8000, 5, 9 FROM runs;",
                );
            }
            let mut times = Vec::new();
            for _ in 0..5 {
                let start = std::time::Instant::now();
                let stats = read(&path, Range::All)?;
                let _ = serde_json::to_vec(&stats)?;
                times.push(start.elapsed());
                assert_eq!(stats.turns, 100000);
                assert_eq!(stats.total.total(), 805400000);
                reconciles(&stats);
            }
            times.sort_unstable();
            println!("{mode} 100k turns including JSON: {times:?}, median {:?}", times[2]);
        }
        Ok(())
    }
}
