// A member's page: configuration, session controls and recent runs.
import { Fragment, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, EngineMark, Icon, WorkDot } from "../../design";
import { useForms } from "../../design/helpers";
import { ENGINES, type Member, type Run, RUNS_PAGE } from "../../lib/api";
import { activityLabel, hhmm, roleLabel, runError } from "../../lib/format";
import { actions, EMPTY, useStore } from "../../lib/store";
import { confirmAction } from "../../ui/confirmAction";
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
      actions.fail(String((e as Error).message));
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
            actions.fail(String((e as Error).message));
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
      actions.fail(String((e as Error).message));
    } finally {
      setLoadingEarlier(false);
    }
  };
  const toggleLog = (id: number) => {
    setOpenRun((cur) => (cur === id ? null : id));
  };
  const runList = (
    <div className="set-group">
      <div className="set-group-title">
        <span className="label">{t("page.recentRuns")}</span>
      </div>
      {runs.map((r) => (
        <Fragment key={r.id}>
          <button type="button" className="run-row" aria-expanded={openRun === r.id} onClick={() => toggleLog(r.id)}>
            <Icon
              name={r.status === "running" ? "stage-active" : r.status === "ok" ? "stage-done" : "stage-blocked"}
              size={14}
            />
            <span>{hhmm(r.started_at)}</span>
            <span className="t3 grow run-msg" title={r.error ? runError(r.error) : undefined}>
              {r.error ? runError(r.error) : t(`run.status.${r.status}`)}
            </span>
            <Icon name={openRun === r.id ? "chevron-down" : "chevron-right"} size={14} />
          </button>
          {openRun === r.id && logText !== null && (
            <RunLog
              text={logText}
              earlier={earliestShown ? { load: () => void loadEarlier(), busy: loadingEarlier } : undefined}
            />
          )}
        </Fragment>
      ))}
      {!runs.length && <div className="panel-quiet">{t("page.noRuns")}</div>}
      {moreRuns && (
        <button type="button" className="run-row run-more" disabled={loadingRuns} onClick={() => void loadOlderRuns()}>
          <Icon name="chevron-down" size={14} />
          <span className="t3 grow">{t("page.olderRuns")}</span>
        </button>
      )}
    </div>
  );
  if (!m)
    return (
      <div className="page">
        <div className="page-body">
          <div className="page-title">
            <button className="icon-btn" title={t("page.back")} onClick={() => actions.setView("chat")}>
              <Icon name="reply" size={16} />
            </button>
            <h2>{name}</h2>
          </div>
          <div className="panel-quiet">{t("page.gone")}</div>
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
      actions.fail(String((e as Error).message));
    } finally {
      setBusyAct(null);
    }
  };
  return (
    <div className="page">
      <div className="page-body">
        <div className="page-title">
          <button className="icon-btn" title={t("page.back")} onClick={() => actions.setView("chat")}>
            <Icon name="reply" size={16} />
          </button>
          <Avatar form={forms[m.name]} size="xl" />
          <div className="who-block">
            <h2>
              {m.name}
              {m.status === "working" && <WorkDot />}
            </h2>
            <div className="role-line" title={roleLabel(m)}>
              {roleLabel(m)}
            </div>
          </div>
          <span className="chip" title={m.model ?? undefined}>
            <EngineMark id={m.engine} size={13} />
            <span className="chip-txt">
              {ENGINES.find((e) => e[0] === m.engine)?.[1]}
              {m.model ? ` · ${m.model}` : ""}
            </span>
          </span>
        </div>
        {m.status === "working" && (
          <div className="member-activity">
            <Icon name="stage-active" size={14} />
            <span title={m.activity || undefined}>{activityLabel(m.activity)}</span>
          </div>
        )}
        {(m.status === "error" || m.status === "stopped") && (
          <div className={`member-activity ${m.status === "error" ? "t-danger" : ""}`}>
            <Icon name="stage-blocked" size={14} />
            {m.status === "error" ? t("page.errored") : t("page.stopped")}
          </div>
        )}
        <div className="set-group">
          <MemberConfigRows groupId={groupId} m={m} />
          <SettingRow k={t("page.session")} d={t("page.sessionHelp")}>
            <div className="input-row" style={{ justifyContent: "flex-end" }}>
              {m.status === "working" && (
                <button className="btn btn--sm" disabled={busyAct !== null} onClick={() => void act("stop")}>
                  <Icon name="stop" size={14} />
                  {t("page.stop")}
                </button>
              )}
              {(m.status === "error" || m.status === "stopped") && (
                <button className="btn btn--sm" disabled={busyAct !== null} onClick={() => void act("retry")}>
                  <Icon name="retry" size={14} />
                  {t("common:action.retry")}
                </button>
              )}
              <button className="btn btn--sm" disabled={busyAct !== null} onClick={() => void act("reset")}>
                <Icon name={resetDone ? "check" : "retry"} size={14} />
                {resetDone ? t("page.newSessionDone") : t("page.newSession")}
              </button>
              {!m.is_lead && (
                <button
                  className="btn btn--sm btn--danger"
                  onClick={async () => {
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
                      actions.fail(String((e as Error).message));
                    }
                  }}
                >
                  {t("page.dismiss")}
                </button>
              )}
            </div>
          </SettingRow>
        </div>
        {runList}
      </div>
    </div>
  );
}
