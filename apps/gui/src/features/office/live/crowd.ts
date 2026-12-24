// The people of a room and what they are at, without any drawing: where each one is, turned where, in which movement.
// Lengths are those of floor.ts; times are seconds of a clock the caller gives.
import { type Doing } from "../../../design/figures";
import { type Layout } from "../floor";
import { type Seated } from "../Room";

/** How long one movement takes to turn into the next. */
export const BLEND = 0.28;
/** A desk's middle is given; the chair stands behind it. */
export const CHAIR = 0.35;

/** All of it happens at the own chair: the rows are too close to stand beside it without hiding a neighbour. */
const CLIP: Record<Doing, string> = { work: "type", free: "idle", stuck: "stuck", ask: "ask", wait: "wait" };
/** Movements of a single picture. */
const STILL = new Set(["idle"]);

export interface Person {
  name: string;
  figure: string;
  desk: readonly [number, number];
  x: number;
  y: number;
  /** Turned by this; 0 looks to the front, over the desk. */
  a: number;
  clip: string;
  since: number;
  /** The movement before, while it turns into this one. */
  before: { clip: string; since: number } | null;
}

/** What has to be drawn: every picture the screen shows, the beat of moving hands, or nothing. */
export type Need = "smooth" | "beat" | "still";

export class Crowd {
  people: Person[] = [];

  /** Who sits where and does what. Whoever was here goes on with what they were at. */
  seat(people: Seated[], layout: Layout, now: number) {
    const known = new Map(this.people.map((p) => [p.name, p]));
    this.people = people.map(({ name, figure, doing }, i) => {
      const desk = layout.plan.desks[i];
      const clip = CLIP[doing];
      const at = { name, figure, desk, x: desk[0], y: desk[1] + CHAIR, a: 0 };
      const p = known.get(name);
      // (each some way into the movement, so nobody types in step)
      if (!p) return { ...at, clip, since: now - (i * 0.37 + 1), before: null };
      if (p.clip === clip) return Object.assign(p, at);
      return Object.assign(p, at, { before: { clip: p.clip, since: p.since }, clip, since: now });
    });
  }

  step(now: number): Need {
    let need: Need = "still";
    for (const p of this.people) {
      if (p.before && now - p.since >= BLEND) p.before = null;
      if (p.before) need = "smooth";
      else if (need === "still" && !STILL.has(p.clip)) need = "beat";
    }
    return need;
  }
}
