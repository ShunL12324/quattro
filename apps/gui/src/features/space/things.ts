// What stands in the space between two pictures: the threads, tasks and people of the model with where they are now,
// and one step of their way there. A picture is drawn from them; the words (names.ts) read where they are.
import { Color, type Scene, type Texture } from "three";

import { clamp, type Eye, mix, smooth, type View } from "./camera";
import { air, Figure, Lens, type Palette, Task } from "./glass";
import { BLOCK, type Place, type Spot } from "./layout";
import type { Job, Model, One, Slot, Zone } from "./model";
import { before, ease, put, still, stir, time } from "./motion";
import { type Flat, type Lamp, lay, pool, shine, soft } from "./shaders";

export interface Thread {
  kind: "thread";
  id: number;
  zone: Zone;
  live: boolean;
  to: Place;
  /** The view that shows it alone. */
  fit?: View;
  x: number;
  z: number;
  w: number;
  d: number;
  a: number;
  /** How far it is opened: 0 a closed lens, 1 its people and tasks. */
  open: number;
  dim: number;
  may?: number;
  ref?: number;
  level?: number;
  stuck?: number;
  hot?: number;
  clear?: number;
  pool: Flat;
  lens: Lens;
}
export interface Block {
  kind: "job";
  id: number;
  job: Job;
  h: Thread;
  live: boolean;
  old: boolean;
  /** Its place among the finished ones. */
  i: number;
  to: Spot & { w: number; d: number };
  born: number;
  x: number;
  z: number;
  w: number;
  d: number;
  a: number;
  y: number;
  /** Its height now, and where its upper side is. */
  high: number;
  top: number;
  show: number;
  dim: number;
  core?: number;
  gold?: number;
  bad?: number;
  past?: number;
  hot?: number;
  look: Task;
}
export interface Person {
  kind: "person";
  name: string;
  one: One;
  h: Thread;
  live: boolean;
  /** The task they are at; without one they stand at `to`. */
  host?: Block;
  to?: Spot;
  /** Which place that was at the last picture: another one is a way to go. */
  was?: string;
  place: string;
  born: number;
  x: number;
  z: number;
  a: number;
  dim: number;
  at?: [number, number, number];
  trip?: { from: [number, number, number]; since: number; lasts: number; way: number; e: number };
  awake?: number;
  figure: Figure;
  tail?: Flat;
}
export type Thing = Thread | Block | Person;
/** Work handed over: a light goes from one to the other. */
interface Spark {
  from: Person;
  to: Person;
  since: number;
  tail: Flat;
}
export interface Now {
  eye: Eye;
  view: View;
  goal: View;
  all?: View;
  focus: Thread | null;
  alone: boolean;
  /** Too low a picture for the people of each thread: from far they stay closed. */
  closed: boolean;
  hovered: Thing | null;
  /** What stays clear while something is pointed at. */
  lit: Set<Thing> | null;
  P: Palette;
  fog: Color;
  dark: boolean;
}

const OLD = { w: 15, d: 12 };
const heightOf = (lines: number) => (lines ? Math.min(1, Math.log2(1 + lines / 30) / 7) : 0);
const tint = new Color();

export class Things {
  readonly threads = new Map<number, Thread>();
  readonly jobs = new Map<number, Block>();
  readonly people = new Map<string, Person>();
  /** The places in use, with their threads. */
  slots: { slot: Slot; o: Block | Person; person?: Person; h: Thread }[] = [];
  private sparks: Spark[] = [];

  constructor(
    private scene: Scene,
    private env: Texture,
  ) {}

  set(model: Model, places: Map<number, Place>) {
    for (const all of [this.threads, this.jobs, this.people]) for (const o of all.values()) o.live = false;
    this.slots = [];
    for (const zone of model.zones) {
      const to = places.get(zone.id)!;
      const h = this.thread(zone, to);
      for (const slot of zone.slots) {
        const at = to.slots.get(slot.key)!;
        const job = slot.job && this.job(slot.job, h, { ...at, ...BLOCK }, false, 0);
        const person = slot.one && this.person(slot.one, h, slot.key, job, at);
        this.slots.push({ slot, o: job ?? person!, person, h });
      }
      if (zone.lead) this.person(zone.lead, h, `lead${zone.id}`, undefined, to.lead);
      to.done.forEach((at, i) => {
        // (one that is worked on again stands in front)
        if (!this.jobs.get(zone.done[i].id)?.live) this.job(zone.done[i], h, { ...at, ...OLD }, true, i);
      });
    }
  }

