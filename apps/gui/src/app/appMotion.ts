// GPU-only FLIP/slide layout transitions for the left rail and right side panel.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { ms, reduced, token } from "../design/motion";

/** Room a moving plane's clip leaves on its still edges, so its shadow is not cut. */
const SHADOW_ROOM = 48;

/** Starts a panel's motion: the conversation planes' places now (the panel's column given away) and
 *  with the panel laid out, read once by taking the flight classes off and back on before paint. */
function fly(
  app: HTMLElement | null,
  flight: string[],
  targets: Element[],
  frames: (els: Element[]) => [Keyframe, Keyframe],
  opening: boolean,
): Animation[] {
  if (!app) return [];
  const planes = [...app.querySelectorAll<HTMLElement>(".columns > .main-card")];
  const toggle = app.querySelector<HTMLElement>(":scope > .dock-toggle");
  const headTools = planes.map((p) => [
    ...p.querySelectorAll<HTMLElement>(":scope > .group-head > .heading-in > :is(.pin, .head-more)"),
  ]);
  const away = planes.map((p) => p.getBoundingClientRect());
  const awayToggle = toggle?.getBoundingClientRect();
  const awayTools = headTools.map((list) => list.map((el) => el.getBoundingClientRect().left));
  app.classList.remove(...flight);
  const there = planes.map((p) => p.getBoundingClientRect());
  const thereToggle = toggle?.getBoundingClientRect();
  const thereTools = headTools.map((list) => list.map((el) => el.getBoundingClientRect().left));
  app.classList.add(...flight);

  const timing = { duration: ms("shift"), easing: token("flow"), fill: "both" as FillMode };
  // keyframes go from where things are with the panel laid out to where they are without it
  const order = <T>(laidOut: T, without: T) => (opening ? [without, laidOut] : [laidOut, without]);
  const anims: Animation[] = [];
  const [inPlace, gone] = frames(targets);
  for (const el of targets) anims.push(el.animate(order(inPlace, gone), timing));
  planes.forEach((plane, i) => {
    const a = away[i],
      t = there[i];
    const left = t.left - a.left,
      right = a.right - t.right;
    if (Math.abs(left) < 0.5 && Math.abs(right) < 0.5) return;
    const edge = (cut: number, laidOut: boolean) => (Math.abs(cut) < 0.5 ? -SHADOW_ROOM : laidOut ? cut : 0);
    const clip = (laidOut: boolean) =>
      `inset(${-SHADOW_ROOM}px ${edge(right, laidOut)}px ${-SHADOW_ROOM}px ${edge(left, laidOut)}px)`;
    anims.push(plane.animate(order({ clipPath: clip(true) }, { clipPath: clip(false) }), timing));
    const shift = (t.left + t.right - a.left - a.right) / 2;
    for (const child of plane.querySelectorAll(":scope > :not(.thread-pane)"))
      anims.push(child.animate(order({ translate: `${shift}px 0` }, { translate: "0 0" }), timing));
    // Right-anchored header tools track the panel edge (not the centered chat column), so add the
    // remaining delta on top of `.group-head`'s `shift` so `.dock-toggle` never overtakes `…` mid-flight.
    headTools[i].forEach((el, j) => {
      const extra = thereTools[i][j] - awayTools[i][j] - shift;
      if (Math.abs(extra) >= 0.5)
        anims.push(el.animate(order({ translate: `${extra}px 0` }, { translate: "0 0" }), timing));
    });
  });
  if (toggle && awayToggle && thereToggle) {
    const dx = thereToggle.left - awayToggle.left;
    if (Math.abs(dx) >= 0.5)
      anims.push(toggle.animate(order({ translate: `${dx}px 0` }, { translate: "0 0" }), timing));
  }
  return anims;
}

/** Captured geometry of the rail and conversation plane right before a rail toggle (clean layout,
 *  zero forced reflow). Used by `useRailMotion` to drive GPU-only transform/opacity animations. */
interface RailSnap {
  mainLeft: number;
  toggle: { x: number; y: number } | null;
  items: Map<Element, { x: number; y: number }>;
}

/** Measures the anchor point of a rail item: its icon when present (so icon-only compact rows align
 *  on the glyph rather than the wider row plate), otherwise the element itself. */
function railAnchor(el: Element): { x: number; y: number } {
  const icon = el.matches(".nav-row") ? (el.querySelector("svg") ?? el) : el;
  const r = icon.getBoundingClientRect();
  return { x: r.left, y: r.top };
}

