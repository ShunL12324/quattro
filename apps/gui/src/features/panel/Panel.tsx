// The side panel: the open thread's tasks, and under them the way to the files it changed. What else belongs to the
// project opens in windows (app/PlaceWindows.tsx).
import { type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { actions } from "../../lib/store";
import { QuietLine } from "../../ui/QuietLine";
import { useThreadFiles } from "../changes/useThreadFiles";
import { TasksTab } from "./TasksTab";

/** `tasks`: the open thread's as a list (App keeps those of the last threads). */
export function Panel({ project, active, tasks }: { project: number; active: number; tasks: ReactNode }) {
  const { t } = useTranslation("panel");
  const files = useThreadFiles(project, active);
  return (
    <aside className="panel" data-tauri-drag-region>
      <div className="panel-view" data-view="tasks">
        <TasksTab project={project} active={active} list={tasks} />
      </div>
      {files !== undefined && (
        <QuietLine count={files} onClick={actions.showChanges}>
          {t("tabs.changes")}
        </QuietLine>
      )}
    </aside>
  );
}
