import { describe, expect, it } from "vitest";

import { type Doing } from "../../../design/figures";
import { layoutFor } from "../floor";
import { type Act } from "./acts";
import { CHAIR, Crowd } from "./crowd";

const FACES = ["lin", "bo", "chen", "dawei", "fang", "hao"];
const people = (...doing: (Doing | null)[]) =>
  doing.flatMap((d, i) => (d ? [{ name: `p${i}`, figure: FACES[i], doing: d }] : []));
const talk = (who: string, ...to: string[]): Act => ({ what: "discuss", who, to });
const hand = (who: string, to: string): Act => ({ what: "hand", who, to: [to] });
const room = (n: number) => layoutFor(n, true);

/** Lets time pass; returns the most who walked at once, and everything anybody was seen doing. */
function run(crowd: Crowd, from: number, seconds: number) {
  let most = 0;
  const clips = new Map<string, Set<string>>();
  crowd.step(from);
  for (let t = from; t <= from + seconds; t += 1 / 60) {
    crowd.step(t);
    most = Math.max(most, crowd.people.filter((p) => p.steps.length).length);
    for (const p of crowd.people) clips.set(p.name, (clips.get(p.name) ?? new Set()).add(p.clip));
  }
  return { most, clips };
}
const seatedAt = (crowd: Crowd) => crowd.people.every((p) => p.x === p.desk![0] && p.y === p.desk![1] + CHAIR && !p.a);

describe("a crowd", () => {
  it("sits down who is here when the room is opened; nobody walks in", () => {
    const crowd = new Crowd();
    crowd.seat(people("work", "free", "ask"), room(3), 0);
    expect(run(crowd, 0, 1).most).toBe(0);
  });

  it("calls a colleague by phone: both pick up and put down together, speak in turn and stay at their desks", () => {
    const crowd = new Crowd();
    crowd.seat(people("free", "work", "free", "free", "wait"), room(5), 0);
    crowd.step(0);
    crowd.hear(talk("p0", "p4"), 100);
    let spoke = 0;
    const said = new Set<string>();
    for (let t = 100; t < 125; t += 1 / 60) {
      crowd.step(t);
      const [a, b] = [crowd.people[0], crowd.people[4]];
      expect(a.steps.length + b.steps.length).toBe(0);
      for (const clip of ["phone up", "phone down"]) expect(a.clip === clip).toBe(b.clip === clip);
      const says = [a, b].filter((p) => p.clip.startsWith("phone says"));
      expect(says.length).toBeLessThan(2);
      if (says.length) {
        spoke++;
        said.add(says[0].name);
        expect([a, b].filter((p) => p.clip.startsWith("phone hears")).length).toBe(1);
        expect(new Set(crowd.signs(t).map((s) => s.sign)).size).toBe(1);
      }
    }
    expect(spoke / 60).toBeGreaterThan(5);
    expect(said.size).toBe(2);
    expect(crowd.signs(125)).toEqual([]);
    expect(crowd.people.map((p) => p.clip)).toEqual(["idle", "type", "idle", "idle", "wait"]);
  });

  it("changes to headsets when a third one joins, and everybody speaks", () => {
    const crowd = new Crowd();
    crowd.seat(people("free", "work", "free", "free"), room(4), 0);
    crowd.hear(talk("p0", "p1"), 0);
    expect(run(crowd, 0, 4).clips.get("p2")).toEqual(new Set(["idle"]));
    crowd.hear(talk("p1", "p2"), 4);
    const { clips } = run(crowd, 4.02, 25);
    for (const who of ["p0", "p1", "p2"]) {
      expect(clips.get(who)).toContain("headset on");
      expect(clips.get(who)).toContain("headset off");
      expect([...clips.get(who)!].some((c) => c.startsWith("headset says"))).toBe(true);
    }
    expect(clips.get("p3")).toEqual(new Set(["idle"]));
  });

  it("acts out a few calls at most; the others have their sign, each its own", () => {
    const crowd = new Crowd();
    const n = 40;
    const all = Array.from({ length: n }, (_, i) => ({ name: `p${i}`, figure: "bo", doing: "work" as const }));
    crowd.seat(all, room(n), 0);
    for (let i = 0; i < 10; i += 2) crowd.hear(talk(`p${i}`, `p${i + 1}`), 0);
    crowd.step(0.01);
    crowd.step(1);
    expect(crowd.people.filter((p) => p.clip !== "type").length).toBe(6);
    expect(crowd.signs(1).length).toBe(10);
    expect(new Set(crowd.signs(1).map((s) => s.sign)).size).toBe(5);
    expect(run(crowd, 1, 30).most).toBe(0);
    expect(crowd.signs(31)).toEqual([]);
  });

  it("carries handed-in work to the lead", () => {
    const crowd = new Crowd();
    crowd.seat(people("free", "free"), room(2), 0);
    crowd.hear(hand("p1", "p0"), 0);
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
      crowd.hear(hand(a, b), 0);
    expect(run(crowd, 0, 60).most).toBe(2);
    expect(seatedAt(crowd)).toBe(true);
  });

  it("keeps who has a question or is stuck at the desk, and calls them home from a walk", () => {
    const crowd = new Crowd();
    crowd.seat(people("ask", "stuck", "free"), room(3), 0);
    crowd.hear(hand("p0", "p2"), 0);
    crowd.hear(hand("p1", "p2"), 0);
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

  it("lets one of several who come at once use the lift; the others, and who has a question, are simply here", () => {
    const crowd = new Crowd();
    crowd.seat(people("work"), room(1), 0);
    crowd.step(0);
    crowd.seat(people("work", "ask", "free", "stuck", "free", "free"), room(6), 0.1);
    crowd.step(0.2);
    expect(crowd.away()).toEqual(["p2"]);
    expect(crowd.people[1].clip).toBe("ask");
    expect(run(crowd, 0.3, 15).most).toBe(1);
    expect(crowd.away()).toEqual([]);
    expect(seatedAt(crowd)).toBe(true);
  });

  it("keeps everybody on the floor and in the aisles", () => {
    for (const n of [2, 5, 9, 12, 20]) {
      const crowd = new Crowd();
      const layout = room(n);
      const all = Array.from({ length: n }, (_, i) => ({ name: `p${i}`, figure: "bo", doing: "free" as const }));
      crowd.seat(all, layout, 0);
      crowd.hear(hand("p0", `p${n - 1}`), 0);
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
    crowd.hear(hand("p0", "p1"), 0);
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
