import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { actions, useStore } from "../../lib/store";
import { tip } from "../../ui/tooltip";

/** The office's row above main, in the list of threads. */
export function OfficeRow({ project, onPick }: { project: number; onPick?: () => void }) {
  const { t } = useTranslation("app");
  const here = useStore((s) => s.view === "office");
  const working = useStore(
    (s) =>
      new Set(
        s.groups
          .filter((g) => (g.id === project || g.project === project) && !g.closed_at)
          .flatMap((g) => g.at_work ?? []),
      ).size,
  );
  return (
    <button
      type="button"
      className={`nav-row group-row office-row${here ? " selected" : ""}`}
      aria-current={here ? "page" : undefined}
      onPointerEnter={() => void actions.loadOffice(project)}
      onClick={() => {
        onPick?.();
        actions.openOffice();
      }}
    >
      <Icon name="grid" size={16} />
      <span className="clip fill">{t("office.title")}</span>
      {working > 0 && (
        <span className="office-count" {...tip(t("office.working", { count: working }))}>
          {working}
        </span>
      )}
    </button>
  );
}
