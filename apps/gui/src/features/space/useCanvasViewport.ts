// React hook managing CanvasViewport measurement, thread-scoped camera reset, live-update / resize
// preservation, imperative actions, scroll-edge overflow fades, and DOM gesture/keyboard bindings.
import { type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { bindPointerPanZoom, bindViewportKeysAndFocus, bindWheelAndGesture } from "./canvas-viewport-input";
import {
  clampTransform,
  computeInitialTransform,
  DEFAULT_VIEWPORT_PADDING,
  fitTransform,
  isWorldRectInView,
  panBy,
  type Point2D,
  preserveOnResize,
  REVEAL_MARGIN,
  revealWorldRect,
  sameTransform,
  validSize,
  verticalOverflow,
  type ViewportRect,
  type ViewportSize,
  type ViewportSpace,
  type ViewportTransform,
  ZOOM_STEP,
  zoomAtPoint,
} from "./canvas-viewport-math";

/** Same as `--map-move` in canvas-viewport.css, plus one frame. */
const GLIDE_DURATION_MS = 440;

interface RevealOptions {
  margin?: number;
  smooth?: boolean;
}

export interface ResetOptions {
  smooth?: boolean;
}

export interface UseCanvasViewportOptions {
  worldWidth: number;
  worldHeight: number;
  resetKey: string | number;
  /** Camera the map opens with, and goes back to on `0`. Keep it stable while the map stays the same. */
  home?: (space: ViewportSpace) => ViewportTransform;
  /** While the camera is at home, go along when home moves (a live update). Off while somebody reads. */
  followHome?: boolean;
  padding?: number;
  /** Optional height (px) occluded at the bottom of the viewport (e.g. floating detail card). */
  bottomInset?: number;
  onViewportSize?: (size: ViewportSize) => void;
  onTransformChange?: (view: ViewportTransform) => void;
  onBackgroundClick?: () => void;
  /** Fires only when the reader moves the camera (never on automatic reset, reveal, anchor shift, or resize). */
  onUserInteract?: () => void;
  /** Fires when the user presses `0` to reset the camera. */
  onUserReset?: () => void;
}

export interface CanvasViewportHandle {
  reset: (focusRect?: ViewportRect, options?: ResetOptions) => void;
  /** Glides to the whole map, as the reader's own move. */
  showAll: () => void;
  zoomIn: () => void;
  zoomOut: () => void;
  revealRect: (rect: ViewportRect, options?: number | RevealOptions) => void;
  shiftBy: (delta: Point2D) => void;
  setTransform: (next: ViewportTransform, options?: ResetOptions) => void;
  isRectInView: (rect: ViewportRect, bottomInset?: number) => boolean;
  getTransform: () => ViewportTransform;
  getViewportSize: () => ViewportSize;
  getWorldSize: () => ViewportSize;
}

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
    : false;
}

function useGlideFlag() {
  const [gliding, setGliding] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancelGlide = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setGliding(false);
  }, []);

  const triggerGlide = useCallback(() => {
    if (prefersReducedMotion()) return;
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    setGliding(true);
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      setGliding(false);
    }, GLIDE_DURATION_MS);
  }, []);

  useEffect(() => cancelGlide, [cancelGlide]);
  return { gliding, cancelGlide, triggerGlide };
}

interface ResizeBinding {
  viewportRef: RefObject<HTMLDivElement | null>;
  viewportSizeRef: RefObject<ViewportSize>;
  worldRef: RefObject<ViewportSize>;
  transformRef: RefObject<ViewportTransform>;
  resetKeyRef: RefObject<string | number>;
  initializedKeyRef: RefObject<string | number | null>;
  atHomeRef: RefObject<boolean>;
  onViewportSizeRef: RefObject<((size: ViewportSize) => void) | undefined>;
  setViewportSize: (size: ViewportSize) => void;
  getSpace: () => ViewportSpace;
  commit: (next: ViewportTransform, user?: boolean, smooth?: boolean) => void;
}

function useViewportResize(binding: ResizeBinding) {
  const {
    viewportRef,
    viewportSizeRef,
    worldRef,
    transformRef,
    resetKeyRef,
    initializedKeyRef,
    atHomeRef,
    onViewportSizeRef,
    setViewportSize,
    getSpace,
    commit,
  } = binding;

  useLayoutEffect(() => {
    const el = viewportRef.current;
    if (!el) return;

    const applyMeasure = (entry?: ResizeObserverEntry) => {
      const width = el.clientWidth || Math.round(entry?.contentRect?.width ?? 0);
      const height = el.clientHeight || Math.round(entry?.contentRect?.height ?? 0);
      const prev = viewportSizeRef.current;
      if (prev.width === width && prev.height === height) return;
      const next = { width, height };
      viewportSizeRef.current = next;
      setViewportSize(next);
      onViewportSizeRef.current?.(next);
      if (
        initializedKeyRef.current === resetKeyRef.current &&
        validSize(prev) &&
        validSize(next) &&
        validSize(worldRef.current)
      ) {
        const atHome = atHomeRef.current;
        commit(preserveOnResize(transformRef.current, prev, getSpace()), false, false);
        // The camera only kept its middle: a map that was at home still is, and goes there next.
        atHomeRef.current = atHome;
      }
    };

    applyMeasure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => applyMeasure(entries[0]));
    ro.observe(el);
    return () => ro.disconnect();
  }, [
    atHomeRef,
    commit,
    getSpace,
    initializedKeyRef,
    onViewportSizeRef,
    resetKeyRef,
    setViewportSize,
    transformRef,
    viewportRef,
    viewportSizeRef,
    worldRef,
  ]);
}

