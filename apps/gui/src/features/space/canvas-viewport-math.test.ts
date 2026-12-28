import { describe, expect, it } from "vitest";

import {
  clampTransform,
  computeInitialTransform,
  computeLimits,
  MIN_READABLE_FIT,
  panBounds,
  panBy,
  pinchTransform,
  preserveOnResize,
  revealClientDelta,
  revealWorldRect,
  type ViewportSpace,
  wheelPanDelta,
  wheelZoomMultiplier,
  zoomAtPoint,
} from "./canvas-viewport-math";

describe("canvas-viewport-math", () => {
  it("fits ordinary maps at native scale 1 and scales down mildly taller maps to a readable fit", () => {
    const exactSpace: ViewportSpace = { world: { width: 389, height: 300 }, viewport: { width: 389, height: 321 } };
    const exact = computeInitialTransform(exactSpace);
    expect(exact.scale).toBe(1);
    expect(exact.x).toBe(0);
    expect(exact.y).toBeCloseTo(10.5, 2);

    // Tall panel: ordinary short map sits cleanly near the top instead of stranded mid-panel.
    const tallPanel: ViewportSpace = { world: { width: 380, height: 280 }, viewport: { width: 580, height: 844 } };
    const tall = computeInitialTransform(tallPanel);
    expect(tall.scale).toBe(1);
    expect(tall.x).toBeCloseTo(100, 2);
    expect(tall.y).toBe(0);

    // Mildly taller ordinary map (321 / 400 = 0.8025 >= 0.72) fits entirely.
    const mild: ViewportSpace = { world: { width: 389, height: 400 }, viewport: { width: 389, height: 321 } };
    const fitted = computeInitialTransform(mild);
    expect(fitted.scale).toBeCloseTo(321 / 400, 4);
    expect(fitted.x).toBeCloseTo((389 - 389 * fitted.scale) / 2, 2);
    expect(fitted.y).toBeCloseTo(0, 2);
  });

  it("keeps oversized maps at readable scale and frames urgent/active initialFocus first", () => {
    const space: ViewportSpace = { world: { width: 1200, height: 1800 }, viewport: { width: 389, height: 321 } };
    const urgent = { x: 640, y: 920, width: 220, height: 120 };
    const view = computeInitialTransform(space, urgent);

    expect(view.scale).toBeGreaterThanOrEqual(MIN_READABLE_FIT);
    expect(view.scale).toBeLessThanOrEqual(1);

    // Urgent rect center should land near viewport center.
    const screenCenterX = view.x + (urgent.x + urgent.width / 2) * view.scale;
    const screenCenterY = view.y + (urgent.y + urgent.height / 2) * view.scale;
    expect(screenCenterX).toBeCloseTo(389 / 2, 1);
    expect(screenCenterY).toBeCloseTo(321 / 2, 1);

    // Without focusRect, oversized map starts at top-left at readable scale.
    const noFocus = computeInitialTransform(space, null);
    expect(noFocus.scale).toBeGreaterThanOrEqual(MIN_READABLE_FIT);
    expect(noFocus.x).toBe(0);
    expect(noFocus.y).toBe(0);
  });

  it("keeps the world point under the pointer anchored during zoom in and zoom out", () => {
    const space: ViewportSpace = { world: { width: 1000, height: 900 }, viewport: { width: 400, height: 300 } };
    const start = { x: -200, y: -150, scale: 1 };
    const anchor = { x: 270, y: 110 };

    const worldBeforeX = (anchor.x - start.x) / start.scale;
    const worldBeforeY = (anchor.y - start.y) / start.scale;

    const zoomedIn = zoomAtPoint(start, 1.8, anchor, space);
    expect(zoomedIn.scale).toBeCloseTo(1.8, 4);
    expect((anchor.x - zoomedIn.x) / zoomedIn.scale).toBeCloseTo(worldBeforeX, 3);
    expect((anchor.y - zoomedIn.y) / zoomedIn.scale).toBeCloseTo(worldBeforeY, 3);

    const zoomedOut = zoomAtPoint(zoomedIn, 0.9, anchor, space);
    expect(zoomedOut.scale).toBeCloseTo(0.9, 4);
    expect((anchor.x - zoomedOut.x) / zoomedOut.scale).toBeCloseTo(worldBeforeX, 3);
    expect((anchor.y - zoomedOut.y) / zoomedOut.scale).toBeCloseTo(worldBeforeY, 3);
  });

  it("lets panning reach all four world edges and never loses the map offscreen", () => {
    const space: ViewportSpace = { world: { width: 800, height: 600 }, viewport: { width: 400, height: 300 } };
    const bounds = panBounds(space, 1);
    expect(bounds).toEqual({ minX: -400, maxX: 0, minY: -300, maxY: 0 });

    const topLeft = panBy({ x: -200, y: -150, scale: 1 }, { x: 999, y: 999 }, space);
    expect(topLeft).toEqual({ x: 0, y: 0, scale: 1 });

    const bottomRight = panBy({ x: -200, y: -150, scale: 1 }, { x: -999, y: -999 }, space);
    expect(bottomRight).toEqual({ x: -400, y: -300, scale: 1 });

    // Undersized map stays inside the viewport.
    const small: ViewportSpace = { world: { width: 200, height: 150 }, viewport: { width: 400, height: 300 } };
    const smallBounds = panBounds(small, 1);
    expect(smallBounds).toEqual({ minX: 0, maxX: 200, minY: 0, maxY: 150 });
    expect(clampTransform({ x: -500, y: 500, scale: 1 }, small)).toEqual({ x: 0, y: 150, scale: 1 });
  });

  it("supports simultaneous two-finger pinch zoom and pan anchored to finger midpoint", () => {
    const space: ViewportSpace = { world: { width: 1000, height: 800 }, viewport: { width: 400, height: 300 } };
    const start = { x: -200, y: -150, scale: 1 };
    const prevA = { x: 150, y: 120 };
    const prevB = { x: 250, y: 120 };
    // Double finger distance (2x zoom) and shift midpoint right by 30px, down by 20px.
    const nextA = { x: 130, y: 140 };
    const nextB = { x: 330, y: 140 };

    const worldMidX = (200 - start.x) / start.scale;
    const worldMidY = (120 - start.y) / start.scale;

    const after = pinchTransform(start, { prevA, prevB, nextA, nextB }, space);
    expect(after.scale).toBeCloseTo(2, 4);
    expect((230 - after.x) / after.scale).toBeCloseTo(worldMidX, 2);
    expect((140 - after.y) / after.scale).toBeCloseTo(worldMidY, 2);
  });

  it("preserves viewport center across container resizes and minimally reveals off-screen rects", () => {
    const start = { x: -300, y: -200, scale: 1.5 };
    const prevVp = { width: 400, height: 300 };
    const nextSpace: ViewportSpace = { world: { width: 1000, height: 800 }, viewport: { width: 520, height: 380 } };

    const centerWorldX = (prevVp.width / 2 - start.x) / start.scale;
    const centerWorldY = (prevVp.height / 2 - start.y) / start.scale;

    const resized = preserveOnResize(start, prevVp, nextSpace);
    expect(resized.scale).toBe(1.5);
    expect((nextSpace.viewport.width / 2 - resized.x) / resized.scale).toBeCloseTo(centerWorldX, 2);
    expect((nextSpace.viewport.height / 2 - resized.y) / resized.scale).toBeCloseTo(centerWorldY, 2);

    // Reveal off-screen right/bottom world rect without changing scale.
    const view = { x: 0, y: 0, scale: 1 };
    const space: ViewportSpace = { world: { width: 1000, height: 800 }, viewport: { width: 400, height: 300 } };
    const revealed = revealWorldRect(view, { x: 520, y: 420, width: 120, height: 80 }, space, 16);
    expect(revealed.scale).toBe(1);
    expect(revealed.x + 640).toBeLessThanOrEqual(400 - 16 + 0.01);
    expect(revealed.y + 500).toBeLessThanOrEqual(300 - 16 + 0.01);

    // Already-visible rect causes zero movement.
    const same = revealWorldRect(view, { x: 40, y: 40, width: 120, height: 80 }, space, 16);
    expect(same).toEqual(view);

    // Client delta helper computes minimal shift for focus-into-view.
    const delta = revealClientDelta(
      { x: 500, y: 40, width: 100, height: 40 },
      { x: 100, y: 20, width: 380, height: 300 },
      16,
    );
    expect(delta.x).toBe(380 - 16 - (500 - 100 + 100));
    expect(delta.y).toBe(0);
  });

  it("normalizes wheel pan/zoom deltas including Shift+wheel horizontal pan and huge map minScale", () => {
    const vp = { width: 400, height: 300 };
    expect(wheelPanDelta(0, 60, 0, true, vp)).toEqual({ x: -60, y: 0 });
    expect(wheelPanDelta(40, 0, 0, true, vp)).toEqual({ x: -40, y: -0 });
    expect(wheelPanDelta(12, 30, 0, false, vp)).toEqual({ x: -12, y: -30 });

    expect(wheelZoomMultiplier(-100, 0, 300)).toBeGreaterThan(1.15);
    expect(wheelZoomMultiplier(100, 0, 300)).toBeLessThan(0.88);
    // Extreme spikes are clamped cleanly.
    expect(wheelZoomMultiplier(-10000, 0, 300)).toBeCloseTo(wheelZoomMultiplier(-240, 0, 300), 6);

    // Very large 73-task map still allows zooming out to overview while capping minScale >= 0.15.
    const huge = computeLimits({
      world: { width: 1600, height: 2400 },
      viewport: { width: 389, height: 321 },
      padding: 0,
    });
    expect(huge.minScale).toBeGreaterThanOrEqual(0.15);
    expect(huge.minScale).toBeLessThan(0.35);
    expect(huge.maxScale).toBe(2.5);
  });
});
