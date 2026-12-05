// Engine · model · reasoning effort pickers (lists come from ./models).

import { EngineMark, Icon } from "../../design";
import { type Engine, ENGINES } from "../../lib/api";
import { Label } from "../../ui/Label";
import { Seg } from "../../ui/Seg";
import { Select } from "../../ui/Select";
import { effortLabel, useEngineStatus, useModels } from "./models";
export interface Setup {
  engine: Engine;
  /** `null` = the engine's default model. */
  model: string | null;
  /** `null` = the model's default effort. */
  effort: string | null;
}

export function EnginePicker({ value, onChange }: { value: Engine; onChange: (e: Engine) => void }) {
  const status = useEngineStatus();
  const note = (id: Engine) => {
    const s = status.find((x) => x.id === id);
    return s && !s.available && s.error ? (s.missing ? "未安装" : "不可用") : null;
  };
  // engines this machine cannot run: dimmed in the control and named once below it (labels stay short)
  const off = ENGINES.filter(([id]) => note(id)).map(([id, n]) => `${n} ${note(id)}`);
  return (
    <div className="engine-pick">
      <Seg
        fill
        value={value}
        onChange={onChange}
        options={ENGINES.map(([id, n]) => ({
          value: id,
          label: (
            <span className={note(id) ? "engine-opt engine-off" : "engine-opt"}>
              <EngineMark id={id} color={id === value} />
              {n}
            </span>
          ),
        }))}
      />
      {off.length > 0 && (
        // why (the daemon's first line of the probe error, on hover) and what to do
        <span
          className="engine-note"
          title={
            status
              .filter((s) => !s.available && s.error)
              .map((s) => `${ENGINES.find(([id]) => id === s.id)?.[1]}：${s.error!.split("\n")[0]}`)
              .join("\n") || undefined
          }
        >
          {off.join(" · ")} —— 装好并登录对应的命令行工具后会自动出现
        </span>
      )}
    </div>
  );
}

export function ModelPicker({
  engine,
  value,
  onChange,
}: {
  engine: Engine;
  value: string | null;
  onChange: (m: string | null) => void;
}) {
  const { models, loading, error, refresh } = useModels(engine);
  const def = models.find((m) => m.default);
  const name = ENGINES.find((e) => e[0] === engine)?.[1];
  return (
    <Select
      value={value ?? def?.id ?? null}
      placeholder={loading ? "正在读取模型列表…" : error ? "读取失败，点开重试" : "未选择"}
      onChange={(id) => onChange(id === def?.id ? null : id)}
      items={models.map((m) => ({
        id: m.id,
        label: m.id,
        desc: [m.label !== m.id ? m.label : "", m.description ?? ""].filter(Boolean).join(" · ") || undefined,
        tag: m.default ? "默认" : undefined,
      }))}
      empty={
        loading ? (
          <div className="select-busy">
            <Icon name="stage-active" size={14} />
            正在读取模型列表…
          </div>
        ) : (
          <div className="panel-quiet">{error ? "未能读取模型列表" : "没有可用模型"}</div>
        )
      }
      foot={
        <>
          <span className="model-src">
            <EngineMark id={engine} size={12} />
            {error ? (
              <span className="t-danger" title={error}>
                {error}
              </span>
            ) : (
              <>来自 {name}</>
            )}
          </span>
          <span className="grow" />
          <button
            type="button"
            className="icon-btn icon-btn--sm"
            title="重新读取"
            onMouseDown={(e) => e.preventDefault()}
            onClick={refresh}
          >
            <Icon name="retry" size={14} />
          </button>
        </>
      }
    />
  );
}

export function EffortPicker({
  engine,
  model,
  value,
  onChange,
}: {
  engine: Engine;
  model: string | null;
  value: string | null;
  onChange: (e: string | null) => void;
}) {
  const { models } = useModels(engine);
  const m = models.find((x) => x.id === model) ?? models.find((x) => x.default);
  const efforts = m?.efforts ?? [];
  if (!efforts.length) return <span className="t4 small">{m ? "这个模型没有推理强度选项" : "—"}</span>;
  // null = the model's default; the default level carries a corner badge and picking it stores null
  const def = m?.default_effort && efforts.includes(m.default_effort) ? m.default_effort : null;
  const current = value && efforts.includes(value) ? value : (def ?? "default");
  const options = efforts.map((e) => ({
    value: e,
    label: (
      <>
        {effortLabel(e)}
        {e === def && <span className="corner-tag">默认</span>}
      </>
    ),
  }));
  return (
    <Seg
      fill
      value={current}
      onChange={(e: string) => onChange(e === def ? null : e)}
      options={def ? options : [{ value: "default", label: <>默认</> }, ...options]}
    />
  );
}

/** The three pickers stacked as form fields (dialogs). */
export function SetupFields({ value, onChange }: { value: Setup; onChange: (s: Setup) => void }) {
  return (
    <>
      <div className="field">
        <Label icon="terminal">引擎</Label>
        <EnginePicker value={value.engine} onChange={(engine) => onChange({ engine, model: null, effort: null })} />
      </div>
      <div className="field">
        <Label icon="dial">模型</Label>
        <ModelPicker
          engine={value.engine}
          value={value.model}
          onChange={(model) => onChange({ ...value, model, effort: null })}
        />
      </div>
      <div className="field">
        <Label icon="lamp">推理强度</Label>
        <EffortPicker
          engine={value.engine}
          model={value.model}
          value={value.effort}
          onChange={(effort) => onChange({ ...value, effort })}
        />
        <span className="help">越高越仔细，也越慢；不确定就用默认</span>
      </div>
    </>
  );
}
