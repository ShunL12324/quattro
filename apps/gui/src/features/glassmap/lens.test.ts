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
it("a card is as wide at its bottom as at its top, wherever it stands", () => {
  const lens = new Lens(600, 860);
  const wide = (y: number) => lens.at(400, y, 13)[0] - lens.at(190, y, 13)[0];
  expect(wide(20)).toBeCloseTo(wide(840), 9);
});
