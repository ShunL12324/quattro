import { describe, expect, it } from "vitest";

import { buildSplit, filterSide, parseDiff } from "./parse";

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
    expect(res.truncated).toBe(false);
    const lines = res.items.filter((i) => i.type === "line").map((i) => i.line);
    expect(lines).toEqual([
      { kind: "ctx", oldNum: 12, newNum: 12, text: "const title = 'Forma';" },
      { kind: "del", oldNum: 13, newNum: null, text: "const ratio = '4:3';" },
      { kind: "add", oldNum: null, newNum: 13, text: "const ratio = '16:9';" },
      { kind: "add", oldNum: null, newNum: 14, text: "const year = 2026;" },
      { kind: "ctx", oldNum: 14, newNum: 15, text: "return { title, ratio };" },
    ]);
  });

  it("leaves out what git show prints before the diff", () => {
    const commit = [
      "a1b2c3d Add new file",
      "Shun · 2 minutes ago",
      "",
      "diff --git a/src/new.ts b/src/new.ts",
      "new file mode 100644",
      "--- /dev/null",
      "+++ b/src/new.ts",
      "@@ -0,0 +1,2 @@",
      "+export const x = 1;",
      "+export const y = 2;",
      "… (diff truncated)",
    ].join("\n");
    const res = parseDiff(commit);
    expect(res.items.filter((i) => i.type !== "line")).toEqual([
      { type: "file", path: "src/new.ts" },
      { type: "hunk", header: "@@ -0,0 +1,2 @@" },
    ]);
    expect(res.truncated).toBe(true);
    expect(res.added).toBe(2);
    expect(res.removed).toBe(0);
    // Before side of a newly added file has zero lines (never includes the commit's own lines)
    expect(filterSide(res.items, "before", false)).toEqual([]);
  });

  it("treats a clean merge commit as having no diff items", () => {
    const merge = "f00ba12 Merge branch 'feat'\nShun · 5 minutes ago\n";
    const res = parseDiff(merge);
    expect(res.items).toEqual([]);
  });

  it("preserves deleted-file headers when +++ /dev/null is present", () => {
    const multi = [
      "diff --git a/src/kept.ts b/src/kept.ts",
      "--- a/src/kept.ts",
      "+++ b/src/kept.ts",
      "@@ -1,1 +1,1 @@",
      "-old",
      "+new",
      "diff --git a/src/removed.ts b/src/removed.ts",
      "deleted file mode 100644",
      "--- a/src/removed.ts",
      "+++ /dev/null",
      "@@ -1,2 +0,0 @@",
      "-gone 1",
      "-gone 2",
    ].join("\n");
    const res = parseDiff(multi);
    expect(res.files).toBe(2);
    const fileHeaders = res.items.filter((i) => i.type === "file").map((i) => i.path);
    expect(fileHeaders).toEqual(["src/kept.ts", "src/removed.ts"]);
  });

  it("preserves hunk separators in Before/After single-side view", () => {
    const twoHunks = [
      "diff --git a/a.ts b/a.ts",
      "--- a/a.ts",
      "+++ b/a.ts",
      "@@ -1,2 +1,2 @@",
      " first",
      "-old1",
      "+new1",
      "@@ -20,2 +20,2 @@",
      " twentieth",
      "-old2",
      "+new2",
    ].join("\n");
    const before = filterSide(parseDiff(twoHunks).items, "before", false);
    expect(before.filter((i) => i.type === "hunk")).toHaveLength(2);
    const after = filterSide(parseDiff(twoHunks).items, "after", false);
    expect(after.filter((i) => i.type === "hunk")).toHaveLength(2);
  });

  it("pairs consecutive deletions and additions for side-by-side layout", () => {
    const split = buildSplit(parseDiff(SAMPLE).items).filter((i) => i.type === "pair");
    expect(split).toHaveLength(4);
    expect(split[1].left?.text).toBe("const ratio = '4:3';");
    expect(split[1].right?.text).toBe("const ratio = '16:9';");
    expect(split[2].left).toBeNull();
    expect(split[2].right?.text).toBe("const year = 2026;");
  });

  it("keeps deleted `-- ` lines and added `++ ` lines inside a hunk instead of treating them as headers", () => {
    const diff = [
      "diff --git a/query.sql b/query.sql",
      "--- a/query.sql",
      "+++ b/query.sql",
      "@@ -1,3 +1,3 @@",
      "--- old comment",
      "+++ new heading",
      " SELECT 1;",
      "-SELECT 2;",
      "+SELECT 3;",
    ].join("\n");
    const res = parseDiff(diff);
    expect(res.files).toBe(1);
    expect(res.removed).toBe(2);
    expect(res.added).toBe(2);
    expect(res.items.filter((i) => i.type === "line").map((i) => i.line)).toEqual([
      { kind: "del", oldNum: 1, newNum: null, text: "-- old comment" },
      { kind: "add", oldNum: null, newNum: 1, text: "++ new heading" },
      { kind: "ctx", oldNum: 2, newNum: 2, text: "SELECT 1;" },
      { kind: "del", oldNum: 3, newNum: null, text: "SELECT 2;" },
      { kind: "add", oldNum: null, newNum: 3, text: "SELECT 3;" },
    ]);
  });

  it("handles single-line hunks with omitted counts and no-newline markers before the next file", () => {
    const diff = [
      "--- a/one.sql",
      "+++ b/one.sql",
      "@@ -1 +1 @@",
      "--- note",
      "\\ No newline at end of file",
      "+++ note",
      "\\ No newline at end of file",
      "--- a/two.sql",
      "+++ b/two.sql",
      "@@ -1 +1 @@",
      "-a",
      "+b",
    ].join("\n");
    const res = parseDiff(diff);
    expect(res.files).toBe(2);
    expect(res.removed).toBe(2);
    expect(res.added).toBe(2);
    expect(res.items.filter((i) => i.type === "file").map((i) => i.path)).toEqual(["one.sql", "two.sql"]);
    expect(res.items.filter((i) => i.type === "line").map((i) => i.line)).toEqual([
      { kind: "del", oldNum: 1, newNum: null, text: "-- note" },
      { kind: "add", oldNum: null, newNum: 1, text: "++ note" },
      { kind: "del", oldNum: 1, newNum: null, text: "a" },
      { kind: "add", oldNum: null, newNum: 1, text: "b" },
    ]);
  });
});