function captureRail(app: HTMLElement | null): RailSnap | null {
  if (!app) return null;
  const main = app.querySelector<HTMLElement>(".columns > .main-card");
  if (!main) return null;
  const toggleEl = app.querySelector<HTMLElement>(".titlebar .brand .rail-toggle");
  const toggleRect = toggleEl?.getBoundingClientRect();
  const items = new Map<Element, { x: number; y: number }>();
  for (const el of app.querySelectorAll(
    ".rail .search-trigger, .rail .inbox, .rail .machine-groups, .rail .rail-util, .rail .user-row button",
  )) {
    items.set(el, railAnchor(el));
  }
  return {
    mainLeft: main.getBoundingClientRect().left,
    toggle: toggleRect ? { x: toggleRect.left, y: toggleRect.top } : null,
    items,
  };
}

function animateRailFlip(
  app: HTMLElement,
  main: HTMLElement,
  rail: HTMLElement,
  before: RailSnap,
  compact: boolean,
): Animation[] {
  const timing: KeyframeAnimationOptions = { duration: ms("shift"), easing: token("flow"), fill: "both" };
  const anims: Animation[] = [];

  const afterMainLeft = main.getBoundingClientRect().left;
  const compactW = parseFloat(getComputedStyle(app).getPropertyValue("--rail-compact")) || 60;
  const wideW = rail.getBoundingClientRect().width;
  const startX = before.mainLeft - afterMainLeft;
  const endX = compact ? 0 : Math.max(0, wideW - compactW);
  if (Math.abs(startX - endX) >= 0.5) {
    anims.push(
      main.animate([{ transform: `translateX(${startX}px)` }, { transform: `translateX(${endX}px)` }], timing),
    );
    for (const child of main.querySelectorAll(":scope > :not(.thread-pane)")) {
      anims.push(
        child.animate(
          [{ transform: `translateX(${-startX / 2}px)` }, { transform: `translateX(${-endX / 2}px)` }],
          timing,
        ),
      );
    }
  }

  const toggleEl = app.querySelector<HTMLElement>(".titlebar .brand .rail-toggle");
  if (toggleEl && before.toggle) {
    const tr = toggleEl.getBoundingClientRect();
    const dx = before.toggle.x - tr.left;
    const dy = before.toggle.y - tr.top;
    if (Math.abs(dx) >= 0.5 || Math.abs(dy) >= 0.5) {
      anims.push(
        toggleEl.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "translate(0px, 0px)" }], timing),
      );
    }
  }

  for (const [el, prevPos] of before.items) {
    if (!el.isConnected) continue;
    const nextPos = railAnchor(el);
    const dx = prevPos.x - nextPos.x;
    const dy = prevPos.y - nextPos.y;
    if (Math.abs(dx) >= 0.5 || Math.abs(dy) >= 0.5) {
      anims.push(
        el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "translate(0px, 0px)" }], timing),
      );
    }
  }

  return anims;
}

function animateRailLabels(app: HTMLElement, compact: boolean): Animation[] {
  const anims: Animation[] = [];
  if (compact) {
    const fadeTiming: KeyframeAnimationOptions = { duration: ms("fade"), easing: token("ease"), fill: "both" };
    for (const bar of app.querySelectorAll(".rail .machine-bar .machine-toggle")) {
      anims.push(bar.animate([{ opacity: 0 }, { opacity: 1 }], fadeTiming));
    }
    return anims;
  }

  const mark = app.querySelector<HTMLElement>(".titlebar .brand .brand-mark");
  if (mark) {
    anims.push(
      mark.animate(
        [
          { opacity: 0, transform: "translateX(-10px)" },
          { opacity: 1, transform: "translateX(0px)" },
        ],
        { duration: ms("fade"), delay: 60, easing: token("ease"), fill: "backwards" },
      ),
    );
  }
  const labelTiming: KeyframeAnimationOptions = {
    duration: ms("fade"),
    delay: 40,
    easing: token("ease"),
    fill: "backwards",
  };
  for (const el of app.querySelectorAll(".rail .wide")) {
    anims.push(el.animate([{ opacity: 0 }, { opacity: 1 }], labelTiming));
  }
  return anims;
}

