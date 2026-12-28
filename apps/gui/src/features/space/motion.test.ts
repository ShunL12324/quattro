import { expect, test } from "vitest";

import { figurePace, instantly, moving, pace, still, stir, tick } from "./motion";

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

test("figure pace keeps the fastest cadence and stays separate from scene motion", () => {
  tick(0.016);
  expect(moving()).toBe(false);
  expect(figurePace()).toBe(false);

  pace("slow");
  expect(moving()).toBe(false);
  expect(figurePace()).toBe("slow");

  pace("work");
  expect(figurePace()).toBe("work");
  pace("slow");
  expect(figurePace()).toBe("work");

  pace("fast");
  expect(figurePace()).toBe("fast");
  pace("work");
  expect(figurePace()).toBe("fast");

  stir();
  expect(moving()).toBe(true);
  tick(0.016);
  expect(moving()).toBe(false);
  expect(figurePace()).toBe(false);
});
