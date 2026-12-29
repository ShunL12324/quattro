//! Wake-up scheduling, listing and cancellation (`wake`).

use anyhow::{Context, Result, bail};
use serde_json::{Value, json};

use crate::wakeups::Repeat;

use super::client::{Ctx, urlencode};

pub(super) struct Wake {
    pub(super) after: Option<String>,
    pub(super) at: Option<String>,
    pub(super) repeat: Option<String>,
    pub(super) target: Option<String>,
    pub(super) when: bool,
    pub(super) watch: bool,
    pub(super) every: Option<String>,
    pub(super) until: Option<String>,
    pub(super) card: Option<i64>,
    pub(super) cancel: Option<i64>,
    pub(super) note: Option<String>,
    pub(super) cmd: Vec<String>,
}

pub(super) fn wake(ctx: &Ctx, w: Wake) -> Result<()> {
    let Wake { after, at, repeat, target, when, watch, every, until, card, cancel, note, cmd } = w;
    let c = &ctx.client;
    if let Some(id) = cancel {
        c.send("DELETE", &ctx.path(&format!("/wakeups/{id}?by={}", urlencode(&ctx.me))), None)?;
        println!("wake-up #{id} cancelled");
        return Ok(());
    }
    let Some(note) = note else {
        if after.is_some() || at.is_some() || when || watch || target.is_some() || card.is_some() || !cmd.is_empty() {
            bail!("include a note describing what to do when woken");
        }
        let mine: Vec<Value> = c.json("GET", &ctx.path(&format!("/wakeups?by={}", urlencode(&ctx.me))), None)?;
        if mine.is_empty() {
            println!("no wake-ups");
        }
        for w in mine {
            println!("{}", wake_line(&w));
        }
        return Ok(());
    };
    if !when && !watch && !cmd.is_empty() {
        bail!("a command after -- needs --when or --watch");
    }
    let member = target.as_deref().unwrap_or(&ctx.me).trim_start_matches('@');
    let mut body = json!({ "member": member, "by":ctx.me, "note": note, "card": card });
    match (after, at, when || watch) {
        (Some(d), None, false) => {
            let secs = duration(&d)?;
            body["due_at"] = json!((chrono::Local::now() + chrono::Duration::seconds(secs)).to_rfc3339());
        }
        (None, Some(t), false) => {
            if let Some(rule) = repeat.as_deref() {
                body["repeat"] = json!(parse_repeat(rule, &t)?);
            } else {
                body["due_at"] = json!(at_time(&t)?.to_rfc3339());
            }
        }
        (None, None, true) => {
            if cmd.is_empty() {
                bail!("--when and --watch need the command after `--`, e.g. --when -- bash -c \"…\"");
            }
            body["cmd"] = json!(cmd);
            body["cwd"] = json!(std::env::current_dir()?.to_string_lossy());
            if let Some(e) = every {
                body["every"] = json!(duration(&e)?);
            }
            body["watch"] = json!(watch);
            if let Some(t) = until {
                body["until"] = json!(until_time(&t)?.to_rfc3339());
            }
        }
        _ => bail!("one of --in, --at, --when or --watch"),
    }
    let v: Value = c.json("POST", &ctx.path("/wakeups"), Some(body))?;
    println!("{}", wake_line(&v["wakeup"]));
    if let Some(hint) = v["hint"].as_str() {
        println!("{hint}");
    }
    if v["wakeup"]["cmd"].is_array() {
        println!("first check runs now. If already true or the command fails to start, {member} wakes immediately");
    }
    if watch {
        println!("it goes on after it has fired, until `quattro wake --cancel {}`", v["wakeup"]["id"]);
    } else if repeat.is_none() && member == ctx.me {
        println!("end your turn now; you are woken then");
    }
    Ok(())
}

fn parse_repeat(rule: &str, time: &str) -> Result<Repeat> {
    let at = chrono::NaiveTime::parse_from_str(time.trim(), "%H:%M")
        .context("--repeat needs --at HH:MM in local time")?
        .format("%H:%M")
        .to_string();
    let lower = rule.trim().to_ascii_lowercase();
    let days = match lower.as_str() {
        "daily" | "everyday" | "day" => return Ok(Repeat::Daily { at }),
        "weekdays" => vec![1, 2, 3, 4, 5],
        "weekends" => vec![6, 7],
        s if s.starts_with("monthly:") => {
            let day = s
                .strip_prefix("monthly:")
                .and_then(|n| n.parse().ok())
                .filter(|d| (1..=31).contains(d))
                .context("use monthly:1 through monthly:31")?;
            return Ok(Repeat::Monthly { at, day });
        }
        s => {
            let mut days = Vec::new();
            for name in s.split(',') {
                let day = name.trim().parse::<chrono::Weekday>().map_err(|_| {
                    anyhow::anyhow!("--repeat expects daily, weekdays, weekends, mon,wed,fri or monthly:15")
                })?;
                days.push(day.number_from_monday());
            }
            days.sort_unstable();
            days.dedup();
            days
        }
    };
    Ok(Repeat::Weekly { at, days })
}

