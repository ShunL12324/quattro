// The Tasks tab: what the thread is for and how far it is, over its tasks as a list or as the map. Only the one that
// is shown does any work: the map is not there otherwise, and the list is paused (React's Activity).
import { Activity, type ReactNode, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import type { Group, ThreadWork } from "../../lib/api";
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
const wordsOf = (text: string) =>
  text
    .replace(/[`*.。\s]+/g, " ")
    .trim()
    .toLowerCase();

/** `list`: the open thread's tasks (App keeps those of the last threads). */
export function TasksTab({ project, active, list }: { project: number; active: number; list: ReactNode }) {
  const place = active === project ? "main" : "thread";
  // (a closed thread without tasks has nothing to choose between)
  const bare = useStore(
    (s) => active !== project && !!s.groups.find((g) => g.id === active)?.closed_at && s.cards[active]?.length === 0,
  );
  const chosen = useStore((s) => s.taskViews[place]);
  const view = bare ? "list" : chosen;
  return (
    <section className="tasks-tab">
      <TasksHead
        project={project}
        active={active}
        view={view}
        bare={bare}
        onView={(v) => actions.setTaskView(place, v)}
      />
      {view === "map" && (
        <div className="task-map">
          <SpaceView project={project} active={active} />
        </div>
      )}
      <Activity mode={view === "list" ? "visible" : "hidden"}>{list}</Activity>
    </section>
  );
}

/** What a thread is for, or how it ended; nothing where that only repeats the title over the chat. */
function aimOf(thread?: Group): string {
  if (!thread) return "";
  const ended = thread.closed_at && thread.result ? plain(thread.result) : "";
  const aim = ended || goalOf(thread.work);
  return wordsOf(aim) === wordsOf(threadTitle(thread)) ? "" : aim;
}

function TasksHead({
  project,
  active,
  view,
  bare,
  onView,
}: {
  project: number;
  active: number;
  view: TaskView;
  bare: boolean;
  onView: (view: TaskView) => void;
}) {
  const { t } = useTranslation(["panel", "tasks"]);
  const groups = useStore((s) => s.groups);
  const cards = useStore((s) => s.cards[active] ?? EMPTY);
  const inThread = active !== project;
  // (the map says it itself, where its branches lead)
  const goal = inThread && view === "list" ? aimOf(groups.find((g) => g.id === active)) : "";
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
  const showSwitch = inThread ? !bare : hasMain || threads > 0;
  const sum = view === "map" ? threads > 0 && t("threads", { count: threads }) : open > 0 && t("open", { count: open });
  // the same tasks as on the map: a parent that only groups its subtasks is none
  const { done, total } = useMemo(() => {
    const leaves = leafCards(cards);
    return { done: leaves.filter((c) => c.status === "done").length, total: leaves.length };
  }, [cards]);
  // the thread the dialog was opened for: it is gone after a switch
  const [creating, setCreating] = useState<number | null>(null);
  const mayAdd = takesWork(groups, active);
  if (bare && !goal && !mayAdd) return null;
  return (
    <header className="tasks-head">
      {goal && (
        <p className="tasks-goal" {...tip(goal)}>
          {goal}
        </p>
      )}
      <div className="tasks-sum" hidden={bare && !mayAdd}>
        <span className="tasks-count">{inThread ? total > 0 && t("done", { done, total }) : sum}</span>
        {mayAdd && (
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
