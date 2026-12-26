// Where everything stands. Groups are laid out as they are seen: in rows across the picture, their texts on one line
// below them, as large as the box allows. No drawing here.
const RAD = Math.PI / 180;
export const TURN = 32 * RAD;
export const TILT = 31 * RAD;
const [C, S] = [Math.cos(TURN), Math.sin(TURN)];
const [LOW, HIGH] = [Math.sin(TILT), Math.cos(TILT)];

/** A place on the floor. */
export type Spot = readonly [x: number, y: number];
/** Where a point is in the picture: to the right and up, in the units of the floor. */
export const seen = (x: number, y: number, z = 0): Spot => [x * C + y * S, (y * C - x * S) * LOW + z * HIGH];
/** The place on the floor that is seen there. */
export const ground = (u: number, v: number): Spot => [u * C - (v / LOW) * S, u * S + (v / LOW) * C];

export interface Seat {
  x: number;
  y: number;
  /** Turned by this; 0 looks to -y. */
  a: number;
  on: "desk" | "sofa" | "feet";
}
export interface Thing {
  shape: "plant" | "sofa" | "armchair" | "coffee" | "table" | "felt";
  x: number;
  y: number;
  a: number;
}
/** A group of desks, or the sofas: around its own middle. */
export interface Pod {
  /** Half as wide and deep as its patch. */
  hx: number;
  hy: number;
  seats: Seat[];
  things: Thing[];
  /** Soft shadows: place, size, how dark. */
  spots: (readonly [number, number, number, number, number])[];
}

const PITCH = 1.2;

/** So many desks: two side by side, more in two rows that face each other across a low screen. Who comes first sits
 *  at the back, where they are seen from the front. */
export function desks(n: number, plant = false): Pod {
  const pod: Pod = { hx: 0, hy: 0, seats: [], things: [], spots: [] };
  const two = n > 2;
  const long = two ? Math.ceil(n / 2) : n;
  const left = plant ? 0.22 : 0;
  pod.hx = (long * PITCH) / 2 + 0.16 + left;
  pod.hy = two ? 1.36 : 0.8;
  for (let i = 0; i < n; i++) {
    const front = two && i % 2 === 1;
    const x = ((two ? i >> 1 : i) - (long - 1) / 2) * PITCH - left;
    const back = two ? 0.82 : 0.16;
    pod.seats.push({ x, y: front ? -back : back, a: front ? Math.PI : 0, on: "desk" });
    if (two && !front) pod.things.push({ shape: "felt", x, y: 0, a: 0 });
  }
  const green = (x: number, y: number) => {
    pod.things.push({ shape: "plant", x, y, a: 0 });
    pod.spots.push([x, y, 0.55, 0.5, 0.3]);
  };
  if (two && n % 2) green(((long - 1) / 2) * PITCH + 0.12, -1.02);
  if (plant) green(pod.hx - 0.3, 0.3);
  return pod;
}

/** So many find a place in one corner of sofas. */
export const CORNER = 6;

/** Where the free ones are: a sofa, with the coffee beside it for more than three; `next`: one more corner, of two
 *  sofas round a table. */
