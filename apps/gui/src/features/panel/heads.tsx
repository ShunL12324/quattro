// The headings in the side panel: the switch for its views, the members, and the tasks.
import { type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { actions, PANEL_VIEWS, useStore } from "../../lib/store";
import { QuietLine } from "../../ui/QuietLine";
import { tip } from "../../ui/tooltip";

const ICONS = { members: "people", tasks: "tasks", project: "folder" } as const;

/** A button for each view, on or off by itself. They share their row with the window's own buttons. */
export function ViewSwitch() {
  const { t } = useTranslation("panel");
  const views = useStore((s) => s.panelViews);
  return (
    <div className="view-switch" data-tauri-drag-region="deep">
      <div className="view-switch-buttons" role="group" aria-label={t("views.label")}>
        {PANEL_VIEWS.map((v) => (
          <button
            key={v}
            type="button"
            className="tool"
            data-panel-view={v}
            aria-pressed={views[v]}
            aria-label={t(`views.${v}`)}
            {...tip(t(`views.${v}`))}
            onClick={() => actions.toggleView(v)}
          >
            <Icon name={ICONS[v]} size={16} />
          </button>
        ))}
      </div>
    </div>
  );
}

/** `counts`: spans, those with a `data-tone` in colour. */
export function MembersHead({ counts, onAdd }: { counts: ReactNode; onAdd: () => void }) {
  const { t } = useTranslation(["panel", "members"]);
  return (
    <div className="view-head">
      <h3>{t("views.members")}</h3>
      <div className="team-counts">{counts}</div>
      <button
        type="button"
        className="tool mini"
        {...tip(t("members:list.add"))}
        aria-label={t("members:list.add")}
        onClick={onAdd}
      >
        <Icon name="invite" size={16} />
      </button>
    </div>
  );
}

/** `onNew` is missing where no task can be given (a closed thread). With `onToggle` it is a line that unfolds the
 *  tasks (`open`), under a thread's map. */
export function TasksHead({
  count,
  open,
  onToggle,
  onNew,
}: {
  count: number;
  open?: boolean;
  onToggle?: () => void;
  onNew?: () => void;
}) {
  const { t } = useTranslation(["panel", "tasks"]);
  return (
    <div className="view-head">
      {onToggle ? (
        <h3 className="tasks-line">
          <QuietLine open={open} count={count || undefined} onClick={onToggle}>
            {t("tabs.tasks")}
          </QuietLine>
        </h3>
      ) : (
        <>
          <h3>{t("tabs.tasks")}</h3>
          {count > 0 && <span className="tasks-total">{count}</span>}
        </>
      )}
      {onNew && (
        <button type="button" className="btn ghost mini" onClick={onNew}>
          <Icon name="plus" size={14} />
          {t("tasks:newTask")}
        </button>
      )}
    </div>
  );
}
