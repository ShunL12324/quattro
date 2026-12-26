// The tasks in the side panel: the open thread's, in Headquarters the whole project's. An opened card's detail is a
// page in the place of the chat (app/App.tsx); the board keeps its row marked meanwhile.
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { actions, projectCards, useStore } from "../../lib/store";
import { takesWork } from "../../lib/threads";
import { TasksHead } from "../panel/heads";
import { Pane } from "../panel/TabPane";
import { Board } from "./Board";
import { NewTaskDialog } from "./NewTaskDialog";

export function Tasks({ groupId }: { groupId: number }) {
  const { t } = useTranslation(["tasks", "panel"]);
  const all = useStore((s) => s.cards);
  const groups = useStore((s) => s.groups);
  const cards = useMemo(() => projectCards({ groups, cards: all }, groupId), [groups, all, groupId]);
  const open = takesWork(groups, groupId);
  const [creating, setCreating] = useState(false);
  // Headquarters: the tasks of threads not opened yet; after that the events keep them up to date
  const connected = useStore((s) => s.connected);
  const threads = groups
    .filter((g) => g.project === groupId && !g.closed_at && !g.draft)
    .map((g) => g.id)
    .join();
  useEffect(() => {
    if (threads && connected !== false) void actions.loadProjectCards(groupId);
  }, [groupId, threads, connected]);
  return (
    <section className="tasks-view">
      <TasksHead onNew={open ? () => setCreating(true) : undefined} />
      <Pane label={t("panel:tabs.tasks")}>
        <div className="ptab-body task-tab">
          {cards.length ? <Board groupId={groupId} cards={cards} /> : <p className="panel-note">{t("note")}</p>}
        </div>
      </Pane>
      {creating && <NewTaskDialog groupId={groupId} onClose={() => setCreating(false)} />}
    </section>
  );
}
