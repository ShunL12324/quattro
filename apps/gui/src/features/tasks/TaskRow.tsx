// A card on the board (design: `.task-card`): its stage mark, its title (two lines at most) and one
// line of facts — who has it, what holds it up (受阻, 待你决定, the cards it waits on), a parent's
// subtasks done, its number. A parent in progress lists its subtasks under it. A click opens the
// card's detail.
import { useEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, Icon } from "../../design";
import { type Card } from "../../lib/api";
import { actions, useStore } from "../../lib/store";
import { stageIcon } from "./stage";

export function TaskRow({
  card,
  cards,
  forms,
  busy,
}: {
  card: Card;
  cards: Card[];
  forms: Record<string, string>;
  /** Members working now. */
  busy: Set<string>;
}) {
  const { t } = useTranslation(["tasks", "common"]);
  const marked = useStore((s) => s.openCard === card.id);
  const ref = useRef<HTMLElement>(null);
  const done = card.status === "done";
  const kids = useMemo(() => {
    const ids = card.children ?? [];
    return ids.length ? cards.filter((c) => ids.includes(c.id)) : [];
  }, [cards, card.children]);
  const kidsDone = kids.filter((k) => k.status === "done").length;
  const waiting = done ? [] : (card.waiting_on ?? []);

  // a card pointed at (left its detail, or named elsewhere) comes into view
  useEffect(() => {
    if (marked) ref.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [marked]);

  return (
    <article
      ref={ref}
      id={`task-${card.id}`}
      data-task={card.id}
      className={`task-card ${done ? "done" : ""} ${marked ? "marked" : ""}`}
    >
      <span className="task-state" title={t(`common:stage.${card.status}`)}>
        {done ? <Icon name="check" size={18} /> : <Icon name={stageIcon(card)} size={21} />}
      </span>
      <button type="button" className="task-body" onClick={() => actions.openCard(card.id)}>
        <span className="task-title" title={card.title}>
          {card.title}
        </span>
        <span className="task-meta">
          {card.assignee ? (
            <>
              <Avatar
                form={forms[card.assignee]}
                seed={`${card.group_id}:${card.assignee}`}
                size="sm"
                typing={!done && busy.has(card.assignee)}
              />
              <span
                className="task-owner"
                title={card.assignee in forms ? undefined : t("leftTitle", { name: card.assignee })}
              >
                {card.assignee}
              </span>
            </>
          ) : (
            <span className="task-owner none">{t("unassigned")}</span>
          )}
          <TaskTags card={card} waiting={waiting} />
          <span className="grow" />
          {kids.length > 0 && (
            <span className="task-count" title={t("progress", { done: kidsDone, total: kids.length })}>
              {kidsDone} / {kids.length}
            </span>
          )}
          <span className="task-id">#{card.id}</span>
        </span>
      </button>
      {kids.length > 0 && !done && (
        <div className="subtasks">
          {kids.map((k) => (
            <div className="subtask" key={k.id} data-sub={k.id}>
              <span className="task-state" title={t(`common:stage.${k.status}`)}>
                <Icon name={stageIcon(k)} size={16} />
              </span>
              <button type="button" className="subtask-body" onClick={() => actions.openCard(k.id)}>
                <span className="clip">{k.title}</span>
                {k.assignee && (
                  <Avatar form={forms[k.assignee]} seed={`${k.group_id}:${k.assignee}`} size="sm" title={k.assignee} />
                )}
              </button>
            </div>
          ))}
        </div>
      )}
    </article>
  );
}

/** What holds a card up: 受阻 and 待你决定 (its flags), and the cards it waits on. */
export function TaskTags({ card, waiting }: { card: Card; waiting: number[] }) {
  const { t } = useTranslation(["tasks", "common"]);
  return (
    <>
      {card.flags.includes("blocked") && (
        <span className="task-tag bad">
          <Icon name="stage-blocked" size={13} />
          {t("common:flag.blocked")}
        </span>
      )}
      {card.flags.includes("needs") && (
        <span className="task-tag need">
          <Icon name="beacon" size={13} />
          {t("common:flag.needs")}
        </span>
      )}
      {waiting.length > 0 && (
        <span className="task-tag" title={t("waitsOnTitle", { ids: waiting.map((id) => `#${id}`).join(", ") })}>
          <Icon name="clock" size={13} />
          {t("waitsOn", { ids: waiting.map((id) => `#${id}`).join(", ") })}
        </span>
      )}
    </>
  );
}
