// The live office behind the pictures: they stand until it is ready, and again whenever it cannot be drawn (no graphics
// card, one taken away, less motion wanted). It is made once, for the first room that is looked at, and kept.
import { reduced } from "../../../design/motion";
import { type Painter, stills } from "../stills";
import { onBeat } from "../strips";
import { onAct } from "./acts";
import { Crowd, type Need } from "./crowd";
import { type Office } from "./scene";

/** How visible the others are while one is pointed at (as with the pictures). */
const FAINT = 0.4;
/** The least time between two pictures while somebody moves. */
const SMOOTH = 14;
/** A key pressed this short a time ago may not be on the screen yet: nothing is drawn before it. */
const KEY = 16;
/** So long after a key somebody is typing: the room keeps to the pictures' beat then, for a page that draws all the
 * time puts every key on the screen later. */
const TYPING = 500;
/** How often a graphics card that was taken away is tried again. */
const TRIES = 3;

const clock = () => performance.now() / 1000;

/** When a key was last pressed. */
let typed = -Infinity;
addEventListener("keydown", () => (typed = performance.now()), { capture: true, passive: true });

const typing = (within: number) => performance.now() - typed < within;

let losses = 0;
let made: Promise<Office | null> | null = null;
/** The office while it can be drawn, for rooms opened after the first. */
let ready: Office | null = null;
/** What the rooms on the page do when the graphics card is taken away. */
const onLoss = new Set<() => void>();
/** Rooms on the page, for as long as their element: a change of who is there goes on from what is shown. */
const rooms = new WeakMap<HTMLElement, { room: number; crowd: Crowd; canvas: HTMLCanvasElement }>();

const idle = () =>
  new Promise<void>((done) => {
    // (WebKit has no idle callback)
    if ("requestIdleCallback" in window) window.requestIdleCallback(() => done(), { timeout: 2000 });
    else setTimeout(done, 500);
  });

/** Resolves once `host` has been on the screen for a moment (never, if `over`). */
const inView = (host: HTMLElement, over: AbortSignal) =>
  new Promise<void>((done) => {
    let timer = 0;
    const watch = new IntersectionObserver((entries) => {
      clearTimeout(timer);
      if (!entries[entries.length - 1].isIntersecting) return;
      timer = window.setTimeout(() => {
        watch.disconnect();
        done();
      }, 1500);
    });
    watch.observe(host);
    over.addEventListener("abort", () => {
      clearTimeout(timer);
      watch.disconnect();
    });
  });

async function make(): Promise<Office | null> {
  try {
    await idle();
    const [{ Office: Drawn }, { loadKit }] = await Promise.all([import("./scene"), import("./figures")]);
    const kit = await loadKit();
    await idle();
    const office = new Drawn(kit);
    office.canvas.addEventListener("webglcontextlost", () => {
      ready = null;
      office.close();
      made = ++losses > TRIES ? Promise.resolve(null) : null;
      for (const lost of [...onLoss]) lost();
    });
    await office.ready();
    return (ready = office);
  } catch (e) {
    console.warn("The office stays with its pictures:", e);
    return null;
  }
}

/** Draws a room with the live office as soon as it is there, with the pictures until then. */
export const live: Painter = (host, people, layout, room) => {
  const over = new AbortController();
  let undo: (() => void) | null = null;
  let stop: AbortController | null = null;

  const still = () => {
    stop?.abort();
    stop = null;
    rooms.get(host)?.canvas.remove();
    rooms.delete(host);
    host.parentElement?.removeAttribute("data-live");
    undo ??= stills(host, people, layout, room);
  };

  const show = (office: Office) => {
    stop = new AbortController();
    const { signal } = stop;
    let own = rooms.get(host);
    if (own?.room !== room) {
      own?.canvas.remove();
      own = { room, crowd: new Crowd(), canvas: document.createElement("canvas") };
      rooms.set(host, own);
      host.append(own.canvas);
    }
    const { crowd, canvas } = own;
    const pen = canvas.getContext("2d")!;
    let pointed: string | null = null;
    let frame = 0;
    let last = 0;
    let need: Need = "smooth";
    const seen = (name: string) => (pointed !== null && pointed !== name ? FAINT : 1);
    const paint = () => {
      const { width: w, height: h } = canvas;
      const now = clock();
      need = crowd.step(now);
      office.draw(crowd, layout, w, h, now, seen);
      pen.clearRect(0, 0, w, h);
      pen.drawImage(office.canvas, 0, office.canvas.height - h, w, h, 0, 0, w, h);
      last = performance.now();
      if (need === "smooth" && !frame && !typing(TYPING)) frame = requestAnimationFrame(next);
    };
    const next = () => {
      frame = 0;
      if (typing(TYPING)) return;
      if (performance.now() - last < SMOOTH) frame = requestAnimationFrame(next);
      else paint();
    };
    const fit = () => {
      const w = Math.round(canvas.clientWidth * devicePixelRatio);
      const h = Math.round(canvas.clientHeight * devicePixelRatio);
      if (!w || !h || (w === canvas.width && h === canvas.height)) return;
      canvas.width = w;
      canvas.height = h;
      paint();
    };
    crowd.seat(people, layout, clock());
    fit();
    paint();
    const size = new ResizeObserver(fit);
    size.observe(canvas);
    host.addEventListener(
      "point",
      (e) => {
        pointed = (e as CustomEvent<string | null>).detail;
        paint();
      },
      { signal },
    );
    // (the beat stands still while the room is not on the screen, the window is hidden or less motion is wanted)
    const rest = onBeat(canvas, () => {
      if (!frame && need !== "still" && !typing(KEY)) paint();
    });
    const deaf = onAct(room, (act) => {
      crowd.hear(act, clock());
      need = "beat";
    });
    signal.addEventListener("abort", () => {
      cancelAnimationFrame(frame);
      size.disconnect();
      rest();
      deaf();
    });
    host.parentElement?.setAttribute("data-live", "");
    undo?.();
    undo = null;
  };

  const raise = async () => {
    if (reduced()) return still();
    // a room opened later, or somebody doing something else, is drawn at once
    if (ready) return show(ready);
    still();
    if (!made) {
      if (!people.length) return;
      // (three.js and the people are 2.5 MB: only for a room that is looked at, never while the app starts)
      await inView(host, over.signal);
    }
    const office = await (made ??= make());
    if (!over.signal.aborted && office && !reduced() && !stop) show(office);
  };

  const lost = () => {
    still();
    // another try, a little later
    setTimeout(() => !over.signal.aborted && void raise(), 3000);
  };
  onLoss.add(lost);
  const motion = new MutationObserver(() => {
    if (reduced() === !!stop) void raise();
  });
  motion.observe(document.documentElement, { attributeFilter: ["data-motion"] });
  void raise();
  return () => {
    over.abort();
    onLoss.delete(lost);
    motion.disconnect();
    stop?.abort();
    undo?.();
  };
};
