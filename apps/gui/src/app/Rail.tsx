// Left rail (design/js/pages/shell.js `rail`): search, the group list with its badges (a decision waiting,
// an @, unread messages), new group; below this computer's groups, each paired computer's under its name;
// settings and the theme switch at the foot.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../design";
import { animate } from "../design/motion";
import type { Group, RemoteHost } from "../lib/api";
import { focusComposer } from "../lib/focus";
import { setPref } from "../lib/prefs";
import { actions, getState, useStore } from "../lib/store";
import { useUpdate } from "../lib/updater";
import { Palette } from "./Palette";
import { isMac } from "./platform";

const MOD = isMac ? "⌘" : "Ctrl";

/** A group's first two characters: its mark in the narrow rail, where names are hidden. */
const short = (name: string) => Array.from(name.trim()).slice(0, 2).join("");

export function Rail() {
  const { t } = useTranslation("app");
  const groups = useStore((s) => s.groups);
  const active = useStore((s) => s.active);
  const view = useStore((s) => s.view);
  const seen = useStore((s) => s.seen);
  const unreadCounts = useStore((s) => s.unread);
  const hosts = useStore((s) => s.hosts);
  const update = useUpdate();
  const [palette, setPalette] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const shown = useRef<number | null>(null);
  const hover = useRef<number | undefined>(undefined);
  useEffect(() => () => clearTimeout(hover.current), []);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (document.querySelector("dialog[open]") || e.altKey || e.shiftKey) return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === "n") {
        e.preventDefault();
        actions.newGroup(true);
      }
      // "/" from anywhere but a text field jumps to the composer
      const target = e.target as HTMLElement | null;
      const editing = target?.closest?.("input, textarea, select, [contenteditable='true']");
      if (e.key === "/" && !mod && !editing && getState().view === "chat") {
        e.preventDefault();
        focusComposer();
      }
      if (mod && e.key === ",") {
        e.preventDefault();
        actions.appSettings(true);
      }
      if (mod && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPalette(true);
      }
      if (mod && e.key === "\\" && getState().active !== null && getState().view === "chat") {
        e.preventDefault();
        actions.togglePanel();
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);

  // Switching groups: the selection's surface slides from the old row to the new one (design flow.js `enter`).
  useLayoutEffect(() => {
    const before = shown.current;
    shown.current = active;
    if (before === null || active === null || before === active || !list.current) return;
    const from = list.current.querySelector<HTMLElement>(`[data-group="${before}"]`);
    const to = list.current.querySelector<HTMLElement>(`[data-group="${active}"]`);
    if (!from || !to) return;
    const above = from.compareDocumentPosition(to) & Node.DOCUMENT_POSITION_FOLLOWING;
    const run = animate(to, [{ translate: above ? "0 -100%" : "0 100%" }, { translate: "none" }], "fade", "ease");
    if (run) (run.effect as KeyframeEffect).pseudoElement = "::before";
  }, [active]);

  const row = (g: Group, away = false) => {
    const here = g.id === active;
    const unread = here ? 0 : (unreadCounts[g.id] ?? 0);
    const waiting = here && view === "chat" ? 0 : (g.waiting ?? 0);
    const mentioned = !here && (g.last_mention_id ?? 0) > (seen[g.id] ?? 0);
    const why = [
      unread > 0 && t("rail.unread", { count: unread }),
      mentioned && t("rail.mentioned"),
      waiting > 0 && t("rail.waiting", { count: waiting }),
    ].filter(Boolean);
    // one badge, the most pressing: a decision, then an @, then the unread count
    const badge =
      waiting > 0 ? (
        <span className="pill need" title={why.join(" · ")}>
          <Icon name="beacon" size={14} />
          {waiting > 1 ? t("rail.decideCount", { count: waiting }) : t("rail.decide")}
        </span>
      ) : mentioned ? (
        // a mention of the boss needs the boss, like a decision: amber; plain unread stays grey
        <span className="pill need" title={why.join(" · ")}>
          @
        </span>
      ) : unread > 0 ? (
        <span className="pill" title={why.join(" · ")}>
          {unread > 99 ? "99+" : unread}
        </span>
      ) : null;
    return (
      <button
        key={g.id}
        data-group={g.id}
        aria-current={here ? "true" : undefined}
        className={`group-row ${here ? "selected" : ""} ${away ? "away" : ""}`}
        title={g.name}
        aria-label={[g.name, ...why].join(" · ")}
        onPointerEnter={(e) => {
          if (e.pointerType === "mouse" && !away) {
            clearTimeout(hover.current);
            hover.current = window.setTimeout(() => actions.prepareGroup(g.id), 80);
          }
        }}
        onPointerLeave={() => clearTimeout(hover.current)}
        onFocus={() => !away && actions.prepareGroup(g.id)}
        onClick={() => void actions.open(g.id)}
      >
        <span className="group-icon">
          <Icon name="folder" size={16} />
        </span>
        <span className="group-short" aria-hidden="true">
          {short(g.name)}
        </span>
        <span className="clip fill">{g.name}</span>
        {badge}
      </button>
    );
  };
  return (
    <aside className="rail">
      {/* the shortcut is announced, and shown in the palette's own hint; not printed in the rail */}
      <button
        className="search"
        aria-keyshortcuts={isMac ? "Meta+K" : "Control+K"}
        title={`${t("rail.search")} · ${MOD} K`}
        onClick={() => setPalette(true)}
      >
        <Icon name="search" size={16} />
        <span className="clip fill">{t("rail.search")}</span>
      </button>
      <div className="rail-content" ref={list}>
        <div className="rail-label spread">
          <span className="clip fill">{t("rail.groups")}</span>
          <button
            className="tool mini"
            title={t("rail.newGroup", { keys: `${MOD} N` })}
            aria-label={t("rail.newGroup", { keys: `${MOD} N` })}
            onClick={() => actions.newGroup(true)}
          >
            <Icon name="plus" size={15} />
          </button>
        </div>
        {groups.filter((g) => g.host === undefined).map((g) => row(g))}
        {hosts
          .filter((h) => h.name)
          .map((h) => (
            <RailHost key={`h${h.id}`} host={h}>
              {groups.filter((g) => g.host === h.id).map((g) => row(g, h.state !== "online"))}
            </RailHost>
          ))}
      </div>
      <div className="spread">
        <button
          className="btn ghost"
          onClick={() => actions.appSettings(true)}
          title={t("rail.settingsKeys", { keys: `${MOD} ,` })}
        >
          <Icon name="dial" size={16} />
          <span className="clip settings-label">{t("rail.settings")}</span>
          {update.kind === "ready" && (
            <span className="update-dot" title={t("rail.updateReady", { version: update.update.version })} />
          )}
        </button>
        <ThemeSwitch />
      </div>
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

/** Flips between the dark and the paper theme, from whichever is on screen (also when following the system). */
function ThemeSwitch() {
  const { t } = useTranslation("app");
  return (
    <button
      className="tool"
      title={t("rail.theme")}
      aria-label={t("rail.theme")}
      onClick={() => setPref("theme", document.documentElement.dataset.theme === "paper" ? "dark" : "paper")}
    >
      <Icon name="theme" size={18} />
    </button>
  );
}

/** A paired computer's heading in the rail, its groups below (greyed while it cannot be reached). */
function RailHost({ host, children }: { host: RemoteHost; children: React.ReactNode }) {
  return (
    <>
      <div className="rail-label host-label line" title={host.address}>
        <HostLabel host={host} />
      </div>
      {children}
    </>
  );
}

/** A paired computer's name, and why it cannot be reached when it cannot (rail heading, group header). */
export function HostLabel({ host }: { host: RemoteHost }) {
  const { t } = useTranslation("app");
  return (
    <>
      <Icon name="link" size={14} />
      <span className="clip">{host.name}</span>
      {host.state !== "online" && (
        <span className="away-state">
          {host.error === "revoked" ? t("rail.hostRevoked") : t(`rail.hostState.${host.state}`)}
        </span>
      )}
    </>
  );
}
