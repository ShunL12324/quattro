// Low-level DOM interaction binders for CanvasViewport: wheel zoom at the pointer,
// Safari/WKWebView gesture pinch, pointer drag & multi-touch pinch, keyboard movement, and focus reveal.
import {
  KEY_PAN_FAST,
  KEY_PAN_STEP,
  panBy,
  pinchTransform,
  type Point2D,
  REVEAL_MARGIN,
  revealClientDelta,
  type ViewportSpace,
  type ViewportTransform,
  wheelPanDelta,
  wheelZoomMultiplier,
  ZOOM_STEP,
  zoomAtPoint,
} from "./canvas-viewport-math";

const DRAG_THRESHOLD_PX = 6;

export interface InputBridge {
  getTransform: () => ViewportTransform;
  getSpace: () => ViewportSpace;
  commit: (next: ViewportTransform, user?: boolean) => void;
  reset: () => void;
  onUserReset: () => void;
  setDragging: (dragging: boolean) => void;
  onBackgroundClick: () => void;
}

interface SafariGestureEvent extends UIEvent {
  scale: number;
  clientX: number;
  clientY: number;
}

function asElement(target: EventTarget | null): Element | null {
  return target instanceof Element ? target : null;
}

function isEditableTarget(target: EventTarget | null): boolean {
  const el = asElement(target);
  if (!el) return false;
  return Boolean(el.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]'));
}

function isDragBlocked(target: EventTarget | null): boolean {
  const el = asElement(target);
  if (!el) return false;
  return Boolean(
    el.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"], [data-canvas-no-drag]'),
  );
}

function isBackgroundTarget(target: EventTarget | null): boolean {
  const el = asElement(target);
  if (!el) return true;
  return !el.closest('button, a, input, textarea, select, [role="button"], [data-flat-task]');
}

function localPoint(el: HTMLElement, clientX: number, clientY: number): Point2D {
  const rect = el.getBoundingClientRect();
  return { x: clientX - rect.left, y: clientY - rect.top };
}

function keyboardZoomAnchor(el: HTMLElement): Point2D {
  const rect = el.getBoundingClientRect();
  const active = document.activeElement;
  if (active instanceof HTMLElement && active !== el && el.contains(active)) {
    const ar = active.getBoundingClientRect();
    if (ar.width > 0 && ar.height > 0) {
      const cx = ar.left + ar.width / 2 - rect.left;
      const cy = ar.top + ar.height / 2 - rect.top;
      if (cx >= 0 && cx <= rect.width && cy >= 0 && cy <= rect.height) {
        return { x: cx, y: cy };
      }
    }
  }
  return { x: rect.width / 2, y: rect.height / 2 };
}

/** Non-passive wheel + Safari/WKWebView gesture listeners so pinch/zoom never triggers page zoom. */
export function bindWheelAndGesture(el: HTMLElement, bridge: InputBridge): () => void {
  let gestureBaseScale: number | null = null;

  const onWheel = (e: WheelEvent) => {
    const targetEl = asElement(e.target);
    if (targetEl?.closest("[data-canvas-no-wheel]")) return;
    e.preventDefault();
    const space = bridge.getSpace();
    const cur = bridge.getTransform();

    // Scrolling zooms and dragging moves, as on a map. Shift, or a wheel tilted sideways, still moves sideways.
    const sideways = e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY);
    if (e.ctrlKey || e.metaKey || !sideways) {
      if (gestureBaseScale !== null) return;
      const mult = wheelZoomMultiplier(e.deltaY, e.deltaMode, space.viewport.height);
      const anchor = localPoint(el, e.clientX, e.clientY);
      bridge.commit(zoomAtPoint(cur, cur.scale * mult, anchor, space), true);
      return;
    }

    const delta = wheelPanDelta(e.deltaX, e.deltaY, e.deltaMode, e.shiftKey, space.viewport);
    if (delta.x !== 0 || delta.y !== 0) {
      bridge.commit(panBy(cur, delta, space), true);
    }
  };

  const onGestureStart = (raw: Event) => {
    const e = raw as SafariGestureEvent;
    e.preventDefault();
    gestureBaseScale = bridge.getTransform().scale;
  };

  const onGestureChange = (raw: Event) => {
    const e = raw as SafariGestureEvent;
    e.preventDefault();
    if (gestureBaseScale === null || !Number.isFinite(e.scale) || e.scale <= 0) return;
    const anchor = localPoint(el, e.clientX, e.clientY);
    bridge.commit(zoomAtPoint(bridge.getTransform(), gestureBaseScale * e.scale, anchor, bridge.getSpace()), true);
  };

  const onGestureEnd = (raw: Event) => {
    raw.preventDefault();
    gestureBaseScale = null;
  };

  el.addEventListener("wheel", onWheel, { passive: false });
  el.addEventListener("gesturestart", onGestureStart, { passive: false });
  el.addEventListener("gesturechange", onGestureChange, { passive: false });
  el.addEventListener("gestureend", onGestureEnd, { passive: false });
  return () => {
    el.removeEventListener("wheel", onWheel);
    el.removeEventListener("gesturestart", onGestureStart);
    el.removeEventListener("gesturechange", onGestureChange);
    el.removeEventListener("gestureend", onGestureEnd);
  };
}

