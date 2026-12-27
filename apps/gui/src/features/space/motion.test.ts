import { expect, test } from "vitest";

import { instantly, still } from "./motion";

test("instantly restores motion after its callback throws", () => {
  expect(still()).toBe(false);

  expect(() =>
    instantly(() => {
      expect(still()).toBe(true);
      throw new Error("boom");
    }),
  ).toThrow("boom");

  expect(still()).toBe(false);
});

test("nested instantly keeps cut active when the inner callback throws", () => {
  expect(still()).toBe(false);

  instantly(() => {
    expect(still()).toBe(true);
    expect(() =>
      instantly(() => {
        expect(still()).toBe(true);
        throw new Error("inner boom");
      }),
    ).toThrow("inner boom");
    expect(still()).toBe(true);
  });

  expect(still()).toBe(false);
});
