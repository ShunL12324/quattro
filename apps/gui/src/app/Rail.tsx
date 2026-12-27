// Left rail (Silver 40926a7 hosts.js/workspace.js): search, 待我决定 entry with real waiting count,
// collapsible machine-sectioned group list (this computer first with +, paired computers below
// without +), update row only when an update exists, and user row with settings. Manual collapse and <=965px auto-collapse share one `.compact` mode.
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, GroupMark, Icon } from "../design";
import { animate } from "../design/motion";
import { QuotaChip } from "../features/quota/Quota";
import { errorText, type Group, inTauri, type RemoteHost } from "../lib/api";
import { focusComposer } from "../lib/focus";
import { isMac } from "../lib/platform";
import { prepares } from "../lib/prepare";
import { reveal } from "../lib/reveal";
import { actions, getState, threadToOpen, useStore } from "../lib/store";
import { mainOf, projectOf, threadsOf, threadsOn } from "../lib/threads";
import { installUpdate, useUpdate } from "../lib/updater";
import { type Action, ContextMenu } from "../ui/Actions";
import { anchorFromElement, isContextMenuKey } from "../ui/contextMenu";
import { tip } from "../ui/tooltip";
import { Unfold } from "../ui/Unfold";
import { Palette } from "./Palette";
import { PauseRow } from "./PauseRow";

const MOD = isMac ? "⌘" : "Ctrl";

