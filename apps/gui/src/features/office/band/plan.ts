// Where everything stands: desks in full rows, only as many as there are people. And how it is looked at: from which side
// and how far away, so that everybody is in the picture. No drawing here.
const RAD = Math.PI / 180;
/** How far the view looks down: at first, and at least and at most. */
export const TILT = 37 * RAD;
export const TILTS = [16 * RAD, 72 * RAD] as const;
/** The picture is so many times its height away from the eye: how strong the perspective is. */
export const LENS = 1.75;

/** A place on the floor. */
export type Spot = readonly [x: number, y: number];

/** How the floor is looked at. */
export interface Eye {
  /** The floor is turned by this, and seen from so high. */
  turn: number;
  tilt: number;
  /** The place looked at, and how far away it is. */
  x: number;
  y: number;
  far: number;
  /** Where that place is in the picture, from its middle (px). */
  cx: number;
  cy: number;
}
/** From the floor to the picture and back. */
export class Lens {
  private readonly c: number;
  private readonly s: number;
  readonly low: number;
  readonly high: number;
  readonly f: number;
  constructor(
    readonly eye: Eye,
    readonly width: number,
    readonly height: number,
  ) {
    [this.c, this.s] = [Math.cos(eye.turn), Math.sin(eye.turn)];
    [this.low, this.high] = [Math.sin(eye.tilt), Math.cos(eye.tilt)];
    this.f = height * LENS;
  }
  /** Where a point is in the picture, and how many px a unit has there. */
  at(x: number, y: number, z = 0): { x: number; y: number; k: number } {
    const { eye, c, s, low, high } = this;
    const [dx, dy] = [x - eye.x, y - eye.y];
    const back = s * dx + c * dy;
    const k = this.f / Math.max(0.05, eye.far + back * high - z * low);
    return {
      x: this.width / 2 + eye.cx + (c * dx - s * dy) * k,
      y: this.height / 2 + eye.cy - (back * low + z * high) * k,
      k,
    };
  }
  /** What is seen there, at this height over the floor. */
  floor(px: number, py: number, z = 0): Spot {
    const { eye, c, s, low, high, f } = this;
    const [a, b] = [(px - this.width / 2 - eye.cx) / f, (this.height / 2 + eye.cy - py) / f];
    // (over the horizon there is no floor)
    const back = (b * (eye.far - z * low) - z * high) / Math.max(0.02, low - b * high);
    const side = a * (eye.far + back * high - z * low);
    return [eye.x + c * side + s * back, eye.y - s * side + c * back];
  }
}

/** From desk to desk, and from the middle of a block of desks to its two rows. */
export const PITCH = 1.4;
export const ROW = 0.84;
/** Between two blocks: from row to row at least and at most, and beside each other. */
const [AISLE, WIDEST, GAP] = [2.7, 3.7, 0.85];
/** From the middle of a block to behind its chairs. */
export const DEEP = 1.24;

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
  /** One for everybody, those in front first. */
  seats: Seat[];
  blocks: Block[];
  /** What stands beside them where there is room. */
  corners: { is: Corner; x: number; y: number }[];
}

/** Kept free around them: for the words above the last row, below the first, at the sides (px). */
const [ABOVE, BELOW, SIDE] = [24, 26, 20];
/** So much room something beside the desks needs (units). */
const BESIDE = 3.3;

/** Desks in a row stand in blocks of no more than five. */
const parts = (cols: number) => {
  const n = Math.ceil(cols / 5);
  return Array.from({ length: n }, (_, i) => Math.floor(cols / n) + (i < cols % n ? 1 : 0));
};
const wideOf = (cols: number) => cols * PITCH + (parts(cols).length - 1) * GAP;

function layout(people: number, rows: number, cols: number, aisle: number, beside: 0 | 1 | 2): Plan {
  const deep = Math.floor(rows / 2) * 2 * ROW + (Math.ceil(rows / 2) - 1) * aisle;
  const start = -wideOf(cols) / 2 - (beside === 1 ? BESIDE / 2 : 0);
  const rest = Math.max(1, people) - (rows - 1) * cols;
  const before = Math.floor((cols - rest) / 2);
  const seats: Seat[] = [];
  const blocks: Block[] = [];
  for (let row = 0; row < rows; row++) {
    const alone = row === rows - 1 && rows % 2 === 1;
    const side = alone || row % 2 ? 0 : 1;
    const y = Math.floor(row / 2) * (2 * ROW + aisle) + (row % 2) * 2 * ROW - deep / 2;
    let [x, along] = [start, 0];
    for (const long of parts(cols)) {
      if (alone || side)
        blocks.push({ x: x + (long * PITCH) / 2, y: alone ? y - ROW : y + ROW, long, rows: alone ? 1 : 2 });
      // (no desk is nobody's: the last row has the rest, in its middle)
      for (let n = 0; n < long; n++, along++)
        if (row < rows - 1 || (along >= before && along < before + rest))
          seats.push({ key: `${row} ${along}`, x: x + (n + 0.5) * PITCH, y, a: side ? Math.PI : 0, row, along, side });
      x += long * PITCH + GAP;
    }
  }
  const corners: Plan["corners"] = [];
  if (beside) corners.push({ is: "coffee", x: start + wideOf(cols) + BESIDE / 2 + 0.2, y: 0 });
  if (beside === 2) corners.push({ is: "green", x: start - BESIDE / 2 - 0.2, y: 0 });
  return { seats, blocks, corners };
}

