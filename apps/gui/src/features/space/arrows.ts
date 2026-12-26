// Lines over the picture: which task waits for which, and from further away which thread waits for which.
import { mix, smooth } from "./camera";
import type { Link } from "./model";
import type { Now, Things, Thread } from "./things";

type Point = [number, number];

/** From the middle of a thread to its edge, in this direction. */
const reach = ({ w, d }: Thread, x: number, z: number) => {
  const [a, b] = [Math.abs(x) / (w / 2), Math.abs(z) / (d / 2)];
  return 1 / Math.max(a, b, 0.7 * (a + b));
};

/** `whole`: 1 while all threads are in view, `alone`: 1 while one is looked at. */
export function drawArrows(
  pen: CanvasRenderingContext2D,
  n: Now,
  things: Things,
  links: Link[],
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

  for (const o of things.jobs.values()) {
    if (!o.live || o.old) continue;
    for (const id of o.job.after) {
      const b = things.jobs.get(id);
      if (!b?.live || b.old || b.h !== o.h) continue;
      const alpha = 0.75 * o.show * Math.min(o.dim, b.dim) * smooth(0.8, 1, o.h.open);
      if (alpha < 0.03) continue;
      const line = [n.eye.at(o.x + 50, 0, o.z + o.d / 2 + 4), n.eye.at(b.x + 50, b.top, b.z - b.d / 2 - 4)];
      draw(line, alpha);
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
    const points = Array.from({ length: 25 }, (_, i): Point => {
      const r = mix(r0, r1, i / 24);
      const up = Math.sin((Math.PI * i) / 24) * Math.min(130, (r1 - r0) * 0.32);
      const [x, z] = [a.x + ux * r, a.z + uz * r];
      return side ? n.eye.at(x + side + up * 1.6, 4, z) : n.eye.at(x, 4 + up, z);
    });
    draw(points, alpha);
  }
}
