// One thread's map in the picture: its steps, the paths between them, and the goal, on the way to where plan.ts puts
// them. Everything is measured in the map's own units; where the map lies and how large it is says its group.
import { type Color, Group, type Scene, type Texture } from "three";

import { clamp, mix } from "./camera";
import type { Palette } from "./glass";
import { ease, put } from "./motion";
import { GOAL, type Is, type Node, PAST, type Plan, pointsOf, type Route, type Step, type Way } from "./plan";
import { Goal, Path, type Point, rounded, type RoutePalette, type State, Step as Stone } from "./route";
import type { Lamp } from "./shaders";
import type { Thread } from "./things";

const LOOKS: Record<Is, State> = {
  done: "done",
  run: "works",
  handed: "handed",
  wait: "waits",
  free: "ready",
  bad: "blocked",
  ask: "asks",
};
/** How wide the goal is at least, in pixels. */
const RING = 34;
const PARTS = 96;
/** The same way in equal parts: so one can become another. */
function parts(points: Point[]): Point[] {
  const far = [0];
  for (let i = 1; i < points.length; i++)
    far.push(far[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]));
  let i = 1;
  return Array.from({ length: PARTS + 1 }, (_, j): Point => {
    const at = (far[far.length - 1] * j) / PARTS;
    while (i < points.length - 1 && far[i] < at) i++;
    return blend(points[i - 1], points[i], clamp((at - far[i - 1]) / (far[i] - far[i - 1] || 1), 0, 1));
  });
}
const blend = (a: Point, b: Point, k: number): Point => [mix(a[0], b[0], k), mix(a[1], b[1], k)];

/** A step where it is now. */
export interface Block {
  kind: "job";
  id: number;
  h: Thread;
  job: Step;
  n: Node;
  /** It goes into the stone of the finished ones. */
  out: boolean;
  a: number;
  x: number;
  z: number;
  k: number;
  core?: number;
  gold?: number;
  level?: number;
  hot?: number;
  is: Partial<Record<State, number>>;
  look: Stone;
}
interface Line {
  way: Way;
  corners: string;
  to: Point[];
  from: Point[];
  exact: Point[];
  k: number;
  a: number;
  fill?: number;
  holds?: number;
  look: Path;
}

export class Plot {
  readonly g = new Group();
  readonly steps = new Map<number, Block>();
  private lines = new Map<string, Line>();
  route!: Route;
  plan!: Plan;
  end?: { look: Goal; x: number; z: number; level?: number };

  constructor(
    scene: Scene,
    private env: Texture,
  ) {
    scene.add(this.g);
  }

  set(h: Thread, route: Route, plan: Plan) {
    const first = !this.route;
    [this.route, this.plan] = [route, plan];
    for (const [id, job] of route.steps) {
      const n = plan.nodes.get(id)!;
      let o = this.steps.get(id);
      if (!o) {
        // (one that was in the stone comes out of it)
        const { x, z } = (route.old.has(id) && this.steps.get(PAST)) || n;
        o = {
          ...{
            kind: "job",
            id,
            h,
            job,
            n,
            out: false,
            a: first ? 1 : 0,
            x,
            z,
            k: n.k,
            is: {},
          },
          look: new Stone(this.env),
        };
        this.g.add(o.look.g);
        this.steps.set(id, o);
      }
      Object.assign(o, { h, job, n, out: false });
    }
    const past = plan.nodes.get(PAST);
    for (const [id, o] of this.steps)
      if (!route.steps.has(id)) {
        if (past && route.old.has(id)) o.n = { ...past, big: false };
        o.out = true;
      }
    const { x, z } = plan.nodes.get(GOAL) ?? { x: 0, z: 0 };
    if (route.goal && !this.end) {
      this.end = { look: new Goal(this.env), x, z };
      this.g.add(this.end.look.g);
    }
    const keys = new Set(route.ways.map((e) => e.key));
    for (const way of route.ways) {
      const exact = rounded(plan.ways.get(way.key)!, 24);
      const corners = String(exact);
      const p = this.lines.get(way.key);
      if (!p) {
        const to = parts(exact);
        const look = new Path(exact);
        this.g.add(look.mesh);
        this.lines.set(way.key, { way, corners, to, from: to, exact, k: 1, a: first ? 1 : 0, look });
        continue;
      }
      p.way = way;
      if (corners === p.corners) continue;
      const from = p.to.map((c, i) => blend(p.from[i], c, p.k));
      Object.assign(p, { corners, exact, from, to: parts(exact) });
      put(p, "k", 0);
    }
    for (const [key, p] of this.lines)
      if (!keys.has(key)) {
        p.look.dispose();
        this.lines.delete(key);
      }
  }
  /** The path between two steps, for somebody who walks along it: a point for each part of the way 0..1. */
  between(a: number, b: number): ((t: number) => Point) | undefined {
    const p = this.lines.get(`${a}>${b}`);
    return (
      p &&
      ((t) => {
        const i = Math.min(PARTS - 1, Math.floor(t * PARTS));
        return blend(p.to[i], p.to[i + 1], t * PARTS - i);
      })
    );
  }

