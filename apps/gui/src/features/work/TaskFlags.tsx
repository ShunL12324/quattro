import { useTranslation } from "react-i18next";

import { type Card } from "../../lib/api";
import { cardStanding } from "../../lib/cards";
import { triesAgainText } from "../../lib/format";
import { tip } from "../../ui/tooltip";
import { useWaits } from "./useWaits";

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