/** So large is a unit at most (px): a handful is a little closer. */
const largest = (people: number, height: number) => Math.min(100, height * (people < 8 ? 0.21 : 0.18));

/** From where all of them are seen, whatever side it is turned to. `full`: how much of the picture they take. */
export function fit(plan: Plan, turn: number, tilt: number, width: number, height: number): Eye & { full: number } {
  const [wide, high] = [Math.max(40, width - 2 * SIDE), Math.max(40, height - ABOVE - BELOW)];
  const eye: Eye = { turn, tilt, x: 0, y: 0, far: 0, cx: 0, cy: 0 };
  const [c, s] = [Math.cos(turn), Math.sin(turn)];
  const all = [...plan.seats.map((p) => ({ ...p, r: PITCH / 2 })), ...plan.corners.map((p) => ({ ...p, r: 1.45 }))];
  const box = (far: number) => {
    const lens = new Lens({ ...eye, far }, 0, height);
    let [left, right, top, bottom] = [Infinity, -Infinity, Infinity, -Infinity];
    for (const { x, y, r } of all) {
      const [a, b] = [lens.at(x - c * r, y + s * r, 0.5), lens.at(x + c * r, y - s * r, 0.5)];
      left = Math.min(left, a.x);
      right = Math.max(right, b.x);
      top = Math.min(top, lens.at(x, y, 1.4).y);
      bottom = Math.max(bottom, lens.at(x - s * 0.6, y - c * 0.6).y);
    }
    return { left, right, top: top - height / 2, bottom: bottom - height / 2 };
  };
  const reach = Math.max(...all.map((p) => Math.hypot(p.x, p.y))) + 2;
  let near = Math.max((height * LENS) / largest(plan.seats.length, height), reach);
  let far = 40 * reach;
  const fits = (at: number) => {
    const b = box(at);
    return b.right - b.left <= wide && b.bottom - b.top <= high;
  };
  if (fits(near)) far = near;
  for (let i = 0; i < 22 && far - near > 1e-4; i++) {
    const middle = (near + far) / 2;
    if (fits(middle)) far = middle;
    else near = middle;
  }
  const b = box(far);
  return {
    ...{ ...eye, far, cx: -(b.left + b.right) / 2, cy: -(b.top + b.bottom) / 2 + (ABOVE - BELOW) / 2 },
    full: ((b.right - b.left) / wide) * ((b.bottom - b.top) / high),
  };
}

/** The floor for so many people in a box of this size: full rows, as large as they can be with everybody in view. */
export function planOf(people: number, width: number, height: number): Plan {
  const seen = (plan: Plan) => fit(plan, 0, TILT, width, height);
  let best = { cols: 1, rows: 1, far: 1, worth: -Infinity };
  for (let rows = 1; rows <= Math.max(1, Math.min(people, 24)); rows++) {
    const cols = Math.ceil(people / rows) || 1;
    // (more rows than people fill)
    if ((rows - 1) * cols >= Math.max(1, people)) continue;
    const { far, full } = seen(layout(people, rows, cols, AISLE, 0));
    const spare = (rows * cols - people) / Math.max(1, people);
    const uneven = Number(new Set(parts(cols)).size > 1) * 0.12 + Number(people > 2 && (rows === 1 || cols < 2)) * 0.2;
    const size = (height * LENS) / far / largest(people, height);
    const worth = size * (1 - 0.3 * spare - uneven) + 0.1 * full;
    if (worth > best.worth) best = { cols, rows, far, worth };
  }
  // the room that is left goes between the rows, and to what stands beside them
  const { cols, rows, far } = best;
  let [plan, aisle] = [layout(people, rows, cols, AISLE, 0), AISLE];
  for (let wider = AISLE; rows > 2 && wider <= WIDEST; wider += 0.1) {
    const next = layout(people, rows, cols, wider, 0);
    if (seen(next).far <= far * 1.03) [plan, aisle] = [next, wider];
  }
  for (const beside of [1, 2] as const) {
    const next = layout(people, rows, cols, aisle, beside);
    if (seen(next).far <= far * 1.06) plan = next;
  }
  return plan;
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
      const middle = Math.abs(set.reduce((n, x) => n + x.s.x, 0) / set.length);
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
