// What stands in the space between two pictures: the threads with their maps, and the people, with where they are now,
// and one step of their way there. A picture is drawn from them; the words (names.ts) read where they are.
import { Color, type Scene, type Texture } from "three";

import { type Eye, mix, smooth, type View } from "./camera";
import { air, Figure, type Palette } from "./glass";
import type { Place } from "./layout";
import type { Model, One, Zone } from "./model";
import { before, ease, put, still, stir, time } from "./motion";
import { type Before, FLOOR, GOAL, PAST, type Route } from "./plan";
import { type Block, Plot } from "./plot";
import type { Point, RoutePalette } from "./route";
import { type Flat, lay, pool, shine, soft } from "./shaders";

export type { Block } from "./plot";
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
  /** How large its map lies there. */
  k: number;
  /** The pixels for one unit of its map that it was laid out for. */
  s: number;
  a: number;
  /** How near one is: 0 only its name, 1 its steps have theirs. */
  open: number;
  dim: number;
  ref?: number;
  stuck?: number;
  hot?: number;
  clear?: number;
  pool: Flat;
  plot: Plot;
}
type Spot = [x: number, y: number, z: number];
export interface Person {
  kind: "person";
  name: string;
  one: One;
  h: Thread;
  live: boolean;
  /** The step they are at, the goal, or null: beside one another on the floor. */
  step: number | null;
  /** Where that was at the last picture: another one is a way to go. */
  was?: { h: Thread; step: number | null };
  born: number;
  a: number;
  at?: Spot;
  trip?: { from: Spot; since: number; lasts: number; way: number; e: number; path?: (t: number) => Point };
  awake?: number;
  size: number;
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
  hovered: Thing | null;
  P: Palette;
  R: RoutePalette;
  fog: Color;
  dark: boolean;
}
export type Maps = Map<number, { route: Route; at: Before }>;

const tint = new Color();

export class Things {
  readonly threads = new Map<number, Thread>();
  readonly people = new Map<string, Person>();
  private sparks: Spark[] = [];

  constructor(
    private scene: Scene,
    private env: Texture,
  ) {}

  /** The steps that are drawn, of all threads. */
  *steps(): Generator<Block> {
    for (const h of this.threads.values()) if (h.live) for (const o of h.plot.steps.values()) if (!o.out) yield o;
  }

  set(model: Model, places: Map<number, Place>, maps: Maps) {
    for (const all of [this.threads, this.people]) for (const o of all.values()) o.live = false;
    for (const zone of model.zones) {
      const h = this.thread(zone, places.get(zone.id)!);
      const { route, at } = maps.get(zone.id)!;
      h.s = at.s;
      h.plot.set(h, route, at.plan);
      for (const { one, at } of zone.people) {
        const step = at !== null && route.steps.has(at) ? at : route.goal ? GOAL : null;
        this.person(one, h, step);
      }
    }
  }

  private thread(zone: Zone, to: Place): Thread {
    let h = this.threads.get(zone.id);
    if (!h) {
      h = {
        ...{ kind: "thread", id: zone.id, zone, live: true, to, ...to, s: 1, a: 0, open: 1, dim: 1 },
        pool: pool(),
        plot: new Plot(this.scene, this.env),
      };
      this.scene.add(h.pool);
      this.threads.set(zone.id, h);
    }
    if (h.a < 0.02) for (const k of ["x", "z", "w", "d", "k"] as const) put(h, k, to[k]);
    return Object.assign(h, { zone, to, live: true });
  }
  private person(one: One, h: Thread, step: number | null) {
    let o = this.people.get(one.name);
    if (!o) {
      o = {
        ...{ kind: "person", name: one.name, one, h, live: true, step, born: time() + 0.3, a: 0, size: 0 },
        figure: new Figure(one.figure, this.env),
      };
      this.scene.add(o.figure.g);
      this.people.set(one.name, o);
    }
    Object.assign(o, { one, h, step, live: true });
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
    for (const h of this.threads.values()) this.zone(h, n);
    const beside = new Map<string, number>();
    for (const o of this.people.values()) {
      const key = `${o.h.id}/${o.step}`;
      const nth = beside.get(key) ?? 0;
      if (o.live) beside.set(key, nth + 1);
      this.walk(o, n, nth);
    }
    this.sparks = this.sparks.filter((s) => this.spark(s, n));
  }