  private thread(zone: Zone, to: Place): Thread {
    let h = this.threads.get(zone.id);
    if (!h) {
      const { x, z, w, d } = to;
      h = {
        ...{ kind: "thread", id: zone.id, zone, live: true, to, x, z, w, d, a: 0, open: 1, dim: 1 },
        pool: pool(),
        lens: new Lens(this.env),
      };
      this.scene.add(h.pool, h.lens.g);
      this.threads.set(zone.id, h);
    }
    if (h.a < 0.02) for (const k of ["x", "z", "w", "d"] as const) put(h, k, to[k]);
    return Object.assign(h, { zone, to, live: true });
  }
  private job(job: Job, h: Thread, to: Block["to"], old: boolean, i: number): Block {
    let o = this.jobs.get(job.id);
    if (!o) {
      o = {
        ...{ kind: "job", id: job.id, job, h, live: true, old, i, to, ...to, born: time() + 0.3 },
        ...{ a: 0, y: 0, high: 0, top: 0, show: 0, dim: 1 },
        look: new Task(this.env),
      };
      this.scene.add(o.look.g);
      this.jobs.set(job.id, o);
    }
    return Object.assign(o, { job, h, live: true, old, i, to });
  }
  private person(one: One, h: Thread, place: string, host?: Block, to?: Spot): Person {
    let o = this.people.get(one.name);
    if (!o) {
      o = {
        ...{ kind: "person", name: one.name, one, h, live: true, place, born: time() + 0.5 },
        ...{ x: to?.x ?? 0, z: to?.z ?? 0, a: 0, dim: 1 },
        figure: new Figure(one.figure, this.env),
      };
      this.scene.add(o.figure.g);
      this.people.set(one.name, o);
    }
    return Object.assign(o, { one, h, place, host, to, live: true });
  }

  /** Somebody hands their work to somebody else here. */
  hand(who: string, to: string) {
    const [a, b] = [this.people.get(who), this.people.get(to)];
    if (!a?.at || !b?.at || still()) return;
    this.sparks.push({ from: a, to: b, since: time(), tail: this.tail(true) });
  }
  private tail(adds: boolean) {
    const m = soft("#fff", adds);
    this.scene.add(m);
    return m;
  }

  /** One step of everything on its way. */
  step(n: Now) {
    const { P, fog } = n;
    const eye = n.eye.cam.position;
    const haze = (x: number, z: number) => 1 - 0.8 * air(Math.hypot(x - eye.x, eye.y, z - eye.z) / n.eye.far);
    const near = (h: Thread) => Math.min(1, (n.eye.far / Math.hypot(h.x - eye.x, eye.y, h.z - eye.z)) * 1.1);

    const lamps = new Map<Thread, Lamp[]>([...this.threads.values()].map((h) => [h, []]));
    for (const o of this.jobs.values())
      if ((o.gold ?? 0) > 0.02)
        lamps.get(o.h)?.push({ x: o.x - o.h.x, z: o.z - o.h.z, on: (o.gold ?? 0) * o.a, gold: 1 });
    for (const o of this.people.values())
      if (o.live && o.at) lamps.get(o.h)?.push({ x: o.at[0] - o.h.x, z: o.at[2] - o.h.z, on: o.awake ?? 0, gold: 0 });

    for (const h of this.threads.values()) {
      ease(h, "a", h.live ? 1 : 0, 0.2);
      if (!h.live && h.a < 0.01) {
        h.pool.material.dispose();
        h.pool.removeFromParent();
        h.lens.dispose();
        this.threads.delete(h.id);
        continue;
      }
      for (const k of ["x", "z", "w", "d"] as const) ease(h, k, h.to[k], 0.22);
      const { slots } = h.zone;
      const works = slots.filter((s) => s.one?.does === "work").length;
      const away = n.alone && h !== n.focus;
      const may = ease(h, "may", away ? 0 : 1, 0.15);
      if (h.fit) {
        const ref = ease(h, "ref", h === n.focus ? Math.min(h.fit.s, n.goal.s) : h.fit.s, 0.2);
        h.open = may * smooth(0.5, 0.84, Math.exp(n.view.s - ref) * near(h));
        // (a few threads fit whole, with all that is in them)
        if (n.all && h.fit.s - n.all.s < 0.2) h.open = 1;
        if (n.closed) h.open = 0;
      }
      const level = ease(h, "level", slots.length ? works / slots.length : 0);
      const hot = ease(h, "hot", n.hovered === h ? 1 : 0);
      const stuck = ease(h, "stuck", !works && slots.some((s) => s.one?.does === "wait") ? 1 : 0);
      const clear = ease(h, "clear", away ? 0.55 : 1);
      const seen = haze(h.x, h.z);
      h.dim = seen * clear;
      const u = h.pool.material.uniforms;
      h.pool.position.set(h.x, 0.1, h.z);
      u.s.value.set(h.w + 60, h.d + 60);
      u.c.value
        .set(P.island)
        .lerp(tint.set(P.stuck), stuck * 0.6)
        .lerp(fog, 1 - seen);
      u.g.value.set(P.glow).lerp(fog, 1 - seen);
      u.y.value.set(P.gold);
      u.a.value = h.a * (0.3 + 0.7 * h.open) * (1 + hot * 0.25);
      shine(h.pool.material, lamps.get(h)!, 1, 1, 80);
      h.lens.draw(
        {
          ...{ x: h.x, z: h.z, w: h.to.w, d: h.to.d, a: h.a, open: h.open, level, stuck, dim: h.dim },
          sx: (h.w / h.to.w) * (1 + hot * 0.02),
          sz: (h.d / h.to.d) * (1 + hot * 0.02),
          lamps: lamps.get(h)!,
        },
        P,
        fog,
      );
    }
    for (const o of this.jobs.values()) this.block(o, n, haze);
    for (const o of this.people.values()) this.walk(o, n, haze);
    this.sparks = this.sparks.filter((s) => this.spark(s, n));
  }

