// Hoods as if modelled in clay: a few round shapes that melt into one another, turned into one surface. A shape is a
// function that says how far a point is from it; the point 0,0,0 is the middle of the head, z is to the front.
import { BufferAttribute, BufferGeometry } from "three";

export type Spot = readonly [x: number, y: number, z: number];
export type Clay = (x: number, y: number, z: number) => number;

/** The half sizes of a head. */
export const HEAD = [0.335, 0.3, 0.3] as const;

export const egg =
  ([cx, cy, cz]: Spot, [rx, ry, rz]: Spot): Clay =>
  (x, y, z) => {
    const [a, b, c] = [(x - cx) / rx, (y - cy) / ry, (z - cz) / rz];
    const k = Math.sqrt(a * a + b * b + c * c);
    const g = Math.sqrt((a / rx) ** 2 + (b / ry) ** 2 + (c / rz) ** 2);
    return g < 1e-6 ? -Math.min(rx, ry, rz) : (k * (k - 1)) / g;
  };
/** From a to b, thicker or thinner on the way. */
export const lock =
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
export const join =
  (k: number, ...all: Clay[]): Clay =>
  (x, y, z) => {
    let d = 9;
    for (const f of all) d = melt(d, f(x, y, z), k);
    return d;
  };
export const cut =
  (from: Clay, away: Clay, k = 0.03): Clay =>
  (x, y, z) =>
    -melt(-from(x, y, z), away(x, y, z), k);
/** The same on both sides. */
export const both =
  (f: Clay): Clay =>
  (x, y, z) =>
    f(Math.abs(x), y, z);

const CELL = 0.027;
const LOW = [-0.62, -0.5, -0.5] as const;
const N = [46, 45, 38] as const;
const BLOCK = 5;

/** The surface of a shape. */
export function surface(f: Clay): BufferGeometry {
  const [nx, ny, nz] = N.map((n) => n + 1);
  const at = (i: number, j: number, k: number) => i + nx * (j + ny * k);
  const d = new Float32Array(nx * ny * nz).fill(1);
  // (most of the room is far from it: a block is only looked at closely when the surface can be in it)
  const reach = CELL * BLOCK * 1.6;
  for (let k = 0; k < nz; k += BLOCK)
    for (let j = 0; j < ny; j += BLOCK)
      for (let i = 0; i < nx; i += BLOCK) {
        const h = BLOCK / 2;
        const mid = f(LOW[0] + (i + h) * CELL, LOW[1] + (j + h) * CELL, LOW[2] + (k + h) * CELL);
        const near = Math.abs(mid) < reach;
        for (let c = k; c < Math.min(nz, k + BLOCK); c++)
          for (let b = j; b < Math.min(ny, j + BLOCK); b++)
            for (let a = i; a < Math.min(nx, i + BLOCK); a++)
              d[at(a, b, c)] = near ? f(LOW[0] + a * CELL, LOW[1] + b * CELL, LOW[2] + c * CELL) : mid;
      }

  // one point in every cell the surface goes through, in the middle of where it cuts the edges
  const points: number[] = [];
  const own = new Int32Array(nx * ny * nz).fill(-1);
  const v = new Float32Array(8);
  for (let k = 0; k < nz - 1; k++)
    for (let j = 0; j < ny - 1; j++)
      for (let i = 0; i < nx - 1; i++) {
        let inside = 0;
        for (let c = 0; c < 8; c++) {
          v[c] = d[at(i + (c & 1), j + ((c >> 1) & 1), k + (c >> 2))];
          if (v[c] < 0) inside++;
        }
        if (!inside || inside === 8) continue;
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
        own[at(i, j, k)] = points.length / 3;
        points.push(LOW[0] + (i + x / n) * CELL, LOW[1] + (j + y / n) * CELL, LOW[2] + (k + z / n) * CELL);
      }

  const index: number[] = [];
  const face = (a: number, b: number, c: number, e: number, out: boolean) => {
    if (a < 0 || b < 0 || c < 0 || e < 0) return;
    if (out) index.push(a, b, c, a, c, e);
    else index.push(a, c, b, a, e, c);
  };
  for (let k = 1; k < nz - 1; k++)
    for (let j = 1; j < ny - 1; j++)
      for (let i = 1; i < nx - 1; i++) {
        const here = d[at(i, j, k)] < 0;
        if (here !== d[at(i + 1, j, k)] < 0)
          face(own[at(i, j - 1, k - 1)], own[at(i, j, k - 1)], own[at(i, j, k)], own[at(i, j - 1, k)], here);
        if (here !== d[at(i, j + 1, k)] < 0)
          face(own[at(i - 1, j, k - 1)], own[at(i - 1, j, k)], own[at(i, j, k)], own[at(i, j, k - 1)], here);
        if (here !== d[at(i, j, k + 1)] < 0)
          face(own[at(i - 1, j - 1, k)], own[at(i, j - 1, k)], own[at(i, j, k)], own[at(i - 1, j, k)], here);
      }

  const position = new Float32Array(points);
  const normal = new Float32Array(points.length);
  const e = 0.006;
  for (let p = 0; p < points.length; p += 3) {
    const [x, y, z] = [points[p], points[p + 1], points[p + 2]];
    const g = [f(x + e, y, z) - f(x - e, y, z), f(x, y + e, z) - f(x, y - e, z), f(x, y, z + e) - f(x, y, z - e)];
    const l = Math.hypot(...g) || 1;
    for (let c = 0; c < 3; c++) normal[p + c] = g[c] / l;
  }
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(position, 3));
  g.setAttribute("normal", new BufferAttribute(normal, 3));
  return g.setIndex(index);
}

/** The opening for the face, and the dark glass in it. */
export const MASK = { y: -0.045, r: [0.25, 0.172, 0.12], z: 0.2 } as const;
const opening = egg([0, MASK.y, 0.32], [0.252, 0.174, 0.2]);
const hood = (more: Clay | null, k = 0.05): Clay => {
  // (a little wider below, like cheeks)
  const head = join(0.12, egg([0, 0.01, 0], HEAD), egg([0, -0.07, 0.01], [0.335, 0.225, 0.285]));
  return cut(more ? join(k, head, more) : head, opening, 0.035);
};
const pair = (x: number, y: number, z: number, r: Spot) => both(egg([x, y, z], r));

/** What each figure wears on the head: the hood, and what is of a second colour. */
export const HOODS: Record<string, { hood: () => Clay; second?: () => Clay }> = {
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
    hood: () => hood(null),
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
    hood: () => hood(null),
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
  // a hat with a wide brim
  chen: {
    hood: () => hood(null),
    second: () => join(0.06, egg([0, 0.17, -0.02], [0.5, 0.058, 0.46]), egg([0, 0.24, -0.03], [0.27, 0.2, 0.26])),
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
    hood: () => hood(null),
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
  bo: { hood: () => hood(null), second: () => both(lock([0.17, 0.2, -0.01], [0.3, 0.4, -0.01], 0.088, 0.05)) },
  // wool all over
  fang: {
    hood: () => hood(null),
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
};
