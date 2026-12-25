// The geometry of a drawn room. The view at home is the one the figures were rendered from: 34° to their left-front, 30°
// from above, no perspective; the live office can be turned. Lengths are Blender units: a figure's 240 px picture shows 126 px a unit.
export type Point = readonly [x: number, y: number, z?: number];

/** From where a room is looked at, in radians: how far to the side of its front, and how high. */
export interface View {
  turn: number;
  tilt: number;
}
const RAD = Math.PI / 180;
export const HOME: View = { turn: 34 * RAD, tilt: 30 * RAD };

/** Where a point of the room is in the picture, in units: right and down of the floor's near-left corner. */
export const project = ([x, y, z = 0]: Point, { turn, tilt }: View = HOME): [number, number] => [
  x * Math.cos(turn) + y * Math.sin(turn),
  -(Math.sin(tilt) * (y * Math.cos(turn) - x * Math.sin(turn)) + z * Math.cos(tilt)),
];

/** A figure's picture, in units, and where in it the middle of its desk stands on the floor (parts of its size). */
export const FIGURE = { size: 240 / 126, x: 0.52, y: 0.77 };

/** The room one desk takes: along the row, and from row to row. */
const SEAT = [1.5, 1.68] as const;
const PAD = 0.3;
const WALL = 0.85;
/** How high the heads of the back row reach at the back wall. */
const HEADS = 1.2;
const SLAB = 0.14;
/** Width to height of the place a room is drawn in. */
const ASPECT = 1.45;

/** The lift people come and go with: a shallow cabin behind the back wall, at its right end. `x`: from the right edge. */
export const LIFT = { x: 0.65, w: 1.1, d: 0.5, h: 1.95 };

export interface Plan {
  /** The floor's width and depth. */
  w: number;
  d: number;
  lift?: boolean;
  /** The middle of each desk, the back row first and in it from the left. */
  desks: [number, number][];
}

function rows(n: number, cols: number): Plan {
  const w = cols * SEAT[0] + 2 * PAD;
  const d = Math.ceil(n / cols) * SEAT[1] + 2 * PAD;
  return {
    w,
    d,
    desks: Array.from({ length: n }, (_, i) => [
      PAD + SEAT[0] * ((i % cols) + 0.5),
      d - PAD - SEAT[1] * (Math.floor(i / cols) + 0.5),
    ]),
  };
}

/** Desks in the rows that draw the figures largest. */
export function plan(count: number): Plan {
  const n = Math.max(2, count);
  let best = rows(n, 2);
  let least = Infinity;
  for (let cols = 2; cols <= n; cols++) {
    const p = rows(n, cols);
    const { width, height } = bounds(p);
    const size = Math.max(width / ASPECT, height);
    if (size < least) [best, least] = [p, size];
  }
  return best;
}

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** What the room takes of the picture, the heads at the back wall included. */
export function bounds({ w, d, lift }: Plan): Box {
  const at = (
    [
      [0, 0, -SLAB],
      [w, 0, -SLAB],
      [w, d, WALL],
      [0, d, HEADS],
      [0, 0, WALL],
      ...(lift
        ? ([
            [w - LIFT.x - LIFT.w / 2, d + LIFT.d, LIFT.h],
            [w, d + LIFT.d, LIFT.h],
            [w, d + LIFT.d, 0],
          ] as const)
        : []),
    ] as Point[]
  ).map((p) => project(p));
  return around(at);
}
function around(at: [number, number][]): Box {
  const xs = at.map((p) => p[0]);
  const ys = at.map((p) => p[1]);
  const left = Math.min(...xs);
  const top = Math.min(...ys);
  return { left, top, width: Math.max(...xs) - left, height: Math.max(...ys) - top };
}

/** What of the picture a turned room is seen in: all of it stays in the place it has at home, there exactly as drawn. */
export function seenFrom({ plan, box }: Layout, view: View): Box {
  const whole = (v: View) => {
    const { w, d } = plan;
    const at: Point[] = [0, w].flatMap((x) => [0, d].flatMap((y) => [-SLAB, WALL].map((z) => [x, y, z] as const)));
    // (the heads of whoever stands at a desk)
    at.push(...plan.desks.map(([x, y]) => [x, y + 0.35, HEADS + 0.2] as const));
    if (plan.lift)
      for (const x of [w - LIFT.x - LIFT.w / 2, w - LIFT.x + LIFT.w / 2])
        for (const y of [d, d + LIFT.d]) at.push([x, y, LIFT.h * far(v.turn).back]);
    return around(at.map((p) => project(p, v)));
  };
  const [now, home] = [whole(view), whole(HOME)];
  const fits = (b: Box) => Math.min(box.width / b.width, box.height / b.height);
  // (a room never grows by being turned: the people keep their size, or give some of it for the corners)
  const k = Math.min(1, fits(now) / fits(home));
  // Its middle stays where it is at home, unless a corner would leave the picture there.
  const along = (from: number, size: number, n: number, nSize: number, h: number, hSize: number) => {
    const start = n + nSize / 2 + (from - h - hSize / 2) / k;
    const first = n - Math.min(0, h - from) / k;
    const last = n + nSize - (size - Math.min(0, from + size - h - hSize)) / k;
    return Math.max(last, Math.min(first, start));
  };
  return {
    left: along(box.left, box.width, now.left, now.width, home.left, home.width),
    top: along(box.top, box.height, now.top, now.height, home.top, home.height),
    width: box.width / k,
    height: box.height / k,
  };
}

