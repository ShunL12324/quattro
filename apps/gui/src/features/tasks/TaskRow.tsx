// A task as one line, outside the list of open work (AliveRow.tsx): a dropped one with its reason, a subtask on its
// parent's page. Progress ring or done glyph, title, compact flags, subtask ratio, and the assignee's portrait.
import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, Icon } from "../../design";
import { type Card } from "../../lib/api";
import { cardStanding, stageOf, subtasks } from "../../lib/cards";
import { shownName, triesAgainText } from "../../lib/format";
import { actions, type Teammate, useStore } from "../../lib/store";
import { tip } from "../../ui/tooltip";
import { TaskRing } from "./TaskRing";
import { toneOf } from "./tone";
import { useTaskRow } from "./useTaskRow";
import { useWaits } from "./useWaits";

export function TaskRow({
  card,
  cards,
  members,
  forms,
  busy,
  failed,
  autoRetry,
  retrying,
}: {
  card: Card;
  cards: Card[];
  members: Teammate[];
  forms: Record<string, string>;
  /** Members working now (`<group>:<name>`). */
  busy: Set<string>;
  /** Its last turn failed. */
  failed?: boolean;
  /** When its next automatic retry runs (ISO timestamp). */
  autoRetry?: string;
  /** Its failed turn is being retried. */
  retrying?: boolean;
}) {
  const { t } = useTranslation("tasks");
  const isSelected = useStore((s) => s.taskDetail === card.id);
  const { ref, button, marked, form, menu, onContextMenu, onKeyDown } = useTaskRow(card, members, forms);
  const done = card.status === "done";
  const dropped = stageOf(card) === "dropped";
  const kids = useMemo(() => subtasks(card, cards), [cards, card]);
  const kidsDone = kids.filter((k) => stageOf(k) === "done").length;
  const kidsAll = kids.filter((k) => stageOf(k) !== "dropped").length;
  const isRunning = card.status === "doing" && !!card.assignee && busy.has(`${card.group_id}:${card.assignee}`);
  const owner = card.assignee ? shownName(card.assignee) : t("nobody");

  return (
    <article
      ref={ref}
      id={`task-${card.id}`}
      data-task={card.id}
      className={`task-card ${done ? "done" : ""} ${marked ? "marked" : ""}`}
      onContextMenu={onContextMenu}
    >
      {form ?? (
        <button
          ref={button}
          type="button"
          className={`task-body ${dropped ? "two" : ""}`}
          aria-current={isSelected ? "page" : undefined}
          onClick={() => actions.openCard(card.id)}
          onKeyDown={onKeyDown}
          {...tip(`#${card.id} ${card.title} · ${owner}`)}
        >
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
          {dropped ? (
            <span className="finished-copy">
              <span className="task-title clip">{card.title}</span>
              <small className="clip">{card.dropped}</small>
            </span>
          ) : (
            <span className="task-title clip fill">{card.title}</span>
          )}
          <TaskFlags
            card={card}
            failed={failed}
            autoRetry={autoRetry}
            retrying={retrying}
            waiting={done ? [] : (card.waiting_on ?? [])}
            cards={cards}
          />
          {kidsAll > 0 && (
            <small className="task-count">
              {kidsDone}/{kidsAll}
            </small>
          )}
          <span className="task-owner">
            {card.assignee && <small>{shownName(card.assignee)}</small>}
            {card.assignee && <Avatar form={forms[card.assignee]} seed={`${card.group_id}:${card.assignee}`} />}
          </span>
        </button>
      )}
      {menu}
    </article>
  );
}

/** Compact inline flags on a task or subtask row (failed / blocked / needs boss / waiting on cards). */
export function TaskFlags({
  card,
  waiting,
  cards,
  failed,
  autoRetry,
  retrying,
}: {
  card: Card;
  waiting: number[];
  cards?: Card[];
  failed?: boolean;
  autoRetry?: string;
  retrying?: boolean;
}) {
  const { t } = useTranslation(["tasks", "common", "chat"]);
  const sep = t("common:listSeparator");
  const done = card.status === "done";
  const hasBlocked = !done && card.flags.includes("blocked");
  const blocked = hasBlocked && !failed && !retrying;
  const names = useWaits(card);
  const fullWait = (id: number) => {
    const target = cards?.find((c) => c.id === id);
    return target ? `#${id} ${target.title}` : `#${id}`;
  };
  return (
    <>
      {cardStanding(card) === "boss" && <small className="task-flag warn">{t("common:flag.needs")}</small>}
      {failed && <small className="task-flag bad">{t("common:flag.failed")}</small>}
      {autoRetry && !done && !retrying && <small className="task-flag dim">{triesAgainText(autoRetry)}</small>}
      {retrying && !done && <small className="task-flag doing">{t("chat:notice.retrying")}</small>}
      {blocked && <small className="task-flag bad">{t("common:flag.blocked")}</small>}
      {card.open && !done && !(hasBlocked && card.open.kind === "problem") && (
        <small
          className={`task-flag ${card.open.kind === "problem" ? "bad" : card.open.kind === "question" ? "warn" : "dim"}`}
        >
          {t(`open.${card.open.kind}`)}
        </small>
      )}
      {waiting.length > 0 && (
        <small
          className="task-flag task-waits-on dim"
          {...tip(t("waitsOnTitle", { ids: waiting.map(fullWait).join(sep) }))}
        >
          <span className="clip">{t("waitsOn", { ids: names[0] })}</span>
          {names.length > 1 && <span className="task-more-waits">+{names.length - 1}</span>}
        </small>
      )}
    </>
  );
}
