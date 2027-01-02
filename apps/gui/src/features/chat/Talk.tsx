// What members say to each other between two messages for the boss (design/explore/final.html): one
// quiet line with who and the latest words, and all of it in place on a click, by who talks with whom.
import { type MouseEvent, type ReactNode, useState } from "react";
import { flushSync } from "react-dom";
import { useTranslation } from "react-i18next";

import { Avatar, Icon } from "../../design";
import type { Message } from "../../lib/api";
import { chatMessageId } from "../../lib/focus";
import { hhmm, previewText, shownName } from "../../lib/format";
import { exchanges, talkers } from "./rows";

/** The stretches the boss opened, by their first message: a row scrolled out of view is drawn anew. */
const opened = new Set<string>();

export function Talk({
  groupId,
  items,
  names,
  forms,
  hold,
  onToggle,
  children,
}: {
  groupId: number;
  items: Message[];
  names: ReadonlySet<string>;
  forms: Record<string, string>;
  /** Keeps the line where it is while `change` draws. */
  hold: (line: HTMLElement, change: () => void) => void;
  /** Called right after the stretch expands or folds in the DOM. */
  onToggle?: () => void;
  /** Draws one message of it. */
  children: (m: Message) => ReactNode;
}) {
  const { t } = useTranslation(["chat", "common"]);
  const id = `${chatMessageId(groupId, items[0].id)}-talk`;
  const [open, setOpen] = useState(() => opened.has(id));
  const last = items[items.length - 1];
  const who = talkers(items, names);
  const groups = open ? exchanges(items, names) : [];
  const people = (l: string[]) =>
    l.length > 3
      ? t("talk.people", {
          names: l.slice(0, 2).map(shownName).join(t("common:listSeparator")),
          count: l.length - 2,
        })
      : l.map(shownName).join(t("common:listSeparator"));
  const toggle = (e: MouseEvent<HTMLElement>) => {
    if (open) opened.delete(id);
    else opened.add(id);
    // at once: a search or a quote that leads to a message in here looks for it right after the click
    // eslint-disable-next-line @eslint-react/dom-no-flush-sync -- renders folded talk synchronously so jump/search finds the row immediately after click
    const draw = () => flushSync(() => setOpen(!open));
    // (what leads here scrolls by itself)
    if (e.nativeEvent.isTrusted) hold(e.currentTarget, draw);
    else draw();
    onToggle?.();
  };
  return (
    <div className="rp-talk" id={id}>
      <button type="button" className="rp-foldline" aria-expanded={open} onClick={toggle}>
        <span className="rp-stack">
          {who.slice(0, 3).map((n) => (
            <Avatar key={n} form={forms[n]} seed={`${groupId}:${n}`} size="sm" />
          ))}
        </span>
        <span className="rp-foldlabel">{people(who)}</span>
        <span className="rp-foldsub">
          {t("talk.messages", { count: items.length })}
          {!open && (
            <>
              <i className="rp-sep">·</i>
              {who.length > 2 && t("talk.says", { name: shownName(last.sender) })}
              {previewText(last)}
            </>
          )}
        </span>
        <time>{hhmm(last.created_at)}</time>
        <span className="rp-chev">
          <Icon name="chevron-right" size="inline" />
        </span>
      </button>
      {open && (
        <div className="rp-talkbody">
          {groups.map((g) => (
            <section key={g[0].id}>
              {groups.length > 1 && <h4>{people(talkers(g, names))}</h4>}
              {g.map(children)}
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