  private block(o: Block, n: Now, haze: (x: number, z: number) => number) {
    const { job, old } = o;
    if (o.live && o.a < 0.03) for (const k of ["x", "z", "w", "d"] as const) put(o, k, o.to[k]);
    ease(o, "a", o.live && !before(o.born) ? 1 : 0, 0.15, o.born);
    if (!o.live && o.a < 0.02) {
      o.look.dispose();
      this.jobs.delete(o.id);
      return;
    }
    if (o.live) for (const k of ["x", "z", "w", "d"] as const) ease(o, k, o.to[k], 0.22);
    ease(o, "dim", n.lit && !n.lit.has(o) && !job.asks ? 0.4 : 1);
    // (colour is the work's: the people stay as they are)
    const at = (does: One["does"]) => this.slots.some((s) => s.o === o && s.person?.one.does === does);
    const works = at("work");
    const bad = ease(o, "bad", at("stuck") && !job.asks ? 1 : 0);
    const full = old ? 2 + heightOf(job.lines) * 2.5 : 9 + heightOf(job.lines) * 46;
    ease(o, "high", full);
    const core = ease(o, "core", job.asks ? 0.9 : bad || works ? 0.55 : 0);
    const gold = ease(o, "gold", job.asks ? 1 : 0);
    const past = ease(o, "past", old ? 1 : 0);
    const hot = ease(o, "hot", n.hovered === o || (n.hovered?.kind === "person" && n.hovered.host === o) ? 1 : 0);
    // (what waits for the boss is seen in a closed thread too)
    const { open } = o.h;
    o.show = o.a * mix(gold, 1, smooth(0.15, 0.85, open));
    o.y = gold * (1 - open) * 21;
    o.top = o.high * o.a * o.show + o.y;
    o.look.draw(
      {
        ...{ x: o.x, y: o.y, z: o.z, w: o.to.w, d: o.to.d, full, old, high: o.high },
        ...{ sx: o.w / o.to.w, sz: o.d / o.to.d, a: o.show, hot, i: o.i, core, gold, bad, past },
        dim: o.dim * (job.asks ? 1 : haze(o.x, o.z)),
      },
      n.P,
      n.fog,
    );
  }

