// A member's details in a window over whatever is shown, the same from everywhere a member is clicked:
// who it is and its state, what it does now, its tasks, its runs with their logs, and its settings, folded.
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, Icon } from "../../design";
import { useForms } from "../../design/helpers";
import { reduced } from "../../design/motion";
import i18n from "../../i18n";
import { errorText, type Member, type Run, RUNS_PAGE } from "../../lib/api";
import { stageOf } from "../../lib/cards";
import { dayLabel, hhmm, runError, shownName } from "../../lib/format";
import { actions, EMPTY, liveKey, useStore } from "../../lib/store";
import { several, threadTitle } from "../../lib/threads";
import { confirmAction } from "../../ui/confirmAction";
import { Dialog } from "../../ui/Dialog";
import { PaneState } from "../../ui/PaneState";
import { tip } from "../../ui/tooltip";
import { Unfold } from "../../ui/Unfold";
import { amount, currentAction, tokenSum, useLiveRun, useRunSeconds, waitingText } from "../runs/format";
import { ActionLine, Duration, RunMetrics, Usage } from "../runs/RunParts";
import { CardLink } from "../tasks/TaskLinks";
import { usePart } from "../tasks/usePart";
import { useAsked } from "./asked";
import { MemberConfigRows, SettingRow } from "./MemberConfig";
import { RunLog } from "./RunLog";

/** Lines of a run's log shown at first, and loaded each time earlier output is asked for. */
const LOG_LINES = 400;
const WIDTH = 640;

/** Bytes a text takes as UTF-8 (log offsets are bytes). */
const utf8Length = (s: string) => new TextEncoder().encode(s).length;

