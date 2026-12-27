// Desktop application shell (Silver 40926a7, slice D1 #card-567):
// TitleBar + dock-edge PanelToggle + `.columns` (Rail, Conversation, resizable right Dock). Every
// detail (task, member, file, diff, document, project overview) opens as a page in the place of the chat (#card-1095).
import {
  Activity,
  type ComponentType,
  type CSSProperties,
  memo,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../design";
import { iconMotion } from "../design/helpers";
import { ChatView } from "../features/chat/ChatView";
import { MemberWindow } from "../features/members/MemberWindow";
import { MachineContext, prefetchModels } from "../features/members/models";
import { tellRoom } from "../features/office/live/acts";
import { closePages } from "../features/panel/pages";
import { Panel } from "../features/panel/Panel";
import { TaskDetail } from "../features/tasks/TaskDetail";
import { Tasks } from "../features/tasks/Tasks";
import { Api, connect, errorText, groupRef, inTauri, type RemoteHost } from "../lib/api";
import { showWaiting } from "../lib/attention";
import { registerPageCloser } from "../lib/focus";
import { isMac } from "../lib/platform";
import { memberWindowKey } from "../lib/rename";
import { actions, CACHED_VIEWS, ChatGroup, findCard, getState, observeEvents, useStore } from "../lib/store";
import { mainOf, projectOf } from "../lib/threads";
import { ConfirmHost } from "../ui/Confirm";
import { NativeMenuGuard } from "../ui/nativeMenu";
import { NO_THREAD_COLUMN, PANEL_LIES_OVER, useMediaQuery } from "../ui/useMediaQuery";
import { usePanelMotion, useRailMotion } from "./appMotion";
import { followClicks } from "./clicked";
import { GroupHeader, PanelToggle } from "./GroupHeader";
import { ImageViewer } from "./ImageViewer";
import { Inbox } from "./Inbox";
import { BootFailure, FirstGroup, LoadingGroups } from "./Launch";
import { NewGroup } from "./NewGroup";
import { PaintWarmup } from "./PaintWarmup";
import { Rail } from "./Rail";
import { RemoteRequests } from "./Remote";
import { Settings } from "./Settings";
import { ThreadPane } from "./Threads";
import { TitleBar } from "./TitleBar";
import { useTrafficLightInset } from "./trafficLights";

// Preparing another group must not redraw the visible conversation or panel.
const CachedChat = memo(ChatView);
const CachedTasks = memo(Tasks);

const DOCK_KEY = "quattro.dockWidth";
const RAIL_KEY = "quattro.railCompact";
const DOCK_MIN = 252;
const DOCK_MAX = 600;

function loadDockWidth(): number | null {
  const raw = Number(localStorage.getItem(DOCK_KEY));
  return Number.isFinite(raw) && raw >= DOCK_MIN && raw <= DOCK_MAX ? raw : null;
}

function loadRailCompact(): boolean {
  return localStorage.getItem(RAIL_KEY) === "1";
}

/** Connects to the daemon at startup and supports retrying after a boot failure. */
function useAppBoot() {
  const [boot, setBoot] = useState<string | null>(null);
  const [bootAttempt, setBootAttempt] = useState(0);
  const [retryingBoot, setRetryingBoot] = useState(false);

  const retryBoot = useCallback(() => {
    setRetryingBoot(true);
    setBootAttempt((n) => n + 1);
  }, []);

  useEffect(() => {
    let alive = true;
    let close: (() => void) | undefined;
    connect()
      .then((d) => {
        if (!alive) return;
        setBoot(null);
        setRetryingBoot(false);
        close = actions.start(new Api(d.url, d.token));
      })
      .catch((e) => {
        if (!alive) return;
        setBoot(errorText(e));
        setRetryingBoot(false);
      });
    return () => {
      alive = false;
      close?.();
    };
  }, [bootAttempt]);

  return { boot, retryingBoot, retryBoot };
}

/** Unified rail collapse (manual toggle persisted, auto-collapsed on narrow windows) and tight-window panel fold. */
function useResponsiveChrome(threaded: boolean, appRef: RefObject<HTMLDivElement | null>) {
  // Where projects can have threads the conversation keeps about 500 px beside their column: as the window narrows,
  // first the projects fold to icons, then the side panel folds away (it opens over the conversation), last the
  // column goes. The same widths hold in every project, so the frame does not move from one to the other.
  const narrow = useMediaQuery(threaded ? "(max-width: 1320px)" : "(max-width: 965px)");
  const [manualCompact, setManualCompact] = useState(loadRailCompact);
  const [narrowExpanded, setNarrowExpanded] = useState(false);
  const [wasNarrow, setWasNarrow] = useState(narrow);
  if (narrow !== wasNarrow) {
    setWasNarrow(narrow);
    setNarrowExpanded(false);
  }
  const tight = useMediaQuery(PANEL_LIES_OVER) && threaded;
  const foldedPanel = useRef(false);
  useEffect(() => {
    // it comes back with the room, unless it was closed by hand
    if (tight ? getState().panelOpen : foldedPanel.current && !getState().panelOpen) {
      foldedPanel.current = tight;
      actions.togglePanel();
    } else if (!tight) foldedPanel.current = false;
  }, [tight]);
  const railAsked = narrow ? !narrowExpanded : manualCompact;
  const rail = useRailMotion(railAsked, () => appRef.current);

  const toggleRail = useCallback(() => {
    rail.snapshot();
    if (narrow) {
      setNarrowExpanded((v) => !v);
      return;
    }
    setManualCompact((prev) => {
      const next = !prev;
      localStorage.setItem(RAIL_KEY, next ? "1" : "0");
      return next;
    });
  }, [narrow, rail.snapshot]); // eslint-disable-line react-hooks/exhaustive-deps -- rail.snapshot is memoized with useCallback; depending on the rail object would churn on every render

  return { railCompact: rail.compact, railFlying: rail.flying, toggleRail };
}

/** Resizable right dock (252–600 px), persisted to localStorage. */
function useDockResize(appRef: RefObject<HTMLDivElement | null>) {
  const [dockWidth, setDockWidth] = useState<number | null>(loadDockWidth);
  const saveDock = useCallback((w: number | null) => {
    setDockWidth(w);
    if (w === null) localStorage.removeItem(DOCK_KEY);
    else localStorage.setItem(DOCK_KEY, String(Math.round(w)));
  }, []);

  const startResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const app = appRef.current;
    const dockEl = app?.querySelector<HTMLElement>(".side-dock");
    const startX = e.clientX;
    const startW = dockEl ? dockEl.getBoundingClientRect().width : (dockWidth ?? 320);
    let current = startW;
    const onMove = (ev: PointerEvent) => {
      current = Math.max(DOCK_MIN, Math.min(DOCK_MAX, Math.round(startW + (startX - ev.clientX))));
      app?.style.setProperty("--dock-size", `${current}px`);
    };
    const onUp = () => {
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerup", onUp);
      el.removeEventListener("pointercancel", onUp);
      saveDock(current);
    };
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", onUp);
    el.addEventListener("pointercancel", onUp);
  };

  const onResizeKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const dockEl = appRef.current?.querySelector<HTMLElement>(".side-dock");
    const current = dockWidth ?? (dockEl ? Math.round(dockEl.getBoundingClientRect().width) : 320);
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      saveDock(Math.min(DOCK_MAX, current + 16));
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      saveDock(Math.max(DOCK_MIN, current - 16));
    } else if (e.key === "Home") {
      e.preventDefault();
      saveDock(null);
    }
  };

  return { dockWidth, startResize, onResizeKeyDown };
}

