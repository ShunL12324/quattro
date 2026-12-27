// Hoods as if modelled in clay: a few round shapes that melt into one another, turned into one surface. A shape is a
// function that says how far a point is from it; the point 0,0,0 is the middle of the head, z is to the front.
import { BufferAttribute, BufferGeometry } from "three";

export type Spot = readonly [x: number, y: number, z: number];
export type Clay = (x: number, y: number, z: number) => number;

/** The half sizes of a head. */
const HEAD = [0.335, 0.3, 0.3] as const;

const egg =
  ([cx, cy, cz]: Spot, [rx, ry, rz]: Spot): Clay =>
  (x, y, z) => {
    const [a, b, c] = [(x - cx) / rx, (y - cy) / ry, (z - cz) / rz];
    const k = Math.sqrt(a * a + b * b + c * c);
    const g = Math.sqrt((a / rx) ** 2 + (b / ry) ** 2 + (c / rz) ** 2);
    return g < 1e-6 ? -Math.min(rx, ry, rz) : (k * (k - 1)) / g;
  };
/** From a to b, thicker or thinner on the way. */
const lock =
  ([ax, ay, az]: Spot, [bx, by, bz]: Spot, ra: number, rb = ra): Clay =>
  (x, y, z) => {
    const [dx, dy, dz] = [bx - ax, by - ay, bz - az];
    const t = ((x - ax) * dx + (y - ay) * dy + (z - az) * dz) / (dx * dx + dy * dy + dz * dz);
    const k = Math.min(1, Math.max(0, t));
    return Math.hypot(x - ax - dx * k, y - ay - dy * k, z - az - dz * k) - ra - (rb - ra) * k;
  };
const melt = (a: number, b: number, k: number) => {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
};
/** All of them in one, melted together over a width of k. */
const join =
  (k: number, ...all: Clay[]): Clay =>
  (x, y, z) => {
    let d = 9;
    for (const f of all) d = melt(d, f(x, y, z), k);
    return d;
  };
const cut =
  (from: Clay, away: Clay, k = 0.03): Clay =>
  (x, y, z) =>
    -melt(-from(x, y, z), away(x, y, z), k);
/** The same on both sides. */
const both =
  (f: Clay): Clay =>
  (x, y, z) =>
    f(Math.abs(x), y, z);

const CELL = 0.027;
const LOW = [-0.62, -0.5, -0.5] as const;
const N = [46, 45, 38] as const;
const [NX, NY, NZ] = N.map((n) => n + 1);
const BLOCK = 5;
const at = (i: number, j: number, k: number) => i + NX * (j + NY * k);

function sampleBlock(f: Clay, d: Float32Array, [i, j, k]: Spot, reach: number) {
  const h = BLOCK / 2;
  const mid = f(LOW[0] + (i + h) * CELL, LOW[1] + (j + h) * CELL, LOW[2] + (k + h) * CELL);
  const near = Math.abs(mid) < reach;
  const cEnd = Math.min(NZ, k + BLOCK);
  const bEnd = Math.min(NY, j + BLOCK);
  const aEnd = Math.min(NX, i + BLOCK);
  for (let c = k; c < cEnd; c++)
    for (let b = j; b < bEnd; b++)
      for (let a = i; a < aEnd; a++)
        d[at(a, b, c)] = near ? f(LOW[0] + a * CELL, LOW[1] + b * CELL, LOW[2] + c * CELL) : mid;
}

function sampleField(f: Clay): Float32Array {
  const d = new Float32Array(NX * NY * NZ).fill(1);
  // (most of the room is far from it: a block is only looked at closely when the surface can be in it)
  const reach = CELL * BLOCK * 1.6;
  for (let k = 0; k < NZ; k += BLOCK)
    for (let j = 0; j < NY; j += BLOCK) for (let i = 0; i < NX; i += BLOCK) sampleBlock(f, d, [i, j, k], reach);
  return d;
}

