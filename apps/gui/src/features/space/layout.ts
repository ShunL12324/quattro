// Where each thread stands while all of them are in view: in a cell of its own, all of one size on the screen, with its
// words beside its map or under it. So every one has its name and how far it is, and no two are in each other's way.
// What is in a zone is its map (plan.ts).
import { clamp, type Eye, type View } from "./camera";
import type { Link } from "./model";
import { SEEN } from "./plan";

/** Where the map of a thread lies, and how large. */
export interface Place {
  x: number;
  z: number;
  w: number;
  d: number;
  k: number;
}
/** Which cell each thread has: it keeps it, so that people find it again. */
export interface Memory {
  at: Map<number, number>;
  cols: number;
  rows: number;
}
/** How large the map of a thread is by itself. */
export interface Shape {
  id: number;
  w: number;
  d: number;
  /** The pixels for one unit that it was laid out for: it is never seen larger. */
  s: number;
}
/** The words of a thread: beside its map or under it, how wide they are and how many lines there are for them. */
export interface Words {
  beside: boolean;
  w: number;
  lines: number;
}
export interface Lot {
  places: Map<number, Place>;
  /** The view that shows all of them. */
  view: View;
  words: Words;
}

/** How deep a line of the words is. */
export const LINE = 18;
/** Free at the edges of the panel, and between a map and what is next to it. */
const [EDGE, GAP] = [8, 10];
/** The words are never less wide than this, nor wider. */
const [NARROW, BROAD] = [118, 230];
/** From this width on they are read without words cut off. */
const READ = 170;
/** How large the floor is seen there. */
const VIEW: View = { x: 0, z: 0, s: Math.log(0.3) };

type Size = { w: number; h: number };
interface Grid {
  cols: number;
  rows: number;
  /** A cell, and the map in it, in pixels. */
  cell: [number, number];
  map: [number, number];
  words: Words;
  /** The most pixels a unit of any map has, so that a short one is not a giant beside the others. */
  most: number;
  good: number;
}

/** The cells of so many columns and rows, with the words where they leave the map more room. */
function grid(cols: number, rows: number, size: Size, text: number, shapes: Shape[]): Grid {
  const cell: [number, number] = [(size.w - 2 * EDGE) / cols, (size.h - 2 * EDGE) / rows];
  const [w, h] = cell;
  const line = LINE * text;
  const make = (words: Words, [mw, mh]: [number, number]): Grid => {
    const sizes = shapes.map(({ w, d, s }) => Math.min(mw / (w + 30), mh / ((d + 50) * SEEN), s));
    const most = 1.5 * [...sizes].sort((a, b) => a - b)[sizes.length >> 1];
    const seen = sizes.map((k) => Math.min(k, most));
    // (words under a map are right under it, also where the cell is deeper)
    const deep = Math.max(...shapes.map(({ d }, i) => (d + 50) * SEEN * seen[i]));
    const map: [number, number] = [mw, words.beside ? mh : Math.min(mh, deep)];
    // (a name of two lines, how far, and what holds it up)
    const missing = Math.max(0, 4 - words.lines) * 14 + Math.max(0, READ * text - words.w);
    const good = (300 * seen.reduce((a, b) => a + b, 0)) / seen.length - missing;
    return { cols, rows, cell, map, words, most, good };
  };
  const side = clamp(w * 0.54, NARROW * text, BROAD * text);
  const beside = make({ beside: true, w: side, lines: Math.floor((h - 4) / line) }, [w - side - GAP, h - GAP]);
  const under = make({ beside: false, w: Math.min(BROAD * text, w - GAP), lines: 4 }, [w - GAP, h - 4 * line - GAP]);
  return beside.good > under.good ? beside : under;
}

/** Neighbours in the list have to do with each other: the same files, or one waits for the other. */
function ordered(shapes: Shape[], links: Link[]) {
  const tie = (a: number, b: number) => {
    const l = links.find((l) => (l.a === a && l.b === b) || (l.a === b && l.b === a));
    return l ? l.files + (l.waits === undefined ? 0 : 100) : 0;
  };
  const rest = shapes.map((s) => s.id);
  const out: number[] = rest.splice(0, 1);
  while (rest.length) {
    const last = out[out.length - 1];
    const next = rest.reduce((a, b) => (tie(last, b) > tie(last, a) ? b : a));
    out.push(...rest.splice(rest.indexOf(next), 1));
  }
  return out;
}

export function arrange(shapes: Shape[], links: Link[], kept: Memory, size: Size, text: number, probe: Eye): Lot {
  const n = shapes.length;
  const tries = Array.from({ length: Math.min(n, 8) }, (_, i) =>
    grid(i + 1, Math.ceil(n / (i + 1)), size, text, shapes),
  );
  let best = tries.reduce((a, b) => (b.good > a.good ? b : a));
  const here = new Set(shapes.map((s) => s.id));
  const old = [...kept.at].filter(([id]) => here.has(id)).sort((a, b) => a[1] - b[1]);
  // (another grid only where it is much better: whoever looks for a thread finds it where it was)
  const same = kept.cols && kept.cols * kept.rows >= n ? grid(kept.cols, kept.rows, size, text, shapes) : undefined;
  if (same && same.good > best.good * 0.8) best = same;
  const cells = new Map<number, number>(best === same ? old : old.map(([id], i) => [id, i]));
  const taken = new Set(cells.values());
  let free = 0;
  for (const id of ordered(shapes, links)) {
    if (cells.has(id)) continue;
    while (taken.has(free)) free++;
    taken.add(free);
    cells.set(id, free);
  }
  Object.assign(kept, { at: cells, cols: best.cols, rows: best.rows });

  probe.look(VIEW);
  const places = new Map<number, Place>();
  for (const { id, w, d, s } of shapes) {
    const at = cells.get(id)!;
    const [cw, ch] = best.cell;
    const [mw, mh] = best.map;
    const under = best.words.lines * LINE * text;
    const x = EDGE + (at % best.cols) * cw + (best.words.beside ? mw / 2 : cw / 2);
    const y = EDGE + Math.floor(at / best.cols) * ch + (best.words.beside ? ch / 2 : (ch - under) / 2);
    const [back, front, middle] = [y - mh / 2, y + mh / 2, y].map((y) => probe.floor(x, y)!);
    // (the same size on the screen, whether it is near or far)
    const px = probe.at(middle.x + 1, 0, middle.z)[0] - x;
    // (what is near is larger: also its near corners stay in the cell)
    const [left, right] = [x - mw / 2, x + mw / 2].map((x) => probe.floor(x, y + mh / 2)!.x);
    const [wide, deep] = [2 * Math.min(middle.x - left, right - middle.x), front.z - back.z];
    const k = Math.min(wide / (w + 30), deep / (d + 50), Math.min(s, best.most) / px);
    places.set(id, { x: middle.x, z: (front.z + back.z) / 2, w: wide, d: deep, k });
  }
  return { places, view: VIEW, words: best.words };
}
