// Full-canvas pages: group settings (group + lead) and a member's page (config + runs).
import { useEffect, useMemo, useState } from "react";
import { ENGINES, type Engine, type Member, type ModelInfo, type Run } from "./api";
import { Avatar, EngineMark, Icon, WorkDot, formsFor } from "./design";
import { actions, useStore } from "./store";
import { EFFORTS, EFFORT_CN, Seg, Select, hhmm } from "./ui";

const EMPTY: never[] = [];

function Row({ k, d, children, top = false }: { k: string; d?: string; children: React.ReactNode; top?: boolean }) {
  return (
    <div className="set-row" style={top ? { alignItems: "start" } : undefined}>
      <div><div className="k">{k}</div>{d && <div className="d">{d}</div>}</div>
      <div className="v">{children}</div>
    </div>
  );
}

/** Text input that saves on blur / Enter, not on every keystroke. */
function Field({ value, onSave, mono = false, num = false, area = false, placeholder }: { value: string; onSave: (v: string) => void; mono?: boolean; num?: boolean; area?: boolean; placeholder?: string }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  const commit = () => v !== value && onSave(v);
  return area ? (
    <textarea className="textarea" value={v} placeholder={placeholder} onChange={(e) => setV(e.target.value)} onBlur={commit} />
  ) : (
    <input className={`input ${mono ? "input--mono" : ""} ${num ? "input--num" : ""}`} value={v} placeholder={placeholder} onChange={(e) => setV(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === "Enter" && (e.currentTarget as HTMLInputElement).blur()} />
  );
}

/** Engine · model · effort · instructions for one member. */
function MemberConfigRows({ groupId, m }: { groupId: number; m: Member }) {
  const api = useStore((s) => s.api)!;
  const [models, setModels] = useState<ModelInfo[]>([]);
  useEffect(() => { api.models(m.engine).then(setModels, () => setModels([])); }, [m.engine]);
  const save = (cfg: Parameters<typeof api.configure>[2]) => api.configure(groupId, m.name, cfg).catch((e) => actions.fail(String(e.message)));
  const efforts = EFFORTS[m.engine] ?? [];
  const def = models.find((x) => x.default);
  return (
    <>
      <Row k="引擎" d="切换会开始新会话">
        <Seg fill value={m.engine} onChange={(e: Engine) => save({ engine: e, model: "", effort: "" })}
          options={ENGINES.map(([id, n]) => ({ value: id, label: <><EngineMark id={id} color={id === m.engine} />{n}</> }))} />
      </Row>
      <Row k="模型" d="列表由引擎报告">
        <Select value={m.model ?? def?.id ?? null} onChange={(id) => save({ model: id === def?.id ? "" : id })}
          items={models.map((x) => ({ id: x.id, label: x.label, tag: x.default ? "默认" : undefined }))}
          foot={<span><EngineMark id={m.engine} size={12} />来自 {ENGINES.find((e) => e[0] === m.engine)?.[1]}</span>} />
      </Row>
      <Row k="推理强度" d="越高越慢，也越仔细">
        <div style={{ width: "100%" }}>
          <Seg fill value={m.effort ?? "default"} onChange={(e: string) => save({ effort: e === "default" ? "" : e })}
            options={[{ value: "default", label: "默认" }, ...efforts.map((e) => ({ value: e, label: EFFORT_CN[e] ?? e }))]} />
        </div>
      </Row>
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
  const save = (p: Parameters<typeof api.updateGroup>[1]) => api.updateGroup(groupId, p).then(() => actions.reload(), (e) => actions.fail(String(e.message)));
  return (
    <div className="page"><div className="page-body">
      <div className="page-title"><button className="icon-btn" title="返回对话" onClick={() => actions.setView("chat")}><Icon name="reply" size={16} /></button><h2>群设置</h2></div>
      <div className="set-group">
        <Row k="群名"><Field value={group.name} onSave={(v) => save({ name: v })} /></Row>
        <Row k="主要工作目录" d="成员默认在这里开始；不是硬限制"><Field mono value={group.cwd} onSave={(v) => save({ cwd: v })} /></Row>
        <Row k="成员间接力上限" d="你不发言时，成员最多互相唤醒多少次"><Field num value={String(group.chain_budget)} onSave={(v) => save({ chain_budget: Number(v) || 0 })} /></Row>
      </div>
      {lead && (
        <div className="set-group">
          <div className="set-group-title"><span className="label">负责人 · {lead.name}</span></div>
          <MemberConfigRows groupId={groupId} m={lead} />
        </div>
      )}
      <div className="set-group">
        <Row k="删除这个群" d="成员和看板一起删除；工作目录里的文件不受影响">
          <button className="btn btn--danger" onClick={async () => { if (confirm(`删除群 ${group.name}？`)) { await api.deleteGroup(groupId); actions.setView("chat"); await actions.reload(); } }}>删除</button>
        </Row>
      </div>
    </div></div>
  );
}

export function MemberPage({ groupId, name }: { groupId: number; name: string }) {
  const api = useStore((s) => s.api)!;
  const members = useStore((s) => s.members[groupId] ?? EMPTY) as Member[];
  const m = members.find((x) => x.name === name);
  const forms = useMemo(() => formsFor(members), [members]);
  const [runs, setRuns] = useState<Run[]>([]);
  const [log, setLog] = useState<{ id: number; text: string } | null>(null);
  useEffect(() => { api.runs(groupId, name).then(setRuns, () => setRuns([])); }, [groupId, name, m?.status]);
  if (!m) return <div className="page"><div className="page-body"><div className="panel-quiet">这个成员已经不在群里了</div></div></div>;
  const act = (a: "stop" | "retry" | "reset") => api.memberAction(groupId, m.name, a).catch((e) => actions.fail(String(e.message)));
  return (
    <div className="page"><div className="page-body">
      <div className="page-title">
        <button className="icon-btn" title="返回对话" onClick={() => actions.setView("chat")}><Icon name="reply" size={16} /></button>
        <Avatar form={forms[m.name]} size="xl" />
        <h2>{m.name} <span className="t3 small">{m.role || (m.is_lead ? "负责人" : "")}</span>{m.status === "working" && <WorkDot />}</h2>
        <span className="chip"><EngineMark id={m.engine} size={13} />{ENGINES.find((e) => e[0] === m.engine)?.[1]}{m.model ? ` · ${m.model}` : ""}</span>
      </div>
      {m.status === "working" && <div className="member-activity"><Icon name="stage-active" size={14} />{m.activity || "工作中"}</div>}
      <div className="set-group">
        <MemberConfigRows groupId={groupId} m={m} />
        <Row k="会话" d="停止这一轮、重试失败的一轮，或清空上下文重新开始">
          <div className="input-row" style={{ justifyContent: "flex-end" }}>
            {m.status === "working" && <button className="btn btn--sm" onClick={() => act("stop")}><Icon name="stop" size={14} />停止</button>}
            {(m.status === "error" || m.status === "stopped") && <button className="btn btn--sm" onClick={() => act("retry")}><Icon name="retry" size={14} />重试</button>}
            <button className="btn btn--sm" onClick={() => act("reset")}><Icon name="retry" size={14} />新会话</button>
            {!m.is_lead && <button className="btn btn--sm btn--danger" onClick={async () => { if (confirm(`让 ${m.name} 离开？`)) { await api.dismiss(groupId, m.name); actions.setView("chat"); } }}>移出</button>}
          </div>
        </Row>
      </div>
      <div className="set-group">
        <div className="set-group-title"><span className="label">最近运行</span></div>
        {runs.map((r) => (
          <div key={r.id} className="run-row" onClick={async () => setLog(log?.id === r.id ? null : { id: r.id, text: await api.runLog(r.id) })}>
            <Icon name={r.status === "running" ? "stage-active" : r.status === "ok" ? "stage-done" : "stage-blocked"} size={14} />
            <span>{hhmm(r.started_at)}</span><span className="t3 grow">{r.error ?? (r.status === "ok" ? "完成" : r.status === "running" ? "进行中" : r.status)}</span>
            <Icon name={log?.id === r.id ? "chevron-down" : "chevron-right"} size={14} />
          </div>
        ))}
        {!runs.length && <div className="panel-quiet">还没有运行记录</div>}
        {log && <pre className="log">{log.text}</pre>}
      </div>
    </div></div>
  );
}
