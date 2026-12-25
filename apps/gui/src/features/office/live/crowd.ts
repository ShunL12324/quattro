// The people of a room and what they are at, without any drawing: where each one is, turned where, doing what. How
// that looks is life.ts.
// Lengths are those of floor.ts; times are seconds of a clock the caller gives.
import { type Doing } from "../../../design/figures";
import { type Layout, LIFT, type Plan } from "../floor";
import { type Seated } from "../Room";
import { type Act } from "./acts";
import { callClip, PICK, PUT } from "./life";

/** A desk's middle is given; the chair stands behind it. */
export const CHAIR = 0.35;
/** Units a second, and how soon somebody is that fast (units a second, each second). */
export const SPEED = 1.25;
const START = 3.2;
/** Radians a second at most, and how softly a turn ends. */
const TURN = 7;
const SETTLE = 11;
/** Up from the chair before the first step. */
const RISE = 0.45;
/** How many walk at a time, and how long somebody waits for their turn before it is old news. */
const WALKERS = 2;
const PATIENCE = 20;
/** So many calls are acted out at a time, by so many people together; the others only have their sign. */
const CALLS = 3;
const CALLERS = 8;
/** So many meet in one call, and there are signs for so many calls. */
const MEETING = 5;
export const SIGNS = 6;
/** How long one speaks, at least and at most, and how long a call lasts altogether however much is said. */
const SPEAKS = [2, 3.4] as const;
const LONGEST = 30;
/** A sign comes and goes in this time. */
const FADE = 0.3;
const DOORS = 0.45;

/** At the own chair: the rows are too close to stand beside it without hiding a neighbour. */
const CLIP: Record<Doing, string> = { work: "type", free: "idle", stuck: "stuck", ask: "ask", wait: "wait" };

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
  /** Set as it begins: when, and the length walked. */
  since?: number;
  gone?: number;
  /** How long the way is. */
  long?: number;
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
  /** How far they have come on their feet, and how fast they are now. */
  walked: number;
  speed: number;
  /** What is left of a walk; at the own desk when there is nothing. */
  steps: Step[];
}

/** Some of the people talk to each other, each at the own desk: two by phone, more with headsets. */
interface Call {
  sign: number;
  people: Person[];
  /** When each of them took it up. */
  since: Map<Person, number>;
  began: number;
  until: number;
  /** Acted out, or only shown by the sign. */
  moves: boolean;
  set: boolean;
  /** Who speaks, who did before, since when and until when. */
  says: Person;
  said: Person | null;
  from: number;
  next: number;
}
/** What hangs over somebody in a call: all of one call have the same. */
export interface Sign {
  who: Person;
  sign: number;
  set: boolean;
  /** How visible, and how far they are the one who speaks: 0 to 1. */
  seen: number;
  says: number;
}

