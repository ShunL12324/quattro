// The tasks in the side panel: the open thread's, in Headquarters the whole project's. An opened card's detail is a
// page in the place of the chat (app/App.tsx); the board keeps its row marked meanwhile.
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { stageCards } from "../../lib/cards";
import { actions, finishedCards, projectCards, useStore } from "../../lib/store";
import { takesWork } from "../../lib/threads";
import { PaneState } from "../../ui/PaneState";
import { QuietLine } from "../../ui/QuietLine";
import { TasksHead } from "../panel/heads";
import { Pane } from "../panel/Pane";
import { Board } from "./Board";
import { Dropped } from "./Dropped";
import { Finished } from "./Finished";
import { NewTaskDialog } from "./NewTaskDialog";

export function Tasks({ groupId }: { groupId: number }) {
  const { t } = useTranslation(["tasks", "panel"]);
  const all = useStore((s) => s.cards);
  const groups = useStore((s) => s.groups);
  const cards = useMemo(() => projectCards({ groups, cards: all }, groupId), [groups, all, groupId]);
  const finished = useMemo(() => finishedCards({ groups, cards: all }, groupId), [groups, all, groupId]);
  const dropped = useMemo(() => stageCards(cards, "dropped"), [cards]);
  const total = useMemo(
    () => stageCards(cards, "doing").length + stageCards(cards, "todo").length + finished.length,
    [cards, finished.length],
  );
  const working = cards.some((c) => c.status !== "done");
  const [looking, setLooking] = useState(false);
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
      <TasksHead count={total} onNew={open ? () => setCreating(true) : undefined} />
      <Pane label={t("panel:tabs.tasks")}>
        <div className="ptab-body task-tab">
          {working ? (
            <Board groupId={groupId} cards={cards} done={finished.length} />
          ) : (
            (finished.length > 0 || !dropped.length) && <PaneState text={t(finished.length ? "allDone" : "note")} />
          )}
          {finished.length > 0 && (
            <QuietLine count={finished.length} onClick={() => setLooking(true)}>
              {t("finished.line")}
            </QuietLine>
          )}
          {dropped.length > 0 && <Dropped groupId={groupId} cards={cards} dropped={dropped} />}
        </div>
      </Pane>
      {looking && <Finished groupId={groupId} cards={finished} onClose={() => setLooking(false)} />}
      {creating && <NewTaskDialog groupId={groupId} onClose={() => setCreating(false)} />}
    </section>
  );
}