export function MemberWindow({ groupId, name }: { groupId: number; name: string }) {
  const { t } = useTranslation(["members", "common", "chat", "app"]);
  const api = useStore((s) => s.api)!;
  const members = useStore((s) => s.members[groupId] ?? EMPTY);
  const runSeq = useStore((s) => s.runSeq);
  const liveRun = useStore((s) => s.liveRuns[liveKey(groupId, name)]);
  // the setup is the project's; the session and the runs are this thread's
  const threads = useStore((s) => several(s.groups, groupId));
  const m = members.find((x) => x.name === name);
  const known = useStore((s) => s.members[groupId] !== undefined);
  const forms = useForms(members);
  const asked = useAsked(groupId, m, actions.closeMember);
  const thread = useStore((s) => {
    const g = s.groups.find((x) => x.id === groupId);
    return g && several(s.groups, groupId) ? threadTitle(g) : null;
  });
  // (what is shown of it is another thread's than the open one)
  const elsewhere = useStore((s) => s.active !== groupId);
  const [runs, setRuns] = useState<Run[]>([]);
  // older runs than the ones listed can be asked for
  const [moreRuns, setMoreRuns] = useState(false);
  const [loadingRuns, setLoadingRuns] = useState(false);
  const [runsRead, setRunsRead] = useState(false);
  const [runsError, setRunsError] = useState<unknown>(null);
  const [runsTick, setRunsTick] = useState(0);
  const [openRun, setOpenRun] = useState<number | null>(null);
  const [logError, setLogError] = useState<{ run: number; err: unknown } | null>(null);
  const [logTick, setLogTick] = useState(0);
  // the open run's log, kept with the run it belongs to: its live last part (`start`: the byte
  // offset it begins at; null from an older daemon, which cannot page back) and the earlier
  // output loaded in front of it
  const [log, setLog] = useState<{ run: number; text: string; start: number | null } | null>(null);
  // (`joins`: the live part's start it was loaded in front of; a live part read anew leaves it out)
  const [earlier, setEarlier] = useState<{ run: number; joins: number; text: string; start: number } | null>(null);
  // once earlier output is loaded, the live part keeps every new line, so the two stay joined
  const keepAll = useRef(false);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const shownLog = log && log.run === openRun ? log : null;
  const shownEarlier =
    earlier && shownLog && earlier.run === openRun && earlier.joins === shownLog.start ? earlier : null;
  const earliestShown = shownEarlier?.start ?? shownLog?.start ?? null;
  const [busyAct, setBusyAct] = useState<"stop" | "retry" | "reset" | null>(null);
  const [setup, setSetup] = useState(false);
  const [resetDone, setResetDone] = useState(false);
  const resetTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => clearTimeout(resetTimer.current), []);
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
  }, [api, groupId, name, m?.status, runSeq, runsTick]);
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
          if (active) {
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
                // the last lines; what is cut stays reachable as earlier output
                const lines = text.split("\n");
                const kept = lines.slice(text.endsWith("\n") ? -(LOG_LINES + 1) : -LOG_LINES).join("\n");
                start = (start ?? 0) + utf8Length(text.slice(0, text.length - kept.length));
                text = kept;
              }
              tail = text;
              end = page.end;
            }
            setLog({ run: openRun, text: tail, start });
            setLogError(null);
            if (openRunStatus === "running") timer = setTimeout(refresh, 5000);
          }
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
    const run = openRun,
      joins = shownLog.start;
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
  const toggleLog = (id: number) => {
    setLogError(null);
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

  const runList = (
    <section className="panel-card stack runs">
      <div className="spread">
        <h2>{t("page.recentRuns")}</h2>
      </div>
      {runs.length > 0 ? (
        <div className="turn-list stack">
          {runs.map((r) => {
            const isOpen = openRun === r.id;
            const rLog = log && log.run === r.id ? log : null;
            const rEarlier = earlier && rLog && earlier.run === r.id && earlier.joins === rLog.start ? earlier : null;
            const rLogText = rLog ? (rEarlier?.text ?? "") + rLog.text : null;
            const rEarliest = rEarlier?.start ?? rLog?.start ?? null;
            const err = logError && logError.run === r.id ? logError.err : null;
            return (
              <div key={r.id} className="turn">
                <RunRow
                  run={r.status === "running" && liveRun?.id === r.id ? liveRun : r}
                  open={isOpen}
                  onToggle={() => toggleLog(r.id)}
                />
                <Unfold open={isOpen}>
                  {rLogText !== null ? (
                    <RunLog
                      text={rLogText}
                      offset={rEarliest ?? 0}
                      earlier={rEarliest ? { load: () => void loadEarlier(), busy: loadingEarlier } : undefined}
                    />
                  ) : err ? (
                    <div className="runlog runlog--pending">
                      <PaneState
                        text={t("page.logFailed")}
                        error={err}
                        onRetry={() => {
                          setLogError(null);
                          setLogTick((n) => n + 1);
                        }}
                      />
                    </div>
                  ) : (
                    <div className="runlog runlog--pending">
                      <PaneState loading text={t("page.logLoading")} />
                    </div>
                  )}
                </Unfold>
              </div>
            );
          })}
        </div>
      ) : !runsRead ? (
        <PaneState loading text={t("page.runsLoading")} />
      ) : runsError ? (
        <PaneState text={t("page.runsFailed")} error={runsError} onRetry={retryRuns} />
      ) : (
        <PaneState text={t("page.noRuns")} />
      )}
      {moreRuns && (
        <button
          type="button"
          className="btn mini ghost runs-more"
          disabled={loadingRuns}
          onClick={() => void loadOlderRuns()}
        >
          <Icon name="chevron-down" size={14} />
          {t("page.olderRuns")}
        </button>
      )}
    </section>
  );

  const label = thread === null ? t("app:header.memberProfile") : t("app:header.memberIn", { thread });
  const close = () => {
    // a setting saves as it is left (ui/Field.tsx); a window that goes away would not tell it
    const at = document.activeElement;
    if (at instanceof HTMLElement && "saves" in at.dataset) at.blur();
    actions.closeMember();
  };

  if (!m)
    return (
      <Dialog
        title={label}
        name="member"
        width={WIDTH}
        focusField={false}
        onClose={close}
        heading={
          <div className="profile-who">
            <h2 className="clip">{shownName(name)}</h2>
            {known && <span className="profile-state">{t("page.gone")}</span>}
          </div>
        }
      >
        <div className="profile stack">{runList}</div>
      </Dialog>
    );

  const act = async (a: "stop" | "retry" | "reset") => {
    if (busyAct) return;
    setBusyAct(a);
    try {
      await api.memberAction(groupId, m.name, a);
      if (a === "reset") {
        setResetDone(true);
        clearTimeout(resetTimer.current);
        resetTimer.current = window.setTimeout(() => setResetDone(false), 1400);
      }
    } catch (e) {
      actions.fail(errorText(e));
    } finally {
      setBusyAct(null);
    }
  };
  const dismiss = async () => {
    if (
      !(await confirmAction({
        title: t("page.dismissTitle", { name: shownName(m.name) }),
        body: t("page.dismissBody"),
        action: t("page.dismiss"),
        danger: true,
      }))
    )
      return;
    try {
      await api.dismiss(groupId, m.name);
      actions.closeMember();
    } catch (e) {
      actions.fail(errorText(e));
    }
  };
  const waiting = m.status === "idle" ? m.waiting : null;
  const statusTone =
    m.status === "working" ? "doing" : m.status === "error" ? "bad" : waiting?.kind === "boss" ? "warn" : "";
  const statusLabel =
    m.status === "working"
      ? t("run.status.running")
      : m.status === "error"
        ? t("list.error")
        : m.status === "stopped"
          ? t("list.stopped")
          : asked?.text
            ? t("row.asks")
            : waiting
              ? waitingText(waiting)
              : t("idle.plain");
  // (the question last: it may be long, and is cut there)
  const about = [elsewhere && thread, asked?.text].filter((text): text is string => !!text);
  const lastContext =
    m.status !== "working" && runs[0]?.context && runs[0].engine === m.engine && m.session_id ? runs[0].context : null;

  return (
    <Dialog
      title={label}
      name="member"
      width={WIDTH}
      focusField={false}
      onClose={close}
      heading={
        <div className="profile-intro">
          <Avatar form={forms[m.name]} seed={m.name} size="lg" />
          <div className="profile-who">
            <div className="profile-name-row">
              <h2 className="clip">{shownName(m.name)}</h2>
              {m.title && <span className="profile-title clip">{m.title}</span>}
              {m.is_lead && (
                <span className="profile-lead-tag">
                  <Icon name="crown" size={14} />
                  {t("common:role.lead")}
                </span>
              )}
            </div>
            <span className="profile-state clip" {...tip([statusLabel, ...about].join(" · "), { clipped: true })}>
              <span className={`state-word ${statusTone}`}>{statusLabel}</span>
              {about.map((text) => ` · ${text}`)}
            </span>
          </div>
        </div>
      }
      tools={
        asked ? (
          <button type="button" className="btn mini" onClick={asked.answer}>
            {t("row.answer")}
          </button>
        ) : (
          (m.status === "error" || m.status === "stopped") && (
            <button type="button" className="btn mini" disabled={busyAct !== null} onClick={() => void act("retry")}>
              <Icon name="retry" size={14} />
              {t("common:action.retry")}
            </button>
          )
        )
      }
    >
      {/* one column, in reading order: what it does now, its context, its tasks, its runs; what is set
          once stays folded at the end (#card-1095) */}
      <div className="profile stack">
        {m.status === "working" && (
          <CurrentRun groupId={groupId} m={m} busy={busyAct !== null} onStop={() => void act("stop")} />
        )}
        {lastContext && (
          <div className="spread profile-context">
            <span>{t("chat:run.usage.context")}</span>
            <span>
              {amount(lastContext.used)}
              {lastContext.size ? ` / ${amount(lastContext.size)}` : ""}
            </span>
          </div>
        )}
        <MemberTasks groupId={groupId} name={m.name} />
        {runList}
        <section className="panel-card stack profile-setup">
          <button type="button" className="profile-setup-head" aria-expanded={setup} onClick={() => setSetup(!setup)}>
            <Icon name="gear" size={14} />
            <h2>{t("page.settings")}</h2>
            {threads && <small className="clip">{t("page.settingsShared")}</small>}
            <span className="fill" />
            <Icon name="chevron-down" size={14} />
          </button>
          <Unfold open={setup}>
            <div className="stack profile-setup-rows">
              <MemberConfigRows groupId={groupId} m={m} />
              <SettingRow
                inline
                k={t("page.session")}
                d={threads ? t("page.sessionHelpThread") : t("page.sessionHelp")}
              >
                <button
                  type="button"
                  className="btn mini session-reset"
                  disabled={busyAct !== null}
                  onClick={() => void act("reset")}
                >
                  <Icon name={resetDone ? "check" : "retry"} size={14} />
                  {resetDone ? t("page.newSessionDone") : t("page.newSession")}
                </button>
              </SettingRow>
              {!m.is_lead && (
                <div className="profile-end">
                  <button type="button" className="btn mini ghost profile-dismiss" onClick={() => void dismiss()}>
                    <Icon name="leave" size={15} />
                    {t("page.dismiss")}
                  </button>
                </div>
              )}
            </div>
          </Unfold>
        </section>
      </div>
    </Dialog>
  );
}

