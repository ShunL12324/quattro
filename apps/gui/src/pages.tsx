// Full-canvas pages: group settings (group + lead) and a member's page (config + runs).
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { ENGINES, type Engine, type Member, type Run } from "./api";
import { Avatar, EngineMark, Icon, WorkDot, formsFor } from "./design";
import { actions, useStore } from "./store";
import { hhmm, confirmAction } from "./ui";
import { EffortPicker, EnginePicker, ModelPicker } from "./memberSetup";

const EMPTY: never[] = [];
const RUN_STATUS: Record<Run["status"], string> = { ok: "完成", running: "进行中", stopped: "已停止", failed: "失败" };

function Row({ k, d, children, top = false }: { k: string; d?: string; children: React.ReactNode; top?: boolean }) {
  return (
    <div className="set-row" style={top ? { alignItems: "start" } : undefined}>
      <div><div className="k">{k}</div>{d && <div className="d">{d}</div>}</div>
      <div className="v">{children}</div>
    </div>
  );
}

/** Text input that saves on blur / Enter, not on every keystroke. Reverts if saving fails. */
function Field({ value, onSave, mono = false, num = false, area = false, placeholder }: { value: string; onSave: (v: string) => Promise<boolean> | void; mono?: boolean; num?: boolean; area?: boolean; placeholder?: string }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  const commit = async () => {
    const next = area ? v : v.trim();
    if (next === value) { if (v !== value) setV(value); return; }
    if (num) {
      const n = Number(next);
      if (!next || !Number.isFinite(n) || n < 0) { setV(value); return; }
      const normalized = String(Math.round(n));
      setV(normalized);
      if (normalized === value) return;
      if ((await onSave(normalized)) === false) setV(value);
      return;
    }
    setV(next);
    if ((await onSave(next)) === false) setV(value);
  };
  return area ? (
    <textarea className="textarea" value={v} placeholder={placeholder} onChange={(e) => setV(e.target.value)} onBlur={() => void commit()} />
  ) : (
    <input className={`input ${mono ? "input--mono" : ""} ${num ? "input--num" : ""}`} value={v} placeholder={placeholder} onChange={(e) => setV(e.target.value)} onBlur={() => void commit()} onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229 && e.currentTarget.blur()} />
  );
}

/** Engine · model · effort · instructions for one member (saved as you change them). */
function MemberConfigRows({ groupId, m }: { groupId: number; m: Member }) {
  const api = useStore((s) => s.api)!;
  const save = (cfg: Parameters<typeof api.configure>[2]) =>
    api.configure(groupId, m.name, cfg).then(() => true, (e) => { actions.fail(String(e.message)); return false; });
  return (
    <>
      <Row k="引擎" d="切换会开始新会话"><EnginePicker value={m.engine} onChange={(e: Engine) => void save({ engine: e, model: "", effort: "" })} /></Row>
      <Row k="模型" d="列表由引擎自己报告"><ModelPicker engine={m.engine} value={m.model} onChange={(model) => void save({ model: model ?? "", effort: "" })} /></Row>
      <Row k="推理强度" d="越高越慢，也越仔细"><EffortPicker engine={m.engine} model={m.model} value={m.effort} onChange={(effort) => void save({ effort: effort ?? "" })} /></Row>
      <Row k="自定义提示" d="每一轮都附加到系统提示后面" top>
        <Field area value={m.instructions} placeholder="例如：合并前必须跑完 cargo test。" onSave={(v) => save({ instructions: v })} />
      </Row>
    </>
  );
}

export function Settings({ groupId }: { groupId: number }) {
  const api = useStore((s) => s.api)!;
  const group = useStore((s) => s.groups.find((g) => g.id === groupId));
  const lead = useStore((s) => (s.members[groupId] ?? EMPTY).find((m: Member) => m.is_lead));
  if (!group) return null;
  const save = (p: Parameters<typeof api.updateGroup>[1]) =>
    api.updateGroup(groupId, p).then(async () => { await actions.reload(); return true; }, (e) => { actions.fail(String(e.message)); return false; });
  return (
    <div className="page"><div className="page-body">
      <div className="page-title"><button className="icon-btn" title="返回对话" onClick={() => actions.setView("chat")}><Icon name="reply" size={16} /></button><h2>群设置</h2></div>
      <div className="set-group">
        <Row k="群名"><Field value={group.name} onSave={(v) => { const name = v.trim(); return name ? save({ name }) : Promise.resolve(false); }} /></Row>
        <Row k="主要工作目录" d="成员默认在这里开始；不是硬限制"><Field mono value={group.cwd} onSave={(v) => { const cwd = v.trim(); return cwd ? save({ cwd }) : Promise.resolve(false); }} /></Row>
        <Row k="成员间接力上限" d="你不发言时，成员最多互相唤醒多少次"><Field num value={String(group.chain_budget)} onSave={(v) => save({ chain_budget: Number(v) })} /></Row>
      </div>
      {lead && (
        <div className="set-group">
          <div className="set-group-title"><span className="label">负责人 · {lead.name}</span></div>
          <MemberConfigRows groupId={groupId} m={lead} />
        </div>
      )}
      <div className="set-group">
        <Row k="删除这个群" d="成员、消息和看板一起删除；工作目录里的文件不受影响">
          <button className="btn btn--danger" onClick={async () => {
            if (!(await confirmAction({ title: `删除群 ${group.name}？`, body: "成员、消息和看板会一起删除；工作目录里的文件不受影响。", action: "删除", danger: true }))) return;
            try { await api.deleteGroup(groupId); actions.setView("chat"); await actions.reload(); }
            catch (e) { actions.fail(String((e as Error).message)); }
          }}>删除</button>
        </Row>
      </div>
    </div></div>
  );
}

