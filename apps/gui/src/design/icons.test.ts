// @vitest-environment happy-dom
import "../../../../design/js/lib/icons.js";

import { expect, test } from "vitest";

const { ICONS, icon } = (window as unknown as { QIcons: { ICONS: object; icon: (n: string, o: object) => string } })
  .QIcons;

test("every icon can be drawn for the pixels of every screen", () => {
  for (const density of [1, 1.25, 1.5, 1.75, 2])
    for (const size of [11, 14, 16, 18, 20, 24, 36])
      for (const name of Object.keys(ICONS)) expect(icon(name, { size, density }), name).not.toMatch(/NaN|undefined/);
});

test("on an ordinary screen a straight line covers whole pixels", () => {
  const svg = icon("add", { size: 16, density: 1 });
  const [from, , span] = /viewBox="([^"]+)"/.exec(svg)![1].split(" ").map(Number);
  const [x, y] = /<path d="M([\d.]+) ([\d.]+)L/.exec(svg)!.slice(1).map(Number);
  for (const at of [x, y]) expect((((at - from) * 16) / span) % 1).toBeCloseTo(0.5, 2);
});

test("the window's buttons are as large as Windows' own, on whole pixels", () => {
  const path = /class="part"><path d="M([\d.]+) [\d.]+H([\d.]+)/;
  for (const [density, wide] of [
    [1, 10],
    [1.25, 12],
    [1.5, 16],
  ]) {
    const [low, high] = path
      .exec(icon("win-min", { size: 16, density }))!
      .slice(1)
      .map(Number);
    expect(((high - low) * 16 * density) / 24).toBeCloseTo(wide, 1);
    expect(((low * 16 * density) / 24) % 1).toBeCloseTo(0, 1);
  }
});
