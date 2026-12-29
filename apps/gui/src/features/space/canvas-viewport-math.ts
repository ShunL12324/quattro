// Pure camera, fit, zoom-anchor, bounds, resize, visibility, anchor, and reveal math for CanvasViewport.
// World coordinates are unscaled CSS pixels from buildTaskMap, which already
// include the map's own outer margin (default viewport padding is 0).

export interface ViewportRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ViewportSize {
  width: number;
  height: number;
}

export interface ViewportTransform {
  x: number;
  y: number;
  scale: number;
}

export interface ViewportBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

export interface ViewportLimits {
  minScale: number;
  maxScale: number;
  fitScale: number;
  padding: number;
}

export interface ViewportSpace {
  world: ViewportSize;
  viewport: ViewportSize;
  padding?: number;
  /** Optional height (px) occluded at the bottom of the viewport (e.g. floating detail card). */
  bottomInset?: number;
}

export interface Point2D {
  x: number;
  y: number;
}

export const DEFAULT_VIEWPORT_PADDING = 0;
export const MIN_READABLE_FIT = 0.72;
const OVERSIZED_DEFAULT_SCALE = 0.85;
const DEFAULT_MAX_SCALE = 2.5;
const MIN_ABSOLUTE_SCALE = 0.15;
const DEFAULT_MIN_SCALE_CAP = 0.35;
export const ZOOM_STEP = 1.25;
export const KEY_PAN_STEP = 64;
export const KEY_PAN_FAST = 160;
export const REVEAL_MARGIN = 16;

const WHEEL_LINE_PX = 16;
const WHEEL_ZOOM_SENSITIVITY = 0.0022;
const WHEEL_ZOOM_MAX_DELTA = 240;

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

export function validSize(size: ViewportSize): boolean {
  return Number.isFinite(size.width) && Number.isFinite(size.height) && size.width > 0 && size.height > 0;
}

/** Usable viewport height after subtracting any floating bottom overlay (e.g. detail strip). */
function usableHeight(viewport: ViewportSize, bottomInset = 0): number {
  const inset = Number.isFinite(bottomInset) && bottomInset > 0 ? bottomInset : 0;
  return Math.max(1, viewport.height - inset);
}

export function computeLimits({
  world,
  viewport,
  padding = DEFAULT_VIEWPORT_PADDING,
  bottomInset = 0,
}: ViewportSpace): ViewportLimits {
  if (!validSize(world) || !validSize(viewport)) {
    return { minScale: DEFAULT_MIN_SCALE_CAP, maxScale: DEFAULT_MAX_SCALE, fitScale: 1, padding };
  }
  const viewH = usableHeight(viewport, bottomInset);
  const availW = Math.max(1, viewport.width - padding * 2);
  const availH = Math.max(1, viewH - padding * 2);
  const contain = Math.min(1, availW / world.width, availH / world.height);
  const fitScale = Math.max(MIN_ABSOLUTE_SCALE, contain);
  const minScale = Math.max(MIN_ABSOLUTE_SCALE, Math.min(DEFAULT_MIN_SCALE_CAP, contain * 0.85));
  const maxScale = Math.max(DEFAULT_MAX_SCALE, fitScale);
  return { minScale, maxScale, fitScale, padding };
}

/** The map moves freely: only this much of it (px) has to stay in sight. */
const KEEP_IN_SIGHT = 80;

function axisBounds(scaledSize: number, viewSize: number): [number, number] {
  const keep = Math.min(KEEP_IN_SIGHT, scaledSize, viewSize);
  return [keep - scaledSize, viewSize - keep];
}

/** Valid translation range for a given scale: free in all directions, but the map cannot be lost offscreen. */
export function panBounds(space: ViewportSpace, scale: number): ViewportBounds {
  if (!validSize(space.world) || !validSize(space.viewport)) {
    return { minX: 0, maxX: 0, minY: 0, maxY: 0 };
  }
  const viewH = usableHeight(space.viewport, space.bottomInset);
  const [minX, maxX] = axisBounds(space.world.width * scale, space.viewport.width);
  const [minY, maxY] = axisBounds(space.world.height * scale, viewH);
  return { minX, maxX, minY, maxY };
}

