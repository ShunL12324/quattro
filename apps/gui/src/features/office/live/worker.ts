// The live office draws here, beside the page: a picture costs the page nothing, so typing never waits for one.
import { type Layout } from "../floor";
import { type Seated } from "../Room";
import { type Act } from "./acts";
import { Crowd } from "./crowd";
import { loadKit } from "./figures";
import { Office } from "./scene";

/** What the page tells: `id` is one canvas on it. */
export type Told =
  | { what: "open"; id: number; canvas: OffscreenCanvas }
  | { what: "seat"; id: number; people: Seated[]; layout: Layout }
  | { what: "size"; id: number; w: number; h: number }
  | { what: "act"; id: number; act: Act }
  | { what: "point"; id: number; name: string | null }
  /** On the screen or not. */
  | { what: "shown"; id: number; on: boolean }
  | { what: "close"; id: number }
  /** Is the app's window the one in front? */
  | { what: "front"; on: boolean };
/** What it hears: `drawn` once for each canvas; `lost`: the graphics card is gone. */
export type Heard =
  { what: "ready" } | { what: "drawn"; id: number } | { what: "lost" } | { what: "failed"; why: string };

/** How visible the others are while one is pointed at (as with the pictures). */
const FAINT = 0.4;
/** Pictures a second: at least so many while the window is in front, about so many while it is not. */
const FRONT = 60;
const BEHIND = 30;

interface Place {
  canvas: OffscreenCanvas;
  pen: OffscreenCanvasRenderingContext2D;
  crowd: Crowd;
  layout: Layout | null;
  pointed: string | null;
  shown: boolean;
  drawn: boolean;
}

const page = self as unknown as {
  postMessage(m: Heard): void;
  onmessage: ((e: MessageEvent<Told>) => void) | null;
};
const places = new Map<number, Place>();
let office: Office | null = null;
let front = true;

const clock = () => performance.now() / 1000;

function draw(id: number, p: Place) {
  const { width: w, height: h } = p.canvas;
  if (!office || !p.layout || w < 2 || h < 2) return;
  const now = clock();
  p.crowd.step(now);
  office.draw(p.crowd, p.layout, w, h, now, (name) => (p.pointed !== null && p.pointed !== name ? FAINT : 1));
  p.pen.clearRect(0, 0, w, h);
  p.pen.drawImage(office.canvas, 0, office.canvas.height - h, w, h, 0, 0, w, h);
  if (p.drawn) return;
  p.drawn = true;
  page.postMessage({ what: "drawn", id });
}

// The screen may show 60 pictures a second or 165. An even pace is every one, every second, every third of them.
const gaps: number[] = [];
let last = 0;
let turn = 0;
let running = false;
function frame(at: number) {
  running = [...places.values()].some((p) => p.shown && p.layout);
  if (!running) return;
  requestAnimationFrame(frame);
  if (last && at - last < 100 && gaps.push(at - last) > 31) gaps.shift();
  last = at;
  const gap = [...gaps].sort((a, b) => a - b)[gaps.length >> 1] ?? 1000 / 60;
  const every = front ? Math.floor(1000 / FRONT / gap + 0.1) : Math.round(1000 / BEHIND / gap);
  if (++turn % Math.max(1, every)) return;
  for (const [id, p] of places) if (p.shown) draw(id, p);
}
function run() {
  if (running) return;
  running = true;
  last = 0;
  requestAnimationFrame(frame);
}

page.onmessage = ({ data: m }) => {
  if (m.what === "front") {
    front = m.on;
    return;
  }
  if (m.what === "open") {
    const pen = m.canvas.getContext("2d")!;
    const fresh = { layout: null, pointed: null, shown: false, drawn: false };
    places.set(m.id, { canvas: m.canvas, pen, crowd: new Crowd(), ...fresh });
    return;
  }
  const p = places.get(m.id);
  if (!p) return;
  if (m.what === "close") places.delete(m.id);
  else if (m.what === "act") p.crowd.hear(m.act, clock());
  else if (m.what === "point") p.pointed = m.name;
  else if (m.what === "shown") p.shown = m.on;
  else if (m.what === "seat") {
    p.layout = m.layout;
    p.crowd.seat(m.people, m.layout, clock());
  } else if (m.w !== p.canvas.width || m.h !== p.canvas.height) {
    p.canvas.width = m.w;
    p.canvas.height = m.h;
    // (a canvas of another size is empty)
    draw(m.id, p);
  }
  run();
};

async function begin() {
  const made = new Office(await loadKit());
  made.canvas.addEventListener("webglcontextlost", () => {
    office = null;
    page.postMessage({ what: "lost" });
  });
  await made.ready();
  office = made;
  page.postMessage({ what: "ready" });
}
begin().catch((e: unknown) => page.postMessage({ what: "failed", why: String(e) }));
