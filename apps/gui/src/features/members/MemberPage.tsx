// A member's page: configuration, session controls and recent runs.
import { Fragment, useEffect, useMemo, useRef, useState } from "react";

import { Avatar, EngineMark, Icon, WorkDot } from "../../design";
import { formsFor } from "../../design/helpers";
import { ENGINES, type Member, type Run } from "../../lib/api";
import { activityLabel, hhmm } from "../../lib/format";
import { actions, EMPTY, useStore } from "../../lib/store";
import { confirmAction } from "../../ui/confirmAction";
import { MemberConfigRows, SettingRow } from "./MemberConfig";
import { RunLog } from "./RunLog";
const RUN_STATUS: Record<Run["status"], string> = { ok: "完成", running: "进行中", stopped: "已停止", failed: "失败" };

export function MemberPage({ groupId, name }: { groupId: number; name: string }) {
  const api = useStore((s) => s.api)!;
  const members = useStore((s) => s.members[groupId] ?? EMPTY) as Member[];
  const runSeq = useStore((s) => s.runSeq);
  const m = members.find((x) => x.name === name);
  const forms = useMemo(() => formsFor(members), [members]);
  const [runs, setRuns] = useState<Run[]>([]);
  const [openRun, setOpenRun] = useState<number | null>(null);
  // the open run's log, kept with the run it belongs to
  const [log, setLog] = useState<{ run: number; text: string } | null>(null);
  const logText = log && log.run === openRun ? log.text : null;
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
        if (active) setRuns(list);
      },
      () => {
        if (active) setRuns([]);
      },
    );
    return () => {
      active = false;
    };
  }, [api, groupId, name, m?.status, runSeq]);
  useEffect(() => {
    if (openRun === null) return;
    let active = true;
    api.runLog(openRun).then(
      (text) => {
        if (active) setLog({ run: openRun, text });
      },
      (e) => {
        if (active) {
          setOpenRun(null);
          actions.fail(String((e as Error).message));
        }
      },
    );
    return () => {
      active = false;
    };
  }, [api, openRun, m?.status, m?.activity, runSeq]);
  const toggleLog = (id: number) => {
    setOpenRun((cur) => (cur === id ? null : id));
  };
  const runList = (
    <div className="set-group">
      <div className="set-group-title">
        <span className="label">最近运行</span>
      </div>
      {runs.map((r) => (
        <Fragment key={r.id}>
          <button type="button" className="run-row" aria-expanded={openRun === r.id} onClick={() => toggleLog(r.id)}>
            <Icon
              name={r.status === "running" ? "stage-active" : r.status === "ok" ? "stage-done" : "stage-blocked"}
              size={14}
            />
            <span>{hhmm(r.started_at)}</span>
            <span className="t3 grow run-msg" title={r.error ?? undefined}>
              {r.error ?? RUN_STATUS[r.status]}
            </span>
            <Icon name={openRun === r.id ? "chevron-down" : "chevron-right"} size={14} />
          </button>
          {openRun === r.id && logText !== null && <RunLog text={logText} />}
        </Fragment>
      ))}
      {!runs.length && <div className="panel-quiet">还没有运行记录</div>}
    </div>
  );
  if (!m)
    return (
      <div className="page">
        <div className="page-body">
          <div className="page-title">
            <button className="icon-btn" title="返回对话" onClick={() => actions.setView("chat")}>
              <Icon name="reply" size={16} />
            </button>
            <h2>{name}</h2>
          </div>
          <div className="panel-quiet">这个成员已经不在群里了；下面是它的运行记录</div>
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
          <button className="icon-btn" title="返回对话" onClick={() => actions.setView("chat")}>
            <Icon name="reply" size={16} />
          </button>
          <Avatar form={forms[m.name]} size="xl" />
          <div className="who-block">
            <h2>
              {m.name}
              {m.status === "working" && <WorkDot />}
            </h2>
            <div className="role-line" title={m.role}>
              {m.role || (m.is_lead ? "负责人" : "")}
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
            {m.status === "error" ? "上一轮出错，可重试" : "已停止"}
          </div>
        )}
        <div className="set-group">
          <MemberConfigRows groupId={groupId} m={m} />
          <SettingRow k="会话" d="停止这一轮、重试失败的一轮，或清空上下文重新开始">
            <div className="input-row" style={{ justifyContent: "flex-end" }}>
              {m.status === "working" && (
                <button className="btn btn--sm" disabled={busyAct !== null} onClick={() => void act("stop")}>
                  <Icon name="stop" size={14} />
                  停止
                </button>
              )}
              {(m.status === "error" || m.status === "stopped") && (
                <button className="btn btn--sm" disabled={busyAct !== null} onClick={() => void act("retry")}>
                  <Icon name="retry" size={14} />
                  重试
                </button>
              )}
              <button className="btn btn--sm" disabled={busyAct !== null} onClick={() => void act("reset")}>
                <Icon name={resetDone ? "check" : "retry"} size={14} />
                {resetDone ? "已开启新会话" : "新会话"}
              </button>
              {!m.is_lead && (
                <button
                  className="btn btn--sm btn--danger"
                  onClick={async () => {
                    if (
                      !(await confirmAction({
                        title: `让 ${m.name} 离开？`,
                        body: "它正在跑的一轮会停止；它负责的卡片保留原负责人，需要 lead 改派；聊天记录保留。",
                        action: "移出",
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
                  移出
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