interface ViewportHandleDeps {
  reset: CanvasViewportHandle["reset"];
  getSpace: () => ViewportSpace;
  commit: (next: ViewportTransform, user?: boolean, smooth?: boolean) => void;
  transformRef: RefObject<ViewportTransform>;
  viewportSizeRef: RefObject<ViewportSize>;
  worldRef: RefObject<ViewportSize>;
}

function useViewportHandle({
  reset,
  getSpace,
  commit,
  transformRef,
  viewportSizeRef,
  worldRef,
}: ViewportHandleDeps): CanvasViewportHandle {
  return useMemo<CanvasViewportHandle>(() => {
    const zoomBy = (factor: number) => {
      const space = getSpace();
      const anchor = { x: space.viewport.width / 2, y: space.viewport.height / 2 };
      const cur = transformRef.current;
      commit(zoomAtPoint(cur, cur.scale * factor, anchor, space), true, true);
    };
    return {
      reset,
      showAll: () => commit(fitTransform(getSpace()), true, true),
      zoomIn: () => zoomBy(ZOOM_STEP),
      zoomOut: () => zoomBy(1 / ZOOM_STEP),
      revealRect: (rect, revealOptions) => {
        const margin = typeof revealOptions === "number" ? revealOptions : (revealOptions?.margin ?? REVEAL_MARGIN);
        const smooth = typeof revealOptions === "object" ? Boolean(revealOptions.smooth) : false;
        commit(revealWorldRect(transformRef.current, rect, getSpace(), margin), false, smooth);
      },
      shiftBy: (delta) => commit(panBy(transformRef.current, delta, getSpace()), false, false),
      setTransform: (next, options) => commit(clampTransform(next, getSpace()), false, Boolean(options?.smooth)),
      isRectInView: (rect, bottomInsetOverride) => {
        const space = getSpace();
        const effective = bottomInsetOverride !== undefined ? { ...space, bottomInset: bottomInsetOverride } : space;
        return isWorldRectInView(transformRef.current, rect, effective);
      },
      getTransform: () => transformRef.current,
      getViewportSize: () => viewportSizeRef.current,
      getWorldSize: () => worldRef.current,
    };
  }, [commit, getSpace, reset, transformRef, viewportSizeRef, worldRef]);
}

interface ViewportInputOptions {
  viewportRef: RefObject<HTMLDivElement | null>;
  transformRef: RefObject<ViewportTransform>;
  getSpace: () => ViewportSpace;
  commit: (next: ViewportTransform, user?: boolean, smooth?: boolean) => void;
  reset: (focusRectOverride?: ViewportRect, options?: ResetOptions) => void;
  setDragging: (dragging: boolean) => void;
  onUserResetRef: RefObject<(() => void) | undefined>;
  onBackgroundClickRef: RefObject<(() => void) | undefined>;
}

/** Wheel, pointer and keyboard move the camera. */
function useViewportInput(options: ViewportInputOptions) {
  const { viewportRef, transformRef, getSpace, commit, reset, setDragging } = options;
  const { onUserResetRef, onBackgroundClickRef } = options;
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const bridge = {
      getTransform: () => transformRef.current,
      getSpace,
      commit: (next: ViewportTransform, user?: boolean) => commit(next, Boolean(user), false),
      reset: () => reset(undefined, { smooth: true }),
      onUserReset: () => onUserResetRef.current?.(),
      setDragging,
      onBackgroundClick: () => onBackgroundClickRef.current?.(),
    };
    const offWheel = bindWheelAndGesture(el, bridge);
    const offPointer = bindPointerPanZoom(el, bridge);
    const offKeys = bindViewportKeysAndFocus(el, bridge);
    return () => {
      offWheel();
      offPointer();
      offKeys();
    };
  }, [commit, getSpace, reset, setDragging, viewportRef, transformRef, onUserResetRef, onBackgroundClickRef]);
}

