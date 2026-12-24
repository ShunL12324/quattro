//! Why a run failed, and whether that is the work's fault. The network or the service being away is not:
//! the same run will do later. Each engine words that its own way.

use std::fmt;

use jiff::civil::Time;
use jiff::{Timestamp, ToSpan, ZonedDateTime, tz::TimeZone};
use serde_json::Value;

use crate::contract::Ms;
use crate::model::Again;

#[derive(Clone, Debug, PartialEq)]
pub struct Fault {
    /// For the boss.
    pub why: String,
    pub again: Again,
}

impl fmt::Display for Fault {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.why)
    }
}

impl std::error::Error for Fault {}

impl Fault {
    pub fn away(why: impl Into<String>) -> Self {
        Self { why: why.into(), again: Again::Away }
    }

    /// `kind` and `status`: what Claude Code notes beside an API error (`error`, `apiErrorStatus`).
    pub fn claude(kind: &str, status: Option<u64>, why: &str) -> Self {
        let passing = status.is_some_and(passes) || why.contains("temporar");
        let again = match kind {
            // (also said of credits that nobody bought, which no waiting brings)
            "rate_limit" => match resets(why, &ZonedDateTime::now()) {
                Some(at) => Again::Quota(at),
                None if used_up(why) => Again::UsedUp,
                None if passing => Again::Away,
                None => Again::Once,
            },
            "server_error" | "overloaded" => Again::Away,
            _ if status.is_some_and(passes) => Again::Away,
            _ => Again::Once,
        };
        let why = if why.is_empty() { "Claude Code failed without saying why" } else { why };
        Self { why: why.into(), again }
    }

    /// `info`: the `codexErrorInfo` of a turn that failed; a word, or one with the status it got.
    /// `limits`: the account's, asked for when the quota is used up.
    pub fn codex(info: &Value, why: &str, limits: Option<&Value>) -> Self {
        let named = info.as_object().and_then(|o| o.iter().next());
        let word = info.as_str().or(named.map(|(k, _)| k.as_str())).unwrap_or_default();
        let status = named.and_then(|(_, v)| v["httpStatusCode"].as_u64());
        let again = match word {
            "serverOverloaded" | "internalServerError" | "rateLimitExceeded" => Again::Away,
            "httpConnectionFailed"
            | "responseStreamConnectionFailed"
            | "responseStreamDisconnected"
            | "responseTooManyFailedAttempts"
                if status.is_none_or(passes) =>
            {
                Again::Away
            }
            USED_UP => limits.and_then(codex_resets).map_or(Again::UsedUp, Again::Quota),
            _ => Again::Once,
        };
        Self { why: why.into(), again }
    }

    /// Antigravity only has words: Go's for the network, Google's for its services.
    pub fn agy(why: &str) -> Self {
        const AWAY: [&str; 19] = [
            "dial tcp",
            "i/o timeout",
            "tls handshake timeout",
            "no such host",
            "connection refused",
            "connection reset",
            "forcibly closed",
            "actively refused",
            "proxyconnect",
            "unexpected eof",
            "network is unreachable",
            "unavailable",
            "network issue",
            "overloaded",
            "deadline exceeded",
            "http 50",
            "code 50",
            // (it could not ask for its models when it started)
            "plan model not specified",
            "unknown model key",
        ];
        let words = why.to_lowercase();
        let again = if let Some(wait) = resets_after(&words) {
            Again::Quota(Ms(Timestamp::now().as_millisecond().saturating_add(wait)))
        } else if AWAY.iter().any(|w| words.contains(w)) {
            Again::Away
        } else if ["quota", "resource_exhausted", "resource has been exhausted"].iter().any(|w| words.contains(w)) {
            Again::UsedUp
        } else {
            Again::Once
        };
        Self { why: format!("Antigravity: {why}"), again }
    }
}

/// What Codex calls a quota that is used up.
pub const USED_UP: &str = "usageLimitExceeded";

/// Whether an HTTP status is about the moment, not about what was asked.
fn passes(status: u64) -> bool {
    status >= 500 || matches!(status, 408 | 429)
}

/// Whether Claude Code says that the quota is used up: "You've hit your weekly limit", "You've reached your Opus
/// limit", "Usage limit reached", "You're out of extra usage". Not "temporarily limiting requests (not your usage
/// limit)". The boss is told by `quota` in `contract/trouble.json`.
fn used_up(why: &str) -> bool {
    let words = why.to_lowercase();
    let limit =
        ["hit your ", "reached your "].iter().any(|w| words.split_once(w).is_some_and(|(_, r)| r.contains("limit")));
    limit || ["usage limit reached", "out of usage", "out of extra usage"].iter().any(|w| words.contains(w))
}

