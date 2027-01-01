// Plain-words formatting for repeating schedules, next run times, last-run status and `--when` checks.
import i18n, { currentLocale, tDynamic } from "../../i18n";
import { groupRef, type Paused, type Schedule, type ScheduleRepeat } from "../../lib/api";
import { fullTime, hhmm, runError } from "../../lib/format";

interface ScheduleFormatters {
  mdShort: Intl.DateTimeFormat;
  ymdShort: Intl.DateTimeFormat;
}

const fmtCache = new Map<string, ScheduleFormatters>();
function fmt(): ScheduleFormatters {
  const locale = currentLocale();
  let f = fmtCache.get(locale);
  if (!f) {
    f = {
      mdShort: new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }),
      ymdShort: new Intl.DateTimeFormat(locale, { year: "numeric", month: "short", day: "numeric" }),
    };
    fmtCache.set(locale, f);
  }
  return f;
}

const parseDate = (iso: string): Date | null => {
  const d = new Date(iso);
  return isNaN(+d) ? null : d;
};

const startOfLocalDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
const dayDiff = (target: Date, now: Date) => Math.round((startOfLocalDay(target) - startOfLocalDay(now)) / 86_400_000);
const isoWeekday = (d: Date) => (d.getDay() === 0 ? 7 : d.getDay());

