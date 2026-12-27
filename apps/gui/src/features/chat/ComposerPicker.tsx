// Mention (@) and task (#) completion picker above the composer.
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, Icon, Pips } from "../../design";
import { STATUS_STAGE } from "../../design/helpers";
import type { Card } from "../../lib/api";
import { besideName, shownName, titleMatches } from "../../lib/format";
import type { Teammate } from "../../lib/store";
import { leavesAsCopy } from "../../ui/leaveMenu";

export interface PickerMenu {
  kind: "@" | "#";
  q: string;
  start: number;
  sel: number;
}

export interface PickerItem {
  key: string;
  word: string;
  node: ReactNode;
}

export function usePickerItems(
  menu: PickerMenu | null,
  members: Teammate[],
  cards: Card[],
  forms: Record<string, string>,
  groupId: number,
): PickerItem[] {
  const { t } = useTranslation("chat");
  if (!menu) return [];
  const byCardId = menu.kind === "#" && /^(?:card-?)?\d*$/.test(menu.q);
  if (menu.kind === "@") {
    return [...members, { name: "all", role: t("composer.everyone"), id: -1 } as unknown as Teammate]
      // (a title finds everyone who has it; what goes into the text is the member's own name)
      .filter((m) => m.name.toLowerCase().includes(menu.q) || titleMatches(m, menu.q))
      .sort((a, b) => Number(b.name.toLowerCase().startsWith(menu.q)) - Number(a.name.toLowerCase().startsWith(menu.q)))
      .map((m) => ({
        key: m.name,
        word: m.name,
        node: (
          <>
            {m.id > 0 ? (
              <Avatar form={forms[m.name]} seed={`${groupId}:${m.name}`} size="sm" />
            ) : (
              <span className="av av--sm av--all">
                <Icon name="team" size={14} />
              </span>
            )}
            <b>{shownName(m.name)}</b>
            <small className="clip">{besideName(m)}</small>
            {m.status === "working" && <small className="picker-right picker-busy">{t("composer.busy")}</small>}
          </>
        ),
      }));
  }
  return cards
    .filter(
      (c) =>
        c.status !== "done" &&
        ((byCardId && String(c.id).startsWith(menu.q.replace(/^card-?/, ""))) ||
          c.title.toLowerCase().includes(menu.q)),
    )
    .map((c) => ({
      key: String(c.id),
      word: String(c.id),
      node: (
        <>
          <small className="picker-id">#{c.id}</small>
          <b className="clip">{c.title}</b>
          <span className="picker-right">
            <Pips stage={STATUS_STAGE[c.status]} bare />
          </span>
        </>
      ),
    }));
}

export function ComposerPicker({
  kind,
  items,
  sel,
  onHover,
  onPick,
}: {
  kind: "@" | "#";
  items: PickerItem[];
  sel: number;
  onHover: (index: number) => void;
  onPick: (index: number) => void;
}) {
  const { t } = useTranslation("chat");
  const list = useRef<HTMLDivElement>(null);
  const [pickerMoreBelow, setPickerMoreBelow] = useState(false);
  // the selected row stays in view while the arrows move through a long list; a menu that just
  // opened shows its first row already, and scrolling it into view then forced a layout (#card-498)
  const shownSel = useRef(-1);
  const syncPickerFade = () => {
    const el = list.current;
    const more = !!el && el.scrollHeight - el.clientHeight - el.scrollTop > 2;
    setPickerMoreBelow((prev) => (prev === more ? prev : more));
  };
  useLayoutEffect(() => {
    const opened = shownSel.current < 0;
    shownSel.current = sel;
    if (!opened) list.current?.children[sel]?.scrollIntoView({ block: "nearest" });
    syncPickerFade();
  }, [sel, items.length]);

  return (
    <div className="picker" ref={leavesAsCopy}>
      <div className="picker-head" aria-hidden>
        {kind === "@" ? t("composer.menuMention") : t("composer.menuCard")}
      </div>
      <div
        className="picker-list"
        role="listbox"
        aria-label={kind === "@" ? t("composer.menuMention") : t("composer.menuCard")}
        data-more-below={pickerMoreBelow || undefined}
        onScroll={syncPickerFade}
        ref={list}
      >
        {items.map((it, i) => (
          <div
            key={it.key}
            role="option"
            tabIndex={-1}
            aria-selected={i === sel}
            className={`picker-item ${i === sel ? "on" : ""}`}
            onMouseEnter={() => onHover(i)}
            onMouseDown={(e) => {
              e.preventDefault();
              onPick(i);
            }}
          >
            {it.node}
          </div>
        ))}
      </div>
    </div>
  );
}