  private zone(h: Thread, n: Now) {
    const { P, fog } = n;
    ease(h, "a", h.live ? 1 : 0, 0.2);
    if (!h.live && h.a < 0.01) {
      h.pool.material.dispose();
      h.pool.removeFromParent();
      h.plot.dispose();
      this.threads.delete(h.id);
      return;
    }
    for (const k of ["x", "z", "w", "d", "k"] as const) ease(h, k, h.to[k], 0.24);
    if (h.fit) {
      const ref = ease(h, "ref", h === n.focus ? Math.min(h.fit.s, n.goal.s) : h.fit.s, 0.2);
      h.open = smooth(0.55, 0.9, Math.exp(n.view.s - ref));
      // (a few threads fit whole, with all that is in them)
      // (but on a tiny map the words of its steps have no room: they come on the way to it)
      const tiny = n.all && Math.exp(n.all.s) * h.k <= 0.6 * h.s;
      if (n.all && !tiny && h.fit.s - n.all.s < 0.15) h.open = 1;
      else if (n.all && tiny && !n.focus) h.open = Math.min(h.open, smooth(0.15, 0.4, n.view.s - n.all.s));
    }
    const clear = ease(h, "clear", n.focus && h !== n.focus ? 0 : 1, 0.2);
    const hot = ease(h, "hot", n.hovered === h ? 1 : 0);
    const steps = [...h.plot.route.steps.values()];
    const held = steps.some((s) => s.is === "bad") && !steps.some((s) => s.is === "run");
    const stuck = ease(h, "stuck", held ? 1 : 0);
    const eye = n.eye.cam.position;
    const seen = 1 - 0.35 * air(Math.hypot(h.x - eye.x, eye.y, h.z - eye.z) / n.eye.far);
    h.dim = seen * clear * h.a;

    h.plot.g.position.set(h.x, 0, h.z);
    h.plot.g.scale.setScalar(h.k);
    const lamps = h.plot.draw(h.dim, 1 / (Math.exp(n.view.s) * h.k), n.hovered, P, n.R, fog);
    const u = h.pool.material.uniforms;
    h.pool.visible = h.dim > 0.02;
    h.pool.position.set(h.x, 0.1, h.z);
    u.s.value.set(h.w, h.d);
    u.c.value.set(P.island).lerp(tint.set(P.stuck), stuck * 0.6);
    u.g.value.set(P.glow);
    u.y.value.set(P.gold);
    u.a.value = h.dim * mix(1, 0.75, h.open) * (1 + hot * 0.25);
    shine(
      h.pool.material,
      lamps.map((l) => ({ ...l, x: l.x * h.k, z: l.z * h.k })),
      1,
      1,
      95 * h.k,
    );
  }

  private free(h: Thread) {
    return [...this.people.values()].filter((p) => p.live && p.h === h && p.step === null).length;
  }
  /** How far apart those on the floor stand. */
  apart(h: Thread) {
    return Math.min(90, FLOOR / Math.max(1, this.free(h)));
  }
  /** Where somebody stands: at their step, at the goal, or beside the others on the floor. */
  private spot({ h, step }: Person, nth: number): { at: Spot; k: number } {
    const world = (x: number, y: number, z: number): Spot => [h.x + h.k * x, h.k * y, h.z + h.k * z];
    const o = step === null ? undefined : h.plot.steps.get(step);
    if (o) return { at: world(o.x + nth * 30 * o.k, o.look.top, o.z), k: o.k };
    const { end, plan } = h.plot;
    const goal = plan.nodes.get(GOAL);
    if (step === GOAL && end && goal) return { at: world(end.x + nth * 30, end.look.top, end.z + 4), k: goal.k };
    const free = this.free(h);
    return { at: world((nth - (free - 1) / 2) * this.apart(h), 0, 8), k: 1 };
  }

