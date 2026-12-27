// Navigation, zoom/pan stage, and keyboard shortcuts for ImageViewer.
import {
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { animate } from "../design/motion";
import { collectGroupMedia } from "../features/media/chatMedia";
import type { Api } from "../lib/api";
import { actions, getState, type State, useStore, type ViewerImage } from "../lib/store";

export type ViewerState = NonNullable<State["viewer"]>;

const MAX_SCALE = 8;
/** Room the fitted image leaves around it (header band above, floating toolbar below). */
const FIT_PAD = { x: 80, y: 140 };
/** Initial conversation snapshot size from the daemon (`api.rs`). */
const INITIAL_SNAPSHOT = 200;

interface DragState {
  x: number;
  y: number;
  px: number;
  py: number;
  moved: boolean;
  onImage: boolean;
}

/** Loads older pages until an item older than `anchorKey` appears, or the start of history is reached. */
async function findOlderMedia(opts: {
  groupId: number;
  api: Api;
  cwd: string;
  anchorKey: string;
  isMounted: () => boolean;
}): Promise<{ target?: ViewerImage; reachedStart?: boolean }> {
  const { groupId, api, cwd, anchorKey, isMounted } = opts;
  while (isMounted()) {
    const more = await actions.loadOlder(groupId, INITIAL_SNAPSHOT);
    if (!isMounted()) return {};
    const freshMsgs = getState().messages[groupId] ?? [];
    const freshCwd = getState().groups.find((g) => g.id === groupId)?.cwd ?? cwd;
    const freshItems = collectGroupMedia(freshMsgs, api, groupId, freshCwd);
    const anchorIdx = freshItems.findIndex((x) => (x.key ?? x.src) === anchorKey);
    if (anchorIdx > 0) return { target: freshItems[anchorIdx - 1] };
    if (!more) return { reachedStart: true };
  }
  return {};
}

/** Tracks the active media item and steps forward/backward, loading older chat pages when needed. */
export function useViewerNavigation(viewer: ViewerState, resetViewState: () => void) {
  const api = useStore((s) => s.api);
  const chatGroupId = viewer.mode === "chat" ? viewer.groupId : null;
  const messages = useStore((s) => (chatGroupId !== null ? s.messages[chatGroupId] : undefined));
  const cwd = useStore((s) => (chatGroupId !== null ? (s.groups.find((g) => g.id === chatGroupId)?.cwd ?? "") : ""));

  const items = useMemo(() => {
    if (viewer.mode === "static") return viewer.images;
    if (!api || !messages) return [viewer.fallback];
    const list = collectGroupMedia(messages, api, viewer.groupId, cwd);
    return list.length ? list : [viewer.fallback];
  }, [viewer, api, messages, cwd]);

  const [staticIndex, setStaticIndex] = useState(() => (viewer.mode === "static" ? viewer.index : 0));
  const [currentKey, setCurrentKey] = useState(() => (viewer.mode === "chat" ? viewer.initialKey : ""));
  const [stepped, setStepped] = useState(false);
  const [reachedStart, setReachedStart] = useState(() =>
    viewer.mode === "chat" ? (getState().messages[viewer.groupId]?.length ?? 0) < INITIAL_SNAPSHOT : true,
  );
  const [loadingOlder, setLoadingOlder] = useState(false);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const index = useMemo(() => {
    if (viewer.mode === "static") return Math.min(Math.max(0, staticIndex), Math.max(0, items.length - 1));
    return items.findIndex((x) => (x.key ?? x.src) === currentKey);
  }, [viewer.mode, staticIndex, items, currentKey]);

  const item = index >= 0 ? items[index] : viewer.mode === "chat" ? viewer.fallback : items[0];
  const count = items.length;
  const hasMoreOlder = viewer.mode === "chat" && !reachedStart;
  const showNav = count > 1 || hasMoreOlder;
  const canPrev = index > 0 || (index === 0 && hasMoreOlder && !loadingOlder);
  const canNext = index >= 0 && index < count - 1;

  const stepOlder = useCallback(async () => {
    if (viewer.mode !== "chat" || reachedStart || !api) return;
    setLoadingOlder(true);
    try {
      const result = await findOlderMedia({
        groupId: viewer.groupId,
        api,
        cwd,
        anchorKey: currentKey,
        isMounted: () => mountedRef.current,
      });
      if (result.target) {
        setCurrentKey(result.target.key ?? result.target.src);
        setStepped(true);
        resetViewState();
      } else if (result.reachedStart) {
        setReachedStart(true);
      }
    } finally {
      if (mountedRef.current) setLoadingOlder(false);
    }
  }, [viewer, reachedStart, api, cwd, currentKey, resetViewState]);

  const go = useCallback(
    async (step: -1 | 1) => {
      if (loadingOlder) return;
      if (viewer.mode === "static") {
        const next = index + step;
        if (next < 0 || next >= items.length) return;
        setStaticIndex(next);
        setStepped(true);
        resetViewState();
        return;
      }
      if (index < 0) return;
      const next = index + step;
      if (next >= 0 && next < items.length) {
        const target = items[next];
        setCurrentKey(target.key ?? target.src);
        setStepped(true);
        resetViewState();
        return;
      }
      if (step < 0) await stepOlder();
    },
    [loadingOlder, viewer.mode, index, items, resetViewState, stepOlder],
  );

  return { item, index, count, stepped, loadingOlder, hasMoreOlder, showNav, canPrev, canNext, go };
}

/** Manages image fit, zoom/pan transforms, pointer drag, and smooth step-zoom animations. */
export function useImageStage(
  stage: RefObject<HTMLDivElement | null>,
  isVideo: boolean,
  itemKey: string,
  close: () => void,
) {
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [failed, setFailed] = useState(false);
  // null = fitted to the window
  const [zoom, setZoom] = useState<number | null>(null);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [box, setBox] = useState({ w: window.innerWidth, h: window.innerHeight });
  const drag = useRef<DragState | null>(null);
  const from = useRef<DOMRect | null>(null);

  useEffect(() => {
    if (isVideo) return;
    const el = stage.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    const measure = () => setBox({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [stage, isVideo, itemKey]);

  const fit = natural ? Math.min(1, (box.w - FIT_PAD.x) / natural.w, (box.h - FIT_PAD.y) / natural.h) : 1;
  const scale = zoom ?? fit;

  const reset = useCallback(() => {
    setNatural(null);
    setFailed(false);
    setZoom(null);
    setPan({ x: 0, y: 0 });
  }, []);

  /** Zooms to `next`, keeping the point under (cx, cy) (relative to the stage's centre) in place. */
  const zoomTo = (next: number, cx = 0, cy = 0) => {
    const s = Math.min(MAX_SCALE, Math.max(Math.min(fit, 0.1), next));
    if (s <= fit) {
      setZoom(null);
      setPan({ x: 0, y: 0 });
      return;
    }
    setPan((p) => ({ x: cx - ((cx - p.x) * s) / scale, y: cy - ((cy - p.y) * s) / scale }));
    setZoom(s);
  };

  // a zoom by one step (a button, a key, a click) travels there from where the image is now, also when
  // the last one is still on its way; the wheel follows the hand at once
  const glide = (next: number, cx = 0, cy = 0) => {
    from.current = stage.current?.querySelector("img")?.getBoundingClientRect() ?? null;
    zoomTo(next, cx, cy);
  };

  useLayoutEffect(() => {
    const was = from.current;
    from.current = null;
    const img = stage.current?.querySelector("img");
    if (!img) return;
    // what follows starts from the image's own place (transitions of its opacity go on)
    for (const run of img.getAnimations()) if (!(run instanceof CSSTransition)) run.cancel();
    if (!was?.width) return;
    const now = img.getBoundingClientRect();
    if (!now.width) return;
    const dx = was.x + was.width / 2 - (now.x + now.width / 2);
    const dy = was.y + was.height / 2 - (now.y + now.height / 2);
    animate(
      img,
      [
        { translate: `${dx}px ${dy}px`, scale: String(was.width / now.width) },
        { translate: "0 0", scale: "1" },
      ],
      "step",
      "ease",
    );
  }, [stage, zoom, pan]);

  const fromCentre = (e: { clientX: number; clientY: number }) => {
    const r = stage.current!.getBoundingClientRect();
    return [e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2] as const;
  };

  const onPointerDown = (e: ReactPointerEvent) => {
    if (e.button !== 0) return;
    // pointer capture makes the stage the target of what follows, so where it started is kept here
    const onImage = e.target instanceof HTMLImageElement;
    drag.current = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y, moved: false, onImage };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: ReactPointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (!d.moved && Math.hypot(dx, dy) < 3) return;
    d.moved = true;
    if (zoom !== null) setPan({ x: d.px + dx, y: d.py + dy });
  };

  const onPointerUp = (e: ReactPointerEvent) => {
    const d = drag.current;
    drag.current = null;
    if (!d || d.moved) return;
    // a plain click beside the image closes the viewer; on it, zooms in at that point or back to fit
    if (!d.onImage) close();
    else if (natural) {
      const [cx, cy] = fromCentre(e);
      if (zoom !== null) glide(fit);
      else glide(Math.max(1, fit * 2), cx, cy);
    }
  };

  const onPointerCancel = () => {
    drag.current = null;
  };

  const onWheel = (e: { clientX: number; clientY: number; deltaY: number }) => {
    if (!natural) return;
    const [cx, cy] = fromCentre(e);
    zoomTo(scale * Math.exp(-e.deltaY * 0.0015), cx, cy);
  };

  return {
    natural,
    setNatural,
    failed,
    setFailed,
    zoomed: zoom !== null,
    pan,
    fit,
    scale,
    glide,
    reset,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel,
    onWheel,
  };
}

function isPlainViewerKey(e: KeyboardEvent) {
  return !(
    e.defaultPrevented ||
    e.isComposing ||
    e.keyCode === 229 ||
    e.altKey ||
    e.ctrlKey ||
    e.metaKey ||
    e.shiftKey ||
    document.fullscreenElement
  );
}

/** Handles keyboard navigation and image zoom hotkeys while the viewer is open. */
export function useViewerShortcuts(opts: {
  isVideo: boolean;
  fit: number;
  scale: number;
  glide: (next: number) => void;
  go: (step: -1 | 1) => Promise<void>;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isPlainViewerKey(e)) return;
      const target = e.target instanceof HTMLElement ? e.target : null;
      if (target?.closest("input, textarea, select")) return;
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        if (target?.matches(".media-frame, .media-seek input, .media-volume input")) return;
        e.preventDefault();
        void opts.go(e.key === "ArrowLeft" ? -1 : 1);
        return;
      }
      if (opts.isVideo) return;
      if (e.key === "0") opts.glide(opts.fit);
      else if (e.key === "+" || e.key === "=") opts.glide(opts.scale * 1.25);
      else if (e.key === "-") opts.glide(opts.scale / 1.25);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
}
