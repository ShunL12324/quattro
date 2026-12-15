// The 任务 tab: the board stays mounted and visible in the right panel while an opened card's
// detail portals into the main-area reader (features/panel/Detail).
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { type Card } from "../../lib/api";
import { EMPTY, useStore } from "../../lib/store";
import { Board } from "./Board";
import { NewTaskDialog } from "./NewTaskDialog";
import { TaskDetail } from "./TaskDetail";

export function TasksTab({ groupId }: { groupId: number }) {
  const { t } = useTranslation("tasks");
  const cards = useStore((s) => s.cards[groupId] ?? EMPTY) as Card[];
  const detail = useStore((s) => s.taskDetail);
  const card = detail === null ? undefined : cards.find((c) => c.id === detail);
  const [creating, setCreating] = useState(false);

  return (
    <>
      <div className="ptab-body task-tab">
        {cards.length ? (
          <Board groupId={groupId} cards={cards} />
        ) : (
          <div className="task-empty">
            <p className="panel-note">{t("note")}</p>
            <button type="button" className="btn mini" onClick={() => setCreating(true)}>
              <Icon name="add" size={14} />
              {t("newTask")}
            </button>
            {creating && <NewTaskDialog groupId={groupId} onClose={() => setCreating(false)} />}
          </div>
        )}
      </div>
      {card && <TaskDetail key={card.id} card={card} />}
    </>
  );
}
