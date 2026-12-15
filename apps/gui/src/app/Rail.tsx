// Left rail (Silver 40926a7 hosts.js/workspace.js): search, 待我决定 entry with real waiting count,
// collapsible machine-sectioned group list (this computer first with +, paired computers below
// without +), update row only when an update exists, paired computers link, and user row with
// theme switch and settings. Manual collapse and <=965px auto-collapse share one `.compact` mode.
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, GroupMark, Icon } from "../design";
import { animate } from "../design/motion";
import type { Group, RemoteHost } from "../lib/api";
import { focusComposer } from "../lib/focus";
import { setPref } from "../lib/prefs";
import { actions, getState, useStore } from "../lib/store";
import { installUpdate, useUpdate } from "../lib/updater";
import { tip } from "../ui/tooltip";
import { Palette } from "./Palette";
import { isMac } from "./platform";

const MOD = isMac ? "⌘" : "Ctrl";

export function Rail({ onOpenInbox }: { onOpenInbox: () => void }) {
  const { t } = useTranslation(["app", "common"]);
  const groups = useStore((s) => s.groups);
  const groupsLoaded = useStore((s) => s.groupsLoaded);
  const active = useStore((s) => s.active);
  const view = useStore((s) => s.view);
  const seen = useStore((s) => s.seen);
  const unreadCounts = useStore((s) => s.unread);
  const hosts = useStore((s) => s.hosts);
  const update = useUpdate();
  const [palette, setPalette] = useState(false);
  const [collapsedMachines, setCollapsedMachines] = useState<Set<string>>(() => new Set());
  const list = useRef<HTMLElement>(null);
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
      if (mod && e.key === "\\" && getState().active !== null) {
        e.preventDefault();
        actions.togglePanel();
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);

  // Switching groups: the selection's surface slides from the old row to the new one.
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

  const toggleMachine = (key: string) =>
    setCollapsedMachines((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const totalWaiting = groups.reduce((sum, g) => sum + (g.waiting ?? 0), 0);
  const localGroups = groups.filter((g) => g.host === undefined);
  const remoteHosts = hosts.filter((h) => h.name);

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
        <span className="pill need" {...tip(why.join(" · "))}>
          <Icon name="beacon" size={13} />
          {waiting > 1 ? t("rail.decideCount", { count: waiting }) : t("rail.decide")}
        </span>
      ) : mentioned ? (
        <span className="pill need" {...tip(why.join(" · "))}>
          @
        </span>
      ) : unread > 0 ? (
        <span className="pill" {...tip(why.join(" · "))}>
          {unread > 99 ? "99+" : unread}
        </span>
      ) : null;
    return (
      <button
        key={g.id}
        type="button"
        data-group={g.id}
        aria-current={here ? "page" : undefined}
        className={`group-row nav-row ${here ? "selected chosen" : ""} ${away ? "away" : ""}`}
        {...tip(g.name, { clipped: true })}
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
        <GroupMark id={g.id} />
        <span className="wide clip fill">{g.name}</span>
        {badge}
      </button>
    );
  };

  const hasUpdateRow = update.kind === "ready" || update.kind === "downloading" || update.kind === "restarting";
  const updateLabel =
    update.kind === "restarting"
      ? t("update.restarting")
      : update.kind === "downloading"
        ? update.percent === null
          ? t("update.downloading")
          : t("update.downloadingPercent", { percent: update.percent })
        : update.kind === "ready"
          ? t("rail.updateReady", { version: update.update.version })
          : "";

  return (
    <aside className="rail">
      <button
        type="button"
        className="search search-trigger nav-row"
        aria-keyshortcuts={isMac ? "Meta+K" : "Control+K"}
        {...tip(`${t("rail.search")} · ${MOD} K`)}
        onClick={() => setPalette(true)}
      >
        <Icon name="search" size={18} />
        <span className="wide clip fill">{t("rail.search")}</span>
        <span className="wide search-keys">{`${MOD} K`}</span>
      </button>

      <button
        type="button"
        className={`inbox nav-row ${totalWaiting > 0 ? "has-pending" : ""}`}
        {...tip(
          totalWaiting > 0 ? `${t("rail.inbox")} · ${t("rail.waiting", { count: totalWaiting })}` : t("rail.inbox"),
        )}
        onClick={onOpenInbox}
      >
        <Icon name="inbox" size={18} />
        <span className="wide clip fill">{t("rail.inbox")}</span>
        {totalWaiting > 0 && <span className="counter pending">{totalWaiting > 99 ? "99+" : totalWaiting}</span>}
      </button>

      <nav className="rail-content machine-list" aria-label={t("rail.machineList")} ref={list}>
        <MachineSection
          id="local"
          name={t("rail.thisComputer")}
          connection="local"
          title={t("rail.thisComputer")}
          collapsed={collapsedMachines.has("local")}
          onToggle={() => toggleMachine("local")}
          onAdd={() => actions.newGroup(true)}
          addLabel={t("rail.newGroup", { keys: `${MOD} N` })}
          emptyText={groupsLoaded ? t("rail.noGroups") : undefined}
        >
          {localGroups.map((g) => row(g))}
        </MachineSection>

        {remoteHosts.map((h) => {
          const stateText = h.error === "revoked" ? t("rail.hostRevoked") : t(`rail.hostState.${h.state}`);
          const connection =
            h.state === "online"
              ? "connected"
              : h.state === "connecting" || h.state === "waiting_approval"
                ? "reconnecting"
                : "offline";
          return (
            <MachineSection
              key={`h${h.id}`}
              id={`h${h.id}`}
              name={h.name}
              connection={connection}
              statusLabel={stateText}
              title={`${h.name} · ${stateText} · ${h.address}`}
              collapsed={collapsedMachines.has(`h${h.id}`)}
              onToggle={() => toggleMachine(`h${h.id}`)}
            >
              {groups.filter((g) => g.host === h.id).map((g) => row(g, h.state !== "online"))}
            </MachineSection>
          );
        })}
      </nav>

      <div className="rail-foot">
        {hasUpdateRow && (
          <button
            type="button"
            className="nav-row rail-util update-row"
            disabled={update.kind !== "ready"}
            {...tip(updateLabel)}
            onClick={() => {
              if (update.kind === "ready") void installUpdate(update.update);
            }}
          >
            <Icon name="update" size={18} />
            <span className="wide clip fill">{updateLabel}</span>
            {update.kind === "ready" && (
              <span className="wide">
                <Icon name="chevron-right" size={12} />
              </span>
            )}
          </button>
        )}

        <button
          type="button"
          className="nav-row rail-util"
          {...tip(t("rail.pairedComputers"))}
          onClick={() => actions.appSettings("remote")}
        >
          <Icon name="remote" size={18} />
          <span className="wide clip fill">{t("rail.pairedComputers")}</span>
        </button>

        <div className="user-row">
          <span className="user-id wide">
            <Avatar seed="boss" size="sm" />
            <span className="clip fill">{t("common:role.you")}</span>
          </span>
          <ThemeSwitch />
          <button
            type="button"
            className="ib mini rail-settings-btn"
            aria-label={t("rail.settings")}
            {...tip(t("rail.settingsKeys", { keys: `${MOD} ,` }))}
            onClick={() => actions.appSettings(true)}
          >
            <Icon name="dial" size={18} />
            {update.kind === "ready" && <span className="update-dot" aria-hidden="true" />}
          </button>
        </div>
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

/** One computer's collapsible group section in the rail (single-line header per #7387). */
function MachineSection({
  id,
  name,
  connection,
  statusLabel,
  title,
  collapsed,
  onToggle,
  onAdd,
  addLabel,
  emptyText,
  children,
}: {
  id: string;
  name: string;
  connection: "local" | "connected" | "reconnecting" | "offline";
  statusLabel?: string;
  title: string;
  collapsed: boolean;
  onToggle: () => void;
  onAdd?: () => void;
  addLabel?: string;
  emptyText?: string;
  children: React.ReactNode[];
}) {
  const regionId = useId();
  return (
    <section className="machine" data-machine={id} data-connection={connection} aria-label={title}>
      <div className="machine-bar">
        <button
          type="button"
          className="machine-toggle"
          aria-expanded={!collapsed}
          aria-controls={regionId}
          aria-label={title}
          {...tip(title)}
          onClick={onToggle}
        >
          <span className="machine-caret center" aria-hidden="true">
            <Icon name="chevron-down" size={12} />
          </span>
          <span className="machine-copy wide">
            {connection !== "local" && <span className="machine-status" aria-label={statusLabel} />}
            <span className="machine-name clip">{name}</span>
          </span>
        </button>
        {onAdd && addLabel && (
          <button
            type="button"
            className="ib mini machine-add wide"
            aria-label={addLabel}
            {...tip(addLabel)}
            onClick={onAdd}
          >
            <Icon name="plus" size={15} />
          </button>
        )}
      </div>
      <div id={regionId} className="machine-groups" hidden={collapsed}>
        {children.length ? children : emptyText ? <small className="machine-empty wide">{emptyText}</small> : null}
      </div>
    </section>
  );
}

/** Flips between the dark and the paper theme, from whichever is on screen (also when following the system). */
function ThemeSwitch() {
  const { t } = useTranslation("app");
  return (
    <button
      type="button"
      className="ib mini"
      {...tip(t("rail.theme"))}
      aria-label={t("rail.theme")}
      onClick={() => setPref("theme", document.documentElement.dataset.theme === "paper" ? "dark" : "paper")}
    >
      <Icon name="theme" size={18} />
    </button>
  );
}

/** A paired computer's name, and why it cannot be reached when it cannot (group header / remote). */
export function HostLabel({ host }: { host: RemoteHost }) {
  const { t } = useTranslation("app");
  const tone =
    host.state === "online"
      ? "connected"
      : host.state === "connecting" || host.state === "waiting_approval"
        ? "reconnecting"
        : "offline";
  const label = host.error === "revoked" ? t("rail.hostRevoked") : t(`rail.hostState.${host.state}`);
  return (
    <>
      <span className={`host-icon ${tone}`} aria-hidden="true">
        <Icon name="remote" size={14} />
      </span>
      <span className="clip">{host.name}</span>
      <span className={`host-status ${tone}`}>{label}</span>
    </>
  );
}
