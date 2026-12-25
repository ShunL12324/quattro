// The people of a room and what they are at, without any drawing: where each one is, turned where, in which movement.
// Lengths are those of floor.ts; times are seconds of a clock the caller gives.
import { type Doing } from "../../../design/figures";
import { type Layout, LIFT, type Plan } from "../floor";
import { type Seated } from "../Room";
import { type Act } from "./acts";

/** How long one movement takes to turn into the next. */
export const BLEND = 0.28;
/** A desk's middle is given; the chair stands behind it. */
export const CHAIR = 0.35;
/** Units a second; a round of the walking movement covers 0.54. */
const SPEED = 1.25;
/** Radians a second. */
const TURN = 11;
/** How many walk at a time, and how long somebody waits for their turn before it is old news. */
const WALKERS = 2;
const PATIENCE = 20;
const TALK = 5;
const DOORS = 0.45;

/** At the own chair: the rows are too close to stand beside it without hiding a neighbour. */
const CLIP: Record<Doing, string> = { work: "type", free: "idle", stuck: "stuck", ask: "ask", wait: "wait" };
/** Movements of a single picture. */
const STILL = new Set(["idle", "stand"]);

type Spot = readonly [x: number, y: number];

interface Step {
  clip: string;
  /** Walks along these places, … */
  way?: Spot[];
  /** … or does it on the spot for this long, turned like this. */
  dur?: number;
  face?: number;
  /** The lift is open meanwhile. */
  open?: boolean;
  /** Who listens. */
  to?: Person;
  /** Set as it begins: when, and the length walked. */
  since?: number;
  gone?: number;
}

export interface Person {
  name: string;
  figure: string;
  doing: Doing;
  /** Null for somebody on the way out, whose desk is not here any more. */
  desk: Spot | null;
  x: number;
  y: number;
  /** Turned by this; 0 looks to the front, over the desk. */
  a: number;
  clip: string;
  since: number;
  /** The movement before, while it turns into this one. */
  before: { clip: string; since: number } | null;
  /** What is left of a walk; at the own desk when there is nothing. */
  steps: Step[];
}

/** What has to be drawn: every picture the screen shows, the beat of moving hands, or nothing. */
export type Need = "smooth" | "beat" | "still";

const chair = ([x, y]: Spot): Spot => [x, y + CHAIR];
/** The aisle behind a row's chairs. */
const aisle = ([, y]: Spot) => y + 0.85;
/** The one along the open right side. */
const side = (p: Plan) => p.w - 0.15;
const door = (p: Plan): Spot => [p.w - LIFT.x, p.d - 0.29];
const cabin = (p: Plan): Spot => [p.w - LIFT.x, p.d + LIFT.d / 2];

/** From the own chair to a place in an aisle: people walk along the aisles only. */
function way(p: Plan, from: Spot, to: Spot): Spot[] {
  const beside = from[0] + 0.75;
  const here = aisle(from);
  const start: Spot[] = [chair(from), [beside, chair(from)[1]], [beside, here]];
  if (Math.abs(here - to[1]) > 0.1) start.push([side(p), here], [side(p), to[1]]);
  return [...start, to];
}

/** Cuts the corners of a way. */
function round(points: Spot[]): Spot[] {
  const out = [points[0]];
  for (let i = 1; i < points.length - 1; i++) {
    const [a, b, c] = [points[i - 1], points[i], points[i + 1]];
    for (const [far, first] of [
      [a, true],
      [c, false],
    ] as const) {
      const l = Math.hypot(far[0] - b[0], far[1] - b[1]);
      const k = Math.min(0.5, 0.18 / (l || 1));
      const cut: Spot = [b[0] + (far[0] - b[0]) * k, b[1] + (far[1] - b[1]) * k];
      if (first || l) out.push(cut);
    }
  }
  return [...out, points[points.length - 1]];
}

export class Crowd {
  people: Person[] = [];
  /** How far the lift is open, 0 to 1. */
  lift = 0;
  private plan: Plan | null = null;
  private last = 0;
  private waiting: { act: Act; since: number }[] = [];

