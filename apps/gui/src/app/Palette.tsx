// Search (Ctrl/⌘ K; design/js/pages/settings.js palette): a dialog titled 搜索 with its close button,
// a field, and one row per match — groups, members, tasks and commands — each with what kind it is.
// The arrow keys move through the rows and Enter opens one.
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../design";
import { actions, EMPTY, groupChanges, useStore } from "../lib/store";
import { Dialog } from "../ui/Dialog";

export function Palette({ onClose, onNew }: { onClose: () => void; onNew: () => void }) {
  const { t } = useTranslation("app");
  const groups = useStore((s) => s.groups);
  const active = useStore((s) => s.active);
  const hasChanges = useStore((s) => !!groupChanges(s, s.active)?.roots.length);
  const members = useStore((s) => (s.active !== null ? (s.members[s.active] ?? EMPTY) : EMPTY));
  const cards = useStore((s) => (s.active !== null ? (s.cards[s.active] ?? EMPTY) : EMPTY));
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const items = useMemo(() => {
    const kind = {
      group: t("palette.kind.group"),
      member: t("palette.kind.member"),
      task: t("palette.kind.task"),
      panel: t("palette.kind.panel"),
      settings: t("palette.kind.settings"),
      command: t("palette.kind.command"),
    };
    const all = [
      ...groups.map((g) => ({
        key: `g${g.id}`,
        icon: "folder",
        label: g.name,
        kind: g.id === active ? t("palette.currentGroup") : kind.group,
        run: () => actions.open(g.id),
      })),
      ...members.map((m) => ({
        key: `m${m.id}`,
        icon: "person",
        label: m.name,
        kind: kind.member,
        run: () => actions.setView("member", m.name),
      })),
      ...cards.map((c) => ({
        key: `c${c.id}`,
        icon: "tasks",
        label: `#${c.id} ${c.title}`,
        kind: kind.task,
        run: () => actions.openCard(c.id),
      })),
      { key: "new", icon: "plus", label: t("newGroup.title"), kind: kind.command, run: onNew },
      {
        key: "settings",
        icon: "dial",
        label: t("palette.settings"),
        kind: kind.settings,
        run: () => actions.appSettings(true),
      },
      ...(active !== null
        ? [
            {
              key: "chat",
              icon: "chat",
              label: t("palette.chat"),
              kind: kind.command,
              run: () => actions.setView("chat"),
            },
            {
              key: "tasks",
              icon: "tasks",
              label: t("palette.tasks"),
              kind: kind.panel,
              run: () => actions.showTab("tasks"),
            },
            {
              key: "changes",
              icon: "branch",
              label: t("palette.changes"),
              kind: kind.panel,
              run: () => actions.showChanges(),
            },
            {
              key: "files",
              icon: "folder",
              label: t("palette.files"),
              kind: kind.panel,
              run: () => actions.showTab("files"),
            },
            {
              key: "set",
              icon: "dial",
              label: t("palette.groupSettings"),
              kind: kind.settings,
              run: () => actions.openSettings(),
            },
          ]
        : []),
    ];
    const available = all.filter((item) => item.key !== "changes" || hasChanges);
    const term = q.trim().toLowerCase();
    return term
      ? available.filter((i) => i.label.toLowerCase().includes(term) || i.kind.toLowerCase().includes(term))
      : available;
  }, [q, groups, members, cards, active, hasChanges, onNew, t]);
  const idx = items.length ? Math.min(sel, items.length - 1) : 0;
  // the row picked with the keyboard stays in view
  useLayoutEffect(() => {
    list.current?.querySelectorAll<HTMLElement>(".palette-entry")[idx]?.scrollIntoView({ block: "nearest" });
  }, [idx, items.length]);
  const run = (i: number) => {
    const it = items[i];
    if (it) {
      onClose();
      void it.run();
    }
  };
  return (
    <Dialog title={t("rail.search")} onClose={onClose}>
      <div className="palette">
        <input
          className="input"
          autoFocus
          value={q}
          placeholder={t("palette.placeholder")}
          aria-label={t("rail.search")}
          role="combobox"
          aria-expanded="true"
          aria-controls="palette-list"
          aria-activedescendant={items[idx] ? `palette-${items[idx].key}` : undefined}
          onChange={(e) => {
            setQ(e.target.value);
            setSel(0);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
            if (!items.length) return;
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setSel(Math.min(idx + 1, items.length - 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setSel(Math.max(idx - 1, 0));
            } else if (e.key === "Enter") {
              e.preventDefault();
              run(idx);
            }
          }}
        />
        <div id="palette-list" className="palette-list" role="listbox" ref={list}>
          {items.map((it, i) => (
            <button
              key={it.key}
              id={`palette-${it.key}`}
              type="button"
              role="option"
              tabIndex={-1}
              aria-selected={i === idx}
              className={`palette-entry ${i === idx ? "on" : ""}`}
              onMouseEnter={() => setSel(i)}
              onClick={() => run(i)}
            >
              <Icon name={it.icon} size={16} />
              <span className="clip">{it.label}</span>
              <small>{it.kind}</small>
            </button>
          ))}
          {!items.length && <small className="palette-none">{t("palette.noMatch")}</small>}
        </div>
      </div>
    </Dialog>
  );
}
