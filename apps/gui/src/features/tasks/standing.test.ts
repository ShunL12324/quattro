import { expect, test } from "vitest";

import type { Card } from "../../lib/api";
import { type CardStanding, cardStanding } from "../../lib/cards";
import { modelOf, type Read } from "../work/model";
import { toneOf } from "../work/tone";
import { taskPresentation } from "./presentation";

const group = { name: "", created_at: "2026-01-01T00:00:00Z" };
const make = (over: object) =>
  ({
    ...{ id: 1, group_id: 2, title: "Step", status: "doing", assignee: "nina", flags: [] },
    ...{ updated_at: "2026-01-01T00:00:00Z", ...over },
  }) as unknown as Card;

/** The same task on the map; `status`: what its member does. */
function onMap(card: Card, status: string) {
  const read = {
    groups: [
      { ...group, id: 1, threads: true },
      { ...group, id: 2, project: 1, title: "Thread", work: { state: "working", goal: "Goal" } },
    ],
    members: { 1: [], 2: [{ name: "nina", activity: "", status, waiting: null }] },
    cards: { 2: [card] },
    ...{ liveRuns: {}, asks: {}, seen: {} },
  } as unknown as Read;
  return modelOf(read, 1, {}, 2).zones[0].steps.find((s) => s.id === 1)!.state;
}

const open = (kind: string) => ({ open: { kind, by: "nina", at: "", message: 3, text: "x" } });
const needs = { flags: ["needs"] };
const blocked = { flags: ["blocked"] };

// how it stands, its ring in the list, the colour on its page, its state on the map
const cases: [string, object, CardStanding, string, string, string][] = [
  ["finished", { status: "done" }, "done", "muted", "good", "done"],
  ["finished with old flags", { status: "done", flags: ["blocked", "needs"] }, "done", "muted", "good", "done"],
  ["waits for the boss", needs, "boss", "warn", "warn", "ask"],
  ["has a question to the boss and no flag", { asks: 7 }, "boss", "warn", "warn", "ask"],
  ["waits for the boss and is blocked", { flags: ["blocked", "needs"] }, "boss", "warn", "warn", "ask"],
  ["waits for the boss and has a problem", { ...needs, ...open("problem") }, "boss", "warn", "warn", "ask"],
  ["is blocked", blocked, "stuck", "bad", "bad", "bad"],
  ["has a problem", open("problem"), "stuck", "bad", "bad", "bad"],
  ["is blocked and has a question", { ...blocked, ...open("question") }, "stuck", "bad", "bad", "bad"],
  ["is blocked and handed in", { ...blocked, ...open("finished") }, "stuck", "bad", "bad", "bad"],
  ["has a question to a colleague", open("question"), "question", "warn", "warn", "question"],
  ["is handed in", open("finished"), "handed", "accent", "", "handed"],
  ["was sent back", open("sent_back"), "doing", "accent", "", "run"],
  ["is at work", {}, "doing", "accent", "doing", "run"],
  ["has not begun", { status: "todo" }, "todo", "muted", "", ""],
  ["has not begun and is blocked", { status: "todo", ...blocked }, "stuck", "bad", "bad", "bad"],
];

test.each(cases)(
  "a task that %s stands the same in the list, on its page and on the map",
  (_, over, how, ring, page, map) => {
    const card = make(over);
    expect(cardStanding(card)).toBe(how);
    expect(toneOf(card)).toBe(ring);
    expect(taskPresentation(card, [], []).tone).toBe(page);
    // (whatever its member does, unless its turn failed)
    for (const status of ["idle", "working"]) expect(onMap(card, status)).toBe(map);
  },
);

test("a failed turn is red on the map and in the task's row, with or without a mark on the task", () => {
  const failed = { card: 1, member: "nina", engine: "codex", error: "429" };
  for (const over of [{}, blocked, open("question")]) {
    const card = make(over);
    expect(onMap(card, "error")).toBe("bad");
    expect(taskPresentation(card, [], [], failed)).toMatchObject({ tone: "bad", flag: "failed" });
  }
  // (waiting for the boss, handed in)
  expect(onMap(make(needs), "error")).toBe("ask");
  expect(onMap(make(open("finished")), "error")).toBe("handed");
});

test("a dropped task is closed, whatever is still open in it", () => {
  expect(cardStanding(make({ status: "done", dropped: "Not needed", ...needs }))).toBe("dropped");
});
