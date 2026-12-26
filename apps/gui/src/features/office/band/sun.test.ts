import { expect, it } from "vitest";

import { lightAt } from "./sun";

const bright = (hour: number) => {
  const { sun, sky } = lightAt(hour);
  return [...sun, ...sky].reduce((n, x) => n + x, 0);
};

it("has light for every minute of the day, without a jump, also at midnight", () => {
  for (let m = 0; m < 24 * 60; m++) {
    const [a, b] = [m / 60, ((m + 1) % (24 * 60)) / 60];
    expect(Math.abs(bright(a) - bright(b))).toBeLessThan(0.06);
    expect(Math.hypot(...lightAt(a).to)).toBeCloseTo(1);
  }
});

it("is bright by day, golden in the evening and lit by lamps at night", () => {
  expect(bright(13)).toBeGreaterThan(3 * bright(23));
  expect(lightAt(18).sun[0]).toBeGreaterThan(3 * lightAt(18).sun[2]);
  expect(lightAt(23).lamps).toBeGreaterThan(5 * lightAt(13).lamps);
});
