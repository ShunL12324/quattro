// Engine · model · reasoning effort pickers (lists come from ./models).
import { useTranslation } from "react-i18next";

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
  const { t } = useTranslation("members");
  const status = useEngineStatus();
  const note = (id: Engine) => {
    const s = status.find((x) => x.id === id);
    return s && !s.available && s.error ? (s.missing ? t("setup.notInstalled") : t("setup.unavailable")) : null;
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
              .map((s) =>
                t("setup.engineError", {
                  engine: ENGINES.find(([id]) => id === s.id)?.[1] ?? s.id,
                  error: s.error!.split("\n")[0],
                }),
              )
              .join("\n") || undefined
          }
        >
          {t("setup.engineNote", { engines: off.join(" · ") })}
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
  const { t } = useTranslation(["members", "common"]);
  const { models, loading, error, refresh } = useModels(engine);
  const def = models.find((m) => m.default);
  const name = ENGINES.find((e) => e[0] === engine)?.[1];
  return (
    <Select
      value={value ?? def?.id ?? null}
      placeholder={loading ? t("setup.modelsLoading") : error ? t("setup.modelsRetry") : t("common:select.none")}
      onChange={(id) => onChange(id === def?.id ? null : id)}
      items={models.map((m) => ({
        id: m.id,
        label: m.id,
        desc: [m.label !== m.id ? m.label : "", m.description ?? ""].filter(Boolean).join(" · ") || undefined,
        tag: m.default ? t("setup.default") : undefined,
      }))}
      empty={
        loading ? (
          <div className="select-busy">
            <Icon name="stage-active" size={14} />
            {t("setup.modelsLoading")}
          </div>
        ) : (
          <div className="panel-quiet">{error ? t("setup.modelsFailed") : t("setup.noModels")}</div>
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
              <>{t("setup.modelsFrom", { engine: name ?? engine })}</>
            )}
          </span>
          <span className="grow" />
          <button
            type="button"
            className="icon-btn icon-btn--sm"
            title={t("setup.reload")}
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
  const { t } = useTranslation("members");
  const { models } = useModels(engine);
  const m = models.find((x) => x.id === model) ?? models.find((x) => x.default);
  const efforts = m?.efforts ?? [];
  if (!efforts.length) return <span className="t4 small">{m ? t("setup.noEffort") : "—"}</span>;
  // null = the model's default; the default level carries a corner badge and picking it stores null
  const def = m?.default_effort && efforts.includes(m.default_effort) ? m.default_effort : null;
  const current = value && efforts.includes(value) ? value : (def ?? "default");
  // with many levels the default is marked by a dot (its name in the tooltip), so it cannot cover a neighbour
  const count = efforts.length + (def ? 0 : 1);
  const options = efforts.map((e) => ({
    value: e,
    label: (
      <span className="effort-opt" title={e === def ? t("setup.default") : undefined}>
        {effortLabel(e)}
        {e === def &&
          (count >= 4 ? <span className="corner-dot" /> : <span className="corner-tag">{t("setup.default")}</span>)}
      </span>
    ),
  }));
  return (
    <div className={`effort-pick ${count >= 5 ? "effort-pick--dense" : ""}`}>
      <Seg
        fill
        value={current}
        onChange={(e: string) => onChange(e === def ? null : e)}
        options={def ? options : [{ value: "default", label: <>{t("setup.default")}</> }, ...options]}
      />
    </div>
  );
}

/** The three pickers stacked as form fields (dialogs). */
export function SetupFields({ value, onChange }: { value: Setup; onChange: (s: Setup) => void }) {
  const { t } = useTranslation("members");
  return (
    <>
      <div className="field">
        <Label icon="terminal">{t("config.engine")}</Label>
        <EnginePicker value={value.engine} onChange={(engine) => onChange({ engine, model: null, effort: null })} />
      </div>
      <div className="field">
        <Label icon="dial">{t("config.model")}</Label>
        <ModelPicker
          engine={value.engine}
          value={value.model}
          onChange={(model) => onChange({ ...value, model, effort: null })}
        />
      </div>
      <div className="field">
        <Label icon="lamp">{t("config.effort")}</Label>
        <EffortPicker
          engine={value.engine}
          model={value.model}
          value={value.effort}
          onChange={(effort) => onChange({ ...value, effort })}
        />
        <span className="help">{t("setup.effortFieldHelp")}</span>
      </div>
    </>
  );
}