export function clampTransform(view: ViewportTransform, space: ViewportSpace): ViewportTransform {
  if (!validSize(space.world) || !validSize(space.viewport)) {
    return { x: 0, y: 0, scale: 1 };
  }
  const limits = computeLimits(space);
  const scale = clamp(view.scale, limits.minScale, limits.maxScale);
  const bounds = panBounds(space, scale);
  return {
    x: clamp(view.x, bounds.minX, bounds.maxX),
    y: clamp(view.y, bounds.minY, bounds.maxY),
    scale,
  };
}

/**
 * Initial camera for a thread:
 * - Maps that fit the viewport width (`world.width <= availW`): stay at crisp native `scale = 1`, horizontally
 *   centered, scrolling vertically to `focusRect` only when `focusRect` falls below the initial fold.
 * - Wider maps (`world.width > availW`): fit at readable scale (`>= MIN_READABLE_FIT`, `<= 1`) and center
 *   `focusRect` (active/urgent work) when provided.
 */
export function computeInitialTransform(space: ViewportSpace, focusRect?: ViewportRect | null): ViewportTransform {
  const { world, viewport, padding = DEFAULT_VIEWPORT_PADDING, bottomInset = 0 } = space;
  if (!validSize(world) || !validSize(viewport)) {
    return { x: 0, y: 0, scale: 1 };
  }
  const viewH = usableHeight(viewport, bottomInset);
  const availW = Math.max(1, viewport.width - padding * 2);
  const availH = Math.max(1, viewH - padding * 2);

  if (world.width <= availW + 0.5) {
    const x = (viewport.width - world.width) / 2;
    if (world.height <= availH + 0.5) {
      const slackY = viewH - world.height;
      const y = slackY <= padding * 2 + 24 ? slackY / 2 : padding;
      return clampTransform({ x, y, scale: 1 }, space);
    }
    if (focusRect && focusRect.width > 0 && focusRect.height > 0) {
      const y =
        focusRect.y + focusRect.height <= availH - padding
          ? padding
          : focusRect.height <= availH - 16
            ? viewH / 2 - (focusRect.y + focusRect.height / 2)
            : padding + 8 - focusRect.y;
      return clampTransform({ x, y, scale: 1 }, space);
    }
    return clampTransform({ x, y: padding, scale: 1 }, space);
  }

  const widthFit = availW / world.width;
  if (focusRect && focusRect.width > 0 && focusRect.height > 0) {
    const focusFit = Math.min(
      1,
      Math.max(1, availW - 16) / focusRect.width,
      Math.max(1, availH - 16) / focusRect.height,
    );
    const scale = widthFit >= MIN_READABLE_FIT ? Math.min(1, widthFit) : clamp(focusFit, MIN_READABLE_FIT, 1);
    const focusScaledW = focusRect.width * scale;
    const x =
      focusScaledW <= availW - 16
        ? viewport.width / 2 - (focusRect.x + focusRect.width / 2) * scale
        : padding + 8 - focusRect.x * scale;
    const focusScaledH = focusRect.height * scale;
    const y =
      focusScaledH <= availH - 16
        ? viewH / 2 - (focusRect.y + focusRect.height / 2) * scale
        : padding + 8 - focusRect.y * scale;
    return clampTransform({ x, y, scale }, space);
  }

  const scale = widthFit >= MIN_READABLE_FIT ? Math.min(1, widthFit) : OVERSIZED_DEFAULT_SCALE;
  const sw = world.width * scale;
  const x = sw + padding * 2 <= viewport.width ? (viewport.width - sw) / 2 : padding;
  return clampTransform({ x, y: padding, scale }, space);
}

