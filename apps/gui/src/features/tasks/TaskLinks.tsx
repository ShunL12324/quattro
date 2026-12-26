// How a card hangs together with others, in its detail: its parent, the cards it waits on,
// the cards waiting on it; deleted cards show dimmed.
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import type { Card } from "../../lib/api";
import { stageOf } from "../../lib/cards";
import { actions } from "../../lib/store";
import { tip } from "../../ui/tooltip";
import { TaskRing } from "./TaskRing";
import { TaskFlags } from "./TaskRow";
import { toneOf } from "./tone";

export function CardLinks({ card, cards }: { card: Card; cards: Card[] }) {
  const { t } = useTranslation(["tasks", "common"]);
  const groups = [
    ["parent", card.parent ? [card.parent] : []],
    ["after", card.after ?? []],
    ["unblocks", card.unblocks ?? []],
  ] as const;
  if (groups.every(([, list]) => !list.length)) return null;
  return (
    <section className="task-history">
      <h4>{t("links.title")}</h4>
      <div className="task-links">
        {groups.flatMap(([kind, list]) =>
          list.map((id) => (
            <CardLink key={`${kind}:${id}`} id={id} kind={t(`links.${kind}`)} card={cards.find((c) => c.id === id)} />
          )),
        )}
      </div>
    </section>
  );
}

/** One card as a line that opens it; `kind`: how it hangs together with the one it is shown at. */
export function CardLink({ id, kind, card }: { id: number; kind?: string; card?: Card }) {
  const { t } = useTranslation(["tasks", "common"]);
  const done = card?.status === "done";
  return (
    <button
      type="button"
      className={`task-link ${done ? "done" : ""}`}
      disabled={!card}
      {...tip(card ? t("links.open") : undefined)}
      onClick={() => actions.openCard(id)}
    >
      {kind && <span className="task-link-kind">{kind}</span>}
      {card &&
        (done ? (
          <Icon name={stageOf(card) === "dropped" ? "close" : "done"} size={16} />
        ) : (
          <TaskRing
            size={16}
            percent={card.status === "doing" ? 50 : 0}
            tone={toneOf(card)}
            waiting={card.flags.includes("needs")}
            running={card.status === "doing"}
          />
        ))}
      <span className="clip fill">{card?.title ?? `#${id} · ${t("links.gone")}`}</span>
      {card && stageOf(card) === "dropped" && <small className="task-flag dim">{t("common:stage.dropped")}</small>}
      {card && !kind && <TaskFlags card={card} waiting={card.waiting_on ?? []} />}
      {card && kind && <span className="task-id">#{id}</span>}
    </button>
  );
}
