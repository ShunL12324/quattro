// How somebody gets from one place to another: round the groups, never through them.
import { type Spot } from "./plan";

/** What is in the way: a middle and half its size. */
export interface Block {
  x: number;
  y: number;
  hx: number;
  hy: number;
}

/** Whether the line from a to b goes through it. */
function hits(a: Spot, b: Spot, { x, y, hx, hy }: Block) {
  let [from, to] = [0, 1];
  for (const [p, d, half] of [
    [a[0] - x, b[0] - a[0], hx],
    [a[1] - y, b[1] - a[1], hy],
  ]) {
    if (Math.abs(d) < 1e-9) {
      if (Math.abs(p) >= half) return false;
      continue;
    }
    const [s, t] = [(-half - p) / d, (half - p) / d];
    from = Math.max(from, Math.min(s, t));
    to = Math.min(to, Math.max(s, t));
  }
  return from < to;
}

/** The shortest way between two places outside the blocks, by their corners. */
export function round(from: Spot, to: Spot, blocks: Block[]): Spot[] {
  const clear = (a: Spot, b: Spot) => !blocks.some((o) => hits(a, b, o));
  if (clear(from, to)) return [from, to];
  const AIR = 0.24;
  const points: Spot[] = [
    from,
    to,
    ...blocks.flatMap((o) =>
      [-1, 1].flatMap((i) => [-1, 1].map((j): Spot => [o.x + i * (o.hx + AIR), o.y + j * (o.hy + AIR)])),
    ),
  ];
  const far = points.map(() => Infinity);
  const before = points.map(() => 0);
  const open = new Set(points.keys());
  far[0] = 0;
  while (open.size) {
    let i = -1;
    for (const k of open) if (i < 0 || far[k] < far[i]) i = k;
    open.delete(i);
    if (i === 1 || far[i] === Infinity) break;
    for (const k of open) {
      const d = far[i] + Math.hypot(points[k][0] - points[i][0], points[k][1] - points[i][1]);
      if (d < far[k] && clear(points[i], points[k])) [far[k], before[k]] = [d, i];
    }
  }
  if (far[1] === Infinity) return [from, to];
  const way: Spot[] = [];
  for (let i = 1; i; i = before[i]) way.unshift(points[i]);
  return [from, ...way];
}

/** The same way without its corners. */
export function smooth(points: Spot[]): Spot[] {
  return points.flatMap((b, i): Spot[] => {
    const [a, c] = [points[i - 1], points[i + 1]];
    if (!a || !c) return [b];
    const cut = (o: Spot, k: number): Spot => {
      const l = Math.hypot(o[0] - b[0], o[1] - b[1]) || 1;
      const f = Math.min(0.5, k / l);
      return [b[0] + (o[0] - b[0]) * f, b[1] + (o[1] - b[1]) * f];
    };
    const [p, q] = [cut(a, 0.24), cut(c, 0.24)];
    const mid: Spot = [(p[0] + q[0]) / 4 + b[0] / 2, (p[1] + q[1]) / 4 + b[1] / 2];
    return [p, mid, q];
  });
}
