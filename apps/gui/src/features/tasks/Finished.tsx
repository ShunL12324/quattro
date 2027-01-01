// The finished tasks, behind a line of their own at the end of the list: the latest first, each unfolding in its row.
import { useCallback, useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, Icon } from "../../design";
import { type Card } from "../../lib/api";
import { fullTime, shortWhen, shownName } from "../../lib/format";
import { actions, type Teammate, useStore } from "../../lib/store";
import { threadTitle } from "../../lib/threads";
import { FinishedList } from "../../ui/Finished";
import { QuietLine } from "../../ui/QuietLine";
import { tip } from "../../ui/tooltip";
import { Unfold } from "../../ui/Unfold";
import { TaskShell } from "./TaskShell";
import { usePartOpen } from "./usePartOpen";

export function Finished({
  groupId,
  cards,
  count,
  opened,
  members,
  forms,
}: {
  groupId: number;
  /** The finished ones, the latest first. */
  cards: Card[];
  count?: number;
  /** The row that is unfolded, if it is one of these. */
  opened?: number;
  members: Teammate[];
  forms: Record<string, string>;
}) {
  const { t } = useTranslation("tasks");
  const groups = useStore((s) => s.groups);
  // in the Main thread: the thread each was done in
  const threads = useMemo(
    () => new Map(groups.filter((g) => g.project === groupId).map((g) => [g.id, threadTitle(g)])),
    [groups, groupId],
  );
  const pinned = useMemo(() => cards.find((c) => c.id === opened), [cards, opened]);
  const [open, toggle] = usePartOpen(pinned);
  useEffect(() => {
    if (open) void actions.loadClosedCards(groupId);
  }, [open, groupId]);
  const text = useCallback(
    (c: Card) => `#${c.id} ${c.title} ${c.assignee ?? ""} ${threads.get(c.group_id) ?? ""}`,
    [threads],
  );

  return (
    <>
      <QuietLine open={open} count={count} onClick={toggle}>
        {t("finished.line")}
      </QuietLine>
      <Unfold open={open}>
        {open && (
          <FinishedList
            find={t("finished.find")}
            none={t("finished.none")}
            items={cards}
            text={text}
            pinned={pinned}
            row={(c) => (
              <TaskShell
                key={c.id}
                card={c}
                members={members}
                forms={forms}
                face={false}
                className="done lined"
                hint={`#${c.id} ${c.title}`}
              >
                <span className="task-ring-box">
                  <Icon name="check" size={16} />
                </span>
                <span className="finished-copy">
                  <span className="task-title clip">{c.title}</span>
                  {threads.has(c.group_id) && <small className="clip">{threads.get(c.group_id)}</small>}
                </span>
                <time dateTime={c.updated_at} {...tip(fullTime(c.updated_at))}>
                  {shortWhen(c.updated_at)}
                </time>
                <span className="task-owner" {...(c.assignee ? tip(shownName(c.assignee)) : {})}>
                  {c.assignee && <Avatar form={forms[c.assignee]} seed={`${c.group_id}:${c.assignee}`} />}
                </span>
              </TaskShell>
            )}
          />
        )}
      </Unfold>
    </>
  );
}