export function lounge(n: number, next = false): Pod {
  const pod: Pod = { hx: 1.5, hy: 1.15, seats: [], things: [], spots: [] };
  const { seats, things, spots } = pod;
  const sofa = (x: number, y: number, a: number) => {
    things.push({ shape: "sofa", x, y, a });
    spots.push(a ? [x, y, 1.2, 2.7, 0.26] : [x, y, 2.7, 1.2, 0.26]);
    return [-0.62, 0.62, 0].map((k): Seat => ({ x: a ? x - 0.02 : x + k, y: a ? y + k : y - 0.02, a, on: "sofa" }));
  };
  const table = (x: number, y: number) => {
    things.push({ shape: "table", x, y, a: 0 });
    spots.push([x, y, 1.05, 1.05, 0.2]);
  };
  const plant = (x: number, y: number) => {
    things.push({ shape: "plant", x, y, a: 0 });
    spots.push([x, y, 0.55, 0.5, 0.3]);
  };
  if (next) {
    Object.assign(pod, { hx: 1.85, hy: 1.6 });
    const [back, side] = [sofa(0.55, 1.08, 0), sofa(-1.32, -0.35, Math.PI / 2)];
    seats.push(...back.flatMap((s, i) => [s, side[i]]));
    table(0.35, -0.2);
    plant(-1.35, 1.15);
  } else if (n <= 3) {
    seats.push(...sofa(-0.25, 0.62, 0));
    table(-0.25, -0.38);
    plant(1.15, 0.62);
  } else {
    pod.hx = 2.45;
    seats.push(...sofa(-1.2, 0.62, 0));
    table(-1.2, -0.38);
    things.push({ shape: "coffee", x: 1.2, y: 0.66, a: 0 });
    spots.push([1.2, 0.66, 2.2, 1, 0.26]);
    seats.push(
      { x: 1.95, y: -0.2, a: -Math.PI * 0.3, on: "feet" },
      { x: 0.95, y: -0.3, a: Math.PI * 0.3, on: "feet" },
      { x: 1.75, y: -0.98, a: Math.PI * 1.1, on: "feet" },
    );
  }
  // (whoever finds no seat stands with the others)
  for (let i = seats.length; i < n; i++)
    seats.push({
      x: ((i * 0.9) % (2 * pod.hx - 1)) - pod.hx + 0.6,
      y: 0.3 - pod.hy,
      a: i % 2 ? 1.2 : -1.2,
      on: "feet",
    });
  return pod;
}

/** Where the head of somebody on a sofa ends, and of somebody who stands (or gets up from a desk) … */
const [HIGH_SITS, HIGH_STANDS] = [1.2, 1.42];
/** … and the air above that, below the edge of the picture. */
export const HAIR = 0.12;

/** How far a pod reaches from its middle, in the picture. */
export function reach({ hx, hy, seats }: Pod) {
  const back = Math.max(0, ...seats.map((s) => seen(s.x, s.y, s.on === "sofa" ? HIGH_SITS : HIGH_STANDS)[1]));
  return { side: hx * C + hy * S, up: Math.max((hx * S + hy * C) * LOW, back), down: (hx * S + hy * C) * LOW };
}

/** Kept free below each group for its text, and how wide that is at least (px). */
export const TEXT = 40;
const TEXT_WIDE = 124;
const BETWEEN = 10;
/** … and between the text of one row and the heads of the next. */
const AIR = 8;
/** Units are never drawn larger than this (px): a small team is not much larger than a big one in the same band. */
const largestIn = (height: number) => Math.min(84, Math.max(38, height / 6));
/** What fits in one row stands in one, if it is at least so large there. */
const ALONE = 28;
/** Where one row does not hold them all there are more: this small, if need be, and not larger than this until all fit. */
const [SMALL, USUAL] = [17, 38];
/** … and where there is no room for a second row, no larger than this. */
const CLOSEST = 40;

export interface Pack {
  scale: number;
  /** Per group: the middle of its patch and where its text begins, in px of the whole layout. */
  at: { row: number; x: number; y: number; left: number; width: number; text: number }[];
  /** Below each row, where people walk (px from the top). */
  lanes: number[];
  /** How far it is moved to the side for each column to be the first in view; just 0 when all fits. */
  stops: number[];
  /** The whole of it; wider than the box when not all fits. */
  width: number;
}
export interface Room {
  width: number;
  height: number;
  top: number;
  side: number;
  bottom: number;
  /** Kept free at a side for the arrow that goes there, and where there is none, when not all fits. */
  arrow: number;
  edge: number;
}

/** Puts the groups into rows, each into the row that is shortest so far: the first ones stand at the left. Where not
 *  all of them fit they stand in columns, as many whole ones in view as have room for their texts. */
