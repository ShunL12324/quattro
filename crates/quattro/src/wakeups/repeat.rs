//! Wall-clock schedules follow the daemon's local calendar, even across clock changes.

use anyhow::{Context, Result, ensure};
use chrono::{DateTime, Datelike, Duration, Local, MappedLocalTime, NaiveDate, NaiveDateTime, NaiveTime, TimeZone};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Repeat {
    Daily {
        at: String,
    },
    /// ISO weekday numbers, Monday = 1.
    Weekly {
        at: String,
        days: Vec<u32>,
    },
    Monthly {
        at: String,
        day: u32,
    },
}

impl Repeat {
    fn time(&self) -> Result<NaiveTime> {
        let at = match self {
            Self::Daily { at } => at,
            Self::Weekly { at, days } => {
                ensure!(
                    !days.is_empty() && days.iter().all(|d| (1..=7).contains(d)),
                    "choose weekdays 1 (Monday) to 7 (Sunday)"
                );
                at
            }
            Self::Monthly { at, day } => {
                ensure!((1..=31).contains(day), "choose a day of the month from 1 to 31");
                at
            }
        };
        ensure!(at.len() == 5, "repeating schedules need HH:MM, e.g. 09:00");
        NaiveTime::parse_from_str(at, "%H:%M").context("expected local HH:MM, e.g. 09:00")
    }

    fn matches(&self, date: NaiveDate) -> bool {
        match self {
            Self::Daily { .. } => true,
            Self::Weekly { days, .. } => days.contains(&date.weekday().number_from_monday()),
            Self::Monthly { day, .. } => {
                date.day() == *day || (date.day() < *day && date.succ_opt().is_some_and(|next| next.day() == 1))
            }
        }
    }

    pub fn next(&self, now: DateTime<Local>) -> Result<DateTime<Local>> {
        self.next_in(now, |n| Local.from_local_datetime(n))
    }

    /// Keep the due calendar date when the computer moves to another zone. Do not
    /// jump to tomorrow if this makes today's wake-up late.
    pub fn due(&self, stored: &str) -> Result<DateTime<Local>> {
        let stamp = DateTime::parse_from_rfc3339(stored)?;
        let here = stamp.with_timezone(&Local);
        if here.offset() == stamp.offset() {
            return Ok(here);
        }
        resolve(stamp.date_naive().and_time(self.time()?), |n| Local.from_local_datetime(n))
    }

    fn next_in<T: TimeZone>(
        &self,
        now: DateTime<T>,
        local: impl Fn(&NaiveDateTime) -> MappedLocalTime<DateTime<T>>,
    ) -> Result<DateTime<T>> {
        let time = self.time()?;
        let mut date = now.date_naive();
        loop {
            if self.matches(date) {
                let at = resolve(date.and_time(time), &local)?;
                if at > now {
                    return Ok(at);
                }
            }
            date = date.succ_opt().context("no later date")?;
        }
    }
}

/// First occurrence of a repeated minute, first valid minute after a gap.
fn resolve<T: TimeZone>(
    start: NaiveDateTime,
    local: impl Fn(&NaiveDateTime) -> MappedLocalTime<DateTime<T>>,
) -> Result<DateTime<T>> {
    (0..=24 * 60)
        .find_map(|minute| local(&start.checked_add_signed(Duration::minutes(minute))?).earliest())
        .context("no valid local time within a day")
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::{FixedOffset, Timelike};

    fn next(rule: &Repeat, after: &str) -> Result<String> {
        let now = DateTime::parse_from_rfc3339(after)?;
        let zone = *now.offset();
        Ok(rule.next_in(now, |n| zone.from_local_datetime(n))?.to_rfc3339())
    }

    #[test]
    fn calendar_and_validation() {
        let at = String::from("09:00");
        let daily = Repeat::Daily { at: at.clone() };
        let week = Repeat::Weekly { at: at.clone(), days: vec![1, 3, 5] };
        let month = Repeat::Monthly { at: at.clone(), day: 31 };
        let friday = "2026-12-25T09:00:00+08:00";
        assert_eq!(next(&daily, friday).unwrap(), "2026-12-26T09:00:00+08:00");
        assert_eq!(next(&week, friday).unwrap(), "2026-12-28T09:00:00+08:00");
        assert_eq!(next(&week, "2026-12-25T08:59:59+08:00").unwrap(), friday);
        assert_eq!(next(&month, "2028-01-31T09:00:00+00:00").unwrap(), "2028-02-29T09:00:00+00:00");
        assert_eq!(next(&month, "2027-02-28T09:00:00+00:00").unwrap(), "2027-03-31T09:00:00+00:00");
        assert!(next(&Repeat::Weekly { at: at.clone(), days: vec![] }, friday).is_err());
        assert!(next(&Repeat::Monthly { at, day: 0 }, friday).is_err());
        assert!(next(&Repeat::Daily { at: "25:30".into() }, friday).is_err());
    }

    #[test]
    fn spring_gap_and_autumn_fold() {
        let summer = FixedOffset::east_opt(7200).unwrap();
        let winter = FixedOffset::east_opt(3600).unwrap();
        let rule = Repeat::Daily { at: "02:30".into() };
        let now = |s| DateTime::parse_from_rfc3339(s).unwrap();
        let spring = rule
            .next_in(now("2026-03-29T01:59:00+01:00"), |n| {
                if n.hour() == 2 { MappedLocalTime::None } else { summer.from_local_datetime(n) }
            })
            .unwrap();
        assert_eq!(spring.to_rfc3339(), "2026-03-29T03:00:00+02:00");
        let fold = |n: &NaiveDateTime| {
            if n.day() == 25 && n.hour() == 2 {
                MappedLocalTime::Ambiguous(
                    summer.from_local_datetime(n).unwrap(),
                    winter.from_local_datetime(n).unwrap(),
                )
            } else {
                winter.from_local_datetime(n)
            }
        };
        assert_eq!(
            rule.next_in(now("2026-10-25T01:59:00+02:00"), fold).unwrap().to_rfc3339(),
            "2026-10-25T02:30:00+02:00"
        );
        assert_eq!(
            rule.next_in(now("2026-10-25T02:01:00+01:00"), fold).unwrap().to_rfc3339(),
            "2026-10-26T02:30:00+01:00"
        );
    }
}
