// The 任务 tab: the board. An opened card's detail is a modal over the window (app/App.tsx, #617);
// the board keeps its row marked meanwhile.
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { type Card } from "../../lib/api";
import { EMPTY, useStore } from "../../lib/store";
import { takesWork } from "../../lib/threads";
import { Board } from "./Board";
import { NewTaskDialog } from "./NewTaskDialog";

export function TasksTab({ groupId }: { groupId: number }) {
  const { t } = useTranslation("tasks");
  const cards = useStore((s) => s.cards[groupId] ?? EMPTY) as Card[];
  const open = useStore((s) => takesWork(s.groups, groupId));
  const [creating, setCreating] = useState(false);

  return (
    <>
      <div className="ptab-body task-tab">
        {cards.length ? (
          <Board groupId={groupId} cards={cards} />
        ) : (
          <div className="task-empty">
            <p className="panel-note">{t("note")}</p>
            {open && (
              <button type="button" className="btn mini" onClick={() => setCreating(true)}>
                <Icon name="add" size={14} />
                {t("newTask")}
              </button>
            )}
            {creating && <NewTaskDialog groupId={groupId} onClose={() => setCreating(false)} />}
          </div>
        )}
      </div>
    </>
  );
}
