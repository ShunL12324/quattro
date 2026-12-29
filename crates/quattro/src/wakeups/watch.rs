//! What the checks of a wake-up come to: when its member is told, and what.
//!
//! Kept with the wake-up ([`State`]) and written together with the message, so that nothing is told
//! twice or lost when the daemon ends in between.
//!
//! - Exit 0: a `--when` has fired; a `--watch` tells it and goes on, silent while the next checks exit
//!   0 with the same output.
//! - A line `wake: TEXT` on stdout is told while the check runs. A check that begins with the lines of
//!   the check before it, or with its last one, does not repeat them.
//! - A fault: it could not start, was stopped from outside, or ended with 2 or more, or with 1 and
//!   something on stderr (1 without it is "not yet"). Told once it has lasted [`FAULTS`] checks or
//!   [`FAULT_MINUTES`], again after [`AGAIN_HOURS`], and when it is over.
//! - A gap: the time no check could run ([`Gap`]).

use chrono::{DateTime, Duration, Local};
use serde::{Deserialize, Serialize};

use super::{Kind, Wakeup, parse};
use crate::runtime::checks::{Look, Report};

/// A fault is told after this many checks in a row, or this long, whichever comes first.
const FAULTS: i64 = 3;
const FAULT_MINUTES: i64 = 10;
/// … and told again this many hours after each time before (the last: from then on).
const AGAIN_HOURS: [i64; 3] = [1, 6, 24];
/// A check that has run this long works, even if the ones before it failed.
const WORKS_MINUTES: i64 = 10;

/// Reports of one check kept to know them again in the next.
const LINES: usize = 100;

/// Where a wake-up's checks stand.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct State {
    /// The number of the last check begun, and whether what came of it is still to be settled.
    pub run: i64,
    pub open: bool,
    /// The check that ran was cut off in a gap: that is no fault, and the next one is due at once.
    pub cut: bool,
    pub soon: bool,
    /// The last report of this check that was told.
    pub reports: i64,
    /// What this check reported so far, and what the last check before it with a report did.
    pub lines: Vec<String>,
    pub before: Vec<String>,
    /// The exit 0 that was told: silent while it stays the same.
    pub told: Option<Told>,
    pub fault: Option<Fault>,
    /// Gaps its member has not heard of: said when it fires or ends.
    pub gaps: Vec<Gap>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Told {
    pub mark: String,
    pub at: String,
}

/// Checks failing in a row, for whatever reasons.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Fault {
    pub since: String,
    pub count: i64,
    /// The last one: `exit 2`.
    pub what: String,
    /// How often its member was told, and when last.
    pub told: usize,
    pub told_at: Option<String>,
}

/// A time in which no check could run.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Gap {
    pub from: String,
    pub to: String,
    pub cause: Option<Cause>,
    /// A check was running and was cut off.
    #[serde(default)]
    pub cut: bool,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Cause {
    Stopped,
    Asleep,
    Paused,
}

/// What a wake-up's member is told, in one message.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Say {
    /// Exit 0, with its output.
    pub met: Option<String>,
    pub reports: Vec<String>,
    /// The fault in [`State::fault`], for the first time or again.
    pub fault: bool,
    /// A fault that was told is over: from, to.
    pub recovered: Option<(String, String)>,
    /// The watch has reached its end date.
    pub ended: bool,
}

impl Say {
    pub fn is_empty(&self) -> bool {
        *self == Self::default()
    }
}

impl State {
    /// The next check begins.
    pub fn begin(&mut self) {
        if !self.lines.is_empty() {
            self.before = std::mem::take(&mut self.lines);
        }
        (self.run, self.open, self.cut, self.soon, self.reports) = (self.run + 1, true, false, false, 0);
    }

    fn report(&mut self, reports: &[Report], say: &mut Say) {
        let after = self.reports;
        for r in reports.iter().filter(|r| r.n > after) {
            // it prints again what the check before it printed, from the first line on, or its last line
            let i = self.lines.len();
            let again = (self.before.get(i) == Some(&r.text) && self.before.starts_with(&self.lines))
                || (i == 0 && self.before.last() == Some(&r.text));
            if !again {
                say.reports.push(r.text.clone());
            }
            self.lines.push(r.text.clone());
            // (one that runs for days: of so many only the last counts)
            if self.lines.len() > LINES {
                self.lines.drain(..LINES);
            }
            self.reports = r.n;
        }
    }

    fn failed(&mut self, at: &str, what: String, at_once: bool, now: DateTime<Local>, say: &mut Say) {
        let f = self.fault.get_or_insert_with(|| Fault { since: at.to_string(), ..Fault::default() });
        f.count += 1;
        f.what = what;
        say.fault = f.tell(at_once, now);
    }

