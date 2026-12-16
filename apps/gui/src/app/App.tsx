// Desktop application shell (Silver 40926a7, slice D1 #card-567):
// TitleBar + dock-edge PanelToggle + `.columns` (Rail, Conversation, optional main-area Reader,
// resizable right Dock). Details (task, diff, file, document, member) open in the main-area Reader
// (beside the conversation at >=2100 px, covering it below without unmounting or resizing ChatView).
import {
  Activity,
  type ComponentType,
  type CSSProperties,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../design";
import { iconMotion } from "../design/helpers";
import { ms, reduced, token } from "../design/motion";
import { ChatView } from "../features/chat/ChatView";
import { MemberPage } from "../features/members/MemberPage";
import { MachineContext, prefetchModels } from "../features/members/models";
import { DetailDialog } from "../features/panel/DetailDialog";
import { Panel } from "../features/panel/Panel";
import { setReaderHost, useReaderState, useReaderTools } from "../features/panel/reader";
import { TaskDetail } from "../features/tasks/TaskDetail";
import { Api, connect, errorText, groupRef, inTauri } from "../lib/api";
import { actions, CACHED_VIEWS, ChatGroup, useStore } from "../lib/store";
import { ConfirmHost } from "../ui/Confirm";
import { GroupHeader, PanelToggle, ReaderHeader } from "./GroupHeader";
import { ImageViewer } from "./ImageViewer";
import { Inbox } from "./Inbox";
import { BootFailure, FirstGroup, LoadingGroups } from "./Launch";
import { NewGroup } from "./NewGroup";
import { isMac } from "./platform";
import { Rail } from "./Rail";
import { RemoteRequests } from "./Remote";
import { Settings } from "./Settings";
import { TitleBar } from "./TitleBar";

// Preparing another group must not redraw the visible conversation or panel.
const CachedChat = memo(ChatView);
const CachedPanel = memo(Panel);

const DOCK_KEY = "quattro.dockWidth";
const RAIL_KEY = "quattro.railCompact";
const DOCK_MIN = 252;
const DOCK_MAX = 560;

function loadDockWidth(): number | null {
  const raw = Number(localStorage.getItem(DOCK_KEY));
  return Number.isFinite(raw) && raw >= DOCK_MIN && raw <= DOCK_MAX ? raw : null;
}

function loadRailCompact(): boolean {
  return localStorage.getItem(RAIL_KEY) === "1";
}

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const onChange = (e: MediaQueryListEvent) => setMatches(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [query]);
  return matches;
}

/** Room a moving plane's clip leaves on its still edges, so its shadow is not cut. */
const SHADOW_ROOM = 48;

/** Starts a panel's motion: the conversation planes' places now (the panel's column given away) and
 *  with the panel laid out, read once by taking the flight classes off and back on before paint. */
function fly(
  app: HTMLElement | null,
  flight: string[],
  targets: Element[],
  frames: (els: Element[]) => [Keyframe, Keyframe],
  opening: boolean,
): Animation[] {
  if (!app) return [];
  const planes = [...app.querySelectorAll<HTMLElement>(".columns > .main-card, .columns > .reader:not([hidden])")];
  const toggle = app.querySelector<HTMLElement>(":scope > .dock-toggle");
  const away = planes.map((p) => p.getBoundingClientRect());
  const awayToggle = toggle?.getBoundingClientRect();
  app.classList.remove(...flight);
  const there = planes.map((p) => p.getBoundingClientRect());
  const thereToggle = toggle?.getBoundingClientRect();
  app.classList.add(...flight);

  const timing = { duration: ms("shift"), easing: token("flow"), fill: "both" as FillMode };
  // keyframes go from where things are with the panel laid out to where they are without it
  const order = <T,>(laidOut: T, without: T) => (opening ? [without, laidOut] : [laidOut, without]);
  const anims: Animation[] = [];
  const [inPlace, gone] = frames(targets);
  for (const el of targets) anims.push(el.animate(order(inPlace, gone), timing));
  planes.forEach((plane, i) => {
    const a = away[i],
      t = there[i];
    const left = t.left - a.left,
      right = a.right - t.right;
    if (Math.abs(left) < 0.5 && Math.abs(right) < 0.5) return;
    const edge = (cut: number, laidOut: boolean) => (Math.abs(cut) < 0.5 ? -SHADOW_ROOM : laidOut ? cut : 0);
    const clip = (laidOut: boolean) =>
      `inset(${-SHADOW_ROOM}px ${edge(right, laidOut)}px ${-SHADOW_ROOM}px ${edge(left, laidOut)}px)`;
    anims.push(plane.animate(order({ clipPath: clip(true) }, { clipPath: clip(false) }), timing));
    const shift = (t.left + t.right - a.left - a.right) / 2;
    for (const child of plane.children)
      anims.push(child.animate(order({ translate: `${shift}px 0` }, { translate: "0 0" }), timing));
  });
  if (toggle && awayToggle && thereToggle) {
    const dx = thereToggle.left - awayToggle.left;
    if (Math.abs(dx) >= 0.5)
      anims.push(toggle.animate(order({ translate: `${dx}px 0` }, { translate: "0 0" }), timing));
  }
  return anims;
}

