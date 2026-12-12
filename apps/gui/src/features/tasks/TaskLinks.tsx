// How a card hangs together with others, in its detail: its parent, the cards it waits on, the cards
// waiting on it; each one a way to that card's detail.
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
    <>
      {groups.map(
        ([kind, list]) =>
          list.length > 0 && (
            <section className="task-sec" key={kind}>
              <h4>{t(`links.${kind}`)}</h4>
              <div className="task-links">
                {list.map((id) => (
                  <CardLink key={id} id={id} card={cards.find((c) => c.id === id)} />
                ))}
              </div>
            </section>
          ),
      )}
    </>
  );
}

function CardLink({ id, card }: { id: number; card?: Card }) {
  const { t } = useTranslation("tasks");
  return (
    <button
      type="button"
      className={`task-link ${card?.status === "done" ? "done" : ""}`}
      disabled={!card}
      title={card ? t("links.open") : undefined}
      onClick={() => actions.openCard(id)}
    >
      {card && <Icon name={stageIcon(card)} size={16} />}
      <span className="clip">{card?.title ?? t("links.gone")}</span>
      <span className="task-id">#{id}</span>
      <Icon name="chevron-right" size={14} />
    </button>
  );
}
