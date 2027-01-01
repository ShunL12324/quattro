// The picture behind the words: hands the scene, the camera and the size to the renderer, and follows the map as it
// moves. It draws nothing while nothing changes.
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import type { ViewportSize, ViewportTransform } from "../canvas-viewport-math";
import type { CrystalLayout } from "./layout";
import { crystalStage, type Opening, type Theme } from "./stage";

/** A little longer than the map glides (`--map-move`). */
const GLIDE_MS = 520;

function onTheme(changed: () => void) {
  const observer = new MutationObserver(changed);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  return () => observer.disconnect();
}
const themeNow = (): Theme => {
  const { theme } = document.documentElement.dataset;
  return theme === "paper" || theme === "light" ? "light" : "dark";
};

function onDensity(changed: () => void) {
  window.addEventListener("resize", changed);
  return () => window.removeEventListener("resize", changed);
}
const densityNow = () => window.devicePixelRatio || 1;

/** Where the words stand in this frame, also in the middle of a glide. */
function viewNow(world: Element): ViewportTransform {
  const { a, e, f } = new DOMMatrix(getComputedStyle(world).transform);
  return { x: e, y: f, scale: a };
}
const near = (a: ViewportTransform, b: ViewportTransform) =>
  Math.abs(a.x - b.x) < 0.05 && Math.abs(a.y - b.y) < 0.05 && Math.abs(a.scale - b.scale) < 0.0005;

export function CrystalPicture({
  layout,
  view,
  size,
  thread,
  onUnavailable,
}: {
  layout: CrystalLayout;
  view: ViewportTransform;
  size: ViewportSize;
  /** The picture of another thread is not shown in its place. */
  thread: string;
  onUnavailable: () => void;
}) {
  const placeRef = useRef<HTMLDivElement>(null);
  // (nor one that runs the other way, when the view got wide or narrow)
  const shows = `${thread} ${layout.narrow}`;
  const [opening, setOpening] = useState<Opening>({ shows });
  if (opening.shows !== shows) setOpening({ shows });
  const [readyOf, setReadyOf] = useState<Opening | null>(null);
  const theme = useSyncExternalStore(onTheme, themeNow);
  const density = useSyncExternalStore(onDensity, densityNow);

  useLayoutEffect(() => {
    const stage = crystalStage();
    if (!stage) return onUnavailable();
    const user = { ready: setReadyOf, unavailable: onUnavailable };
    stage.show(placeRef.current!, user);
    return () => stage.leave(user);
  }, [onUnavailable]);

  useLayoutEffect(() => {
    crystalStage()?.resize({ ...size, dpr: density });
  }, [size, density]);

  useEffect(() => {
    const world = placeRef.current?.parentElement?.querySelector("[data-canvas-world]");
    if (!world || !size.width || !size.height) return;
    const draw = (at: ViewportTransform) =>
      crystalStage()?.update(layout.scene, { ...layout.camera, view: at }, theme, opening);
    const until = performance.now() + GLIDE_MS;
    let last = viewNow(world);
    draw(last);
    if (near(last, view)) return;
    let frame = 0;
    const follow = () => {
      const at = viewNow(world);
      if (!near(at, last)) draw((last = at));
      if (!near(at, view) && performance.now() < until) frame = requestAnimationFrame(follow);
    };
    frame = requestAnimationFrame(follow);
    return () => cancelAnimationFrame(frame);
  }, [layout, view, size, theme, density, opening]);

  return <div ref={placeRef} className={`cm-picture${readyOf === opening ? " is-ready" : ""}`} aria-hidden="true" />;
}
