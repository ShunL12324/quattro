// The live office behind the pictures: they stand until it is ready, and again whenever it cannot be drawn (no graphics
// card, one taken away, less motion wanted). It is made once, after the chat is on the screen, and kept.
import { type Layout } from "../floor";
import { type Seated } from "../Room";
import { type Painter, stills } from "../stills";
import { onBeat } from "../strips";
import { Crowd, type Need } from "./crowd";
import { type Office } from "./scene";

/** How visible the others are while one is pointed at (as with the pictures). */
const FAINT = 0.4;
/** The least time between two pictures while somebody moves. */
const SMOOTH = 14;
/** How often a graphics card that was taken away is tried again. */
const TRIES = 3;

const clock = () => performance.now() / 1000;
const calm = matchMedia("(prefers-reduced-motion: reduce)");

let losses = 0;
let made: Promise<Office | null> | null = null;
/** The room the office is drawn into now. */
let shown: { host: HTMLElement; crowd: Crowd; leave: () => void } | null = null;

const idle = () =>
  new Promise<void>((done) => {
    // (WebKit has no idle callback)
    if ("requestIdleCallback" in window) window.requestIdleCallback(() => done(), { timeout: 2000 });
    else setTimeout(done, 500);
  });

/** Resolves once there is somebody to see in `host` and it has been on the screen for a moment (never, if `over`). */
const inView = (host: HTMLElement, over: AbortSignal) =>
  new Promise<void>((done) => {
    let timer = 0;
    const watch = new IntersectionObserver((entries) => {
      clearTimeout(timer);
      if (entries[entries.length - 1].isIntersecting)
        timer = window.setTimeout(() => (watch.disconnect(), done()), 1500);
    });
    watch.observe(host);
    over.addEventListener("abort", () => (clearTimeout(timer), watch.disconnect()));
  });

async function make(): Promise<Office | null> {
  try {
    await idle();
    const [{ Office: Drawn }, { loadKit }] = await Promise.all([import("./scene"), import("./figures")]);
    const kit = await loadKit();
    await idle();
    const office = new Drawn(kit);
    office.canvas.addEventListener("webglcontextlost", () => {
      const room = shown;
      shown = null;
      office.close();
      made = ++losses > TRIES ? Promise.resolve(null) : null;
      room?.leave();
    });
    await office.ready();
    return office;
  } catch (e) {
    console.warn("The office stays with its pictures:", e);
    return null;
  }
}

function draw(office: Office, host: HTMLElement, crowd: Crowd, people: Seated[], layout: Layout, stop: AbortSignal) {
  const { canvas } = office;
  let pointed: string | null = null;
  let frame = 0;
  let last = 0;
  let need: Need = "smooth";
  const seen = (name: string) => (pointed !== null && pointed !== name ? FAINT : 1);
  const paint = () => {
    const now = clock();
    need = crowd.step(now);
    office.draw(crowd, layout, now, seen);
    last = performance.now();
    if (need === "smooth" && !frame) frame = requestAnimationFrame(next);
  };
  const next = () => {
    frame = 0;
    if (performance.now() - last < SMOOTH) frame = requestAnimationFrame(next);
    else paint();
  };
  let size = "";
  const fit = () => {
    const w = Math.max(1, Math.round(host.clientWidth * devicePixelRatio));
    const h = Math.max(1, Math.round(host.clientHeight * devicePixelRatio));
    if (size === (size = `${w}x${h}`)) return;
    office.frame(layout.box, w, h);
    paint();
  };
  crowd.seat(people, layout, clock());
  if (canvas.parentElement !== host) host.append(canvas);
  fit();
  host.addEventListener(
    "point",
    (e) => {
      pointed = (e as CustomEvent<string | null>).detail;
      paint();
    },
    { signal: stop },
  );
  const watch = new ResizeObserver(fit);
  watch.observe(host);
  // (only while the room is on the screen and the window is shown)
  const rest = onBeat(host, () => {
    if (need === "beat") paint();
  });
  stop.addEventListener("abort", () => {
    cancelAnimationFrame(frame);
    watch.disconnect();
    rest();
  });
}

/** Draws a room with the live office as soon as it is there, with the pictures until then. */
export const live: Painter = (host, people, layout) => {
  const over = new AbortController();
  let undo: (() => void) | null = null;
  let stop: AbortController | null = null;
  const still = () => {
    undo ??= stills(host, people, layout);
  };
  const raise = async () => {
    if (calm.matches) return still();
    // the room that is being shown goes on at once
    if (shown?.host !== host) still();
    // (three.js and the people are 2.5 MB: only for a room that is looked at, never while the app starts)
    if (!made) {
      if (!people.length) return;
      await inView(host, over.signal);
    }
    const office = await (made ??= make());
    if (over.signal.aborted) return;
    if (!office || calm.matches) return still();
    if (shown?.host !== host) {
      const before = shown;
      shown = { host, crowd: new Crowd(), leave: () => {} };
      before?.leave();
    }
    shown.leave = () => {
      stop?.abort();
      stop = null;
      if (over.signal.aborted) return;
      still();
      // (the card was taken away: another try, a little later)
      if (!shown) setTimeout(() => !over.signal.aborted && void raise(), 3000);
    };
    stop = new AbortController();
    draw(office, host, shown.crowd, people, layout, stop.signal);
    undo?.();
    undo = null;
  };
  calm.addEventListener(
    "change",
    () => {
      if (calm.matches) {
        stop?.abort();
        host.querySelector("canvas")?.remove();
        shown = null;
      }
      void raise();
    },
    { signal: over.signal },
  );
  void raise();
  return () => {
    over.abort();
    stop?.abort();
    undo?.();
  };
};
