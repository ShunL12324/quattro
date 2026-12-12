// How a card hangs together with others, in its detail, in one list: its parent, the cards it waits
// on, the cards waiting on it; each one a way to that card's detail.
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import type { Card } from "../../lib/api";
import { actions } from "../../lib/store";
import { stageIcon } from "./stage";

export function CardLinks({ card, cards }: { card: Card; cards: Card[] }) {
  const { t } = useTranslation("tasks");
  const groups = [
    ["parent", card.parent ? [card.parent] : []],
    ["after", card.after ?? []],
    ["unblocks", card.unblocks ?? []],
  ] as const;
  if (groups.every(([, list]) => !list.length)) return null;
  return (
    <section className="task-sec">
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

function CardLink({ id, kind, card }: { id: number; kind: string; card?: Card }) {
  const { t } = useTranslation("tasks");
  return (
    <button
      type="button"
      className={`task-link ${card?.status === "done" ? "done" : ""}`}
      disabled={!card}
      title={card ? t("links.open") : undefined}
      onClick={() => actions.openCard(id)}
    >
      <span className="task-link-kind">{kind}</span>
      {card && <Icon name={stageIcon(card)} size={16} />}
      <span className="clip">{card?.title ?? t("links.gone")}</span>
      <span className="task-id">#{id}</span>
      <Icon name="chevron-right" size={14} />
    </button>
  );
}