const FIT_MARGIN = 12;
const FIT_TOP = 8;
/** Maps shown whole at this scale or above are still as good to read as at full size. */
const WHOLE_BELOW = 0.85;

/** Camera that shows the whole map. */
export function fitTransform(space: ViewportSpace): ViewportTransform {
  if (!validSize(space.world) || !validSize(space.viewport)) return { x: 0, y: 0, scale: 1 };
  const { world, viewport } = space;
  const viewH = usableHeight(viewport, space.bottomInset);
  const scale = Math.min(1, (viewH - FIT_MARGIN * 2) / world.height, viewport.width / world.width);
  return clampTransform(
    { x: (viewport.width - world.width * scale) / 2, y: Math.max(FIT_TOP, (viewH - world.height * scale) / 2), scale },
    space,
  );
}

/** What the middle button of the zoom bar can do: show everything, go back, or nothing when all is in sight. */
export function overviewStep(view: ViewportTransform, space: ViewportSpace): "all" | "back" | null {
  if (!validSize(space.world) || !validSize(space.viewport)) return null;
  const fit = fitTransform(space).scale;
  if (Math.abs(view.scale - fit) < 0.01 && view.scale < WHOLE_BELOW) return "back";
  const viewH = usableHeight(space.viewport, space.bottomInset);
  const whole =
    view.x >= -1 &&
    view.y >= -1 &&
    view.x + space.world.width * view.scale <= space.viewport.width + 1 &&
    view.y + space.world.height * view.scale <= viewH + 1;
  return whole && view.scale > WHOLE_BELOW && view.scale < 1.01 ? null : "all";
}

/** Zooms to `nextScale` while keeping the world point under `anchor` (viewport-local px) fixed. */
export function zoomAtPoint(
  view: ViewportTransform,
  nextScale: number,
  anchor: Point2D,
  space: ViewportSpace,
): ViewportTransform {
  if (!validSize(space.world) || !validSize(space.viewport)) return view;
  const limits = computeLimits(space);
  const scale = clamp(nextScale, limits.minScale, limits.maxScale);
  const prevScale = view.scale > 0 ? view.scale : 1;
  const wx = (anchor.x - view.x) / prevScale;
  const wy = (anchor.y - view.y) / prevScale;
  return clampTransform({ x: anchor.x - wx * scale, y: anchor.y - wy * scale, scale }, space);
}

export function panBy(view: ViewportTransform, delta: Point2D, space: ViewportSpace): ViewportTransform {
  return clampTransform({ x: view.x + delta.x, y: view.y + delta.y, scale: view.scale }, space);
}

export interface PinchStep {
  prevA: Point2D;
  prevB: Point2D;
  nextA: Point2D;
  nextB: Point2D;
}

/** Simultaneous 2-finger pinch zoom and pan anchored to the live midpoint between fingers. */
export function pinchTransform(view: ViewportTransform, step: PinchStep, space: ViewportSpace): ViewportTransform {
  if (!validSize(space.world) || !validSize(space.viewport)) return view;
  const prevMidX = (step.prevA.x + step.prevB.x) / 2;
  const prevMidY = (step.prevA.y + step.prevB.y) / 2;
  const nextMidX = (step.nextA.x + step.nextB.x) / 2;
  const nextMidY = (step.nextA.y + step.nextB.y) / 2;
  const prevDist = Math.hypot(step.prevB.x - step.prevA.x, step.prevB.y - step.prevA.y);
  const nextDist = Math.hypot(step.nextB.x - step.nextA.x, step.nextB.y - step.nextA.y);
  const ratio = prevDist > 1 && nextDist > 1 ? nextDist / prevDist : 1;
  const limits = computeLimits(space);
  const scale = clamp(view.scale * ratio, limits.minScale, limits.maxScale);
  const prevScale = view.scale > 0 ? view.scale : 1;
  const wx = (prevMidX - view.x) / prevScale;
  const wy = (prevMidY - view.y) / prevScale;
  return clampTransform({ x: nextMidX - wx * scale, y: nextMidY - wy * scale, scale }, space);
}