/** App-wide side effects: model prefetch, waiting badge, link/page/event listeners, and file-drop guard. */
function useAppEffects(api: Api | null, groupsLoaded: boolean) {
  // model lists load once at launch and refresh quietly; pickers read the cache
  useEffect(() => (api ? prefetchModels(api) : undefined), [api]);
  // what waits for the boss, on the app's icon (Dock badge / taskbar overlay)
  const waiting = useStore((s) => Object.values(s.attention).reduce((a, b) => a + b, 0));
  useEffect(() => void showWaiting(waiting), [waiting]);
  useEffect(() => (groupsLoaded ? followClicks() : undefined), [groupsLoaded]);
  useEffect(() => registerPageCloser(closePages), []);
  useEffect(() => observeEvents(tellRoom), []);

  useEffect(() => {
    const blockFileNav = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes("Files")) e.preventDefault();
    };
    window.addEventListener("dragover", blockFileNav);
    window.addEventListener("drop", blockFileNav);
    return () => {
      window.removeEventListener("dragover", blockFileNav);
      window.removeEventListener("drop", blockFileNav);
    };
  }, []);
}

function desktopClasses(opts: {
  railCompact: boolean;
  threaded: boolean;
  railFlying: boolean;
  head: boolean;
  dock: { shown: boolean; laid: boolean };
  lights: number | null;
}): string {
  const { railCompact, threaded, railFlying, head, dock, lights } = opts;
  return [
    "desktop app",
    railCompact && "compact",
    threaded && "threaded",
    railFlying && "rail-flying",
    (!head || !dock.laid) && "no-panel",
    (!head || !dock.shown) && "panel-off",
    head && dock.shown && !dock.laid && "dock-flying",
    inTauri && !isMac && "has-caption",
    inTauri && isMac && "is-mac",
    inTauri && isMac && lights === 0 && "is-fullscreen",
  ]
    .filter(Boolean)
    .join(" ");
}

