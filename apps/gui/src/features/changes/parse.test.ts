import { describe, expect, it } from "vitest";

import { buildSplit, parseDiff } from "./parse";

const SAMPLE = [
  "diff --git a/src/cover.ts b/src/cover.ts",
  "--- a/src/cover.ts",
  "+++ b/src/cover.ts",
  "@@ -12,4 +12,5 @@ export function cover() {",
  " const title = 'Forma';",
  "-const ratio = '4:3';",
  "+const ratio = '16:9';",
  "+const year = 2026;",
  " return { title, ratio };",
].join("\n");

describe("parseDiff", () => {
  it("tracks line numbers, hunks, and added/removed totals", () => {
    const res = parseDiff(SAMPLE);
    expect(res.files).toBe(1);
    expect(res.added).toBe(2);
    expect(res.removed).toBe(1);
    const lines = res.items.filter((i) => i.type === "line").map((i) => i.line);
    expect(lines).toEqual([
      { kind: "ctx", oldNum: 12, newNum: 12, text: "const title = 'Forma';" },
      { kind: "del", oldNum: 13, newNum: null, text: "const ratio = '4:3';" },
      { kind: "add", oldNum: null, newNum: 13, text: "const ratio = '16:9';" },
      { kind: "add", oldNum: null, newNum: 14, text: "const year = 2026;" },
      { kind: "ctx", oldNum: 14, newNum: 15, text: "return { title, ratio };" },
    ]);
  });

  it("pairs consecutive deletions and additions for side-by-side layout", () => {
    const split = buildSplit(parseDiff(SAMPLE).items).filter((i) => i.type === "pair");
    expect(split).toHaveLength(4);
    expect(split[1].left?.text).toBe("const ratio = '4:3';");
    expect(split[1].right?.text).toBe("const ratio = '16:9';");
    expect(split[2].left).toBeNull();
    expect(split[2].right?.text).toBe("const year = 2026;");
  });
});
