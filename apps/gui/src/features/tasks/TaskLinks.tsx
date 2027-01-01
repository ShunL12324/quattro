// How a card hangs together with others, in its detail: the cards it waits on (already finished or
// not shown above) and the cards waiting on it; deleted cards show dimmed.
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import type { Card } from "../../lib/api";
import { cardStanding, stageOf } from "../../lib/cards";
import { actions } from "../../lib/store";
import { tip } from "../../ui/tooltip";
import { TaskRing } from "./TaskRing";
import { TaskFlags } from "./TaskRow";
import { toneOf } from "./tone";

const NO_OMIT: number[] = [];

export function CardLinks({
  card,
  cards,
  omitWaiting = NO_OMIT,
  busy,
}: {
  card: Card;
  cards: Card[];
  /** Prerequisite IDs already shown at the top of the page. */
  omitWaiting?: number[];
  /** Members working now (`<group>:<name>`). */
  busy?: Set<string>;
}) {
  const { t } = useTranslation(["tasks", "common"]);
  const omitted = new Set(omitWaiting);
  const after = (card.after ?? []).filter((id) => !omitted.has(id));
  const groups = [
    ["after", after],
    ["unblocks", card.unblocks ?? []],
  ] as const;
  if (groups.every(([, list]) => !list.length)) return null;
  return (
    <section className="task-history">
      <h4>{t("links.title")}</h4>
      <div className="task-links">
        {groups.flatMap(([kind, list]) =>
          list.map((id) => (
            <CardLink
              key={`${kind}:${id}`}
              id={id}
              from={card.id}
              kind={t(`links.${kind}`)}
              card={cards.find((c) => c.id === id)}
              cards={cards}
              busy={busy}
            />
          )),
        )}
      </div>
    </section>
  );
}

/** One card as a line that opens it; `kind`: how it hangs together with the one it is shown at. */
export function CardLink({
  id,
  from,
  kind,
  card,
  cards,
  busy,
  failed,
  autoRetry,
  retrying,
}: {
  id: number;
  /** The unfolded task in whose row it stands. */
  from?: number;
  kind?: string;
  card?: Card;
  cards?: Card[];
  busy?: Set<string>;
  /** Its last turn failed (lib/failed.ts). */
  failed?: boolean;
  /** When its next automatic retry runs (ISO timestamp). */
  autoRetry?: string;
  /** Its failed turn is being retried. */
  retrying?: boolean;
}) {
  const { t } = useTranslation(["tasks", "common"]);
  const done = card?.status === "done";
  const running =
    card?.status === "doing" && !!card.assignee && (busy ? busy.has(`${card.group_id}:${card.assignee}`) : false);
  return (
    <button
      type="button"
      className={`task-link ${done ? "done" : ""}`}
      disabled={!card}
      {...tip(card ? t("links.open") : undefined)}
      onClick={() => actions.openCard(id, from)}
    >
      {kind && <span className="task-link-kind">{kind}</span>}
      {card &&
        (done ? (
          <Icon name={stageOf(card) === "dropped" ? "close" : "done"} size={16} />
        ) : (
          <TaskRing
            size={16}
            percent={card.status === "doing" ? 50 : 0}
            tone={failed ? "bad" : retrying ? "accent" : toneOf(card)}
            waiting={cardStanding(card) === "boss"}
            running={running || retrying}
          />
        ))}
      <span className="clip fill">{card?.title ?? `#${id} · ${t("links.gone")}`}</span>
      {card && stageOf(card) === "dropped" && <small className="task-flag dim">{t("common:stage.dropped")}</small>}
      {card && !kind && (
        <TaskFlags
          card={card}
          failed={failed}
          autoRetry={autoRetry}
          retrying={retrying}
          waiting={card.waiting_on ?? []}
          cards={cards}
        />
      )}
      {card && kind && <span className="task-id">#{id}</span>}
    </button>
  );
}
