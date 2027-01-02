import { describe, expect, it } from "vitest";

import { SETTINGS_SECTIONS } from "./navigation";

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
