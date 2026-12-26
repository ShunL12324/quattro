// Lines over the picture: which task waits for which, and from further away which thread waits for which.
import { type Box, mix, smooth } from "./camera";
import type { Link } from "./model";
import { ease } from "./motion";
import { blockBox } from "./names";
import type { Now, Things, Thread } from "./things";

type Point = [number, number];

/** From the middle of a thread to its edge, in this direction. */
const reach = ({ w, d }: Thread, x: number, z: number) => {
  const [a, b] = [Math.abs(x) / (w / 2), Math.abs(z) / (d / 2)];
  return 1 / Math.max(a, b, 0.7 * (a + b));
};

/** Does a line go through one of these boxes, or come close to it? */
export const crosses = (points: Point[], boxes: Box[], by = 3) =>
  boxes.some(([x0, y0, x1, y1]) =>
    points.slice(1).some(([bx, by1], i) => {
      const [ax, ay] = points[i];
      let [from, to] = [0, 1];
      for (const [a, d, low, high] of [
        [ax, bx - ax, x0 - by, x1 + by],
        [ay, by1 - ay, y0, y1],
      ]) {
        if (!d) {
          if (a <= low || a >= high) return false;
          continue;
        }
        const [p, q] = [(low - a) / d, (high - a) / d];
        from = Math.max(from, Math.min(p, q));
        to = Math.min(to, Math.max(p, q));
      }
      return from < to;
    }),
  );

/** Which way each line goes (the first that is free), and how much of it is seen. */
export type Ways = Map<string, { way: number; alpha: number }>;

/** `whole`: 1 while all threads are in view, `alone`: 1 while one is looked at. */
export function drawArrows(
  pen: CanvasRenderingContext2D,
  n: Now,
  things: Things,
  links: Link[],
  /** The words and heads: a line goes past them, whole, or it is not drawn. */
  words: Box[],
  ways: Ways,
  whole: number,
  alone: number,
) {
  pen.lineCap = pen.lineJoin = "round";
  pen.lineWidth = 1.5;
  pen.strokeStyle = n.P.line;
  const draw = (points: Point[], alpha: number) => {
    const [from, end, before] = [points[0], points[points.length - 1], points[points.length - 2]];
    if (alpha < 0.03 || Math.hypot(end[0] - from[0], end[1] - from[1]) < 9) return;
    const turn = Math.atan2(end[1] - before[1], end[0] - before[0]);
    pen.globalAlpha = alpha;
    pen.beginPath();
    points.forEach((p, i) => (i ? pen.lineTo(...p) : pen.moveTo(...p)));
    for (const side of [-0.6, 0.6]) {
      pen.moveTo(...end);
      pen.lineTo(end[0] - 6 * Math.cos(turn + side), end[1] - 6 * Math.sin(turn + side));
    }
    pen.stroke();
  };

  const seen = new Set<string>();
  const past = (key: string, tries: Point[][], alpha: number, blocks: Box[] = []) => {
    seen.add(key);
    const way = ways.get(key) ?? { way: -1, alpha: 0 };
    ways.set(key, way);
    const free = tries.findIndex((points) => !crosses(points, words) && !crosses(points, blocks, 0));
    // (another way, or none at this moment: the old line is gone at once, the new one comes softly)
    if (free !== way.way) way.alpha = 0;
    way.way = free;
    if (free >= 0) draw(tries[free], ease(way, "alpha", alpha, 0.09));
  };

  for (const o of things.jobs.values()) {
    if (!o.live || o.old) continue;
    for (const id of o.job.after) {
      const b = things.jobs.get(id);
      if (!b?.live || b.old || b.h !== o.h) continue;
      const alpha = 0.75 * o.show * Math.min(o.dim, b.dim) * smooth(0.8, 1, o.h.open);
      if (alpha < 0.03) continue;
      const to = (x: number) => n.eye.at(b.x + x, b.top, b.z - b.d / 2 - 4);
      const right = [66, 72, 78, 84, 90].map((x) => [n.eye.at(o.x + x, 0, o.z), to(Math.min(50, x - 16))]);
      // (or down beside the words, and in from the side)
      const round = [78, 90, 105, 120, 135, 150, 165, 180, 195, 210].map((x) => [
        n.eye.at(o.x + 60, 0, o.z),
        n.eye.at(o.x + x, 0, o.z),
        n.eye.at(o.x + x, 0, b.z - 8),
        n.eye.at(b.x + (b.x > o.x ? -58 : 58), 0, b.z - 8),
      ]);
      const left = [-62, -70].map((x) => [n.eye.at(o.x + x, 0, o.z), to(-46)]);
      const blocks = [...things.jobs.values()]
        .filter((q) => q !== o && q !== b && q.h === o.h && q.live && !q.old)
        .map((q) => blockBox(q, n));
      past(`${o.id}>${b.id}`, [...right, ...round, ...left], alpha, blocks);
    }
  }
  for (const l of links) {
    if (l.waits === undefined) continue;
    const a = things.threads.get(l.waits);
    const b = things.threads.get(l.a === l.waits ? l.b : l.a);
    if (!a?.live || !b?.live) continue;
    const alpha = 0.9 * Math.min(a.a, b.a) * (1 - alone) * Math.max(whole, 1 - Math.max(a.open, b.open));
    if (alpha < 0.03) continue;
    const [dx, dz] = [b.x - a.x, b.z - a.z];
    const way = Math.hypot(dx, dz) || 1;
    const [ux, uz] = [dx / way, dz / way];
    const [r0, r1] = [reach(a, ux, uz) + 7, way - reach(b, ux, uz) - 7];
    // over the zones as a bow; beside the name when one lies behind the other
    const side = Math.abs(dz) > Math.abs(dx) * 1.3 ? Math.min(a.w, b.w) / 2 - 2 : 0;
    const bow = (bend: number, side: number) =>
      Array.from({ length: 25 }, (_, i): Point => {
        const r = mix(r0, r1, i / 24);
        const up = Math.sin((Math.PI * i) / 24) * Math.min(130, (r1 - r0) * 0.32) * bend;
        const [x, z] = [a.x + ux * r, a.z + uz * r];
        return side ? n.eye.at(x + side + up * 1.6 * Math.sign(side), 4, z) : n.eye.at(x, 4 + up, z);
      });
    const tries = side
      ? [
          bow(1, side),
          bow(1, -side),
          bow(1.7, side),
          bow(1.7, -side),
          bow(0.3, side),
          bow(0.3, -side),
          bow(2.6, side),
          bow(2.6, -side),
        ]
      : [bow(1, 0), bow(1.8, 0), bow(0.1, 0), bow(2.6, 0)];
    past(`${a.id}>>${b.id}`, tries, alpha);
  }
  for (const key of ways.keys()) if (!seen.has(key)) ways.delete(key);
}
