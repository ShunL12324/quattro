// Left rail (Silver 40926a7 hosts.js/workspace.js): search, 待我决定 entry with real waiting count,
// collapsible machine-sectioned group list (this computer first with +, paired computers below
// without +), update row only when an update exists, and user row with settings. Manual collapse and <=965px auto-collapse share one `.compact` mode.
import type { TFunction } from "i18next";
import { type RefObject, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, Icon } from "../design";
import { animate } from "../design/motion";
import { QuotaChip } from "../features/quota/Quota";
import { type Api, errorText, type Group, inTauri, type RemoteHost } from "../lib/api";
import { focusComposer } from "../lib/focus";
import { isMac } from "../lib/platform";
import { useFailureReasons, useRepairs } from "../lib/repairs";
import { reveal } from "../lib/reveal";
import { actions, getState, threadToOpen, useStore } from "../lib/store";
import { mainOf, projectOf, threadsOn } from "../lib/threads";
import { installUpdate, useUpdate } from "../lib/updater";
import { type Action, ContextMenu } from "../ui/Actions";
import { tip } from "../ui/tooltip";
import { Unfold } from "../ui/Unfold";
import { Palette } from "./Palette";
import { PauseRow } from "./PauseRow";
import { type GroupMenuState, GroupRenameForm, GroupRow } from "./RailGroupRow";
import { SwitchRow } from "./SwitchRow";

const MOD = isMac ? "⌘" : "Ctrl";

function buildGroupMenuItems(opts: {
  group: Group;
  away: boolean;
  hasApi: boolean;
  active: number | null;
  schedulesOpen: boolean;
  groups: Group[];
  onRename: (g: Group) => void;
  t: TFunction<["app", "common"]>;
}): Action[] {
  const { group, away, hasApi, active, schedulesOpen, groups, onRename, t } = opts;
  const items: Action[] = [];
  const inside = !schedulesOpen && groups.some((g) => g.id === active && projectOf(g) === group.id);
  if (!inside) {
    items.push({
      id: "open",
      label: t("rail.openGroup"),
      icon: "chat",
      onSelect: () => void actions.open(threadToOpen(group.id)),
    });
  }
  items.push({
    id: "settings",
    label: t("header.groupSettings"),
    icon: "dial",
    onSelect: () => {
      if (!inside) void actions.open(threadToOpen(group.id)).then(() => actions.showTab("settings"));
      else actions.showTab("settings");
    },
  });
  if (!away && group.threads) {
    items.push({
      id: "thread",
      label: t("threads.begin"),
      icon: "plus",
      onSelect: () => actions.newThread(group.id),
    });
  }
  if (!away && hasApi) {
    items.push({
      id: "rename",
      label: t("rail.renameGroup"),
      icon: "edit",
      key: "F2",
      onSelect: () => onRename(group),
    });
  }
  if (!away && group.cwd) {
    const hasReveal = group.host === undefined && inTauri;
    if (hasReveal) {
      items.push({
        id: "reveal",
        label: isMac ? t("common:action.revealMac") : t("common:action.reveal"),
        icon: "folder",
        separatorBefore: true,
        onSelect: () => void reveal(group.cwd),
      });
    }
    items.push({
      id: "copy-path",
      label: t("header.copyPath"),
      icon: "copy",
      separatorBefore: !hasReveal,
      onSelect: () =>
        void navigator.clipboard
          .writeText(group.cwd)
          .catch((e: unknown) => actions.fail(t("header.copyFailed", { error: String(e) }))),
    });
  }
  return items;
}

function hostConnection(state: RemoteHost["state"]): "connected" | "reconnecting" | "offline" {
  if (state === "online") return "connected";
  if (state === "connecting" || state === "waiting_approval") return "reconnecting";
  return "offline";
}

function useRailShortcuts(onOpenPalette: () => void) {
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
        onOpenPalette();
      }
      if (mod && e.key === "\\" && getState().active !== null && !getState().schedulesOpen) {
        e.preventDefault();
        actions.togglePanel();
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onOpenPalette]);
}

