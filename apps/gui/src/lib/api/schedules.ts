export type ScheduleRepeat =
  | { kind: "daily"; at: string }
  | { kind: "weekly"; at: string; days: number[] }
  | { kind: "monthly"; at: string; day: number };

type ScheduleRunStatus = "running" | "ok" | "failed";

/** The four kinds of wake-up, as the daemon has them (wakeups.rs `Kind`). */
export type WakeKind = "once" | "repeats" | "when" | "watch";

/** A scheduled wake-up or repeating schedule across open threads (GET /api/wakeups). */
export interface Schedule {
  id: number;
  group_id: number;
  project_id: number;
  project_name: string;
  thread_title: string | null;
  member_id: number;
  member: string;
  note: string;
  /** RFC3339 timestamp for timed / repeating schedules; null for `--when` and `--watch` checks. */
  due_at: string | null;
  /** Non-null for `--when` and `--watch` checks (never displayed in the UI). */
  cmd: string[] | null;
  cwd: string | null;
  /** Polling interval in seconds for `--when` and `--watch` checks. */
  every: number;
  card: number | null;
  created_at: string;
  checks: number;
  last_at: string | null;
  last_code: number | null;
  last_out: string | null;
  /** A check that goes on after it has fired (`--watch`); older paired computers do not send it. */
  watch?: boolean;
  repeat: ScheduleRepeat | null;
  runs: number;
  last_fired_at: string | null;
  last_run_status: ScheduleRunStatus | null;
  last_run_error: string | null;
  last_run_at: string | null;
  last_msg_id: number | null;
  last_skipped_at: string | null;
}

export function wakeKind(s: Pick<Schedule, "cmd" | "repeat" | "watch">): WakeKind {
  if (s.watch) return "watch";
  if (s.repeat) return "repeats";
  return s.cmd ? "when" : "once";
}
