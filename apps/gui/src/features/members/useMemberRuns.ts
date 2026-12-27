// Run history pagination and live run-log tailing for MemberWindow.
// Keeps older pages when the newest page refreshes, joins earlier log chunks cleanly onto the
// active tail offset, and follows deep links (`runToOpen`) by paging backward when needed.
import { useEffect, useRef, useState } from "react";

import { reduced } from "../../design/motion";
import { type Api, errorText, type Member, type Run, RUNS_PAGE } from "../../lib/api";
import { actions, useStore } from "../../lib/store";

/** Lines of a run's log shown at first, and loaded each time earlier output is asked for. */
const LOG_LINES = 400;

/** Bytes a text takes as UTF-8 (log offsets are bytes). */
const utf8Length = (s: string) => new TextEncoder().encode(s).length;

export interface TailLogState {
  run: number;
  text: string;
  start: number | null;
}

export interface EarlierLogState {
  run: number;
  joins: number;
  text: string;
  start: number;
}

export interface LogErrorState {
  run: number;
  err: unknown;
}

const bringRun = (id: number) =>
  requestAnimationFrame(() =>
    document
      .getElementById(`run-${id}`)
      ?.scrollIntoView({ block: "start", behavior: reduced() ? "instant" : "smooth" }),
  );

export function useMemberRuns(groupId: number, name: string, memberStatus?: Member["status"]) {
  const api = useStore((s) => s.api)!;
  const runSeq = useStore((s) => s.runSeq);
  const [runs, setRuns] = useState<Run[]>([]);
  // older runs than the ones listed can be asked for
  const [moreRuns, setMoreRuns] = useState(false);
  const [loadingRuns, setLoadingRuns] = useState(false);
  const [runsRead, setRunsRead] = useState(false);
  const [runsError, setRunsError] = useState<unknown>(null);
  const [runsTick, setRunsTick] = useState(0);
  const [openRun, setOpenRun] = useState<number | null>(null);

  useEffect(() => {
    let active = true;
    api.runs(groupId, name).then(
      (list) => {
        if (!active) return;
        // the newest page again, with this member's older pages already loaded kept below it
        const oldest = list[list.length - 1]?.id ?? Infinity;
        setRuns((prev) => {
          const older = prev.filter((r) => r.group_id === groupId && r.member === name && r.id < oldest);
          if (!older.length) setMoreRuns(list.length >= RUNS_PAGE);
          return [...list, ...older];
        });
        setRunsError(null);
        setRunsRead(true);
      },
      (e) => {
        if (!active) return;
        setRunsError(e);
        setRunsRead(true);
      },
    );
    return () => {
      active = false;
    };
  }, [api, groupId, name, memberStatus, runSeq, runsTick]);

  const retryRuns = () => {
    setRunsError(null);
    setRunsRead(false);
    setRunsTick((n) => n + 1);
  };

  const loadOlderRuns = async () => {
    const oldest = runs[runs.length - 1]?.id;
    if (!oldest || loadingRuns) return;
    setLoadingRuns(true);
    try {
      const older = await api.runs(groupId, name, oldest);
      setRuns((prev) => [...prev, ...older.filter((r) => r.id < (prev[prev.length - 1]?.id ?? Infinity))]);
      setMoreRuns(older.length >= RUNS_PAGE);
    } catch (e) {
      actions.runShown();
      actions.fail(errorText(e));
    } finally {
      setLoadingRuns(false);
    }
  };

  // A finished row is final even if we missed its last event while offline.
  const openRunStatus = runs.find((run) => run.id === openRun)?.status;
  const logState = useRunLogTail(api, groupId, openRun, openRunStatus);

  const toggleLog = (id: number) => {
    logState.clearError();
    setOpenRun((cur) => (cur === id ? null : id));
  };

  // the run to open (a failure names its own) as soon as the runs are known; an older one is looked for further back
  const wanted = useStore((s) => s.runToOpen);
  const found = wanted === "latest" ? runs[0]?.id : runs.find((r) => r.id === wanted)?.id;
  if (wanted !== null && runsRead && found !== undefined && openRun !== found) setOpenRun(found);
  useEffect(() => {
    if (wanted === null || !runsRead) return;
    if (found !== undefined) bringRun(found);
    else if (wanted !== "latest" && moreRuns && (runs[runs.length - 1]?.id ?? 0) > wanted) {
      if (loadingRuns) return;
      const next = setTimeout(() => void loadOlderRuns());
      return () => clearTimeout(next);
    }
    actions.runShown();
  });

  return {
    runs,
    moreRuns,
    loadingRuns,
    runsRead,
    runsError,
    openRun,
    ...logState,
    retryRuns,
    loadOlderRuns,
    toggleLog,
  };
}

