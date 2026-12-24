import { describe, expect, it } from "vitest";

import { type Doing } from "../../../design/figures";
import { layoutFor } from "../floor";
import { BLEND, Crowd } from "./crowd";

const people = (...doing: Doing[]) => doing.map((d, i) => ({ name: `p${i}`, figure: "lin", doing: d }));

describe("a crowd", () => {
  it("is drawn only as often as something moves", () => {
    const crowd = new Crowd();
    crowd.seat(people("free", "free"), layoutFor(2), 10);
    expect(crowd.step(10)).toBe("still");
    crowd.seat(people("free", "work"), layoutFor(2), 11);
    expect(crowd.step(11)).toBe("smooth");
    expect(crowd.step(11 + BLEND + 0.01)).toBe("beat");
    crowd.seat(people("free", "free"), layoutFor(2), 12);
    expect(crowd.step(12)).toBe("smooth");
    expect(crowd.step(12 + BLEND + 0.01)).toBe("still");
  });

  it("goes on with whoever was there, also at another desk", () => {
    const crowd = new Crowd();
    crowd.seat(people("work", "free"), layoutFor(2), 0);
    const [first] = crowd.people;
    const { since } = first;
    const bigger = layoutFor(9);
    crowd.seat([{ name: "new", figure: "bo", doing: "ask" }, ...people("work", "free")], bigger, 5);
    expect(crowd.people[1]).toBe(first);
    expect(first).toMatchObject({ since, before: null, desk: bigger.plan.desks[1], x: bigger.plan.desks[1][0] });
  });
});
