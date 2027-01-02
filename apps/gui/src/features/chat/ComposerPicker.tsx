// Mention (@) and task (#) completion picker above the composer.
import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, Icon, Pips } from "../../design";
import { STATUS_STAGE } from "../../design/helpers";
import { besideName, shownName } from "../../lib/format";
import { leavesAsCopy } from "../../ui/leaveMenu";
import type { PickerEntry } from "./composerTokens";

export function ComposerPicker({
  kind,
  items,
  forms,
  groupId,
  sel,
  onHover,
  onPick,
}: {
  kind: "@" | "#";
  items: PickerEntry[];
  forms: Record<string, string>;
  groupId: number;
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
            {it.kind === "@" ? (
              <>
                {it.member.id > 0 ? (
                  <Avatar form={forms[it.member.name]} seed={`${groupId}:${it.member.name}`} size="sm" />
                ) : (
                  <span className="av av--sm av--all">
                    <Icon name="team" size="inline" />
                  </span>
                )}
                <b>{shownName(it.member.name)}</b>
                <small className="clip">{besideName(it.member)}</small>
                {it.member.status === "working" && (
                  <small className="picker-right picker-busy">{t("composer.busy")}</small>
                )}
              </>
            ) : (
              <>
                <small className="picker-id">#{it.card.id}</small>
                <b className="clip">{it.card.title}</b>
                <span className="picker-right">
                  <Pips stage={STATUS_STAGE[it.card.status]} bare />
                </span>
              </>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
