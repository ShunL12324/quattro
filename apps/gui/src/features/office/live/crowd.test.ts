import { describe, expect, it } from "vitest";

import { type Doing } from "../../../design/figures";
import { layoutFor } from "../floor";
import { type Act } from "./acts";
import { BLEND, CHAIR, Crowd } from "./crowd";

const FACES = ["lin", "bo", "chen", "dawei", "fang", "hao"];
const people = (...doing: (Doing | null)[]) =>
  doing.flatMap((d, i) => (d ? [{ name: `p${i}`, figure: FACES[i], doing: d }] : []));
const talk = (who: string, to: string): Act => ({ what: "discuss", who, to });
const room = (n: number) => layoutFor(n, true);

/** Lets time pass; returns the most who walked at once, and everything anybody was seen doing. */
function run(crowd: Crowd, from: number, seconds: number) {
  let most = 0;
  const clips = new Map<string, Set<string>>();
  let need = crowd.step(from);
  for (let t = from; t <= from + seconds; t += 1 / 60) {
    need = crowd.step(t);
    most = Math.max(most, crowd.people.filter((p) => p.steps.length).length);
    for (const p of crowd.people) clips.set(p.name, (clips.get(p.name) ?? new Set()).add(p.clip));
  }
  return { most, clips, need };
}
const seatedAt = (crowd: Crowd) => crowd.people.every((p) => p.x === p.desk![0] && p.y === p.desk![1] + CHAIR && !p.a);

describe("a crowd", () => {
  it("is drawn only as often as something moves", () => {
    const crowd = new Crowd();
    crowd.seat(people("free", "free"), room(2), 10);
    expect(crowd.step(10)).toBe("still");
    crowd.seat(people("free", "work"), room(2), 11);
    expect(crowd.step(11)).toBe("smooth");
    expect(crowd.step(11 + BLEND + 0.01)).toBe("beat");
    crowd.seat(people("free", "free"), room(2), 12);
    expect(crowd.step(12)).toBe("smooth");
    expect(crowd.step(12 + BLEND + 0.01)).toBe("still");
  });

  it("sits down who is here when the room is opened; nobody walks in", () => {
    const crowd = new Crowd();
    crowd.seat(people("work", "free", "ask"), room(3), 0);
    expect(run(crowd, 0, 1).most).toBe(0);
  });

  it("walks to a colleague who listens, and back to the own chair, also after a quiet time", () => {
    const crowd = new Crowd();
    crowd.seat(people("free", "free", "free", "free", "free"), room(5), 0);
    crowd.step(0);
    crowd.hear(talk("p0", "p4"), 100);
    const { clips } = run(crowd, 100, 25);
    expect([...clips.get("p0")!]).toEqual(expect.arrayContaining(["walk", "talk", "idle"]));
    expect([...clips.get("p4")!].some((c) => c.startsWith("listen"))).toBe(true);
    expect(seatedAt(crowd)).toBe(true);
    expect(crowd.step(126)).toBe("still");
  });

  it("carries handed-in work to the lead", () => {
    const crowd = new Crowd();
    crowd.seat(people("free", "free"), room(2), 0);
    crowd.hear({ what: "hand", who: "p1", to: "p0" }, 0);
    expect([...run(crowd, 0, 15).clips.get("p1")!]).toEqual(expect.arrayContaining(["carry", "submit", "walk"]));
    expect(seatedAt(crowd)).toBe(true);
  });

  it("lets two walk at a time, and forgets what waited too long", () => {
    const crowd = new Crowd();
    crowd.seat(people("free", "free", "free", "free", "free", "free"), room(6), 0);
    for (const [a, b] of [
      ["p0", "p5"],
      ["p1", "p4"],
      ["p2", "p3"],
    ])
      crowd.hear(talk(a, b), 0);
    expect(run(crowd, 0, 60).most).toBe(2);
    expect(seatedAt(crowd)).toBe(true);
  });

  it("keeps who has a question or is stuck at the desk, and calls them home from a walk", () => {
    const crowd = new Crowd();
    crowd.seat(people("ask", "stuck", "free"), room(3), 0);
    crowd.hear(talk("p0", "p2"), 0);
    crowd.hear(talk("p1", "p2"), 0);
    expect(run(crowd, 0, 5).most).toBe(0);
    crowd.seat(people("free", "stuck", "free"), room(3), 6);
    run(crowd, 6, 2);
    expect(crowd.people[0].steps.length).toBeGreaterThan(0);
    crowd.seat(people("ask", "stuck", "free"), room(3), 8.1);
    run(crowd, 8.1, 6);
    expect(crowd.people[0].clip).toBe("ask");
    expect(seatedAt(crowd)).toBe(true);
  });

  it("brings somebody new in by the lift, and lets somebody out by it", () => {
    const crowd = new Crowd();
    crowd.seat(people("work", "work"), room(2), 0);
    run(crowd, 0, 2);
    crowd.seat(people("work", "work", "work"), room(3), 2);
    crowd.step(2.01);
    expect(crowd.people[2].y).toBeGreaterThan(room(3).plan.d);
    run(crowd, 2.02, 0.5);
    expect(crowd.lift).toBeGreaterThan(0.5);
    run(crowd, 2.6, 15);
    expect(seatedAt(crowd)).toBe(true);
    expect(crowd.lift).toBe(0);
    crowd.seat(people("work", null, "work"), room(2), 18);
    expect(crowd.people.map((p) => p.name)).toEqual(["p0", "p2", "p1"]);
    run(crowd, 18, 15);
    expect(crowd.people.map((p) => p.name)).toEqual(["p0", "p2"]);
    expect(crowd.lift).toBe(0);
  });

  it("keeps everybody on the floor and in the aisles", () => {
    for (const n of [2, 5, 9, 12, 20]) {
      const crowd = new Crowd();
      const layout = room(n);
      const all = Array.from({ length: n }, (_, i) => ({ name: `p${i}`, figure: "bo", doing: "free" as const }));
      crowd.seat(all, layout, 0);
      crowd.hear(talk("p0", `p${n - 1}`), 0);
      for (let t = 0; t < 40; t += 1 / 60) {
        crowd.step(t);
        const { x, y } = crowd.people[0];
        expect(x).toBeGreaterThan(0);
        expect(x).toBeLessThan(layout.plan.w);
        expect(y).toBeGreaterThan(0);
        expect(y).toBeLessThan(layout.plan.d);
        // (never across a desk: they are about 1.2 by 0.6)
        for (const [dx, dy] of layout.plan.desks) expect(Math.abs(x - dx) < 0.6 && Math.abs(y - dy) < 0.28).toBe(false);
      }
    }
  });

  it("goes on when nobody watched for a while: everybody sits", () => {
    const crowd = new Crowd();
    crowd.seat(people("free", "free"), room(2), 0);
    crowd.hear(talk("p0", "p1"), 0);
    run(crowd, 0, 2);
    expect(crowd.people[0].steps.length).toBeGreaterThan(0);
    crowd.step(60);
    expect(seatedAt(crowd)).toBe(true);
  });

  it("takes another name for the same person", () => {
    const crowd = new Crowd();
    crowd.seat(people("free", "free"), room(2), 0);
    const [first] = crowd.people;
    crowd.seat([{ name: "new", figure: "lin", doing: "free" }, ...people(null, "free")], room(2), 0.5);
    expect(crowd.people[0]).toBe(first);
    expect(run(crowd, 0.5, 1).most).toBe(0);
  });
});
