// @vitest-environment happy-dom
import "../../../../design/js/lib/icons.js";

import { createElement } from "react";
import { expect, test } from "vitest";

import { Icon, type IconSize } from ".";

const { ICONS, SIZES, icon } = (
  window as unknown as {
    QIcons: { ICONS: object; SIZES: Record<IconSize, number>; icon: (n: string, o: object) => string };
  }
).QIcons;
const sizes = Object.keys(SIZES) as IconSize[];

test("a size written by hand is refused", () => {
  // @ts-expect-error -- the type check has to fail on a number
  createElement(Icon, { name: "add", size: 16 });
  expect(() => icon("add", { size: 16 })).toThrow("no size 16");
});

test("every icon can be drawn for the pixels of every screen", () => {
  for (const density of [1, 1.25, 1.5, 1.75, 2])
    for (const size of sizes)
      for (const name of Object.keys(ICONS)) expect(icon(name, { size, density }), name).not.toMatch(/NaN|undefined/);
});

test("on an ordinary screen a straight line covers whole pixels", () => {
  const svg = icon("add", { size: "row", density: 1 });
  const [from, , span] = /viewBox="([^"]+)"/.exec(svg)![1].split(" ").map(Number);
  const [x, y] = /<path d="M([\d.]+) ([\d.]+)L/.exec(svg)!.slice(1).map(Number);
  for (const at of [x, y]) expect((((at - from) * SIZES.row) / span) % 1).toBeCloseTo(0.5, 2);
});

test("the window's buttons are as large as Windows' own, on whole pixels", () => {
  const path = /class="part"><path d="M([\d.]+) [\d.]+H([\d.]+)/;
  for (const [density, wide] of [
    [1, 10],
    [1.25, 12],
    [1.5, 16],
  ]) {
    const [low, high] = path
      .exec(icon("win-min", { size: "row", density }))!
      .slice(1)
      .map(Number);
    expect(((high - low) * SIZES.row * density) / 24).toBeCloseTo(wide, 1);
    expect(((low * SIZES.row * density) / 24) % 1).toBeCloseTo(0, 1);
  }
});
