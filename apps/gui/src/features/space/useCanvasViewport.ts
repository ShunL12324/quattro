// React hook managing CanvasViewport measurement, thread-scoped camera reset, live-update / resize
// preservation, imperative actions, and DOM gesture/keyboard bindings.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { bindPointerPanZoom, bindViewportKeysAndFocus, bindWheelAndGesture } from "./canvas-viewport-input";
import {
  clampTransform,
  computeInitialTransform,
  DEFAULT_VIEWPORT_PADDING,
  preserveOnResize,
  REVEAL_MARGIN,
  revealWorldRect,
  sameTransform,
  validSize,
  type ViewportRect,
  type ViewportSize,
  type ViewportSpace,
  type ViewportTransform,
  ZOOM_STEP,
  zoomAtPoint,
} from "./canvas-viewport-math";

export interface UseCanvasViewportOptions {
  worldWidth: number;
  worldHeight: number;
  resetKey: string | number;
  initialFocus?: ViewportRect | null;
  padding?: number;
  onViewportSize?: (size: ViewportSize) => void;
  onTransformChange?: (view: ViewportTransform) => void;
  onBackgroundClick?: () => void;
}

export interface CanvasViewportHandle {
  reset: () => void;
  zoomIn: () => void;
  zoomOut: () => void;
  revealRect: (rect: ViewportRect, margin?: number) => void;
  getTransform: () => ViewportTransform;
}

export function useCanvasViewport(options: UseCanvasViewportOptions) {
  const {
    worldWidth,
    worldHeight,
    resetKey,
    initialFocus = null,
    padding = DEFAULT_VIEWPORT_PADDING,
    onViewportSize,
    onTransformChange,
    onBackgroundClick,
  } = options;

  const viewportRef = useRef<HTMLDivElement>(null);
  const [viewportSize, setViewportSize] = useState<ViewportSize>({ width: 0, height: 0 });
  const [transform, setTransform] = useState<ViewportTransform>({ x: 0, y: 0, scale: 1 });
  const [dragging, setDragging] = useState(false);

  const transformRef = useRef<ViewportTransform>(transform);
  const viewportSizeRef = useRef<ViewportSize>(viewportSize);
  const worldRef = useRef<ViewportSize>({ width: worldWidth, height: worldHeight });
  const paddingRef = useRef(padding);
  const resetKeyRef = useRef<string | number>(resetKey);
  const initialFocusRef = useRef<ViewportRect | null>(initialFocus);
  const initializedKeyRef = useRef<string | number | null>(null);
  const onViewportSizeRef = useRef(onViewportSize);
  const onTransformChangeRef = useRef(onTransformChange);
  const onBackgroundClickRef = useRef(onBackgroundClick);

  useLayoutEffect(() => {
    worldRef.current = { width: worldWidth, height: worldHeight };
    paddingRef.current = padding;
    resetKeyRef.current = resetKey;
    initialFocusRef.current = initialFocus;
    onViewportSizeRef.current = onViewportSize;
    onTransformChangeRef.current = onTransformChange;
    onBackgroundClickRef.current = onBackgroundClick;
  });

  const getSpace = useCallback(
    (): ViewportSpace => ({
      world: worldRef.current,
      viewport: viewportSizeRef.current,
      padding: paddingRef.current,
    }),
    [],
  );

  const commit = useCallback((next: ViewportTransform) => {
    const prev = transformRef.current;
    transformRef.current = next;
    if (!sameTransform(prev, next)) {
      setTransform(next);
      onTransformChangeRef.current?.(next);
    }
  }, []);

  const reset = useCallback(() => {
    const space = getSpace();
    if (!validSize(space.world) || !validSize(space.viewport)) return;
    commit(computeInitialTransform(space, initialFocusRef.current));
  }, [commit, getSpace]);

  const zoomBy = useCallback(
    (factor: number) => {
      const space = getSpace();
      const anchor = { x: space.viewport.width / 2, y: space.viewport.height / 2 };
      const cur = transformRef.current;
      commit(zoomAtPoint(cur, cur.scale * factor, anchor, space));
    },
    [commit, getSpace],
  );

  const revealRect = useCallback(
    (rect: ViewportRect, margin = REVEAL_MARGIN) => {
      commit(revealWorldRect(transformRef.current, rect, getSpace(), margin));
    },
    [commit, getSpace],
  );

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
        commit(preserveOnResize(transformRef.current, prev, getSpace()));
      }
    };

    applyMeasure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => applyMeasure(entries[0]));
    ro.observe(el);
    return () => ro.disconnect();
  }, [commit, getSpace]);

  useLayoutEffect(() => {
    const space: ViewportSpace = {
      world: { width: worldWidth, height: worldHeight },
      viewport: viewportSize,
      padding,
    };
    if (!validSize(space.world) || !validSize(space.viewport)) {
      if (initializedKeyRef.current !== resetKey) initializedKeyRef.current = null;
      return;
    }
    if (initializedKeyRef.current !== resetKey) {
      initializedKeyRef.current = resetKey;
      commit(computeInitialTransform(space, initialFocusRef.current));
      return;
    }
    commit(clampTransform(transformRef.current, space));
  }, [resetKey, worldWidth, worldHeight, padding, viewportSize, commit]);

  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const bridge = {
      getTransform: () => transformRef.current,
      getSpace,
      commit,
      reset,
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
  }, [commit, getSpace, reset]);

  const handle = useMemo<CanvasViewportHandle>(
    () => ({
      reset,
      zoomIn: () => zoomBy(ZOOM_STEP),
      zoomOut: () => zoomBy(1 / ZOOM_STEP),
      revealRect,
      getTransform: () => transformRef.current,
    }),
    [reset, zoomBy, revealRect],
  );

  return { viewportRef, transform, dragging, handle };
}
