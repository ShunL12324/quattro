// Where each thread stands while all of them are in view: in a cell of its own, all of one size on the screen, with its
// words beside its map or under it. So every one has its name and how far it is, and no two are in each other's way.
// What is in a zone is its map (plan.ts).
import { type Box, boxOf, clamp, type Eye, type View } from "./camera";
import type { Link, One } from "./model";
import type { Is } from "./plan";

/** Where the map of a thread lies, and how large. */
export interface Place {
  x: number;
  z: number;
  w: number;
  d: number;
  k: number;
  /** There is no room for a map: people stand side by side on its ground. */
  row?: Row;
}
/** `n` people at most, around this point of the thread, so far apart and so high, in units of the floor. */
export interface Row {
  n: number;
  x: number;
  z: number;
  gap: number;
  size: number;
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
  /** They stand beside people without a map. */
  row?: boolean;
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
/** Whoever stands at a goal reaches this far over the map: there are no words of the thread above. */
const HEAD = 18;
/** The words are never less wide than this, nor wider. */
const [NARROW, BROAD] = [118, 230];
/** From this width on they are read without words cut off. */
const READ = 170;
/** Less than this is no room for a map with people on it, and less than that not even for one of them. */
const [LEAST, ONE] = [84, 44];
/** In a panel lower than this, a map with less room than that (in square pixels, and on each side) is no map any more. */
const [LOW, SMALLEST, SIDE] = [420, 15000, 60];
/** People without a map: how many at most, how high at least and at most, and how far apart for their height. */
const [MANY, SMALL, TALL, APART] = [3, 28, 40, 1.02];
/** What they hold reaches this far over their places, for their height, on the left and on the right; and the least room for the words there. */
const [SIGN, HOLDS, SHORT] = [0.16, 0.2, 104];
/** How large the floor is seen there. */
const VIEW: View = { x: 0, z: 0, s: Math.log(0.3) };

type Size = { w: number; h: number };
interface Grid {
  cols: number;
  rows: number;
  /** A cell, and the room for a map in it, in pixels. */
  cell: [number, number];
  map: [number, number];
  words: Words;
  places: Place[];
  good: number;
}

/**
 * The place of a map in the middle of a box on the screen, as large as it fits there: at most `most` pixels a unit. What
 * is near is larger, so its corners are looked at as they are seen.
 */
function placed({ w, d }: Shape, [x0, y0, x1, y1]: Box, most: number, probe: Eye): Place {
  const [cx, cy] = [(x0 + x1) / 2, (y0 + y1) / 2];
  const at = probe.floor(cx, cy)!;
  const unit = probe.at(at.x + 1, 0, at.z)[0] - cx;
  // (begun no larger than the box: the corners of a much too large one are behind the eye, where nothing is seen)
  const begin = Math.min(most, (x1 - x0) / (w + 30), (y1 - y0) / (d + 50));
  const place = { x: at.x, z: at.z, w: 0, d: 0, k: begin / unit };
  for (let i = 0; i < 6; i++) {
    Object.assign(place, { w: (w + 30) * place.k, d: (d + 50) * place.k });
    const box = () =>
      boxOf(
        [-1, 1].flatMap((i) =>
          [-1, 1].map((j) => probe.at(place.x + (i * place.w) / 2, 0, place.z + (j * place.d) / 2)),
        ),
      );
    const [a, b, c, e] = box();
    const p = probe.floor((a + c) / 2, (b + e) / 2);
    if (!p) {
      place.k /= 2;
      continue;
    }
    place.x += at.x - p.x;
    place.z += at.z - p.z;
    const [l, t, r, u] = box();
    // (the last turn only makes it smaller, so that it surely fits)
    const fits = Math.min((x1 - x0) / (2 * Math.max(cx - l, r - cx)), (y1 - y0) / (2 * Math.max(cy - t, u - cy)));
    place.k = Math.min(place.k * (i < 5 ? fits : Math.min(1, fits)), most / unit);
  }
  const deep = (d + 50) * place.k;
  // (its light is no narrow strip, as far as there is room beside it)
  const wide = Math.max((w + 30) * place.k, Math.min(0.85 * deep, (0.8 * (x1 - x0)) / unit));
  return Object.assign(place, { w: wide, d: deep });
}

/** The cells of so many columns and rows, with the words where they leave the map more room. */
function grid(cols: number, rows: number, size: Size, text: number, shapes: Shape[], at: number[], probe: Eye): Grid {
  const cell: [number, number] = [(size.w - 2 * EDGE) / cols, (size.h - 2 * EDGE) / rows];
  const [w, h] = cell;
  const line = LINE * text;
  const make = (words: Words, map: [number, number]): Grid => {
    const [mw, mh] = map.map((x) => Math.max(20, x));
    const put = (s: Shape, i: number, most: number) => {
      const [x, y] = [EDGE + (at[i] % cols) * w, EDGE + Math.floor(at[i] / cols) * h];
      const left = words.beside ? x : x + (w - mw) / 2;
      // (in low rows heads reach over the map, and above the first one the panel ends)
      const head = rows > 1 && h < LEAST && at[i] < cols ? 8 : 0;
      const up = (words.beside ? y + (h - mh) / 2 : y + GAP / 2 + HEAD) + head;
      return placed(s, [left, up, left + mw, up + mh], Math.min(s.s, most), probe);
    };
    const seen = (p: Place) => probe.at(p.x + p.k, 0, p.z)[0] - probe.at(p.x, 0, p.z)[0];
    let places = shapes.map((s, i) => put(s, i, s.s));
    const sizes = places.map(seen);
    // (a short one is not a giant beside the others)
    const most = 1.3 * [...sizes].sort((a, b) => a - b)[sizes.length >> 1];
    places = places.map((p, i) => (sizes[i] > most ? put(shapes[i], i, most) : p));
    // (a name of two lines, how far, and what holds it up)
    // (and people, who are never tiny, have to stand on the map)
    const missing =
      Math.max(0, 4 - words.lines) * 14 +
      Math.max(0, READ * text - words.w) * 0.6 +
      Math.max(0, NARROW * text - words.w) * 3 +
      Math.max(0, LEAST - mh) * 2 +
      Math.max(0, LEAST - mw) +
      // (what has no room at all lies over its neighbours)
      (Math.max(0, ONE - map[0]) + Math.max(0, ONE - map[1])) * 20;
    const good = (300 * sizes.reduce((a, k) => a + Math.min(k, most), 0)) / sizes.length - missing;
    return { cols, rows, cell, map: [mw, mh], words, places, good };
  };
  const side = clamp(w * 0.5, NARROW * text, BROAD * text);
  const beside = make({ beside: true, w: side, lines: Math.floor((h - 4) / line) }, [w - side - GAP, h - GAP]);
  const under = make({ beside: false, w: Math.min(BROAD * text, w - GAP), lines: 4 }, [
    w - GAP,
    h - 4 * line - GAP - HEAD,
  ]);
  return beside.good > under.good ? beside : under;
}

const FIRST: One["does"][] = ["ask", "stuck", "work", "wait", "free"];
/** Who is seen where not all have room: who waits for the boss, who is stuck, who works. Whoever stands at a task that
 *  asks or is blocked counts like the task, whatever they do. Their order stays as it is. */
export function seenOf(people: { does: One["does"]; is?: Is }[], room: number) {
  const rank = ({ does, is }: (typeof people)[number]) =>
    is === "ask" ? 0 : Math.min(is === "bad" ? 1 : FIRST.length, FIRST.indexOf(does));
  return people
    .map((p, i) => ({ i, rank: rank(p) }))
    .sort((a, b) => a.rank - b.rank)
    .slice(0, room)
    .map(({ i }) => i)
    .sort((a, b) => a - b);
}

/** The same cells without maps: people side by side, and the words right of them. */
function rows(cols: number, rows: number, size: Size, text: number, shapes: Shape[], at: number[], probe: Eye): Grid {
  const [w, h] = [(size.w - 2 * EDGE) / cols, (size.h - 2 * EDGE) / rows];
  const least = SHORT * text;
  const high = Math.min(TALL, h * 0.72);
  // (as many as there is room for beside the words, smaller ones before fewer)
  const fits = (n: number) => Math.min(high, (w - GAP - least) / (n * APART + SIGN + HOLDS));
  const n = [MANY, 2].find((n) => fits(n) >= Math.min(SMALL, high)) ?? 1;
  const tall = Math.max(12, fits(n));
  const strip = (n * APART + SIGN + HOLDS) * tall;
  const side = w - strip - GAP;
  const words: Words = { beside: true, w: side, lines: Math.max(1, Math.floor(h / (LINE * text))), row: true };
  const places = shapes.map((s, i): Place => {
    const [x, y] = [EDGE + (at[i] % cols) * w, EDGE + Math.floor(at[i] / cols) * h];
    const [cx, cy] = [x + strip / 2, y + h / 2];
    const half = Math.max(20, h - GAP) / 2;
    const place = placed(s, [x, cy - half, x + strip, cy + half], s.s, probe);
    const feet = probe.floor(cx + ((SIGN - HOLDS) / 2) * tall, cy + 0.42 * tall)!;
    const unit = probe.at(feet.x + 1, 0, feet.z)[0] - probe.at(feet.x, 0, feet.z)[0];
    // (the words begin where their place ends in front)
    const front = place.z + place.d / 2;
    const middle = probe.at(place.x, 0, front)[0];
    const wide = (2 * (x + strip - middle)) / (probe.at(place.x + 1, 0, front)[0] - middle);
    return {
      ...place,
      w: wide,
      row: { n, x: feet.x - place.x, z: feet.z - place.z, gap: (tall * APART) / unit, size: tall / unit },
    };
  });
  const good =
    20 * n +
    2 * tall +
    0.3 * Math.min(BROAD * text, side) -
    8 * Math.max(0, 3 - words.lines) -
    60 * Math.max(0, 2 - words.lines) -
    3 * Math.max(0, least - side);
  return { cols, rows, cell: [w, h], map: [strip, h - GAP], words, places, good };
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
  probe.look(VIEW);
  if (!n) return { places: new Map(), view: VIEW, words: { beside: false, w: BROAD * text, lines: 4 } };
  const order = ordered(shapes, links);
  const first = shapes.map(({ id }) => order.indexOf(id));
  const search = (of: typeof grid) =>
    Array.from({ length: Math.min(n, 8) }, (_, i) =>
      of(i + 1, Math.ceil(n / (i + 1)), size, text, shapes, first, probe),
    ).reduce((a, b) => (b.good > a.good ? b : a));
  const maps = search(grid);
  const [mw, mh] = maps.map;
  const without = n > 1 && size.h < LOW && (mw * mh < SMALLEST || Math.min(mw, mh) < SIDE);
  const make = without ? rows : grid;
  let best = without ? search(rows) : maps;
  const here = new Set(shapes.map((s) => s.id));
  const old = [...kept.at].filter(([id]) => here.has(id)).sort((a, b) => a[1] - b[1]);
  // (another grid only where it is much better: whoever looks for a thread finds it where it was)
  const same =
    kept.cols && kept.cols * kept.rows >= n ? make(kept.cols, kept.rows, size, text, shapes, first, probe) : undefined;
  if (same && same.good > best.good - 0.2 * Math.abs(best.good)) best = same;
  const cells = new Map<number, number>(best === same ? old : old.map(([id], i) => [id, i]));
  const taken = new Set(cells.values());
  let free = 0;
  for (const id of order) {
    if (cells.has(id)) continue;
    while (taken.has(free)) free++;
    taken.add(free);
    cells.set(id, free);
  }
  Object.assign(kept, { at: cells, cols: best.cols, rows: best.rows });

  const at = shapes.map(({ id }) => cells.get(id)!);
  const { places, words } = make(best.cols, best.rows, size, text, shapes, at, probe);
  return { places: new Map(shapes.map(({ id }, i) => [id, places[i]])), view: VIEW, words };
}