interface MouseDrag {
  pointerId: number;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  active: boolean;
  onBackground: boolean;
  hadPrimaryButton: boolean;
}

interface TouchEntry {
  start: Point2D;
  last: Point2D;
}

function tryCapture(el: HTMLElement, pointerId: number) {
  try {
    el.setPointerCapture(pointerId);
  } catch {
    // Synthetic events and non-primary test environments may reject capture.
  }
}

function tryRelease(el: HTMLElement, pointerId: number) {
  try {
    if (el.hasPointerCapture(pointerId)) el.releasePointerCapture(pointerId);
  } catch {
    // Ignore release errors when capture was not held.
  }
}

function createClickSuppressor(el: HTMLElement) {
  let active = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const arm = () => {
    active = true;
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
      active = false;
      timer = null;
    }, 0);
  };

  const onClickCapture = (e: MouseEvent) => {
    if (!active) return;
    active = false;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    e.preventDefault();
    e.stopPropagation();
  };

  el.addEventListener("click", onClickCapture, { capture: true });
  return {
    arm,
    dispose: () => {
      if (timer !== null) clearTimeout(timer);
      el.removeEventListener("click", onClickCapture, { capture: true });
    },
  };
}

function createTouchTracker(el: HTMLElement, bridge: InputBridge, onDragComplete: () => void) {
  const touches = new Map<number, TouchEntry>();
  let dragged = false;

  const down = (e: PointerEvent) => {
    const pt = localPoint(el, e.clientX, e.clientY);
    touches.set(e.pointerId, { start: pt, last: pt });
    if (touches.size >= 2) {
      dragged = true;
      bridge.setDragging(true);
    }
  };

  const move = (e: PointerEvent) => {
    const entry = touches.get(e.pointerId);
    if (!entry) return;
    const next = localPoint(el, e.clientX, e.clientY);
    if (touches.size >= 2) {
      const [aId, bId] = [...touches.keys()];
      const prevA = touches.get(aId)!.last;
      const prevB = touches.get(bId)!.last;
      entry.last = next;
      dragged = true;
      bridge.setDragging(true);
      bridge.commit(
        pinchTransform(
          bridge.getTransform(),
          { prevA, prevB, nextA: touches.get(aId)!.last, nextB: touches.get(bId)!.last },
          bridge.getSpace(),
        ),
        true,
      );
      return;
    }
    if (!dragged && Math.hypot(next.x - entry.start.x, next.y - entry.start.y) < DRAG_THRESHOLD_PX) return;
    if (!dragged) {
      dragged = true;
      bridge.setDragging(true);
      tryCapture(el, e.pointerId);
    }
    const delta = { x: next.x - entry.last.x, y: next.y - entry.last.y };
    entry.last = next;
    bridge.commit(panBy(bridge.getTransform(), delta, bridge.getSpace()), true);
  };

  const end = (pointerId: number) => {
    if (!touches.has(pointerId)) return;
    touches.delete(pointerId);
    tryRelease(el, pointerId);
    if (touches.size === 0) {
      if (dragged) onDragComplete();
      dragged = false;
      bridge.setDragging(false);
    }
  };

  const clear = () => {
    if (touches.size === 0) return;
    touches.clear();
    dragged = false;
    bridge.setDragging(false);
  };

  return { down, move, end, clear };
}