function cellVertex(d: Float32Array, v: Float32Array, [i, j, k]: Spot): Spot | null {
  let inside = 0;
  for (let c = 0; c < 8; c++) {
    v[c] = d[at(i + (c & 1), j + ((c >> 1) & 1), k + (c >> 2))];
    if (v[c] < 0) inside++;
  }
  if (!inside || inside === 8) return null;
  let [x, y, z, n] = [0, 0, 0, 0];
  for (let c = 0; c < 8; c++)
    for (const bit of [1, 2, 4]) {
      const e = c | bit;
      if (e === c || v[c] < 0 === v[e] < 0) continue;
      const t = v[c] / (v[c] - v[e]);
      x += (c & 1) + (bit === 1 ? t : 0);
      y += ((c >> 1) & 1) + (bit === 2 ? t : 0);
      z += (c >> 2) + (bit === 4 ? t : 0);
      n++;
    }
  return [LOW[0] + (i + x / n) * CELL, LOW[1] + (j + y / n) * CELL, LOW[2] + (k + z / n) * CELL];
}

function sampleVertices(d: Float32Array): { points: number[]; own: Int32Array } {
  // one point in every cell the surface goes through, in the middle of where it cuts the edges
  const points: number[] = [];
  const own = new Int32Array(NX * NY * NZ).fill(-1);
  const v = new Float32Array(8);
  for (let k = 0; k < NZ - 1; k++)
    for (let j = 0; j < NY - 1; j++)
      for (let i = 0; i < NX - 1; i++) {
        const pt = cellVertex(d, v, [i, j, k]);
        if (!pt) continue;
        own[at(i, j, k)] = points.length / 3;
        points.push(pt[0], pt[1], pt[2]);
      }
  return { points, own };
}

function emitFaces(d: Float32Array, own: Int32Array): number[] {
  const index: number[] = [];
  const face = (a: number, b: number, c: number, e: number, out: boolean) => {
    if (a < 0 || b < 0 || c < 0 || e < 0) return;
    if (out) index.push(a, b, c, a, c, e);
    else index.push(a, c, b, a, e, c);
  };
  for (let k = 1; k < NZ - 1; k++)
    for (let j = 1; j < NY - 1; j++)
      for (let i = 1; i < NX - 1; i++) {
        const here = d[at(i, j, k)] < 0;
        if (here !== d[at(i + 1, j, k)] < 0)
          face(own[at(i, j - 1, k - 1)], own[at(i, j, k - 1)], own[at(i, j, k)], own[at(i, j - 1, k)], here);
        if (here !== d[at(i, j + 1, k)] < 0)
          face(own[at(i - 1, j, k - 1)], own[at(i - 1, j, k)], own[at(i, j, k)], own[at(i, j, k - 1)], here);
        if (here !== d[at(i, j, k + 1)] < 0)
          face(own[at(i - 1, j - 1, k)], own[at(i, j - 1, k)], own[at(i, j, k)], own[at(i - 1, j, k)], here);
      }
  return index;
}

function computeNormals(f: Clay, points: number[]): Float32Array {
  const normal = new Float32Array(points.length);
  const e = 0.006;
  for (let p = 0; p < points.length; p += 3) {
    const [x, y, z] = [points[p], points[p + 1], points[p + 2]];
    const g = [f(x + e, y, z) - f(x - e, y, z), f(x, y + e, z) - f(x, y - e, z), f(x, y, z + e) - f(x, y, z - e)];
    const l = Math.hypot(...g) || 1;
    for (let c = 0; c < 3; c++) normal[p + c] = g[c] / l;
  }
  return normal;
}

/** The surface of a shape. */
export function surface(f: Clay): BufferGeometry {
  const d = sampleField(f);
  const { points, own } = sampleVertices(d);
  const index = emitFaces(d, own);
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(new Float32Array(points), 3));
  g.setAttribute("normal", new BufferAttribute(computeNormals(f, points), 3));
  return g.setIndex(index);
}