  private walk(o: Person, n: Now, haze: (x: number, z: number) => number) {
    const { host, h } = o;
    ease(o, "a", o.live && !before(o.born) ? 1 : 0, 0.13, o.born);
    if (!o.live && o.a < 0.02) {
      o.figure.dispose();
      o.tail?.material.dispose();
      o.tail?.removeFromParent();
      this.people.delete(o.name);
      return;
    }
    ease(o, "dim", n.lit && !n.lit.has(o) ? 0.45 : 1);
    const { open } = h;
    const size = mix(clamp(17 / Math.exp(n.view.s), 46, 76), 45, open);
    if (o.to) {
      if (o.a < 0.03) for (const k of ["x", "z"] as const) put(o, k, o.to[k]);
      ease(o, "x", o.to.x, 0.22);
      ease(o, "z", o.to.z, 0.22);
    }
    const x = host ? host.x - host.w / 2 + 24 : o.x;
    const z = host ? host.z + 9 : o.z;
    const y = Math.max(mix(21, 0, open), host ? host.top : 0);
    if (o.live && o.place !== o.was) {
      // somebody else's task, or another thread: they go there, in sight
      const from = o.was !== undefined && o.at && !still() ? o.at : undefined;
      o.was = o.place;
      const way = from ? Math.hypot(from[0] - x, from[2] - z) : 0;
      if (from && way > 20) {
        o.trip = { from: [...from], since: time() + 0.25, lasts: 0.9 + Math.min(1.5, way / 700), way, e: 0 };
        put(o, "a", Math.max(o.a, 0.5));
        o.born = 0;
      }
    }
    const t = o.trip;
    if (t) {
      const u = (time() - t.since) / t.lasts;
      if (u >= 1 || still()) o.trip = undefined;
      else {
        stir();
        t.e = smooth(0, 1, u);
        const [a, b, c] = t.from;
        const lift = Math.sin(Math.PI * t.e) * Math.min(120, 24 + t.way * 0.12);
        o.at = [mix(a, x, t.e), mix(b, y, t.e) + lift, mix(c, z, t.e)];
      }
    }
    if (!o.trip && (o.live || !o.at)) o.at = [x, y, z];
    if (!o.at) return;
    const { does } = o.one;
    const s = size * o.a * (o.trip ? 1.25 : 1);
    o.figure.draw(
      {
        ...{ x: o.at[0], y: o.at[1], z: o.at[2], size: Math.max(0.01, s), on: s > size * 0.3 },
        awake: ease(o, "awake", does === "wait" || does === "free" ? 0 : 1),
        dim: o.dim * (does === "ask" || o.trip ? 1 : haze(o.at[0], o.at[2])),
      },
      n.P,
      n.fog,
    );
    // a trail of light on the floor shows from where to where
    if (o.trip) {
      const { since, lasts, from, e } = o.trip;
      const e0 = smooth(0, 1, (time() - since) / lasts - 0.3);
      o.tail ??= this.tail(n.dark);
      stretch(o.tail, n, [mix(from[0], x, e0), mix(from[2], z, e0)], [mix(from[0], x, e), mix(from[2], z, e)], e);
    } else if (o.tail) o.tail.visible = false;
  }

  private spark({ from, to, since, tail }: Spark, n: Now) {
    const u = (time() - since) / 1.1;
    if (u >= 1 || !from.at || !to.at || still()) {
      tail.material.dispose();
      tail.removeFromParent();
      return false;
    }
    stir();
    const point = (k: number): [number, number] => [
      mix(from.at![0], to.at![0], smooth(0, 1, k)),
      mix(from.at![2], to.at![2], smooth(0, 1, k)),
    ];
    stretch(tail, n, point(u - 0.25), point(u), u);
    return true;
  }

  dispose() {
    for (const h of this.threads.values()) {
      h.lens.dispose();
      h.pool.material.dispose();
    }
    for (const o of this.jobs.values()) o.look.dispose();
    for (const o of this.people.values()) {
      o.figure.dispose();
      o.tail?.material.dispose();
    }
    for (const s of this.sparks) s.tail.material.dispose();
  }
}

/** A line of light from a to b, coming and going with e. */
function stretch(tail: Flat, n: Now, [x0, z0]: [number, number], [x1, z1]: [number, number], e: number) {
  tail.visible = true;
  (tail.material.uniforms.c.value as Color).set(n.P.trail);
  tail.position.set((x0 + x1) / 2, 22, (z0 + z1) / 2);
  tail.rotation.y = -Math.atan2(z1 - z0, x1 - x0);
  lay(tail, Math.max(8, Math.hypot(x1 - x0, z1 - z0)), 5, 7, 0.75 * Math.min(1, e * 6, (1 - e) * 6));
}
