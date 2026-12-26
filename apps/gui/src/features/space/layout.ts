// Where everything stands. A thread is a zone on one floor without an end, and how far two zones are apart says how
// much they have to do with each other: the same files, or one waits for the other. What is in a zone is its map (plan.ts).
import { clamp } from "./camera";
import type { Link } from "./model";

/** Where the map of a thread lies, and how large. */
export interface Place {
  x: number;
  z: number;
  w: number;
  d: number;
  k: number;
}
/** Where each thread stood: it keeps its place, so that people find it again. */
export interface Memory {
  at: Map<number, [number, number]>;
  /** The waits already answered with a move. */
  waits?: Set<string>;
  air?: Air;
}
/** The room the threads need for their names, in units of the floor, and how deep they stand for the panel. */
export interface Air {
  gap: number;
  name: number;
  deep: number;
}

type Body = { id: number; w: number; /** With its name. */ room: number; d: number; p: [number, number] };
type Gap = [number, number];
/** How large the map of a thread is by itself. */
export interface Shape {
  id: number;
  w: number;
  d: number;
  /** It has steps. */
  work: boolean;
  /** Not a piece of work with an end, as Headquarters. */
  loose: boolean;
}

/** The maps at one scale, but none larger than its share; loose tasks never take more than a thread with work in it. */
export function sized(shapes: Shape[]): Map<number, Pick<Place, "w" | "d" | "k">> {
  const at = ({ w, d }: Shape, W = 330, D = 400) => {
    const k = Math.min(0.62, W / w, D / d);
    return { k, w: (w + 50) * k, d: (d + 50) * k };
  };
  const work = shapes.filter((s) => s.work && !s.loose).map((s) => at(s));
  const least = (k: "w" | "d") => Math.min(...work.map((o) => o[k]));
  return new Map(shapes.map((s) => [s.id, s.loose && work.length ? at(s, least("w") * 0.8, least("d") * 0.8) : at(s)]));
}
const between = ([x, z]: Gap) => Math.hypot(Math.max(0, x), Math.max(0, z));

export function arrange(
  shapes: Shape[],
  links: Link[],
  kept: Memory,
  size: { w: number; h: number },
): Map<number, Place> {
  const zones = sized(shapes);
  // room for the name of a thread in front of it, before the next one begins
  const { gap, name, deep: far } = kept.air ?? { gap: 330, name: 300, deep: 2.5 };
  const bodies = [...zones].map(([id, { w, d }]): Body => ({
    id,
    w,
    room: Math.max(w, name),
    d,
    p: kept.at.get(id) ?? [0, 0],
  }));
  const by = new Map(bodies.map((b) => [b.id, b]));

  const most = Math.max(5, ...links.map((l) => l.files));
  const tie = (a: Body, b: Body) => {
    const l = links.find((l) => (l.a === a.id && l.b === b.id) || (l.a === b.id && l.b === a.id));
    return l ? Math.max(l.waits === undefined ? 0 : 1, l.files / most) : 0;
  };
  const free = (a: Body, b: Body, x = a.p[0], z = a.p[1]): Gap => [
    Math.abs(x - b.p[0]) - (a.room + b.room) / 2 - 40,
    Math.abs(z - b.p[1]) - (a.d + b.d) / 2 - gap,
  ];

  // together they fill a shape like the panel's, never one long row
  const area = bodies.reduce((n, b) => n + (b.room + 40) * (b.d + gap), 0);
  // (the floor is seen at a slant: it looks about half as deep as it is)
  const deep = Math.sqrt((area * 1.25 * size.h * far) / size.w);
  const wide = (area * 1.25) / deep;
  // (so a way into the depth is a shorter one)
  const slant = clamp((0.9 * size.w) / size.h, 0.4, 0.9);
  const spread = (h: Body, on: Body[], x: number, z: number) => {
    let [x0, x1, z0, z1] = [x - h.room / 2, x + h.room / 2, z - h.d / 2, z + h.d / 2];
    for (const o of on) {
      x0 = Math.min(x0, o.p[0] - o.room / 2);
      x1 = Math.max(x1, o.p[0] + o.room / 2);
      z0 = Math.min(z0, o.p[1] - o.d / 2);
      z1 = Math.max(z1, o.p[1] + o.d / 2);
    }
    return (Math.max(0, x1 - x0 - wide) + Math.max(0, z1 - z0 - deep)) * 12;
  };
  /** Looks for the best place: near to what it has to do with, away from the rest. */
  const settle = (h: Body, on: Body[]) => {
    const ties = on.map((o) => tie(h, o));
    let best = Infinity;
    const reach = Math.max(1800, deep);
    for (let x = -1800; x <= 1800; x += 40)
      for (let z = -reach; z <= reach; z += 40) {
        let cost = Math.hypot(x, z * slant) * 0.04;
        for (let i = 0; i < on.length && cost < best; i++) {
          const [o, t] = [on[i], ties[i]];
          const f = free(h, o, x, z);
          if (f[0] < 0 && f[1] < 0) cost = Infinity;
          else
            cost +=
              t * between([f[0], f[1] + gap]) +
              (t < 0.12 ? Math.max(0, 170 - between(f)) * 0.8 : 0) +
              Math.hypot(x - o.p[0], (z - o.p[1]) * slant) * 0.05 * (1 + 4 * t);
        }
        if (cost < best) cost += spread(h, on, x, z);
        if (cost < best - 0.01) {
          best = cost;
          h.p = [x, z];
        }
      }
  };

  const on = bodies.filter((b) => kept.at.has(b.id));
  const rest = bodies.filter((b) => !kept.at.has(b.id));
  if (!on.length && rest.length) on.push(rest.shift()!);
  while (rest.length) {
    const pull = (h: Body) => Math.max(...on.map((o) => tie(h, o)));
    const next = rest.reduce((a, b) => (pull(b) > pull(a) + 0.001 ? b : a));
    rest.splice(rest.indexOf(next), 1);
    settle(next, on);
    on.push(next);
  }
  // one that starts to wait for another moves next to it, once
  const waits = new Set<string>();
  for (const l of links) {
    if (l.waits === undefined) continue;
    const a = by.get(l.waits)!;
    const b = by.get(l.a === l.waits ? l.b : l.a)!;
    const id = `${a.id}>${b.id}`;
    waits.add(id);
    if (!kept.waits?.has(id) && between(free(a, b)) > 60)
      settle(
        a,
        on.filter((o) => o !== a),
      );
  }
  kept.waits = waits;
  // if one grows, its neighbours give way
  for (let i = 0, any = true; any && i < 200; i++) {
    any = false;
    bodies.forEach((a, n) => {
      for (const b of bodies.slice(n + 1)) {
        const f = free(a, b);
        if (f[0] > -0.5 || f[1] > -0.5) continue;
        any = true;
        const k = f[0] > f[1] ? 0 : 1;
        const e = -f[k] * (b.p[k] < a.p[k] ? -1 : 1);
        a.p[k] -= n ? e / 2 : 0;
        b.p[k] += n ? e / 2 : e;
      }
    });
  }

  kept.at = new Map([...kept.at, ...bodies.map((b) => [b.id, b.p] as const)]);
  return new Map(bodies.map(({ id, p: [x, z] }) => [id, { x, z, ...zones.get(id)! }]));
}