  private walk(o: Person, n: Now, nth: number) {
    const { h } = o;
    ease(o, "a", o.live && !before(o.born) ? 1 : 0, 0.13, o.born);
    if (!o.live && o.a < 0.02) {
      o.figure.dispose();
      o.tail?.material.dispose();
      o.tail?.removeFromParent();
      this.people.delete(o.name);
      return;
    }
    const { at, k } = o.live || !o.at ? this.spot(o, nth) : { at: o.at, k: 0 };
    // (from far they are smaller, but never too small to be seen)
    if (k) ease(o, "size", 64 * k ** 0.8 * h.k, 0.2);
    const size = Math.max(o.size, 15 / Math.exp(n.view.s));
    const { was } = o;
    if (o.live && (was?.h !== h || was.step !== o.step)) {
      // another step, or another thread: they go there, in sight, along the path when there is one
      o.was = { h, step: o.step };
      const from = was && o.at && !still() ? o.at : undefined;
      const way = from ? Math.hypot(from[0] - at[0], from[2] - at[2]) : 0;
      if (from && way > 8) {
        const [a, b] = [was!.step, o.step];
        const path =
          was!.h === h && a !== null && b !== null
            ? (h.plot.between(a, b) ?? (h.plot.route.old.has(a) ? h.plot.between(PAST, b) : undefined))
            : undefined;
        o.trip = { from: [...from], since: time() + 0.25, lasts: 0.9 + Math.min(1.5, way / 500), way, e: 0, path };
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
        if (t.path) {
          const [x, z] = t.path(t.e);
          const [i, j] = [smooth(0, 0.2, t.e), smooth(0.8, 1, t.e)];
          const go = (from: number, on: number, to: number) => mix(mix(from, on, i), to, j);
          o.at = [go(a, h.x + h.k * x, at[0]), go(b, 0, at[1]), go(c, h.z + h.k * z, at[2])];
        } else {
          const lift = Math.sin(Math.PI * t.e) * Math.min(120, 24 + t.way * 0.12);
          o.at = [mix(a, at[0], t.e), mix(b, at[1], t.e) + lift, mix(c, at[2], t.e)];
        }
      }
    }
    if (!o.trip) o.at = at;
    if (!o.at) return;
    const { does } = o.one;
    const dim = o.trip ? Math.max(h.dim, n.focus ? 0 : 0.6) : h.dim;
    o.figure.draw(
      {
        ...{ x: o.at[0], y: o.at[1], z: o.at[2], size: Math.max(0.01, size * o.a) },
        on: dim > 0.1 && o.a > 0.3,
        awake: ease(o, "awake", does === "wait" || does === "free" ? 0 : 1),
        dim,
      },
      n.P,
      n.fog,
    );
    // a trail of light on the floor shows from where to where
    if (o.trip && !o.trip.path && dim > 0.1) {
      const { since, lasts, from, e } = o.trip;
      const e0 = smooth(0, 1, (time() - since) / lasts - 0.3);
      const point = (e: number): Point => [mix(from[0], at[0], e), mix(from[2], at[2], e)];
      o.tail ??= this.tail(n.dark);
      stretch(o.tail, n, point(e0), point(e), e);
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
    const point = (k: number): Point => [
      mix(from.at![0], to.at![0], smooth(0, 1, k)),
      mix(from.at![2], to.at![2], smooth(0, 1, k)),
    ];
    stretch(tail, n, point(u - 0.25), point(u), u);
    if (Math.min(from.h.dim, to.h.dim) < 0.1) tail.visible = false;
    return true;
  }

  dispose() {
    for (const h of this.threads.values()) {
      h.plot.dispose();
      h.pool.material.dispose();
    }
    for (const o of this.people.values()) {
      o.figure.dispose();
      o.tail?.material.dispose();
    }
    for (const s of this.sparks) s.tail.material.dispose();
  }
}

/** A line of light from a to b, coming and going with e. */
function stretch(tail: Flat, n: Now, [x0, z0]: Point, [x1, z1]: Point, e: number) {
  tail.visible = true;
  (tail.material.uniforms.c.value as Color).set(n.P.trail);
  tail.position.set((x0 + x1) / 2, 22, (z0 + z1) / 2);
  tail.rotation.y = -Math.atan2(z1 - z0, x1 - x0);
  lay(tail, Math.max(8, Math.hypot(x1 - x0, z1 - z0)), 5, 7, 0.75 * Math.min(1, e * 6, (1 - e) * 6));
}
