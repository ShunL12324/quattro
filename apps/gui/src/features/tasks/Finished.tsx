// The finished tasks, in their window (ui/Finished.tsx).
import { useCallback, useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, Icon } from "../../design";
import { useForms } from "../../design/helpers";
import { type Card } from "../../lib/api";
import { fullTime, shortWhen, shownName } from "../../lib/format";
import { actions, useStore, useTeam } from "../../lib/store";
import { threadTitle } from "../../lib/threads";
import { FinishedWindow } from "../../ui/Finished";
import { tip } from "../../ui/tooltip";

/** `cards`: the finished ones as `finishedCards` gives them. */
export function Finished({ groupId, cards, onClose }: { groupId: number; cards: Card[]; onClose: () => void }) {
  const { t } = useTranslation("tasks");
  const forms = useForms(useTeam(groupId));
  const groups = useStore((s) => s.groups);
  // in Headquarters: the thread each was done in
  const threads = useMemo(
    () => new Map(groups.filter((g) => g.project === groupId).map((g) => [g.id, threadTitle(g)])),
    [groups, groupId],
  );
  useEffect(() => void actions.loadClosedCards(groupId), [groupId]);
  const text = useCallback(
    (c: Card) => `#${c.id} ${c.title} ${c.assignee ?? ""} ${threads.get(c.group_id) ?? ""}`,
    [threads],
  );

  return (
    <FinishedWindow
      title={t("finished.title")}
      find={t("finished.find")}
      none={t("finished.none")}
      items={cards}
      text={text}
      onClose={onClose}
      row={(c) => (
        <button
          key={c.id}
          type="button"
          className="finished-row"
          onClick={() => {
            onClose();
            actions.openCard(c.id);
          }}
        >
          <Icon name="check" size={16} />
          <span className="clip fill" {...tip(c.title, { clipped: true })}>
            {c.title}
          </span>
          {threads.has(c.group_id) && <small className="finished-thread clip">{threads.get(c.group_id)}</small>}
          <time dateTime={c.updated_at} {...tip(fullTime(c.updated_at))}>
            {shortWhen(c.updated_at)}
          </time>
          <span className="finished-who" {...(c.assignee ? tip(shownName(c.assignee)) : {})}>
            {c.assignee && <Avatar form={forms[c.assignee]} seed={`${c.group_id}:${c.assignee}`} />}
          </span>
        </button>
      )}
    />
  );
}