/** Keeps the world point at the viewport center steady across container resizes. */
export function preserveOnResize(
  view: ViewportTransform,
  prevViewport: ViewportSize,
  space: ViewportSpace,
): ViewportTransform {
  if (!validSize(space.world) || !validSize(space.viewport)) return view;
  if (!validSize(prevViewport)) return clampTransform(view, space);
  const dx = (space.viewport.width - prevViewport.width) / 2;
  const dy = (space.viewport.height - prevViewport.height) / 2;
  return clampTransform({ x: view.x + dx, y: view.y + dy, scale: view.scale }, space);
}

function revealAxisDelta(start: number, end: number, limit: number, margin: number): number {
  const safeMargin = Math.min(margin, limit / 4);
  const span = end - start;
  if (span > limit - safeMargin * 2) {
    return limit / 2 - (start + end) / 2;
  }
  if (start < safeMargin) return safeMargin - start;
  if (end > limit - safeMargin) return limit - safeMargin - end;
  return 0;
}

/** Minimum pan delta to bring a world rect into view in all four directions without changing scale. */
export function revealWorldRect(
  view: ViewportTransform,
  rect: ViewportRect,
  space: ViewportSpace,
  margin = REVEAL_MARGIN,
): ViewportTransform {
  if (!validSize(space.world) || !validSize(space.viewport)) return view;
  const viewH = usableHeight(space.viewport, space.bottomInset);
  const left = view.x + rect.x * view.scale;
  const right = left + rect.width * view.scale;
  const top = view.y + rect.y * view.scale;
  const bottom = top + rect.height * view.scale;
  const dx = revealAxisDelta(left, right, space.viewport.width, margin);
  const dy = revealAxisDelta(top, bottom, viewH, margin);
  if (dx === 0 && dy === 0) return view;
  return panBy(view, { x: dx, y: dy }, space);
}

/** Whether a world rect's body is visibly inside the usable viewport in both horizontal and vertical directions. */
export function isWorldRectInView(
  view: ViewportTransform,
  rect: ViewportRect,
  space: ViewportSpace,
  margin = 0,
): boolean {
  if (!validSize(space.viewport) || rect.width <= 0 || rect.height <= 0) return false;
  const viewW = space.viewport.width;
  const viewH = usableHeight(space.viewport, space.bottomInset);
  const left = view.x + rect.x * view.scale;
  const right = left + rect.width * view.scale;
  const top = view.y + rect.y * view.scale;
  const bottom = top + rect.height * view.scale;
  const cx = left + (rect.width * view.scale) / 2;
  const cy = top + rect.height * view.scale * 0.55;
  const safeX = Math.min(margin, viewW / 4);
  const safeY = Math.min(margin, viewH / 4);
  const inX = (cx > safeX && cx < viewW - safeX) || (left <= safeX && right >= viewW - safeX);
  const inY = (cy > safeY && cy < viewH - safeY) || (top <= safeY && bottom >= viewH - safeY);
  return inX && inY;
}

/** Whether the scaled world extends past the top or bottom of the usable viewport (for scroll-edge fades). */
export function verticalOverflow(view: ViewportTransform, space: ViewportSpace): { top: boolean; bottom: boolean } {
  if (!validSize(space.world) || !validSize(space.viewport)) return { top: false, bottom: false };
  const viewH = usableHeight(space.viewport, space.bottomInset);
  return {
    top: view.y < -1,
    bottom: view.y + space.world.height * view.scale > viewH + 1,
  };
}

