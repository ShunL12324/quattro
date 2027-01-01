// The Tasks tab: what the thread is for and how far it is, over its tasks as a list or as the map. Only the one that
// is shown does any work: the map is not there otherwise, and the list is paused (React's Activity).
import { Activity, type ReactNode, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import type { ThreadWork } from "../../lib/api";
import { leafCards } from "../../lib/cards";
import { plain } from "../../lib/format";
import { actions, EMPTY, finishedCards, projectCards, type TaskView, useStore } from "../../lib/store";
import { takesWork, threadTitle } from "../../lib/threads";
import { Seg } from "../../ui/Seg";
import { tip } from "../../ui/tooltip";
import { SpaceView } from "../space/SpaceView";
import { NewTaskDialog } from "../tasks/NewTaskDialog";

/** The outcome is one sentence; a goal can be long, and its first line says what it is about. */
const goalOf = (work: ThreadWork | null | undefined) => {
  const text = work?.outcome?.trim() || work?.goal.trim() || "";
  return text.split("\n", 1)[0].replace(/^#+\s*/, "");
};

/** The words alone, to tell whether two lines say the same. */
const bare = (text: string) =>
  text
    .replace(/[`*.。\s]+/g, " ")
    .trim()
    .toLowerCase();

/** `list`: the open thread's tasks (App keeps those of the last threads). */
export function TasksTab({ project, active, list }: { project: number; active: number; list: ReactNode }) {
  const place = active === project ? "main" : "thread";
  const view = useStore((s) => s.taskViews[place]);
  return (
    <section className="tasks-tab">
      <TasksHead project={project} active={active} view={view} onView={(v) => actions.setTaskView(place, v)} />
      {view === "map" && (
        <div className="task-map">
          <SpaceView project={project} active={active} />
        </div>
      )}
      <Activity mode={view === "list" ? "visible" : "hidden"}>{list}</Activity>
    </section>
  );
}

function TasksHead({
  project,
  active,
  view,
  onView,
}: {
  project: number;
  active: number;
  view: TaskView;
  onView: (view: TaskView) => void;
}) {
  const { t } = useTranslation(["panel", "tasks"]);
  const groups = useStore((s) => s.groups);
  const cards = useStore((s) => s.cards[active] ?? EMPTY);
  const inThread = active !== project;
  // (the map says it itself, where its branches lead)
  const group = groups.find((g) => g.id === active);
  // (a closed thread says how it ended)
  const ended = group?.closed_at && group.result ? plain(group.result) : "";
  const aim = inThread && view === "list" ? ended || goalOf(group?.work) : "";
  // (over the chat stands the title: the same words again say nothing)
  const goal = group && bare(aim) === bare(threadTitle(group)) ? "" : aim;
  const threads = groups.filter((g) => g.project === project && !g.closed_at && !g.draft).length;
  const every = useStore((s) => s.cards);
  const { open, hasMain } = useMemo(() => {
    if (inThread) return { open: 0, hasMain: false };
    const all = projectCards({ groups, cards: every }, active);
    const finished = finishedCards({ groups, cards: every }, active);
    return {
      open: leafCards(all).filter((c) => c.status !== "done").length,
      hasMain: all.length > 0 || finished.length > 0,
    };
  }, [inThread, groups, every, active]);
  const showSwitch = inThread || hasMain || threads > 0;
  const sum = view === "map" ? threads > 0 && t("threads", { count: threads }) : open > 0 && t("open", { count: open });
  // the same tasks as on the map: a parent that only groups its subtasks is none
  const { done, total } = useMemo(() => {
    const leaves = leafCards(cards);
    return { done: leaves.filter((c) => c.status === "done").length, total: leaves.length };
  }, [cards]);
  // the thread the dialog was opened for: it is gone after a switch
  const [creating, setCreating] = useState<number | null>(null);
  return (
    <header className="tasks-head">
      {goal && (
        <p className="tasks-goal" {...tip(goal)}>
          {goal}
        </p>
      )}
      <div className="tasks-sum">
        <span className="tasks-count">{inThread ? total > 0 && t("done", { done, total }) : sum}</span>
        {takesWork(groups, active) && (
          <button
            type="button"
            className="btn ghost mini tasks-new"
            {...tip(t("tasks:newTask"))}
            aria-label={t("tasks:newTask")}
            onClick={() => setCreating(active)}
          >
            <Icon name="plus" size={14} />
            <span>{t("tasks:newTask")}</span>
          </button>
        )}
        {showSwitch && (
          <Seg
            small
            label={t("taskView.label")}
            value={view}
            onChange={onView}
            options={[
              { value: "list", label: t("taskView.list") },
              { value: "map", label: t("taskView.map") },
            ]}
          />
        )}
      </div>
      {inThread && total > 0 && (
        <span className="tasks-bar" aria-hidden="true">
          <i style={{ width: `${(100 * done) / total}%` }} />
        </span>
      )}
      {creating === active && <NewTaskDialog groupId={active} onClose={() => setCreating(null)} />}
    </header>
  );
}
