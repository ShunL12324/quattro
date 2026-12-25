// The live office behind the pictures: they stand until it is ready, and again whenever it cannot be drawn (no graphics
// card, one taken away, less motion wanted). It is made once, for the first room that is looked at, and kept. The
// drawing happens in a worker (worker.ts); the page only says who is there and what they do.
import { reduced } from "../../../design/motion";
import { type Painter, stills } from "../stills";
import { onAct } from "./acts";
import { type Heard, type Told } from "./worker";

/** How often a graphics card that was taken away is tried again. */
const TRIES = 3;

let losses = 0;
/** The worker once it can draw; null when it never will. */
let made: Promise<Worker | null> | null = null;
let ready: Worker | null = null;
/** What the rooms on the page do when the graphics card is taken away. */
const onLoss = new Set<() => void>();

interface Place {
  id: number;
  room: number;
  canvas: HTMLCanvasElement;
  tell: (m: Told, hand?: Transferable[]) => void;
  /** Runs out when nobody goes on with it: the room is gone. */
  end?: number;
}
/** By their element: a change of who is there goes on from what is shown. */
const places = new WeakMap<HTMLElement, Place>();
const drawn = new Map<number, () => void>();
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
  return new Promise((done) => {
    const over = () => {
      watch.abort();
      worker.terminate();
      if (ready === worker) ready = null;
    };
    const failed = (why: unknown) => {
      console.warn("The office stays with its pictures:", why);
      over();
      done(null);
    };
    worker.onerror = (e) => failed(e.message);
    worker.onmessage = ({ data: m }: MessageEvent<Heard>) => {
      if (m.what === "ready") done((ready = worker));
      else if (m.what === "drawn") drawn.get(m.id)?.();
      else if (m.what === "failed") failed(m.why);
      else {
        over();
        made = ++losses > TRIES ? Promise.resolve(null) : null;
        for (const lost of [...onLoss]) lost();
      }
    };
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
    own.tell({ what: "close", id: own.id });
    own.canvas.remove();
    places.delete(host);
    host.parentElement?.removeAttribute("data-live");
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
      own = { id: ++ids, room, canvas, tell: (m, hand = []) => worker.postMessage(m, hand) };
      places.set(host, own);
      const far = canvas.transferControlToOffscreen();
      own.tell({ what: "open", id: own.id, canvas: far }, [far]);
      // (the pictures stay until there is something to see)
      canvas.style.visibility = "hidden";
      drawn.set(own.id, () => {
        canvas.style.visibility = "";
        host.parentElement?.setAttribute("data-live", "");
        undo?.();
        undo = null;
      });
      undo ??= stills(host, people, layout);
    }
    const { id, canvas, tell } = own;
    clearTimeout(own.end);
    tell({ what: "seat", id, people, layout });
    const size = new ResizeObserver(() => {
      const w = Math.round(canvas.clientWidth * devicePixelRatio);
      const h = Math.round(canvas.clientHeight * devicePixelRatio);
      if (w && h) tell({ what: "size", id, w, h });
    });
    size.observe(canvas);
    let seen = false;
    const shown = () => tell({ what: "shown", id, on: seen && !document.hidden });
    const view = new IntersectionObserver((entries) => {
      seen = entries[entries.length - 1].isIntersecting;
      shown();
    });
    view.observe(canvas);
    document.addEventListener("visibilitychange", shown, { signal });
    host.addEventListener("point", (e) => tell({ what: "point", id, name: (e as CustomEvent<string | null>).detail }), {
      signal,
    });
    const deaf = onAct(room, (act) => tell({ what: "act", id, act }));
    signal.addEventListener("abort", () => {
      size.disconnect();
      view.disconnect();
      deaf();
    });
  };

  const raise = async () => {
    if (reduced()) return still();
    // a room opened later, or somebody doing something else, is drawn at once
    if (ready) return show(ready);
    still();
    if (!made) {
      if (!people.length) return;
      // (three.js and the people are 2 MB: only for a room that is looked at, never while the app starts)
      await inView(host, over.signal);
    }
    const worker = await (made ??= make());
    if (!over.signal.aborted && worker && !reduced() && !stop) show(worker);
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
    const own = places.get(host);
    if (own) own.end = window.setTimeout(leave);
  };
};