/** Mouse/pen threshold drag + multi-touch pan/pinch + capture-phase click suppression after drag. */
export function bindPointerPanZoom(el: HTMLElement, bridge: InputBridge): () => void {
  let drag: MouseDrag | null = null;
  const clickSuppressor = createClickSuppressor(el);
  const touch = createTouchTracker(el, bridge, clickSuppressor.arm);

  const detachWindowGuards = () => {
    window.removeEventListener("pointerup", onWindowPointerEnd);
    window.removeEventListener("pointercancel", onWindowPointerEnd);
    window.removeEventListener("blur", onWindowBlur);
  };

  const endMouseDrag = (cancelled: boolean) => {
    if (!drag) return;
    const finished = drag;
    drag = null;
    detachWindowGuards();
    tryRelease(el, finished.pointerId);
    if (finished.active) {
      bridge.setDragging(false);
      clickSuppressor.arm();
    } else if (!cancelled && finished.onBackground) {
      bridge.onBackgroundClick();
    }
  };

  function onWindowPointerEnd(e: PointerEvent) {
    if (drag && drag.pointerId === e.pointerId) {
      endMouseDrag(true);
    }
  }

  function onWindowBlur() {
    endMouseDrag(true);
    touch.clear();
  }

  const onPointerDown = (e: PointerEvent) => {
    if (isDragBlocked(e.target)) return;
    if (e.pointerType === "touch") {
      touch.down(e);
      return;
    }
    if (e.button !== 0) return;
    if (drag) endMouseDrag(true);
    drag = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      lastX: e.clientX,
      lastY: e.clientY,
      active: false,
      onBackground: isBackgroundTarget(e.target),
      hadPrimaryButton: (e.buttons & 1) !== 0,
    };
    window.addEventListener("pointerup", onWindowPointerEnd);
    window.addEventListener("pointercancel", onWindowPointerEnd);
    window.addEventListener("blur", onWindowBlur);
  };

  const onPointerMove = (e: PointerEvent) => {
    if (e.pointerType === "touch") {
      touch.move(e);
      return;
    }
    if (!drag || drag.pointerId !== e.pointerId) return;
    // Pointer left viewport before capture, released outside, and returned with no buttons down.
    if (drag.hadPrimaryButton && (e.buttons & 1) === 0) {
      endMouseDrag(true);
      return;
    }
    if (!drag.active && Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) < DRAG_THRESHOLD_PX) return;
    if (!drag.active) {
      drag.active = true;
      bridge.setDragging(true);
      tryCapture(el, e.pointerId);
    }
    const delta = { x: e.clientX - drag.lastX, y: e.clientY - drag.lastY };
    drag.lastX = e.clientX;
    drag.lastY = e.clientY;
    bridge.commit(panBy(bridge.getTransform(), delta, bridge.getSpace()), true);
  };

  const onPointerUp = (e: PointerEvent) => {
    if (e.pointerType === "touch") touch.end(e.pointerId);
    else if (drag && drag.pointerId === e.pointerId) endMouseDrag(false);
  };

  const onPointerCancel = (e: PointerEvent) => {
    if (e.pointerType === "touch") touch.end(e.pointerId);
    else if (drag && drag.pointerId === e.pointerId) endMouseDrag(true);
  };

  const onLostPointerCapture = (e: PointerEvent) => {
    // Ignore bubbling lostpointercapture from children when implicit touch/pen capture transfers to the viewport.
    if (e.target !== el) return;
    if (e.pointerType === "touch") touch.end(e.pointerId);
    else if (drag && drag.pointerId === e.pointerId) endMouseDrag(true);
  };

  el.addEventListener("pointerdown", onPointerDown);
  el.addEventListener("pointermove", onPointerMove);
  el.addEventListener("pointerup", onPointerUp);
  el.addEventListener("pointercancel", onPointerCancel);
  el.addEventListener("lostpointercapture", onLostPointerCapture);
  return () => {
    detachWindowGuards();
    clickSuppressor.dispose();
    el.removeEventListener("pointerdown", onPointerDown);
    el.removeEventListener("pointermove", onPointerMove);
    el.removeEventListener("pointerup", onPointerUp);
    el.removeEventListener("pointercancel", onPointerCancel);
    el.removeEventListener("lostpointercapture", onLostPointerCapture);
  };
}

