// What members say that is not for the boss: their words while they work (one line
// per member between two messages) and their messages to each other (quieter, folded when long).
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useTranslation } from "react-i18next";

import { Avatar, Icon } from "../../design";
import type { Message } from "../../lib/api";
import { chatMessageId } from "../../lib/focus";
import { hhmm, plain, shownName } from "../../lib/format";
import { useStore } from "../../lib/store";
import { FOLD_SPARE, FOLDED } from "./rows";

/** What one member said while working, between two messages: its latest words, all of them on a click. */
export function Asides({
  groupId,
  items,
  form,
  last,
}: {
  groupId: number;
  items: Message[];
  form?: string;
  /** Nothing was said since: the member may still be at it. */
  last: boolean;
}) {
  const { t } = useTranslation("chat");
  const m = items[items.length - 1];
  const live = useStore((s) => last && s.members[groupId]?.find((x) => x.name === m.sender)?.status === "working");
  // the sentences are built once the line is opened: a day's work can hold hundreds in each closed one
  const [open, setOpen] = useState(false);
  return (
    <details
      className="asides"
      id={`${chatMessageId(groupId, items[0].id)}-asides`}
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      {/* on the click, before the line unfolds to the height of what it holds */}
      <summary
        onClick={() => {
          // eslint-disable-next-line @eslint-react/dom-no-flush-sync -- renders folded items synchronously on click so <details> unfolds to full height
          if (!open) flushSync(() => setOpen(true));
        }}
      >
        <Avatar form={form} seed={`${groupId}:${m.sender}`} size="sm" working={live} />
        <b>{shownName(m.sender)}</b>
        <span className="clip aside-latest" key={m.id}>
          {plain(m.text)}
        </span>
        <span className="clip aside-count">{t("aside.said", { count: items.length })}</span>
        {items.length > 1 && <small>{t("aside.earlier", { count: items.length - 1 })}</small>}
        <Icon name="chevron-right" size="inline" />
      </summary>
      {open && (
        <ol>
          {items.map((x) => (
            <li key={x.id}>
              <time>{hhmm(x.created_at)}</time>
              <span>{plain(x.text)}</span>
            </li>
          ))}
        </ol>
      )}
    </details>
  );
}

/** A message between members. `whole`: all of it is asked for (a search hit in it). */
export function Quiet({ text, whole, children }: { text: string; whole: boolean; children: ReactNode }) {
  const { t } = useTranslation("chat");
  const box = useRef<HTMLDivElement>(null);
  // a guess until it is measured: a row drawn tall and folded a moment later would move the list under it
  const [long, setLong] = useState(() => text.length > 300 || text.split("\n").length > 7);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    if (box.current) setLong(box.current.scrollHeight > FOLDED + FOLD_SPARE);
  }, [text]);
  const folded = long && !open && !whole;
  return (
    <>
      <div ref={box} className={`text quiet${folded ? " folded" : ""}`}>
        {children}
      </div>
      {long && !whole && (
        <div className="quiet-more">
          <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
            {t(open ? "aside.fold" : "aside.unfold")}
          </button>
        </div>
      )}
    </>
  );
}