/// "You've hit your session limit · resets 4pm (America/Los_Angeles)", or "resets Oct 3 at 9:30am (…)": the
/// next such time.
fn resets(text: &str, now: &ZonedDateTime) -> Option<Ms> {
    let (when, rest) = text.split_once("resets ")?.1.split_once('(')?;
    let zone = TimeZone::get(rest.split_once(')')?.0).ok()?;
    let now = now.with_time_zone(zone.clone());
    let words: Vec<&str> = when.split([' ', ',']).filter(|w| !w.is_empty() && *w != "at").collect();
    let (time, day) = words.split_last()?;
    let time = clock(time)?;
    let at = match day {
        [] => {
            let today = now.date().to_datetime(time).to_zoned_datetime(zone.clone()).ok()?;
            if today > now { today } else { today.checked_add(1.day()).ok()? }
        }
        [month, day] => {
            const MONTHS: &str = "janfebmaraprmayjunjulaugsepoctnovdec";
            let month = MONTHS.find(&month.get(..3)?.to_ascii_lowercase()).filter(|i| i % 3 == 0)? / 3 + 1;
            let date = |year| jiff::civil::Date::new(year, i8::try_from(month).ok()?, day.parse().ok()?).ok();
            let at = |year| date(year)?.to_datetime(time).to_zoned_datetime(zone.clone()).ok();
            at(now.year()).filter(|at| *at > now).or_else(|| at(now.year() + 1))?
        }
        _ => return None,
    };
    Some(Ms(at.timestamp().as_millisecond()))
}

/// "4pm", "9:30am", "16:00".
fn clock(text: &str) -> Option<Time> {
    let text = text.to_ascii_lowercase();
    let (digits, half) = match (text.strip_suffix("am"), text.strip_suffix("pm")) {
        (Some(d), _) => (d, Some(0)),
        (_, Some(d)) => (d, Some(12)),
        _ => (&*text, None),
    };
    let (hour, minute) = digits.split_once(':').unwrap_or((digits, "0"));
    let hour: i8 = hour.parse().ok()?;
    let hour = half.map_or(hour, |h| hour % 12 + h);
    Time::new(hour, minute.parse().ok()?, 0, 0).ok()
}

/// "Your quota will reset after 2h30m10s.", in milliseconds.
fn resets_after(words: &str) -> Option<i64> {
    let wait = words.split_once("reset after ")?.1;
    let wait: String = wait.chars().take_while(|c| c.is_ascii_digit() || "dhms".contains(*c)).collect();
    let (mut sum, mut n) = (0i64, 0i64);
    for c in wait.chars() {
        let unit = match c {
            'd' => 86_400,
            'h' => 3600,
            'm' => 60,
            's' => 1,
            _ => {
                n = n.checked_mul(10)?.checked_add(i64::from(c.to_digit(10)?))?;
                continue;
            }
        };
        (sum, n) = (sum.checked_add(n.checked_mul(unit)?)?, 0);
    }
    (sum > 0).then(|| sum.saturating_mul(1000))
}