export function MemberPage({ groupId, name }: { groupId: number; name: string }) {
  const api = useStore((s) => s.api)!;
  const members = useStore((s) => s.members[groupId] ?? EMPTY) as Member[];
  const runSeq = useStore((s) => s.runSeq);
  const m = members.find((x) => x.name === name);
  const forms = useMemo(() => formsFor(members), [members]);
  const [runs, setRuns] = useState<Run[]>([]);
  const [openRun, setOpenRun] = useState<number | null>(null);
  const [logText, setLogText] = useState<string | null>(null);
  const [busyAct, setBusyAct] = useState<"stop" | "retry" | "reset" | null>(null);
  const [resetDone, setResetDone] = useState(false);
  const resetTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => clearTimeout(resetTimer.current), []);
  useEffect(() => { setOpenRun(null); setLogText(null); setResetDone(false); }, [groupId, name]);
  useEffect(() => {
    let active = true;
    api.runs(groupId, name).then((list) => { if (active) setRuns(list); }, () => { if (active) setRuns([]); });
    return () => { active = false; };
  }, [api, groupId, name, m?.status, runSeq]);
  useEffect(() => {
    if (openRun === null) { setLogText(null); return; }
    let active = true;
    api.runLog(openRun).then(
      (text) => { if (active) setLogText(text); },
      (e) => { if (active) { setOpenRun(null); actions.fail(String((e as Error).message)); } },
    );
    return () => { active = false; };
  }, [api, openRun, m?.status, runSeq]);
  if (!m) return (
    <div className="page"><div className="page-body">
      <div className="page-title"><button className="icon-btn" title="返回对话" onClick={() => actions.setView("chat")}><Icon name="reply" size={16} /></button><h2>{name}</h2></div>
      <div className="panel-quiet">这个成员已经不在群里了</div>
    </div></div>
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
  const toggleLog = (id: number) => {
    setLogText(null);
    setOpenRun((cur) => (cur === id ? null : id));
  };
  return (
    <div className="page"><div className="page-body">
      <div className="page-title">
        <button className="icon-btn" title="返回对话" onClick={() => actions.setView("chat")}><Icon name="reply" size={16} /></button>
        <Avatar form={forms[m.name]} size="xl" />
        <div className="who-block">
          <h2>{m.name}{m.status === "working" && <WorkDot />}</h2>
          <div className="role-line" title={m.role}>{m.role || (m.is_lead ? "负责人" : "")}</div>
        </div>
        <span className="chip" title={m.model ?? undefined}><EngineMark id={m.engine} size={13} /><span className="chip-txt">{ENGINES.find((e) => e[0] === m.engine)?.[1]}{m.model ? ` · ${m.model}` : ""}</span></span>
      </div>
      {m.status === "working" && <div className="member-activity"><Icon name="stage-active" size={14} />{m.activity || "工作中"}</div>}
      {(m.status === "error" || m.status === "stopped") && (
        <div className={`member-activity ${m.status === "error" ? "t-danger" : ""}`}>
          <Icon name="stage-blocked" size={14} />{m.status === "error" ? "上一轮出错，可重试" : "已停止"}
        </div>
      )}
      <div className="set-group">
        <MemberConfigRows groupId={groupId} m={m} />
        <Row k="会话" d="停止这一轮、重试失败的一轮，或清空上下文重新开始">
          <div className="input-row" style={{ justifyContent: "flex-end" }}>
            {m.status === "working" && <button className="btn btn--sm" disabled={busyAct !== null} onClick={() => void act("stop")}><Icon name="stop" size={14} />停止</button>}
            {(m.status === "error" || m.status === "stopped") && <button className="btn btn--sm" disabled={busyAct !== null} onClick={() => void act("retry")}><Icon name="retry" size={14} />重试</button>}
            <button className="btn btn--sm" disabled={busyAct !== null} onClick={() => void act("reset")}><Icon name={resetDone ? "check" : "retry"} size={14} />{resetDone ? "已开启新会话" : "新会话"}</button>
            {!m.is_lead && <button className="btn btn--sm btn--danger" onClick={async () => {
              if (!(await confirmAction({ title: `让 ${m.name} 离开？`, body: "它正在跑的一轮会停止；它负责的卡片保留原负责人，需要 lead 改派；聊天记录保留。", action: "移出", danger: true }))) return;
              try { await api.dismiss(groupId, m.name); actions.setView("chat"); }
              catch (e) { actions.fail(String((e as Error).message)); }
            }}>移出</button>}
          </div>
        </Row>
      </div>
      <div className="set-group">
        <div className="set-group-title"><span className="label">最近运行</span></div>
        {runs.map((r) => (
          <Fragment key={r.id}>
            <button type="button" className="run-row" aria-expanded={openRun === r.id} onClick={() => toggleLog(r.id)}>
              <Icon name={r.status === "running" ? "stage-active" : r.status === "ok" ? "stage-done" : "stage-blocked"} size={14} />
              <span>{hhmm(r.started_at)}</span>
              <span className="t3 grow run-msg" title={r.error ?? undefined}>{r.error ?? RUN_STATUS[r.status]}</span>
              <Icon name={openRun === r.id ? "chevron-down" : "chevron-right"} size={14} />
            </button>
            {openRun === r.id && logText !== null && <pre className="log">{logText || "暂无日志"}</pre>}
          </Fragment>
        ))}
        {!runs.length && <div className="panel-quiet">还没有运行记录</div>}
      </div>
    </div></div>
  );
}
