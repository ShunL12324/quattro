// The side panel: one page at full height, chosen by a tab (PanelTabs.tsx): the open thread's tasks as a map, what
// changed, the project's files, its members, its knowledge and its settings.
// A page that was left stays as it was (React's Activity hides it and pauses its effects): the same folder, scroll and
// open detail as it shows again. The map stays too, at rest.
import { Activity, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { goTo } from "../../lib/focus";
import { actions, ChatGroup, useStore, useTeam } from "../../lib/store";
import { goToTask } from "../../lib/taskPlace";
import { useForms } from "../../lib/useForms";
import { GlassMap } from "../glassmap/GlassMap";
import { MembersTab } from "../members/MembersTab";
import { floorThreads } from "../office/band/who";
import { aimOf, modelReader, nowReader } from "../work/model";
import { mapGoalOf, mapTasksOf } from "./mapTasks";
import { PanelTabs } from "./PanelTabs";
import { type ListPage, TabPane } from "./TabPane";
import { useProjectTabs } from "./useProjectTabs";

/** Reads who is in the project's threads, and their tasks: somebody stands only where they do something. Live events
 *  keep it current afterwards. Returns whether it was read. */
function useProjectTasks(project: number): boolean {
  const connected = useStore((s) => s.connected);
  const threads = useStore((s) =>
    floorThreads(s.groups, project, null)
      .map((g) => g.id)
      .join(),
  );
  const [read, setRead] = useState<number | null>(null);
  useEffect(() => {
    if (connected === false) return;
    let live = true;
    void Promise.all([actions.loadOffice(project), actions.loadProjectCards(project)]).finally(() => {
      if (live) setRead(project);
    });
    return () => {
      live = false;
    };
  }, [project, threads, connected]);
  return read === project;
}

/** `hidden`: the panel is folded, nobody sees it. */
export function Panel({ project, active, hidden }: { project: number; active: number; hidden: boolean }) {
  const { t } = useTranslation("panel");
  const { pages, page } = useProjectTabs(project);
  const changesSeq = useStore((s) => s.changesSeq);
  return (
    <aside className="panel" data-tauri-drag-region>
      <PanelTabs project={project} />
      <div className="panel-map" role="tabpanel" aria-label={t("tabs.tasks")} hidden={page !== "tasks"}>
        <ThreadMap key={active} project={project} active={active} hidden={hidden || page !== "tasks"} />
      </div>
      {page === "members" && <MembersTab key={active} project={project} active={active} />}
      <ChatGroup value={project}>
        {pages
          .filter((p): p is ListPage => p !== "tasks" && p !== "members")
          .map((p) => (
            <Activity key={p} mode={p === page ? "visible" : "hidden"}>
              <section className="work-list">
                <TabPane
                  page={p}
                  label={t(`tabs.${p}`)}
                  groupId={project}
                  seq={p === "changes" ? `${active}:${changesSeq}` : undefined}
                />
              </section>
            </Activity>
          ))}
      </ChatGroup>
    </aside>
  );
}

function ThreadMap({ project, active, hidden }: { project: number; active: number; hidden: boolean }) {
  const { t } = useTranslation("app");
  const read = useProjectTasks(project);
  // (a thread not begun has nothing to read)
  const known = useStore(
    (s) =>
      !!s.groups.find((g) => g.id === active)?.draft || (!!s.cards[active] && (read || !!s.members[active]?.length)),
  );
  const forms = useForms(useTeam(project));
  const readModel = useMemo(() => modelReader(project, forms), [project, forms]);
  const model = useStore((s) => readModel(s, active));
  const now = useStore(useMemo(() => nowReader(model, t("office.failed")), [model, t]));
  const group = useStore((s) => s.groups.find((g) => g.id === active));
  const zone = model.zones.find((z) => z.id === active);
  const tasks = useMemo(() => (zone ? mapTasksOf(zone, now, t) : []), [zone, now, t]);
  const goal = useMemo(
    () => mapGoalOf(zone ?? { goal: aimOf(group?.work), done: 0, total: 0, steps: [] }, group, t),
    [zone, group, t],
  );
  if (!known) return null;

  // (a task that waits leads to its question and the answers to it; a question of no task is a card of its own)
  const open = (id: number) => {
    const ask = zone?.steps.find((job) => job.id === id)?.askId;
    if (ask == null && id > 0) void goToTask(id);
    else void goTo(active, ask ?? null);
  };
  return <GlassMap tasks={tasks} goal={goal} hidden={hidden} onTask={open} />;
}