function ErrorToast({ error }: { error: string }) {
  const { t } = useTranslation("common");
  const toastRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    iconMotion(toastRef.current?.querySelector("svg.ic-warning"), true);
  }, [error]);
  return (
    <div ref={toastRef} className="failure" role="alert">
      <Icon name="warning" size={16} />
      <span className="failure-text">{error}</span>
      <button type="button" className="tool mini" aria-label={t("action.close")} onClick={() => actions.fail(null)}>
        <Icon name="close" size={12} />
      </button>
    </div>
  );
}

function AppOverlays({
  head,
  inboxOpen,
  onCloseInbox,
}: {
  head: boolean;
  inboxOpen: boolean;
  onCloseInbox: () => void;
}) {
  const error = useStore((s) => s.error);
  const creating = useStore((s) => s.creating);
  const appSettings = useStore((s) => s.appSettings);
  const member = useStore((s) => s.member);
  const memberKey = useStore((s) => {
    if (!s.member) return null;
    const list = s.members[s.member.group];
    return memberWindowKey(s.member, list?.length ? list : s.members[mainOf(s.groups, s.member.group)]);
  });
  // every detail is a page: a task's here; a file's, a diff's, a document's and the project overview
  // from their tab. A member's is a window over whatever is shown
  const taskCard = useStore((s) => findCard(s, s.taskDetail));
  const memberHostId = useMemo(() => (member ? groupRef(member.group).host : null), [member]);

  return (
    <>
      {/* a failure stays until it is closed (or the next one replaces it): it is there to be read */}
      {error && <ErrorToast error={error} />}
      {inboxOpen && <Inbox onClose={onCloseInbox} />}
      {/* the open detail pages */}
      <div className="page-host" />
      {head && taskCard && (
        <ChatGroup value={taskCard.group_id}>
          <TaskDetail key={taskCard.id} card={taskCard} />
        </ChatGroup>
      )}
      {head && member && (
        <MachineContext value={memberHostId}>
          <MemberWindow key={memberKey} groupId={member.group} name={member.name} />
        </MachineContext>
      )}
      {creating && <NewGroup onClose={() => actions.newGroup(false)} />}
      {appSettings && <Settings />}
      <ImageViewer />
      <RemoteRequests />
      <ConfirmHost />
      {/* the WebView's own page menu never shows in the desktop app */}
      {inTauri && <NativeMenuGuard />}
      <PaintWarmup />
    </>
  );
}

