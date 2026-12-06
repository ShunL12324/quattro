// Left rail: search, the group list with unread / @ / decision counts, new group.
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../design";
import { groupMark } from "../design/helpers";
import { focusComposer } from "../lib/focus";
import { actions, getState, useStore } from "../lib/store";
import { useUpdate } from "../lib/updater";
import { Key } from "../ui/Key";
import { Palette } from "./Palette";
import { isMac } from "./platform";
export function Rail() {
  const { t } = useTranslation("app");
  const groups = useStore((s) => s.groups);
  const active = useStore((s) => s.active);
  const view = useStore((s) => s.view);
  const seen = useStore((s) => s.seen);
  const update = useUpdate();
  const [palette, setPalette] = useState(false);
  const hl = useRef<HTMLDivElement>(null);
  const shown = useRef(false);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (document.querySelector("dialog[open]") || e.altKey || e.shiftKey) return;
      if (
        (e.ctrlKey || e.metaKey) &&
        !e.shiftKey &&
        !e.altKey &&
        e.key.toLowerCase() === "n" &&
        !document.querySelector("dialog[open]")
      ) {
        e.preventDefault();
        actions.newGroup(true);
      }
      // "/" from anywhere but a text field jumps to the composer
      const t = e.target as HTMLElement | null;
      const editing = t?.closest?.("input, textarea, select, [contenteditable='true']");
      if (
        e.key === "/" &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        !editing &&
        getState().view === "chat" &&
        !document.querySelector("dialog[open]")
      ) {
        e.preventDefault();
        focusComposer();
      }
      if ((e.ctrlKey || e.metaKey) && e.key === ",") {
        e.preventDefault();
        actions.appSettings(true);
      }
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
        <span className="grow">{t("rail.search")}</span>
        <Key k={isMac ? "⌘" : "Ctrl"} />
        <Key k="K" />
      </button>
      <div className="rail-head">
        <span className="label">
          <i>01</i>
          {t("rail.groups")}
        </span>
        <button
          className="icon-btn icon-btn--sm"
          title={t("rail.newGroup", { keys: `${isMac ? "⌘" : "Ctrl"} N` })}
          onClick={() => actions.newGroup(true)}
        >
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
              {waiting > 0 && (g.id !== active || view !== "chat") ? (
                <span className="count count--needs" title={t("rail.waiting", { count: waiting })}>
                  {waiting}
                </span>
              ) : mentioned ? (
                <span className="count count--at" title={t("rail.mentioned")}>
                  @
                </span>
              ) : unread ? (
                <span className="count dot" />
              ) : null}
            </button>
          );
        })}
      </div>
      <button
        className="rail-foot"
        onClick={() => actions.appSettings(true)}
        title={t("rail.settingsKeys", { keys: `${isMac ? "⌘" : "Ctrl"} ,` })}
      >
        <Icon name="dial" size={16} />
        <span className="grow">{t("rail.settings")}</span>
        {update.kind === "ready" && (
          <span className="rail-foot-dot" title={t("rail.updateReady", { version: update.update.version })} />
        )}
      </button>
      {palette && (
        <Palette
          onClose={() => setPalette(false)}
          onNew={() => {
            setPalette(false);
            actions.newGroup(true);
          }}
        />
      )}
    </aside>
  );
}