/** Keyboard arrows + zoom/reset scoped to the canvas viewport, plus automatic pan-into-view on keyboard focus. */
export function bindViewportKeysAndFocus(el: HTMLElement, bridge: InputBridge): () => void {
  let focusFromPointer = false;
  let clearPointerTimer: ReturnType<typeof setTimeout> | null = null;

  const markPointer = () => {
    focusFromPointer = true;
    if (clearPointerTimer !== null) {
      clearTimeout(clearPointerTimer);
      clearPointerTimer = null;
    }
  };
  const schedulePointerClear = () => {
    if (clearPointerTimer !== null) clearTimeout(clearPointerTimer);
    clearPointerTimer = setTimeout(() => {
      focusFromPointer = false;
      clearPointerTimer = null;
    }, 0);
  };
  const markKeyboard = () => {
    focusFromPointer = false;
    if (clearPointerTimer !== null) {
      clearTimeout(clearPointerTimer);
      clearPointerTimer = null;
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.isComposing || e.altKey || isEditableTarget(e.target)) return;
    const step = e.shiftKey ? KEY_PAN_FAST : KEY_PAN_STEP;

    if (!e.ctrlKey && !e.metaKey) {
      const panMap: Record<string, Point2D | undefined> = {
        ArrowUp: { x: 0, y: step },
        ArrowDown: { x: 0, y: -step },
        ArrowLeft: { x: step, y: 0 },
        ArrowRight: { x: -step, y: 0 },
      };
      const delta = panMap[e.key];
      if (delta) {
        e.preventDefault();
        bridge.commit(panBy(bridge.getTransform(), delta, bridge.getSpace()), true);
        return;
      }
    }

    if (e.key === "+" || e.key === "=") {
      e.preventDefault();
      e.stopPropagation();
      const cur = bridge.getTransform();
      bridge.commit(zoomAtPoint(cur, cur.scale * ZOOM_STEP, keyboardZoomAnchor(el), bridge.getSpace()), true);
    } else if (e.key === "-" || e.key === "_") {
      e.preventDefault();
      e.stopPropagation();
      const cur = bridge.getTransform();
      bridge.commit(zoomAtPoint(cur, cur.scale / ZOOM_STEP, keyboardZoomAnchor(el), bridge.getSpace()), true);
    } else if (e.key === "0") {
      e.preventDefault();
      e.stopPropagation();
      bridge.reset();
      bridge.onUserReset();
    }
  };

  const onFocusIn = (e: FocusEvent) => {
    const target = e.target;
    if (!(target instanceof HTMLElement) || target === el || !el.contains(target)) return;
    // Prevent browser native focus-scroll from shifting our clipped container out of sync with CSS transform.
    if (el.scrollLeft !== 0) el.scrollLeft = 0;
    if (el.scrollTop !== 0) el.scrollTop = 0;
    // Clicking a partly visible task must not pan it out from under the pointer before click; keep reveal for keyboard focus.
    if (focusFromPointer) return;
    const vp = el.getBoundingClientRect();
    const tr = target.getBoundingClientRect();
    if (vp.width <= 0 || vp.height <= 0 || (tr.width <= 0 && tr.height <= 0)) return;
    const inset = bridge.getSpace().bottomInset ?? 0;
    const delta = revealClientDelta(
      { x: tr.left, y: tr.top, width: tr.width, height: tr.height },
      { x: vp.left, y: vp.top, width: vp.width, height: Math.max(1, vp.height - inset) },
      REVEAL_MARGIN,
    );
    if (delta.x !== 0 || delta.y !== 0) {
      bridge.commit(panBy(bridge.getTransform(), delta, bridge.getSpace()), true);
    }
  };

  el.addEventListener("pointerdown", markPointer, { capture: true });
  el.addEventListener("mousedown", markPointer, { capture: true });
  window.addEventListener("pointerup", schedulePointerClear, { capture: true });
  window.addEventListener("pointercancel", schedulePointerClear, { capture: true });
  document.addEventListener("keydown", markKeyboard, { capture: true });
  el.addEventListener("keydown", onKeyDown);
  el.addEventListener("focusin", onFocusIn);
  return () => {
    if (clearPointerTimer !== null) clearTimeout(clearPointerTimer);
    el.removeEventListener("pointerdown", markPointer, { capture: true });
    el.removeEventListener("mousedown", markPointer, { capture: true });
    window.removeEventListener("pointerup", schedulePointerClear, { capture: true });
    window.removeEventListener("pointercancel", schedulePointerClear, { capture: true });
    document.removeEventListener("keydown", markKeyboard, { capture: true });
    el.removeEventListener("keydown", onKeyDown);
    el.removeEventListener("focusin", onFocusIn);
  };
}
