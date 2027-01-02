// The side panel of a thread with tasks: their map, and under it the way to the files it changed. What else belongs to
// the project opens in windows (app/PlaceWindows.tsx).
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { goTo } from "../../lib/focus";
import { actions, useStore, useTeam } from "../../lib/store";
import { goToTask } from "../../lib/taskPlace";
import { useForms } from "../../lib/useForms";
import { useThreadFiles } from "../changes/useThreadFiles";
import { GlassMap } from "../glassmap/GlassMap";
import { floorThreads } from "../office/band/who";
import { modelReader, nowReader } from "../work/model";
import { mapGoalOf, mapTasksOf } from "./mapTasks";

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
  return (
    <aside className="panel" data-tauri-drag-region>
      <ThreadMap key={active} project={project} active={active} hidden={hidden} />
    </aside>
  );
}

function ThreadMap({ project, active, hidden }: { project: number; active: number; hidden: boolean }) {
  const { t } = useTranslation("app");
  const { t: tr } = useTranslation("chat");
  const read = useProjectTasks(project);
  const known = useStore((s) => !!s.cards[active] && (read || !!s.members[active]?.length));
  const forms = useForms(useTeam(project));
  const readModel = useMemo(() => modelReader(project, forms), [project, forms]);
  const model = useStore((s) => readModel(s, active));
  const now = useStore(
    useMemo(() => nowReader(model, (kind) => tr(`run.now.${kind}`), t("office.failed")), [model, t, tr]),
  );
  const group = useStore((s) => s.groups.find((g) => g.id === active));
  const files = useThreadFiles(project, active);
  const zone = model.zones.find((z) => z.id === active);
  const tasks = useMemo(() => (zone ? mapTasksOf(zone, now, t) : []), [zone, now, t]);
  const goal = useMemo(() => (zone ? mapGoalOf(zone, group, t) : null), [zone, group, t]);
  if (!zone || !known) return null;

  // (a question that belongs to no task has a card of its own, and no other place than itself)
  const answer = (id: number) => void goTo(active, zone.steps.find((job) => job.id === id)?.askId ?? null);
  return (
    <GlassMap
      tasks={tasks}
      goal={goal}
      files={files}
      hidden={hidden}
      onTask={(id) => (id > 0 ? void goToTask(id) : answer(id))}
      onAnswer={(id) =>
        zone.steps.find((job) => job.id === id)?.askId == null && id > 0 ? void goToTask(id) : answer(id)
      }
      onFiles={actions.showChanges}
    />
  );
}
