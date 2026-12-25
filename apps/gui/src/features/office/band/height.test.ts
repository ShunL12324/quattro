import { describe, expect, it } from "vitest";

import { heightIn } from "./height";

describe("the height of the office band", () => {
  it("is about a quarter of the column, and never too low to read", () => {
    expect(heightIn(860, false, 0).height).toBe(232);
    expect(heightIn(460, false, 0).height).toBe(150);
  });

  it("keeps what was chosen, as far as the window has room for it", () => {
    expect(heightIn(860, false, 400).height).toBe(400);
    expect(heightIn(500, false, 400).height).toBe(300);
    expect(heightIn(860, false, 40).height).toBe(150);
  });

  it("is a row of one height without 3D", () => {
    expect(heightIn(860, true, 400)).toEqual({ height: 128, least: 128, most: 128 });
  });
});
