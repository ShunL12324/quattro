//! Wake-up scheduling, listing and cancellation (`wake`).

use anyhow::{Context, Result, bail};
use serde_json::{Value, json};

use crate::model::{BOSS, Member};

use super::client::{Ctx, urlencode};

pub(super) struct Wake {
    pub(super) after: Option<String>,
    pub(super) at: Option<String>,
    pub(super) when: bool,
    pub(super) every: Option<String>,
    pub(super) card: Option<i64>,
    pub(super) cancel: Option<i64>,
    pub(super) note: Option<String>,
    pub(super) cmd: Vec<String>,
}

pub(super) fn wake(ctx: &Ctx, w: Wake) -> Result<()> {
    let Wake { after, at, when, every, card, cancel, note, cmd } = w;
    let c = &ctx.client;
    if let Some(id) = cancel {
        c.send("DELETE", &ctx.path(&format!("/wakeups/{id}?by={}", urlencode(&ctx.me))), None)?;
        println!("wake-up #{id} cancelled");
        return Ok(());
    }
    let Some(note) = note else {
        let all: Vec<Value> = c.json("GET", &ctx.path("/wakeups"), None)?;
        let lead =
            c.json::<Vec<Member>>("GET", &ctx.path("/members"), None)?.iter().any(|m| m.name == ctx.me && m.is_lead);
        let mine: Vec<&Value> =
            all.iter().filter(|w| lead || ctx.me == BOSS || w["member"] == ctx.me.as_str()).collect();
        if mine.is_empty() {
            println!("no wake-ups");
        }
        for w in mine {
            println!("{}", wake_line(w));
        }
        return Ok(());
    };
    let mut body = json!({ "member": ctx.me, "note": note, "card": card });
    match (after, at, when) {
        (Some(d), None, false) => {
            let secs = duration(&d)?;
            body["due_at"] = json!((chrono::Local::now() + chrono::Duration::seconds(secs)).to_rfc3339());
        }
        (None, Some(t), false) => body["due_at"] = json!(at_time(&t)?.to_rfc3339()),
        (None, None, true) => {
            if cmd.is_empty() {
                bail!("--when needs the command after `--`, e.g. --when -- bash -c \"…\"");
            }
            body["cmd"] = json!(cmd);
            body["cwd"] = json!(std::env::current_dir()?.to_string_lossy());
            if let Some(e) = every {
                body["every"] = json!(duration(&e)?);
            }
        }
        _ => bail!("one of --in, --at or --when"),
    }
    let v: Value = c.json("POST", &ctx.path("/wakeups"), Some(body))?;
    println!("{}", wake_line(&v["wakeup"]));
    if let Some(hint) = v["hint"].as_str() {
        println!("{hint}");
    }
    if v["wakeup"]["cmd"].is_array() {
        println!("first check runs now; if already true or the command fails to start, you will be woken immediately");
    }
    println!("end your turn now; you are woken then");
    Ok(())
}

/// One wake-up: `#3 otto at 12:20: check the CI` or `#4 otto when `cmd` (every 60s, 3 checks, last exit 1): …`.
pub(super) fn wake_line(w: &Value) -> String {
    let s = |k: &str| w[k].as_str().unwrap_or("").to_string();
    let when = match w["due_at"].as_str() {
        Some(t) => format!("at {}", short_time(t)),
        None => {
            let cmd: Vec<&str> = w["cmd"].as_array().into_iter().flatten().filter_map(|x| x.as_str()).collect();
            let last = w["last_code"].as_i64().map(|c| format!(", last exit {c}")).unwrap_or_default();
            format!("when `{}` (every {}s, {} checks{last})", cmd.join(" "), w["every"], w["checks"])
        }
    };
    let card = w["card"].as_i64().map(|c| format!(" #card-{c}")).unwrap_or_default();
    format!("#{} {} {when}{card}: {}", w["id"], s("member"), s("note"))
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
        let today = local(Local::now().date_naive().and_time(t))?;
        return Ok(if today > Local::now() { today } else { today + chrono::Duration::days(1) });
    }
    for f in ["%Y-%m-%dT%H:%M", "%Y-%m-%d %H:%M", "%Y-%m-%dT%H:%M:%S"] {
        if let Ok(n) = NaiveDateTime::parse_from_str(s.trim(), f) {
            return local(n);
        }
    }
    bail!("not a time: {s} (e.g. 14:30 or 2026-12-13T09:00)")
}

/// `2026-12-08 21:05` from a stored timestamp.
pub(super) fn short_time(t: &str) -> String {
    t.get(..16).unwrap_or(t).replace('T', " ")
}

#[cfg(test)]
mod tests {
    use super::duration;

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
