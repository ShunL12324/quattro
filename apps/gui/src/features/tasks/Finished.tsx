// The finished tasks, in a window of their own: the newest first, with a search; some at a time, so hundreds stay fast.
import { useDeferredValue, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, Icon } from "../../design";
import { useForms } from "../../design/helpers";
import { type Card } from "../../lib/api";
import { shortWhen, shownName } from "../../lib/format";
import { actions, useStore, useTeam } from "../../lib/store";
import { threadTitle } from "../../lib/threads";
import { Dialog } from "../../ui/Dialog";
import { tip } from "../../ui/tooltip";
import { ShowMore } from "./ShowMore";

const PAGE = 60;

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

  const [find, setFind] = useState("");
  const [shown, setShown] = useState(PAGE);
  const words = useDeferredValue(find).trim().toLowerCase();
  const found = useMemo(() => {
    if (!words) return cards;
    const parts = words.split(/\s+/);
    return cards.filter((c) => {
      const text = `#${c.id} ${c.title} ${c.assignee ?? ""} ${threads.get(c.group_id) ?? ""}`.toLowerCase();
      return parts.every((p) => text.includes(p));
    });
  }, [cards, threads, words]);

  return (
    <Dialog title={t("finished.title")} name="finished" width={680} onClose={onClose}>
      <label className="finished-find">
        <Icon name="search" size={16} />
        <input
          type="text"
          value={find}
          placeholder={t("finished.find")}
          aria-label={t("finished.find")}
          onChange={(e) => {
            setFind(e.target.value);
            setShown(PAGE);
          }}
        />
        <small>{found.length}</small>
      </label>
      <div className="finished-list">
        {found.slice(0, shown).map((c) => (
          <button
            key={c.id}
            type="button"
            className="finished-row"
            onClick={() => {
              onClose();
              actions.openCard(c.id);
            }}
          >
            <Icon name="check" size={14} />
            <span className="clip fill" {...tip(c.title, { clipped: true })}>
              {c.title}
            </span>
            {threads.has(c.group_id) && <small className="finished-thread clip">{threads.get(c.group_id)}</small>}
            <span className="finished-who" {...(c.assignee ? tip(shownName(c.assignee)) : {})}>
              {c.assignee && <Avatar form={forms[c.assignee]} size="sm" />}
            </span>
            <time dateTime={c.updated_at}>{shortWhen(c.updated_at)}</time>
          </button>
        ))}
        <ShowMore left={found.length - shown} page={PAGE} onMore={() => setShown(shown + PAGE)} />
        {!found.length && <p className="panel-note">{t("finished.none")}</p>}
      </div>
    </Dialog>
  );
}