  /** Who sits where and does what. Whoever was here goes on with what they were at; others come or leave by the lift. */
  seat(people: Seated[], { plan }: Layout, now: number) {
    const first = !this.plan;
    // (nobody watched for a while: what happened meanwhile is over)
    if (now - this.last > 1) this.settle(now);
    this.last = now;
    const known = new Map(this.people.map((p) => [p.name, p]));
    const names = new Set(people.map((p) => p.name));
    const left = this.people.filter((p) => !names.has(p.name));
    this.plan = plan;
    const seated = people.map(({ name, figure, doing }, i): Person => {
      const desk = plan.desks[i];
      let p = known.get(name);
      if (!p) {
        // another name for somebody who was here: the same face, at a time when that one is gone
        const old = left.findIndex((o) => o.desk && o.figure === figure);
        if (old >= 0) [p] = left.splice(old, 1);
      }
      const [x, y] = chair(desk);
      if (!p) {
        // (each some way into the movement, so nobody types in step)
        const since = now - (i * 0.37 + 1);
        const fresh: Person = {
          name,
          figure,
          doing,
          desk,
          x,
          y,
          a: 0,
          clip: CLIP[doing],
          since,
          before: null,
          steps: [],
        };
        return first ? fresh : this.come(fresh, now);
      }
      Object.assign(p, { name, figure, doing });
      if (!p.desk || p.desk[0] !== desk[0] || p.desk[1] !== desk[1]) {
        // a room of another size: everybody sits at once where they have their desk now
        this.stop(p);
        Object.assign(p, { desk, x, y, a: 0 });
      }
      // a question or a fault is not to be missed: whoever is on the way walks straight home
      if ((doing === "ask" || doing === "stuck") && p.steps.length) this.home(p);
      return p;
    });
    this.people = [...seated, ...left.filter((p) => this.leave(p, now))];
  }

  /** Something happened: whoever it was acts it out as soon as there is room to walk. */
  hear(act: Act, now: number) {
    this.waiting.push({ act, since: now });
  }

  private walking = () => this.people.filter((p) => p.steps.length).length;
  private play(p: Person, clip: string, now: number) {
    if (p.clip === clip) return;
    p.before = { clip: p.clip, since: p.since };
    p.clip = clip;
    p.since = now;
  }
  private stop(p: Person) {
    p.steps = [];
  }
  /** Everybody sits (or is gone) without a further step. */
  private settle(now: number) {
    this.people = this.people.filter((p) => p.desk);
    for (const p of this.people) {
      this.stop(p);
      [p.x, p.y] = chair(p.desk!);
      p.a = 0;
      p.clip = CLIP[p.doing];
      p.since = Math.min(p.since, now);
      p.before = null;
    }
    this.lift = 0;
  }
  private back(p: Person, from: Spot[]): Step {
    return { clip: "walk", way: round([[p.x, p.y], ...from]) };
  }
  private home(p: Person) {
    if (!p.desk || !this.plan) return;
    const [x, y] = [p.x, p.y];
    const near = way(this.plan, p.desk, [x, y]).reverse();
    // (already beside the own chair: no detour by the aisle)
    p.steps = [this.back(p, Math.hypot(x - p.desk[0], y - chair(p.desk)[1]) < 1 ? [chair(p.desk)] : near.slice(1))];
  }

  private come(p: Person, now: number): Person {
    const plan = this.plan!;
    if (!plan.lift || this.walking() >= WALKERS) return p;
    const at = cabin(plan);
    Object.assign(p, { x: at[0], y: at[1], clip: "stand", since: now });
    p.steps = [
      { clip: "stand", dur: DOORS, face: 0, open: true },
      { clip: "walk", way: [at, door(plan)], open: true },
      { clip: "walk", way: round(way(plan, p.desk!, door(plan)).reverse()) },
    ];
    return p;
  }
  /** Sends somebody out; false when they are simply gone. */
  private leave(p: Person, now: number) {
    const plan = this.plan!;
    if (!p.desk) return p.steps.length > 0;
    p.desk = null;
    this.stop(p);
    if (!plan.lift || this.walking() >= WALKERS || p.doing === "ask" || p.doing === "stuck") return false;
    // (from where they are, along the nearest aisle)
    const rows = [...new Set(plan.desks.map(aisle))];
    const lane = rows.reduce((a, b) => (Math.abs(b - p.y) < Math.abs(a - p.y) ? b : a));
    const x = Math.min(p.x, side(plan));
    const out = door(plan);
    [p.x, p.y] = [x, Math.min(p.y, plan.d - 0.3)];
    const ways: Spot[] = [
      [p.x, p.y],
      [x, lane],
    ];
    if (Math.abs(lane - out[1]) > 0.1) ways.push([side(plan), lane], [side(plan), out[1]]);
    p.steps = [
      { clip: "walk", way: round([...ways, out]) },
      { clip: "stand", dur: DOORS, face: Math.PI, open: true },
      { clip: "walk", way: [out, cabin(plan)], open: true },
      { clip: "stand", dur: 0.3, face: 0, open: true },
      { clip: "stand", dur: DOORS, face: 0 },
    ];
    this.play(p, "stand", now);
    return true;
  }

