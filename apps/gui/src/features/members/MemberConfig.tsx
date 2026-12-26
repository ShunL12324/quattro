// A member's engine · model · effort · instructions as setting rows.
import { type ReactNode, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, Icon } from "../../design";
import { type Engine, errorText, type Member } from "../../lib/api";
import { actions, EMPTY, useStore } from "../../lib/store";
import { Field } from "../../ui/Field";
import { Help } from "../../ui/Form";
import { Unfold } from "../../ui/Unfold";
import { FigurePicker } from "./FigurePicker";
import { nameProblem } from "./names";
import { EffortPicker, EnginePicker, ModelPicker } from "./setup";

/** A member setting: label over its field (default), or inline label | action when `inline` is set. */
export function SettingRow({
  k,
  d,
  error,
  inline = false,
  children,
}: {
  k: ReactNode;
  d?: string;
  error?: string | null;
  inline?: boolean;
  children: ReactNode;
}) {
  if (inline) {
    return (
      <div className="row-setting row-setting--inline spread">
        <div className="row-setting-label fill">
          <span className="row-setting-k">{k}</span>
          {d && <small className="row-setting-d">{d}</small>}
        </div>
        {children}
      </div>
    );
  }
  return (
    <div className="row-setting row-setting--stack">
      <div className="row-setting-k">{k}</div>
      {children}
      {error ? (
        <small className="row-setting-error" role="alert">
          {error}
        </small>
      ) : (
        d && <small className="row-setting-d">{d}</small>
      )}
    </div>
  );
}

/** A row's name with its "?" explanation. */
const withHelp = (name: string, text: string) => (
  <span className="line">
    {name}
    <Help label={name} text={text} />
  </span>
);

/** Engine · model · effort · instructions for one member (saved as you change them). */
export function MemberConfigRows({ groupId, m }: { groupId: number; m: Member }) {
  const { t } = useTranslation(["members", "common"]);
  const api = useStore((s) => s.api)!;
  const members = useStore((s) => s.members[groupId] ?? EMPTY) as Member[];
  const takenNames = useMemo(
    () => new Set(members.filter((x) => x.name !== m.name).map((x) => x.name.toLowerCase())),
    [members, m.name],
  );
  const [nameError, setNameError] = useState<string | null>(null);
  const [choosingFigure, setChoosingFigure] = useState(false);
  const save = (cfg: Parameters<typeof api.configure>[2]) =>
    api.configure(groupId, m.name, cfg).then(
      () => true,
      (e) => {
        actions.fail(errorText(e));
        return false;
      },
    );
  const saveFigure = (figure: string) =>
    api.configure(groupId, m.name, { figure }).then(
      // (0.1.82 keeps figures, but takes no other one: a paired computer can still have it)
      (now) => now.figure !== figure && actions.fail(t("figure.old")),
      (e) => actions.fail(errorText(e)),
    );
  const canRename = m.title !== undefined && !m.is_lead;
  return (
    <>
      {/* (an older daemon knows neither; the lead keeps its name: everyone's rules say @lead) */}
      {canRename ? (
        <div className="profile-pair">
          <SettingRow k={withHelp(t("recruit.name"), t("config.nameHelp"))} error={nameError}>
            <Field
              value={m.name}
              validate={(v) => nameProblem(v.trim().toLowerCase(), takenNames)}
              onError={setNameError}
              onSave={(v) => save({ name: v.trim().toLowerCase() })}
            />
          </SettingRow>
          <SettingRow k={withHelp(t("recruit.jobTitle"), t("recruit.jobTitleHelp"))}>
            <Field value={m.title!} placeholder={t("recruit.jobTitlePlaceholder")} onSave={(v) => save({ title: v })} />
          </SettingRow>
        </div>
      ) : (
        m.title !== undefined && (
          <SettingRow k={withHelp(t("recruit.jobTitle"), t("recruit.jobTitleHelp"))}>
            <Field value={m.title} placeholder={t("recruit.jobTitlePlaceholder")} onSave={(v) => save({ title: v })} />
          </SettingRow>
        )
      )}
      <SettingRow k={t("recruit.role")}>
        <Field value={m.role} placeholder={t("recruit.rolePlaceholder")} onSave={(v) => save({ role: v })} />
      </SettingRow>
      {m.figure !== undefined && (
        <div className="row-setting row-setting--figure">
          <div className="spread">
            <span className="row-setting-k">{t("figure.label")}</span>
            <button
              type="button"
              className="btn mini ghost profile-figure-toggle"
              aria-expanded={choosingFigure}
              onClick={() => setChoosingFigure((v) => !v)}
            >
              <Avatar form={m.figure} seed={m.name} size="sm" />
              <span>{choosingFigure ? t("common:action.collapse") : t("figure.choose")}</span>
              <Icon name="chevron-down" size={14} />
            </button>
          </div>
          <Unfold open={choosingFigure}>
            <div className="profile-figure-body">
              <FigurePicker groupId={groupId} value={m.figure} except={m.name} onChange={(f) => void saveFigure(f)} />
            </div>
          </Unfold>
        </div>
      )}
      <SettingRow k={t("config.engine")} d={t("config.engineHelp")}>
        <EnginePicker value={m.engine} onChange={(e: Engine) => void save({ engine: e, model: "", effort: "" })} />
      </SettingRow>
      <SettingRow k={t("config.model")}>
        <ModelPicker
          engine={m.engine}
          value={m.model}
          onChange={(model) => void save({ model: model ?? "", effort: "" })}
        />
      </SettingRow>
      <SettingRow k={withHelp(t("config.effort"), t("config.effortHelp"))}>
        <EffortPicker
          engine={m.engine}
          model={m.model}
          value={m.effort}
          onChange={(effort) => void save({ effort: effort ?? "" })}
        />
      </SettingRow>
      <SettingRow k={withHelp(t("config.instructions"), t("config.instructionsHelp"))}>
        <Field
          area
          value={m.instructions}
          placeholder={t("config.instructionsPlaceholder")}
          onSave={(v) => save({ instructions: v })}
        />
      </SettingRow>
    </>
  );
}