const bringRun = (id: number) =>
  requestAnimationFrame(() =>
    document
      .getElementById(`run-${id}`)
      ?.scrollIntoView({ block: "start", behavior: reduced() ? "instant" : "smooth" }),
  );

/** How many finished tasks are listed at first. */
const TASKS_SHOWN = 5;
/** How many open ones are listed at a time. */
const OPEN_SHOWN = 20;

/** What the member has on its desk in this thread, and what it finished (newest first). */
function MemberTasks({ groupId, name }: { groupId: number; name: string }) {
  const { t } = useTranslation(["members", "common"]);
  const cards = useStore((s) => s.cards[groupId] ?? EMPTY);
  const [all, setAll] = useState(false);
  // (a task with subtasks is done through them)
  const mine = cards.filter((c) => c.assignee === name && !c.children?.length);
  const open = mine
    .filter((c) => c.status !== "done")
    .sort((a, b) => Number(b.status === "doing") - Number(a.status === "doing"));
  const done = mine.filter((c) => stageOf(c) === "done").sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  const [openShown, openMore] = usePart(open, OPEN_SHOWN);
  if (!open.length && !done.length) return null;
  return (
    <section className="panel-card stack">
      {open.length > 0 && (
        <>
          <h2>{t("page.tasks")}</h2>
          <div className="task-links">
            {openShown.map((c) => (
              <CardLink key={c.id} id={c.id} card={c} />
            ))}
          </div>
          {openMore}
        </>
      )}
      {done.length > 0 && (
        <>
          <div className="spread">
            <h2>{t("page.finished")}</h2>
            <small>{done.length}</small>
          </div>
          <div className="task-links">
            {(all ? done : done.slice(0, TASKS_SHOWN)).map((c) => (
              <CardLink key={c.id} id={c.id} card={c} />
            ))}
          </div>
          {done.length > TASKS_SHOWN && (
            <button type="button" className="btn mini ghost runs-more" aria-expanded={all} onClick={() => setAll(!all)}>
              {all ? t("common:action.collapse") : t("list.away", { count: done.length - TASKS_SHOWN })}
            </button>
          )}
        </>
      )}
    </section>
  );
}

