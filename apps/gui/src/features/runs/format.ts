// A turn's data as the chat and the members show it (design/js/pages/team.js): its numbers, how long
// it has run, the action a member is on (read from `activity` for older daemons) and a working
// member's live run with its latest steps. Values a daemon does not report are left out
// (design/js/sections/layout.js, 已有数据). The components are in RunParts.tsx.
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import i18n, { currentLocale } from "../../i18n";
import { type Action, type Member, type Run, type Tokens, type Waiting } from "../../lib/api";
import { fileName, toolKind } from "../../lib/format";
import { readableRun, type RunStep } from "../../lib/runlog";
import { rough } from "../../lib/span";
import { actions, liveKey, useStore } from "../../lib/store";

/** Latest steps shown (the daemon keeps 5 on `Run.recent`). */
const RECENT = 5;
/** Older daemons (no `Run.recent`): log lines read from the end of the turn's log … */
const TAIL = 80;
/** … at most once per this many ms while the action changes. */
const EVERY_MS = 1500;

// ---------------------------------------------------------------- numbers

/** The four counters are disjoint (input is new input only), so the turn's total is their sum. */
export const tokenSum = (t: Tokens) => t.input + t.cache_read + t.cache_write + t.output;

/** 950 → "950", 76 640 → "76.6k", 1 234 567 → "1.23M": decimal k and M (details show exact values). */
export const amount = (n: number) =>
  n < 1000 ? String(n) : n < 999_950 ? `${+(n / 1e3).toFixed(1)}k` : `${+(n / 1e6).toFixed(2)}M`;

/** An exact count with the locale's grouping. */
export const exact = (n: number) => n.toLocaleString(currentLocale());

/** How full the context is: a percentage when its size is known, the amount otherwise. */
export const contextShown = (c: NonNullable<Run["context"]>) =>
  c.size ? `${Math.round((c.used / c.size) * 100)}%` : amount(c.used);

/** A turn's length so far: seconds from when it started to when it ended (or now). */
const runSeconds = (run: Pick<Run, "started_at" | "ended_at">, now = Date.now()) =>
  Math.max(0, Math.round(((run.ended_at ? Date.parse(run.ended_at) : now) - Date.parse(run.started_at)) / 1000));