function trimLogTail(text: string, start: number | null): { text: string; start: number | null } {
  // the last lines; what is cut stays reachable as earlier output
  const lines = text.split("\n");
  const kept = lines.slice(text.endsWith("\n") ? -(LOG_LINES + 1) : -LOG_LINES).join("\n");
  return {
    text: kept,
    start: (start ?? 0) + utf8Length(text.slice(0, text.length - kept.length)),
  };
}

function useRunLogTail(api: Api, groupId: number, openRun: number | null, openRunStatus?: Run["status"]) {
  const [logError, setLogError] = useState<LogErrorState | null>(null);
  const [logTick, setLogTick] = useState(0);
  // the open run's log, kept with the run it belongs to: its live last part (`start`: the byte
  // offset it begins at; null from an older daemon, which cannot page back) and the earlier
  // output loaded in front of it
  const [log, setLog] = useState<TailLogState | null>(null);
  // (`joins`: the live part's start it was loaded in front of; a live part read anew leaves it out)
  const [earlier, setEarlier] = useState<EarlierLogState | null>(null);
  // once earlier output is loaded, the live part keeps every new line, so the two stay joined
  const keepAll = useRef(false);
  const [loadingEarlier, setLoadingEarlier] = useState(false);

  const shownLog = log && log.run === openRun ? log : null;
  const shownEarlier =
    earlier && shownLog && earlier.run === openRun && earlier.joins === shownLog.start ? earlier : null;
  const earliestShown = shownEarlier?.start ?? shownLog?.start ?? null;

  useEffect(() => {
    if (openRun === null) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    let end = 0;
    let tail = "";
    let start: number | null = 0;
    // read from the end again (another run, or this one just ended): earlier output starts over
    keepAll.current = false;
    const refresh = () =>
      api.runLogTail(groupId, openRun, end, LOG_LINES).then(
        (page) => {
          if (!active) return;
          if (typeof page === "string") {
            tail = page;
            start = null;
          } else if (page.end !== end || page.text) {
            const appended = end > 0 && page.before === end;
            let text = appended ? tail + page.text : page.text;
            if (!appended) {
              start = page.before;
              // a new page (the first, or the log grew by more than a page): earlier output
              // loaded in front of an old one no longer joins it
              keepAll.current = false;
            }
            if (!keepAll.current) {
              const trimmed = trimLogTail(text, start);
              text = trimmed.text;
              start = trimmed.start;
            }
            tail = text;
            end = page.end;
          }
          setLog({ run: openRun, text: tail, start });
          setLogError(null);
          if (openRunStatus === "running") timer = setTimeout(refresh, 5000);
        },
        (e) => {
          if (!active) return;
          setLogError({ run: openRun, err: e });
          if (openRunStatus === "running") timer = setTimeout(refresh, 5000);
        },
      );
    void refresh();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [api, groupId, openRun, openRunStatus, logTick]);

  const loadEarlier = async () => {
    if (openRun === null || !shownLog?.start || !earliestShown || loadingEarlier) return;
    const run = openRun;
    const joins = shownLog.start;
    setLoadingEarlier(true);
    try {
      const page = await api.runLogBefore(groupId, run, earliestShown, LOG_LINES);
      keepAll.current = true;
      setEarlier((cur) => ({
        run,
        joins,
        text: page.text + (cur && cur.run === run && cur.joins === joins ? cur.text : ""),
        start: page.before,
      }));
    } catch (e) {
      actions.fail(errorText(e));
    } finally {
      setLoadingEarlier(false);
    }
  };

  const retryLog = () => {
    setLogError(null);
    setLogTick((n) => n + 1);
  };

  return {
    log,
    earlier,
    logError,
    loadingEarlier,
    loadEarlier,
    retryLog,
    clearError: () => setLogError(null),
  };
}