interface MainColumnsProps {
  head: boolean;
  active: number | null;
  project: number | undefined;
  activeHost: RemoteHost | undefined;
  threadPane: boolean;
  panelOpen: boolean;
  boot: string | null;
  retryingBoot: boolean;
  groupsLoaded: boolean;
  hasGroups: boolean;
  onRetryBoot: () => void;
  onOpenInbox: () => void;
  onStartResize: (e: React.PointerEvent<HTMLDivElement>) => void;
  onResizeKeyDown: (e: React.KeyboardEvent<HTMLDivElement>) => void;
}

function MainColumns(p: MainColumnsProps) {
  const { t } = useTranslation("app");
  return (
    <div className={`columns ${p.head ? "" : "single"}`} data-tauri-drag-region>
      <Rail onOpenInbox={p.onOpenInbox} />
      {!p.head ? (
        <div className="main-card blank-card plane" data-tauri-drag-region>
          <section className="main-body" data-tauri-drag-region>
            {p.boot ? (
              <BootFailure error={p.boot} onRetry={p.onRetryBoot} retrying={p.retryingBoot} />
            ) : !p.groupsLoaded ? (
              <LoadingGroups />
            ) : !p.hasGroups ? (
              <FirstGroup />
            ) : null}
          </section>
        </div>
      ) : (
        <section
          className={`main-card chat-pane plane${p.threadPane ? " with-threads" : ""}`}
          data-remote={p.activeHost ? "" : undefined}
          data-readonly={p.activeHost && p.activeHost.state !== "online" ? "" : undefined}
        >
          {p.threadPane && <ThreadPane key={`threads-${p.project}`} project={p.project!} />}
          <GroupHeader />
          <section className="main-body">
            <GroupViews groupId={p.active!} view={CachedChat} />
            {/* (the detail pages: features/panel/DetailPage.tsx) */}
            <div className="chat-pages" />
          </section>
        </section>
      )}
      {p.head && (
        <>
          <div className="panel-col side-dock" inert={!p.panelOpen} data-tauri-drag-region>
            <Panel
              key={p.project}
              project={p.project!}
              active={p.active!}
              tasks={<GroupViews groupId={p.active!} view={CachedTasks} />}
            />
          </div>
          {p.panelOpen && (
            // eslint-disable-next-line jsx-a11y-x/no-noninteractive-element-interactions -- WAI-ARIA window splitter (role="separator") supports pointer drag and arrow keys
            <div
              className="dock-resize"
              role="separator"
              aria-label={t("header.resizePanel")}
              aria-orientation="vertical"
              // eslint-disable-next-line jsx-a11y-x/no-noninteractive-tabindex -- WAI-ARIA window splitter is intentionally keyboard-focusable
              tabIndex={0}
              onPointerDown={p.onStartResize}
              onKeyDown={p.onResizeKeyDown}
            />
          )}
        </>
      )}
    </div>
  );
}