/// When all of Codex's windows that are used up have quota again.
fn codex_resets(limits: &Value) -> Option<Ms> {
    let windows = ["primary", "secondary"].map(|w| &limits["rateLimits"][w]);
    let full = windows.into_iter().filter(|w| w["usedPercent"].as_f64().is_some_and(|p| p >= 100.0));
    full.filter_map(|w| w["resetsAt"].as_i64()).max().map(|at| Ms(at.saturating_mul(1000)))
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn what_claude_code_reports() {
        let again = |kind: &str, status, why: &str| Fault::claude(kind, status, why).again;
        // as in its transcripts
        let cut = "API Error: The response stopped arriving. The response above may be incomplete.";
        assert_eq!(again("server_error", None, cut), Again::Away);
        assert_eq!(
            again("server_error", Some(500), "API Error: 500 {\"error\":\"token refresh failed\"}"),
            Again::Away
        );
        assert_eq!(again("unknown", Some(529), "API Error: 529"), Again::Away);
        assert_eq!(again("unknown", Some(402), "API Error: 402 Add usage credits or subscribe"), Again::Once);
        assert_eq!(again("model_not_found", Some(404), "There's an issue with the selected model"), Again::Once);
        assert_eq!(again("authentication_failed", None, "Not logged in · Please run /login"), Again::Once);
        assert_eq!(again("rate_limit", None, "Usage credits are required for this model."), Again::Once);
        let busy = "API Error: Server is temporarily limiting requests (not your usage limit)";
        assert_eq!(again("rate_limit", Some(429), busy), Again::Away);
        for no_time in [
            "You've hit your limit",
            "You've hit your weekly limit · resets soon",
            "You've reached your Opus limit for this week.",
            "Claude AI usage limit reached",
            "You're out of extra usage",
        ] {
            assert_eq!(again("rate_limit", None, no_time), Again::UsedUp, "{no_time}");
            assert_eq!(again("rate_limit", Some(429), no_time), Again::UsedUp, "{no_time}");
        }
        let used_up = again("rate_limit", None, "You've hit your session limit · resets 4pm (America/Los_Angeles)");
        assert!(matches!(used_up, Again::Quota(at) if at.0 > Timestamp::now().as_millisecond()));
    }

    #[test]
    fn when_the_quota_is_there_again() {
        let now: ZonedDateTime = "2026-12-24T05:00[Asia/Shanghai]".parse().unwrap(); // 13:00 the day before in Los Angeles
        let at = |text: &str| {
            let at = resets(text, &now)?;
            Some(Timestamp::from_millisecond(at.0).unwrap().to_string())
        };
        assert_eq!(at("limit · resets 4pm (America/Los_Angeles)").as_deref(), Some("2026-12-24T00:00:00Z"));
        assert_eq!(at("limit · resets 12am (America/Los_Angeles)").as_deref(), Some("2026-12-24T08:00:00Z"));
        assert_eq!(at("limit · resets 4:30am (Asia/Shanghai)").as_deref(), Some("2026-12-24T20:30:00Z"));
        assert_eq!(at("limit · resets Dec 26 at 9am (Asia/Shanghai)").as_deref(), Some("2026-12-26T01:00:00Z"));
        assert_eq!(at("limit · resets Jan 2, 12pm (Asia/Shanghai)").as_deref(), Some("2027-01-02T04:00:00Z"));
        for unknown in
            ["limit", "resets soon (Asia/Shanghai)", "resets 4pm", "resets 4pm (Nowhere)", "resets é 1 4pm (UTC)"]
        {
            assert_eq!(at(unknown), None, "{unknown}");
        }
    }

    #[test]
    fn what_codex_reports() {
        let again = |info: Value| Fault::codex(&info, "why", None).again;
        assert_eq!(again(json!({"responseStreamDisconnected":{"httpStatusCode":null}})), Again::Away);
        assert_eq!(again(json!({"responseTooManyFailedAttempts":{"httpStatusCode":503}})), Again::Away);
        assert_eq!(again(json!({"httpConnectionFailed":{"httpStatusCode":403}})), Again::Once);
        assert_eq!(again(json!("serverOverloaded")), Again::Away);
        for own in [json!("unauthorized"), json!("contextWindowExceeded"), json!("other"), Value::Null] {
            assert_eq!(again(own), Again::Once);
        }
        let window = |used: i64, at: i64| json!({"usedPercent":used,"windowDurationMins":300,"resetsAt":at});
        let limits = |a, b| json!({"rateLimits":{"primary":a,"secondary":b}});
        let used_up = |l: &Value| Fault::codex(&json!(USED_UP), "why", Some(l)).again;
        assert_eq!(used_up(&limits(window(100, 7), window(70, 9))), Again::Quota(Ms(7000)));
        assert_eq!(used_up(&limits(window(100, 7), window(100, 9))), Again::Quota(Ms(9000)), "both have to be");
        assert_eq!(used_up(&limits(window(70, 7), Value::Null)), Again::UsedUp, "it is another limit");
        assert_eq!(again(json!(USED_UP)), Again::UsedUp, "it could not be asked");
    }

    #[test]
    fn what_antigravity_reports() {
        // as in its log
        let post = "request failed: Post \"https://daily-cloudcode-pa.googleapis.com/v1internal\": ";
        for away in ["dial tcp 172.217.117.4:443: i/o timeout", "net/http: TLS handshake timeout"] {
            assert_eq!(Fault::agy(&format!("{post}{away}")).again, Again::Away);
        }
        let told = "There was a network issue connecting to the server, please try again.";
        assert_eq!(Fault::agy(told).again, Again::Away);
        assert_eq!(Fault::agy("UNAVAILABLE (code 503): The service is currently unavailable.").again, Again::Away);
        assert_eq!(Fault::agy("no quota left").again, Again::UsedUp);
        assert_eq!(Fault::agy("RESOURCE_EXHAUSTED (code 429)").again, Again::UsedUp);
        assert_eq!(Fault::agy("reading the quota: dial tcp: i/o timeout").again, Again::Away);
        assert_eq!(Fault::agy("permission denied").again, Again::Once);
        assert!(matches!(Fault::agy("Your quota will reset after 2h30m.").again, Again::Quota(_)));
        assert_eq!(resets_after("it will reset after 1h1m1s."), Some(3_661_000));
        assert_eq!(resets_after("reset after a while"), None);
    }
}
