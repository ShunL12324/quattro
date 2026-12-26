// The headings in the side panel's upper half: the office (or, in its place, the list of members), and the tasks.
import { type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { type Member } from "../../lib/api";
import { Seg } from "../../ui/Seg";
import { tip } from "../../ui/tooltip";

export type TeamView = "office" | "list";
const VIEWS = [
  ["office", "grid"],
  ["list", "list"],
] as const;

/** The title shares its row with the window's own buttons; what is counted and the switch have the line under it.
 *  `counts`: spans, those with a `data-tone` in colour. */
export function TeamHead({
  view,
  onView,
  folded,
  onFold,
  onAdd,
  people,
  counts,
}: {
  view: TeamView;
  onView: (view: TeamView) => void;
  folded: boolean;
  onFold: () => void;
  onAdd: () => void;
  people: Member[];
  counts?: ReactNode;
}) {
  const { t } = useTranslation(["panel", "members"]);
  return (
    <div className="team-head">
      <div className="section-title" data-tauri-drag-region="deep">
        <div className="section-caption">
          <button
            type="button"
            className="team-fold"
            aria-expanded={!folded}
            {...tip(t("members:list.fold"))}
            onClick={onFold}
          >
            <h3>{t(`team.${view}`)}</h3>
            {view === "list" && <span className="team-count">{people.length}</span>}
            <Icon name="chevron-down" size={14} />
          </button>
        </div>
        {view === "list" && (
          <button
            type="button"
            className="tool mini"
            {...tip(t("members:list.add"))}
            aria-label={t("members:list.add")}
            onClick={onAdd}
          >
            <Icon name="invite" size={16} />
          </button>
        )}
      </div>
      <div className="team-line">
        <div className="team-counts">{counts}</div>
        {!folded && (
          <Seg
            small
            label={t("team.view")}
            value={view}
            onChange={onView}
            options={VIEWS.map(([value, icon]) => ({
              value,
              label: (
                <span className="team-view" role="img" aria-label={t(`team.${value}`)} {...tip(t(`team.${value}`))}>
                  <Icon name={icon} size={14} />
                </span>
              ),
            }))}
          />
        )}
      </div>
    </div>
  );
}

/** `onNew` is missing where no task can be given (a closed thread). */
export function TasksHead({ onNew }: { onNew?: () => void }) {
  const { t } = useTranslation(["panel", "tasks"]);
  return (
    <div className="tasks-head">
      <h3>{t("tabs.tasks")}</h3>
      {onNew && (
        <button type="button" className="btn ghost mini" onClick={onNew}>
          <Icon name="plus" size={14} />
          {t("tasks:newTask")}
        </button>
      )}
    </div>
  );
}
