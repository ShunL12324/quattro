// Side panel: one thing at full height, chosen by a tab (PanelTabs.tsx): the open thread's tasks, its members, or one
// of the project's tabs, which are the same in all its threads: a switch of the thread draws nothing there again.
// "Show together" in the tabs' menu puts several under each other, each under its name.
// The tasks and the project's tabs stay rendered (React's Activity hides the others and pauses their effects), so a
// switch only shows what is already there: the same folder, scroll and open detail as when it was left;
// a tab's data is read again in the background when it shows.
import { Activity, memo, type ReactNode, useRef } from "react";
import { useTranslation } from "react-i18next";

import { ChatGroup, PANEL_VIEWS, type PanelView, useStore } from "../../lib/store";
import { MembersTab } from "../members/MembersTab";
import { PanelSplit } from "./PanelSplit";
import { PanelTabs } from "./PanelTabs";
import { usePanelShares } from "./shares";
import { TabPane } from "./TabPane";
import { TasksTab } from "./TasksTab";
import { useProjectTabs } from "./useProjectTabs";

/** `tasks`: the open thread's as a list (App keeps those of the last threads). */
export function Panel({ project, active, tasks }: { project: number; active: number; tasks: ReactNode }) {
  const { t } = useTranslation("panel");
  const panelRef = useRef<HTMLElement>(null);
  const views = useStore((s) => s.panelViews);
  const { tab } = useProjectTabs(project);
  usePanelShares(panelRef, views);
  const on = PANEL_VIEWS.filter((v) => views[v]);
  // over a view that shares the panel: the divider from the one above it, and its name
  const above = (v: PanelView) => {
    const i = on.indexOf(v);
    return i > 0 && <PanelSplit above={on[i - 1]} below={v} tab={tab} />;
  };
  const name = (v: PanelView) =>
    on.length > 1 && <h3 className="panel-view-name">{t(`tabs.${v === "project" ? tab : v}`)}</h3>;
  return (
    <aside ref={panelRef} className="panel" data-tauri-drag-region>
      <PanelTabs project={project} />
      <Activity mode={views.tasks ? "visible" : "hidden"}>
        <div className="panel-view" data-view="tasks">
          {name("tasks")}
          <TasksTab project={project} active={active} list={tasks} />
        </div>
      </Activity>
      {above("members")}
      {views.members && (
        <div className="panel-view" data-view="members">
          {name("members")}
          <MembersTab key={active} project={project} active={active} />
        </div>
      )}
      {above("project")}
      <Activity mode={views.project ? "visible" : "hidden"}>
        <div className="panel-view" data-view="project">
          {name("project")}
          <WorkList project={project} />
        </div>
      </Activity>
    </aside>
  );
}

/** The project's tabs, of which one is shown. (memoized: nothing here is the thread's) */
const WorkList = memo(function WorkList({ project }: { project: number }) {
  const { t } = useTranslation("panel");
  const { shown, tab } = useProjectTabs(project);
  const changesSeq = useStore((s) => s.changesSeq);
  return (
    <ChatGroup value={project}>
      <section className="work-list">
        {shown.map((v) => (
          <Activity key={v} mode={v === tab ? "visible" : "hidden"}>
            <TabPane tab={v} label={t(`tabs.${v}`)} groupId={project} seq={v === "changes" ? changesSeq : 0} />
          </Activity>
        ))}
      </section>
    </ChatGroup>
  );
});
