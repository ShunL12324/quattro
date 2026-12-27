// What stands in the space between two pictures: the threads with their maps, and the people, with where they are now,
// and one step of their way there. A picture is drawn from them; the words (names.ts) read where they are.
import { Color, type Scene, type Texture } from "three";

import { type Eye, mix, smooth, type View } from "./camera";
import { type Act, CHEER, People, type Someone } from "./figures";
import { air, type Palette } from "./glass";
import { FIGURE, PAIR, type Place, SEEN, seenOf } from "./layout";
import { type Model, type Now as Doing, type One, personKey, type Zone } from "./model";
import { before, drift, ease, live, put, still, stir, time } from "./motion";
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
  /** 1: its people stand side by side, 0: they are on the map. */
  flat?: number;
  /** How far the names of its people are seen at their steps, while the steps have no words. */
  called?: number;
  /** Where the middle of that row is, from its own. */
  rx?: number;
  rz?: number;
  dim: number;
  ref?: number;
  stuck?: number;
  hot?: number;
  clear?: number;
  pool: ReturnType<typeof pool>;
  plot: Plot;
}
type Spot = [x: number, y: number, z: number];
export interface Person {
  kind: "person";
  /** One person can be at work in two threads: `personKey`. */
  key: string;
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
  trip?: {
    from: Spot;
    since: number;
    lasts: number;
    way: number;
    e: number;
    hops: number;
    hop: number;
    path?: (t: number) => Point;
    /** From a task to the goal. */
    home: boolean;
  };
  /** How high they are, and how high they are seen: never too small. */
  size: number;
  tall?: number;
  /** Their place among those without a map, from its middle; and how much of them is seen: not all have room there. */
  off?: number;
  shown?: number;
  /** Where they look on the way. */
  turn: number;
  /** A task of theirs was finished: until then they are glad about it, and stay where they are. */
  glad: number;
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
  /** What everybody does right now, by `personKey`. */
  doing: Record<string, Doing>;
}
export type Maps = Map<number, { route: Route; at: Before }>;

const tint = new Color();

/** How far apart so many people on the floor stand. */
export const apart = (n: number) => Math.min(150, FLOOR / Math.max(1, n));

/** What somebody is seen doing. */
function actOf({ one, h, step }: Person, kind: Doing["kind"] | undefined): Act {
  if (one.does === "work")
    return kind === "read" || kind === "search" || kind === "web"
      ? "read"
      : kind === "run" || kind === "tool"
        ? "run"
        : "write";
  if (one.does === "wait") {
    // (whoever waits at a blocked task of theirs is seen as stuck, like the task)
    const is = step === null ? undefined : h.plot.steps.get(step)?.job.is;
    return is === "handed" ? "hand" : is === "bad" ? "stuck" : is === "ask" ? "ask" : "wait";
  }
  return one.does === "free" ? "sleep" : one.does;
}

export class Things {
  readonly threads = new Map<number, Thread>();
  readonly people = new Map<string, Person>();
  private sparks: Spark[] = [];
  private folk = new People();

  constructor(
    private scene: Scene,
    private env: Texture,
  ) {
    scene.add(this.folk.group);
  }

  /** The steps that are drawn, of all threads. */
  *steps(): Generator<Block> {
    for (const h of this.threads.values()) if (h.live) for (const o of h.plot.steps.values()) if (!o.out) yield o;
  }