const ordinalEn = (day: number): string => {
  const mod100 = day % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${day}th`;
  switch (day % 10) {
    case 1:
      return `${day}st`;
    case 2:
      return `${day}nd`;
    case 3:
      return `${day}rd`;
    default:
      return `${day}th`;
  }
};

/** Human-readable repeat cadence ("Every day at 09:00", "Weekdays at 09:00", "1st of month at 08:00", "Once"). */
export function formatCadence(repeat: ScheduleRepeat | null): string {
  if (!repeat) return i18n.t("app:schedules.cadence.once");
  if (repeat.kind === "daily") return i18n.t("app:schedules.cadence.daily", { time: repeat.at });
  if (repeat.kind === "monthly") {
    const day = i18n.language.startsWith("en") ? ordinalEn(repeat.day) : String(repeat.day);
    return i18n.t("app:schedules.cadence.monthly", { day, time: repeat.at });
  }
  const days = [...new Set(repeat.days)].filter((d) => d >= 1 && d <= 7).sort((a, b) => a - b);
  if (days.length === 7) return i18n.t("app:schedules.cadence.daily", { time: repeat.at });
  if (days.length === 5 && days[0] === 1 && days[4] === 5)
    return i18n.t("app:schedules.cadence.weekdays", { time: repeat.at });
  if (days.length === 2 && days[0] === 6 && days[1] === 7)
    return i18n.t("app:schedules.cadence.weekends", { time: repeat.at });
  const sep = i18n.t("app:schedules.cadence.daySeparator");
  const joined = days.map((d) => tDynamic(`app:schedules.cadence.days.${d}`) ?? String(d)).join(sep);
  return i18n.t("app:schedules.cadence.weekly", { days: joined, time: repeat.at });
}

/** Formats a near or future timestamp ("Today 18:00", "Tomorrow 09:00", "Mon 09:00", "Jan 1 08:00"). */
export function formatNextRun(dueAt: string, nowMs: number, paused: boolean): { text: string; overdue: boolean } {
  const target = parseDate(dueAt);
  if (!target) return { text: dueAt, overdue: false };
  const now = new Date(nowMs);
  const diff = dayDiff(target, now);
  const time = hhmm(dueAt);
  let when: string;
  if (diff === 0) when = i18n.t("app:schedules.next.today", { time });
  else if (diff === 1) when = i18n.t("app:schedules.next.tomorrow", { time });
  else if (diff === -1) when = i18n.t("app:schedules.next.yesterday", { time });
  else if (diff >= 2 && diff <= 6) {
    const day = tDynamic(`app:schedules.cadence.days.${isoWeekday(target)}`) ?? "";
    when = i18n.t("app:schedules.next.weekday", { day, time });
  } else {
    const date =
      target.getFullYear() === now.getFullYear() ? fmt().mdShort.format(target) : fmt().ymdShort.format(target);
    when = `${date} ${time}`;
  }
  const overdue = !paused && target.getTime() < nowMs - 60_000;
  return {
    text: overdue ? i18n.t("app:schedules.next.overdue", { when }) : when,
    overdue,
  };
}

/** Formats a past timestamp compactly for the Last run column ("Today 09:00", "Yesterday 09:00", "Dec 26"). */
function formatShortPast(iso: string, nowMs: number): string {
  const target = parseDate(iso);
  if (!target) return iso;
  const now = new Date(nowMs);
  const diff = dayDiff(target, now);
  const time = hhmm(iso);
  if (diff === 0) return i18n.t("app:schedules.next.today", { time });
  if (diff === -1) return i18n.t("app:schedules.next.yesterday", { time });
  return target.getFullYear() === now.getFullYear() ? fmt().mdShort.format(target) : fmt().ymdShort.format(target);
}

export interface LastRunSummary {
  tone: "running" | "failed" | "ok" | "idle";
  text: string;
  detail?: string;
}

/** Formats the outcome of the last run of a schedule (with optional full timestamp / skip tooltip). */
export function formatLastRun(s: Schedule, nowMs: number): LastRunSummary {
  const skipDetail = s.last_skipped_at
    ? i18n.t("app:schedules.lastRun.skipped", { when: fullTime(s.last_skipped_at) })
    : undefined;

  if (s.last_run_status === "running") {
    const detail = [s.last_fired_at ? fullTime(s.last_fired_at) : null, skipDetail].filter(Boolean).join(" · ");
    return { tone: "running", text: i18n.t("app:schedules.lastRun.running"), detail: detail || undefined };
  }
  if (s.last_run_status === "failed") {
    const err = s.last_run_error ? runError(s.last_run_error).replace(/\s+/g, " ").trim() : "";
    const text = err
      ? i18n.t("app:schedules.lastRun.failed", { error: err })
      : i18n.t("app:schedules.lastRun.failedPlain");
    const stamp = s.last_run_at ?? s.last_fired_at;
    const detail = [stamp ? fullTime(stamp) : null, err || i18n.t("app:schedules.lastRun.failedPlain"), skipDetail]
      .filter(Boolean)
      .join(" · ");
    return { tone: "failed", text, detail: detail || undefined };
  }
  if (s.last_run_status === "ok") {
    const stamp = s.last_run_at ?? s.last_fired_at;
    const when = stamp ? formatShortPast(stamp, nowMs) : "";
    const text = when ? i18n.t("app:schedules.lastRun.ok", { when }) : i18n.t("app:schedules.lastRun.okPlain");
    const detail = [stamp ? fullTime(stamp) : null, skipDetail].filter(Boolean).join(" · ");
    return { tone: "ok", text, detail: detail || undefined };
  }
  return { tone: "idle", text: i18n.t("app:schedules.lastRun.never"), detail: skipDetail };
}

/** Formats a `--when` condition check's polling cadence ("Every 60s · 4 checks"). Never exposes command text. */
export function formatCheckInterval(everySecs: number, checks: number): string {
  const secs = Math.max(1, Math.round(everySecs));
  const interval =
    secs >= 3600 && secs % 3600 === 0
      ? i18n.t("app:schedules.checkIntervalHours", { n: secs / 3600 })
      : secs >= 60 && secs % 60 === 0
        ? i18n.t("app:schedules.checkIntervalMinutes", { n: secs / 60 })
        : i18n.t("app:schedules.checkIntervalSeconds", { n: secs });
  return checks > 0 ? `${interval} · ${i18n.t("app:schedules.checkCount", { count: checks })}` : interval;
}

/** Whether a schedule's project is currently paused on this computer. */
export function isProjectPaused(projectId: number, pause: Paused): boolean {
  if (groupRef(projectId).host !== null) return false;
  return pause.all !== null || pause.projects.some((p) => p.project === projectId);
}
