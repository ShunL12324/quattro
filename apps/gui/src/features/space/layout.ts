// Where everything stands. A thread is a zone on one floor without an end, and how far two zones are apart says how
// much they have to do with each other: the same files, or one waits for the other. In a zone the task that can be done
// now stands in front, what waits for it behind it; what is finished lies along the far edge.
import { clamp } from "./camera";
import { type Link, type Zone } from "./model";

export const COL = 150;
export const ROW = 285;
export const BLOCK = { w: 106, d: 60 };

export interface Spot {
  x: number;
  z: number;
}
export interface Place extends Spot {
  w: number;
  d: number;
  /** By the slot's key. */
  slots: Map<string, Spot>;
  lead?: Spot;
  /** As many of the finished tasks as fit. */
  done: Spot[];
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
const DONE = { pitch: 19, d: 15 };
const between = ([x, z]: Gap) => Math.hypot(Math.max(0, x), Math.max(0, z));

export function arrange(
  zones: Zone[],
  links: Link[],
  kept: Memory,
  size: { w: number; h: number },
): Map<number, Place> {
  const slim = size.w < 480;
  const flat = size.w > size.h * 1.2 ? 5 : size.w > size.h * 0.85 ? 4 : 0;
  const rows = new Map(zones.map((z) => [z.id, shapeOf(z, slim, flat)]));
  // room for the name of a thread in front of it, before the next one begins
  const { gap, name, deep: far } = kept.air ?? { gap: 330, name: 300, deep: 2.5 };
  const bodies = zones.map((z): Body => {
    const { cols, list } = rows.get(z.id)!;
    const w = Math.max(cols, 1.35) * COL + 40;
    // (one nobody works in is small)
    const deep = z.slots.length ? list.length * ROW + 34 + (z.lead ? 40 : 0) : z.lead ? ROW : 150;
    return {
      id: z.id,
      w,
      room: Math.max(w, name),
      d: deep + (z.done.length ? 34 : 0),
      p: kept.at.get(z.id) ?? [0, 0],
    };
  });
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
  return new Map(
    zones.map((zone) => {
      const { w, d, p } = by.get(zone.id)!;
      const [x, z] = p;
      const { cols, list } = rows.get(zone.id)!;
      const slots = new Map<string, Spot>();
      list.forEach((row, j) => {
        for (const s of row) slots.set(s.key, { x: x + (s.col - (cols - 1) / 2) * COL, z: z + d / 2 - 84 - j * ROW });
      });
      const fit = Math.floor((w - 90) / DONE.pitch);
      const done = zone.done
        .slice(0, fit)
        .map((_, i) => ({ x: x - w / 2 + 40 + i * DONE.pitch, z: z - d / 2 + DONE.d }));
      const lead = zone.lead && { x: x + w / 2 - 50, z: z - d / 2 + 74 };
      return [zone.id, { x, z, w, d, slots, done, ...(lead && { lead }) }] as const;
    }),
  );
}

/** In a slim panel two beside each other, as long as that does not become a long lane; in a low one they stand wide. */
function shapeOf(zone: Zone, slim: boolean, flat: number) {
  const n = zone.slots.length;
  if (flat && n > 2) return rowsOf(zone, Math.min(flat, n));
  const two = rowsOf(zone, Math.min(2, Math.max(1, n)));
  return n <= 4 || (slim && two.list.length <= 4) ? two : rowsOf(zone, 3);
}

/** The slots of a thread in rows, the front one first: a task stands behind the one it waits for. */
function rowsOf(zone: Zone, cols: number) {
  const all = zone.slots.map((s) => ({ key: s.key, id: s.job?.id, after: s.job?.after ?? [], rank: 0, col: 0 }));
  type One = (typeof all)[number];
  const before = (s: One) => all.filter((o) => o.id !== undefined && s.after.includes(o.id));
  const rank = (s: One, depth = 0): number =>
    depth > 5 ? 0 : Math.max(0, ...before(s).map((o) => 1 + rank(o, depth + 1)));
  for (const s of all) s.rank = rank(s);
  const awaited = (s: One) => +all.some((o) => s.id !== undefined && o.after.includes(s.id));
  const list: One[][] = [];
  const col = (s: One) => before(s)[0]?.col ?? 0;
  for (let r = 0; r <= Math.max(0, ...all.map((s) => s.rank)); r++) {
    const line = all.filter((s) => s.rank === r).sort((a, b) => col(a) - col(b) || awaited(a) - awaited(b));
    for (let i = 0; i < line.length; i += cols) {
      const row = line.slice(i, i + cols);
      const free = new Set(Array.from({ length: cols }, (_, n) => n));
      for (const s of row) {
        s.col = s.rank && free.has(col(s)) ? col(s) : Math.min(...free);
        free.delete(s.col);
      }
      list.push(row);
    }
  }
  return { cols, list };
}
