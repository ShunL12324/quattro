// @vitest-environment happy-dom
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import i18n, { initI18n } from "../../i18n";
import { type Paused, remoteKey, type Schedule } from "../../lib/api";
import { formatCadence, formatCheckInterval, formatLastRun, formatNextRun, isProjectPaused } from "./formatSchedule";

const baseSchedule = (over: Partial<Schedule> = {}): Schedule => ({
  id: 1,
  group_id: 1,
  project_id: 1,
  project_name: "Shop",
  thread_title: null,
  member_id: 1,
  member: "Lin",
  note: "Daily summary",
  due_at: "2026-12-28T09:00:00Z",
  cmd: null,
  cwd: null,
  every: 60,
  card: null,
  created_at: "2026-12-20T09:00:00Z",
  checks: 0,
  last_at: null,
  last_code: null,
  last_out: null,
  repeat: null,
  runs: 0,
  last_fired_at: null,
  last_run_status: null,
  last_run_error: null,
  last_run_at: null,
  last_msg_id: null,
  last_skipped_at: null,
  ...over,
});

beforeAll(async () => {
  await initI18n("en");
});

afterEach(async () => {
  await i18n.changeLanguage("en");
});

describe("formatCadence", () => {
  it("formats once, daily, weekdays, weekends, weekly subsets, and monthly ordinals in English", async () => {
    await i18n.changeLanguage("en");
    expect(formatCadence(null)).toBe("Once");
    expect(formatCadence({ kind: "daily", at: "09:00" })).toBe("Every day at 09:00");
    expect(formatCadence({ kind: "weekly", days: [1, 2, 3, 4, 5], at: "09:00" })).toBe("Weekdays at 09:00");
    expect(formatCadence({ kind: "weekly", days: [6, 7], at: "10:00" })).toBe("Weekends at 10:00");
    expect(formatCadence({ kind: "weekly", days: [1, 2, 3, 4, 5, 6, 7], at: "08:30" })).toBe("Every day at 08:30");
    expect(formatCadence({ kind: "weekly", days: [5, 1, 3], at: "14:15" })).toBe("Every Mon, Wed, Fri at 14:15");
    expect(formatCadence({ kind: "monthly", day: 1, at: "08:00" })).toBe("1st of month at 08:00");
    expect(formatCadence({ kind: "monthly", day: 2, at: "08:00" })).toBe("2nd of month at 08:00");
    expect(formatCadence({ kind: "monthly", day: 3, at: "08:00" })).toBe("3rd of month at 08:00");
    expect(formatCadence({ kind: "monthly", day: 11, at: "08:00" })).toBe("11th of month at 08:00");
    expect(formatCadence({ kind: "monthly", day: 22, at: "08:00" })).toBe("22nd of month at 08:00");
  });

  it("uses locale strings without English ordinals in zh-CN", async () => {
    await i18n.changeLanguage("zh-CN");
    expect(formatCadence(null)).toBe(i18n.t("app:schedules.cadence.once"));
    expect(formatCadence({ kind: "daily", at: "09:00" })).toBe(
      i18n.t("app:schedules.cadence.daily", { time: "09:00" }),
    );
    expect(formatCadence({ kind: "weekly", days: [1, 2, 3, 4, 5], at: "09:00" })).toBe(
      i18n.t("app:schedules.cadence.weekdays", { time: "09:00" }),
    );
    const monthly = formatCadence({ kind: "monthly", day: 15, at: "08:00" });
    expect(monthly).toBe(i18n.t("app:schedules.cadence.monthly", { day: "15", time: "08:00" }));
    expect(monthly).not.toContain("15th");
  });
});

