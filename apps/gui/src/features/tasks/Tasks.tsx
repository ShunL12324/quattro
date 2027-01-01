// The tasks as a list, in the side panel (panel/TasksTab.tsx): the open thread's, in Headquarters the whole project's. An opened card's detail is a
// page in the place of the chat (app/App.tsx); the board keeps its row marked meanwhile.
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { finishedRows, leafCards, stageCards } from "../../lib/cards";
import { actions, finishedCards, projectCards, useStore } from "../../lib/store";
import { PaneState } from "../../ui/PaneState";
import { QuietLine } from "../../ui/QuietLine";
import { Pane } from "../panel/Pane";
import { Board } from "./Board";
import { Dropped } from "./Dropped";
import { Finished } from "./Finished";

export function Tasks({ groupId }: { groupId: number }) {
  const { t } = useTranslation(["tasks", "panel"]);
  const all = useStore((s) => s.cards);
  const groups = useStore((s) => s.groups);
  const cards = useMemo(() => projectCards({ groups, cards: all }, groupId), [groups, all, groupId]);
  const finished = useMemo(() => finishedCards({ groups, cards: all }, groupId), [groups, all, groupId]);
  const dropped = useMemo(() => stageCards(cards, "dropped"), [cards]);
  const working = cards.some((c) => c.status !== "done");
  const isThread = useMemo(() => groups.find((g) => g.id === groupId)?.project != null, [groups, groupId]);
  // a thread counts what its map shows; the overview counts the rows of its board
  const total = useMemo(
    () =>
      isThread
        ? leafCards(cards).length
        : stageCards(cards, "doing").length + stageCards(cards, "todo").length + finished.length,
    [cards, finished.length, isThread],
  );
  // (the overview lists parents only; a thread also what is finished of an open one)
  const rows = useMemo(() => (isThread ? finishedRows(cards) : finished), [isThread, cards, finished]);
  // the line over the finished ones: the same number as over the map (a finished subtask counts while its parent is
  // still open), and none where it would only repeat the heading
  const doneCount = useMemo(() => {
    if (!isThread) return finished.length;
    const done = leafCards(cards).filter((c) => c.status === "done").length;
    return done === total ? undefined : done;
  }, [isThread, finished.length, cards, total]);
  const [looking, setLooking] = useState(false);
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
      <Pane label={t("panel:tabs.tasks")}>
        <div className="ptab-body task-tab">
          {working ? (
            <Board groupId={groupId} cards={cards} done={finished.length} />
          ) : (
            ((!isThread && finished.length > 0) || (!finished.length && !dropped.length)) && (
              <PaneState text={t(finished.length ? "allDone" : "note")} />
            )
          )}
          {rows.length > 0 && (
            <QuietLine count={doneCount} onClick={() => setLooking(true)}>
              {t("finished.line")}
            </QuietLine>
          )}
          {dropped.length > 0 && <Dropped groupId={groupId} cards={cards} dropped={dropped} />}
        </div>
      </Pane>
      {looking && <Finished groupId={groupId} cards={rows} onClose={() => setLooking(false)} />}
    </section>
  );
}
