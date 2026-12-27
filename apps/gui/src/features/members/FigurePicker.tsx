// Who the app draws for a member: all the figures as heads, one of them picked. The member's page and
// the add dialog use it alike; it takes the width it is given.
import { useId } from "react";
import { useTranslation } from "react-i18next";

import { FIGURES, headOf } from "../../design/figures";
import { useForms } from "../../design/helpers";
import { type Member } from "../../lib/api";
import { shownName } from "../../lib/format";
import { useStore } from "../../lib/store";
import { tip } from "../../ui/tooltip";

const EMPTY: Member[] = [];

/** `except`: the member it is for, whose own figure is not marked as somebody else's. */
export function FigurePicker({
  groupId,
  value,
  except,
  onChange,
}: {
  groupId: number;
  value: string | undefined;
  except?: string;
  onChange: (figure: string) => void;
}) {
  const { t } = useTranslation("members");
  const radioGroupId = useId();
  const forms = useForms(useStore((s) => s.members[groupId] ?? EMPTY));
  const others = Object.entries(forms).filter(([name]) => name !== except);
  return (
    <div className="figures" role="radiogroup" aria-label={t("figure.label")}>
      {FIGURES.map((f, i) => {
        const who = others.filter(([, form]) => form === f).map(([name]) => shownName(name));
        const taken = who.length > 0 ? t("figure.taken", { names: who.join(", ") }) : "";
        return (
          <label key={f} className={who.length > 0 ? "is-taken" : undefined} {...(taken && tip(taken))}>
            <input
              type="radio"
              name={radioGroupId}
              checked={f === value}
              aria-label={[t("figure.one", { n: i + 1 }), taken].filter(Boolean).join(", ")}
              onChange={() => onChange(f)}
            />
            <img src={headOf(f)} alt="" draggable={false} />
          </label>
        );
      })}
    </div>
  );
}
