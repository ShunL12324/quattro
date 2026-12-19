// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";

import type { Message } from "../../lib/api";
import {
  AT_END_THRESHOLD_PX,
  filterSearchHits,
  findTextRanges,
  isFindShortcut,
  LATEST_REVEAL_PX,
  nextJumpLatestState,
  resolveDisplayedHitId,
  resolveMoreHitsIndex,
} from "./chatFind";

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

describe("resolveMoreHitsIndex", () => {
  const initial = [msg(50, "kai", "hit"), msg(40, "kai", "hit"), msg(30, "kai", "hit")];
  const merged = [...initial, msg(20, "kai", "hit"), msg(10, "kai", "hit")];

  it("keeps the user's live index when they stepped while prefetching", () => {
    // Prefetch started at index 0, user stepped to index 2 before it finished.
    expect(resolveMoreHitsIndex(initial, merged, 0, 2)).toEqual({ index: 2, shouldJump: false });
  });

  it("adopts stepToIndex only when the user did not move during the fetch", () => {
    // User pressed older at the last loaded hit (index 2 -> wants index 3).
    expect(resolveMoreHitsIndex(initial, merged, 2, 2, 3)).toEqual({ index: 3, shouldJump: true });
    // User pressed newer (back to index 1) while waiting: do not overwrite with index 3.
    expect(resolveMoreHitsIndex(initial, merged, 2, 1, 3)).toEqual({ index: 1, shouldJump: false });
  });
});

describe("resolveDisplayedHitId", () => {
  it("maps folded choice-answer message ids to their parent decision row id", () => {
    const foldedToAsk = new Map([[42, 40]]);
    expect(resolveDisplayedHitId(42, foldedToAsk)).toBe(40);
    expect(resolveDisplayedHitId(40, foldedToAsk)).toBe(40);
    expect(resolveDisplayedHitId(99, foldedToAsk)).toBe(99);
  });
});

describe("isFindShortcut", () => {
  const key = (over: Partial<KeyboardEvent> = {}) => ({
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    key: "f",
    ...over,
  });

  it("matches only Cmd+F on macOS and leaves Ctrl+F alone", () => {
    expect(isFindShortcut(key({ metaKey: true }), true)).toBe(true);
    expect(isFindShortcut(key({ metaKey: true, key: "F" }), true)).toBe(true);
    expect(isFindShortcut(key({ ctrlKey: true }), true)).toBe(false);
    expect(isFindShortcut(key({ metaKey: true, ctrlKey: true }), true)).toBe(false);
    expect(isFindShortcut(key({ metaKey: true, shiftKey: true }), true)).toBe(false);
    expect(isFindShortcut(key({ metaKey: true, altKey: true }), true)).toBe(false);
  });

  it("matches only Ctrl+F on Windows/Linux and leaves Meta+F alone", () => {
    expect(isFindShortcut(key({ ctrlKey: true }), false)).toBe(true);
    expect(isFindShortcut(key({ ctrlKey: true, key: "F" }), false)).toBe(true);
    expect(isFindShortcut(key({ metaKey: true }), false)).toBe(false);
    expect(isFindShortcut(key({ ctrlKey: true, metaKey: true }), false)).toBe(false);
  });
});

describe("nextJumpLatestState", () => {
  it("hides and resets unread only within the shared AT_END_THRESHOLD_PX", () => {
    expect(nextJumpLatestState(0, true, 3)).toEqual({ show: false, resetUnread: true });
    expect(nextJumpLatestState(AT_END_THRESHOLD_PX, true, 3)).toEqual({ show: false, resetUnread: true });
    // Just above AT_END_THRESHOLD_PX (e.g. 3-4 px): must NOT hide or clear unread.
    expect(nextJumpLatestState(AT_END_THRESHOLD_PX + 1, true, 0)).toEqual({ show: true, resetUnread: false });
    expect(nextJumpLatestState(AT_END_THRESHOLD_PX + 2, false, 2)).toEqual({ show: true, resetUnread: false });
    expect(nextJumpLatestState(AT_END_THRESHOLD_PX + 2, false, 0)).toEqual({ show: false, resetUnread: false });
  });

  it("shows once scrolled past LATEST_REVEAL_PX even with zero unread", () => {
    expect(nextJumpLatestState(LATEST_REVEAL_PX, false, 0)).toEqual({ show: false, resetUnread: false });
    expect(nextJumpLatestState(LATEST_REVEAL_PX + 1, false, 0)).toEqual({ show: true, resetUnread: false });
  });
});
