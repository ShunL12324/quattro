// A member's engine · model · effort · instructions as setting rows.
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";

import { type Engine, errorText, type Member } from "../../lib/api";
import { actions, useStore } from "../../lib/store";
import { Field } from "../../ui/Field";
import { Help } from "../../ui/Form";
import { FigurePicker } from "./FigurePicker";
import { nameProblem } from "./names";
import { EffortPicker, EnginePicker, ModelPicker } from "./setup";
/** A setting (design/js/pages/detail.js row()): its name, with a short note under it when one is
 *  needed, on the left; the control on the right. */
export function SettingRow({
  k,
  d,
  stack = false,
  children,
}: {
  k: ReactNode;
  d?: string;
  stack?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={`row-setting ${stack ? "row-setting--stack" : "spread"}`}>
      <div className="fill">
        {k}
        {d && (
          <>
            <br />
            <small>{d}</small>
          </>
        )}
      </div>
      {children}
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
  const { t } = useTranslation("members");
  const api = useStore((s) => s.api)!;
  const [nameError, setNameError] = useState<string | null>(null);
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
  return (
    <>
      {/* (an older daemon knows neither; the lead keeps its name: everyone's rules say @lead) */}
      {m.title !== undefined && !m.is_lead && (
        <SettingRow k={withHelp(t("recruit.name"), t("config.nameHelp"))} d={nameError ?? undefined}>
          <Field
            value={m.name}
            validate={(v) => nameProblem(v.trim().toLowerCase())}
            onError={setNameError}
            onSave={(v) => save({ name: v.trim().toLowerCase() })}
          />
        </SettingRow>
      )}
      {m.title !== undefined && (
        <SettingRow k={withHelp(t("recruit.jobTitle"), t("recruit.jobTitleHelp"))}>
          <Field value={m.title} placeholder={t("recruit.jobTitlePlaceholder")} onSave={(v) => save({ title: v })} />
        </SettingRow>
      )}
      <SettingRow k={t("recruit.role")} stack>
        <Field value={m.role} placeholder={t("recruit.rolePlaceholder")} onSave={(v) => save({ role: v })} />
      </SettingRow>
      {m.figure !== undefined && (
        <SettingRow k={t("figure.label")} stack>
          <FigurePicker groupId={groupId} value={m.figure} except={m.name} onChange={(f) => void saveFigure(f)} />
        </SettingRow>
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
      <SettingRow k={withHelp(t("config.instructions"), t("config.instructionsHelp"))} stack>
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