/** The turn the member is on: counters, usage and latest steps ("preparing" until the run is
 *  known), the way to stop it (its log is the first of the recent runs). */
function CurrentRun({ groupId, m, busy, onStop }: { groupId: number; m: Member; busy: boolean; onStop: () => void }) {
  const { t } = useTranslation("members");
  const { run, recent } = useLiveRun(groupId, m, true);
  return (
    <section className="panel-card stack">
      <div className="spread wrap">
        <h2>{t("page.current")}</h2>
        <span className="fill" />
        {run && <RunMetrics run={run} />}
        <button type="button" className="row-word" disabled={busy} onClick={onStop}>
          {t("live.stop")}
        </button>
      </div>
      {run ? <Usage run={run} recent={recent} /> : <ActionLine action={currentAction(m)} />}
    </section>
  );
}

const RUN_ICON: Record<Run["status"], string> = {
  running: "stage-active",
  ok: "stage-done",
  failed: "stage-blocked",
  stopped: "stop",
};

/** When a run started: "今天 13:42", the date before other days. */
function runWhen(iso: string) {
  const time = hhmm(iso);
  const d = new Date(iso);
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return i18n.t("common:time.today", { date: time });
  if (d.toDateString() === yesterday.toDateString()) return i18n.t("common:time.yesterday", { date: time });
  return `${dayLabel(iso)} ${time}`;
}

/** One run: when, how many steps, tokens and how long; its error when it failed. Opens its log. */
function RunRow({ run, open, onToggle }: { run: Run; open: boolean; onToggle: () => void }) {
  const { t } = useTranslation(["members", "common", "chat"]);
  const seconds = useRunSeconds(run);
  // a run that ended without an end time (cut short by a restart) has no length to show
  const timed = run.status === "running" || !!run.ended_at;
  const error = run.error ? runError(run.error) : null;
  const total = run.tokens ? tokenSum(run.tokens) : 0;
  return (
    <button
      type="button"
      id={`run-${run.id}`}
      className={`run-row run-${run.status} ${error ? "has-error" : ""}`}
      aria-expanded={open}
      {...tip(t(`run.status.${run.status}`))}
      onClick={onToggle}
    >
      <span className="run-row-main">
        <span className="run-chevron" aria-hidden="true">
          <Icon name="next" size={12} />
        </span>
        <span className="run-glyph" aria-hidden="true">
          <Icon name={RUN_ICON[run.status]} size={15} />
        </span>
        <time className="run-when">{runWhen(run.started_at)}</time>
        <b className="run-steps clip fill">{t("chat:run.steps", { count: run.steps })}</b>
        {(total > 0 || timed) && (
          <span className="run-meta">
            {total > 0 ? `${amount(total)} ${t("chat:run.tokenUnit")}` : ""}
            {total > 0 && timed ? " · " : ""}
            {timed && <Duration seconds={seconds} />}
          </span>
        )}
      </span>
      {error && <span className="alert run-error">{error}</span>}
    </button>
  );
}
