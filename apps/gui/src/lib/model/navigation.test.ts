import { describe, expect, it } from "vitest";

import { fitPages, SETTINGS_SECTIONS } from "./navigation";

describe("app settings section definitions", () => {
  it("keeps the exact settings section order", () => {
    expect(SETTINGS_SECTIONS).toEqual([
      "appearance",
      "notifications",
      "channels",
      "remote",
      "engines",
      "statistics",
      "updates",
      "about",
    ]);
  });
});

it("leaves out the tabs that do not fit from the right, and never the chosen one", () => {
  const widths: ["a" | "b" | "c", number][] = [
    ["a", 60],
    ["b", 60],
    ["c", 60],
  ];
  expect(fitPages(widths, "a", 180)).toEqual(["a", "b", "c"]);
  expect(fitPages(widths, "a", 179)).toEqual(["a", "b"]);
  expect(fitPages(widths, "c", 179)).toEqual(["a", "c"]);
  expect(fitPages(widths, "c", 20)).toEqual(["c"]);
});