/**
 * Smooth left-rail collapse & expand (#card-875): GPU-only transforms and opacity with zero
 * clip-path masks, zero mid-flight layout, and no snap at start or end.
 * - Collapse applies `.compact` immediately (one layout pass, no inherited `--rail` mutation) and
 *   glides `.main-card` left from the wide edge while the toggle, rail icons and footer buttons
 *   FLIP smoothly into their compact column.
 * - Expand removes `.compact` while `.rail-flying` keeps `.columns` at `--rail-compact`, letting
 *   `.main-card` glide right over the full-width rail (`z-index: 2 > 1`) to uncover it cleanly,
 *   then clears `.rail-flying` and the transform in the same commit when finished.
 */
export function useRailMotion(compact: boolean, root: () => HTMLElement | null) {
  const [flying, setFlying] = useState(false);
  const snapRef = useRef<RailSnap | null>(null);
  const runRef = useRef<Animation[] | null>(null);

  const snapshot = useCallback(() => {
    if (reduced()) return;
    const snap = captureRail(root());
    if (!snap) return;
    snapRef.current = snap;
    setFlying(true);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- root is a stable ref getter; snapshot reads DOM on demand

  useLayoutEffect(() => {
    runRef.current?.forEach((a) => a.cancel());
    runRef.current = null;
    if (!flying) return;

    let live = true;
    const before = snapRef.current;
    snapRef.current = null;
    const app = root();
    const main = app?.querySelector<HTMLElement>(".columns > .main-card");
    const rail = app?.querySelector<HTMLElement>(".rail");
    if (!before || !app || !main || !rail) {
      void Promise.resolve().then(() => live && setFlying(false));
      return () => {
        live = false;
      };
    }

    const anims = [...animateRailFlip(app, main, rail, before, compact), ...animateRailLabels(app, compact)];
    runRef.current = anims;
    void Promise.all(anims.map((a) => a.finished)).then(
      () => live && setFlying(false),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [compact, flying]); // eslint-disable-line react-hooks/exhaustive-deps -- FLIP transition runs only on compact/flying changes; root is a stable ref getter

  useEffect(() => () => runRef.current?.forEach((a) => a.cancel()), []);

  return { compact, flying, snapshot };
}

/**
 * A side panel opening or closing (#602, #card-624). While it moves, its column already belongs to
 * the conversation (`laid` false, the `flight` classes on the app) and the panel keeps its full
 * size over the conversation's edge (`shown` true). The conversation's planes are clipped to where
 * that edge is and their content shifted to where it centres, so the panel and the edge move as one
 * motion: only transform, opacity and clip run per frame, and the conversation is laid out once per
 * toggle (closing: as it starts, opening: as it ends). Toggled again mid-way, the motion turns back
 * from where it is. Reduced motion: at once, and so does a panel that comes or goes with the place
 * itself (`place` changed: another thread, its tasks have arrived), which nobody asked to slide.
 * `els()`: the panel's elements; `frames(els)`: their keyframes in place and away.
 */
export function usePanelMotion(
  open: boolean,
  root: () => HTMLElement | null,
  flight: string[],
  els: () => Element[],
  frames: (els: Element[]) => [Keyframe, Keyframe],
  place: string,
): { shown: boolean; laid: boolean } {
  const [shown, setShown] = useState(open);
  const [laid, setLaid] = useState(open);
  const [at, setAt] = useState(place);
  if (at !== place) setAt(place);
  // opening shows the panel first, closing hands its column over first
  if (reduced() || at !== place) {
    if (shown !== open) setShown(open);
    if (laid !== open) setLaid(open);
  } else if (open && !shown) setShown(true);
  else if (!open && laid) setLaid(false);
  const flying = shown && !laid;
  const run = useRef<{ anims: Animation[]; opening: boolean } | null>(null);

  useLayoutEffect(() => {
    const current = run.current;
    if (!flying) {
      current?.anims.forEach((a) => a.cancel());
      run.current = null;
      return;
    }
    if (!current) run.current = { anims: fly(root(), flight, els(), frames, open), opening: open };
    else if (current.opening !== open) {
      current.opening = open;
      current.anims.forEach((a) => a.reverse());
    }
    let live = true;
    void Promise.all(run.current!.anims.map((a) => a.finished)).then(
      () => live && (open ? setLaid(true) : setShown(false)),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [flying, open]); // eslint-disable-line react-hooks/exhaustive-deps -- panel flight animates only on flying/open transitions; DOM getters are read on demand

  useEffect(() => () => run.current?.anims.forEach((a) => a.cancel()), []);

  return { shown, laid };
}
