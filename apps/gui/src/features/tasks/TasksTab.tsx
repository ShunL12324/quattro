// The 任务 tab (design/js/pages/board.js): the board — progress over the group's cards, and the
// cards by stage (进行中, 待开始, 已完成) — or one card's detail.
import { useTranslation } from "react-i18next";

import { type Card } from "../../lib/api";
import { EMPTY, useStore } from "../../lib/store";
import { Board } from "./Board";
import { TaskDetail } from "./TaskDetail";

export function TasksTab({ groupId }: { groupId: number }) {
  const { t } = useTranslation("tasks");
  const cards = useStore((s) => s.cards[groupId] ?? EMPTY) as Card[];
  const detail = useStore((s) => s.taskDetail);
  const card = detail === null ? undefined : cards.find((c) => c.id === detail);
  if (card) return <TaskDetail key={card.id} card={card} />;
  return (
    <div className="ptab-body task-tab">
      {cards.length ? (
        <Board groupId={groupId} cards={cards} />
      ) : (
        <>
          <div className="section-title">
            <h3>{t("progressTitle")}</h3>
          </div>
          <p className="panel-note">{t("note")}</p>
        </>
      )}
    </div>
  );
}