    fn works(&mut self, at: &str, say: &mut Say) {
        if let Some(f) = self.fault.take().filter(|f| f.told > 0) {
            say.recovered = Some((f.since, at.to_string()));
        }
    }
}

impl Fault {
    /// Whether it is to be told now; counted as told then.
    fn tell(&mut self, at_once: bool, now: DateTime<Local>) -> bool {
        let past = |t: Option<&str>, d: Duration| t.and_then(parse).is_none_or(|t| now - t >= d);
        let due = match self.told {
            0 => at_once || self.count >= FAULTS || past(Some(&self.since), Duration::minutes(FAULT_MINUTES)),
            _ => past(self.told_at.as_deref(), Duration::hours(self.again_hours())),
        };
        if due {
            self.told += 1;
            self.told_at = Some(now.to_rfc3339());
        }
        due
    }

    /// Told at least once: how long until the next time.
    pub fn again_hours(&self) -> i64 {
        AGAIN_HOURS[self.told.clamp(1, AGAIN_HOURS.len()) - 1]
    }
}

impl Look {
    /// Which check it is about.
    pub fn run(&self) -> Option<i64> {
        match self {
            Self::None => None,
            Self::Running { run, .. }
            | Self::Ended { run, .. }
            | Self::CutOff { run, .. }
            | Self::CannotStart { run, .. } => Some(*run),
        }
    }
}

/// No check could run for this long (or the time between two checks, if that is longer): a gap.
const GAP_SECONDS: i64 = 5 * 60;

/// The time in which nothing was watched, up to now; `cause`: what just ended. A check that ran on
/// through it had none, nor one that ended a moment ago.
pub fn gap(w: &Wakeup, look: &Look, now: DateTime<Local>, cause: Option<Cause>) -> Option<Gap> {
    // (not seen yet: new, or from a version that did not write it down)
    let seen = w.seen_at.as_deref().and_then(parse)?;
    let long = |from: DateTime<Local>| (now - from).num_seconds() > w.every.max(GAP_SECONDS);
    let asleep = cause == Some(Cause::Asleep);
    let (from, cut) = match look {
        Look::Running { .. } if !asleep => return None,
        Look::Ended { at, .. } | Look::CannotStart { at, .. } if !asleep => {
            (parse(at).map_or(seen, |at| at.max(seen)), false)
        }
        // (told already, and not started again yet)
        Look::CutOff { .. } if w.state.cut => return None,
        Look::CutOff { last_seen, .. } => (parse(last_seen).unwrap_or(seen), true),
        _ => (seen, false),
    };
    (long(from) || (cut && cause.is_some())).then(|| Gap { from: from.to_rfc3339(), to: now.to_rfc3339(), cause, cut })
}

/// Between two checks: a fault that is due to be told, for the first time or again.
pub fn remind(w: &Wakeup, now: DateTime<Local>) -> Option<(Wakeup, Say)> {
    let mut n = w.clone();
    n.state.fault.as_mut()?.tell(false, now).then_some((n, Say { fault: true, ..Say::default() }))
}