export function Rail({ onOpenInbox }: { onOpenInbox: () => void }) {
  const { t } = useTranslation(["app", "common"]);
  const api = useStore((s) => s.api);
  const groups = useStore((s) => s.groups);
  const groupsLoaded = useStore((s) => s.groupsLoaded);
  const active = useStore((s) => s.active);
  const schedulesOpen = useStore((s) => s.schedulesOpen);
  const timedSchedules = useStore((s) => s.schedules.filter((w) => w.due_at !== null).length);
  const seen = useStore((s) => s.seen);
  const unreadCounts = useStore((s) => s.unread);
  const hosts = useStore((s) => s.hosts);
  const update = useUpdate();
  const [palette, setPalette] = useState(false);
  const [collapsedMachines, setCollapsedMachines] = useState<Set<string>>(() => new Set());
  const [groupMenu, setGroupMenu] = useState<{
    groupId: number;
    away: boolean;
    pos: { x: number; y: number };
    returnEl: HTMLButtonElement | null;
  } | null>(null);
  const [renamingId, setRenamingId] = useState<number | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [renameErr, setRenameErr] = useState<string | null>(null);
  const [renamingBusy, setRenamingBusy] = useState(false);
  const list = useRef<HTMLElement>(null);
  const shown = useRef<number | null>(null);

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
      if (e.key === "/" && !mod && !editing) {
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
      if (mod && e.key === "\\" && getState().active !== null && !getState().schedulesOpen) {
        e.preventDefault();
        actions.togglePanel();
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);

  // Switching projects: the selection's surface slides from the old row to the new one.
  // Track the project's root id (not the open thread id) so the rail glides even when a thread is open.
  const activeProject = schedulesOpen || active === null ? null : mainOf(groups, active);
  useLayoutEffect(() => {
    const before = shown.current;
    shown.current = activeProject;
    if (before === null || activeProject === null || before === activeProject || !list.current) return;
    const from = list.current.querySelector<HTMLElement>(`[data-group="${before}"]`);
    const to = list.current.querySelector<HTMLElement>(`[data-group="${activeProject}"]`);
    if (!from || !to) return;
    const above = from.compareDocumentPosition(to) & Node.DOCUMENT_POSITION_FOLLOWING;
    const run = animate(to, [{ translate: above ? "0 -100%" : "0 100%" }, { translate: "none" }], "fade", "ease");
    if (run) (run.effect as KeyframeEffect).pseudoElement = "::before";
  }, [activeProject]);

  const toggleMachine = (key: string) =>
    setCollapsedMachines((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const totalWaiting = groups
    .filter((g) => g.project === undefined || threadsOn(groups, g.id))
    .reduce((sum, g) => sum + (g.waiting ?? 0), 0);
  const localGroups = groups.filter((g) => g.host === undefined && g.project === undefined);
  const remoteHosts = hosts.filter((h) => h.name);

  const startGroupRename = (g: Group) => {
    setGroupMenu(null);
    setRenamingId(g.id);
    setRenameDraft(g.name);
    setRenameErr(null);
  };

  const focusGroupRow = (id: number) =>
    requestAnimationFrame(() =>
      list.current?.querySelector<HTMLButtonElement>(`[data-group="${id}"]`)?.focus({ preventScroll: true }),
    );

  const commitGroupRename = async (g: Group, e?: React.FormEvent<HTMLFormElement>) => {
    e?.preventDefault();
    const name = renameDraft.trim();
    if (!name) {
      setRenameErr(t("rail.groupNameRequired"));
      e?.currentTarget.querySelector<HTMLInputElement>("input")?.focus();
      return;
    }
    if (name === g.name) {
      setRenamingId(null);
      focusGroupRow(g.id);
      return;
    }
    if (!api || renamingBusy) return;
    setRenamingBusy(true);
    try {
      await api.updateGroup(g.id, { name });
      setRenamingId(null);
      focusGroupRow(g.id);
    } catch (err) {
      actions.fail(errorText(err));
    } finally {
      setRenamingBusy(false);
    }
  };

  const cancelGroupRename = (id: number) => {
    setRenamingId(null);
    setRenameErr(null);
    focusGroupRow(id);
  };

  const menuGroup = groupMenu ? groups.find((g) => g.id === groupMenu.groupId) : undefined;
  const groupMenuItems: Action[] = [];
  if (menuGroup && groupMenu) {
    const inside = !schedulesOpen && groups.some((g) => g.id === active && projectOf(g) === menuGroup.id);
    if (!inside) {
      groupMenuItems.push({
        id: "open",
        label: t("rail.openGroup"),
        icon: "chat",
        onSelect: () => void actions.open(threadToOpen(menuGroup.id)),
      });
    }
    groupMenuItems.push({
      id: "settings",
      label: t("header.groupSettings"),
      icon: "dial",
      onSelect: () => {
        if (!inside) void actions.open(threadToOpen(menuGroup.id)).then(() => actions.showTab("settings"));
        else actions.showTab("settings");
      },
    });
    if (!groupMenu.away && menuGroup.threads)
      groupMenuItems.push({
        id: "thread",
        label: t("threads.begin"),
        icon: "plus",
        onSelect: () => actions.newThread(menuGroup.id),
      });
    if (!groupMenu.away && api) {
      groupMenuItems.push({
        id: "rename",
        label: t("rail.renameGroup"),
        icon: "edit",
        key: "F2",
        onSelect: () => startGroupRename(menuGroup),
      });
    }
    if (!groupMenu.away && menuGroup.cwd) {
      const hasReveal = menuGroup.host === undefined && inTauri;
      if (hasReveal) {
        groupMenuItems.push({
          id: "reveal",
          label: isMac ? t("common:action.revealMac") : t("common:action.reveal"),
          icon: "folder",
          separatorBefore: true,
          onSelect: () => void reveal(menuGroup.cwd),
        });
      }
      groupMenuItems.push({
        id: "copy-path",
        label: t("header.copyPath"),
        icon: "copy",
        separatorBefore: !hasReveal,
        onSelect: () =>
          void navigator.clipboard
            .writeText(menuGroup.cwd)
            .catch((e: unknown) => actions.fail(t("header.copyFailed", { error: String(e) }))),
      });
    }
  }

  const row = (g: Group, away = false) => {
    if (renamingId === g.id) {
      return (
        // eslint-disable-next-line jsx-a11y-x/no-noninteractive-element-interactions -- handles Escape bubbling from the inline rename input
        <form
          key={g.id}
          className="rename"
          data-state={renameErr ? "error" : "idle"}
          onSubmit={(e) => void commitGroupRename(g, e)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              cancelGroupRename(g.id);
            }
          }}
        >
          <div className="rename-field">
            <input
              aria-label={t("newGroup.name.label")}
              autoFocus
              maxLength={80}
              value={renameDraft}
              disabled={renamingBusy}
              aria-invalid={renameErr ? "true" : undefined}
              onFocus={(e) => e.currentTarget.select()}
              onChange={(e) => {
                setRenameDraft(e.target.value);
                if (renameErr) setRenameErr(null);
              }}
            />
            <button
              type="submit"
              className="tool mini"
              disabled={renamingBusy}
              aria-label={t("common:action.save")}
              {...tip(t("common:action.save"))}
            >
              <Icon name="check" size={15} />
            </button>
            <button
              type="button"
              className="tool mini"
              disabled={renamingBusy}
              aria-label={t("common:action.cancel")}
              {...tip(t("common:action.cancel"))}
              onClick={() => cancelGroupRename(g.id)}
            >
              <Icon name="close" size={14} />
            </button>
          </div>
          {renameErr && (
            <small className="name-error" role="alert">
              {renameErr}
            </small>
          )}
        </form>
      );
    }
    // a project stands for all its threads; while one of them is open, the others show in their own list
    const threads = threadsOf(groups, g.id);
    const all = [g, ...threads];
    const here = !schedulesOpen && all.some((x) => x.id === active);
    // (a finished thread is folded away in that list: what was left unread there calls nobody)
    const open = all.filter((x) => !x.closed_at);
    const unread = here ? 0 : open.reduce((sum, x) => sum + (unreadCounts[x.id] ?? 0), 0);
    const waiting = here ? 0 : all.reduce((sum, x) => sum + (x.waiting ?? 0), 0);
    const mentioned = !here && open.some((x) => (x.last_mention_id ?? 0) > (seen[x.id] ?? 0));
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
          {/* sign and number only: the words are in the tip, so the name keeps the row */}
          {waiting > 99 ? "99+" : waiting}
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
        className={`group-row nav-row ${here ? "selected chosen" : ""} ${away ? "away" : ""}${groupMenu?.groupId === g.id ? " menu-open" : ""}`}
        {...tip(g.name, { clipped: true })}
        aria-label={[g.name, ...why].join(" · ")}
        {...(away ? {} : prepares(() => threadToOpen(g.id)))}
        onClick={() => void actions.open(threadToOpen(g.id))}
        onContextMenu={(e) => {
          e.preventDefault();
          setGroupMenu({ groupId: g.id, away, pos: { x: e.clientX, y: e.clientY }, returnEl: e.currentTarget });
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "F2" && !away && api) {
            e.preventDefault();
            startGroupRename(g);
          } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            // the projects of every computer form one list for the arrows
            e.preventDefault();
            const rows = Array.from(
              e.currentTarget.closest(".machine-list")?.querySelectorAll<HTMLElement>(".group-row:not(.thread-row)") ??
                [],
            );
            rows[rows.indexOf(e.currentTarget) + (e.key === "ArrowDown" ? 1 : -1)]?.focus();
          } else if (isContextMenuKey(e)) {
            e.preventDefault();
            setGroupMenu({ groupId: g.id, away, pos: anchorFromElement(e.currentTarget), returnEl: e.currentTarget });
          }
        }}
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
        {...tip(t("rail.searchKeys", { keys: `${MOD} K` }))}
        onClick={() => setPalette(true)}
      >
        <Icon name="search" size={16} />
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

      <button
        type="button"
        className={`nav-row rail-schedules ${schedulesOpen ? "selected chosen" : ""}`}
        aria-current={schedulesOpen ? "page" : undefined}
        {...tip(
          timedSchedules > 0
            ? `${t("rail.schedules")} · ${t("rail.schedulesCount", { count: timedSchedules })}`
            : t("rail.schedules"),
        )}
        onClick={() => actions.openSchedules()}
      >
        <Icon name="clock" size={18} />
        <span className="wide clip fill">{t("rail.schedules")}</span>
        {timedSchedules > 0 && <span className="counter">{timedSchedules > 99 ? "99+" : timedSchedules}</span>}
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
              {groups
                .filter((g) => g.host === h.id && g.project === undefined)
                .map((g) => row(g, h.state !== "online"))}
            </MachineSection>
          );
        })}
      </nav>

      <div className="rail-foot">
        <QuotaChip />
        {hasUpdateRow && (
          <button
            type="button"
            className="nav-row rail-util update-row"
            disabled={update.kind !== "ready"}
            {...tip(update.kind === "ready" ? t("update.title", { version: update.update.version }) : updateLabel)}
            onClick={() => void installUpdate()}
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

        <PauseRow />

        <div className="user-row">
          <span className="user-id wide">
            <Avatar form="you" size="sm" />
            <span className="clip fill">{t("common:role.you")}</span>
          </span>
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

      {groupMenu && menuGroup && (
        <ContextMenu
          label={t("rail.groupActions")}
          items={groupMenuItems}
          pos={groupMenu.pos}
          onClose={(refocus) => {
            const targetEl = groupMenu.returnEl;
            setGroupMenu(null);
            if (refocus) targetEl?.focus({ preventScroll: true });
          }}
        />
      )}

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
          // this computer's bar only says its name: no tip that repeats it, unless it is cut off
          {...tip(title, { clipped: title === name })}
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
      <Unfold open={!collapsed} id={regionId}>
        <div className="machine-groups">
          {children.length ? children : emptyText ? <small className="machine-empty wide">{emptyText}</small> : null}
          {onAdd && addLabel && (
            <button
              type="button"
              className="nav-row compact-only machine-add-compact"
              aria-label={addLabel}
              {...tip(addLabel)}
              onClick={onAdd}
            >
              <Icon name="plus" size={16} />
            </button>
          )}
        </div>
      </Unfold>
    </section>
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
