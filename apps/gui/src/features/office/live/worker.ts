// The live office draws here, beside the page: a picture costs the page nothing, so typing never waits for one.
import { type Box, faces, HOME, type Layout, seenFrom, type View } from "../floor";
import { type Seated } from "../Room";
import { type Act } from "./acts";
import { Crowd } from "./crowd";
import { loadKit } from "./figures";
import { Office } from "./scene";
import { drawSigns } from "./signs";

/** What the page tells: `id` is one canvas on it. */
export type Told =
  | { what: "open"; id: number; canvas: OffscreenCanvas }
  | { what: "seat"; id: number; people: Seated[]; layout: Layout }
  | { what: "size"; id: number; w: number; h: number; css: number }
  | { what: "act"; id: number; act: Act }
  | { what: "point"; id: number; name: string | null }
  /** On the screen or not. */
  | { what: "shown"; id: number; on: boolean }
  | { what: "close"; id: number }
  /** From where all rooms are looked at. */
  | { what: "view"; view: View }
  /** The colours of the floor and the walls, by the class of a face. */
  | { what: "paint"; id: number; colours: Record<string, string> }
  /** Is the app's window the one in front? */
  | { what: "front"; on: boolean };
/** What it hears: `drawn` once for each canvas; `lost`: the graphics card is gone. */
export type Heard =
  | { what: "ready" }
  | { what: "drawn"; id: number }
  | { what: "away"; id: number; names: string[] }
  | { what: "lost" }
  | { what: "failed"; why: string };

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
  /** Who is not at the desk, as the page knows it. */
  away: string;
  colours: Record<string, string>;
  /** The empty room, drawn anew only when it is looked at from elsewhere. */
  ground: OffscreenCanvas;
  groundOf: View | null;
  /** Its width on the page. */
  css: number;
}

const page = self as unknown as {
  postMessage(m: Heard): void;
  onmessage: ((e: MessageEvent<Told>) => void) | null;
};
const places = new Map<number, Place>();
let office: Office | null = null;
let front = true;
let view = HOME;
/** When somebody last turned the rooms: they follow at the screen's own rate then. */
let turned = -Infinity;

const clock = () => performance.now() / 1000;

function floor(p: Place, { plan }: Layout, { left, top, width }: Box) {
  const { width: w, height: h } = p.canvas;
  Object.assign(p.ground, { width: w, height: h });
  const pen = p.ground.getContext("2d")!;
  const k = w / width;
  pen.lineWidth = Math.max(1, w / p.css);
  pen.lineJoin = "round";
  for (const { part, open, seen, corners } of faces(plan, view)) {
    // (the scene draws doors that open)
    if (part === "lift door") continue;
    pen.globalAlpha = seen;
    pen.beginPath();
    for (const [x, y] of corners) pen.lineTo((x - left) * k, (y - top) * k);
    if (open) {
      pen.strokeStyle = p.colours[part];
      pen.stroke();
    } else {
      pen.closePath();
      pen.fillStyle = p.colours[part];
      pen.fill();
    }
  }
  p.groundOf = view;
}

function draw(id: number, p: Place) {
  const { width: w, height: h } = p.canvas;
  if (!office || !p.layout || w < 2 || h < 2) return;
  const now = clock();
  p.crowd.step(now);
  const box = seenFrom(p.layout, view);
  if (p.groundOf !== view) floor(p, p.layout, box);
  office.dress(p.colours["lift door"]);
  office.draw(p.crowd, p.layout, view, box, w, h, now, (name) =>
    p.pointed !== null && p.pointed !== name ? FAINT : 1,
  );
  p.pen.clearRect(0, 0, w, h);
  p.pen.drawImage(p.ground, 0, 0);
  p.pen.drawImage(office.canvas, 0, office.canvas.height - h, w, h, 0, 0, w, h);
  drawSigns(p.pen, p.crowd.signs(now), view, box, w / p.css, (name) =>
    p.pointed !== null && p.pointed !== name ? FAINT : 1,
  );
  const names = p.crowd.away();
  if (p.away !== (p.away = names.join())) page.postMessage({ what: "away", id, names });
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
  if (at - turned > 200 && ++turn % Math.max(1, every)) return;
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
  if (m.what === "view") {
    view = m.view;
    turned = performance.now();
    return;
  }
  if (m.what === "open") {
    const pen = m.canvas.getContext("2d")!;
    const fresh = {
      layout: null,
      pointed: null,
      shown: false,
      drawn: false,
      away: "",
      colours: {},
      groundOf: null,
      css: 1,
    };
    places.set(m.id, { canvas: m.canvas, pen, crowd: new Crowd(), ground: new OffscreenCanvas(1, 1), ...fresh });
    return;
  }
  const p = places.get(m.id);
  if (!p) return;
  if (m.what === "close") places.delete(m.id);
  else if (m.what === "act") p.crowd.hear(m.act, clock());
  else if (m.what === "point") p.pointed = m.name;
  else if (m.what === "shown") p.shown = m.on;
  else if (m.what === "paint") {
    p.colours = m.colours;
    p.groundOf = null;
  } else if (m.what === "seat") {
    p.layout = m.layout;
    p.groundOf = null;
    p.crowd.seat(m.people, m.layout, clock());
  } else if (m.w !== p.canvas.width || m.h !== p.canvas.height) {
    p.canvas.width = m.w;
    p.canvas.height = m.h;
    p.css = m.css;
    p.groundOf = null;
    // (a canvas of another size is empty)
    draw(m.id, p);
  }
  run();
};

async function begin() {
  if (!("requestAnimationFrame" in self)) throw new Error("no pictures beside the page in this engine");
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