/**
 * A side panel opening or closing (#602, #card-624). While it moves, its column already belongs to
 * the conversation (`laid` false, the `flight` classes on the app) and the panel keeps its full
 * size over the conversation's edge (`shown` true). The conversation's planes are clipped to where
 * that edge is and their content shifted to where it centres, so the panel and the edge move as one
 * motion: only transform, opacity and clip run per frame, and the conversation is laid out once per
 * toggle (closing: as it starts, opening: as it ends). Toggled again mid-way, the motion turns back
 * from where it is. Reduced motion: at once.
 * `els()`: the panel's elements; `frames(els)`: their keyframes in place and away.
 */
function usePanelMotion(
  open: boolean,
  root: () => HTMLElement | null,
  flight: string[],
  els: () => Element[],
  frames: (els: Element[]) => [Keyframe, Keyframe],
): { shown: boolean; laid: boolean } {
  const [shown, setShown] = useState(open);
  const [laid, setLaid] = useState(open);
  // opening shows the panel first, closing hands its column over first
  if (reduced()) {
    if (shown !== open) setShown(open);
    if (laid !== open) setLaid(open);
  } else if (open && !shown) setShown(true);
  else if (!open && laid) setLaid(false);
  const flying = shown && !laid;
  const run = useRef<{ anims: Animation[]; opening: boolean } | null>(null);

  useLayoutEffect(() => {
    const current = run.current;
    if (!flying) {
      current?.anims.forEach((a) => a.cancel());
      run.current = null;
      return;
    }
    if (!current) run.current = { anims: fly(root(), flight, els(), frames, open), opening: open };
    else if (current.opening !== open) {
      current.opening = open;
      current.anims.forEach((a) => a.reverse());
    }
    let live = true;
    void Promise.all(run.current!.anims.map((a) => a.finished)).then(
      () => live && (open ? setLaid(true) : setShown(false)),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [flying, open]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => () => run.current?.anims.forEach((a) => a.cancel()), []);

  return { shown, laid };
}

export default function App() {
  const { t } = useTranslation(["app", "common"]);
  const [boot, setBoot] = useState<string | null>(null);
  const [bootAttempt, setBootAttempt] = useState(0);
  const [retryingBoot, setRetryingBoot] = useState(false);
  const api = useStore((s) => s.api);
  const active = useStore((s) => s.active);
  const activeGroup = useStore((s) => s.groups.find((g) => g.id === s.active));
  const activeHost = useStore((s) =>
    activeGroup?.host === undefined ? undefined : s.hosts.find((h) => h.id === activeGroup.host),
  );
  const view = useStore((s) => s.view);
  const focusMember = useStore((s) => s.focusMember);
  const panelOpen = useStore((s) => s.panelOpen);
  const error = useStore((s) => s.error);
  const groupsLoaded = useStore((s) => s.groupsLoaded);
  const hasGroups = useStore((s) => s.groups.length > 0);
  const creating = useStore((s) => s.creating);
  const appSettings = useStore((s) => s.appSettings);
  const reader = useReaderState();
  const toastRef = useRef<HTMLDivElement>(null);
  const appRef = useRef<HTMLDivElement>(null);

  // Unified rail collapse: manual toggle persisted, auto-collapsed below <=965px.
  const narrow = useMediaQuery("(max-width: 965px)");
  const wideSideBySide = useMediaQuery("(min-width: 2100px)");
  const [manualCompact, setManualCompact] = useState(loadRailCompact);
  const [narrowExpanded, setNarrowExpanded] = useState(false);
  const [wasNarrow, setWasNarrow] = useState(narrow);
  if (narrow !== wasNarrow) {
    setWasNarrow(narrow);
    setNarrowExpanded(false);
  }
  const railAsked = narrow ? !narrowExpanded : manualCompact;
  // the rail narrows to its icon column: the wide rail (and its brand) clipped from the right
  const rail = usePanelMotion(
    !railAsked,
    () => appRef.current,
    ["rail-flying"],
    () => [...(appRef.current?.querySelectorAll(".rail, .titlebar .brand") ?? [])],
    (els) => {
      const narrowRail = parseFloat(getComputedStyle(els[0]).getPropertyValue("--rail-compact"));
      const cut = Math.max(0, els[0].getBoundingClientRect().width - narrowRail);
      return [{ clipPath: "inset(0 0px 0 0)" }, { clipPath: `inset(0 ${cut}px 0 0)` }];
    },
  );
  const railCompact = !rail.shown;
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

  const toggleRail = useCallback(() => {
    if (narrow) {
      setNarrowExpanded((v) => !v);
      return;
    }
    setManualCompact((prev) => {
      const next = !prev;
      localStorage.setItem(RAIL_KEY, next ? "1" : "0");
      return next;
    });
  }, [narrow]);

  // Resizable right dock (252–560 px), saved to localStorage.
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

  const [inboxOpen, setInboxOpen] = useState(false);
  const handleOpenInbox = useCallback(() => setInboxOpen(true), []);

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

  // model lists load once at launch and refresh quietly; pickers read the cache
  useEffect(() => (api ? prefetchModels(api) : undefined), [api]);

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

  useLayoutEffect(() => {
    if (error) iconMotion(toastRef.current?.querySelector("svg.ic-warning"), true);
  }, [error]);

  const head = groupsLoaded && active !== null;
  const panel = head;
  // a member's and a task's detail are modals over the window (#617); files, documents and diffs
  // open in the reader
  const memberOpen = head && view === "member" && !!focusMember;
  const taskCard = useStore((s) =>
    s.taskDetail === null || s.active === null ? undefined : s.cards[s.active]?.find((c) => c.id === s.taskDetail),
  );
  const detailOpen = head && !!reader.entry;
  const reading = detailOpen;
  const readerWide = detailOpen && !!reader.entry?.wide;
  const hasCaption = inTauri && !isMac;
  const desktopStyle = dockWidth !== null ? ({ "--dock-size": `${dockWidth}px` } as CSSProperties) : undefined;

  return (
    <div
      ref={appRef}
      className={[
        "desktop app",
        railCompact ? "compact" : "",
        rail.shown && !rail.laid ? "rail-flying" : "",
        !panel || !dock.laid ? "no-panel" : "",
        !panel || !dock.shown ? "panel-off" : "",
        panel && dock.shown && !dock.laid ? "dock-flying" : "",
        reading ? "reading" : "",
        hasCaption ? "has-caption" : "",
        inTauri && isMac ? "is-mac" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      style={desktopStyle}
      // the title bar floats over the columns and lets clicks through, so the window drags from what
      // lies under it: the frame and the gaps between planes (here), and each column's header row
      data-tauri-drag-region
    >
      <TitleBar railCompact={railCompact} onToggleRail={toggleRail} />
      {panel && <PanelToggle />}
      {/* a paired computer's group sets up members with that computer's engines */}
      <MachineContext.Provider value={active === null ? null : groupRef(active).host}>
        <div className={`columns ${reading ? "reading" : ""} ${panel ? "" : "single"}`} data-tauri-drag-region>
          <Rail onOpenInbox={handleOpenInbox} />
          {!head ? (
            <div className="main-card blank-card plane" data-tauri-drag-region>
              <section className="main-body" data-tauri-drag-region>
                {boot ? (
                  <BootFailure error={boot} onRetry={retryBoot} retrying={retryingBoot} />
                ) : !groupsLoaded ? (
                  <LoadingGroups />
                ) : !hasGroups ? (
                  <FirstGroup />
                ) : null}
              </section>
            </div>
          ) : (
            <>
              <section
                className="main-card chat-pane plane"
                data-remote={activeHost ? "" : undefined}
                data-readonly={activeHost && activeHost.state !== "online" ? "" : undefined}
                inert={reading && !wideSideBySide ? true : undefined}
              >
                <GroupHeader />
                <section className="main-body">
                  <GroupViews groupId={active} view={CachedChat} />
                </section>
              </section>
              <section
                className={`reader plane ${readerWide ? "wide-reader" : ""}`}
                hidden={!reading}
                aria-label={reader.entry?.back}
              >
                {detailOpen && activeGroup && reader.entry && (
                  <ReaderHeader
                    groupName={activeGroup.name}
                    section={reader.entry.back}
                    onBack={reader.entry.onBack}
                    tools={<ReaderToolsSlot />}
                  />
                )}
                <div className="reader-scroll">
                  <div className="paper-content">
                    <div className="reader-portal" ref={setReaderHost} />
                  </div>
                </div>
              </section>
            </>
          )}
          {panel && (
            <>
              <div className="panel-col side-dock" inert={!panelOpen} data-tauri-drag-region>
                <GroupViews groupId={active} view={CachedPanel} />
              </div>
              {panelOpen && (
                <div
                  className="dock-resize"
                  role="separator"
                  aria-label={t("header.resizePanel")}
                  aria-orientation="vertical"
                  tabIndex={0}
                  onPointerDown={startResize}
                  onKeyDown={onResizeKeyDown}
                />
              )}
            </>
          )}
        </div>
      </MachineContext.Provider>
      {/* a failure stays until it is closed (or the next one replaces it): it is there to be read */}
      {error && (
        <div ref={toastRef} className="failure" role="alert">
          <Icon name="warning" size={16} />
          <span className="failure-text">{error}</span>
          <button
            type="button"
            className="tool mini"
            aria-label={t("common:action.close")}
            onClick={() => actions.fail(null)}
          >
            <Icon name="close" size={12} />
          </button>
        </div>
      )}
      {inboxOpen && <Inbox onClose={() => setInboxOpen(false)} />}
      {/* one detail modal at a time: a member opened from a task replaces it, with a way back */}
      {memberOpen ? (
        <MemberDialog key={`${active}:${focusMember}`} groupId={active} name={focusMember} fromTask={!!taskCard} />
      ) : (
        head && taskCard && <TaskDetail key={taskCard.id} card={taskCard} />
      )}
      {creating && <NewGroup onClose={() => actions.newGroup(false)} />}
      {appSettings && <Settings />}
      <ImageViewer />
      <RemoteRequests />
      <ConfirmHost />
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
  const views = [...new Set([...recent, ...prepared])];
  return views
    .filter((id) => groupRef(id).host === groupRef(groupId).host && groups.some((g) => g.id === id))
    .slice(0, CACHED_VIEWS)
    .sort((a, b) => a - b)
    .map((id) => (
      <Activity key={id} mode={id === groupId ? "visible" : "hidden"}>
        <ChatGroup value={id}>
          <View groupId={id} />
        </ChatGroup>
      </Activity>
    ));
}

/** The open detail's tools in the reader's bar: they redraw on their own, not with the shell. */
function ReaderToolsSlot() {
  return useReaderTools();
}

/** A member's page as a modal (#617). Opened from a task, its back returns to the task (still open
 *  under it in the store); closing leaves both. */
function MemberDialog({ groupId, name, fromTask }: { groupId: number; name: string; fromTask: boolean }) {
  const { t } = useTranslation(["app", "tasks"]);
  return (
    <DetailDialog
      label={t("header.memberProfile")}
      back={
        fromTask ? (
          <button type="button" className="btn ghost mini" onClick={() => actions.setView("chat")}>
            <Icon name="back" size={14} />
            {t("tasks:back")}
          </button>
        ) : undefined
      }
      onClose={() => {
        actions.setView("chat");
        if (fromTask) actions.closeTask();
      }}
    >
      <MemberPage groupId={groupId} name={name} />
    </DetailDialog>
  );
}
