// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";

import type { Message } from "../../lib/api";
import { filterSearchHits, findTextRanges } from "./chatFind";

const msg = (id: number, sender: string, text: string, kind: Message["kind"] = "chat"): Message => ({
  id,
  group_id: 1,
  sender,
  text,
  mentions: [],
  kind,
  reply_to: null,
  attachments: [],
  created_at: "2026-12-19T12:00:00Z",
});

describe("filterSearchHits", () => {
  const sample = [
    msg(1, "kai", "fixed the park timer"),
    msg(2, "kaiser", "fixed the build"),
    msg(3, "boss", "kai fixed it?"),
    msg(4, "kai", "fixed: system note", "system"),
    msg(5, "kai", "原图和尺寸说明已上传"), // i18n-ignore: CJK search fixture
    msg(6, "kai", "FIXED the search"),
    msg(6, "kai", "FIXED the search"),
  ];

  it("deduplicates by id, drops system notices, and orders newest first", () => {
    const hits = filterSearchHits(sample, "fixed", "");
    expect(hits.map((m) => m.id)).toEqual([6, 3, 2, 1]);
  });

  it("applies exact case-sensitive sender filtering alongside a query", () => {
    const hits = filterSearchHits(sample, "fixed", "kai");
    expect(hits.map((m) => m.id)).toEqual([6, 1]);
  });

  it("supports sender-only filtering without a query", () => {
    const hits = filterSearchHits(sample, "", "kai");
    expect(hits.map((m) => m.id)).toEqual([6, 5, 1]);
  });

  it("matches sender name as well as Chinese text", () => {
    expect(filterSearchHits(sample, "kaiser", "").map((m) => m.id)).toEqual([2]);
    expect(filterSearchHits(sample, "原图", "").map((m) => m.id)).toEqual([5]); // i18n-ignore: CJK search fixture
  });
});

describe("findTextRanges", () => {
  it("finds all case-insensitive text ranges across sender name and body without mutating DOM", () => {
    const row = document.createElement("article");
    row.className = "message";
    row.innerHTML =
      '<div class="message-in"><div class="by"><b>kai</b></div><div class="text"><p>Check <code>Kai</code> and kai again.</p></div></div>';
    const ranges = findTextRanges(row, "kai");
    expect(ranges.map((r) => r.toString())).toEqual(["kai", "Kai", "kai"]);
  });

  it("finds ranges inside decision text too", () => {
    const row = document.createElement("article");
    row.className = "message";
    const html =
      '<div class="message-in"><div class="decision"><div class="decision-body"><p>选择原图方案</p></div></div></div>'; // i18n-ignore: CJK search fixture
    row.innerHTML = html;
    const ranges = findTextRanges(row, "原图"); // i18n-ignore: CJK search fixture
    expect(ranges.map((r) => r.toString())).toEqual(["原图"]); // i18n-ignore: CJK search fixture
  });
});