describe("formatNextRun", () => {
  it("labels today, tomorrow, near weekdays, and flags overdue only when unpaused", async () => {
    await i18n.changeLanguage("en");
    const now = new Date(2026, 11, 28, 12, 0, 0).getTime(); // Mon Dec 28, 2026 12:00 local
    const laterToday = new Date(2026, 11, 28, 18, 0, 0).toISOString();
    const tomorrow = new Date(2026, 11, 29, 9, 0, 0).toISOString();
    const thu = new Date(2026, 11, 31, 10, 30, 0).toISOString();
    const earlierToday = new Date(2026, 11, 28, 9, 0, 0).toISOString();

    expect(formatNextRun(laterToday, now, false)).toEqual({ text: "Today 18:00", overdue: false });
    expect(formatNextRun(tomorrow, now, false)).toEqual({ text: "Tomorrow 09:00", overdue: false });
    expect(formatNextRun(thu, now, false)).toEqual({ text: "Thu 10:30", overdue: false });
    expect(formatNextRun(earlierToday, now, false)).toEqual({ text: "Overdue · Today 09:00", overdue: true });
    expect(formatNextRun(earlierToday, now, true)).toEqual({ text: "Today 09:00", overdue: false });
  });
});

describe("formatLastRun", () => {
  it("formats running, ok, failed, never, and includes skipped detail when present", async () => {
    await i18n.changeLanguage("en");
    const now = new Date(2026, 11, 28, 12, 0, 0).getTime();
    const stamp = new Date(2026, 11, 28, 9, 0, 0).toISOString();

    expect(formatLastRun(baseSchedule(), now)).toEqual({ tone: "idle", text: "Not run yet", detail: undefined });

    const running = formatLastRun(baseSchedule({ last_run_status: "running", last_fired_at: stamp }), now);
    expect(running.tone).toBe("running");
    expect(running.text).toBe("Running now");

    const ok = formatLastRun(baseSchedule({ last_run_status: "ok", last_run_at: stamp, last_skipped_at: stamp }), now);
    expect(ok.tone).toBe("ok");
    expect(ok.text).toBe("Succeeded Today 09:00");
    expect(ok.detail).toContain("while previous run was still going");

    const failed = formatLastRun(
      baseSchedule({
        last_run_status: "failed",
        last_run_error: "Sign-in for Antigravity has expired",
        last_run_at: stamp,
      }),
      now,
    );
    expect(failed.tone).toBe("failed");
    expect(failed.text).toBe("Failed · Sign-in for Antigravity has expired");
    expect(failed.detail).toContain("Sign-in for Antigravity has expired");
    expect(failed.detail).toContain("09:00");

    const failedFromFired = formatLastRun(
      baseSchedule({ last_run_status: "failed", last_run_error: null, last_fired_at: stamp, last_run_at: null }),
      now,
    );
    expect(failedFromFired.tone).toBe("failed");
    expect(failedFromFired.text).toBe("Failed");
    expect(failedFromFired.detail).toContain("Failed");
    expect(failedFromFired.detail).toContain("09:00");
  });
});

describe("formatCheckInterval", () => {
  it("chooses seconds, minutes, or hours and appends check count when positive", async () => {
    await i18n.changeLanguage("en");
    expect(formatCheckInterval(45, 0)).toBe("Every 45s");
    expect(formatCheckInterval(120, 1)).toBe("Every 2 min · 1 check");
    expect(formatCheckInterval(3600, 4)).toBe("Every 1h · 4 checks");
  });
});

describe("isProjectPaused", () => {
  it("checks global and per-project local pause without affecting remote projects", () => {
    const empty: Paused = { all: null, projects: [], waiting: [] };
    const one: Paused = { all: null, projects: [{ project: 10, since: "2026-12-28T00:00:00Z" }], waiting: [] };
    const all: Paused = { all: "2026-12-28T00:00:00Z", projects: [], waiting: [] };
    const remote = remoteKey(2, 10);

    expect(isProjectPaused(10, empty)).toBe(false);
    expect(isProjectPaused(10, one)).toBe(true);
    expect(isProjectPaused(11, one)).toBe(false);
    expect(isProjectPaused(11, all)).toBe(true);
    expect(isProjectPaused(remote, all)).toBe(false);
  });
});