const calm = (p: Person) => p.doing !== "ask" && p.doing !== "stuck";
const part = (t: number) => Math.min(1, Math.max(0, t));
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
  private calls: Call[] = [];

  /** Who sits where and does what. Whoever was here goes on with what they were at; others come or leave by the lift. */
  seat(people: Seated[], { plan }: Layout, now: number) {
    const first = !this.plan;
    // (nobody watched for a while: what happened meanwhile is over)
    if (now - this.last > 1) this.settle();
    this.last = now;
    const known = new Map(this.people.map((p) => [p.name, p]));
    const names = new Set(people.map((p) => p.name));
    const left = this.people.filter((p) => !names.has(p.name));
    this.plan = plan;
    const comers: Person[] = [];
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
        const fresh: Person = {
          name,
          figure,
          doing,
          desk,
          x,
          y,
          a: 0,
          clip: CLIP[doing],
          walked: 0,
          speed: 0,
          steps: [],
        };
        if (!first && this.come(fresh, comers.length)) comers.push(fresh);
        return fresh;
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
    this.people = [...seated, ...left.filter((p) => this.leave(p, comers.length))];
  }

  /** Something happened: whoever it was acts it out as soon as they are free for it. */
  hear(act: Act, now: number) {
    this.waiting.push({ act, since: now });
  }

  private walking = () => this.people.filter((p) => p.steps.length).length;
  /** At a desk of the room, but not there now. */
  away = () => this.people.filter((p) => p.desk && p.steps.length).map((p) => p.name);
  private stop(p: Person) {
    p.steps = [];
  }
  /** Everybody sits (or is gone) without a further step. */
  private settle() {
    this.calls = [];
    this.people = this.people.filter((p) => p.desk);
    for (const p of this.people) {
      this.stop(p);
      [p.x, p.y] = chair(p.desk!);
      p.a = 0;
      p.clip = CLIP[p.doing];
      p.speed = 0;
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

  /** Lets somebody come in; false when they are simply here. The lift brings one at a time. */
  private come(p: Person, others: number): boolean {
    const plan = this.plan!;
    const full = others > 0 || this.people.some((o) => o.steps.some((s) => s.open)) || this.walking() >= WALKERS;
    if (!plan.lift || full || p.doing === "ask" || p.doing === "stuck") return false;
    const at = cabin(plan);
    Object.assign(p, { x: at[0], y: at[1], clip: "stand" });
    p.steps = [
      { clip: "stand", dur: DOORS, face: 0, open: true },
      { clip: "walk", way: [at, door(plan)], open: true },
      { clip: "walk", way: round(way(plan, p.desk!, door(plan)).reverse()) },
    ];
    return true;
  }
  /** Sends somebody out; false when they are simply gone. */
  private leave(p: Person, comers: number) {
    const plan = this.plan!;
    if (!p.desk) return p.steps.length > 0;
    p.desk = null;
    this.stop(p);
    const full = this.walking() + comers >= WALKERS;
    if (!plan.lift || full || p.doing === "ask" || p.doing === "stuck") return false;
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
    p.clip = "stand";
    return true;
  }

  private callOf = (p: Person) => this.calls.find((c) => c.people.includes(p));

  /** Calls them, or takes them into the call one of them is in; false when that has to wait. */
  private call(all: Person[], now: number): boolean {
    const running = [...new Set(all.flatMap((p) => this.callOf(p) ?? []))];
    if (running.length > 1) return false;
    let [c] = running;
    const people = [...new Set([...(c?.people ?? []), ...all])];
    if (people.length > MEETING) return false;
    if (!c) {
      const sign = Array.from({ length: SIGNS }, (_, i) => (this.signed + i) % SIGNS).find((i) =>
        this.calls.every((o) => o.sign !== i),
      );
      if (sign === undefined) return false;
      this.signed = sign + 1;
      const acted = this.calls.filter((o) => o.moves);
      const moves = acted.length < CALLS && acted.reduce((n, o) => n + o.people.length, 0) + people.length <= CALLERS;
      const fresh = { sign, moves, people, set: false, since: new Map<Person, number>(), began: now, until: now };
      c = { ...fresh, says: all[0], said: null, from: now, next: 0 };
      this.calls.push(c);
    }
    // (whoever is putting the phone away picks it up again; for a third one all change to headsets)
    const anew = now > c.until - PUT || c.set !== people.length > 2;
    for (const p of people) if (anew || !c.since.has(p)) c.since.set(p, now);
    c.people = people;
    c.set = people.length > 2;
    if (anew) c.next = now + PICK + this.breath();
    c.until = Math.max(c.until, Math.min(c.began + LONGEST, now + PICK + PUT + Math.max(3, people.length) * 2.7));
    return true;
  }
  private signed = 0;
  private spoken = 0;
  private breath = () => SPEAKS[0] + (SPEAKS[1] - SPEAKS[0]) * ((++this.spoken * 0.618) % 1);

  /** Lets the calls go on: who speaks now, and which are over. */
  private listen(now: number) {
    this.calls = this.calls.filter((c) => {
      const here = c.people.filter((p) => p.desk && !p.steps.length && this.people.includes(p));
      if (here.length < c.people.length) {
        c.people = here;
        // (the last one there puts the phone away)
        if (here.length < 2) c.until = Math.min(c.until, now + PUT);
      }
      if (now >= c.until || !here.length) return false;
      if (now >= c.next || !here.includes(c.says)) {
        c.said = c.says;
        c.says = here[(here.indexOf(c.says) + 1) % here.length];
        c.from = now;
        c.next = now + this.breath();
      }
      return true;
    });
  }
  /** What somebody does in their call; null for who only has its sign. */
  private inCall(p: Person, now: number): string | null {
    const c = this.callOf(p);
    if (!c?.moves || !calm(p)) return null;
    const thing = c.set ? "headset" : "phone";
    if (now > c.until - PUT) return `${thing} ${c.set ? "off" : "down"}`;
    if (now < c.since.get(p)! + PICK) return `${thing} ${c.set ? "on" : "up"}`;
    const says = c.says === p;
    // (who speaks to several looks at the one who spoke before)
    const to = says
      ? c.said && c.said !== p && c.people.includes(c.said)
        ? c.said
        : c.people.find((o) => o !== p)
      : c.says;
    return callClip(c.set, says, Math.sign(Math.round((to ?? p).x - p.x)) as -1 | 0 | 1);
  }
  /** The signs over all who are in a call now. */
  signs(now: number): Sign[] {
    return this.calls.flatMap((c) =>
      c.people.map((who) => {
        const turned = part((now - c.from) / FADE);
        return {
          who,
          sign: c.sign,
          set: c.set,
          seen:
            part((now - c.since.get(who)!) / FADE + Number(c.since.get(who)! > c.began)) * part((c.until - now) / FADE),
          says: who === c.says ? turned : who === c.said ? 1 - turned : 0,
        };
      }),
    );
  }

  /** Begins what waits, if whoever it takes is here and free. */
  private begin(now: number) {
    this.waiting = this.waiting.filter(({ act: { what, who, to }, since }) => {
      if (now - since > PATIENCE) return false;
      const p = this.people.find((o) => o.name === who);
      if (!p?.desk || p.steps.length) return true;
      if (what === "discuss") {
        const others = to.flatMap((name) => this.people.filter((o) => o.name === name && o.desk && !o.steps.length));
        return !others.length || !this.call([p, ...others.slice(0, MEETING - 1)], now);
      }
      const other = this.people.find((o) => o.name === to[0]);
      if (!other?.desk || other.steps.length || this.callOf(p) || this.walking() >= WALKERS) return true;
      // who has a question or is stuck stays where they can be seen
      if (!calm(p)) return true;
      const plan = this.plan!;
      // (beside the last desk of a row there is room, and nobody sits in front)
      const last = plan.desks.every(([x]) => x <= other.desk![0]);
      const from = p.desk[0] < other.desk[0] && !last ? -1 : 1;
      const spot: Spot = [other.desk[0] + from * 0.72, aisle(other.desk)];
      const there = way(plan, p.desk, spot);
      const face = Math.atan2(-from * 0.72, aisle(other.desk) - chair(other.desk)[1]);
      p.steps = [
        { clip: "stand", dur: RISE },
        { clip: "carry", way: round(there) },
        { clip: "submit", dur: 2.4, face },
        { clip: "walk", way: round([...there].reverse()) },
      ];
      return false;
    });
  }

  step(now: number) {
    if (now - this.last > 1) this.settle();
    const dt = Math.min(0.1, Math.max(0, now - this.last));
    this.last = now;
    if (this.waiting.length) this.begin(now);
    if (this.calls.length) this.listen(now);
    let open = false;
    for (const p of this.people) {
      const s = p.steps[0];
      let face = 0;
      if (s) {
        s.since ??= now;
        p.clip = s.clip;
        open ||= !!s.open;
        if (s.way) {
          s.long ??= s.way.reduce((n, b, i, w) => (i ? n + Math.hypot(b[0] - w[i - 1][0], b[1] - w[i - 1][1]) : 0), 0);
          // (nobody starts or stops from one moment to the next)
          const left = Math.max(0, s.long - (s.gone ?? 0));
          p.speed = Math.min(SPEED, p.speed + START * dt, Math.sqrt(2 * START * left) + 0.12);
          s.gone = (s.gone ?? 0) + p.speed * dt;
          p.walked += p.speed * dt;
          face = this.along(p, s.way, s.gone);
        } else {
          p.speed = 0;
          face = s.face ?? p.a;
          if (now - s.since >= s.dur!) p.steps.shift();
        }
      }
      const d = Math.atan2(Math.sin(face - p.a), Math.cos(face - p.a));
      const turn = d * (1 - Math.exp(-SETTLE * dt));
      p.a = Math.abs(d) < 0.004 ? face : p.a + Math.max(-TURN * dt, Math.min(TURN * dt, turn));
    }
    // whoever left by the lift is gone when its doors are shut
    this.people = this.people.filter((p) => p.desk || p.steps.length);
    for (const p of this.people) {
      if (p.steps.length) continue;
      p.speed = 0;
      // (a question or a fault goes before a colleague)
      p.clip = this.inCall(p, now) ?? CLIP[p.doing];
    }
    const to = Number(open);
    this.lift += Math.max(-dt * 2.6, Math.min(dt * 2.6, to - this.lift));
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
