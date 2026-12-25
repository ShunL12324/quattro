// The live office behind the pictures: they stand until it is ready, and again whenever it cannot be drawn (no graphics
// card, one taken away, less motion wanted). It is made once, for the first room that is looked at, and kept. The
// drawing happens in a worker (worker.ts); the page only says who is there and what they do.
import { reduced } from "../../../design/motion";
import { type Layout, project, seenFrom, type View } from "../floor";
import { onScale, type Painter, stills } from "../stills";
import { onAct } from "./acts";
import { CHAIR } from "./crowd";
import { onView, turnable, view } from "./view";
import { type Heard, type Told } from "./worker";

/** How often a graphics card that is taken away again and again is tried anew; then not for REST (ms). */
const TRIES = 3;
const REST = 10 * 60_000;

/** When it was taken away, within the last while. */
let losses: number[] = [];
/** The worker once it can draw; null when it cannot. */
let made: Promise<Worker | null> | null = null;
let ready: Worker | null = null;
/** What the rooms on the page do when the graphics card is taken away. */
const onLoss = new Set<() => void>();
/** Empty rooms: nothing is loaded for them, but they join in once it is. */
const onReady = new Set<() => void>();

interface Place {
  id: number;
  room: number;
  canvas: HTMLCanvasElement;
  tell: (m: Told, hand?: Transferable[]) => void;
  /** Who is not at the desk: no mark hangs over an empty chair. */
  away: string[];
  /** Runs out when nobody goes on with it: the room is gone. */
  end?: number;
}
/** By their element: a change of who is there goes on from what is shown. */
const places = new WeakMap<HTMLElement, Place>();
const drawn = new Map<number, () => void>();
const moved = new Map<number, (names: string[]) => void>();
let ids = 0;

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

/** It worked before: the pictures for a while, then another try. */
function rest() {
  made = Promise.resolve(null);
  setTimeout(() => {
    made = null;
    for (const again of [...onLoss]) again();
  }, REST);
}

async function make(): Promise<Worker | null> {
  if (!("transferControlToOffscreen" in HTMLCanvasElement.prototype)) return null;
  await idle();
  const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  const tell = (m: Told) => worker.postMessage(m);
  const watch = new AbortController();
  const front = () => tell({ what: "front", on: document.hasFocus() });
  addEventListener("focus", front, { signal: watch.signal });
  addEventListener("blur", front, { signal: watch.signal });
  front();
  const look = (v: View) => tell({ what: "view", view: v });
  watch.signal.addEventListener("abort", onView(look));
  look(view);
  return new Promise((done) => {
    let ended = false;
    const over = () => {
      ended = true;
      watch.abort();
      worker.terminate();
      if (ready === worker) ready = null;
    };
    const failed = (why: unknown) => {
      console.warn("The office stays with its pictures:", why);
      over();
      if (losses.length) rest();
      done(null);
    };
    const lost = () => {
      over();
      const now = performance.now();
      losses = [...losses.filter((t) => now - t < REST), now];
      if (losses.length > TRIES) rest();
      else made = null;
      done(null);
      for (const gone of [...onLoss]) gone();
    };
    worker.onerror = (e) => {
      if (ended) return;
      if (ready !== worker) return failed(e.message);
      console.warn("The office starts anew:", e.message);
      lost();
    };
    worker.onmessage = ({ data: m }: MessageEvent<Heard>) => {
      if (ended) return;
      if (m.what === "ready") {
        done((ready = worker));
        for (const join of [...onReady]) join();
      } else if (m.what === "away") moved.get(m.id)?.(m.names);
      else if (m.what === "drawn") drawn.get(m.id)?.();
      else if (m.what === "failed") failed(m.why);
      else lost();
    };
  });
}

/** The colours of the drawn floor (design/css/office.css), by the class of a face. */
function coloursOf(el: Element) {
  const of = (name: string) => getComputedStyle(el).getPropertyValue(`--office-${name}`).trim();
  return {
    ground: of("ground"),
    joint: of("joint"),
    rim: of("rim"),
    pane: of("pane"),
    slab: of("slab"),
    "slab side": of("slab-side"),
    wall: of("wall"),
    "wall side": of("wall-side"),
    lift: of("pane"),
    "lift side": of("wall"),
    "lift top": of("rim"),
    "lift door": of("door"),
    "lift cabin": of("cabin"),
  };
}

/** The place to click on somebody (design/css/office.css), in units. */
const BODY = { width: 0.62, height: 1.22 };

/** Puts the marks and the places to click where the people are, seen from there. */
function place(stage: HTMLElement, layout: Layout, from: View) {
  const { left, top, width } = seenFrom(layout, from);
  const k = layout.box.width / width;
  stage.querySelectorAll<HTMLElement>(".office-figure").forEach((el, i) => {
    const desk = layout.plan.desks[i];
    if (!desk) return;
    // (just the person, not the desk: from the side the desks of a row are in line)
    const [x, y] = project([desk[0], desk[1] + CHAIR], from);
    el.style.setProperty("--x", ((x - left - BODY.width / 2) * k).toFixed(3));
    el.style.setProperty("--y", ((y - top - BODY.height) * k).toFixed(3));
    el.style.setProperty("--k", k.toFixed(3));
    // (whoever is nearer is the one clicked)
    el.style.zIndex = String(Math.round((desk[0] * Math.sin(from.turn) - desk[1] * Math.cos(from.turn)) * 10) + 1000);
  });
}