  /** Begins what waits, if whoever it takes is here and free to walk. */
  private begin(now: number) {
    this.waiting = this.waiting.filter(({ act: { what, who, to }, since }) => {
      if (now - since > PATIENCE) return false;
      const p = this.people.find((o) => o.name === who);
      const other = this.people.find((o) => o.name === to);
      if (!p?.desk || !other?.desk || p.steps.length || other.steps.length || this.walking() >= WALKERS) return true;
      // who has a question or is stuck stays where they can be seen
      if (p.doing === "ask" || p.doing === "stuck") return true;
      const plan = this.plan!;
      const from = p.desk[0] < other.desk[0] ? -1 : 1;
      const spot: Spot = [other.desk[0] + from * 0.72, aisle(other.desk)];
      const there = way(plan, p.desk, spot);
      const face = Math.atan2(-from * 0.72, aisle(other.desk) - chair(other.desk)[1]);
      p.steps = [
        { clip: what === "hand" ? "carry" : "walk", way: round(there) },
        what === "hand" ? { clip: "submit", dur: 2.4, face } : { clip: "talk", dur: TALK, face, to: other },
        { clip: "walk", way: round([...there].reverse()) },
      ];
      return false;
    });
  }

  step(now: number): Need {
    if (now - this.last > 1) this.settle(now);
    const dt = Math.min(0.1, Math.max(0, now - this.last));
    this.last = now;
    if (this.waiting.length) this.begin(now);
    let need: Need = this.waiting.length ? "beat" : "still";
    let open = false;
    const listens = new Map<Person, string>();
    for (const p of this.people) {
      const s = p.steps[0];
      let face = 0;
      if (s) {
        s.since ??= now;
        this.play(p, s.clip, now);
        open ||= !!s.open;
        if (s.way) {
          s.gone = (s.gone ?? 0) + dt * SPEED;
          face = this.along(p, s.way, s.gone);
        } else {
          face = s.face ?? p.a;
          if (now - s.since >= s.dur!) p.steps.shift();
          else if (s.to) listens.set(s.to, p.x < s.to.x ? "listen-left" : "listen-right");
        }
      }
      const d = Math.atan2(Math.sin(face - p.a), Math.cos(face - p.a));
      p.a = Math.abs(d) < 0.01 ? face : p.a + Math.max(-TURN * dt, Math.min(TURN * dt, d));
      if (s || p.a !== face) need = "smooth";
    }
    // whoever left by the lift is gone when its doors are shut
    this.people = this.people.filter((p) => p.desk || p.steps.length);
    for (const p of this.people) {
      if (!p.steps.length) {
        // (a question or a fault goes before a colleague)
        const free = p.doing !== "ask" && p.doing !== "stuck";
        this.play(p, (free && listens.get(p)) || CLIP[p.doing], now);
      }
      if (p.before && now - p.since >= BLEND) p.before = null;
      if (p.before) need = "smooth";
      else if (need === "still" && !STILL.has(p.clip)) need = "beat";
    }
    const to = Number(open);
    if (this.lift !== to) {
      this.lift += Math.max(-dt * 2.6, Math.min(dt * 2.6, to - this.lift));
      need = "smooth";
    }
    return need;
  }

  /** Puts somebody so far along a way; at its end the step is done. Returns where they look. */
  private along(p: Person, points: Spot[], gone: number) {
    let rest = gone;
    let face = p.a;
    for (let i = 1; i < points.length; i++) {
      const [a, b] = [points[i - 1], points[i]];
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (l) face = Math.atan2(b[0] - a[0], a[1] - b[1]);
      const k = l ? Math.min(1, rest / l) : 1;
      p.x = a[0] + (b[0] - a[0]) * k;
      p.y = a[1] + (b[1] - a[1]) * k;
      if (k < 1) return face;
      rest -= l;
    }
    p.steps.shift();
    return face;
  }
}
