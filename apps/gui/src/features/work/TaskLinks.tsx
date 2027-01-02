// One task as a line that leads to it: its ring, its name and its flags.
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import type { Card } from "../../lib/api";
import { cardStanding, stageOf } from "../../lib/cards";
import { goToTask } from "../../lib/taskPlace";
import { tip } from "../../ui/tooltip";
import { TaskFlags } from "./TaskFlags";
import { TaskRing } from "./TaskRing";
import { toneOf } from "./tone";

/** One card as a line that opens it; `kind`: how it hangs together with the one it is shown at. */
export function CardLink({
  id,
  kind,
  card,
  cards,
  busy,
  failed,
  autoRetry,
  retrying,
}: {
  id: number;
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
      onClick={() => void goToTask(id)}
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
