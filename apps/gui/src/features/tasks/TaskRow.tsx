// A task outside the list of open work (AliveRow.tsx), such as a dropped one with its reason.
import { useTranslation } from "react-i18next";

import { shownName } from "../../lib/format";
import { type Teammate } from "../../lib/store";
import { type RowFacts, TaskRowText } from "./TaskRowText";
import { TaskShell } from "./TaskShell";

export function TaskRow({ members, ...facts }: RowFacts & { members: Teammate[] }) {
  const { t } = useTranslation("tasks");
  const { card, forms } = facts;
  return (
    <TaskShell
      card={card}
      members={members}
      forms={forms}
      face={false}
      className={card.status === "done" ? "done lined" : "lined"}
      hint={`#${card.id} ${card.title} · ${card.assignee ? shownName(card.assignee) : t("nobody")}`}
    >
      <TaskRowText {...facts} />
    </TaskShell>
  );
}
