// The geometry of a drawn room. The view is the one the figures were rendered from: 34° to their left-front, 30°
// from above, no perspective. Lengths are Blender units: a figure's 240 px picture shows 126 px a unit.
export type Point = readonly [x: number, y: number, z?: number];

const COS = Math.cos((34 * Math.PI) / 180);
const SIN = Math.sin((34 * Math.PI) / 180);
const UP = Math.cos(Math.PI / 6);

/** Where a point of the room is in the picture, in units: right and down of the floor's near-left corner. */
export const project = ([x, y, z = 0]: Point): [number, number] => [
  x * COS + y * SIN,
  -(0.5 * (y * COS - x * SIN) + z * UP),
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
  ).map(project);
  const xs = at.map((p) => p[0]);
  const ys = at.map((p) => p[1]);
  const left = Math.min(...xs);
  const top = Math.min(...ys);
  return { left, top, width: Math.max(...xs) - left, height: Math.max(...ys) - top };
}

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

/** The faces and lines of an empty room, from back to front, each with its class and its corners in units. */
export function faces({ w, d, lift }: Plan): { part: string; open?: boolean; points: string }[] {
  const face = (part: string, corners: Point[], open = false) => ({
    part,
    open,
    points: corners
      .map((c) =>
        project(c)
          .map((v) => v.toFixed(3))
          .join(","),
      )
      .join(" "),
  });
  const out = [
    face("slab", [
      [0, 0],
      [w, 0],
      [w, 0, -SLAB],
      [0, 0, -SLAB],
    ]),
    face("slab side", [
      [w, 0],
      [w, d],
      [w, d, -SLAB],
      [w, 0, -SLAB],
    ]),
    face("ground", [
      [0, 0],
      [w, 0],
      [w, d],
      [0, d],
    ]),
  ];
  for (let y = 0.93; y < d; y += 0.93)
    out.push(
      face(
        "joint",
        [
          [0, y],
          [w, y],
        ],
        true,
      ),
    );
  out.push(
    face("wall side", [
      [0, 0],
      [0, d],
      [0, d, WALL],
      [0, 0, WALL],
    ]),
  );
  out.push(
    face("wall", [
      [0, d],
      [w, d],
      [w, d, WALL],
      [0, d, WALL],
    ]),
  );
  for (let y = 0.5; y + 1.3 < d; y += 1.6)
    out.push(
      face("pane", [
        [0, y, 0.3],
        [0, y + 1.25, 0.3],
        [0, y + 1.25, 0.7],
        [0, y, 0.7],
      ]),
    );
  out.push(
    face(
      "rim",
      [
        [0, 0, WALL],
        [0, d, WALL],
        [w, d, WALL],
      ],
      true,
    ),
  );
  if (lift) {
    const [l, r, back, h] = [w - LIFT.x - LIFT.w / 2, w - LIFT.x + LIFT.w / 2, d + LIFT.d, LIFT.h];
    const upright = (part: string, [x0, y0]: Point, [x1, y1]: Point, z0 = 0, z1 = h) =>
      face(part, [
        [x0, y0, z0],
        [x1, y1, z0],
        [x1, y1, z1],
        [x0, y0, z1],
      ]);
    out.push(
      face("lift top", [
        [l - 0.08, d, h],
        [r + 0.08, d, h],
        [r + 0.08, back, h],
        [l - 0.08, back, h],
      ]),
      upright("lift side", [r + 0.08, d], [r + 0.08, back]),
      upright("lift", [l - 0.08, d], [r + 0.08, d]),
      upright("lift cabin", [l, d], [r, d], 0, h - 0.14),
      // (the live office draws doors that open)
      upright("lift door", [l, d], [(l + r) / 2 - 0.01, d], 0, h - 0.14),
      upright("lift door", [(l + r) / 2 + 0.01, d], [r, d], 0, h - 0.14),
    );
  }
  return out;
}
