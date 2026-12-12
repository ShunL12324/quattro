// A member's engine · model · effort · instructions as setting rows.
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { type Engine, errorText, type Member } from "../../lib/api";
import { actions, useStore } from "../../lib/store";
import { Field } from "../../ui/Field";
import { EffortPicker, EnginePicker, ModelPicker } from "./setup";
/** A setting (design/css/pages.css .row-setting): its name and help on the left, the control on the
 *  right; `wide` puts the control below, full width (a text area). */
export function SettingRow({
  k,
  d,
  children,
  wide = false,
}: {
  k: string;
  d?: string;
  children: ReactNode;
  wide?: boolean;
}) {
  return (
    <div className={`row-setting ${wide ? "wide" : ""}`}>
      <div className="row-text">
        {k}
        {d && <small>{d}</small>}
      </div>
      <div className="row-value">{children}</div>
    </div>
  );
}

/** Engine · model · effort · instructions for one member (saved as you change them). */
export function MemberConfigRows({ groupId, m }: { groupId: number; m: Member }) {
  const { t } = useTranslation("members");
  const api = useStore((s) => s.api)!;
  const save = (cfg: Parameters<typeof api.configure>[2]) =>
    api.configure(groupId, m.name, cfg).then(
      () => true,
      (e) => {
        actions.fail(errorText(e));
        return false;
      },
    );
  return (
    <>
      <SettingRow k={t("config.engine")} d={t("config.engineHelp")}>
        <EnginePicker value={m.engine} onChange={(e: Engine) => void save({ engine: e, model: "", effort: "" })} />
      </SettingRow>
      <SettingRow k={t("config.model")} d={t("config.modelHelp")}>
        <ModelPicker
          engine={m.engine}
          value={m.model}
          onChange={(model) => void save({ model: model ?? "", effort: "" })}
        />
      </SettingRow>
      <SettingRow k={t("config.effort")} d={t("config.effortHelp")}>
        <EffortPicker
          engine={m.engine}
          model={m.model}
          value={m.effort}
          onChange={(effort) => void save({ effort: effort ?? "" })}
        />
      </SettingRow>
      <SettingRow k={t("config.instructions")} d={t("config.instructionsHelp")} wide>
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