export function useCanvasViewport(options: UseCanvasViewportOptions) {
  const {
    worldWidth,
    worldHeight,
    resetKey,
    home = computeInitialTransform,
    followHome = false,
    padding = DEFAULT_VIEWPORT_PADDING,
    bottomInset = 0,
    onViewportSize,
    onTransformChange,
    onBackgroundClick,
    onUserInteract,
    onUserReset,
  } = options;

  const viewportRef = useRef<HTMLDivElement>(null);
  const [viewportSize, setViewportSize] = useState<ViewportSize>({ width: 0, height: 0 });
  const [transform, setTransform] = useState<ViewportTransform>({ x: 0, y: 0, scale: 1 });
  const [dragging, setDragging] = useState(false);
  const { gliding, cancelGlide, triggerGlide } = useGlideFlag();

  const transformRef = useRef<ViewportTransform>(transform);
  const viewportSizeRef = useRef<ViewportSize>(viewportSize);
  const worldRef = useRef<ViewportSize>({ width: worldWidth, height: worldHeight });
  const paddingRef = useRef(padding);
  const bottomInsetRef = useRef(bottomInset);
  const resetKeyRef = useRef<string | number>(resetKey);
  const homeRef = useRef(home);
  const homeWasRef = useRef(home);
  const atHomeRef = useRef(false);
  const followHomeRef = useRef(followHome);
  const initializedKeyRef = useRef<string | number | null>(null);
  const onViewportSizeRef = useRef(onViewportSize);
  const onTransformChangeRef = useRef(onTransformChange);
  const onBackgroundClickRef = useRef(onBackgroundClick);
  const onUserInteractRef = useRef(onUserInteract);
  const onUserResetRef = useRef(onUserReset);

  useLayoutEffect(() => {
    worldRef.current = { width: worldWidth, height: worldHeight };
    paddingRef.current = padding;
    bottomInsetRef.current = bottomInset;
    resetKeyRef.current = resetKey;
    homeRef.current = home;
    followHomeRef.current = followHome;
    onViewportSizeRef.current = onViewportSize;
    onTransformChangeRef.current = onTransformChange;
    onBackgroundClickRef.current = onBackgroundClick;
    onUserInteractRef.current = onUserInteract;
    onUserResetRef.current = onUserReset;
  });

  const getSpace = useCallback(
    (): ViewportSpace => ({
      world: worldRef.current,
      viewport: viewportSizeRef.current,
      padding: paddingRef.current,
      bottomInset: bottomInsetRef.current,
    }),
    [],
  );

  const commit = useCallback(
    (next: ViewportTransform, user = false, smooth = false) => {
      const prev = transformRef.current;
      if (!smooth) cancelGlide();
      transformRef.current = next;
      if (!sameTransform(prev, next)) {
        atHomeRef.current = false;
        if (smooth) triggerGlide();
        setTransform(next);
        onTransformChangeRef.current?.(next);
        if (user) onUserInteractRef.current?.();
      }
    },
    [cancelGlide, triggerGlide],
  );

  const reset = useCallback(
    (focusRectOverride?: ViewportRect, resetOptions?: ResetOptions) => {
      const space = getSpace();
      if (!validSize(space.world) || !validSize(space.viewport)) return;
      const next = focusRectOverride ? computeInitialTransform(space, focusRectOverride) : homeRef.current(space);
      commit(next, false, Boolean(resetOptions?.smooth));
      if (!focusRectOverride) atHomeRef.current = true;
    },
    [commit, getSpace],
  );

  useViewportResize({
    viewportRef,
    viewportSizeRef,
    worldRef,
    transformRef,
    resetKeyRef,
    initializedKeyRef,
    atHomeRef,
    onViewportSizeRef,
    setViewportSize,
    getSpace,
    commit,
  });

  useLayoutEffect(() => {
    const space: ViewportSpace = {
      world: { width: worldWidth, height: worldHeight },
      viewport: viewportSize,
      padding,
      bottomInset,
    };
    if (!validSize(space.world) || !validSize(space.viewport)) {
      if (initializedKeyRef.current !== resetKey) initializedKeyRef.current = null;
      return;
    }
    if (initializedKeyRef.current !== resetKey) {
      initializedKeyRef.current = resetKey;
      homeWasRef.current = home;
      commit(home(space), false, false);
      atHomeRef.current = true;
      return;
    }
    const homeMoved = homeWasRef.current !== home;
    homeWasRef.current = home;
    if (atHomeRef.current && followHomeRef.current) {
      commit(home(space), false, homeMoved);
      atHomeRef.current = true;
      return;
    }
    const clamped = clampTransform(transformRef.current, space);
    // An unchanged camera keeps the glide it is in.
    if (!sameTransform(clamped, transformRef.current)) commit(clamped, false, false);
  }, [home, resetKey, worldWidth, worldHeight, padding, bottomInset, viewportSize, commit]);

  useViewportInput({
    viewportRef,
    transformRef,
    getSpace,
    commit,
    reset,
    setDragging,
    onUserResetRef,
    onBackgroundClickRef,
  });

  const overflow = verticalOverflow(transform, {
    world: { width: worldWidth, height: worldHeight },
    viewport: viewportSize,
    padding,
    bottomInset,
  });

  const handle = useViewportHandle({ reset, getSpace, commit, transformRef, viewportSizeRef, worldRef });

  return { viewportRef, transform, dragging, gliding, overflow, handle };
}
