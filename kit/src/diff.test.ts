import { describe, expect, it } from "vitest";

import { buildSplit, parsePatch } from "./diff.ts";

describe("parsePatch", () => {
  it("parses hunks-only unified diffs with line numbers and counts", () => {
    const patch = [
      "@@ -10,4 +10,5 @@ function greet()",
      " const a = 1;",
      "-const b = 2;",
      "+const b = 3;",
      "+const c = 4;",
      " return a + b;",
      "",
    ].join("\n");

    const parsed = parsePatch(patch);
    expect(parsed.added).toBe(2);
    expect(parsed.removed).toBe(1);
    expect(parsed.items).toEqual([
      { type: "hunk", header: "@@ -10,4 +10,5 @@ function greet()" },
      { type: "line", line: { kind: "ctx", oldNum: 10, newNum: 10, text: "const a = 1;" } },
      { type: "line", line: { kind: "del", oldNum: 11, newNum: null, text: "const b = 2;" } },
      { type: "line", line: { kind: "add", oldNum: null, newNum: 11, text: "const b = 3;" } },
      { type: "line", line: { kind: "add", oldNum: null, newNum: 12, text: "const c = 4;" } },
      { type: "line", line: { kind: "ctx", oldNum: 12, newNum: 13, text: "return a + b;" } },
    ]);
  });

  it("ignores git diff headers and no-newline markers, and normalizes CRLF", () => {
    const patch = [
      "diff --git a/a.ts b/a.ts",
      "index 111..222 100644",
      "--- a/a.ts",
      "+++ b/a.ts",
      "@@ -1,2 +1,2 @@",
      "-old",
      "\\ No newline at end of file",
      "+new",
      " keep",
    ].join("\r\n");

    const parsed = parsePatch(patch);
    expect(parsed.added).toBe(1);
    expect(parsed.removed).toBe(1);
    expect(parsed.items.map((it) => (it.type === "hunk" ? it.header : `${it.line.kind}:${it.line.text}`))).toEqual([
      "@@ -1,2 +1,2 @@",
      "del:old",
      "add:new",
      "ctx:keep",
    ]);
  });

  it("marks a line that only ends differently, by its last newline or by CRLF", () => {
    const marked = (patch: string) =>
      parsePatch(patch).items.map((it) => (it.type === "line" ? Boolean(it.line.ending) : null));
    expect(marked("@@ -1,2 +1,2 @@\n a\n-end\n\\ No newline at end of file\n+end\n")).toEqual([
      null,
      false,
      false,
      true,
    ]);
    expect(marked("@@ -1,2 +1,2 @@\n-a\r\n-b\r\n+a\n+c\n")).toEqual([null, false, false, true, false]);
  });

  it("clips extremely long single lines so minified bundles cannot freeze layout", () => {
    const huge = "x".repeat(5000);
    const parsed = parsePatch(`@@ -0,0 +1,1 @@\n+${huge}\n`);
    expect(parsed.items[1].type).toBe("line");
    if (parsed.items[1].type === "line") {
      expect(parsed.items[1].line.text.length).toBe(4001);
      expect(parsed.items[1].line.text.endsWith("…")).toBe(true);
    }
  });
});

describe("buildSplit", () => {
  it("pairs consecutive deletions and additions side by side", () => {
    const parsed = parsePatch(
      ["@@ -1,3 +1,4 @@", " ctx", "-old1", "-old2", "+new1", "+new2", "+new3", " end"].join("\n"),
    );
    const split = buildSplit(parsed.items);
    expect(split).toEqual([
      { type: "hunk", header: "@@ -1,3 +1,4 @@" },
      {
        type: "pair",
        left: { kind: "ctx", oldNum: 1, newNum: 1, text: "ctx" },
        right: { kind: "ctx", oldNum: 1, newNum: 1, text: "ctx" },
      },
      {
        type: "pair",
        left: { kind: "del", oldNum: 2, newNum: null, text: "old1" },
        right: { kind: "add", oldNum: null, newNum: 2, text: "new1" },
      },
      {
        type: "pair",
        left: { kind: "del", oldNum: 3, newNum: null, text: "old2" },
        right: { kind: "add", oldNum: null, newNum: 3, text: "new2" },
      },
      {
        type: "pair",
        left: null,
        right: { kind: "add", oldNum: null, newNum: 4, text: "new3" },
      },
      {
        type: "pair",
        left: { kind: "ctx", oldNum: 4, newNum: 5, text: "end" },
        right: { kind: "ctx", oldNum: 4, newNum: 5, text: "end" },
      },
    ]);
  });
});
