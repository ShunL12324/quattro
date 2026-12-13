import { describe, expect, it } from "vitest";

import { toMs } from "./motion";

describe("toMs", () => {
  it("reads a CSS time in either unit, as the production build minifies it", () => {
    expect(toMs(".2s")).toBe(200);
    expect(toMs("0.26s")).toBe(260);
    expect(toMs(".14s")).toBe(140);
    expect(toMs("140ms")).toBe(140);
    expect(toMs("90ms")).toBe(90);
    expect(toMs(" 1s ")).toBe(1000);
  });

  it("gives 0 for a missing token", () => {
    expect(toMs("")).toBe(0);
  });
});
