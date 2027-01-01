// A failure only the boss can repair, in Decisions: everybody it stopped, what to do about it, and Retry for all of them.
import { useTranslation } from "react-i18next";

import { Icon } from "../design";
import { usePart } from "../features/tasks/usePart";
import { engineFacts, groupRef } from "../lib/api";
import { isRetrying, lastFailure, retryTurn } from "../lib/failed";
import { repairTitle } from "../lib/failed";
import { type Repair } from "../lib/repairs";
import { useStore } from "../lib/store";
import { tip } from "../ui/tooltip";
import { InboxSource } from "./InboxSource";

const STOPPED_SHOWN = 3;

export function InboxRepair({
  repair,
  stands,
  onOpen,
  onRetry,
}: {
  repair: Repair;
  /** False once it was tried again from here: the item stays in its place while Decisions is open. */
  stands: boolean;
  onOpen: (thread: number, member: string) => void;
  onRetry: () => void;
}) {
  const { t } = useTranslation(["app", "common", "chat"]);
  const { kind, engine, stopped } = repair;
  const host = groupRef(stopped[0].g.id).host;
  const hostName = useStore((s) => (host === null ? "" : s.hosts.find((h) => h.id === host)?.name.trim() || ""));
  const trying = useStore((s) =>
    stopped.some(
      ({ g, m }) =>
        isRetrying(s, g.id, m.name) || s.members[g.id]?.find((x) => x.name === m.name)?.status === "working",
    ),
  );
  const messages = useStore((s) => s.messages);
  const [shown, more] = usePart(stopped, STOPPED_SHOWN);
  const error = stopped[0].m.activity;
  const where = host === null ? t("inbox.repair.here") : hostName || t("inbox.repair.there");

  return (
    <div className="inbox-item">
      <div>
        {shown.map(({ g, m }) => (
          <InboxSource
            key={`${g.id}:${m.name}`}
            g={g}
            name={m.name}
            who={m}
            at={lastFailure(messages[g.id] ?? [], m.name)?.at ?? m.last_turn_at}
            onOpen={() => onOpen(g.id, m.name)}
          />
        ))}
        {more}
      </div>
      <div className={`inbox-repair ${stands ? "" : "tried"}`}>
        <div>
          <h2 {...tip(error)}>{repairTitle(engine, error)}</h2>
          {stands && <p>{t(`inbox.repair.${kind}.how`, { engine: engineFacts(engine).name, where })}</p>}
        </div>
        {stands ? (
          <button
            type="button"
            className="btn mini"
            onClick={() => {
              onRetry();
              for (const { g, m } of stopped) void retryTurn(g.id, m.name);
            }}
          >
            <Icon name="retry" size={14} />
            {t("common:action.retry")}
          </button>
        ) : (
          <span className="inbox-repair-state" role="status">
            {t(trying ? "chat:notice.retrying" : "inbox.repair.tried")}
          </span>
        )}
      </div>
    </div>
  );
}
