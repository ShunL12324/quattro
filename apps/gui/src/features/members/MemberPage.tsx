// A member's page inside the main-area reader (Silver 40926a7 profile()): intro with portrait,
// status, role & model; two-column grid with settings sheet + current turn / context + recent runs.
import { type CSSProperties, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { EngineMark, Icon } from "../../design";
import { useForms } from "../../design/helpers";
import { reduced } from "../../design/motion";
import i18n from "../../i18n";
import { type Card, ENGINES, errorText, type Member, type Run, RUNS_PAGE } from "../../lib/api";
import { dayLabel, hhmm, roleLabel, runError, shownName } from "../../lib/format";
import { actions, EMPTY, liveKey, useStore } from "../../lib/store";
import { several } from "../../lib/threads";
import { confirmAction } from "../../ui/confirmAction";
import { Field } from "../../ui/Field";
import { tip } from "../../ui/tooltip";
import { Unfold } from "../../ui/Unfold";
import { FigureAtDesk } from "../office/FigureAtDesk";
import { amount, contextShown, currentAction, tokenSum, useLiveRun, useRunSeconds, waitingText } from "../runs/format";
import { ActionLine, Duration, RunMetrics, Usage } from "../runs/RunParts";
import { CardLink } from "../tasks/TaskLinks";
import { usePart } from "../tasks/usePart";
import { useStepWords } from "../tasks/useTaskText";
import { MemberConfigRows, SettingRow } from "./MemberConfig";
import { useModels } from "./models";
import { RunLog } from "./RunLog";

/** Lines of a run's log shown at first, and loaded each time earlier output is asked for. */
const LOG_LINES = 400;

/** Bytes a text takes as UTF-8 (log offsets are bytes). */
const utf8Length = (s: string) => new TextEncoder().encode(s).length;

export function MemberPage({ groupId, name }: { groupId: number; name: string }) {
  const { t } = useTranslation(["members", "common", "chat"]);
  const api = useStore((s) => s.api)!;
  const members = useStore((s) => s.members[groupId] ?? EMPTY) as Member[];
  const runSeq = useStore((s) => s.runSeq);
  const liveRun = useStore((s) => s.liveRuns[liveKey(groupId, name)]);
  // the setup is the project's; the session and the runs are this thread's
  const threads = useStore((s) => several(s.groups, groupId));
  const m = members.find((x) => x.name === name);
  const forms = useForms(members);
  const { models } = useModels(m?.engine ?? "claude");
  const [runs, setRuns] = useState<Run[]>([]);
  // older runs than the ones listed can be asked for
  const [moreRuns, setMoreRuns] = useState(false);
  const [loadingRuns, setLoadingRuns] = useState(false);
  const [runsRead, setRunsRead] = useState(false);
  const [openRun, setOpenRun] = useState<number | null>(null);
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
  const logText = shownLog && (shownEarlier?.text ?? "") + shownLog.text;
  const earliestShown = shownEarlier?.start ?? shownLog?.start ?? null;
  const [busyAct, setBusyAct] = useState<"stop" | "retry" | "reset" | null>(null);
  const [editingRole, setEditingRole] = useState(false);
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
        setRunsRead(true);
      },
      () => {
        if (!active) return;
        setRuns([]);
        setRunsRead(true);
      },
    );
    return () => {
      active = false;
    };
  }, [api, groupId, name, m?.status, runSeq]);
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
            if (openRunStatus === "running") timer = setTimeout(refresh, 5000);
          }
        },
        (e) => {
          if (active) {
            setOpenRun(null);
            actions.fail(errorText(e));
          }
        },
      );
    void refresh();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [api, groupId, openRun, openRunStatus]);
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
    setOpenRun((cur) => (cur === id ? null : id));
  };
  /** Opens a run's log and brings its row into view (the current turn's 运行日志). */
  const showLog = (id: number) => {
    setOpenRun(id);
    bringRun(id);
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
          {runs.map((r) => (
            <div key={r.id} className="turn">
              <RunRow
                run={liveRun?.id === r.id ? liveRun : r}
                open={openRun === r.id}
                onToggle={() => toggleLog(r.id)}
              />
              <Unfold open={openRun === r.id && logText !== null}>
                {logText !== null && (
                  <RunLog
                    text={logText}
                    earlier={earliestShown ? { load: () => void loadEarlier(), busy: loadingEarlier } : undefined}
                  />
                )}
              </Unfold>
            </div>
          ))}
        </div>
      ) : (
        runsRead && <small className="runs-quiet">{t("page.noRuns")}</small>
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

  if (!m)
    return (
      <div className="profile stack">
        <div className="profile-intro">
          <div className="profile-who">
            <h1 className="clip">{shownName(name)}</h1>
            <span className="dim">{t("page.gone")}</span>
          </div>
        </div>
        {runList}
      </div>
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
      actions.setView("chat");
    } catch (e) {
      actions.fail(errorText(e));
    }
  };
  const saveRole = (role: string) =>
    api.configure(groupId, m.name, { role }).then(
      () => {
        setEditingRole(false);
        return true;
      },
      (e: Error) => {
        actions.fail(errorText(e));
        return false;
      },
    );

  const role = roleLabel(m);
  const engineName = ENGINES.find((e) => e[0] === m.engine)?.[1] ?? m.engine;
  const modelInfo = m.model ? models.find((x) => x.id === m.model) : models.find((x) => x.default);
  const modelName = modelInfo?.label ?? m.model;
  const waiting = m.status === "idle" ? m.waiting : null;
  const statusTone =
    m.status === "working" ? "working" : m.status === "error" ? "error" : waiting?.kind === "boss" ? "waiting" : "idle";
  const statusLabel =
    m.status === "working"
      ? t("run.status.running")
      : m.status === "error"
        ? t("list.error")
        : m.status === "stopped"
          ? t("list.stopped")
          : waiting
            ? waitingText(waiting)
            : t("idle.plain");
  const lastContext =
    m.status !== "working" && runs[0]?.context && runs[0].engine === m.engine && m.session_id ? runs[0].context : null;

  return (
    <div className="profile stack">
      <div className="profile-intro">
        <FigureAtDesk figure={forms[m.name]} m={m} />
        <div className="profile-who">
          <div className="profile-name-row">
            <h1 className="clip">{shownName(m.name)}</h1>
            {m.title && <span className="profile-title clip">{m.title}</span>}
            {m.is_lead && (
              <span className="profile-lead-tag">
                <Icon name="crown" size={14} />
                {t("common:role.lead")}
              </span>
            )}
            <span className={`profile-status profile-status--${statusTone}`} {...tip(statusLabel)}>
              {statusLabel}
            </span>
          </div>
          <div className="profile-meta">
            {editingRole ? (
              <span className="profile-role-edit">
                <Field value={m.role} placeholder={t("recruit.rolePlaceholder")} onSave={saveRole} />
              </span>
            ) : (
              <>
                <span className="clip" {...tip(role, { clipped: true })}>
                  {role || t("page.noRole")}
                </span>
                <button
                  type="button"
                  className="btn mini ghost"
                  {...tip(t("page.editRole"))}
                  onClick={() => setEditingRole(true)}
                >
                  <Icon name="edit" size={13} />
                  {t("page.editRole")}
                </button>
              </>
            )}
            <span className="profile-meta-engine">
              <EngineMark id={m.engine} size={14} color />
              {engineName}
              {modelName ? ` · ${modelName}` : ""}
            </span>
          </div>
        </div>
      </div>

      {(m.status === "error" || m.status === "stopped") && (
        <section className="panel-card profile-banner">
          <div className="row-setting spread">
            <span className={`profile-state ${m.status === "error" ? "alert" : "dim"}`}>
              <Icon name={m.status === "error" ? "warning" : "stop"} size={16} />
              {m.status === "error" ? t("page.errored") : t("page.stopped")}
            </span>
            <button type="button" className="btn mini" disabled={busyAct !== null} onClick={() => void act("retry")}>
              <Icon name="retry" size={14} />
              {t("common:action.retry")}
            </button>
          </div>
        </section>
      )}

      {/* one column, in reading order: what it does now, its context, its tasks, its runs; what is set
          once stays folded at the end (#card-1095) */}
      <div className="profile-body stack">
        {m.status === "working" && (
          <CurrentRun groupId={groupId} m={m} busy={busyAct !== null} onStop={() => void act("stop")} onLog={showLog} />
        )}
        {lastContext && (
          <section className="panel-card context-sheet stack">
            <div className="spread">
              <b>{t("chat:run.usage.context")}</b>
              <span className="meta">
                {amount(lastContext.used)}
                {lastContext.size ? ` / ${amount(lastContext.size)}` : ""}
              </span>
            </div>
            {lastContext.size ? (
              <div className="usage">
                <span className="context-bar" style={{ "--percent": contextShown(lastContext) } as CSSProperties} />
              </div>
            ) : null}
          </section>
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
              <SettingRow k={t("page.session")} d={threads ? t("page.sessionHelpThread") : t("page.sessionHelp")}>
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
    </div>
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
  const t = useStepWords(useTranslation(["members", "common"]).t, groupId);
  const cards = useStore((s) => s.cards[groupId] ?? EMPTY) as Card[];
  const [all, setAll] = useState(false);
  // (a task with subtasks is done through them)
  const mine = cards.filter((c) => c.assignee === name && !c.children?.length);
  const open = mine
    .filter((c) => c.status !== "done")
    .sort((a, b) => Number(b.status === "doing") - Number(a.status === "doing"));
  const done = mine.filter((c) => c.status === "done").sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  const [openShown, openMore] = usePart(open, OPEN_SHOWN);
  if (!mine.length) return null;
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
 *  known), its log and the way to stop it. */
function CurrentRun({
  groupId,
  m,
  busy,
  onStop,
  onLog,
}: {
  groupId: number;
  m: Member;
  busy: boolean;
  onStop: () => void;
  onLog: (run: number) => void;
}) {
  const { t } = useTranslation("members");
  const { run, recent } = useLiveRun(groupId, m, true);
  return (
    <section className="panel-card stack">
      <div className="spread wrap">
        <h2>{t("page.current")}</h2>
        {run && <RunMetrics run={run} />}
      </div>
      {run ? <Usage run={run} recent={recent} /> : <ActionLine action={currentAction(m)} />}
      <div className="spread">
        <button type="button" className="btn mini" disabled={!run} onClick={() => run && onLog(run.id)}>
          <Icon name="terminal" size={14} />
          {t("page.runLog")}
        </button>
        <button type="button" className="btn mini" disabled={busy} onClick={onStop}>
          <Icon name="stop" size={14} />
          {t("live.stop")}
        </button>
      </div>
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
      className={`run-row run-${run.status}`}
      aria-expanded={open}
      {...tip(error ?? t(`run.status.${run.status}`))}
      onClick={onToggle}
    >
      <span className="run-chevron" aria-hidden="true">
        <Icon name="next" size={12} />
      </span>
      <span className="run-glyph" aria-hidden="true">
        <Icon name={RUN_ICON[run.status]} size={15} />
      </span>
      <time className="run-when">{runWhen(run.started_at)}</time>
      <b className="run-steps clip fill">{t("chat:run.steps", { count: run.steps })}</b>
      {error && <small className="alert clip run-error">{error}</small>}
      {(total > 0 || timed) && (
        <span className="run-meta">
          {total > 0 ? `${amount(total)} ${t("chat:run.tokenUnit")}` : ""}
          {total > 0 && timed ? " · " : ""}
          {timed && <Duration seconds={seconds} />}
        </span>
      )}
    </button>
  );
}
