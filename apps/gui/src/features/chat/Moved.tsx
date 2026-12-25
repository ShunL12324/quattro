// A message of the boss's that was moved to another thread: beside its time, where it went, with undo and
// another place for it; and there, where it came from. And one the front desk cannot place: where it belongs.
import { useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { errorText, type Message, sibling } from "../../lib/api";
import { goTo } from "../../lib/focus";
import { actions, getState, useStore } from "../../lib/store";
import { threadTitle } from "../../lib/threads";
import { ContextMenu } from "../../ui/Actions";
import { anchorFromElement } from "../../ui/contextMenu";
import { tip } from "../../ui/tooltip";
import { move, moveTargets } from "./moveAction";

export function MovedTo({ m, groupId }: { m: Message; groupId: number }) {
  const { t } = useTranslation("chat");
  const to = m.meta!.moved_to!;
  const thread = sibling(groupId, to.thread);
  const there = useStore((s) => s.groups.find((g) => g.id === thread));
  const [busy, setBusy] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const again = useRef<HTMLButtonElement>(null);
  const undo = () => {
    setBusy(true);
    void getState()
      .api?.undoMove(groupId, m.id)
      .catch((e: unknown) => actions.fail(errorText(e)))
      .finally(() => setBusy(false));
  };
  return (
    <span className="moved">
      {there ? (
        <button type="button" className="moved-link clip" onClick={() => void goTo(thread, to.message)}>
          {t("move.moved", { thread: threadTitle(there) })}
        </button>
      ) : (
        <span>{t("move.gone")}</span>
      )}
      <button type="button" disabled={busy} onClick={undo}>
        {t("move.undo")}
      </button>
      <button
        ref={again}
        type="button"
        aria-haspopup="menu"
        disabled={busy}
        onClick={(e) => setMenu(anchorFromElement(e.currentTarget))}
      >
        {t("move.move")}
      </button>
      {menu && (
        <ContextMenu
          label={t("move.to")}
          items={moveTargets(groupId, m)}
          pos={menu}
          onClose={(refocus) => {
            setMenu(null);
            if (refocus) again.current?.focus({ preventScroll: true });
          }}
        />
      )}
    </span>
  );
}

/** The front desk's question under the message: the threads it may belong to, a new one, or none. */
export function Where({ m, groupId }: { m: Message; groupId: number }) {
  const { t } = useTranslation("chat");
  const { threads, title } = m.meta!.where!;
  const groups = useStore((s) => s.groups);
  const [busy, setBusy] = useState(false);
  const answer = (send: () => Promise<unknown> | undefined) => () => {
    setBusy(true);
    void Promise.resolve(send())
      .catch((e: unknown) => actions.fail(errorText(e)))
      .finally(() => setBusy(false));
  };
  const open = threads.flatMap((id) => groups.find((g) => g.id === sibling(groupId, id) && !g.closed_at) ?? []);
  const label = useId();
  return (
    <>
      <span id={label} className="where-ask">
        {t("move.where")}
      </span>
      <span className="moved where" role="group" aria-labelledby={label}>
        {open.map((g) => (
          <button
            key={g.id}
            type="button"
            className="moved-link clip"
            disabled={busy}
            {...tip(threadTitle(g), { clipped: true })}
            onClick={answer(() => move(groupId, m, g.id))}
          >
            {threadTitle(g)}
          </button>
        ))}
        <button
          type="button"
          disabled={busy}
          {...tip(title ?? undefined)}
          onClick={answer(() => move(groupId, m, null))}
        >
          {t("move.new")}
        </button>
        <button type="button" disabled={busy} onClick={answer(() => getState().api?.stayHere(groupId, m.id))}>
          {t("move.stay")}
        </button>
      </span>
    </>
  );
}

export function MovedFrom({ m, groupId }: { m: Message; groupId: number }) {
  const { t } = useTranslation("chat");
  const from = m.meta?.moved_from;
  const g = useStore((s) => from && s.groups.find((x) => x.id === sibling(groupId, from.thread)));
  if (!from || !g) return null;
  return (
    <span className="moved">
      <button type="button" className="moved-link clip" onClick={() => void goTo(g.id, from.message)}>
        {t("move.from", { thread: threadTitle(g) })}
      </button>
    </span>
  );
}
