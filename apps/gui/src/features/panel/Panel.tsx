// Side panel: up to three views under each other, each turned on and off by itself (heads.tsx ViewSwitch): the
// members, the tasks of the open thread, and the project's tabs. Those are the same in all its threads: a switch of
// the thread draws nothing there again.
// Every tab stays rendered (React's Activity hides the others and pauses their effects), so a switch
// only shows what is already there: the same folder, scroll and open detail as when it was left;
// a tab's data is read again in the background when it shows.
import { Activity, memo, type ReactNode, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { visiblePanelTabs } from "../../lib/model/navigation";
import { actions, ChatGroup, EMPTY, groupChanges, PANEL_VIEWS, type PanelView, useStore } from "../../lib/store";
import { Seg } from "../../ui/Seg";
import { Recruit } from "../members/Recruit";
import { Counts } from "../space/Counts";
import { SpaceView } from "../space/SpaceView";
import { MembersHead, ViewSwitch } from "./heads";
import { MemberList } from "./MemberList";
import { PanelSplit } from "./PanelSplit";
import { usePanelShares } from "./shares";
import { TabPane } from "./TabPane";

/** `tasks`: the open thread's (App keeps those of the last threads). */
export function Panel({ project, active, tasks }: { project: number; active: number; tasks: ReactNode }) {
  const panelRef = useRef<HTMLElement>(null);
  const views = useStore((s) => s.panelViews);
  const inThread = active !== project;
  const threadEmpty = useStore((s) => s.cards[active]?.length === 0);
  // In an empty thread the map already owns the New task entry; hide the empty Tasks pane while Members is shown.
  const hideEmptyTasks = inThread && views.members && threadEmpty;
  const shownViews: Record<PanelView, boolean> = {
    members: views.members,
    tasks: views.tasks && !hideEmptyTasks,
    project: views.project,
  };
  // under the map the tasks are one line until they are unfolded (tasks/Tasks.tsx)
  const unfolded = useStore((s) => s.tasksOpenIn === active);
  const tasksFolded = inThread && shownViews.members && shownViews.tasks && !unfolded;
  const projectEmpty = useStore((s) => {
    const ch = groupChanges(s, project);
    const roots = ch?.roots ?? EMPTY;
    const firstFailed = !!ch?.partial && !!ch.error;
    const tabs = visiblePanelTabs({ hasChanges: !!roots.length, firstChangesReadFailed: firstFailed });
    const tab = tabs.includes(s.panelTab) ? s.panelTab : tabs[0];
    if (tab === "changes") {
      return !!ch && !ch.partial && !ch.error && roots.every((r) => r.files.length === 0 && r.ahead.length === 0);
    }
    if (tab === "graph") {
      return !!ch && !ch.partial && roots.every((r) => r.recent.length === 0 && r.ahead.length === 0);
    }
    return false;
  });
  usePanelShares(panelRef, shownViews, active, tasksFolded);
  // (the folded line has no share to give or take: one divider stands over it, between the map and the project)
  const on = PANEL_VIEWS.filter((v) => shownViews[v] && !(v === "tasks" && tasksFolded));
  // the divider over a view that is on, from the one above it
  const split = (v: PanelView) => {
    const i = on.indexOf(v);
    return i > 0 && <PanelSplit above={on[i - 1]} below={v} />;
  };
  return (
    <aside ref={panelRef} className="panel" data-tauri-drag-region>
      <ViewSwitch />
      {/* (gone when it is off, and the floor with it) */}
      {shownViews.members && (
        <div className="panel-view" data-view="members">
          <Team project={project} active={active} />
        </div>
      )}
      {split(tasksFolded ? "project" : "tasks")}
      <Activity mode={shownViews.tasks ? "visible" : "hidden"}>
        <div className="panel-view" data-view="tasks" data-folded={tasksFolded}>
          {tasks}
        </div>
      </Activity>
      {!tasksFolded && split("project")}
      <Activity mode={shownViews.project ? "visible" : "hidden"}>
        <div className="panel-view" data-view="project" data-project-empty={projectEmpty ? "true" : "false"}>
          <WorkList project={project} />
        </div>
      </Activity>
    </aside>
  );
}

/** The space, and under it who is at work: in the open thread, or in the whole project from Headquarters. */
function Team({ project, active }: { project: number; active: number }) {
  const [adding, setAdding] = useState(false);
  const inThread = active !== project;
  return (
    <section className="team-surface">
      {!inThread && <MembersHead counts={<Counts project={project} active={active} />} onAdd={() => setAdding(true)} />}
      <div className="team-body">
        <SpaceView project={project} active={active} />
      </div>
      <MemberList project={project} active={active} onAdd={inThread ? () => setAdding(true) : undefined} />
      {adding && <Recruit groupId={active} onClose={() => setAdding(false)} />}
    </section>
  );
}

/** The project's tabs and their content. (memoized: nothing here is the thread's) */
const WorkList = memo(function WorkList({ project }: { project: number }) {
  const { t } = useTranslation("panel");
  const hasChanges = useStore((s) => !!groupChanges(s, project)?.roots.length);
  // (a first read that failed: the tab says why)
  const firstChangesReadFailed = useStore((s) => {
    const changes = groupChanges(s, project);
    return !!changes?.partial && !!changes.error;
  });
  const selected = useStore((s) => s.panelTab);
  const changesSeq = useStore((s) => s.changesSeq);
  const shown = visiblePanelTabs({ hasChanges, firstChangesReadFailed });
  const tab = shown.includes(selected) ? selected : shown[0];
  return (
    <ChatGroup value={project}>
      <section className="work-list">
        <Seg
          fill={shown.length > 3}
          className={shown.length > 3 ? "panel-tabs" : "panel-tabs panel-tabs--few"}
          label={t("tabs.label")}
          value={tab}
          onChange={actions.showTab}
          options={shown.map((v) => {
            const label = t(`tabs.${v}`);
            return {
              value: v,
              label: (
                <span className="panel-tab-label" data-label={label}>
                  {label}
                </span>
              ),
            };
          })}
        />
        {shown.map((v) => (
          <Activity key={v} mode={v === tab ? "visible" : "hidden"}>
            <TabPane tab={v} label={t(`tabs.${v}`)} groupId={project} seq={v === "changes" ? changesSeq : 0} />
          </Activity>
        ))}
      </section>
    </ChatGroup>
  );
});
