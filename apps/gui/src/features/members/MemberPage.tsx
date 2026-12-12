// A member's page (design/js/pages/detail.js profile()): who it is and on which model, its current
// turn, its settings and session, and its recent runs with their logs.
import { Fragment, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, Icon } from "../../design";
import { useForms } from "../../design/helpers";
import { reduced } from "../../design/motion";
import i18n from "../../i18n";
import { errorText, type Member, type Run, RUNS_PAGE } from "../../lib/api";
import { dayLabel, hhmm, roleLabel, runError } from "../../lib/format";
import { actions, EMPTY, useStore } from "../../lib/store";
import { confirmAction } from "../../ui/confirmAction";
import { Field } from "../../ui/Field";
import { currentAction, useLiveRun, useRunSeconds } from "../runs/format";
import { ActionLine, Duration, ModelLabel, RunMetrics, Usage } from "../runs/RunParts";
import { MemberConfigRows, SettingRow } from "./MemberConfig";
import { RunLog } from "./RunLog";

/** Lines of a run's log shown at first, and loaded each time earlier output is asked for. */
const LOG_LINES = 400;

/** Bytes a text takes as UTF-8 (log offsets are bytes). */
const utf8Length = (s: string) => new TextEncoder().encode(s).length;

export function MemberPage({ groupId, name }: { groupId: number; name: string }) {
  const { t } = useTranslation(["members", "common"]);
  const api = useStore((s) => s.api)!;
  const members = useStore((s) => s.members[groupId] ?? EMPTY) as Member[];
  const runSeq = useStore((s) => s.runSeq);
  const m = members.find((x) => x.name === name);
  const forms = useForms(members);
  const [runs, setRuns] = useState<Run[]>([]);
  // older runs than the ones listed can be asked for
  const [moreRuns, setMoreRuns] = useState(false);
  const [loadingRuns, setLoadingRuns] = useState(false);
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
  // from a failure notice: open the newest run as soon as the runs are known
  const openLatest = useStore((s) => s.openLatestRun);
  if (openLatest && runs.length && openRun === null) setOpenRun(runs[0].id);
  useEffect(() => {
    if (openLatest && openRun !== null) actions.latestRunShown();
  }, [openLatest, openRun]);
  const [busyAct, setBusyAct] = useState<"stop" | "retry" | "reset" | null>(null);
  const [editingRole, setEditingRole] = useState(false);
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
      },
      () => {
        if (active) setRuns([]);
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
    requestAnimationFrame(() =>
      document
        .getElementById(`run-${id}`)
        ?.scrollIntoView({ block: "start", behavior: reduced() ? "instant" : "smooth" }),
    );
  };
  const runList = (
    <div className="block runs">
      <h3>{t("page.recentRuns")}</h3>
      {runs.map((r) => (
        <Fragment key={r.id}>
          <RunRow run={r} open={openRun === r.id} onToggle={() => toggleLog(r.id)} />
          {openRun === r.id && logText !== null && (
            <RunLog
              text={logText}
              earlier={earliestShown ? { load: () => void loadEarlier(), busy: loadingEarlier } : undefined}
            />
          )}
        </Fragment>
      ))}
      {!runs.length && <small className="runs-quiet">{t("page.noRuns")}</small>}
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
    </div>
  );
  const back = (
    <button
      type="button"
      className="tool"
      title={t("page.back")}
      aria-label={t("page.back")}
      onClick={() => actions.setView("chat")}
    >
      <Icon name="reply" size={18} />
    </button>
  );
  if (!m)
    return (
      <div className="profile">
        <div className="profile-in">
          <div className="profile-head">
            {back}
            <div className="profile-who">
              <h1 className="clip">{name}</h1>
              <span className="dim">{t("page.gone")}</span>
            </div>
          </div>
          {runList}
        </div>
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
        title: t("page.dismissTitle", { name: m.name }),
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
  return (
    <div className="profile">
      <div className="profile-in">
        <div className="profile-head">
          {back}
          <Avatar form={forms[m.name]} size="xl" />
          <div className="profile-who">
            <h1 className="clip">{m.name}</h1>
            <span className="dim clip" title={role || undefined}>
              {role}
            </span>
          </div>
          <ModelLabel m={m} />
        </div>
        {(m.status === "error" || m.status === "stopped") && (
          <div className="block">
            <div className="row-setting">
              <span className={`profile-state ${m.status === "error" ? "alert" : "dim"}`}>
                <Icon name={m.status === "error" ? "warning" : "stop"} size={16} />
                {m.status === "error" ? t("page.errored") : t("page.stopped")}
              </span>
              <button type="button" className="btn mini" disabled={busyAct !== null} onClick={() => void act("retry")}>
                <Icon name="retry" size={14} />
                {t("common:action.retry")}
              </button>
            </div>
          </div>
        )}
        {m.status === "working" && (
          <CurrentRun groupId={groupId} m={m} busy={busyAct !== null} onStop={() => void act("stop")} onLog={showLog} />
        )}
        <div className="block">
          <h3>{t("page.settings")}</h3>
          <SettingRow k={t("page.role")} d={editingRole ? undefined : role || t("page.noRole")} wide={editingRole}>
            {editingRole ? (
              <Field value={m.role} placeholder={t("recruit.rolePlaceholder")} onSave={saveRole} />
            ) : (
              <button type="button" className="btn mini" onClick={() => setEditingRole(true)}>
                <Icon name="edit" size={14} />
                {t("page.edit")}
              </button>
            )}
          </SettingRow>
          <MemberConfigRows groupId={groupId} m={m} />
          <SettingRow k={t("page.session")} d={t("page.sessionHelp")}>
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
          {/* leaving the group: a row of its own, quiet until hovered; the lead stays */}
          {!m.is_lead && (
            <SettingRow k={t("page.membership")}>
              <button type="button" className="btn mini ghost destructive" onClick={() => void dismiss()}>
                <Icon name="trash" size={14} />
                {t("page.dismiss")}
              </button>
            </SettingRow>
          )}
        </div>
        {runList}
      </div>
    </div>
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
    <div className="block">
      <div className="spread wrap">
        <h3>{t("page.current")}</h3>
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
    </div>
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

/** One run: when, how many steps and how long; its error when it failed. Opens its log. */
function RunRow({ run, open, onToggle }: { run: Run; open: boolean; onToggle: () => void }) {
  const { t } = useTranslation(["members", "common", "chat"]);
  const seconds = useRunSeconds(run);
  // a run that ended without an end time (cut short by a restart) has no length to show
  const timed = run.status === "running" || !!run.ended_at;
  const error = run.error ? runError(run.error) : null;
  return (
    <button
      type="button"
      id={`run-${run.id}`}
      className={`file run-row run-${run.status}`}
      aria-expanded={open}
      title={error ?? t(`run.status.${run.status}`)}
      onClick={onToggle}
    >
      <Icon name={RUN_ICON[run.status]} size={16} />
      <b className="run-when">{runWhen(run.started_at)}</b>
      <b className="clip grow">
        {t("chat:run.steps", { count: run.steps })}
        {timed && (
          <>
            {" · "}
            <Duration seconds={seconds} />
          </>
        )}
      </b>
      {error && <small className="alert clip run-error">{error}</small>}
      <small>{open ? t("common:action.collapse") : t("page.viewLog")}</small>
    </button>
  );
}
