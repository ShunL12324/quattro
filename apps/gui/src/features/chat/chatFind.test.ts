// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";

import type { Message } from "../../lib/api";
import {
  applyFindHighlights,
  filterSearchHits,
  findTextRanges,
  foldedAskId,
  followsFromNear,
  isFindShortcut,
  LATEST_HIDE_PX,
  LATEST_REVEAL_PX,
  nextJumpLatestState,
  resolveDisplayedHitId,
  resolveMoreHitsIndex,
} from "./chatFind";
import { buildShownMessages } from "./chatViewData";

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
    msg(7, "kai", "fixed in an aside", "aside"),
    msg(8, "lead", "fixed: pick an option", "ask"),
  ];

  it("deduplicates by id, keeps chat and ask, drops system and aside, and orders newest first", () => {
    const hits = filterSearchHits(sample, "fixed", "");
    expect(hits.map((m) => m.id)).toEqual([8, 6, 3, 2, 1]);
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

  it("collapses a decision and its folded option answer into one hit on the decision row", () => {
    const decision: Message = {
      ...msg(40, "lead", "Choose a plan\nA: Ship now\nB: Wait for review", "ask"),
      ask: {
        prompt: "Choose a plan",
        options: [
          { id: "A", label: "Ship now" },
          { id: "B", label: "Wait for review" },
        ],
        recommended: "A",
      },
    };
    const between = msg(41, "kai", "Wait for review check");
    const foldedAnswer: Message = {
      ...msg(42, "boss", "B: Wait for review"),
      reply_to: 40,
      answer: { ask: 40, choice: "B" },
    };
    const customAnswer: Message = {
      ...msg(43, "boss", "Wait for review, plus extra context"),
      reply_to: 40,
      answer: { ask: 40, choice: "B" },
    };
    const attachedAnswer: Message = {
      ...msg(44, "boss", "B: Wait for review"),
      reply_to: 40,
      attachments: ["note.png"],
      answer: { ask: 40, choice: "B" },
    };

    const known = new Map([[40, decision]]);
    expect(foldedAskId(foldedAnswer, known)).toBe(40);
    expect(foldedAskId(customAnswer, known)).toBeNull();
    expect(foldedAskId(attachedAnswer, known)).toBeNull();
    // the letter and the label written on a phone: the label is all that is left of it
    expect(foldedAskId({ ...foldedAnswer, text: "Wait for review" }, known)).toBe(40);

    // what the chat shows of them: the label stands on the decision; a note and a file keep their bubble
    const { shown, choices } = buildShownMessages(
      [decision, foldedAnswer, customAnswer, attachedAnswer],
      known,
      new Set(),
    );
    expect(shown.map((m) => [m.id, m.text])).toEqual([
      [40, decision.text],
      [43, "Wait for review, plus extra context"],
      [44, ""],
    ]);
    expect(choices.get(40)).toBe("B");

    // Decision + folded answer collapse to 1 hit (keeping the decision row id 40 in stream order).
    const collapsed = filterSearchHits([decision, between, foldedAnswer], "Wait for review", "");
    expect(collapsed.map((m) => m.id)).toEqual([41, 40]);

    // When only the folded answer matched (e.g. sender=boss), it still surfaces once.
    const answerOnly = filterSearchHits([foldedAnswer], "Wait for review", "boss", [decision]);
    expect(answerOnly.map((m) => m.id)).toEqual([42]);

    // Non-folded answers (custom text or attachments) stay as separate visible rows.
    const separate = filterSearchHits([decision, customAnswer, attachedAnswer], "Wait for review", "");
    expect(separate.map((m) => m.id)).toEqual([44, 43, 40]);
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

  it("finds ranges across both sender (.rp-title b) and body (.text) inside a Talk (.rp-between) row", () => {
    const row = document.createElement("article");
    row.className = "rp-between";
    row.innerHTML =
      '<div><div class="rp-title"><b>Kai</b><i>to Mei</i><time>10:00</time></div><div class="text quiet"><p>Ask kai about it</p></div></div>';
    const ranges = findTextRanges(row, "kai");
    expect(ranges.map((r) => r.toString())).toEqual(["Kai", "kai"]);
  });
});

describe("applyFindHighlights", () => {
  it("highlights both regular .message rows and Talk .rp-between rows", () => {
    const registry = new Map<string, { ranges: Range[] }>();
    const prevCss = Object.getOwnPropertyDescriptor(globalThis, "CSS");
    const prevHighlight = Object.getOwnPropertyDescriptor(globalThis, "Highlight");
    class FakeHighlight {
      ranges: Range[];
      constructor(...ranges: Range[]) {
        this.ranges = ranges;
      }
    }
    Object.defineProperty(globalThis, "CSS", { value: { highlights: registry }, configurable: true, writable: true });
    Object.defineProperty(globalThis, "Highlight", { value: FakeHighlight, configurable: true, writable: true });
    try {
      const stream = document.createElement("div");
      stream.innerHTML = `
        <article class="message" id="g1-m10"><div class="by"><b>Mei</b></div><div class="text"><p>Check kai</p></div></article>
        <div class="rp-talk" id="g1-m20-talk">
          <div class="rp-talkbody">
            <article class="rp-between find-current" id="g1-m20">
              <div><div class="rp-title"><b>Kai</b></div><div class="text quiet"><p>Ping KAI now</p></div></div>
            </article>
          </div>
        </div>
      `;
      applyFindHighlights(stream, 1, new Set([10, 20]), 20, "kai");
      expect(registry.get("chat-hit")?.ranges.map((r) => r.toString())).toEqual(["kai", "Kai", "KAI"]);
      expect(registry.get("chat-active")?.ranges.map((r) => r.toString())).toEqual(["Kai", "KAI"]);
    } finally {
      if (prevCss) Object.defineProperty(globalThis, "CSS", prevCss);
      else delete (globalThis as { CSS?: unknown }).CSS;
      if (prevHighlight) Object.defineProperty(globalThis, "Highlight", prevHighlight);
      else delete (globalThis as { Highlight?: unknown }).Highlight;
    }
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

  it("keeps focus on the decision row when a folded answer on page 1 collapses with its decision on page 2", () => {
    const foldedAnswer: Message = { ...msg(42, "boss", "B: Ship"), answer: { ask: 40, choice: "B" } };
    const decision: Message = msg(40, "lead", "Choose\nB: Ship", "ask");
    expect(resolveMoreHitsIndex([msg(50, "kai", "x"), foldedAnswer], [msg(50, "kai", "x"), decision], 0, 1)).toEqual({
      index: 1,
      shouldJump: false,
    });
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

describe("followsFromNear", () => {
  it("goes along from a few pixels above the end, where no button shows", () => {
    for (const before of [3, 10, 30, LATEST_REVEAL_PX])
      expect(followsFromNear(before + 66, before, false, false)).toBe(true);
  });

  it("leaves a reader who is further up, is moving, or has the button", () => {
    expect(followsFromNear(LATEST_REVEAL_PX + 67, LATEST_REVEAL_PX + 1, false, false)).toBe(false);
    expect(followsFromNear(96, 30, false, true)).toBe(false);
    expect(followsFromNear(96, 30, true, false)).toBe(false);
    expect(followsFromNear(30, 30, false, false)).toBe(false);
  });
});

describe("nextJumpLatestState", () => {
  it("hides and resets unread once the newest message is in view", () => {
    expect(nextJumpLatestState(0, true, 3)).toEqual({ show: false, resetUnread: true });
    expect(nextJumpLatestState(LATEST_HIDE_PX, true, 3)).toEqual({ show: false, resetUnread: true });
    // between the two distances it stays as it was, and new messages below show it
    expect(nextJumpLatestState(LATEST_HIDE_PX + 1, true, 0)).toEqual({ show: true, resetUnread: false });
    expect(nextJumpLatestState(LATEST_HIDE_PX + 1, false, 2)).toEqual({ show: true, resetUnread: false });
    expect(nextJumpLatestState(LATEST_HIDE_PX + 1, false, 0)).toEqual({ show: false, resetUnread: false });
  });

  it("shows once scrolled past LATEST_REVEAL_PX even with zero unread", () => {
    expect(nextJumpLatestState(LATEST_REVEAL_PX, false, 0)).toEqual({ show: false, resetUnread: false });
    expect(nextJumpLatestState(LATEST_REVEAL_PX + 1, false, 0)).toEqual({ show: true, resetUnread: false });
  });
});