/** Picks the card to hold still across a live update: selected card first, else topmost visible card. */
export function pickAnchorTaskId(
  rects: ReadonlyMap<number, ViewportRect>,
  view: ViewportTransform,
  space: ViewportSpace,
  selectedTaskId: number | null,
): number | null {
  if (selectedTaskId !== null && rects.has(selectedTaskId)) return selectedTaskId;
  if (!validSize(space.viewport) || rects.size === 0) return null;
  const viewW = space.viewport.width;
  const viewH = usableHeight(space.viewport, space.bottomInset);

  let bestVisible: { id: number; rect: ViewportRect } | null = null;
  let bestBelowTop: { id: number; rect: ViewportRect } | null = null;

  for (const [id, rect] of rects) {
    const left = view.x + rect.x * view.scale;
    const right = left + rect.width * view.scale;
    const top = view.y + rect.y * view.scale;
    const bottom = top + rect.height * view.scale;

    if (bottom > 0 && top < viewH && right > 0 && left < viewW) {
      if (
        !bestVisible ||
        rect.y < bestVisible.rect.y - 0.5 ||
        (Math.abs(rect.y - bestVisible.rect.y) <= 0.5 && rect.x < bestVisible.rect.x)
      ) {
        bestVisible = { id, rect };
      }
    } else if (bottom > 0) {
      if (!bestBelowTop || rect.y < bestBelowTop.rect.y) {
        bestBelowTop = { id, rect };
      }
    }
  }
  return bestVisible?.id ?? bestBelowTop?.id ?? null;
}

/** Computes a transform that keeps an anchored card at its exact previous screen position after a layout reflow. */
export function anchorTransform(
  prevTransform: ViewportTransform,
  prevRect: ViewportRect,
  nextRect: ViewportRect,
  space: ViewportSpace,
): ViewportTransform {
  const scale = prevTransform.scale;
  const prevScreenX = prevTransform.x + prevRect.x * scale;
  const prevScreenY = prevTransform.y + prevRect.y * scale;
  return clampTransform(
    {
      x: prevScreenX - nextRect.x * scale,
      y: prevScreenY - nextRect.y * scale,
      scale,
    },
    space,
  );
}

/** Minimum pan delta to bring an element's client rect inside the viewport's client rect. */
export function revealClientDelta(
  elementRect: ViewportRect,
  viewportRect: ViewportRect,
  margin = REVEAL_MARGIN,
): Point2D {
  const left = elementRect.x - viewportRect.x;
  const right = left + elementRect.width;
  const top = elementRect.y - viewportRect.y;
  const bottom = top + elementRect.height;
  return {
    x: revealAxisDelta(left, right, viewportRect.width, margin),
    y: revealAxisDelta(top, bottom, viewportRect.height, margin),
  };
}

function normalizeWheelDelta(delta: number, deltaMode: number, pageSize: number): number {
  if (deltaMode === 1) return delta * WHEEL_LINE_PX;
  if (deltaMode === 2) return delta * (pageSize > 0 ? pageSize : 400);
  return delta;
}

export function wheelZoomMultiplier(deltaY: number, deltaMode: number, pageHeight: number): number {
  const px = clamp(normalizeWheelDelta(deltaY, deltaMode, pageHeight), -WHEEL_ZOOM_MAX_DELTA, WHEEL_ZOOM_MAX_DELTA);
  return Math.exp(-px * WHEEL_ZOOM_SENSITIVITY);
}

export function wheelPanDelta(
  deltaX: number,
  deltaY: number,
  deltaMode: number,
  shiftKey: boolean,
  viewport: ViewportSize,
): Point2D {
  const dx = normalizeWheelDelta(deltaX, deltaMode, viewport.width);
  const dy = normalizeWheelDelta(deltaY, deltaMode, viewport.height);
  if (shiftKey && dx === 0 && dy !== 0) {
    return { x: -dy, y: 0 };
  }
  return { x: -dx, y: -dy };
}

export function sameTransform(a: ViewportTransform, b: ViewportTransform): boolean {
  return Math.abs(a.x - b.x) < 0.01 && Math.abs(a.y - b.y) < 0.01 && Math.abs(a.scale - b.scale) < 0.0001;
}
