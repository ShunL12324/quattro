// Command palette (Ctrl/⌘ K): groups, members, tasks and commands.
import { useLayoutEffect, useMemo, useRef, useState } from "react";

import { Icon } from "../design";
import { actions, EMPTY, useStore } from "../lib/store";
import { DialogLayer } from "../ui/Dialog";
import { Key, type KeyName } from "../ui/Key";
import { isMac } from "./platform";
export function Palette({ onClose, onNew }: { onClose: () => void; onNew: () => void }) {
  const groups = useStore((s) => s.groups);
  const active = useStore((s) => s.active);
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
        hint: g.id === active ? "当前群" : "切换到群",
        run: () => actions.open(g.id),
      })),
      ...members.map((m) => ({
        key: `m${m.id}`,
        icon: "person",
        label: `@${m.name}`,
        hint: m.role || (m.is_lead ? "负责人 · 成员" : "打开成员"),
        run: () => actions.setView("member", m.name),
      })),
      ...cards.map((c) => ({
        key: `c${c.id}`,
        icon: "tasks",
        label: `#${c.id} ${c.title}`,
        hint: "打开任务",
        run: () => actions.openCard(c.id),
      })),
      {
        key: "new",
        icon: "plus",
        label: "新建群",
        hint: "",
        keys: [isMac ? "⌘" : "Ctrl", "N"] as KeyName[],
        run: onNew,
      },
      {
        key: "settings",
        icon: "dial",
        label: "设置",
        hint: "更新 · 外观 · 引擎",
        keys: [isMac ? "⌘" : "Ctrl", ","] as KeyName[],
        run: () => actions.appSettings(true),
      },
      ...(active !== null
        ? [
            { key: "chat", icon: "chat", label: "对话", hint: "", run: () => actions.setView("chat") },
            { key: "tasks", icon: "tasks", label: "任务", hint: "侧栏 · 任务卡", run: () => actions.showTab("tasks") },
            {
              key: "changes",
              icon: "branch",
              label: "改动",
              hint: "侧栏 · 团队改了哪些文件",
              run: () => actions.showChanges(),
            },
            {
              key: "files",
              icon: "folder",
              label: "文件",
              hint: "侧栏 · 项目文件",
              run: () => actions.showTab("files"),
            },
            { key: "set", icon: "dial", label: "群设置", hint: "侧栏", run: () => actions.openSettings() },
          ]
        : []),
    ];
    const t = q.trim().toLowerCase();
    return t ? all.filter((i) => i.label.toLowerCase().includes(t) || i.hint.toLowerCase().includes(t)) : all;
  }, [q, groups, members, cards, active, onNew]);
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
    <DialogLayer title="搜索" palette onClose={onClose}>
      <div className="palette pop-in">
        <div className="palette-input">
          <Icon name="search" size={16} />
          <input
            autoFocus
            value={q}
            placeholder="搜索群、成员、任务，或输入命令"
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
          {!items.length && <div className="panel-quiet">没有匹配的结果</div>}
        </div>
        {/* how the list is driven, for the keyboard */}
        <div className="palette-foot t4">
          <Key k="↑↓" /> 选择
          <Key k="↵" /> 打开
          <Key k="Esc" /> 关闭
        </div>
      </div>
    </DialogLayer>
  );
}
