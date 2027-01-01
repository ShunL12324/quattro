// Zoom and pan for a column that scrolls like any other list: the wheel scrolls it, and only with Ctrl does it zoom.
import { type MouseEvent, type PointerEvent, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { type Point2D, wheelZoomMultiplier, ZOOM_STEP } from "./canvas-viewport-math";

const LEAST = 0.5;
const MOST = 2.5;
/** A press that moves less than this (px) is a click. */
const DRAG_FROM = 6;

export function useColumnZoom() {
  const ref = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const was = useRef(1);
  /** The point (from the column's corner) that stays where it is while the scale changes. */
  const still = useRef<Point2D | null>(null);

  const zoomTo = useCallback((next: (scale: number) => number, at: Point2D | null = null) => {
    still.current = at;
    setScale((scale) => {
      const to = Math.min(MOST, Math.max(LEAST, next(scale)));
      return Math.abs(to - 1) < 0.02 ? 1 : to;
    });
  }, []);
  const zoomIn = useCallback(() => zoomTo((scale) => scale * ZOOM_STEP), [zoomTo]);
  const zoomOut = useCallback(() => zoomTo((scale) => scale / ZOOM_STEP), [zoomTo]);
  const reset = useCallback(() => zoomTo(() => 1), [zoomTo]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || was.current === scale) return;
    const by = scale / was.current;
    const { x, y } = still.current ?? { x: el.clientWidth / 2, y: 0 };
    el.scrollLeft = (el.scrollLeft + x) * by - x;
    el.scrollTop = (el.scrollTop + y) * by - y;
    was.current = scale;
  }, [scale]);

  // (React's own wheel listener is passive: it could not keep the whole page from zooming)
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const box = el.getBoundingClientRect();
      const by = wheelZoomMultiplier(e.deltaY, e.deltaMode, el.clientHeight);
      zoomTo((scale) => scale * by, { x: e.clientX - box.left, y: e.clientY - box.top });
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === "+" || e.key === "=") zoomIn();
      else if (e.key === "-") zoomOut();
      else if (e.key === "0") reset();
      else return;
      e.preventDefault();
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("keydown", onKey);
    return () => {
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("keydown", onKey);
    };
  }, [zoomTo, zoomIn, zoomOut, reset]);

  return { ref, scale, zoomIn, zoomOut, reset, drag: useDrag(ref) };
}

/** Dragging with the mouse moves the column; a finger scrolls it anyway. */
function useDrag(ref: React.RefObject<HTMLDivElement | null>) {
  const from = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const moved = useRef(false);
  const end = () => (from.current = null);
  return {
    onPointerDown: (e: PointerEvent) => {
      const el = ref.current;
      moved.current = false;
      if (!el || e.pointerType !== "mouse" || e.button !== 0) return;
      const box = el.getBoundingClientRect();
      // (the scroll bar is no part of the column)
      if (e.clientX > box.left + el.clientWidth || e.clientY > box.top + el.clientHeight) return;
      from.current = { x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop };
    },
    onPointerMove: (e: PointerEvent) => {
      const el = ref.current;
      const start = from.current;
      if (!el || !start) return;
      if (!(e.buttons & 1)) return void end();
      const [x, y] = [e.clientX - start.x, e.clientY - start.y];
      if (!moved.current) {
        if (Math.hypot(x, y) < DRAG_FROM) return;
        moved.current = true;
        el.setPointerCapture(e.pointerId);
      }
      el.scrollLeft = start.left - x;
      el.scrollTop = start.top - y;
    },
    onPointerUp: end,
    onPointerCancel: end,
    // (what was dragged was not clicked)
    onClickCapture: (e: MouseEvent) => {
      if (!moved.current) return;
      moved.current = false;
      e.preventDefault();
      e.stopPropagation();
    },
  };
}
