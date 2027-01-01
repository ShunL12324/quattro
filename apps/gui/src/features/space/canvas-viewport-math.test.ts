import { describe, expect, it } from "vitest";

import {
  anchorTransform,
  clampTransform,
  computeInitialTransform,
  computeLimits,
  fitTransform,
  isWorldRectInView,
  MIN_READABLE_FIT,
  overflowOf,
  overviewStep,
  panBounds,
  panBy,
  pickAnchorTaskId,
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
  it("fits ordinary maps at native scale 1 and scrolls vertically on taller normal-width maps", () => {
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

    // Normal-width taller map keeps crisp native scale = 1 and starts at top (vertical scroll handles height).
    const taller: ViewportSpace = { world: { width: 389, height: 600 }, viewport: { width: 389, height: 321 } };
    const fitted = computeInitialTransform(taller);
    expect(fitted.scale).toBe(1);
    expect(fitted.x).toBe(0);
    expect(fitted.y).toBe(0);

    // Normal-width taller map with below-fold initialFocus scrolls directly to it at scale = 1.
    const focused = computeInitialTransform(taller, { x: 16, y: 460, width: 170, height: 80 });
    expect(focused.scale).toBe(1);
    expect(focused.y + 460).toBeGreaterThanOrEqual(0);
    expect(focused.y + 540).toBeLessThanOrEqual(321);
  });

  it("left-aligns very wide 1,298 px dense groups at 389 px so headers and fold actions stay reachable", () => {
    const dense: ViewportSpace = { world: { width: 1298, height: 920 }, viewport: { width: 389, height: 321 } };
    const initial = computeInitialTransform(dense, null);
    expect(initial.scale).toBeGreaterThanOrEqual(MIN_READABLE_FIT);
    expect(initial.x).toBe(0);
    expect(initial.y).toBe(0);

    // Even if initialFocus spans the entire 1,298 px dense group, keep the left edge in sight instead of hiding the header left.
    const wideFocus = computeInitialTransform(dense, { x: 8, y: 40, width: 1280, height: 220 });
    expect(wideFocus.scale).toBeGreaterThanOrEqual(MIN_READABLE_FIT);
    expect(wideFocus.x).toBeGreaterThanOrEqual(0);
    expect(wideFocus.x).toBeLessThanOrEqual(8);

    // Pan bounds reach the far right edge of the dense group.
    const bounds = panBounds(dense, initial.scale);
    expect(bounds.minX).toBeLessThanOrEqual(389 - 1298 * initial.scale);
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

  it("pans freely in all directions and never loses the map offscreen", () => {
    const space: ViewportSpace = { world: { width: 800, height: 600 }, viewport: { width: 400, height: 300 } };
    expect(panBounds(space, 1)).toEqual({ minX: -720, maxX: 320, minY: -520, maxY: 220 });

    const topLeft = panBy({ x: -200, y: -150, scale: 1 }, { x: 999, y: 999 }, space);
    expect(topLeft).toEqual({ x: 320, y: 220, scale: 1 });

    const bottomRight = panBy({ x: -200, y: -150, scale: 1 }, { x: -999, y: -999 }, space);
    expect(bottomRight).toEqual({ x: -720, y: -520, scale: 1 });

    // A map smaller than its window moves as well.
    const small: ViewportSpace = { world: { width: 200, height: 60 }, viewport: { width: 400, height: 300 } };
    expect(panBounds(small, 1)).toEqual({ minX: -120, maxX: 320, minY: 0, maxY: 240 });
    expect(clampTransform({ x: -500, y: 500, scale: 1 }, small)).toEqual({ x: -120, y: 240, scale: 1 });
  });

  it("offers to show all, or to go back, only when there is more to see", () => {
    const wide: ViewportSpace = { world: { width: 1600, height: 500 }, viewport: { width: 400, height: 500 } };
    const whole = fitTransform(wide);
    expect(whole.scale).toBeCloseTo(0.25, 4);
    expect(overviewStep({ x: 0, y: 0, scale: 1 }, wide)).toBe("all");
    expect(overviewStep(whole, wide)).toBe("back");

    const small: ViewportSpace = { world: { width: 300, height: 200 }, viewport: { width: 400, height: 500 } };
    expect(overviewStep(fitTransform(small), small)).toBeNull();
    expect(overviewStep({ x: -120, y: 0, scale: 1 }, small)).toBe("all");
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

  it("keeps the middle and the top across container resizes and minimally reveals off-screen rects", () => {
    const start = { x: -300, y: -200, scale: 1.5 };
    const prevVp = { width: 400, height: 300 };
    const nextSpace: ViewportSpace = { world: { width: 1000, height: 800 }, viewport: { width: 520, height: 380 } };

    const centerWorldX = (prevVp.width / 2 - start.x) / start.scale;

    const resized = preserveOnResize(start, prevVp, nextSpace);
    expect(resized.scale).toBe(1.5);
    expect((nextSpace.viewport.width / 2 - resized.x) / resized.scale).toBeCloseTo(centerWorldX, 2);
    expect(resized.y).toBe(start.y);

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

  it("checks visibility in all four directions with bottomInset, scroll fades, and anchor preservation", () => {
    const space: ViewportSpace = {
      world: { width: 1200, height: 1000 },
      viewport: { width: 400, height: 300 },
      bottomInset: 100,
    };
    const view = { x: -300, y: -250, scale: 1 };

    // Inside usable area (x in [300, 700], y in [250, 450])
    expect(isWorldRectInView(view, { x: 400, y: 300, width: 120, height: 60 }, space)).toBe(true);
    // Off top, bottom (behind bottomInset), left, right
    expect(isWorldRectInView(view, { x: 400, y: 120, width: 120, height: 60 }, space)).toBe(false);
    expect(isWorldRectInView(view, { x: 400, y: 470, width: 120, height: 60 }, space)).toBe(false);
    expect(isWorldRectInView(view, { x: 100, y: 300, width: 120, height: 60 }, space)).toBe(false);
    expect(isWorldRectInView(view, { x: 750, y: 300, width: 120, height: 60 }, space)).toBe(false);

    // Vertical overflow accounts for bottomInset.
    expect(overflowOf({ x: 0, y: 0, scale: 1 }, space)).toMatchObject({ top: false, bottom: true });
    expect(overflowOf({ x: 0, y: -800, scale: 1 }, space)).toMatchObject({ top: true, bottom: false });

    const { width } = space.world;
    expect(overflowOf({ x: 0, y: 0, scale: 1 }, space)).toMatchObject({
      left: false,
      right: width > space.viewport.width,
    });
    expect(overflowOf({ x: -20, y: 0, scale: 0.01 }, space)).toMatchObject({ left: true, right: false });

    // Anchor prefers selected task, else the one nearest the middle, and keeps screen position exact at any scale.
    const rects = new Map([
      [10, { x: 20, y: 80, width: 160, height: 50 }],
      [20, { x: 20, y: 270, width: 160, height: 50 }],
      [30, { x: 20, y: 360, width: 160, height: 50 }],
    ]);
    expect(pickAnchorTaskId(rects, { x: 0, y: -250, scale: 1 }, space, null)).toBe(30);
    expect(pickAnchorTaskId(rects, { x: 0, y: -250, scale: 1 }, space, 20)).toBe(20);

    const prevTransform = { x: -120, y: -400, scale: 1.5 };
    const prevRect = { x: 100, y: 320, width: 160, height: 50 };
    const nextRect = { x: 140, y: 520, width: 160, height: 50 };
    const anchored = anchorTransform(prevTransform, prevRect, nextRect, space);
    expect(anchored.scale).toBe(1.5);
    expect(anchored.x + nextRect.x * anchored.scale).toBeCloseTo(prevTransform.x + prevRect.x * 1.5, 2);
    expect(anchored.y + nextRect.y * anchored.scale).toBeCloseTo(prevTransform.y + prevRect.y * 1.5, 2);
  });
});
