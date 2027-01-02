// What the line of a task says outside the list of open work (AliveRow.tsx), where it is dropped or a subtask in its
// unfolded parent: progress ring or done glyph, title, flags, subtask ratio, and the assignee's portrait.
import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, Icon } from "../../design";
import { type Card } from "../../lib/api";
import { cardStanding, stageOf, subtasks } from "../../lib/cards";
import { shownName } from "../../lib/format";
import { tip } from "../../ui/tooltip";
import { TaskFlags } from "../work/TaskFlags";
import { TaskRing } from "../work/TaskRing";
import { toneOf } from "../work/tone";

export interface RowFacts {
  card: Card;
  cards: Card[];
  forms: Record<string, string>;
  /** Members working now (`<group>:<name>`). */
  busy: Set<string>;
  /** Its last turn failed. */
  failed?: boolean;
  /** When its next automatic retry runs (ISO timestamp). */
  autoRetry?: string;
  /** Its failed turn is being retried. */
  retrying?: boolean;
}

export function TaskRowText({ card, cards, forms, busy, failed, autoRetry, retrying }: RowFacts) {
  const { t } = useTranslation("tasks");
  const done = card.status === "done";
  const dropped = stageOf(card) === "dropped";
  const kids = useMemo(() => subtasks(card, cards), [cards, card]);
  const kidsDone = kids.filter((k) => stageOf(k) === "done").length;
  const kidsAll = kids.filter((k) => stageOf(k) !== "dropped").length;
  const isRunning = card.status === "doing" && !!card.assignee && busy.has(`${card.group_id}:${card.assignee}`);
  const owner = card.assignee ? shownName(card.assignee) : t("nobody");

  return (
    <>
      <span className="task-ring-box" aria-hidden="true">
        {done ? (
          <Icon name={dropped ? "close" : "done"} size={16} />
        ) : (
          <TaskRing
            percent={kidsAll > 0 ? (kidsDone / kidsAll) * 100 : card.status === "doing" ? 50 : 0}
            size={16}
            tone={failed ? "bad" : retrying ? "accent" : toneOf(card)}
            waiting={cardStanding(card) === "boss"}
            running={isRunning || retrying}
          />
        )}
      </span>
      <span className="finished-copy">
        <span className={dropped ? "task-title clip" : "task-title"}>{card.title}</span>
        {dropped ? (
          <small className="clip">{card.dropped}</small>
        ) : (
          <span className="task-flags">
            <TaskFlags
              card={card}
              failed={failed}
              autoRetry={autoRetry}
              retrying={retrying}
              waiting={done ? [] : (card.waiting_on ?? [])}
              cards={cards}
            />
          </span>
        )}
      </span>
      {kidsAll > 0 && (
        <small className="task-count">
          {kidsDone}/{kidsAll}
        </small>
      )}
      <span className="task-owner" {...tip(card.assignee ? owner : undefined)}>
        {card.assignee && <Avatar form={forms[card.assignee]} seed={`${card.group_id}:${card.assignee}`} />}
      </span>
    </>
  );
}
