// Pure camera, fit, zoom-anchor, bounds, resize, and reveal math for CanvasViewport.
// World coordinates are unscaled CSS pixels from canvasLayout(route, clientWidth), which already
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
}

export interface Point2D {
  x: number;
  y: number;
}

export const DEFAULT_VIEWPORT_PADDING = 0;
export const MIN_READABLE_FIT = 0.72;
export const OVERSIZED_DEFAULT_SCALE = 0.85;
export const DEFAULT_MAX_SCALE = 2.5;
export const MIN_ABSOLUTE_SCALE = 0.15;
export const DEFAULT_MIN_SCALE_CAP = 0.35;
export const ZOOM_STEP = 1.25;
export const KEY_PAN_STEP = 64;
export const KEY_PAN_FAST = 160;
export const REVEAL_MARGIN = 16;

const WHEEL_LINE_PX = 16;
const WHEEL_ZOOM_SENSITIVITY = 0.0022;
const WHEEL_ZOOM_MAX_DELTA = 240;

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

export function validSize(size: ViewportSize): boolean {
  return Number.isFinite(size.width) && Number.isFinite(size.height) && size.width > 0 && size.height > 0;
}

export function computeLimits({ world, viewport, padding = DEFAULT_VIEWPORT_PADDING }: ViewportSpace): ViewportLimits {
  if (!validSize(world) || !validSize(viewport)) {
    return { minScale: DEFAULT_MIN_SCALE_CAP, maxScale: DEFAULT_MAX_SCALE, fitScale: 1, padding };
  }
  const availW = Math.max(1, viewport.width - padding * 2);
  const availH = Math.max(1, viewport.height - padding * 2);
  const contain = Math.min(1, availW / world.width, availH / world.height);
  const fitScale = Math.max(MIN_ABSOLUTE_SCALE, contain);
  const minScale = Math.max(MIN_ABSOLUTE_SCALE, Math.min(DEFAULT_MIN_SCALE_CAP, contain * 0.85));
  const maxScale = Math.max(DEFAULT_MAX_SCALE, fitScale);
  return { minScale, maxScale, fitScale, padding };
}

function axisBounds(scaledSize: number, viewSize: number, padding: number): [number, number] {
  if (viewSize <= padding * 2) {
    const center = (viewSize - scaledSize) / 2;
    return [center, center];
  }
  if (scaledSize + padding * 2 <= viewSize) {
    return [padding, viewSize - padding - scaledSize];
  }
  return [viewSize - padding - scaledSize, padding];
}

/** Valid translation range for a given scale so every world edge is reachable and the map cannot be lost offscreen. */
export function panBounds(space: ViewportSpace, scale: number): ViewportBounds {
  const padding = space.padding ?? DEFAULT_VIEWPORT_PADDING;
  if (!validSize(space.world) || !validSize(space.viewport)) {
    return { minX: 0, maxX: 0, minY: 0, maxY: 0 };
  }
  const [minX, maxX] = axisBounds(space.world.width * scale, space.viewport.width, padding);
  const [minY, maxY] = axisBounds(space.world.height * scale, space.viewport.height, padding);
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
 * - Ordinary maps (fit scale >= MIN_READABLE_FIT): fit entirely at readable scale (<= 1), horizontally centered.
 * - Oversized maps: stay at a readable scale and frame `focusRect` (active/urgent work) first when provided.
 */
export function computeInitialTransform(space: ViewportSpace, focusRect?: ViewportRect | null): ViewportTransform {
  const { world, viewport, padding = DEFAULT_VIEWPORT_PADDING } = space;
  if (!validSize(world) || !validSize(viewport)) {
    return { x: 0, y: 0, scale: 1 };
  }
  const availW = Math.max(1, viewport.width - padding * 2);
  const availH = Math.max(1, viewport.height - padding * 2);
  const contain = Math.min(1, availW / world.width, availH / world.height);

  if (contain >= MIN_READABLE_FIT) {
    const scale = contain;
    const sw = world.width * scale;
    const sh = world.height * scale;
    const x = (viewport.width - sw) / 2;
    const slackY = viewport.height - sh;
    const y = slackY <= padding * 2 + 24 ? slackY / 2 : padding;
    return clampTransform({ x, y, scale }, space);
  }

  const widthFit = availW / world.width;
  if (focusRect && focusRect.width > 0 && focusRect.height > 0) {
    const focusFit = Math.min(
      1,
      Math.max(1, availW - 16) / focusRect.width,
      Math.max(1, availH - 16) / focusRect.height,
    );
    const scale = widthFit >= MIN_READABLE_FIT ? Math.min(1, widthFit) : clamp(focusFit, MIN_READABLE_FIT, 1);
    const x = viewport.width / 2 - (focusRect.x + focusRect.width / 2) * scale;
    const focusScaledH = focusRect.height * scale;
    const y =
      focusScaledH <= availH - 16
        ? viewport.height / 2 - (focusRect.y + focusRect.height / 2) * scale
        : padding + 8 - focusRect.y * scale;
    return clampTransform({ x, y, scale }, space);
  }

  const scale = widthFit >= MIN_READABLE_FIT ? Math.min(1, widthFit) : OVERSIZED_DEFAULT_SCALE;
  const sw = world.width * scale;
  const x = sw + padding * 2 <= viewport.width ? (viewport.width - sw) / 2 : padding;
  return clampTransform({ x, y: padding, scale }, space);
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

/** Minimum pan delta to bring a world rect into view without changing scale. */
export function revealWorldRect(
  view: ViewportTransform,
  rect: ViewportRect,
  space: ViewportSpace,
  margin = REVEAL_MARGIN,
): ViewportTransform {
  if (!validSize(space.world) || !validSize(space.viewport)) return view;
  const left = view.x + rect.x * view.scale;
  const right = left + rect.width * view.scale;
  const top = view.y + rect.y * view.scale;
  const bottom = top + rect.height * view.scale;
  const dx = revealAxisDelta(left, right, space.viewport.width, margin);
  const dy = revealAxisDelta(top, bottom, space.viewport.height, margin);
  if (dx === 0 && dy === 0) return view;
  return panBy(view, { x: dx, y: dy }, space);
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

export function normalizeWheelDelta(delta: number, deltaMode: number, pageSize: number): number {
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
