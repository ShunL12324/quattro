// A subtask in its unfolded parent: a click leads to its own row, and that leads back.
import { useTranslation } from "react-i18next";

import { shownName } from "../../lib/format";
import { actions, type Teammate } from "../../lib/store";
import { tip } from "../../ui/tooltip";
import { TaskFrame } from "./TaskFrame";
import { type RowFacts, TaskRowText } from "./TaskRowText";
import { useTaskRow } from "./useTaskRow";

export function SubtaskRow({ from, members, ...facts }: RowFacts & { from: number; members: Teammate[] }) {
  const { t } = useTranslation("tasks");
  const { card, forms } = facts;
  const row = useTaskRow(card, members, forms);
  const { button, marked } = row;
  const owner = card.assignee ? shownName(card.assignee) : t("nobody");
  return (
    <TaskFrame card={card} row={row} className={[marked && "marked", card.status === "done" && "done"]}>
      <div className="task-line">
        <button
          ref={button}
          type="button"
          className="task-body"
          onClick={() => actions.openCard(card.id, from)}
          {...tip(`#${card.id} ${card.title} · ${owner}`)}
        >
          <TaskRowText {...facts} />
        </button>
      </div>
    </TaskFrame>
  );
}
