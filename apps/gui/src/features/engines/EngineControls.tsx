// What can be set for an engine, at the end of its row in Settings → 引擎: everything behind one "…".
// A button stands beside it only for what is open below (it closes it), or for the launch command of
// an engine that does not start.
import { useRef } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { Actions } from "../../ui/Actions";

export type EngineEditor = "launch" | "usage";

const ICON = { launch: "terminal", usage: "activity" } as const;

export function EngineControls({
  name,
  broken,
  usage,
  open,
  onOpen,
}: {
  name: string;
  /** the engine is missing or does not work */
  broken: boolean;
  /** whether a usage script can be set */
  usage: boolean;
  open: EngineEditor | null;
  onOpen: (editor: EngineEditor | null) => void;
}) {
  const { t } = useTranslation("settings");
  const more = useRef<HTMLButtonElement>(null);
  const shown = open ?? (broken ? "launch" : null);
  const expanded = shown !== null && open === shown;
  const rest = (["launch", "usage"] as const).filter((id) => id !== shown && (id !== "usage" || usage));
  return (
    <div className="engine-controls">
      {shown && (
        <button
          type="button"
          className="btn mini engine-launch-toggle"
          aria-expanded={expanded}
          aria-label={expanded ? t("engines.hideEditorLabel", { editor: t(`${shown}.title`) }) : undefined}
          onClick={() => {
            // (the button goes with what it closes: the focus stays in the row)
            if (open && !(broken && shown === "launch")) more.current?.focus({ preventScroll: true });
            onOpen(open ? null : shown);
          }}
        >
          <Icon name={ICON[shown]} size="inline" />
          {expanded ? t("engines.hideEditor") : t(`${shown}.edit`)}
        </button>
      )}
      {rest.length > 0 && (
        <Actions
          compact
          label={t("engines.more", { name })}
          triggerRef={more}
          items={rest.map((id) => ({ id, label: t(`${id}.edit`), icon: ICON[id], onSelect: () => onOpen(id) }))}
        />
      )}
    </div>
  );
}