  /** Some points of the paths that are drawn strong: words keep clear of them. */
  strong(): Point[] {
    return [...this.lines.values()]
      .filter((p) => p.way.hot || p.way.full)
      .flatMap((p) => p.to.filter((_, i) => i % 2 === 0));
  }

  /** `dim`: how clear it is; `px`: units of the map for one pixel. Gives the lights in it. */
  draw(dim: number, px: number, hovered: unknown, P: Palette, R: RoutePalette, fog: Color): Lamp[] {
    const lamps: Lamp[] = [];
    this.g.visible = dim > 0.02;
    for (const o of this.steps.values()) {
      const { n } = o;
      // (on its way into the stone it is gone before it is seen beside the path)
      ease(o, "a", o.out ? 0 : 1, o.out ? 0.06 : 0.2);
      if (o.out && o.a < 0.02) {
        o.look.dispose();
        this.steps.delete(o.id);
        continue;
      }
      for (const k of ["x", "z", "k"] as const) ease(o, k, n[k], 0.24);
      const { is } = o.job;
      for (const [k, name] of Object.entries(LOOKS)) ease(o.is, name, is === k ? 1 : 0, 0.2);
      const core = ease(o, "core", is === "run" || is === "ask" ? 1 : 0, 0.2);
      const gold = ease(o, "gold", is === "ask" ? 1 : 0, 0.2);
      const points = pointsOf(o.job);
      const level = ease(o, "level", points ? points.done / points.total : 1, 0.3);
      const hot = ease(o, "hot", hovered === o ? 1 : 0, 0.1);
      o.look.draw({ x: o.x, z: o.z, size: o.k, is: o.is, level, a: o.a, dim, hot, px }, P, R, fog);
      if (core > 0.02) lamps.push({ x: o.x, z: o.z, on: 0.8 * core * dim, gold });
    }
    const { end, route } = this;
    const n = this.plan.nodes.get(GOAL);
    if (end) end.look.g.visible = !!n;
    if (end && n) {
      for (const k of ["x", "z"] as const) ease(end, k, n[k], 0.24);
      const fill = ease(end, "level", route.total ? route.done / route.total : 0, 0.3);
      // (from far its ring says how far the thread is: it is never too small to be read, and grows away from the steps)
      const k = Math.max(n.k, (RING * px) / 138);
      end.look.draw({ x: end.x, z: end.z - (k - n.k) * 50, fill, holds: 0, a: 1, px: px / k }, P, R, fog, dim);
      end.look.g.scale.setScalar(k);
    }
    for (const p of this.lines.values()) {
      ease(p, "a", 1, 0.3);
      if (p.k < 1) {
        ease(p, "k", 1, 0.24);
        p.look.set(p.k < 1 ? p.to.map((c, i) => blend(p.from[i], c, p.k)) : p.exact);
      }
      const fill = ease(p, "fill", p.way.full ? 1 : 0, 0.45);
      const holds = ease(p, "holds", p.way.hot ? 1 : 0, 0.2);
      p.look.draw({ fill, holds, a: dim * p.a, px }, R, fog);
    }
    return lamps;
  }

  dispose() {
    for (const o of this.steps.values()) o.look.dispose();
    for (const p of this.lines.values()) p.look.dispose();
    this.end?.look.dispose();
    this.g.removeFromParent();
  }
}
