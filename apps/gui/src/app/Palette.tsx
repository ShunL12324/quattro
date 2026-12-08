// Command palette (Ctrl/⌘ K): groups, members, tasks and commands.
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../design";
import { roleLabel } from "../lib/format";
import { actions, EMPTY, groupChanges, useStore } from "../lib/store";
import { DialogLayer } from "../ui/Dialog";
import { Key, type KeyName } from "../ui/Key";
import { isMac } from "./platform";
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
    const all = [
      ...groups.map((g) => ({
        key: `g${g.id}`,
        icon: "chat",
        label: g.name,
        hint: g.id === active ? t("palette.currentGroup") : t("palette.switchGroup"),
        run: () => actions.open(g.id),
      })),
      ...members.map((m) => ({
        key: `m${m.id}`,
        icon: "person",
        label: `@${m.name}`,
        hint: roleLabel(m) || t("palette.openMember"),
        run: () => actions.setView("member", m.name),
      })),
      ...cards.map((c) => ({
        key: `c${c.id}`,
        icon: "tasks",
        label: `#${c.id} ${c.title}`,
        hint: t("palette.openTask"),
        run: () => actions.openCard(c.id),
      })),
      {
        key: "new",
        icon: "plus",
        label: t("newGroup.title"),
        hint: "",
        keys: [isMac ? "⌘" : "Ctrl", "N"] satisfies KeyName[],
        run: onNew,
      },
      {
        key: "settings",
        icon: "dial",
        label: t("palette.settings"),
        hint: t("palette.settingsHint"),
        keys: [isMac ? "⌘" : "Ctrl", ","] satisfies KeyName[],
        run: () => actions.appSettings(true),
      },
      ...(active !== null
        ? [
            { key: "chat", icon: "chat", label: t("palette.chat"), hint: "", run: () => actions.setView("chat") },
            {
              key: "tasks",
              icon: "tasks",
              label: t("palette.tasks"),
              hint: t("palette.tasksHint"),
              run: () => actions.showTab("tasks"),
            },
            {
              key: "changes",
              icon: "branch",
              label: t("palette.changes"),
              hint: t("palette.changesHint"),
              run: () => actions.showChanges(),
            },
            {
              key: "files",
              icon: "folder",
              label: t("palette.files"),
              hint: t("palette.filesHint"),
              run: () => actions.showTab("files"),
            },
            {
              key: "set",
              icon: "dial",
              label: t("palette.groupSettings"),
              hint: t("palette.panel"),
              run: () => actions.openSettings(),
            },
          ]
        : []),
    ];
    const available = all.filter((item) => item.key !== "changes" || hasChanges);
    const term = q.trim().toLowerCase();
    return term
      ? available.filter((i) => i.label.toLowerCase().includes(term) || i.hint.toLowerCase().includes(term))
      : available;
  }, [q, groups, members, cards, active, hasChanges, onNew, t]);
  const idx = items.length ? Math.min(sel, items.length - 1) : 0;
  useLayoutEffect(() => {
    const row = list.current?.querySelectorAll<HTMLElement>(".palette-item")[idx];
    const box = list.current;
    if (!row || !box) return;
    if (row.offsetTop < box.scrollTop) box.scrollTop = row.offsetTop;
    else if (row.offsetTop + row.offsetHeight > box.scrollTop + box.clientHeight)
      box.scrollTop = row.offsetTop + row.offsetHeight - box.clientHeight;
  }, [idx, items.length]);
  const run = (i: number) => {
    const it = items[i];
    if (it) {
      onClose();
      void it.run();
    }
  };
  return (
    <DialogLayer title={t("rail.search")} palette onClose={onClose}>
      <div className="palette pop-in">
        <div className="palette-input">
          <Icon name="search" size={16} />
          <input
            autoFocus
            value={q}
            placeholder={t("palette.placeholder")}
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
              } else if (e.key === "Home") {
                e.preventDefault();
                setSel(0);
              } else if (e.key === "End") {
                e.preventDefault();
                setSel(items.length - 1);
              } else if (e.key === "Enter") {
                e.preventDefault();
                run(idx);
              }
            }}
          />
        </div>
        <div className="palette-list" role="listbox" ref={list}>
          {items.map((it, i) => (
            <div
              key={it.key}
              role="option"
              aria-selected={i === idx}
              className={`palette-item ${i === idx ? "on" : ""}`}
              onMouseEnter={() => setSel(i)}
              onMouseDown={(e) => {
                e.preventDefault();
                run(i);
              }}
            >
              <Icon name={it.icon} size={16} />
              <span className="grow">{it.label}</span>
              {it.hint && <span className="palette-hint t4 small">{it.hint}</span>}
              {"keys" in it && it.keys && (
                <span className="palette-keys">
                  {it.keys.map((k) => (
                    <Key key={k} k={k} />
                  ))}
                </span>
              )}
            </div>
          ))}
          {!items.length && <div className="panel-quiet">{t("palette.noMatch")}</div>}
        </div>
        {/* how the list is driven, for the keyboard */}
        <div className="palette-foot t4">
          <Key k="↑↓" /> {t("palette.keys.select")}
          <Key k="↵" /> {t("palette.keys.open")}
          <Key k="Esc" /> {t("palette.keys.close")}
        </div>
      </div>
    </DialogLayer>
  );
}
