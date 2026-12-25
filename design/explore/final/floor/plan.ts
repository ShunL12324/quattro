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
  const left = plant ? 0.3 : 0;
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
    pod.spots.push([x, y, 0.75, 0.7, 0.3]);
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
    spots.push([x, y, 0.75, 0.7, 0.3]);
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

/** How far a pod reaches from its middle, in the picture. */
export function reach({ hx, hy, seats }: Pod) {
  const back = Math.max(0, ...seats.map((s) => seen(s.x, s.y, s.on === "sofa" ? 1.12 : 1.42)[1]));
  return { side: hx * C + hy * S, up: Math.max((hx * S + hy * C) * LOW, back), down: (hx * S + hy * C) * LOW };
}

/** Kept free below each group for its text, and how wide that is at least (px). */
export const TEXT = 40;
const TEXT_WIDE = 132;
const BETWEEN = 26;
/** Units are never drawn smaller or larger than this (px). */
const SMALLEST = 46;
const LARGEST = 84;
/** Where they do not all fit, so many should be seen at once, if they stay as large as this. */
const [SEVERAL, CLOSEST] = [4, 44];
/** … and in a higher box as large as this part of what its height allows: a higher band shows them larger. */
const GROWS = 0.74;
/** A further row begins only when all are at least this large in it: first they grow. */
const ROOMY = 52;

export interface Pack {
  scale: number;
  /** Per group: the middle of its patch and where its text begins, in px of the whole layout. */
  at: { row: number; x: number; y: number; left: number; width: number; text: number }[];
  /** Below each row, where people walk (px from the top). */
  lanes: number[];
  /** Between the groups of each row (px from the left). */
  gaps: number[][];
  /** The whole of it; wider than the box when not all fits. */
  width: number;
}
export interface Room {
  width: number;
  height: number;
  top: number;
  side: number;
  bottom: number;
}

/** Puts the groups into rows, each into the row that is shortest so far: the first ones stand at the left. */
export function pack(pods: Pod[], room: Room): Pack {
  const all = pods.map(reach);
  const [w, h] = [Math.max(80, room.width - 2 * room.side), Math.max(60, room.height - room.top - room.bottom)];
  const tallest = Math.max(1, ...all.map((r) => r.up + r.down));
  const wide = (i: number, k: number) => Math.max(TEXT_WIDE, all[i].side * 2 * k) + BETWEEN;
  const fill = (rows: number, k: number) => {
    const long = Array<number>(rows).fill(0);
    const row = pods.map((_, i) => {
      const r = long.indexOf(Math.min(...long));
      long[r] += wide(i, k);
      return r;
    });
    return { row, long, width: Math.max(...long) - BETWEEN };
  };
  let [rows, scale] = [1, 0];
  for (let r = 1; r <= Math.max(1, pods.length); r++) {
    const high = (h / r - TEXT) / tallest;
    if (high < ROOMY && r > 1) break;
    let [lo, hi] = [SMALLEST, Math.max(SMALLEST, Math.min(LARGEST, high))];
    if (fill(r, lo).width > w) {
      // it does not all fit: with as many rows as stay large
      [rows, scale] = [r, Math.min(LARGEST, high)];
      continue;
    }
    for (let i = 0; i < 12; i++) {
      const mid = (lo + hi) / 2;
      if (fill(r, mid).width > w) hi = mid;
      else lo = mid;
    }
    if (r === 1 || (lo >= ROOMY && (lo > scale || fill(rows, scale).width > w))) [rows, scale] = [r, lo];
  }
  // a narrow band goes a little smaller, so that a few groups are seen at once
  if (fill(rows, scale).width > w) {
    const least = rows > 1 ? ROOMY : Math.max(CLOSEST, Math.min(LARGEST - 8, ((h - TEXT) / tallest) * GROWS));
    const few = (k: number) => all.slice(0, SEVERAL * rows).reduce((n, _, i) => n + wide(i, k), 0) / rows - BETWEEN;
    while (scale - 1 >= least && few(scale) > w) scale--;
  }
  // (a flat strip shows them smaller still)
  scale = Math.max(22, scale);
  const { row, long, width } = fill(rows, scale);
  const fits = width <= w;
  const lanes: number[] = [];
  const gaps: number[][] = [];
  const ups = Array.from({ length: rows }, (_, r) =>
    Math.max(0, ...all.filter((_, i) => row[i] === r).map((a) => a.up)),
  );
  const downs = Array.from({ length: rows }, (_, r) =>
    Math.max(0, ...all.filter((_, i) => row[i] === r).map((a) => a.down)),
  );
  const used = ups.reduce((n, u, r) => n + (u + downs[r]) * scale + TEXT, 0);
  const air = Math.max(0, h - used) / (rows + 1);
  const at: Pack["at"] = [];
  let y = room.top + air;
  for (let r = 0; r < rows; r++) {
    const mine = row.flatMap((x, i) => (x === r ? [i] : []));
    const foot = y + (ups[r] + downs[r]) * scale;
    // what is left over goes between them, up to a point, and then to both sides
    const over = fits ? w - (long[r] - BETWEEN) : 0;
    const more = Math.min(over / Math.max(1, mine.length + 1), 46);
    let x = room.side + (fits ? (over - more * (mine.length - 1)) / 2 : 0);
    gaps[r] = [x - BETWEEN / 2];
    for (const i of mine) {
      const cell = wide(i, scale) - BETWEEN;
      at[i] = {
        row: r,
        left: x,
        width: cell,
        x: x + all[i].side * scale,
        y: foot - all[i].down * scale,
        text: foot + 2,
      };
      x += cell + BETWEEN + more;
      gaps[r].push(x - (BETWEEN + more) / 2);
    }
    lanes[r] = foot + 14;
    y = foot + TEXT + air;
  }
  return { scale, at, lanes, gaps, width: fits ? room.width : width + 2 * room.side };
}
