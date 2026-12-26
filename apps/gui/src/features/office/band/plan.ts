// Where everything stands: desks in full rows straight across the picture, only as many as there are people. How large
// they are follows from the picture and from how many have to be in it. No drawing here.
const RAD = Math.PI / 180;
export const TILT = 36 * RAD;
/** Seen from the front, but each row farther back lies so much to the right: the rows stay straight across the picture,
 *  and whoever sits opposite is seen between two of those in front. */
export const SLANT = 0.32;
const [LOW, HIGH] = [Math.sin(TILT), Math.cos(TILT)];

/** A place on the floor. */
export type Spot = readonly [x: number, y: number];
/** Where a point is in the picture: to the right and up, in the units of the floor. */
export const seen = (x: number, y: number, z = 0): Spot => [x + y * SLANT, y * LOW + z * HIGH];
/** The place on the floor that is seen there. */
export const ground = (u: number, v: number): Spot => [u - (v / LOW) * SLANT, v / LOW];

/** From desk to desk, and from the middle of a block of desks to its two rows. */
export const PITCH = 1.36;
export const ROW = 0.82;
/** Between two blocks: from row to row at least and at most (a word has its place there), and beside each other. */
const [AISLE, WIDEST, GAP] = [2.35, 3.1, 0.78];
/** From the middle of a block to behind its chairs. */
export const DEEP = 1.22;

export interface Seat {
  /** Which desk it is: its row, counted from the front, and its place in it. */
  key: string;
  x: number;
  y: number;
  /** Turned by this; 0 looks to -y. */
  a: number;
  row: number;
  along: number;
  /** 0 looks out of the picture, 1 into it. */
  side: 0 | 1;
}
export type Corner = "coffee" | "talk" | "green";
/** Desks side by side, in two rows that face each other or in one that looks out of the picture (`rows`). */
export interface Block {
  x: number;
  y: number;
  long: number;
  rows: 1 | 2;
}
export interface Plan {
  scale: number;
  /** The middle of the picture, in its height. */
  v: number;
  /** One for everybody, those in front first. */
  seats: Seat[];
  blocks: Block[];
  /** What stands beside them where there is room. */
  corners: { is: Corner; x: number; y: number }[];
  /** How far the view can go to each side, in units; 0 when all of them are in it. */
  far: number;
}

/** Above the feet of the last row, and below those of the first (units). */
const [HEAD, FOOT] = [1.36 * HIGH, 0.5 * LOW + 0.08];
/** Kept free around them: for the words above the last row, below the first, at the sides (px). */
const [ABOVE, BELOW, SIDE] = [24, 30, 24];
/** So large is a unit at least; more people than that go on to both sides. */
const LEAST = 26;
/** So much room something beside the desks needs (units). */
const BESIDE = 3.3;

/** The far row of a block is so much to the right of the near one. */
const ASIDE = 2 * ROW * SLANT;

/** Desks in a row stand in blocks of no more than five. */
const parts = (cols: number) => {
  const n = Math.ceil(cols / 5);
  return Array.from({ length: n }, (_, i) => Math.floor(cols / n) + (i < cols % n ? 1 : 0));
};
const wideOf = (cols: number) => cols * PITCH + (parts(cols).length - 1) * GAP;
const deepOf = (rows: number, aisle: number) => Math.floor(rows / 2) * 2 * ROW + (Math.ceil(rows / 2) - 1) * aisle;