/** A turn's length, re-read every second while it runs (unless the caller passes its own `now`). */
export function useRunSeconds(run: Pick<Run, "started_at" | "ended_at" | "status">, now?: number) {
  const ticking = now === undefined && run.status === "running";
  const [own, setOwn] = useState(() => Date.now());
  useEffect(() => {
    if (!ticking) return;
    const timer = window.setInterval(() => setOwn(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [ticking]);
  return runSeconds(run, now ?? own);
}

/** "8分 46秒", "45秒", "1时 3分" in the app's language. */
export function useDuration() {
  const { t } = useTranslation("chat");
  return (seconds: number) => {
    const h = Math.floor(seconds / 3600),
      m = Math.floor(seconds / 60) % 60,
      s = seconds % 60;
    return h ? t("run.hm", { h, m }) : m ? t("run.ms", { m, s: String(s).padStart(2, "0") }) : t("run.s", { s });
  };
}

// ---------------------------------------------------------------- actions

/** The action a member is on: the daemon's `action` (null while it prepares), or for an older
 *  daemon the same read from its `activity` line ("Bash: cargo test"). */
export function currentAction(m: Member): Action | null {
  return m.action !== undefined ? m.action : fromActivity(m.activity);
}

function fromActivity(activity: string): Action | null {
  const text = activity.trim();
  if (!text || text === "starting") return null;
  if (text === "editing files") return { kind: "edit", target: "" };
  const m = text.match(/^([\w .-]+?):\s*([\s\S]*)$/);
  if (!m) return { kind: "think", target: "" };
  const [, tool, arg] = m;
  const kind = toolKind(tool);
  return kind === "subtask" || kind === "other"
    ? { kind: "tool", target: `${tool} ${arg}`.trim() }
    : { kind, target: arg };
}

/** A step of an older daemon's log as an action (the log's readable steps; messages are not steps). */
function fromStep(s: RunStep): Action | null {
  if (s.kind === "edit") return { kind: "edit", target: s.path ?? "" };
  if (s.kind !== "cmd" && s.kind !== "read") return null;
  const a = fromActivity(s.title);
  return a && a.kind !== "think" ? a : { kind: "run", target: s.title };
}

/** A turn's latest steps paired with their 1-based step number in the run, so sliding the window keeps identity. */
export function recentSteps(
  steps: number,
  recent: readonly Action[] | null | undefined,
): { seq: number; action: Action }[] {
  if (!recent?.length) return [];
  const first = Math.max(1, steps - recent.length + 1);
  return recent.map((action, j) => ({ seq: first + j, action }));
}

/** The target said briefly for one line: a file by its name, a command without a leading
 *  `cd <dir> &&` (or git's `-C <dir>`) and only its first line. */
export function brief(a: Action): string {
  if (a.kind === "read" || a.kind === "edit") return a.target ? fileName(a.target) : "";
  let text = a.target;
  if (a.kind === "run")
    text = text
      .replace(/^(?:cd\s+(?:"[^"]*"|'[^']*'|\S+)\s*(?:&&|;)\s*)+/, "")
      .replace(/^git\s+-C\s+(?:"[^"]*"|'[^']*'|\S+)/, "git");
  return (text.split(/\r?\n/).find((l) => l.trim()) ?? "").replace(/\s+/g, " ").trim();
}

/** What a step works on, for the member rows (design/js/pages/team.js subject()): a command by its
 *  program (`compact`), or the program and its distinguishing end; a file by its name. */
export function subject(a: Action, compact: boolean): string {
  const text = brief(a);
  if (a.kind !== "run") return text;
  const exe = text.match(/^(?:"([^"]+)"|'([^']+)'|(\S+))/);
  const program = (exe?.slice(1).find(Boolean) ?? "")
    .split(/[\\/]/)
    .pop()!
    .replace(/\.exe$/i, "");
  if (!exe || !program) return text;
  if (compact) return program;
  const rest = text.slice(exe[0].length).trim();
  const tail = rest
    .replace(/["']$/, "")
    .split(/[\s\\/]/)
    .pop();
  return rest.length > 24 && tail ? `${program} … ${tail}` : `${program} ${rest}`.trim();
}

// ---------------------------------------------------------------- a working member's turn

/** A working member's running turn (kept current by run events; read once if none came yet) and its
 *  latest steps: `Run.recent`, or for an older daemon the tail of its log while `detailed`. */
export function useLiveRun(groupId: number, m: Member, detailed: boolean) {
  const api = useStore((s) => s.api)!;
  const run = useStore((s) => s.liveRuns[liveKey(groupId, m.name)]);
  const [logged, setLogged] = useState<{ run: number; steps: Action[] } | null>(null);
  const last = useRef(0);
  const runId = run?.id;
  const fromLog = run !== undefined && run.recent === undefined && detailed;
  useEffect(() => {
    if (runId !== undefined || m.status !== "working") return;
    let live = true;
    // Each member works on one turn at a time. Its current turn is the newest.
    api.runs(groupId, m.name, undefined, 1).then(
      (runs) => {
        const running = runs.find((r) => r.status === "running");
        if (live && running) actions.liveRun(running);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [api, groupId, m.name, m.status, runId]);
  useEffect(() => {
    if (runId === undefined || !fromLog) return;
    let live = true;
    const timer = setTimeout(
      async () => {
        last.current = Date.now();
        try {
          const log = await api.runLog(groupId, runId, TAIL);
          if (live) setLogged({ run: runId, steps: readableRun(log).flatMap((s) => fromStep(s) ?? []) });
        } catch {
          // the turn just ended: the row goes with it
        }
      },
      Math.max(0, last.current + EVERY_MS - Date.now()),
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [api, groupId, runId, fromLog, m.activity]);
  // the last steps read stay while the card closes, so it folds over its content, not an empty plate
  const read = logged && logged.run === runId ? logged.steps : null;
  const recent = (run?.recent ?? (run !== undefined && run.recent === undefined ? read : null))?.slice(-RECENT) ?? null;
  return { run, recent };
}

/** Newest turns read to find one that succeeded after a failure: more than all automatic tries together. */
const SINCE_FAILED = 20;
const TRY_BEGINS_MS = 1000;

/** A member's latest turn while its card is open and it is not working: the context it left and when
 *  it ended (for "已空闲 18 分钟"). undefined until read; null when it has none. */
export function useLastRun(groupId: number, m: Pick<Member, "name" | "status">, on: boolean) {
  const api = useStore((s) => s.api)!;
  const [last, setLast] = useState<{ key: string; run: Run | null } | null>(null);
  const key = `${groupId}:${m.name}:${m.status}`;
  useEffect(() => {
    if (!on) return;
    let live = true;
    api.runs(groupId, m.name, undefined, 1).then(
      (runs) => live && setLast({ key, run: runs[0] ?? null }),
      () => live && setLast({ key, run: null }),
    );
    return () => {
      live = false;
    };
  }, [api, groupId, m.name, on, key]);
  return last && last.key === key ? last.run : undefined;
}

/** Whether a turn of the member has succeeded since its turn `run` failed: undefined while nothing tells yet. */
export function useRecovered(
  groupId: number,
  name: string,
  status: Member["status"] | undefined,
  run: number | undefined,
  on: boolean,
): boolean | undefined {
  const api = useStore((s) => s.api)!;
  const key = `${groupId}:${name}:${run}`;
  const [read, setRead] = useState<{ key: string; status: string; yes: boolean } | null>(null);
  const known = read?.key === key ? read : undefined;
  // (what has succeeded once stays so, and is not asked again)
  const asks = on && !known?.yes;
  // (between the wait for an automatic try and that try a member is idle for a moment: that is not its end)
  const pause = known?.status === "error" && status === "idle" ? TRY_BEGINS_MS : 0;
  const runSeq = useStore((s) => (asks ? s.runSeq : 0));
  useEffect(() => {
    if (!asks || status === undefined || run === undefined) return;
    let live = true;
    const tell = (yes: boolean) => live && setRead({ key, status, yes });
    const ask = () =>
      void api.runs(groupId, name, undefined, SINCE_FAILED).then(
        (runs) => tell(runs.some((r) => r.id > run && r.status === "ok")),
        () => tell(false),
      );
    const timer = pause ? window.setTimeout(ask, pause) : undefined;
    if (!pause) ask();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [api, groupId, name, status, run, asks, key, pause, runSeq]);
  if (!known || known.yes) return known?.yes;
  // (a turn that just ended may be the one that succeeded; one that just began has not)
  return known.status === status || status === "working" ? false : undefined;
}

/** "等待：cargo build", "等 #196：<title>", "等负责人审核 #105", "待你决定 #111" (no number without a card). */
export function waitingText(w: Waiting, short = false, now = Date.now()) {
  if (short) {
    if (w.kind === "memory" || w.kind === "place") return i18n.t("members:row.queued");
    if (w.kind === "wakeup") {
      const at = w.until ? Date.parse(w.until) : NaN;
      if (!Number.isNaN(at)) {
        return i18n.t("members:time.wakes", { time: rough(Math.max(0, (at - now) / 1000), true) });
      }
      return i18n.t("members:row.check");
    }
    if (w.kind === "review") return i18n.t("members:row.review");
    if (w.kind === "card" && w.what) return i18n.t("members:row.card", { what: w.what });
  }
  const n = w.card !== null ? ` #${w.card}` : "";
  if (w.kind === "memory" || w.kind === "place") return i18n.t(`members:waiting.${w.kind}`);
  if (w.kind === "review") return i18n.t("members:waiting.review") + n;
  if (w.kind === "boss") return i18n.t("members:waiting.boss") + n;
  if (w.kind === "card" && w.card !== null) return i18n.t("members:waiting.card", { card: w.card, what: w.what });
  // (a note that says it itself: "等 cargo build", "Waiting for the build")
  if (/^(等|wait(s|ing)?\b)/i.test(w.what)) return w.what;
  return w.what ? i18n.t("members:waiting.other", { what: w.what }) : i18n.t("members:waiting.wakeup");
}
