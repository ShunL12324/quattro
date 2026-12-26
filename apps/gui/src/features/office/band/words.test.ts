import { describe, expect, it } from "vitest";

import { putWords, TAG } from "./words";

const box = { width: 480, height: 320 };
const at = (name: string, x: number, y: number, urgent = false) => ({
  ...{ name, x, y, shown: 1, walks: false, k: 60, urgent, under: null },
  size: { full: 140, short: 40 },
});
const head = (name: string, x: number, y: number) => ({ name, x, y: y + 15, size: 30, worth: 1 });

describe("the words over the floor", () => {
  it("lie over their own head, and on no other word", () => {
    const people = [at("a", 100, 100), at("b", 170, 100), at("c", 240, 104), at("d", 400, 200)];
    const put = [
      ...putWords(
        box,
        [],
        people.map((p) => head(p.name, p.x, p.y)),
        people,
        [],
      ).people.values(),
    ];
    const shown = put.filter((p) => p.is !== "none").map((p) => ({ ...p, w: p.is === "full" ? 140 : 40 }));
    expect(shown.length).toBeGreaterThan(2);
    for (const a of shown)
      for (const b of shown)
        if (a !== b) expect(a.x + a.w <= b.x || b.x + b.w <= a.x || Math.abs(a.y - b.y) >= TAG).toBe(true);
  });

  it("become the name alone rather than lie over somebody else", () => {
    const heads = [head("a", 200, 100), head("b", 155, 72), head("c", 245, 72), head("d", 155, 44), head("e", 245, 44)];
    expect(putWords(box, [], heads, [at("a", 200, 100)], []).people.get("a")!.is).toBe("short");
  });

  it("leave nobody out who waits for the boss", () => {
    const people = Array.from({ length: 30 }, (_, i) =>
      at(String(i), 40 + (i % 6) * 78, 40 + Math.floor(i / 6) * 60, i === 29),
    );
    const put = putWords(
      box,
      [],
      people.map((p) => head(p.name, p.x, p.y)),
      people,
      [],
    ).people;
    expect(put.get("29")!.is).not.toBe("none");
  });
});
