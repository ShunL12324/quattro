import { expect, it } from "vitest";

import { Lens } from "./lens";

it.each([
  [600, 860],
  [340, 2400],
  [1000, 500],
])("what it places for a pixel is seen at that pixel, in a map of %i x %i", (width, height) => {
  const lens = new Lens(width, height);
  for (const x of [0, width / 3, width])
    for (const y of [0, height / 2, height])
      for (const z of [0, 13, 24]) {
        const [seenX, seenY] = lens.seen(...lens.at(x, y, z), z);
        expect(seenX).toBeCloseTo(x, 6);
        expect(seenY).toBeCloseTo(y, 6);
      }
});
it("a card gets wider further down", () => {
  const lens = new Lens(600, 860);
  expect(lens.lean(100, 200, 13)).toBeGreaterThan(0);
  expect(lens.scale(100, 13)).toBeGreaterThan(lens.scale(700, 13));
});