/// What came of a look at the check that runs or has ended: the wake-up from now on, and what is told.
pub fn judge(w: &Wakeup, look: &Look, now: DateTime<Local>) -> (Wakeup, Say) {
    let (mut n, mut say) = (w.clone(), Say::default());
    if let Look::Running { reports, .. } | Look::Ended { reports, .. } | Look::CutOff { reports, .. } = look {
        n.state.report(reports, &mut say);
    }
    let settle = |n: &mut Wakeup, at: &str, code: Option<i32>, out: &str| {
        n.state.open = false;
        n.checks += 1;
        n.last_at = Some(at.to_string());
        n.last_code = code.map(i64::from);
        n.last_out = Some(out.to_string());
    };
    let time = now.to_rfc3339();
    match look {
        Look::None => {}
        Look::Running { since, .. } => {
            let long = parse(since).is_some_and(|t| now - t >= Duration::minutes(WORKS_MINUTES));
            // (one not told yet goes on counting: a check that dies now and then is not forgotten)
            if long && n.state.fault.as_ref().is_some_and(|f| f.told > 0) {
                n.state.works(since, &mut say);
            }
        }
        Look::Ended { at, code, out, mark, stderr, .. } => {
            settle(&mut n, at, *code, out);
            match code {
                Some(0) => {
                    n.state.works(at, &mut say);
                    if w.kind() != Kind::Watch || n.state.told.as_ref().is_none_or(|t| t.mark != *mark) {
                        say.met = Some(out.clone());
                        n.state.told = Some(Told { mark: mark.clone(), at: at.clone() });
                    }
                }
                Some(1) if !stderr => {
                    n.state.told = None;
                    n.state.works(at, &mut say);
                }
                Some(code) => {
                    n.state.told = None;
                    n.state.failed(at, format!("exit {code}"), false, now, &mut say);
                }
                None => n.state.failed(at, "it ended without an exit code".into(), false, now, &mut say),
            }
        }
        // (with the computer or Quattro: a gap, and told as one)
        Look::CutOff { out, .. } if w.state.cut => {
            settle(&mut n, &time, None, out);
            n.state.soon = true;
        }
        Look::CutOff { out, .. } => {
            settle(&mut n, &time, None, out);
            n.state.failed(&time, "it was stopped from outside".into(), false, now, &mut say);
        }
        Look::CannotStart { at, why, .. } => {
            settle(&mut n, at, None, "");
            n.state.failed(at, format!("it could not start: {why}"), w.checks == 0, now, &mut say);
        }
    }
    (n, say)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(minute: i64) -> DateTime<Local> {
        parse("2026-12-29T10:00:00+08:00").unwrap() + Duration::minutes(minute)
    }

    fn new(watch: bool) -> Wakeup {
        Wakeup { watch, every: 60, cmd: Some(vec!["look".into()]), ..Wakeup::default() }
    }

    fn reports(of: &[&str]) -> Vec<Report> {
        (1..).zip(of).map(|(n, t)| Report { n, text: (*t).into() }).collect()
    }

    fn ended(minute: i64, code: i32, out: &str, stderr: bool, said: &[&str]) -> Look {
        let time = at(minute).to_rfc3339();
        let (out, mark) = (out.to_string(), out.to_string());
        Look::Ended {
            run: 0,
            since: time.clone(),
            at: time,
            code: Some(code),
            out,
            mark,
            stderr,
            reports: reports(said),
        }
    }

    fn running(since: i64, said: &[&str]) -> Look {
        let since = at(since).to_rfc3339();
        Look::Running { run: 0, last_seen: since.clone(), since, out: String::new(), reports: reports(said) }
    }

    fn no_start(minute: i64) -> Look {
        Look::CannotStart { run: 0, at: at(minute).to_rfc3339(), why: "no such folder".into() }
    }

    /// One check from its begin to its end; what is told of it.
    fn check(w: &mut Wakeup, minute: i64, look: &Look) -> Say {
        w.state.begin();
        let (next, say) = judge(w, look, at(minute));
        *w = next;
        say
    }

    #[test]
    fn a_watch_tells_the_same_once_and_goes_on() {
        let mut w = new(true);
        let met = |w: &mut Wakeup, m, code, out: &str| check(w, m, &ended(m, code, out, false, &[])).met;
        assert_eq!(met(&mut w, 0, 1, ""), None);
        assert_eq!(met(&mut w, 1, 0, "down").as_deref(), Some("down"));
        assert_eq!(met(&mut w, 2, 0, "down"), None);
        // (as after a restart: what is kept is all it knows)
        w.state = serde_json::from_str(&serde_json::to_string(&w.state).unwrap()).unwrap();
        assert_eq!(met(&mut w, 3, 0, "down"), None);
        assert_eq!(met(&mut w, 4, 0, "worse").as_deref(), Some("worse"));
        assert_eq!(met(&mut w, 5, 1, ""), None);
        assert_eq!(met(&mut w, 6, 0, "worse").as_deref(), Some("worse"));
        assert_eq!(w.checks, 7);
    }

    #[test]
    fn a_fault_is_told_again_and_so_is_its_end() {
        for watch in [false, true] {
            let mut w = new(watch);
            check(&mut w, 0, &ended(0, 1, "", false, &[]));
            // three in a row, each another way
            assert!(check(&mut w, 1, &ended(1, 2, "a", false, &[])).is_empty());
            assert!(check(&mut w, 2, &no_start(2)).is_empty());
            assert!(check(&mut w, 3, &ended(3, 1, "c", true, &[])).fault);
            let f = w.state.fault.clone().unwrap();
            assert_eq!((f.since, f.count, f.what.as_str()), (at(1).to_rfc3339(), 3, "exit 1"));
            // again after 1 h, 6 h, a day, a day
            let mut told = vec![];
            for minute in 4..60 * 60 {
                if let Some((next, say)) = remind(&w, at(minute)) {
                    assert!(say.fault);
                    w = next;
                    told.push(minute - 3);
                }
            }
            assert_eq!(told, [60, 7 * 60, 31 * 60, 55 * 60]);
            let say = check(&mut w, 4000, &ended(4000, 0, "up", false, &[]));
            assert_eq!(say.recovered, Some((at(1).to_rfc3339(), at(4000).to_rfc3339())));
            assert_eq!(say.met.as_deref(), Some("up"));
            assert!(w.state.fault.is_none());
        }
    }

    #[test]
    fn a_short_fault_is_silent_and_a_first_check_that_cannot_start_is_not() {
        let mut w = new(true);
        assert!(check(&mut w, 0, &no_start(0)).fault);
        let mut w = new(true);
        check(&mut w, 0, &ended(0, 1, "", false, &[]));
        assert!(check(&mut w, 1, &ended(1, 2, "", false, &[])).is_empty());
        assert!(remind(&w, at(10)).is_none());
        assert!(check(&mut w.clone(), 5, &ended(5, 1, "", false, &[])).is_empty(), "not told: its end is not either");
        // a check once an hour: told after ten minutes
        assert!(remind(&w, at(11)).unwrap().1.fault);
    }

    #[test]
    fn a_check_that_runs_long_enough_works() {
        let mut w = new(true);
        assert!(check(&mut w, 0, &no_start(0)).fault);
        w.state.begin();
        assert!(judge(&w, &running(1, &[]), at(10)).1.is_empty());
        let (next, say) = judge(&w, &running(1, &[]), at(11));
        assert!(say.recovered.is_some() && next.state.fault.is_none() && next.state.open);
    }

    #[test]
    fn a_report_is_told_once_while_the_check_runs() {
        let mut w = new(true);
        w.state.begin();
        let mut tell = |look: &Look| {
            let (next, say) = judge(&w, look, at(1));
            w = next;
            say.reports
        };
        assert_eq!(tell(&running(0, &["up", "down"])), ["up", "down"]);
        assert!(tell(&running(0, &["up", "down"])).is_empty());
        assert_eq!(tell(&running(0, &["up", "down", "up"])), ["up"], "within one check every line is told");
        assert!(tell(&ended(1, 1, "", false, &["up", "down", "up"])).is_empty());
        // the next check says the last line again, then something new
        assert_eq!(check(&mut w, 2, &ended(2, 1, "", false, &["up", "slow"])).reports, ["slow"]);
        check(&mut w, 3, &ended(3, 1, "", false, &[]));
        assert!(check(&mut w, 4, &ended(4, 1, "", false, &["slow"])).is_empty());
    }

    #[test]
    fn a_gap_is_the_time_nothing_ran() {
        let mut w = Wakeup { seen_at: Some(at(0).to_rfc3339()), ..new(true) };
        let long = |g: Option<Gap>| g.map(|g| (g.from, g.cut));
        assert!(gap(&w, &Look::None, at(4), Some(Cause::Stopped)).is_none());
        assert_eq!(long(gap(&w, &Look::None, at(20), Some(Cause::Stopped))), Some((at(0).to_rfc3339(), false)));
        // it ran on without Quattro, but not while the computer slept
        w.state.begin();
        assert!(gap(&w, &running(0, &[]), at(600), Some(Cause::Stopped)).is_none());
        assert!(gap(&w, &running(0, &[]), at(600), Some(Cause::Asleep)).is_some());
        // it ran on for a while
        let end = ended(500, 1, "", false, &[]);
        assert_eq!(long(gap(&w, &end, at(600), Some(Cause::Stopped))), Some((at(500).to_rfc3339(), false)));
        assert!(gap(&w, &end, at(502), Some(Cause::Stopped)).is_none());
        // cut off: said even if short, once, and it is no fault
        let cut = |seen: i64| Look::CutOff {
            run: 1,
            since: String::new(),
            last_seen: at(seen).to_rfc3339(),
            out: String::new(),
            reports: vec![],
        };
        assert!(gap(&w, &cut(1), at(2), None).is_none(), "stopped by somebody: a fault");
        assert_eq!(long(gap(&w, &cut(1), at(2), Some(Cause::Stopped))), Some((at(1).to_rfc3339(), true)));
        w.state.cut = true;
        assert!(gap(&w, &cut(1), at(2), Some(Cause::Stopped)).is_none());
        let (next, say) = judge(&w, &cut(1), at(2));
        assert!(say.is_empty() && next.state.soon && next.state.fault.is_none());
        // seldom checked: a gap only once a check was missed
        let w = Wakeup { every: 3600, seen_at: Some(at(0).to_rfc3339()), ..new(true) };
        assert!(gap(&w, &Look::None, at(59), Some(Cause::Asleep)).is_none());
    }
}
