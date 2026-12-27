// Where each thread stands while all of them are in view: in a cell of its own, all of one size on the screen, with its
// words beside its map or under it. So every one has its name and how far it is, and no two are in each other's way.
// What is in a zone is its map (plan.ts).
import { type Box, boxOf, clamp, type Eye, overlap, type View } from "./camera";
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
  /** People stand on their steps: on which side of each step their names are. */
  tags?: Map<string, Side>;
}
/** `n` people at most, around this point of the thread, so far apart and so high, in units of the floor. */
interface Row {
  n: number;
  x: number;
  z: number;
  gap: number;
  size: number;
  /** Each has their name under them. */
  named?: boolean;
  /** They stand beside or under their map, and its words above them: from the middle of their feet to where those begin, in pixels. */
  words?: [x: number, y: number];
}
/** Which cell each thread has: it keeps it, so that people find it again. */
export interface Memory {
  at: Map<number, number>;
  cols: number;
  rows: number;
  /** People stand on their steps. */
  maps?: boolean;
}
/** Somebody on a map: at which step (null: on the floor), where and how large that is, and how wide their name is. */
export interface Folk {
  /** The step, or who it is on the floor. */
  at: string;
  step: number | null;
  x: number;
  z: number;
  k: number;
  name: number;
}
/** How large the map of a thread is by itself. */
export interface Shape {
  id: number;
  w: number;
  d: number;
  /** The pixels for one unit that it was laid out for: it is never seen larger. */
  s: number;
  /** Who is seen there while all threads are, and how many lines the words have at most in this width. */
  people: number;
  /** Everybody who is there. */
  folk: Folk[];
  lines(w: number): number;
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
/** Smaller than this, several columns are better. */
const LITTLE = 22;
/** What they hold reaches this far over their places, for their height, on the left and on the right; and the least room for the words there. */
const [SIGN, HOLDS, SHORT] = [0.36, 0.2, 104];
/** People beside their map: how high, with what is over their heads, with their names; and how far apart. */
const [CROWD, OVER, NAMED] = [32, 7, 17];
const [CLOSE, WIDE, LONE] = [44, 58, 84];
/** A map without people on it can be read from this size on. */
const BARE = 56;
/** So far down it gives way to what holds a thread up. */
const BAREST = 46;
/** Between that and a map of this height it still shows its branches, beside people whose words have this much room. */
const [TINY, TOLD] = [48, 186];
/** So far to the side for each pixel of its height a map may lean there. */
const LEANS = 0.7;
/** Somebody at a step of the usual size, how high at least on the screen, and how far apart two of them stand. */
export const [FIGURE, SEEN, PAIR] = [108, 30, 62];
/** Half of the plate of a step, and how deep half of the goal is. */
export const [PLATE, DEEP, GOAL_DEEP] = [53, 30, 52];
/** The plate of whoever stands on it is at least so wide for their height. */
const STANDS = 0.36;
/** How deep a name under somebody is. */
const TAG = 16;
/** People go to their steps when there are so many pixels to spare, and stay there as long as they fit. */
const SPARE = 2;
/** How large the floor is seen there. */
const VIEW: View = { x: 0, z: 0, s: Math.log(0.3) };

interface Size {
  w: number;
  h: number;
}
interface Grid {
  cols: number;
  rows: number;
  /** A cell, and the room for a map in it, in pixels. */
  cell: [number, number];
  map: [number, number];
  words: Words;
  places: Place[];
  good: number;
  /** With fewer lines than this, the question of a thread would be left out. */
  least?: number;
  /** Everybody has room at their step. */
  whole?: boolean;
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

interface GridLayout {
  cols: number;
  rows: number;
  at: number[];
}

interface GridEnv {
  size: Size;
  text: number;
  shapes: Shape[];
  probe: Eye;
  spare: number;
}

/**
 * On which side of each step the names of those at it have room, when everybody on this map can stand at theirs: no face,
 * name or step with somebody on it is covered, and nobody reaches out of this box. Undefined where that is not so.
 */
function stand(
  { folk }: Shape,
  { x, z, k }: Place,
  [left, top, right, low]: Box,
  { text, probe, spare }: Pick<GridEnv, "text" | "probe" | "spare">,
): Place["tags"] {
  const to = (a: number, b: number) => probe.at(x + k * a, 0, z + k * b);
  const all = folk.map((f) => {
    const [mx, my] = to(f.x, f.z);
    const tall = Math.max(SEEN, FIGURE * f.k ** 0.8 * k * Math.exp(VIEW.s));
    const body: Box = [mx - 0.3 * tall, my - tall, mx + 0.3 * tall, my];
    const face: Box = [mx - 0.28 * tall - spare, my - tall - spare, mx + 0.28 * tall + spare, my - 0.45 * tall];
    return { ...f, my, tall, body, face };
  });
  const steps = [...new Set(all.map(({ at }) => at))].map((at) => {
    const here = all.filter((f) => f.at === at);
    const { k: size, z: mid, step } = here[0];
    const middle = here.reduce((a, f) => a + f.x, 0) / here.length;
    const deep = step === null ? 0 : step ? DEEP : GOAL_DEEP;
    const plate: Box = [
      ...to(middle - PLATE * size, mid - deep * size),
      ...to(middle + PLATE * size, mid + deep * size),
    ];
    // (names at one step stand in one line)
    const wide = here.reduce((a, f) => a + f.name, 0) + (here.length - 1) * 7 * text;
    return { at, here, plate, wide };
  });
  const clear = steps.every(({ here, plate }) => {
    const area = (plate[2] - plate[0]) * (plate[3] - plate[1]);
    return (
      here.every(
        (a) =>
          a.body[1] >= top + spare &&
          a.body[0] >= left + spare &&
          a.body[2] <= right - spare &&
          // (their step is seen under them)
          plate[2] - plate[0] >= STANDS * a.tall + spare / 2 &&
          all.every((b) => b === a || b.my < a.my || !overlap(a.face, b.body)),
      ) && all.every((b) => here.includes(b) || overlap(plate, b.body) <= 0.25 * area)
    );
  });
  if (!clear) return;
  const tags: NonNullable<Place["tags"]> = new Map();
  const taken: Box[] = [];
  // (the nearest first: they are the ones at work)
  for (const { at, here, plate, wide } of steps.sort((a, b) => b.here[0].my - a.here[0].my)) {
    const others = [
      ...taken,
      ...all.filter((b) => !here.includes(b)).map((b) => b.body),
      ...steps.filter((o) => o.at !== at).map((o) => o.plate),
    ];
    const side = (["under", "right", "left"] as const).find((side) => {
      const box = tagged(side, plate, boxOf(here.flatMap(({ body: [a, b, c, d] }) => [[a, b], [c, d]])), wide, text); // prettier-ignore
      const wider: Box = [box[0] - spare, box[1], box[2] + spare, box[3] + spare];
      if (wider[0] < left || wider[2] > right || wider[3] > low || others.some((o) => overlap(o, wider))) return false;
      taken.push(box);
      return true;
    });
    if (!side) return;
    tags.set(at, side);
  }
  return tags;
}
export type Side = "under" | "right" | "left";
/** Where the names of those at a step are: before its plate, or beside whoever stands there. */
export function tagged(side: Side, plate: Box, body: Box, wide: number, text: number): Box {
  const [x, y] = [(plate[0] + plate[2]) / 2 - wide / 2, plate[3]];
  if (side === "under") return [x, y, x + wide, y + TAG * text];
  const from = side === "right" ? Math.max(plate[2], body[2]) + 3 : Math.min(plate[0], body[0]) - 3 - wide;
  const mid = (body[1] + 2 * body[3]) / 3;
  return [from, mid - (TAG * text) / 2, from + wide, mid + (TAG * text) / 2];
}

/** The cells of so many columns and rows, with the words where they leave the map more room. */
function grid({ cols, rows, at }: GridLayout, { size, text, shapes, probe, spare }: GridEnv): Grid {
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
    const need = Math.max(...shapes.map((s) => s.lines(words.w)));
    const tags = places.map((p, i) => {
      const [x, y] = [EDGE + (at[i] % cols) * w, EDGE + Math.floor(at[i] / cols) * h];
      const right = words.beside ? probe.at(p.x + p.w / 2, 0, p.z)[0] + 4 : x + w;
      const low = words.beside ? y + h : y + h - need * line;
      return stand(shapes[i], p, [x, y, right, low], { text, probe, spare });
    });
    const whole = words.lines >= need && words.w >= NARROW * text && tags.every((t) => t);
    if (whole) places = places.map((p, i) => ({ ...p, tags: tags[i] }));
    return { cols, rows, cell, map: [mw, mh], words, places, good, whole };
  };
  const side = clamp(w * 0.5, NARROW * text, BROAD * text);
  const beside = make({ beside: true, w: side, lines: Math.floor((h - 4) / line) }, [w - side - GAP, h - GAP]);
  const under = make({ beside: false, w: Math.min(BROAD * text, w - GAP), lines: 4 }, [
    w - GAP,
    h - 4 * line - GAP - HEAD,
  ]);
  return better(under, beside);
}
const better = (a: Grid, b: Grid) => ((!a.whole === !b.whole ? b.good > a.good : b.whole) ? b : a);

/**
 * The same cells for maps too small for people, who are never tiny: they stand side by side under the words of their
 * thread, each with their name, and the map is only its paths and steps.
 */
function crowd({ cols, rows, at }: GridLayout, { size, text, shapes, probe }: GridEnv): Grid {
  const [w, h] = [(size.w - 2 * EDGE) / cols, (size.h - 2 * EDGE) / rows];
  const line = LINE * text;
  const crew = Math.max(...shapes.map((s) => s.people), 1);
  const make = (beside: boolean, wide: number): Grid => {
    const need = Math.max(...shapes.map((s) => s.lines(wide)));
    // (larger in a large cell, as long as everybody has room)
    const big = clamp(Math.min(h / 210, wide / (crew * CLOSE * text)), 1, 1.5);
    const tall = big * CROWD * text;
    const folk = tall + (OVER + NAMED) * text;
    const room = Math.floor((h - GAP - folk - (beside ? 0 : BAREST)) / line);
    const lines = clamp(room, 1, need);
    const under = lines * line + folk;
    const [mw, mh] = [beside ? w - wide - 2 * GAP : w - GAP, h - GAP - (beside ? 0 : under)];
    const map: [number, number] = [Math.max(20, mw), Math.max(20, mh)];
    const put = (s: Shape, i: number, most: number) => {
      const [x, y] = [EDGE + (at[i] % cols) * w, EDGE + Math.floor(at[i] / cols) * h];
      const [left, top] = [beside ? x : x + (w - map[0]) / 2, y + GAP / 2];
      const place = placed(s, [left, top, left + map[0], top + map[1]], Math.min(s.s, most), probe);
      const own = Math.min(lines, s.lines(wide)) * line;
      const n = Math.min(s.people, Math.max(1, Math.floor(wide / (CLOSE * text))));
      const gap = Math.min(big * WIDE * text, wide / Math.max(1, n));
      const from = beside ? x + w - wide - GAP / 2 : x + (w - wide) / 2;
      const begin = beside ? y + (h - own - (n ? folk : 0)) / 2 : top + map[1];
      const [fx, fy] = [beside ? from + (n * gap) / 2 : x + w / 2, begin + own + (n ? tall + OVER * text : 0)];
      const feet = probe.floor(fx, fy)!;
      const unit = probe.at(feet.x + 1, 0, feet.z)[0] - fx;
      const row: Place["row"] = {
        ...{ n, x: feet.x - place.x, z: feet.z - place.z, gap: (n > 1 ? gap : LONE * text) / unit, size: tall / unit },
        ...{ named: true, words: [from - fx, begin - fy] },
      };
      return { ...place, row };
    };
    const seen = (p: Place) => probe.at(p.x + p.k, 0, p.z)[0] - probe.at(p.x, 0, p.z)[0];
    let places = shapes.map((s, i) => put(s, i, s.s));
    const sizes = places.map(seen);
    const most = 1.3 * [...sizes].sort((a, b) => a - b)[sizes.length >> 1];
    places = places.map((p, i) => (sizes[i] > most ? put(shapes[i], i, most) : p));
    const missing =
      // (the map gives way before the question of a thread)
      Math.max(0, need - lines) * 40 +
      Math.max(0, READ * text - wide) * 0.6 +
      Math.max(0, NARROW * text - wide) * 3 +
      (Math.max(0, BARE - mw) + Math.max(0, BARE - mh)) * 4 +
      Math.max(0, 2 - room) * 60;
    const good = (300 * sizes.reduce((a, k) => a + Math.min(k, most), 0)) / sizes.length - missing;
    return {
      cols,
      rows,
      cell: [w, h],
      map: [mw, mh],
      words: { beside, w: wide, lines },
      places,
      good,
      least: Math.min(need, 3),
    };
  };
  const beside = make(true, clamp(w * 0.5, NARROW * text, BROAD * text));
  const under = make(false, Math.min(BROAD * text, w - GAP));
  return beside.good > under.good ? beside : under;
}

const FIRST: One["does"][] = ["ask", "stuck", "work", "wait", "free"];
/** Who is seen where not all have room: who waits for the boss, who is stuck, who works at a step, and last who
 *  is at none. Whoever stands at a task that
 *  asks or is blocked counts like the task, whatever they do. Their order stays as it is. */
export function seenOf(people: { does: One["does"]; on: boolean; is?: Is }[], room: number) {
  const rank = ({ does, on, is }: (typeof people)[number]) => {
    const own = is === "ask" ? 0 : Math.min(is === "bad" ? 1 : FIRST.length, FIRST.indexOf(does));
    return on || own < 2 ? own : own + FIRST.length;
  };
  return people
    .map((p, i) => ({ i, rank: rank(p) }))
    .sort((a, b) => a.rank - b.rank)
    .slice(0, room)
    .map(({ i }) => i)
    .sort((a, b) => a - b);
}

/** The same cells without maps: people side by side, and the words right of them. */
function rows({ cols, rows, at }: GridLayout, { size, text, shapes, probe }: GridEnv): Grid {
  const [w, h] = [(size.w - 2 * EDGE) / cols, (size.h - 2 * EDGE) / rows];
  // (a small map is left of them where the words keep their room)
  // (not at the side of a wide and low panel: it is seen there from its side, lies flat and reaches under the people)
  const edge = probe.floor(EDGE + h / 2, size.h / 2)!;
  const [[ax, ay], [bx, by]] = [-50, 50].map((z) => probe.at(edge.x, 0, edge.z + z));
  const upright = Math.abs(ax - bx) < LEANS * Math.abs(ay - by);
  const mw = upright && h - 6 >= TINY && w - h - GAP - 2.6 * SMALL >= TOLD * text ? Math.min(h - 6, 90) : 0;
  const least = (mw ? TOLD : SHORT) * text;
  const high = Math.min(TALL, h * 0.72);
  // (as many as there is room for beside the words, smaller ones before fewer)
  const fits = (n: number) => Math.min(high, (w - mw - GAP - least) / (n * APART + SIGN + HOLDS));
  const n = [mw ? 2 : MANY, 2].find((n) => fits(n) >= Math.min(SMALL, high)) ?? 1;
  const tall = Math.max(12, fits(n));
  // (a name under each, where there is room for it)
  const named = tall >= 0.9 * TALL && tall * APART >= 0.8 * CLOSE * text && h >= tall + (OVER + NAMED) * text;
  const strip = mw + (n * APART + SIGN + HOLDS) * tall;
  const side = w - strip - GAP;
  const words: Words = { beside: true, w: side, lines: Math.max(1, Math.floor(h / (LINE * text))), row: true };
  const places = shapes.map((s, i): Place => {
    const [x, y] = [EDGE + (at[i] % cols) * w, EDGE + Math.floor(at[i] / cols) * h];
    const [cx, cy] = [x + (mw + strip) / 2, y + h / 2];
    const half = Math.max(20, h - GAP - (mw ? 6 : 0)) / 2;
    const place = placed(s, [x, cy - half, x + (mw || strip), cy + half], s.s, probe);
    const feet = probe.floor(cx + ((SIGN - HOLDS) / 2) * tall, cy + 0.42 * tall - (named ? 0.4 * NAMED * text : 0))!;
    const unit = probe.at(feet.x + 1, 0, feet.z)[0] - probe.at(feet.x, 0, feet.z)[0];
    const row = { n, x: feet.x - place.x, z: feet.z - place.z, gap: (tall * APART) / unit, size: tall / unit, named };
    if (mw) {
      const [fx, fy] = probe.at(feet.x, 0, feet.z);
      const own = Math.min(words.lines, s.lines(side)) * LINE * text;
      return { ...place, row: { ...row, words: [x + strip + GAP / 2 - fx, cy - own / 2 - fy] } };
    }
    // (the words begin where their place ends in front)
    const front = place.z + place.d / 2;
    const middle = probe.at(place.x, 0, front)[0];
    const wide = (2 * (x + strip - middle)) / (probe.at(place.x + 1, 0, front)[0] - middle);
    return { ...place, w: wide, row };
  });
  // (a short way is not drawn larger than the others: its goal would lie on the next one)
  const usual = 0.95 * places.map(({ k }) => k).sort((a, b) => a - b)[places.length >> 2];
  if (mw)
    for (const p of places)
      if (p.k > usual) Object.assign(p, { w: (p.w * usual) / p.k, d: (p.d * usual) / p.k, k: usual });
  const good =
    20 * n +
    (mw ? 30 : 0) +
    2 * tall +
    0.3 * Math.min(BROAD * text, side) -
    8 * Math.max(0, 3 - words.lines) -
    60 * Math.max(0, 2 - words.lines) -
    3 * Math.max(0, least - side) -
    // (a name and how it stands are read whole in one column rather than cut in two)
    0.6 * Math.max(0, READ * text - side) -
    12 * Math.max(0, LITTLE - tall);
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
  const here = new Set(shapes.map((s) => s.id));
  const old = [...kept.at].filter(([id]) => here.has(id)).sort((a, b) => a[1] - b[1]);
  const settle = (make: typeof grid, spare = 0) => {
    const env: GridEnv = { size, text, shapes, probe, spare };
    let best = Array.from({ length: Math.min(n, 8) }, (_, i) =>
      make({ cols: i + 1, rows: Math.ceil(n / (i + 1)), at: first }, env),
    ).reduce(better);
    // (another grid only where it is much better: whoever looks for a thread finds it where it was)
    const same =
      kept.cols && kept.cols * kept.rows >= n ? make({ cols: kept.cols, rows: kept.rows, at: first }, env) : undefined;
    if (same && !same.whole === !best.whole && same.good > best.good - 0.2 * Math.abs(best.good)) best = same;
    const cells = new Map<number, number>(best === same ? old : old.map(([id], i) => [id, i]));
    const taken = new Set(cells.values());
    let free = 0;
    for (const id of order) {
      if (cells.has(id)) continue;
      while (taken.has(free)) free++;
      taken.add(free);
      cells.set(id, free);
    }
    const at = shapes.map(({ id }) => cells.get(id)!);
    return { cells, ...make({ cols: best.cols, rows: best.rows, at }, env) };
  };
  let lot = settle(grid, kept.maps ? 0 : SPARE);
  const maps = n === 1 || !!lot.whole;
  if (!maps) {
    const [w, h] = lot.map;
    const low = size.h < LOW && (w * h < SMALLEST || Math.min(w, h) < SIDE);
    lot = settle(crowd);
    if (low || Math.min(...lot.map) < BAREST || lot.words.lines < lot.least!) lot = settle(rows);
  }
  const { cells, cols, rows: deep, places, words } = lot;
  Object.assign(kept, { at: cells, cols, rows: deep, maps });
  return { places: new Map(shapes.map(({ id }, i) => [id, places[i]])), view: VIEW, words };
}
