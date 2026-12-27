export type ScheduleRepeat =
  | { kind: "daily"; at: string }
  | { kind: "weekly"; at: string; days: number[] }
  | { kind: "monthly"; at: string; day: number };

type ScheduleRunStatus = "running" | "ok" | "failed";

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
  /** RFC3339 timestamp for timed / repeating schedules; null for `--when` condition checks. */
  due_at: string | null;
  /** Non-null for `--when` condition checks (never displayed in the UI). */
  cmd: string[] | null;
  cwd: string | null;
  /** Polling interval in seconds for `--when` condition checks. */
  every: number;
  card: number | null;
  created_at: string;
  checks: number;
  last_at: string | null;
  last_code: number | null;
  last_out: string | null;
  repeat: ScheduleRepeat | null;
  runs: number;
  last_fired_at: string | null;
  last_run_status: ScheduleRunStatus | null;
  last_run_error: string | null;
  last_run_at: string | null;
  last_msg_id: number | null;
  last_skipped_at: string | null;
}
