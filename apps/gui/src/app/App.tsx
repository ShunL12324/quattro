// Desktop application shell (Silver 40926a7, slice D1 #card-567):
// TitleBar + dock-edge PanelToggle + `.columns` (Rail, Conversation, resizable right Dock). Every
// detail (task, member, file, diff, document, project overview) opens as a page of the dock (#card-1095).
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
import { OfficeBand } from "../features/office/band/OfficeBand";
import { OfficePage } from "../features/office/OfficePage";
import { DetailPage } from "../features/panel/DetailPage";
import { closePages } from "../features/panel/pages";
import { Panel } from "../features/panel/Panel";
import { ProjectPlaces } from "../features/panel/ProjectPlaces";
import { TaskDetail } from "../features/tasks/TaskDetail";
import { Api, connect, errorText, groupRef, inTauri } from "../lib/api";
import { showWaiting } from "../lib/attention";
import { followClicks } from "../lib/clicked";
import { initialPrefs, useNewLook } from "../lib/prefs";
import { actions, CACHED_VIEWS, ChatGroup, getState, useStore } from "../lib/store";
import { projectOf, several, threadsOn, threadTitle } from "../lib/threads";
import { ConfirmHost } from "../ui/Confirm";
import { NativeMenuGuard } from "../ui/nativeMenu";
import { NO_THREAD_COLUMN, useMediaQuery } from "../ui/useMediaQuery";
import { GroupHeader, PanelToggle } from "./GroupHeader";
import { ImageViewer } from "./ImageViewer";
import { Inbox } from "./Inbox";
import { BootFailure, FirstGroup, LoadingGroups } from "./Launch";
import { NewGroup } from "./NewGroup";
import { PaintWarmup } from "./PaintWarmup";
import { isMac } from "./platform";
import { Rail } from "./Rail";
import { RemoteRequests } from "./Remote";
import { Settings } from "./Settings";
import { ThreadPane } from "./Threads";
import { TitleBar } from "./TitleBar";
import { useTrafficLightInset } from "./trafficLights";

// Preparing another group must not redraw the visible conversation or panel.
const CachedChat = memo(ChatView);
const CachedPanel = memo(Panel);
const CachedPlaces = memo(ProjectPlaces);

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
  const planes = [...app.querySelectorAll<HTMLElement>(".columns > .main-card")];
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
    for (const child of plane.querySelectorAll(":scope > :not(.thread-pane)"))
      anims.push(child.animate(order({ translate: `${shift}px 0` }, { translate: "0 0" }), timing));
  });
  if (toggle && awayToggle && thereToggle) {
    const dx = thereToggle.left - awayToggle.left;
    if (Math.abs(dx) >= 0.5)
      anims.push(toggle.animate(order({ translate: `${dx}px 0` }, { translate: "0 0" }), timing));
  }
  return anims;
}

/** Captured geometry of the rail and conversation plane right before a rail toggle (clean layout,
 *  zero forced reflow). Used by `useRailMotion` to drive GPU-only transform/opacity animations. */
interface RailSnap {
  mainLeft: number;
  toggle: { x: number; y: number } | null;
  items: Map<Element, { x: number; y: number }>;
}

/** Measures the anchor point of a rail item: its icon when present (so icon-only compact rows align
 *  on the glyph rather than the wider row plate), otherwise the element itself. */
function railAnchor(el: Element): { x: number; y: number } {
  const icon = el.matches(".nav-row") ? (el.querySelector("svg") ?? el) : el;
  const r = icon.getBoundingClientRect();
  return { x: r.left, y: r.top };
}

function captureRail(app: HTMLElement | null): RailSnap | null {
  if (!app) return null;
  const main = app.querySelector<HTMLElement>(".columns > .main-card");
  if (!main) return null;
  const toggleEl = app.querySelector<HTMLElement>(".titlebar .brand .rail-toggle");
  const toggleRect = toggleEl?.getBoundingClientRect();
  const items = new Map<Element, { x: number; y: number }>();
  for (const el of app.querySelectorAll(
    ".rail .search-trigger, .rail .inbox, .rail .machine-groups, .rail .rail-util, .rail .user-row button",
  )) {
    items.set(el, railAnchor(el));
  }
  return {
    mainLeft: main.getBoundingClientRect().left,
    toggle: toggleRect ? { x: toggleRect.left, y: toggleRect.top } : null,
    items,
  };
}