export function pack(pods: Pod[], room: Room): Pack {
  const all = pods.map(reach);
  const [w, h] = [Math.max(80, room.width - 2 * room.side), Math.max(60, room.height - room.top - room.bottom)];
  const wide = (i: number, k: number) => Math.max(TEXT_WIDE, all[i].side * 2 * k) + BETWEEN;
  const fill = (rows: number, k: number, columns: boolean) => {
    const long = Array<number>(rows).fill(0);
    const row = pods.map((_, i) => {
      const r = columns ? i % rows : long.indexOf(Math.min(...long));
      long[r] += wide(i, k);
      return r;
    });
    const most = (of: "up" | "down", r: number) => Math.max(0, ...all.map((a, i) => (row[i] === r ? a[of] : 0)));
    const ups = long.map((_, r) => most("up", r));
    const downs = long.map((_, r) => most("down", r));
    const high = [...ups, ...downs].reduce((n, x) => n + x, HAIR) * k + rows * TEXT + (rows - 1) * AIR;
    return { row, long, ups, downs, width: Math.max(...long) - BETWEEN, high };
  };
  /** The largest they can be in so many rows; `all`: with every one of them in the box. */
  const largest = (rows: number, from: number, to: number, every: boolean) => {
    const ok = (k: number) => {
      const f = fill(rows, k, !every);
      return f.high <= h && (!every || f.width <= w);
    };
    if (!ok(from)) return 0;
    let [lo, hi] = [from, to];
    for (let i = 0; i < 12; i++) {
      const mid = (lo + hi) / 2;
      if (ok(mid)) lo = mid;
      else hi = mid;
    }
    return lo;
  };
  const top = largestIn(room.height);
  let rows = 1;
  let scale = largest(1, ALONE, top, true);
  for (let r = 2; r <= pods.length; r++) {
    const k = largest(r, SMALL, top, true);
    // (one more row only to be clearly larger)
    if (k > scale * 1.25) [rows, scale] = [r, k];
  }
  // not all of them fit: as many rows as there is room for, and no larger for it
  for (let r = pods.length; r > 1 && !scale; r--) {
    const k = largest(r, SMALL, USUAL, false);
    if (k) [rows, scale] = [r, k];
  }
  // a low band has a single row, a flat strip a smaller one still
  scale ||= largest(1, 22, CLOSEST, false) || 22;
  let f = fill(rows, scale, false);
  const fits = f.high <= h + 1 && f.width <= w;
  if (!fits) f = fill(rows, scale, true);
  const { row, long, ups, downs, high } = f;
  const lanes: number[] = [];
  const feet: number[] = [];
  const air = Math.max(0, h - high) / (rows + 1);
  let y = room.top + HAIR * scale + air;
  for (let r = 0; r < rows; r++) {
    feet[r] = y + (ups[r] + downs[r]) * scale;
    lanes[r] = feet[r] + 14;
    y = feet[r] + TEXT + AIR + air;
  }
  const at: Pack["at"] = [];
  const put = (i: number, left: number, width: number) => {
    const foot = feet[row[i]];
    at[i] = {
      row: row[i],
      left,
      width,
      x: left + all[i].side * scale,
      y: foot - all[i].down * scale,
      text: foot + 2,
    };
  };
  if (!fits) {
    const free = Math.max(80, room.width - 2 * room.arrow) + BETWEEN;
    const cell = free / Math.max(1, Math.floor(free / (TEXT_WIDE + BETWEEN))) - BETWEEN;
    const stops: number[] = [];
    let x = room.edge;
    for (let first = 0; first < pods.length; first += rows) {
      const mine = pods.flatMap((_, i) => (i >= first && i < first + rows ? [i] : []));
      const wide = Math.max(cell, ...mine.map((i) => all[i].side * 2 * scale));
      for (const i of mine) put(i, x, wide);
      stops.push(first ? x - room.arrow : 0);
      x += wide + BETWEEN;
    }
    const width = Math.max(room.width, x - BETWEEN + room.edge);
    const last = width - room.width;
    return { scale, at, lanes, stops: [...stops.filter((s) => s < last - 1), last], width };
  }
  for (let r = 0; r < rows; r++) {
    const mine = row.flatMap((x, i) => (x === r ? [i] : []));
    // what is left over goes between them, up to a point, and then to both sides
    const over = w - (long[r] - BETWEEN);
    const more = Math.min(over / Math.max(1, mine.length + 1), 46);
    let x = room.side + (over - more * (mine.length - 1)) / 2;
    for (const i of mine) {
      const cell = wide(i, scale) - BETWEEN;
      put(i, x, cell);
      x += cell + BETWEEN + more;
    }
  }
  return { scale, at, lanes, stops: [0], width: room.width };
}
