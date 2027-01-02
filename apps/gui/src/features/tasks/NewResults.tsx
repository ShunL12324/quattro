// What came out since the boss last looked: the task, and under it what was handed in. Each unfolds in its row, like
// every other task.
import { useTranslation } from "react-i18next";

import { type Card } from "../../lib/api";
import { shownName } from "../../lib/format";
import { type Teammate } from "../../lib/store";
import { TaskShell } from "./TaskShell";
import { usePart } from "../../ui/usePart";

/** How many are listed at a time. */
const SHOWN = 10;

export function NewResults({
  cards,
  opened,
  names,
  members,
  forms,
}: {
  /** The latest first. */
  cards: Card[];
  opened?: number;
  /** In the Main thread: the names of its threads. */
  names: ReadonlyMap<number, string>;
  members: Teammate[];
  forms: Record<string, string>;
}) {
  const { t } = useTranslation("tasks");
  const [shown, more] = usePart(
    cards,
    SHOWN,
    cards.findIndex((c) => c.id === opened),
  );
  return (
    <>
      {shown.map((c) => {
        const who = c.assignee ? shownName(c.assignee) : t("nobody");
        const where = names.get(c.group_id);
        const text = c.result?.text ?? "";
        return (
          <TaskShell
            key={c.id}
            card={c}
            members={members}
            forms={forms}
            className="result"
            hint={[`#${c.id} ${c.title}`, text].join("\n")}
          >
            <span className="task-copy">
              <span className="task-title">{c.title}</span>
              <small className="task-result">{where ? text : `${who} · ${text}`}</small>
              {where && (
                <small>
                  {who} · {where}
                </small>
              )}
            </span>
          </TaskShell>
        );
      })}
      {more}
    </>
  );
}