/**
 * Smooth left-rail collapse & expand (#card-875): GPU-only transforms and opacity with zero
 * clip-path masks, zero mid-flight layout, and no snap at start or end.
 * - Collapse applies `.compact` immediately (one layout pass, no inherited `--rail` mutation) and
 *   glides `.main-card` left from the wide edge while the toggle, rail icons and footer buttons
 *   FLIP smoothly into their compact column.
 * - Expand removes `.compact` while `.rail-flying` keeps `.columns` at `--rail-compact`, letting
 *   `.main-card` glide right over the full-width rail (`z-index: 2 > 1`) to uncover it cleanly,
 *   then clears `.rail-flying` and the transform in the same commit when finished.
 */
function useRailMotion(compact: boolean, root: () => HTMLElement | null) {
  const [flying, setFlying] = useState(false);
  const snapRef = useRef<RailSnap | null>(null);
  const runRef = useRef<Animation[] | null>(null);

  const snapshot = useCallback(() => {
    if (reduced()) return;
    const snap = captureRail(root());
    if (!snap) return;
    snapRef.current = snap;
    setFlying(true);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useLayoutEffect(() => {
    runRef.current?.forEach((a) => a.cancel());
    runRef.current = null;
    if (!flying) return;

    let live = true;
    const before = snapRef.current;
    snapRef.current = null;
    const app = root();
    const main = app?.querySelector<HTMLElement>(".columns > .main-card");
    const rail = app?.querySelector<HTMLElement>(".rail");
    if (!before || !app || !main || !rail) {
      void Promise.resolve().then(() => live && setFlying(false));
      return () => {
        live = false;
      };
    }

    const timing: KeyframeAnimationOptions = { duration: ms("shift"), easing: token("flow"), fill: "both" };
    const anims: Animation[] = [];

    const afterMainLeft = main.getBoundingClientRect().left;
    const compactW = parseFloat(getComputedStyle(app).getPropertyValue("--rail-compact")) || 60;
    const wideW = rail.getBoundingClientRect().width;
    const startX = before.mainLeft - afterMainLeft;
    const endX = compact ? 0 : Math.max(0, wideW - compactW);
    if (Math.abs(startX - endX) >= 0.5) {
      anims.push(
        main.animate([{ transform: `translateX(${startX}px)` }, { transform: `translateX(${endX}px)` }], timing),
      );
      for (const child of main.querySelectorAll(":scope > :not(.thread-pane)")) {
        anims.push(
          child.animate(
            [{ transform: `translateX(${-startX / 2}px)` }, { transform: `translateX(${-endX / 2}px)` }],
            timing,
          ),
        );
      }
    }

    const toggleEl = app.querySelector<HTMLElement>(".titlebar .brand .rail-toggle");
    if (toggleEl && before.toggle) {
      const tr = toggleEl.getBoundingClientRect();
      const dx = before.toggle.x - tr.left;
      const dy = before.toggle.y - tr.top;
      if (Math.abs(dx) >= 0.5 || Math.abs(dy) >= 0.5) {
        anims.push(
          toggleEl.animate(
            [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "translate(0px, 0px)" }],
            timing,
          ),
        );
      }
    }

    for (const [el, prevPos] of before.items) {
      if (!el.isConnected) continue;
      const nextPos = railAnchor(el);
      const dx = prevPos.x - nextPos.x;
      const dy = prevPos.y - nextPos.y;
      if (Math.abs(dx) >= 0.5 || Math.abs(dy) >= 0.5) {
        anims.push(
          el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "translate(0px, 0px)" }], timing),
        );
      }
    }

    if (compact) {
      const fadeTiming: KeyframeAnimationOptions = { duration: ms("fade"), easing: token("ease"), fill: "both" };
      for (const bar of app.querySelectorAll(".rail .machine-bar .machine-toggle")) {
        anims.push(bar.animate([{ opacity: 0 }, { opacity: 1 }], fadeTiming));
      }
    } else {
      const mark = app.querySelector<HTMLElement>(".titlebar .brand .brand-mark");
      if (mark) {
        anims.push(
          mark.animate(
            [
              { opacity: 0, transform: "translateX(-10px)" },
              { opacity: 1, transform: "translateX(0px)" },
            ],
            { duration: ms("fade"), delay: 60, easing: token("ease"), fill: "backwards" },
          ),
        );
      }
      const labelTiming: KeyframeAnimationOptions = {
        duration: ms("fade"),
        delay: 40,
        easing: token("ease"),
        fill: "backwards",
      };
      for (const el of app.querySelectorAll(".rail .wide")) {
        anims.push(el.animate([{ opacity: 0 }, { opacity: 1 }], labelTiming));
      }
    }

    runRef.current = anims;
    void Promise.all(anims.map((a) => a.finished)).then(
      () => live && setFlying(false),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [compact, flying]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => () => runRef.current?.forEach((a) => a.cancel()), []);

  return { compact, flying, snapshot };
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
  const newLook = useNewLook();
  const place = useStore((s) => s.place);
  const view = useStore((s) => s.view);
  const focusMember = useStore((s) => s.focusMember);
  const panelOpen = useStore((s) => s.panelOpen);
  const error = useStore((s) => s.error);
  const groupsLoaded = useStore((s) => s.groupsLoaded);
  const hasGroups = useStore((s) => s.groups.length > 0);
  const creating = useStore((s) => s.creating);
  const appSettings = useStore((s) => s.appSettings);
  const toastRef = useRef<HTMLDivElement>(null);
  const appRef = useRef<HTMLDivElement>(null);

  // Unified rail collapse: manual toggle persisted, auto-collapsed below <=965px.
  // Where projects can have threads the conversation keeps about 500 px beside their column: as the window narrows,
  // first the projects fold to icons, then the side panel folds away (it opens over the conversation), last the
  // column goes. The same widths hold in every project, so the frame does not move from one to the other.
  const threaded = useStore((s) => !s.groups.length || s.groups.some((g) => g.threads));
  const narrow = useMediaQuery(threaded ? "(max-width: 1320px)" : "(max-width: 965px)");
  const [manualCompact, setManualCompact] = useState(loadRailCompact);
  const [narrowExpanded, setNarrowExpanded] = useState(false);
  const [wasNarrow, setWasNarrow] = useState(narrow);
  if (narrow !== wasNarrow) {
    setWasNarrow(narrow);
    setNarrowExpanded(false);
  }
  const project = activeGroup && projectOf(activeGroup);
  const noColumn = useMediaQuery(NO_THREAD_COLUMN);
  const threadPane = useStore((s) => !noColumn && active !== null && (newLook || threadsOn(s.groups, active)));
  const tight = useMediaQuery("(max-width: 1180px)") && threaded;
  const foldedPanel = useRef(false);
  const folding = useRef(false);
  useEffect(() => {
    // it comes back with the room, unless it was closed by hand
    if (tight ? getState().panelOpen : foldedPanel.current && !getState().panelOpen) {
      foldedPanel.current = tight;
      folding.current = true;
      actions.togglePanel();
    } else if (!tight) foldedPanel.current = false;
  }, [tight]);
  // the pages go with the panel when it is closed by hand; a window made narrow keeps what is being read
  useEffect(() => {
    // (with the new look they are not the panel's)
    if (!panelOpen && !folding.current && !initialPrefs().newLook) closePages();
    folding.current = false;
  }, [panelOpen]);
  const railAsked = narrow ? !narrowExpanded : manualCompact;
  const rail = useRailMotion(railAsked, () => appRef.current);
  const railCompact = rail.compact;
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
  }, [narrow, rail.snapshot]); // eslint-disable-line react-hooks/exhaustive-deps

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
  // what waits for the boss, on the app's icon (Dock badge / taskbar overlay)
  const waiting = useStore((s) => Object.values(s.attention).reduce((a, b) => a + b, 0));
  useEffect(() => void showWaiting(waiting), [waiting]);
  useEffect(() => (groupsLoaded ? followClicks() : undefined), [groupsLoaded]);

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
  // the office has no side panel; where a project cannot have threads there is no office
  const office = useStore((s) => s.view === "office" && s.active !== null && threadsOn(s.groups, s.active)) && head;
  const panel = head && !office;
  // every detail is a page of the dock: a member's and a task's here; a file's, a diff's, a document's and
  // the project overview from their tab
  const memberOpen = head && view === "member" && !!focusMember;
  const taskCard = useStore((s) =>
    s.taskDetail === null || s.active === null ? undefined : s.cards[s.active]?.find((c) => c.id === s.taskDetail),
  );
  const hasCaption = inTauri && !isMac;
  const lights = useTrafficLightInset();
  const desktopStyle = dockWidth !== null ? ({ "--dock-size": `${dockWidth}px` } as CSSProperties) : undefined;

  return (
    <div
      ref={appRef}
      className={[
        "desktop app",
        railCompact ? "compact" : "",
        threaded ? "threaded" : "",
        rail.flying ? "rail-flying" : "",
        !panel || !dock.laid ? "no-panel" : "",
        !panel || !dock.shown ? "panel-off" : "",
        panel && dock.shown && !dock.laid ? "dock-flying" : "",
        hasCaption ? "has-caption" : "",
        inTauri && isMac ? "is-mac" : "",
        inTauri && isMac && lights === 0 ? "is-fullscreen" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      style={desktopStyle}
      // the title bar floats over the columns and lets clicks through, so the window drags from what
      // lies under it: the frame and the gaps between planes (here), and each column's header row
      data-tauri-drag-region
    >
      <TitleBar railCompact={railCompact} onToggleRail={toggleRail} lights={lights} />
      {panel && <PanelToggle />}
      {/* a paired computer's group sets up members with that computer's engines */}
      <MachineContext.Provider value={active === null ? null : groupRef(active).host}>
        <div className={`columns ${panel ? "" : "single"}`} data-tauri-drag-region>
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
                className={`main-card chat-pane plane${threadPane ? " with-threads" : ""}`}
                data-remote={activeHost ? "" : undefined}
                data-readonly={activeHost && activeHost.state !== "online" ? "" : undefined}
              >
                {threadPane && <ThreadPane key={`threads-${project}`} project={project!} />}
                {office && <OfficePage key={`office-${project}`} project={project!} />}
                {/* the conversation and its panel wait as they are */}
                <Activity mode={office ? "hidden" : "visible"}>
                  <GroupHeader />
                  <section className="main-body">
                    <GroupViews groupId={active} view={CachedChat} />
                    {newLook && <OfficeBand key={`band-${project}`} project={project!} active={active} />}
                    {newLook && (
                      <div className="chat-pages" data-place={place ?? undefined}>
                        <GroupViews groupId={project!} view={CachedPlaces} />
                      </div>
                    )}
                  </section>
                </Activity>
              </section>
            </>
          )}
          {head && (
            <Activity mode={office ? "hidden" : "visible"}>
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
            </Activity>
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
      {/* the open detail pages, over the dock */}
      <div className="page-host" />
      {/* a member opened from a task takes its place; Back returns to the task */}
      {memberOpen ? (
        <MemberDetail key={`${active}:${focusMember}`} groupId={active} name={focusMember} />
      ) : (
        panel && taskCard && <TaskDetail key={taskCard.id} card={taskCard} />
      )}
      {creating && <NewGroup onClose={() => actions.newGroup(false)} />}
      {appSettings && <Settings />}
      <ImageViewer />
      <RemoteRequests />
      <ConfirmHost />
      {/* the WebView's own page menu never shows in the desktop app */}
      {inTauri && <NativeMenuGuard />}
      <PaintWarmup />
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

/** A member's page. Opened from a task, its Back returns to the task (still open under it in the store). */
function MemberDetail({ groupId, name }: { groupId: number; name: string }) {
  const { t } = useTranslation("app");
  // what it did and its session are the open thread's
  const thread = useStore((s) => {
    const g = s.groups.find((x) => x.id === groupId);
    return g && several(s.groups, groupId) ? threadTitle(g) : null;
  });
  return (
    <DetailPage
      label={thread === null ? t("header.memberProfile") : t("header.memberIn", { thread })}
      onClose={() => actions.setView("chat")}
    >
      <MemberPage groupId={groupId} name={name} />
    </DetailPage>
  );
}