function useProjectGlide(list: RefObject<HTMLElement | null>, activeProject: number | null) {
  const shown = useRef<number | null>(null);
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
  }, [activeProject, list]);
}

function useGroupRename(api: Api | null, list: RefObject<HTMLElement | null>) {
  const { t } = useTranslation("app");
  const [renamingId, setRenamingId] = useState<number | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [renameErr, setRenameErr] = useState<string | null>(null);
  const [renamingBusy, setRenamingBusy] = useState(false);

  const focusGroupRow = (id: number) =>
    requestAnimationFrame(() =>
      list.current?.querySelector<HTMLButtonElement>(`[data-group="${id}"]`)?.focus({ preventScroll: true }),
    );

  const start = (g: Group) => {
    setRenamingId(g.id);
    setRenameDraft(g.name);
    setRenameErr(null);
  };

  const commit = async (g: Group, e?: React.FormEvent<HTMLFormElement>) => {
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

  const cancel = (id: number) => {
    setRenamingId(null);
    setRenameErr(null);
    focusGroupRow(id);
  };

  const onChange = (value: string) => {
    setRenameDraft(value);
    if (renameErr) setRenameErr(null);
  };

  return { renamingId, renameDraft, renameErr, renamingBusy, start, commit, cancel, onChange };
}

function RailFooter() {
  const { t } = useTranslation(["app", "common"]);
  const update = useUpdate();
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
    <div className="rail-foot">
      <QuotaChip />
      {hasUpdateRow && (
        <button
          type="button"
          className="nav-row rail-util update-row"
          disabled={update.kind !== "ready"}
          aria-label={updateLabel}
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

      <SwitchRow />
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
  );
}

function RailTopButtons({
  totalWaiting,
  schedulesOpen,
  timedSchedules,
  onOpenPalette,
  onOpenInbox,
}: {
  totalWaiting: number;
  schedulesOpen: boolean;
  timedSchedules: number;
  onOpenPalette: () => void;
  onOpenInbox: () => void;
}) {
  const { t } = useTranslation(["app", "common"]);
  const inboxLabel =
    totalWaiting > 0 ? `${t("rail.inbox")} · ${t("rail.needYou", { count: totalWaiting })}` : t("rail.inbox");
  const schedulesLabel =
    timedSchedules > 0
      ? `${t("rail.schedules")} · ${t("rail.schedulesCount", { count: timedSchedules })}`
      : t("rail.schedules");
  return (
    <>
      <button
        type="button"
        className="search search-trigger nav-row"
        aria-label={t("rail.search")}
        aria-keyshortcuts={isMac ? "Meta+K" : "Control+K"}
        {...tip(t("rail.searchKeys", { keys: `${MOD} K` }))}
        onClick={onOpenPalette}
      >
        <Icon name="search" size={16} />
        <span className="wide clip fill">{t("rail.search")}</span>
        <span className="wide search-keys">{`${MOD} K`}</span>
      </button>

      <button
        type="button"
        className={`inbox nav-row ${totalWaiting > 0 ? "has-pending" : ""}`}
        aria-label={inboxLabel}
        {...tip(inboxLabel)}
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
        aria-label={schedulesLabel}
        {...tip(schedulesLabel)}
        onClick={() => actions.openSchedules()}
      >
        <Icon name="clock" size={18} />
        <span className="wide clip fill">{t("rail.schedules")}</span>
        {timedSchedules > 0 && <span className="counter">{timedSchedules > 99 ? "99+" : timedSchedules}</span>}
      </button>
    </>
  );
}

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
  const [palette, setPalette] = useState(false);
  const [collapsedMachines, setCollapsedMachines] = useState<Set<string>>(() => new Set());
  const [groupMenu, setGroupMenu] = useState<GroupMenuState | null>(null);
  const list = useRef<HTMLElement>(null);

  useRailShortcuts(() => setPalette(true));
  // Switching projects: the selection's surface slides from the old row to the new one.
  // Track the project's root id (not the open thread id) so the rail glides even when a thread is open.
  const activeProject = schedulesOpen || active === null ? null : mainOf(groups, active);
  useProjectGlide(list, activeProject);
  const rename = useGroupRename(api, list);

  const toggleMachine = (key: string) =>
    setCollapsedMachines((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  useFailureReasons();
  const totalWaiting = groups
    .filter((g) => g.project === undefined || threadsOn(groups, g.id))
    .reduce((sum, g) => sum + (g.waiting ?? 0), useRepairs().length);
  const localGroups = groups.filter((g) => g.host === undefined && g.project === undefined);
  const remoteHosts = hosts.filter((h) => h.name);

  const startGroupRename = (g: Group) => {
    setGroupMenu(null);
    rename.start(g);
  };

  const menuGroup = groupMenu ? groups.find((g) => g.id === groupMenu.groupId) : undefined;
  const groupMenuItems =
    menuGroup && groupMenu
      ? buildGroupMenuItems({
          group: menuGroup,
          away: groupMenu.away,
          hasApi: !!api,
          active,
          schedulesOpen,
          groups,
          onRename: startGroupRename,
          t,
        })
      : [];

  const renderRow = (g: Group, away = false) =>
    rename.renamingId === g.id ? (
      <GroupRenameForm
        key={g.id}
        group={g}
        draft={rename.renameDraft}
        error={rename.renameErr}
        busy={rename.renamingBusy}
        onChange={rename.onChange}
        onCommit={rename.commit}
        onCancel={rename.cancel}
      />
    ) : (
      <GroupRow
        key={g.id}
        group={g}
        away={away}
        active={active}
        schedulesOpen={schedulesOpen}
        groups={groups}
        seen={seen}
        unreadCounts={unreadCounts}
        menuOpen={groupMenu?.groupId === g.id}
        canRename={!!api}
        onStartRename={startGroupRename}
        onOpenMenu={setGroupMenu}
      />
    );

  return (
    <aside className="rail">
      <RailTopButtons
        totalWaiting={totalWaiting}
        schedulesOpen={schedulesOpen}
        timedSchedules={timedSchedules}
        onOpenPalette={() => setPalette(true)}
        onOpenInbox={onOpenInbox}
      />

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
          {localGroups.map((g) => renderRow(g))}
        </MachineSection>

        {remoteHosts.map((h) => {
          const stateText = h.error === "revoked" ? t("rail.hostRevoked") : t(`rail.hostState.${h.state}`);
          return (
            <MachineSection
              key={`h${h.id}`}
              id={`h${h.id}`}
              name={h.name}
              connection={hostConnection(h.state)}
              statusLabel={stateText}
              title={`${h.name} · ${stateText} · ${h.address}`}
              collapsed={collapsedMachines.has(`h${h.id}`)}
              onToggle={() => toggleMachine(`h${h.id}`)}
            >
              {groups
                .filter((g) => g.host === h.id && g.project === undefined)
                .map((g) => renderRow(g, h.state !== "online"))}
            </MachineSection>
          );
        })}
      </nav>

      <RailFooter />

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

/** A paired computer's name, and its state when connected (offline state is said once in the composer). */
export function HostLabel({ host }: { host: RemoteHost }) {
  const { t } = useTranslation("app");
  const tone = hostConnection(host.state);
  const label = host.error === "revoked" ? t("rail.hostRevoked") : t(`rail.hostState.${host.state}`);
  return (
    <>
      <span className={`host-icon ${tone}`} aria-hidden="true">
        <Icon name="remote" size={14} />
      </span>
      <span className="clip">{host.name}</span>
      {host.state === "online" && <span className={`host-status ${tone}`}>{label}</span>}
    </>
  );
}
