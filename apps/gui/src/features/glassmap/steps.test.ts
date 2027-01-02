import { expect, it } from "vitest";

import type { MapStep } from "./contract";
import { MAX_ROWS, stepRows } from "./steps";

const steps = (done: number, all: number): MapStep[] =>
  Array.from({ length: all }, (_, i) => ({
    text: `Step ${i + 1}`,
    state: i < done ? "done" : i === done ? "now" : "todo",
  }));

it("shows a short list whole", () => {
  expect(stepRows(steps(3, MAX_ROWS)).every((row) => row.text)).toBe(true);
});

it("shows a long list around the current step and counts the rest", () => {
  const rows = stepRows(steps(5, 14));
  expect(rows).toHaveLength(MAX_ROWS);
  expect([rows[0].more, rows[7].more]).toEqual([3, 5]);
  expect(rows.find((row) => row.state === "now")?.text).toBe("Step 6");
});

it("loses no step, and never says that one more is hidden", () => {
  for (let all = 1; all < 30; all++)
    for (let done = 0; done <= all; done++) {
      const rows = stepRows(steps(done, all));
      expect(rows.length).toBeLessThanOrEqual(MAX_ROWS);
      expect(rows.reduce((n, row) => n + (row.more ?? 1), 0)).toBe(all);
      expect(rows.every((row) => row.more !== 1)).toBe(true);
      expect(rows.some((row) => row.state === "now")).toBe(done < all);
    }
});
