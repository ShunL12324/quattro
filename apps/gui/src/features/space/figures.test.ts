import { expect, test } from "vitest";

import { FIGURES } from "../../design/figures";
import { type Act, CHEER, People, type Someone } from "./figures";
import { KNOWN } from "./figures-made";
import { looksOf, MORE } from "./looks";

const someone = (act: Act, more: Partial<Someone> = {}): Someone => ({
  ...{ id: "4:ada", figure: "lin", act, x: 0, y: 0, z: 0, h: 100 },
  ...more,
});
/** Draws ten pictures a second and says when the last one was needed. */
function rest(p: People, from: number, to = from + 20) {
  let last = from;
  for (let t = from; t < to; t += 0.1) if (p.draw(t)) last = t;
  return last - from;
}

test("every look has a shape", () => {
  expect([...KNOWN].sort()).toEqual([...FIGURES, ...MORE].sort());
});

test("24 people in a row never share a look, whatever they have in the chat", () => {
  const team = (figure: (i: number) => string, n = 24) =>
    Object.fromEntries(Array.from({ length: n }, (_, i) => [`member ${i}`, figure(i)]));
  for (const forms of [team((i) => FIGURES[i % FIGURES.length]), team(() => "chen"), team((i) => FIGURES[i % 5])])
    expect(new Set(Object.values(looksOf(forms))).size).toBe(24);
  // the first one with a figure looks like their picture, and somebody new changes nobody else
  const before = looksOf(team((i) => FIGURES[i % 7], 18));
  expect(before["member 3"]).toBe(FIGURES[3]);
  expect(looksOf(team((i) => FIGURES[i % 7], 19))).toMatchObject(before);
  // more people than looks: another round
  const many = Object.values(looksOf(team(() => "chen", 40)));
  expect(Math.max(...KNOWN.map((k) => many.filter((l) => l === k).length))).toBe(2);
});

test("nothing is drawn while nothing happens, at work neither", () => {
  const p = new People();
  for (const act of ["write", "read", "run", "ask", "stuck", "wait", "hand", "cheer", "sleep", "stand"] as const) {
    p.set([someone(act, { beat: act })]);
    p.draw(0, true);
    expect(rest(p, 100), act).toBeLessThan(6);
  }
  p.dispose();
});

test("a new step moves the hands again, and the jump comes once", () => {
  const p = new People();
  p.set([someone("write", { beat: "a.ts" })]);
  rest(p, 0);
  expect(p.draw(30)).toBe(false);
  p.set([someone("write", { beat: "b.ts" })]);
  expect(p.draw(31)).toBe(true);
  p.set([someone("cheer")]);
  expect(rest(p, 50)).toBeLessThan(CHEER + 0.2);
  p.dispose();
});

test("with motion reduced a pose is there at once", () => {
  const p = new People();
  p.set([someone("write")]);
  p.draw(0, true);
  p.set([someone("ask")]);
  expect(p.draw(1, true)).toBe(false);
  p.dispose();
});