export default function App() {
  const api = useStore((s) => s.api);
  const active = useStore((s) => s.active);
  const activeGroup = useStore((s) => s.groups.find((g) => g.id === s.active));
  const activeHost = useStore((s) =>
    activeGroup?.host === undefined ? undefined : s.hosts.find((h) => h.id === activeGroup.host),
  );
  const panelOpen = useStore((s) => s.panelOpen);
  const groupsLoaded = useStore((s) => s.groupsLoaded);
  const hasGroups = useStore((s) => s.groups.length > 0);
  const threaded = useStore((s) => !s.groups.length || s.groups.some((g) => g.threads));
  const appRef = useRef<HTMLDivElement>(null);

  const { boot, retryingBoot, retryBoot } = useAppBoot();
  const { railCompact, railFlying, toggleRail } = useResponsiveChrome(threaded, appRef);
  const { dockWidth, startResize, onResizeKeyDown } = useDockResize(appRef);
  useAppEffects(api, groupsLoaded);

  const project = activeGroup && projectOf(activeGroup);
  const noColumn = useMediaQuery(NO_THREAD_COLUMN);
  const threadPane = !noColumn && active !== null;
  // the right panel slides out of its place to the right, and back in
  const dock = usePanelMotion(
    panelOpen,
    // a group without the panel has no column to give
    () => (appRef.current?.querySelector(".side-dock") ? appRef.current : null),
    ["no-panel", "dock-flying"],
    () => [...(appRef.current?.querySelectorAll(".side-dock") ?? [])],
    () => [
      { translate: "0 0", opacity: 1 },
      { translate: "100% 0", opacity: 0 },
    ],
  );

  const [inboxOpen, setInboxOpen] = useState(false);
  const handleOpenInbox = useCallback(() => setInboxOpen(true), []);
  const handleCloseInbox = useCallback(() => setInboxOpen(false), []);

  const head = groupsLoaded && active !== null;
  const lights = useTrafficLightInset();
  const desktopStyle = dockWidth !== null ? ({ "--dock-size": `${dockWidth}px` } as CSSProperties) : undefined;
  const activeHostId = useMemo(() => (active === null ? null : groupRef(active).host), [active]);

  return (
    <div
      ref={appRef}
      className={desktopClasses({ railCompact, threaded, railFlying, head, dock, lights })}
      style={desktopStyle}
      // the title bar floats over the columns and lets clicks through, so the window drags from what
      // lies under it: the frame and the gaps between planes (here), and each column's header row
      data-tauri-drag-region
    >
      <TitleBar railCompact={railCompact} onToggleRail={toggleRail} lights={lights} />
      {head && <PanelToggle />}
      {/* a paired computer's group sets up members with that computer's engines */}
      <MachineContext value={activeHostId}>
        <MainColumns
          head={head}
          active={active}
          project={project}
          activeHost={activeHost}
          threadPane={threadPane}
          panelOpen={panelOpen}
          boot={boot}
          retryingBoot={retryingBoot}
          groupsLoaded={groupsLoaded}
          hasGroups={hasGroups}
          onRetryBoot={retryBoot}
          onOpenInbox={handleOpenInbox}
          onStartResize={startResize}
          onResizeKeyDown={onResizeKeyDown}
        />
      </MachineContext>
      <AppOverlays head={head} inboxOpen={inboxOpen} onCloseInbox={handleCloseInbox} />
    </div>
  );
}

/** Retain recently visited views on this computer across switches. Activity disconnects hidden views' effects. */
function GroupViews({ groupId, view: View }: { groupId: number; view: ComponentType<{ groupId: number }> }) {
  const [recent, setRecent] = useState([groupId]);
  if (recent[0] !== groupId) {
    setRecent([groupId, ...recent.filter((id) => id !== groupId)].slice(0, CACHED_VIEWS));
  }
  const groups = useStore((s) => s.groups);
  const prepared = useStore((s) => s.preparedChats);
  // the one being pointed at has its own place: it is there however many were visited
  const views = [...new Set([groupId, ...prepared.slice(0, 1), ...recent, ...prepared])];
  return views
    .filter((id) => groupRef(id).host === groupRef(groupId).host && groups.some((g) => g.id === id))
    .slice(0, CACHED_VIEWS + 1)
    .sort((a, b) => a - b)
    .map((id) => (
      <Activity key={id} mode={id === groupId ? "visible" : "hidden"}>
        <ChatGroup value={id}>
          <View groupId={id} />
        </ChatGroup>
      </Activity>
    ));
}
