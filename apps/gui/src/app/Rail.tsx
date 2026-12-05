// Left rail: search, the group list with unread / @ / decision counts, new group.
import { useEffect, useRef, useState } from "react";

import { Icon } from "../design";
import { groupMark } from "../design/helpers";
import { actions, getState, useStore } from "../lib/store";
import { Key } from "../ui/Key";
import { NewGroup } from "./NewGroup";
import { Palette } from "./Palette";
import { isMac } from "./platform";
export function Rail() {
  const groups = useStore((s) => s.groups);
  const active = useStore((s) => s.active);
  const seen = useStore((s) => s.seen);
  const [creating, setCreating] = useState(false);
  const [palette, setPalette] = useState(false);
  const hl = useRef<HTMLDivElement>(null);
  const shown = useRef(false);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (document.querySelector("dialog[open]") || e.altKey || e.shiftKey) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPalette(true);
      }
      if ((e.ctrlKey || e.metaKey) && e.key === "\\" && getState().active !== null && getState().view === "chat") {
        e.preventDefault();
        actions.togglePanel();
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);

  const enter = (el: HTMLElement) => {
    if (!hl.current) return;
    hl.current.style.transition = shown.current
      ? "transform 260ms cubic-bezier(.2,.9,.3,1), opacity 80ms"
      : "opacity 80ms";
    hl.current.style.transform = `translateY(${el.offsetTop}px)`;
    hl.current.style.opacity = "1";
    shown.current = true;
  };
  return (
    <aside className="rail">
      <button className="rail-search" onClick={() => setPalette(true)}>
        <Icon name="search" size={16} />
        <span className="grow">搜索</span>
        <Key k={isMac ? "⌘" : "Ctrl"} />
        <Key k="K" />
      </button>
      <div className="rail-head">
        <span className="label">
          <i>01</i>群
        </span>
        <button className="icon-btn icon-btn--sm" title="新建群" onClick={() => setCreating(true)}>
          <Icon name="plus" size={14} />
        </button>
      </div>
      <div
        className="rail-list"
        onPointerLeave={() => {
          shown.current = false;
          if (hl.current) hl.current.style.opacity = "0";
        }}
      >
        <div className="rail-hl" ref={hl} />
        {groups.map((g) => {
          const unread = g.id !== active && (g.last_message_id ?? 0) > (seen[g.id] ?? 0);
          const waiting = g.waiting ?? 0;
          const mentioned = g.id !== active && (g.last_mention_id ?? 0) > (seen[g.id] ?? 0);
          return (
            <button
              key={g.id}
              aria-current={g.id === active ? "true" : undefined}
              className={`rail-item ${g.id === active ? "on" : ""} ${unread ? "unread" : ""}`}
              onPointerEnter={(e) => enter(e.currentTarget)}
              onClick={() => void actions.open(g.id)}
            >
              <span className="gm">{groupMark(g.name)}</span>
              <span className="nm">{g.name}</span>
              {waiting > 0 ? (
                <span className="count count--needs" title={`${waiting} 件待你决定`}>
                  {waiting}
                </span>
              ) : mentioned ? (
                <span className="count count--at" title="有人 @ 你">
                  @
                </span>
              ) : unread ? (
                <span className="count dot" />
              ) : null}
            </button>
          );
        })}
      </div>
      {creating && <NewGroup onClose={() => setCreating(false)} />}
      {palette && (
        <Palette
          onClose={() => setPalette(false)}
          onNew={() => {
            setPalette(false);
            setCreating(true);
          }}
        />
      )}
    </aside>
  );
}