/** The opening for the face, and the dark glass in it. */
export const MASK = { y: -0.02, r: [0.25, 0.172, 0.12], z: 0.2 } as const;
const opening = egg([0, MASK.y, 0.32], [0.252, 0.174, 0.2]);
const hood = (more: Clay | null, k = 0.05): Clay => {
  // (a little wider below, like cheeks)
  const head = join(0.12, egg([0, 0.01, 0], HEAD), egg([0, -0.07, 0.01], [0.335, 0.225, 0.285]));
  return cut(more ? join(k, head, more) : head, opening, 0.035);
};
const pair = (x: number, y: number, z: number, r: Spot) => both(egg([x, y, z], r));

/** Everything under a height, to cut a hat off flat. */
const under =
  (y0: number): Clay =>
  (_x, y) =>
    y - y0;
/** A soft bump of wool or a petal. */
const puff = (x: number, y: number, z: number, r: number) => egg([x, y, z], [r, r * 0.95, r]);

/** The hood of whoever has nothing modelled onto it. */
export const bare = () => hood(null);
/** What each figure wears on the head: a hood of its own shape, and what is of a second colour. */
export const HOODS: Record<string, { hood?: () => Clay; second?: () => Clay }> = {
  // a tip that curls over
  lin: {
    hood: () =>
      hood(
        join(
          0.03,
          lock([0, 0.2, -0.02], [-0.02, 0.4, -0.05], 0.17, 0.075),
          lock([-0.02, 0.4, -0.05], [0.06, 0.52, -0.05], 0.075, 0.05),
          lock([0.06, 0.52, -0.05], [0.17, 0.52, -0.05], 0.05, 0.042),
          lock([0.17, 0.52, -0.05], [0.2, 0.44, -0.05], 0.042, 0.036),
        ),
        0.12,
      ),
  },
  // a beret, worn to one side
  dawei: {
    second: () =>
      join(
        0.05,
        egg([0.03, 0.27, -0.02], [0.33, 0.115, 0.3]),
        egg([0.14, 0.235, 0], [0.25, 0.1, 0.27]),
        lock([0, 0.36, -0.02], [-0.01, 0.43, -0.02], 0.03, 0.034),
      ),
  },
  // a round knot on top
  xiaoyu: { hood: () => hood(egg([0, 0.4, -0.02], [0.145, 0.135, 0.14]), 0.03) },
  // two leaves on a stem
  hao: {
    second: () =>
      join(
        0.03,
        lock([0, 0.27, -0.02], [0, 0.4, -0.02], 0.032, 0.028),
        lock([0.02, 0.4, -0.02], [0.13, 0.47, -0.02], 0.035, 0.08),
        lock([0.13, 0.47, -0.02], [0.25, 0.5, -0.02], 0.08, 0.02),
        lock([-0.02, 0.4, -0.02], [-0.11, 0.45, -0.02], 0.035, 0.066),
        lock([-0.11, 0.45, -0.02], [-0.21, 0.46, -0.02], 0.066, 0.018),
      ),
  },
  // a bucket hat
  chen: {
    second: () => {
      const crown = cut(egg([0, 0.2, -0.02], [0.315, 0.25, 0.305]), under(0.13), 0.03);
      const brim: Clay = (x, y, z) => {
        const [r, h] = [Math.hypot(x, z + 0.02) - 0.3, y - 0.2];
        const t = Math.min(1, Math.max(0, (r * 0.105 - h * 0.095) / 0.02005));
        return Math.hypot(r - t * 0.105, h + t * 0.095) - 0.036;
      };
      const hat = join(0.03, crown, brim);
      // (higher in front, or the face is in its shadow)
      return (x, y, z) => hat(x, y - 0.24 * z - 0.02, z);
    },
  },
  // two long ears that hang down
  yan: {
    hood: () =>
      hood(
        both(
          join(
            0.05,
            lock([0.12, 0.25, -0.03], [0.3, 0.33, -0.02], 0.065, 0.08),
            lock([0.3, 0.33, -0.02], [0.44, 0.17, 0], 0.08, 0.092),
            lock([0.44, 0.17, 0], [0.47, -0.16, 0.02], 0.092, 0.1),
          ),
        ),
        0.03,
      ),
  },
  // two round ears
  mei: { hood: () => hood(pair(0.25, 0.27, -0.03, [0.135, 0.135, 0.085]), 0.04) },
  // two pointed ears
  jun: { hood: () => hood(both(lock([0.18, 0.2, -0.02], [0.27, 0.42, -0.03], 0.13, 0.035)), 0.04) },
  // a knitted hat with a bobble
  tao: {
    second: () =>
      join(
        0.02,
        cut(egg([0, 0.09, -0.015], [0.322, 0.31, 0.3]), egg([0, -1.83, 0], [2, 2, 2]), 0.02),
        ...Array.from({ length: 22 }, (_, i): Clay => {
          const a = (i / 22) * Math.PI * 2;
          const [x, z] = [Math.cos(a) * 0.303, Math.sin(a) * 0.282 - 0.015];
          return lock([x, 0.145, z], [x * 0.97, 0.21, z * 0.97], 0.042, 0.042);
        }),
      ),
  },
  // a bun at each side
  rui: { hood: () => hood(pair(0.31, 0.24, -0.03, [0.14, 0.135, 0.135]), 0.025) },
  // two short horns
  bo: { second: () => both(lock([0.17, 0.2, -0.01], [0.3, 0.4, -0.01], 0.088, 0.05)) },
  // wool all over
  fang: {
    second: () => {
      const wool: Clay[] = [];
      for (let i = 0; i < 26; i++) {
        const y = 1 - (i / 26) * 1.15;
        const r = Math.sqrt(1 - y * y);
        const a = i * 2.39996;
        const [x, z] = [Math.cos(a) * r, Math.sin(a) * r];
        if (z > 0.45 && y < 0.42) continue;
        wool.push(egg([x * 0.31, y * 0.27 + 0.05, z * 0.28 - 0.01], [0.105, 0.1, 0.1]));
      }
      return join(0.02, ...wool);
    },
  },

  // ---- looks of the space alone (looks.ts)
  // a big soft bow
  bow: {
    second: () =>
      join(
        0.025,
        egg([0, 0.345, 0.06], [0.062, 0.07, 0.065]),
        both(
          join(
            0.05,
            lock([0.05, 0.345, 0.05], [0.19, 0.42, 0.04], 0.04, 0.088),
            lock([0.05, 0.345, 0.05], [0.2, 0.33, 0.04], 0.04, 0.08),
          ),
        ),
      ),
  },
  // a large flower at one side
  flower: {
    second: () => {
      const [u, w] = [
        [0.86, 0.5, 0.05],
        [-0.31, 0.6, -0.74],
      ];
      const petals = Array.from({ length: 5 }, (_, i): Clay => {
        const a = (i / 5) * Math.PI * 2 + 0.3;
        const [x, y, z] = [0, 1, 2].map((c) => 0.105 * (Math.cos(a) * u[c] + Math.sin(a) * w[c]));
        return puff(x - 0.15, y + 0.3, z + 0.14, 0.081);
      });
      return join(0.015, ...petals, puff(-0.15, 0.3, 0.15, 0.07));
    },
  },
  headphones: {
    second: () =>
      join(
        0.03,
        (x, y, z) => Math.max(Math.hypot(Math.hypot(x, y) - 0.35, z + 0.02) - 0.04, -y),
        both(egg([0.365, -0.01, -0.01], [0.085, 0.135, 0.135])),
      ),
  },
  // a cap, its visor turned a little to one side
  cap: {
    second: () =>
      join(
        0.02,
        cut(egg([0, 0.09, -0.015], [0.372, 0.33, 0.34]), under(0.165), 0.04),
        (x, y, z) => egg([0.05, 0.2, 0.27], [0.24, 0.05, 0.22])(x, y + 0.12 * (z - 0.27), z),
        egg([0, 0.425, -0.015], [0.045, 0.035, 0.045]),
      ),
  },
  // two tall ears, one with a fold (not the one beside the "!")
  rabbit: {
    hood: () =>
      hood(
        join(
          0.02,
          lock([0.12, 0.22, -0.02], [0.15, 0.4, -0.03], 0.07, 0.088),
          lock([0.15, 0.4, -0.03], [0.17, 0.55, -0.03], 0.088, 0.055),
          lock([-0.12, 0.22, -0.02], [-0.16, 0.42, -0.03], 0.07, 0.085),
          lock([-0.16, 0.42, -0.03], [-0.25, 0.49, 0], 0.085, 0.075),
          lock([-0.25, 0.49, 0], [-0.36, 0.37, 0.05], 0.075, 0.055),
        ),
        0.03,
      ),
  },
  // two feelers with a ball each
  feelers: {
    second: () =>
      both(
        join(
          0.02,
          lock([0.09, 0.25, 0], [0.13, 0.4, 0.01], 0.032, 0.028),
          lock([0.13, 0.4, 0.01], [0.2, 0.5, 0.02], 0.028, 0.028),
          puff(0.23, 0.54, 0.02, 0.08),
        ),
      ),
  },
  // a wreath of leaves
  wreath: {
    second: () =>
      join(
        0.012,
        ...Array.from({ length: 13 }, (_, i): Clay => {
          const a = (i / 13) * Math.PI * 2 + 0.2;
          const [x, z] = [Math.sin(a), Math.cos(a)];
          const up = i % 2 ? 0.34 : 0.27;
          return join(
            0.03,
            lock([x * 0.27, 0.19, z * 0.24], [x * 0.33, (0.19 + up) / 2 + 0.01, z * 0.29], 0.036, 0.058),
            lock([x * 0.33, (0.19 + up) / 2 + 0.01, z * 0.29], [x * 0.37, up + 0.03, z * 0.33], 0.058, 0.018),
          );
        }),
      ),
  },
  // goggles pushed up
  goggles: {
    second: () => {
      const near = egg([0, 0.01, 0], HEAD);
      const strap: Clay = (x, y, z) => Math.hypot(near(x, y, z), 0.75 * (y - 0.19 - 0.12 * z)) - 0.045;
      return join(0.02, strap, pair(0.112, 0.235, 0.205, [0.115, 0.1, 0.085]));
    },
  },
  // some hair, and glasses
  glasses: {
    second: () =>
      join(
        0.03,
        lock([0, 0.28, 0.02], [-0.03, 0.4, 0.02], 0.06, 0.05),
        lock([-0.03, 0.4, 0.02], [0.05, 0.49, 0.02], 0.05, 0.02),
        lock([0.03, 0.28, 0.02], [0.12, 0.36, 0.02], 0.055, 0.045),
        lock([0.12, 0.36, 0.02], [0.21, 0.4, 0.02], 0.045, 0.018),
        lock([-0.04, 0.28, 0.02], [-0.14, 0.36, 0.02], 0.055, 0.045),
        lock([-0.14, 0.36, 0.02], [-0.2, 0.43, 0.02], 0.045, 0.018),
      ),
  },
  // a cook's hat
  cook: {
    second: () => {
      const top = Array.from({ length: 7 }, (_, i): Clay => {
        const a = (i / 7) * Math.PI * 2 + 0.2;
        return puff(Math.cos(a) * 0.185, 0.43, Math.sin(a) * 0.17 - 0.03, 0.12);
      });
      const band: Clay = (x, y, z) => Math.max(Math.hypot(x, z + 0.03) - 0.24, Math.abs(y - 0.28) - 0.11);
      return join(0.025, band, egg([0, 0.46, -0.03], [0.2, 0.12, 0.19]), ...top);
    },
  },
  // the cap of a mushroom
  mushroom: {
    second: () => cut(egg([0, 0.12, -0.02], [0.47, 0.37, 0.43]), under(0.17), 0.08),
  },
  axolotl: {},
};
