// Engine · model · reasoning effort, as one reusable picker. Models and efforts come from
// each engine's own CLI via the daemon (GET /api/engines/{engine}/models). The app keeps the
// last lists in localStorage, fetches all engines at launch and refreshes them quietly, so a
// picker never waits once the app has seen the engine.
import { useEffect, useSyncExternalStore } from "react";
import { ENGINES, type Api, type Engine, type ModelInfo } from "./api";
import { EngineMark, Icon } from "./design";
import { useStore } from "./store";
import { EFFORT_CN, Seg, Select } from "./ui";

type ModelState = { models: ModelInfo[]; loading: boolean; error: string };
const REFRESH_MS = 30 * 60 * 1000;
const cacheKey = (engine: Engine) => `quattro.models.${engine}`;

function modelList(engine: Engine) {
  const cached: ModelInfo[] = (() => { try { return JSON.parse(localStorage.getItem(cacheKey(engine)) ?? "[]"); } catch { return []; } })();
  let state: ModelState = { models: cached, loading: !cached.length, error: "" };
  let latest: Promise<ModelInfo[]> | undefined;
  const listeners = new Set<() => void>();
  const publish = (next: ModelState) => {
    state = next;
    listeners.forEach((listener) => listener());
  };
  return {
    snapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    load(fetchModels: () => Promise<ModelInfo[]>, refresh = false) {
      if (latest && !refresh) return;
      const request = latest = fetchModels();
      // with a cached list the refresh is silent; only an empty picker shows "loading"
      if (!state.models.length) publish({ ...state, loading: true, error: "" });
      request.then(
        (models) => {
          if (request !== latest) return;
          localStorage.setItem(cacheKey(engine), JSON.stringify(models));
          publish({ models, loading: false, error: "" });
        },
        (e) => {
          if (request !== latest) return;
          latest = undefined;
          publish({ models: state.models, loading: false, error: state.models.length ? "" : String(e.message) });
        },
      );
    },
  };
}
const lists = { claude: modelList("claude"), codex: modelList("codex"), agy: modelList("agy") };

/** Fetches every engine's models now and every REFRESH_MS; returns the stop function. */
export function prefetchModels(api: Api) {
  const all = (refresh: boolean) => ENGINES.forEach(([e]) => lists[e].load(() => api.models(e), refresh));
  all(true);
  const timer = window.setInterval(() => all(true), REFRESH_MS);
  return () => clearInterval(timer);
}

export function useModels(engine: Engine) {
  const api = useStore((s) => s.api)!;
  const list = lists[engine];
  const state = useSyncExternalStore(list.subscribe, list.snapshot);
  useEffect(() => { list.load(() => api.models(engine)); }, [api, engine, list]);
  return { ...state, refresh: () => list.load(() => api.models(engine, true), true) };
}

export interface Setup {
  engine: Engine;
  /** `null` = the engine's default model. */
  model: string | null;
  /** `null` = the model's default effort. */
  effort: string | null;
}

export const effortLabel = (e: string) => EFFORT_CN[e] ?? e;

/** Field label with a leading icon (dialogs and forms). */
export function Label({ icon, children }: { icon: string; children: React.ReactNode }) {
  return <span className="lbl lbl--icon"><Icon name={icon} size={14} />{children}</span>;
}

export function EnginePicker({ value, onChange }: { value: Engine; onChange: (e: Engine) => void }) {
  return <Seg fill value={value} onChange={onChange} options={ENGINES.map(([id, n]) => ({ value: id, label: <><EngineMark id={id} color={id === value} />{n}</> }))} />;
}

export function ModelPicker({ engine, value, onChange }: { engine: Engine; value: string | null; onChange: (m: string | null) => void }) {
  const { models, loading, error, refresh } = useModels(engine);
  const def = models.find((m) => m.default);
  const name = ENGINES.find((e) => e[0] === engine)?.[1];
  return (
    <Select
      value={value ?? def?.id ?? null}
      placeholder={loading ? "正在读取模型列表…" : error ? "读取失败，点开重试" : "未选择"}
      onChange={(id) => onChange(id === def?.id ? null : id)}
      items={models.map((m) => ({ id: m.id, label: m.id, desc: [m.label !== m.id ? m.label : "", m.description ?? ""].filter(Boolean).join(" · ") || undefined, tag: m.default ? "默认" : undefined }))}
      empty={loading ? <div className="select-busy"><Icon name="stage-active" size={14} />正在读取模型列表…</div> : <div className="panel-quiet">{error ? "未能读取模型列表" : "没有可用模型"}</div>}
      foot={<><span className="model-src"><EngineMark id={engine} size={12} />{error ? <span className="t-danger" title={error}>{error}</span> : <>来自 {name}</>}</span><span className="grow" />
        <button type="button" className="icon-btn icon-btn--sm" title="重新读取" onMouseDown={(e) => e.preventDefault()} onClick={refresh}><Icon name="retry" size={14} /></button></>} />
  );
}

export function EffortPicker({ engine, model, value, onChange }: { engine: Engine; model: string | null; value: string | null; onChange: (e: string | null) => void }) {
  const { models } = useModels(engine);
  const m = models.find((x) => x.id === model) ?? models.find((x) => x.default);
  const efforts = m?.efforts ?? [];
  if (!efforts.length) return <span className="t4 small">{m ? "这个模型没有推理强度选项" : "—"}</span>;
  // null = the model's default; the default level carries a corner badge and picking it stores null
  const def = m?.default_effort && efforts.includes(m.default_effort) ? m.default_effort : null;
  const current = value && efforts.includes(value) ? value : (def ?? "default");
  const options = efforts.map((e) => ({ value: e, label: <>{effortLabel(e)}{e === def && <span className="corner-tag">默认</span>}</> }));
  return (
    <Seg fill value={current} onChange={(e: string) => onChange(e === def ? null : e)}
      options={def ? options : [{ value: "default", label: <>默认</> }, ...options]} />
  );
}

/** The three pickers stacked as form fields (dialogs). */
export function SetupFields({ value, onChange }: { value: Setup; onChange: (s: Setup) => void }) {
  return (
    <>
      <div className="field"><Label icon="terminal">引擎</Label>
        <EnginePicker value={value.engine} onChange={(engine) => onChange({ engine, model: null, effort: null })} /></div>
      <div className="field"><Label icon="dial">模型</Label>
        <ModelPicker engine={value.engine} value={value.model} onChange={(model) => onChange({ ...value, model, effort: null })} /></div>
      <div className="field"><Label icon="stages">推理强度</Label>
        <EffortPicker engine={value.engine} model={value.model} value={value.effort} onChange={(effort) => onChange({ ...value, effort })} /></div>
    </>
  );
}