/** The floor for so many people in a box of this size: full rows straight across it, everybody in view. */
export function planOf(people: number, width: number, height: number): Plan {
  // (a handful is a little closer)
  const top = Math.max(LEAST, Math.min(84, height * (people < 8 ? 0.2 : 0.165)));
  const [wide, high] = [width - 2 * SIDE, height - ABOVE - BELOW];
  let best = { cols: 1, rows: 1, k: 0, worth: -1 };
  for (let rows = 1; rows <= Math.max(1, people); rows++) {
    const cols = Math.ceil(people / rows) || 1;
    const [w, h] = [wideOf(cols) + ASIDE, deepOf(rows, AISLE) * LOW + HEAD + FOOT];
    if (rows > 1 && high / h < LEAST) break;
    const k = Math.max(LEAST, Math.min(top, wide / w, high / h));
    const spare = (rows * cols - people) / Math.max(1, people);
    const uneven = Number(new Set(parts(cols)).size > 1) * 0.12 + Number(people > 2 && (rows === 1 || cols < 2)) * 0.2;
    const full = Math.min(1, (w * k) / wide) * Math.min(1, (h * k) / high);
    const worth = (k / top) * (1 - 0.3 * spare - uneven) + 0.1 * full - Math.max(0, (w * k) / wide - 1);
    if (worth > best.worth) best = { cols, rows, k, worth };
  }
  const { cols, rows, k } = best;

  // the room that is left goes between the rows
  const aisles = Math.ceil(rows / 2) - 1;
  const left = high / k - HEAD - FOOT - deepOf(rows, AISLE) * LOW;
  const aisle = aisles ? Math.min(WIDEST, AISLE + Math.max(0, left) / LOW / aisles) : AISLE;
  const deep = deepOf(rows, aisle);
  const room = wide / k - wideOf(cols) - ASIDE;
  const [right, other] = [room > BESIDE, room > 2 * BESIDE];
  const start = -wideOf(cols) / 2 - (right && !other ? BESIDE / 2 : 0);

  const rest = Math.max(1, people) - (rows - 1) * cols;
  const before = Math.floor((cols - rest) / 2);
  const seats: Seat[] = [];
  const blocks: Block[] = [];
  for (let row = 0; row < rows; row++) {
    const alone = row === rows - 1 && rows % 2 === 1;
    const side = alone || row % 2 ? 0 : 1;
    const y = Math.floor(row / 2) * (2 * ROW + aisle) + (row % 2) * 2 * ROW - deep / 2;
    // (block over block, whatever the slant)
    const middle = alone ? y - ROW : y + (side ? ROW : -ROW);
    let [x, along] = [start - middle * SLANT, 0];
    for (const long of parts(cols)) {
      if (alone || side) blocks.push({ x: x + (long * PITCH) / 2, y: middle, long, rows: alone ? 1 : 2 });
      // (no desk is nobody's: the last row has the rest, in its middle)
      for (let n = 0; n < long; n++, along++)
        if (row < rows - 1 || (along >= before && along < before + rest))
          seats.push({ key: `${row} ${along}`, x: x + (n + 0.5) * PITCH, y, a: side ? Math.PI : 0, row, along, side });
      x += long * PITCH + GAP;
    }
  }
  const corners: Plan["corners"] = [];
  if (right) corners.push({ is: "coffee", x: start + wideOf(cols) + BESIDE / 2 + 0.2, y: 0 });
  if (other) corners.push({ is: "green", x: start - BESIDE / 2 - 0.2, y: 0 });
  return {
    ...{ scale: k, seats, blocks, corners },
    v: (HEAD - FOOT) / 2 + (ABOVE - BELOW) / 2 / k,
    // (a row that fits exactly does not move)
    far: room > -0.01 ? 0 : -room / 2,
  };
}

/** Desks next to each other, in the same row or across it. */
const near = (a: Seat, b: Seat) => Math.hypot(a.x - b.x, (a.y - b.y) * 1.1);

/** Who sits where. `groups`: who belongs together, the most urgent first; `alone`: everybody else. Whoever has a desk
 *  keeps it, unless the others of their group sit elsewhere or a group needs it. */
export function seat(
  seats: Seat[],
  groups: string[][],
  alone: string[],
  before: Map<string, string>,
): Map<string, Seat> {
  const known = new Map(seats.map((s) => [s.key, s]));
  const at = new Map<string, Seat>();
  const free = new Set(seats);
  const take = (name: string, s: Seat) => {
    at.set(name, s);
    free.delete(s);
  };
  const was = (name: string) => known.get(before.get(name) ?? "");
  const waiting: string[][] = [];
  // those who sit together already stay
  for (const names of groups) {
    const old = names.map(was);
    const together = old.every((s, i) => s && free.has(s) && (!i || old.slice(0, i).some((o) => near(o!, s) < 2.1)));
    if (together) names.forEach((name, i) => take(name, old[i]!));
    else waiting.push(names);
  }
  for (const names of waiting) {
    const others = [...at.values()];
    const mine = names.map(was);
    let best: Seat[] = [];
    let least = Infinity;
    for (const first of free) {
      const set = [...free]
        .map((s) => ({ s, d: near(s, first) + (s.row === first.row ? 0 : 1.5) }))
        .sort((a, b) => a.d - b.d)
        .slice(0, names.length);
      const close = set.reduce((n, x) => n + x.d, 0);
      const middle = Math.abs(set.reduce((n, x) => n + seen(x.s.x, x.s.y)[0], 0) / set.length);
      // (a desk between two groups, and few people who have to move)
      const touch = set.filter((x) => others.some((o) => near(o, x.s) < 1.9)).length;
      const move = set.filter((x) => !mine.includes(x.s)).length;
      const cost = close + middle * 0.35 + touch * 1.6 + move * 0.3;
      if (cost < least) [least, best] = [cost, set.map((x) => x.s)];
    }
    const left = names.filter((name) => {
      const s = was(name);
      if (!s || !best.includes(s) || !free.has(s)) return true;
      take(name, s);
      return false;
    });
    for (const name of left) {
      const s = best.find((x) => free.has(x)) ?? [...free][0];
      if (s) take(name, s);
    }
  }
  const homeless = alone.filter((name) => {
    const s = was(name);
    if (!s || !free.has(s)) return true;
    take(name, s);
    return false;
  });
  for (const name of homeless) {
    // (nearest to where they were, so that whoever makes room for a group goes one desk on)
    const old = was(name);
    const [s] = old ? [...free].sort((a, b) => near(a, old) - near(b, old)) : free;
    if (s) take(name, s);
  }
  return at;
}