  set(model: Model, places: Map<number, Place>, maps: Maps) {
    for (const all of [this.threads, this.people]) for (const o of all.values()) o.live = false;
    // (whoever is in another thread now goes there; whoever is in both is there twice)
    const now = new Set(model.zones.flatMap((z) => z.people.map((p) => personKey(z.id, p.one.name))));
    for (const zone of model.zones)
      for (const { one } of zone.people) {
        const key = personKey(zone.id, one.name);
        const was = [...this.people.values()].find((o) => o.name === one.name && !now.has(o.key));
        if (!was || this.people.has(key)) continue;
        this.people.delete(was.key);
        this.people.set(key, Object.assign(was, { key }));
      }
    for (const zone of model.zones) {
      for (const o of this.glad(zone)) o.glad = time() + CHEER;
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

  /** Whoever finished a task since the last time. */
  glad({ id, steps }: Zone): Person[] {
    if (still()) return [];
    const was = new Map(this.threads.get(id)?.zone.steps.map((s) => [s.id, s.state]));
    return steps.flatMap((s) => {
      const before = was.get(s.id);
      const o = this.people.get(personKey(id, s.who));
      return o && s.state === "done" && before !== undefined && before !== "done" ? [o] : [];
    });
  }
  /** Somebody in this thread is glad, or on the way: its map stays as it is until then. */
  busy(id: number) {
    return [...this.people.values()].some((o) => o.h.id === id && (before(o.glad) || (o.trip && !still())));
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
    if (to.row && (h.a < 0.02 || h.rx === undefined)) {
      put(h, "rx", to.row.x);
      put(h, "rz", to.row.z);
    }
    return Object.assign(h, { zone, to, live: true });
  }
  private person(one: One, h: Thread, step: number | null) {
    const key = personKey(h.id, one.name);
    let o = this.people.get(key);
    if (!o) {
      o = {
        ...{ kind: "person", key, name: one.name, one, h, live: true, step },
        ...{ born: time() + 0.45, a: 0, size: 0, turn: 0, glad: 0 },
      };
      this.people.set(key, o);
    }
    Object.assign(o, { one, h, step, live: true });
  }

  /** Somebody hands their work to somebody else here. */
  hand(who: string, to: string) {
    const all = [...this.people.values()].filter((o) => o.live);
    const [from, near] = [all.filter((o) => o.name === who), all.filter((o) => o.name === to)];
    // (only within a thread: from one to another it would cross those between them, as if it were theirs)
    const a = from.find((o) => near.some((p) => p.h === o.h));
    const b = near.find((o) => o.h === a?.h);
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
    // (a few threads fit whole, with all that is in them; else the words of the steps come on the way to one of them)
    const whole = [...this.threads.values()].every(
      (h) =>
        !h.live ||
        !h.fit ||
        !n.all ||
        // (beside people the map is as large as it gets)
        !!h.plot.plan.crew ||
        (Math.exp(n.all.s) * h.k > 0.6 * h.s && h.fit.s - n.all.s < 0.15),
    );
    for (const h of this.threads.values()) this.zone(h, n, whole);
    const beside = new Map<string, Person[]>();
    for (const o of this.people.values()) {
      const key = `${o.h.id}/${o.step}`;
      if (o.live) beside.set(key, [...(beside.get(key) ?? []), o]);
    }
    const rows = new Map<Thread, Person[]>();
    for (const h of this.threads.values()) {
      if (!h.to.row) continue;
      const front = new Set(h.zone.front.map(({ one }) => one.name));
      const all = [...this.people.values()].filter((o) => o.live && o.h === h && front.has(o.name));
      const some = seenOf(
        all.map(({ one, step }) => ({
          does: one.does,
          on: step !== null && h.plot.steps.has(step),
          is: step === null ? undefined : h.plot.steps.get(step)?.job.is,
        })),
        h.to.row.n,
      );
      rows.set(
        h,
        some.map((i) => all[i]),
      );
    }
    const seen: Someone[] = [];
    for (const o of this.people.values()) {
      const all = beside.get(`${o.h.id}/${o.step}`) ?? [];
      const row = rows.get(o.h);
      const i = row?.indexOf(o) ?? -1;
      ease(o, "shown", i < 0 ? 1 - (o.h.flat ?? 0) : 1, 0.12);
      if (row && i >= 0) ease(o, "off", i - (row.length - 1) / 2, 0.2);
      const one = this.walk(o, n, all.indexOf(o) - (all.length - 1) / 2);
      if (one) seen.push(one);
    }
    this.folk.fog.value.copy(n.fog);
    this.folk.shadeOf(n.dark ? "#05080d" : "#4b6385", n.P.shade);
    this.folk.set(seen);
    const pace = this.folk.draw(time(), still());
    if (pace === "fast") live();
    else if (pace === "slow") drift();
    this.sparks = this.sparks.filter((s) => this.spark(s, n));
  }

  /** Only the sleepers move, while everything else stands still. */
  breathe() {
    const pace = this.folk.breathe(time(), still());
    if (pace === "fast") live();
    else if (pace === "slow") drift();
  }

  private zone(h: Thread, n: Now, whole: boolean) {
    ease(h, "a", h.live ? 1 : 0, 0.2);
    if (!h.live && h.a < 0.01) {
      h.pool.material.dispose();
      h.pool.removeFromParent();
      h.plot.dispose();
      this.threads.delete(h.id);
      return;
    }
    for (const k of ["x", "z", "w", "d", "k"] as const) ease(h, k, h.to[k], 0.24);
    this.zoneOpen(h, n, whole);
    const clear = ease(h, "clear", n.focus && h !== n.focus ? 0 : 1, 0.2);
    const hot = ease(h, "hot", n.hovered === h ? 1 : 0);
    const stuck = ease(h, "stuck", zoneHeld(h) ? 1 : 0);
    const eye = n.eye.cam.position;
    // (without a map all are equally near)
    const seen = 1 - 0.35 * (1 - h.flat!) * air(Math.hypot(h.x - eye.x, eye.y, h.z - eye.z) / n.eye.far);
    h.dim = seen * clear * h.a;

    h.plot.g.position.set(h.x, 0, h.z);
    h.plot.g.scale.setScalar(h.k);
    const bare = h.to.row && !h.to.row.words ? 1 - (h.flat ?? 0) : 1;
    const lamps = h.plot.draw(h.dim * bare, 1 / (Math.exp(n.view.s) * h.k), n.hovered, n.P, n.R, n.fog);
    this.drawZonePool(h, n, lamps, stuck, hot);
  }

  private zoneOpen(h: Thread, n: Now, whole: boolean) {
    if (h.fit) {
      const ref = ease(h, "ref", h === n.focus ? Math.min(h.fit.s, n.goal.s) : h.fit.s, 0.2);
      h.open = smooth(0.55, 0.9, Math.exp(n.view.s - ref));
      if (n.all && whole) h.open = 1;
      else if (n.all && !n.focus) {
        const way = Math.max(0, h.fit.s - n.all.s);
        h.open = Math.min(h.open, smooth(Math.min(0.15, 0.4 * way), Math.min(0.4, way + 0.01), n.view.s - n.all.s));
      }
    }
    // (they go to their steps on the way to where the map is as large as when it is alone)
    const way = h.fit && n.all ? h.fit.s - n.all.s : 0;
    const near = !n.all
      ? 1
      : way < 0.15
        ? +(h === n.focus)
        : smooth(0.05, Math.min(0.28, 0.7 * way), n.view.s - n.all.s);
    const flat = h.to.row ? 1 - near : 0;
    ease(h, "flat", flat, 0.1);
    if (h.to.row) {
      ease(h, "rx", h.to.row.x, 0.24);
      ease(h, "rz", h.to.row.z, 0.24);
    }
    h.open = Math.min(h.open, 1 - flat);
    // (until then everybody has their name at their step)
    h.called = n.all && !h.to.row ? 1 - smooth(0.2, 0.6, h.open) : 0;
  }

  private drawZonePool(h: Thread, n: Now, lamps: ReturnType<Plot["draw"]>, stuck: number, hot: number) {
    const { P } = n;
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
    return h.plot.plan.crew?.gap ?? apart(this.free(h));
  }
  /** Where somebody stands: at their step, at the goal, or on the floor; `off`: how many places from the middle. */
  private spot({ h, step }: Person, off: number): { at: Spot; k: number } {
    const world = (x: number, y: number, z: number): Spot => [h.x + h.k * x, h.k * y, h.z + h.k * z];
    const o = step === null ? undefined : h.plot.steps.get(step);
    if (o) return { at: world(o.x + off * PAIR * o.k, o.look.top, o.z), k: o.k };
    const { end, plan } = h.plot;
    const goal = plan.nodes.get(GOAL);
    if (step === GOAL && end && goal)
      return { at: world(end.x + off * PAIR * goal.k, end.look.top, end.z + 4), k: goal.k };
    if (plan.crew) {
      const { cols, gap, line, first, size, x: middle } = plan.crew;
      const n = this.free(h);
      const i = Math.round(off + (n - 1) / 2);
      const row = Math.floor(i / cols);
      const here = Math.min(cols, n - row * cols);
      const x = middle + (i - row * cols - (here - 1) / 2) * gap;
      return { at: world(x, 0, first + row * line), k: (size / FIGURE) ** (1 / 0.8) };
    }
    return { at: world(off * this.apart(h), 0, 8), k: 1 };
  }

  private blendFlat(o: Person, at: Spot, flat: number) {
    const { h } = o;
    const { row } = h.to;
    if (!row || !flat) return;
    const tx = h.x + (h.rx ?? row.x) + (o.off ?? 0) * row.gap;
    const tz = h.z + (h.rz ?? row.z);
    at[0] = mix(at[0], tx, flat);
    at[1] = mix(at[1], 0, flat);
    at[2] = mix(at[2], tz, flat);
  }

  private personSize(o: Person, n: Now, k: number, flat: number): number {
    const { h } = o;
    // (from far they are smaller, but never too small to be seen)
    if (k) ease(o, "size", FIGURE * k ** 0.8 * h.k, 0.2);
    const least = Math.max(o.size, SEEN / Math.exp(n.view.s));
    const { row } = h.to;
    return (o.tall = flat && row ? mix(least, row.size, flat) : least);
  }

  private walk(o: Person, n: Now, off: number): Someone | undefined {
    const { h } = o;
    const glad = before(o.glad);
    if (glad) stir();
    ease(o, "a", (o.live && !before(o.born)) || glad ? 1 : 0, 0.18, o.born);
    if (!o.live && o.a < 0.02) {
      o.tail?.material.dispose();
      o.tail?.removeFromParent();
      this.people.delete(o.key);
      return;
    }
    const { at, k } = o.live || !o.at ? this.spot(o, off) : { at: o.at, k: 0 };
    const flat = h.to.row && k ? (h.flat ?? 0) : 0;
    this.blendFlat(o, at, flat);
    const size = this.personSize(o, n, k, flat);
    this.beginTrip(o, at, size, flat, glad);
    if (o.trip) this.advanceTrip(o, at);
    else o.at = at;
    if (!o.at) return;
    const dim = o.trip ? Math.max(h.dim, n.focus ? 0 : 0.6) : h.dim;
    this.updateTail(o, n, at, dim);
    return this.figureOf(o, n, size, dim, glad);
  }

  private beginTrip(o: Person, at: Spot, size: number, flat: number, glad: boolean) {
    const { h, was } = o;
    if (!o.live || (was?.h === h && was.step === o.step)) return;
    // another step, or another thread: they go there, in sight, along the path when there is one
    o.was = { h, step: o.step };
    const from = was && o.at && !still() ? o.at : undefined;
    const way = from ? Math.hypot(from[0] - at[0], from[2] - at[2]) : 0;
    if (!from || way <= 8) return;
    const [a, b] = [was!.step, o.step];
    const path =
      !flat && was!.h === h && a !== null && b !== null
        ? (h.plot.between(a, b) ?? (h.plot.route.old.has(a) ? h.plot.between(PAST, b) : undefined))
        : undefined;
    const lasts = 0.9 + Math.min(1.5, way / 500);
    // (along a path in small hops, never more than the eye can follow; elsewhere in one leap)
    const hops = path ? Math.max(2, Math.min(Math.round(lasts * 3.2), Math.round(way / (size * 0.5)))) : 1;
    o.trip = {
      from: [...from],
      since: Math.max(time() + 0.25, glad ? o.glad : 0),
      lasts,
      hops,
      hop: 0,
      way,
      e: 0,
      path,
      home: a !== null && a !== GOAL && b === GOAL,
    };
    o.born = 0;
  }

  private advanceTrip(o: Person, at: Spot) {
    const t = o.trip!;
    const { h } = o;
    const u = (time() - t.since) / t.lasts;
    if (u >= 1 || still()) {
      o.trip = undefined;
      // (the last task is done and its work is here: everybody at the goal is glad)
      const { done, total } = h.plot.route;
      if (t.home && done === total && !still())
        for (const p of this.people.values())
          if (p.live && p.h === h && p.step === GOAL && !p.trip) p.glad = time() + CHEER;
      stir();
      return;
    }
    stir();
    // (they push off, fly and land: hardly any way is made while the feet are down)
    const hop = (t.hop = Math.max(0, mix(u, smooth(0, 1, u), 0.4)) * t.hops);
    t.e = (hop - (0.8 * Math.sin(2 * Math.PI * hop)) / (2 * Math.PI)) / t.hops;
    const [x0, z0] = o.at ? [o.at[0], o.at[2]] : [t.from[0], t.from[2]];
    const [a, b, c] = t.from;
    if (t.path) {
      const [x, z] = t.path(t.e);
      const [i, j] = [smooth(0, 0.2, t.e), smooth(0.8, 1, t.e)];
      o.at = [
        mix(mix(a, h.x + h.k * x, i), at[0], j),
        mix(mix(b, 0, i), at[1], j),
        mix(mix(c, h.z + h.k * z, i), at[2], j),
      ];
    } else {
      const lift = Math.sin(Math.PI * t.e) * Math.min(120, 24 + t.way * 0.12);
      o.at = [mix(a, at[0], t.e), mix(b, at[1], t.e) + lift, mix(c, at[2], t.e)];
    }
    // (they look where they go, but never quite away)
    const [dx, dz] = [o.at[0] - x0, o.at[2] - z0];
    const on = Math.hypot(dx, dz);
    ease(o, "turn", on > 0.01 ? (0.9 * dx) / on : o.turn, 0.12);
  }

  private updateTail(o: Person, n: Now, at: Spot, dim: number) {
    // a trail of light on the floor shows from where to where
    if (o.trip && !o.trip.path && dim > 0.1) {
      const { since, lasts, from, e } = o.trip;
      const e0 = smooth(0, 1, (time() - since) / lasts - 0.3);
      o.tail ??= this.tail(n.dark);
      stretch(
        o.tail,
        n,
        [mix(from[0], at[0], e0), mix(from[2], at[2], e0)],
        [mix(from[0], at[0], e), mix(from[2], at[2], e)],
        e,
      );
    } else if (o.tail) o.tail.visible = false;
  }

  private figureOf(o: Person, n: Now, size: number, dim: number, glad: boolean): Someone | undefined {
    const shown = o.a * (o.shown ?? 1);
    if (dim <= 0.1 || shown <= 0.05 || !o.at) return;
    const [x, y, z] = o.at;
    const goes = !!o.trip && time() >= o.trip.since;
    const now = n.doing[o.key];
    // (they come and go with a small hop)
    const hop = 0.4 * size * Math.sin(Math.PI * o.a);
    const here = o.live && !o.trip && o.a > 0.9;
    return {
      ...{ id: o.key, figure: o.one.figure, x, y: y + hop, z, h: size * shown, dim, beat: now?.words },
      // (nobody takes out the next thing before they are there)
      act: glad ? "cheer" : goes ? "walk" : here ? actOf(o, now?.kind) : "stand",
      ...(goes && { turn: o.turn || 0.01, hops: o.trip!.hop }),
    };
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
      o.tail?.material.dispose();
    }
    for (const s of this.sparks) s.tail.material.dispose();
    this.folk.dispose();
  }
}

/** True when a thread has a blocked step and no running step. */
function zoneHeld(h: Thread) {
  let bad = false;
  for (const s of h.plot.route.steps.values()) {
    if (s.is === "run") return false;
    if (s.is === "bad") bad = true;
  }
  return bad;
}

/** A line of light from a to b, coming and going with e. */
function stretch(tail: Flat, n: Now, [x0, z0]: Point, [x1, z1]: Point, e: number) {
  tail.visible = true;
  tail.material.uniforms.c.value.set(n.P.trail);
  tail.position.set((x0 + x1) / 2, 22, (z0 + z1) / 2);
  tail.rotation.y = -Math.atan2(z1 - z0, x1 - x0);
  lay(tail, Math.max(8, Math.hypot(x1 - x0, z1 - z0)), 5, 7, 0.75 * Math.min(1, e * 6, (1 - e) * 6));
}