/** How much of each wall is there, 0 to 1: those between the people and whoever looks fade away. */
function far(turn: number) {
  const k = (v: number) => {
    const t = Math.min(1, Math.max(0, (v - 0.03) / 0.22));
    return t * t * (3 - 2 * t);
  };
  const [c, s] = [Math.cos(turn), Math.sin(turn)];
  return { back: k(c), front: k(-c), left: k(s), right: k(-s) };
}
/** The same for the lift, which stands in the back wall. */
export const liftSeen = (view: View) => far(view.turn).back;

export interface Layout {
  plan: Plan;
  box: Box;
  /** Each desk's figure: the left and top edge of its picture in the drawing, in units. */
  seats: [number, number][];
}

export function layoutFor(count: number, lift = false): Layout {
  const p = { ...plan(count), lift };
  const box = bounds(p);
  return {
    plan: p,
    box,
    seats: p.desks.map((desk) => {
      const [x, y] = project(desk);
      return [x - box.left - FIGURE.size * FIGURE.x, y - box.top - FIGURE.size * FIGURE.y];
    }),
  };
}

export interface Face {
  /** Its class in the drawing, which says its colour. */
  part: string;
  /** A line, not a surface. */
  open: boolean;
  /** How visible it is. */
  seen: number;
  corners: [number, number][];
}

/** The faces and lines of an empty room, from back to front, with their corners in units. */
export function faces({ w, d, lift }: Plan, view: View = HOME): Face[] {
  const out: Face[] = [];
  const face = (part: string, corners: Point[], seen = 1, open = false) => {
    if (seen > 0.004) out.push({ part, open, seen, corners: corners.map((c) => project(c, view)) });
  };
  const upright = (part: string, [x0, y0]: Point, [x1, y1]: Point, z0: number, z1: number, seen = 1) =>
    face(
      part,
      [
        [x0, y0, z0],
        [x1, y1, z0],
        [x1, y1, z1],
        [x0, y0, z1],
      ],
      seen,
    );
  const [cos, sin] = [Math.cos(view.turn), Math.sin(view.turn)];
  const wall = far(view.turn);
  if (cos > 0) upright("slab", [0, 0], [w, 0], 0, -SLAB);
  else upright("slab", [0, d], [w, d], 0, -SLAB);
  if (sin > 0) upright("slab side", [w, 0], [w, d], 0, -SLAB);
  else upright("slab side", [0, 0], [0, d], 0, -SLAB);
  face("ground", [
    [0, 0],
    [w, 0],
    [w, d],
    [0, d],
  ]);
  for (let y = 0.93; y < d; y += 0.93)
    face(
      "joint",
      [
        [0, y],
        [w, y],
      ],
      1,
      true,
    );
  for (const [x, seen] of [
    [0, wall.left],
    [w, wall.right],
  ]) {
    upright("wall side", [x, 0], [x, d], 0, WALL, seen);
    for (let y = 0.5; y + 1.3 < d; y += 1.6) upright("pane", [x, y], [x, y + 1.25], 0.3, 0.7, seen);
  }
  for (const [y, seen] of [
    [0, wall.front],
    [d, wall.back],
  ])
    upright("wall", [0, y], [w, y], 0, WALL, seen);
  for (const [a, b, seen] of [
    [[0, 0, WALL], [0, d, WALL], wall.left],
    [[w, 0, WALL], [w, d, WALL], wall.right],
    [[0, 0, WALL], [w, 0, WALL], wall.front],
    [[0, d, WALL], [w, d, WALL], wall.back],
  ] as [Point, Point, number][])
    face("rim", [a, b], seen, true);
  if (lift) {
    const [l, r, back, h] = [w - LIFT.x - LIFT.w / 2, w - LIFT.x + LIFT.w / 2, d + LIFT.d, LIFT.h];
    const seen = wall.back;
    face(
      "lift top",
      [
        [l - 0.08, d, h],
        [r + 0.08, d, h],
        [r + 0.08, back, h],
        [l - 0.08, back, h],
      ],
      seen,
    );
    const x = sin > 0 ? r + 0.08 : l - 0.08;
    upright("lift side", [x, d], [x, back], 0, h, seen);
    upright("lift", [l - 0.08, d], [r + 0.08, d], 0, h, seen);
    upright("lift cabin", [l, d], [r, d], 0, h - 0.14, seen);
    // (the live office draws doors that open)
    upright("lift door", [l, d], [(l + r) / 2 - 0.01, d], 0, h - 0.14, seen);
    upright("lift door", [(l + r) / 2 + 0.01, d], [r, d], 0, h - 0.14, seen);
  }
  return out;
}