fn schedule_line(rule: &Repeat, w: &Value, due: &str) -> String {
    let when = match rule {
        Repeat::Daily { at } => format!("every day at {at}"),
        Repeat::Weekly { at, days } => {
            let days = match days.as_slice() {
                [1, 2, 3, 4, 5] => "weekday".to_string(),
                [6, 7] => "Saturday and Sunday".to_string(),
                _ => days
                    .iter()
                    .filter_map(|d| {
                        ["", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
                            .get(usize::try_from(*d).ok()?)
                            .copied()
                    })
                    .collect::<Vec<_>>()
                    .join(", "),
            };
            format!("every {days} at {at}")
        }
        Repeat::Monthly { at, day } => {
            let end = if *day > 28 { " (last day in shorter months)" } else { "" };
            format!("on day {day} of each month{end} at {at}")
        }
    };
    let mut line = format!("{when} local time, next {}", short_time(due));
    if let Some(status) = w["last_run_status"].as_str() {
        line.push_str(&format!(", last run {status}"));
        if let Some(at) = w["last_run_at"].as_str().or_else(|| w["last_fired_at"].as_str()) {
            line.push_str(&format!(" at {}", short_time(at)));
        }
        if let Some(error) = w["last_run_error"].as_str() {
            line.push_str(&format!(" ({error})"));
        }
    }
    if let Some(at) = w["last_skipped_at"].as_str() {
        line.push_str(&format!(", skipped overlap at {}", short_time(at)));
    }
    line
}

/// One wake-up: `#3 otto at 12:20: check the CI` or `#4 otto when `cmd` (every 60s, 3 checks, last exit 1): …`.
pub(super) fn wake_line(w: &Value) -> String {
    let s = |k: &str| w[k].as_str().unwrap_or("").to_string();
    let when = match w["due_at"].as_str() {
        Some(t) => match serde_json::from_value::<Repeat>(w["repeat"].clone()) {
            Ok(rule) => schedule_line(&rule, w, t),
            Err(_) => format!("at {}", short_time(t)),
        },
        None => {
            let cmd: Vec<&str> = w["cmd"].as_array().into_iter().flatten().filter_map(|x| x.as_str()).collect();
            let kind = if w["watch"] == true { "watches" } else { "when" };
            format!("{kind} `{}` ({})", cmd.join(" "), checks_line(w))
        }
    };
    let card = w["card"].as_i64().map(|c| format!(" #card-{c}")).unwrap_or_default();
    let mut line = format!("#{} {} {when}{card}: {}", w["id"], s("member"), s("note"));
    // the last lines of the check that runs now
    let out: Vec<&str> = w["running"]["out"].as_str().unwrap_or_default().lines().collect();
    for l in &out[out.len().saturating_sub(5)..] {
        line.push_str(&format!("\n    | {l}"));
    }
    line
}

/// `every 120s, since 2026-12-29 10:00, 3 checks, last 2026-12-29 10:06 exit 1, quiet`.
fn checks_line(w: &Value) -> String {
    let time = |v: &Value| v.as_str().map(short_time);
    let mut parts = vec![format!("every {}s", w["every"])];
    parts.extend(time(&w["created_at"]).map(|t| format!("since {t}")));
    parts.extend(time(&w["until"]).map(|t| format!("until {t}")));
    parts.push(format!("{} checks", w["checks"]));
    parts.extend(time(&w["last_at"]).map(|t| {
        let code = w["last_code"].as_i64().map(|c| format!(" exit {c}")).unwrap_or_default();
        format!("last {t}{code}")
    }));
    parts.extend(time(&w["running"]["since"]).map(|t| format!("one runs since {t}")));
    let (fault, told) = (&w["state"]["fault"], &w["state"]["told"]);
    parts.push(match (time(&fault["since"]), time(&told["at"])) {
        (Some(t), _) => format!("fault since {t}: {}", fault["what"].as_str().unwrap_or_default()),
        (None, Some(t)) => format!("told {t}"),
        (None, None) => "quiet".into(),
    });
    parts.join(", ")
}

/// `90s`, `20m`, `2h`, `1h30m` → seconds.
fn duration(s: &str) -> Result<i64> {
    let (mut total, mut num) = (0i64, String::new());
    for ch in s.trim().chars() {
        if ch.is_ascii_digit() {
            num.push(ch);
            continue;
        }
        let n: i64 = num.parse().map_err(|_| anyhow::anyhow!("not a duration: {s} (e.g. 90s, 20m, 1h30m)"))?;
        total += n * match ch {
            's' => 1,
            'm' => 60,
            'h' => 3600,
            'd' => 86400,
            _ => bail!("not a duration: {s} (e.g. 90s, 20m, 1h30m)"),
        };
        num.clear();
    }
    if !num.is_empty() || total <= 0 {
        bail!("not a duration: {s} (e.g. 90s, 20m, 1h30m)");
    }
    Ok(total)
}

/// `14:30` (today, or tomorrow once it has passed) or `2026-12-13T09:00` (local time).
fn at_time(s: &str) -> Result<chrono::DateTime<chrono::Local>> {
    use chrono::{Local, NaiveDateTime, NaiveTime, TimeZone};
    let local = |n: NaiveDateTime| Local.from_local_datetime(&n).earliest().context("no such local time");
    if let Ok(t) = NaiveTime::parse_from_str(s.trim(), "%H:%M") {
        return Repeat::Daily { at: t.format("%H:%M").to_string() }.next(Local::now());
    }
    for f in ["%Y-%m-%dT%H:%M", "%Y-%m-%d %H:%M", "%Y-%m-%dT%H:%M:%S"] {
        if let Ok(n) = NaiveDateTime::parse_from_str(s.trim(), f) {
            return local(n);
        }
    }
    bail!("not a time: {s} (e.g. 14:30 or 2026-12-13T09:00)")
}

/// The end of a watch: a time as above, or a date, that whole day.
fn until_time(s: &str) -> Result<chrono::DateTime<chrono::Local>> {
    match chrono::NaiveDate::parse_from_str(s.trim(), "%Y-%m-%d") {
        Ok(_) => at_time(&format!("{}T23:59", s.trim())),
        Err(_) => at_time(s),
    }
}

/// `2026-12-08 21:05` from a stored timestamp.
pub(super) fn short_time(t: &str) -> String {
    t.get(..16).unwrap_or(t).replace('T', " ")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cli::args::Cli;
    use clap::Parser;

    #[test]
    fn repeat_flags_and_descriptions() {
        let parse = |args: &str| Cli::try_parse_from(["quattro", "wake"].into_iter().chain(args.split_whitespace()));
        for args in [
            "--repeat mon,wed --at 09:00 --for otto check",
            "--when --every 2m check -- git status",
            "--at 2026-12-30T09:00 check",
            "--cancel 12",
            "--in 20m task",
            "--watch --every 2m --until 2027-01-05 check -- git status",
        ] {
            assert!(parse(args).is_ok(), "{args}");
        }
        for args in [
            "--repeat daily --in 5m check",
            "--repeat daily --at 09:00 --when check -- echo",
            "--every 5m --at 10:00 check",
            "--cancel 1 --at 10:00 check",
            "--cancel 1 --watch check",
            "--when --watch check -- echo",
            "--when --until 2027-01-05 check -- echo",
        ] {
            assert!(parse(args).is_err(), "{args}");
        }
        for bad in ["monthly:0", "monthly:32", "monday,", "week", ""] {
            assert!(parse_repeat(bad, "09:00").is_err());
        }
        assert!(parse_repeat("daily", "2026-12-30T09:00").is_err());
        for (rule, expected) in [
            ("Mon,Friday,mon", "every Monday, Friday"),
            ("daily", "every day"),
            ("weekdays", "every weekday"),
            ("weekends", "every Saturday and Sunday"),
            ("monthly:31", "last day in shorter months"),
        ] {
            let w = json!({"repeat":parse_repeat(rule,"09:00").unwrap(),"due_at":"2027-01-01T09:00:00+08:00","last_run_status":"ok"});
            let line = wake_line(&w);
            assert!(line.contains(expected) && line.contains("next 2027-01-01 09:00, last run ok"), "{line}");
        }
        for t in ["2026-12-30 09:00", "2026-12-30T09:00"] {
            assert_eq!(at_time(t).unwrap().format("%F %R").to_string(), "2026-12-30 09:00");
            assert_eq!(until_time(t).unwrap(), at_time(t).unwrap());
        }
        assert_eq!(until_time("2027-01-05").unwrap().format("%F %R").to_string(), "2027-01-05 23:59");
    }

    #[test]
    fn durations() {
        assert_eq!(duration("90s").unwrap(), 90);
        assert_eq!(duration("20m").unwrap(), 1200);
        assert_eq!(duration("1h30m").unwrap(), 5400);
        assert!(duration("20").is_err());
        assert!(duration("soon").is_err());
        assert!(duration("0m").is_err());
    }
}