/** Draws a room with the live office as soon as it is there, with the pictures until then. */
export const live: Painter = (host, people, layout, room) => {
  const over = new AbortController();
  let undo: (() => void) | null = null;
  let stop: AbortController | null = null;

  const leave = () => {
    const own = places.get(host);
    if (!own) return;
    clearTimeout(own.end);
    drawn.delete(own.id);
    moved.delete(own.id);
    own.tell({ what: "close", id: own.id });
    own.canvas.remove();
    places.delete(host);
    const stage = host.parentElement;
    stage?.removeAttribute("data-live");
    // (the pictures have theirs where React put them)
    stage?.querySelectorAll<HTMLElement>(".office-figure").forEach((el, i) => {
      el.style.zIndex = "";
      el.style.removeProperty("--k");
      el.removeAttribute("data-away");
      el.style.setProperty("--x", String(layout.seats[i]?.[0] ?? 0));
      el.style.setProperty("--y", String(layout.seats[i]?.[1] ?? 0));
    });
  };
  const still = () => {
    stop?.abort();
    stop = null;
    leave();
    undo ??= stills(host, people, layout);
  };

  const show = (worker: Worker) => {
    stop = new AbortController();
    const { signal } = stop;
    let own = places.get(host);
    if (own?.room !== room) {
      leave();
      const canvas = host.appendChild(document.createElement("canvas"));
      own = { id: ++ids, room, canvas, away: [], tell: (m, hand = []) => worker.postMessage(m, hand) };
      places.set(host, own);
      const far = canvas.transferControlToOffscreen();
      own.tell({ what: "open", id: own.id, canvas: far }, [far]);
      // (the pictures stay until there is something to see)
      canvas.style.visibility = "hidden";
    }
    const mine = own;
    const { id, canvas, tell } = mine;
    clearTimeout(mine.end);
    const stage = host.parentElement!;
    if (!stage.hasAttribute("data-live")) {
      undo ??= stills(host, people, layout);
      drawn.set(id, () => {
        canvas.style.visibility = "";
        stage.setAttribute("data-live", "");
        undo?.();
        undo = null;
        place(stage, layout, view);
      });
    }
    const marks = () =>
      stage
        .querySelectorAll<HTMLElement>(".office-figure")
        .forEach((el) => el.toggleAttribute("data-away", mine.away.includes(el.dataset.who!)));
    marks();
    moved.set(id, (names) => {
      mine.away = names;
      marks();
    });
    const paint = () => tell({ what: "paint", id, colours: coloursOf(stage) });
    paint();
    tell({ what: "seat", id, people, layout });
    if (stage.hasAttribute("data-live")) place(stage, layout, view);
    const deaf = [
      onView((v) => stage.hasAttribute("data-live") && place(stage, layout, v)),
      onAct(room, (act) => tell({ what: "act", id, act })),
    ];
    const theme = new MutationObserver(paint);
    theme.observe(document.documentElement, { attributeFilter: ["data-theme"] });
    turnable(stage, signal);
    const fit = () => {
      const w = Math.round(canvas.clientWidth * devicePixelRatio);
      const h = Math.round(canvas.clientHeight * devicePixelRatio);
      if (w && h) tell({ what: "size", id, w, h, css: canvas.clientWidth });
    };
    const size = new ResizeObserver(fit);
    size.observe(canvas);
    onScale(fit, signal);
    let seen = false;
    const shown = () => tell({ what: "shown", id, on: seen && !document.hidden });
    const sight = new IntersectionObserver((entries) => {
      seen = entries[entries.length - 1].isIntersecting;
      shown();
    });
    sight.observe(canvas);
    document.addEventListener("visibilitychange", shown, { signal });
    // (while the room is turned it slides under the pointer: that points at nobody)
    const point = (name: string | null) => tell({ what: "point", id, name });
    host.addEventListener(
      "point",
      (e) => !stage.classList.contains("turning") && point((e as CustomEvent<string | null>).detail),
      { signal },
    );
    stage.addEventListener("gotpointercapture", () => point(null), { signal });
    signal.addEventListener("abort", () => {
      size.disconnect();
      sight.disconnect();
      theme.disconnect();
      for (const off of deaf) off();
    });
  };

  const raise = async () => {
    if (reduced()) return still();
    // a room opened later, or somebody doing something else, is drawn at once
    if (ready) return show(ready);
    still();
    if (!made) {
      if (!people.length) return void onReady.add(join);
      // (three.js and the people are 2 MB: only for a room that is looked at, never while the app starts)
      await inView(host, over.signal);
    }
    const worker = await (made ??= make());
    if (!over.signal.aborted && worker && !reduced() && !stop) show(worker);
  };

  const join = () => {
    onReady.delete(join);
    void raise();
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
    onReady.delete(join);
    motion.disconnect();
    stop?.abort();
    undo?.();
    const own = places.get(host);
    if (own) own.end = window.setTimeout(leave);
  };
};
