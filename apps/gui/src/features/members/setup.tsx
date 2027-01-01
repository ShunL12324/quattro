// Engine · model · reasoning effort (design/js/pages/settings.js setupFields, control-choice): three
// dropdowns. The engine's names are long and carry their state (not installed / unavailable), models
// come from the engine and vary, efforts follow the model; so none of them is a segmented control.
import { useTranslation } from "react-i18next";

import { EngineMark, Icon } from "../../design";
import { type Engine, engineFacts, ENGINES, type Member, type ModelInfo } from "../../lib/api";
import { engineErrorText } from "../../lib/engineError";
import { Field } from "../../ui/Form";
import { Select } from "../../ui/Select";
import { tip } from "../../ui/tooltip";
import { effortLabel, useEngineStatus, useModels } from "./models";
export interface Setup {
  engine: Engine;
  /** `null` = the engine's default model. */
  model: string | null;
  /** `null` = the model's default effort. */
  effort: string | null;
}

export function EnginePicker({ value, onChange }: { value: Engine; onChange: (e: Engine) => void }) {
  const { t } = useTranslation(["members", "settings"]);
  const status = useEngineStatus();
  const stateOf = (id: Engine) => status.find((x) => x.id === id);
  const off = (id: Engine) => {
    const s = stateOf(id);
    return s && !s.available && (s.missing || s.error)
      ? s.missing
        ? t("setup.notInstalled")
        : t("setup.unavailable")
      : null;
  };
  return (
    <Select
      label={t("config.engine")}
      value={value}
      onChange={(id) => onChange(id as Engine)}
      items={ENGINES.map(([id, n]) => {
        const s = stateOf(id);
        const tag = off(id);
        return {
          id,
          label: n,
          icon: <EngineMark id={id} />,
          disabled: tag !== null && id !== value,
          tag: tag ?? undefined,
          desc: s && !s.available && !s.missing && s.error ? engineErrorText(s.error) : undefined,
        };
      })}
    />
  );
}

/** A model's display name: "Opus 5.5" where the engine's description starts with it, else its label
 *  ("Opus") or id. */
const modelName = (m: ModelInfo) => {
  const first = m.description?.split(" · ")[0]?.trim();
  return first && m.label && first.startsWith(m.label) && first.length <= 32 ? first : m.label || m.id;
};

/** Who a member is, in one line: title · engine · model · reasoning effort. What is left to the default says so;
 *  what the model does not have, or nobody knows yet, is left out. */
export function SetupLine({ m }: { m: Member }) {
  const { t } = useTranslation("members");
  const { models } = useModels(m.engine);
  const def = models.find((x) => x.default);
  const chosen = m.model ? models.find((x) => x.id === m.model) : def;
  const byDefault = (value: string) => t("setup.byDefault", { value });
  const model = m.model
    ? chosen
      ? modelName(chosen)
      : m.model
    : chosen
      ? byDefault(modelName(chosen))
      : t("setup.defaultModel");
  const level = (e: string) => t("setup.effortIs", { level: effortLabel(e) });
  let effort: string | null = null;
  if (m.effort && (!chosen || chosen.efforts.includes(m.effort))) effort = level(m.effort);
  else if (chosen?.efforts.length)
    effort =
      chosen.default_effort && chosen.efforts.includes(chosen.default_effort)
        ? byDefault(level(chosen.default_effort))
        : t("setup.defaultEffort");
  const facts = { title: m.title, engine: engineFacts(m.engine).name, model, effort };
  return (
    <p className="profile-facts">
      {Object.entries(facts).map(([what, fact]) => fact && <span key={what}>{fact}</span>)}
    </p>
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
  const name = engineFacts(engine).name;
  const emptyFailed = !loading && !models.length && !!error;
  return (
    <Select
      label={t("config.model")}
      value={value ?? def?.id ?? null}
      placeholder={loading ? t("setup.modelsLoading") : error ? t("setup.modelsRetry") : t("common:select.none")}
      onChange={(id) => onChange(id === def?.id ? null : id)}
      items={models.map((m) => ({
        id: m.id,
        label: modelName(m),
        tag: m.default ? t("setup.default") : undefined,
      }))}
      empty={
        loading ? (
          <div className="select-busy">
            <Icon name="stage-active" size={14} />
            {t("setup.modelsLoading")}
          </div>
        ) : emptyFailed ? (
          <div className="model-fail" role="alert">
            <p>{t("setup.modelsFailed")}</p>
            <small>{error}</small>
            <button type="button" className="btn mini" onMouseDown={(e) => e.preventDefault()} onClick={refresh}>
              <Icon name="retry" size={14} />
              {t("common:action.retry")}
            </button>
          </div>
        ) : (
          <div className="panel-quiet">{t("setup.noModels")}</div>
        )
      }
      foot={
        emptyFailed ? undefined : (
          <>
            <span className="model-src" role="status">
              {error ? (
                <span className="t-danger" {...tip(error, { clipped: true })}>
                  {error}
                </span>
              ) : (
                t("setup.modelsFrom", { engine: name ?? engine })
              )}
            </span>
            <span className="fill" />
            <button
              type="button"
              className="tool mini"
              {...tip(t("setup.reload"))}
              aria-label={t("setup.reload")}
              onMouseDown={(e) => e.preventDefault()}
              onClick={refresh}
            >
              <Icon name="retry" size={14} />
            </button>
          </>
        )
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
  // no choice to make: the model has no effort levels
  if (!efforts.length) return <small>{m ? t("setup.noEffort") : "—"}</small>;
  // null = the model's default; picking the default level stores null
  const def = m?.default_effort && efforts.includes(m.default_effort) ? m.default_effort : null;
  const current = value && efforts.includes(value) ? value : (def ?? "default");
  const items = efforts.map((e) => ({ id: e, label: effortLabel(e), tag: e === def ? t("setup.default") : undefined }));
  return (
    <Select
      label={t("config.effort")}
      value={current}
      onChange={(e) => onChange(e === def || e === "default" ? null : e)}
      items={def ? items : [{ id: "default", label: t("setup.default") }, ...items]}
    />
  );
}

/** The three pickers as form fields (new group, add member). */
export function SetupFields({ value, onChange }: { value: Setup; onChange: (s: Setup) => void }) {
  const { t } = useTranslation("members");
  return (
    <>
      <Field label={t("config.engine")}>
        <EnginePicker value={value.engine} onChange={(engine) => onChange({ engine, model: null, effort: null })} />
      </Field>
      <Field label={t("config.model")}>
        <ModelPicker
          engine={value.engine}
          value={value.model}
          onChange={(model) => onChange({ ...value, model, effort: null })}
        />
      </Field>
      <Field label={t("config.effort")} help={t("setup.effortFieldHelp")}>
        <EffortPicker
          engine={value.engine}
          model={value.model}
          value={value.effort}
          onChange={(effort) => onChange({ ...value, effort })}
        />
      </Field>
    </>
  );
}
