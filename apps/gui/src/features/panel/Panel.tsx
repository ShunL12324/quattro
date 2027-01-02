// The side panel: the open thread's tasks, and nothing else. What else belongs to the project opens in windows
// (app/PlaceWindows.tsx).
import { type ReactNode } from "react";

import { TasksTab } from "./TasksTab";

/** `tasks`: the open thread's as a list (App keeps those of the last threads). */
export function Panel({ project, active, tasks }: { project: number; active: number; tasks: ReactNode }) {
  return (
    <aside className="panel" data-tauri-drag-region>
      <div className="panel-view" data-view="tasks">
        <TasksTab project={project} active={active} list={tasks} />
      </div>
    </aside>
  );
}
