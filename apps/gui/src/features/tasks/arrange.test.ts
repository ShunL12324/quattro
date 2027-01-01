import { expect, it } from "vitest";

import { type Card, type Message } from "../../lib/api";
import { arrange } from "./arrange";

const READ = { seen: { 1: 50 }, closings: { since: {}, read: {} } };

const card = (id: number, more: Partial<Card> = {}) =>
  ({
    ...{ id, group_id: 1, title: `Task ${id}`, body: "", status: "doing", flags: [], assignee: null, parent: null },
    ...{ children: [], after: [], waiting_on: [], unblocks: [], usage: null, created_by: "lead" },
    ...{ created_at: "2026-12-15T10:00:00Z", updated_at: `2026-12-15T10:00:${id}Z` },
    ...more,
  }) as Card;
const ask = (id: number, sender: string) =>
  ({ id, sender, kind: "decision", text: "Which one?" }) as unknown as Message;
const problem = (by: string) => ({ kind: "problem", by, at: "", message: 1, text: "No key" }) as Card["open"];
const ids = (list: { card: Card }[]) => list.map((e) => e.card.id);

it("puts every task in one place: asked, stuck, in progress, to do", () => {
  const cards = [
    card(10, { assignee: "mira", flags: ["needs"], asks: 90 }),
    card(11, { assignee: "iris", open: problem("iris") }),
    card(12, { assignee: "june" }),
    card(13, { status: "todo", waiting_on: [12], after: [12] }),
    card(14, { status: "todo" }),
    card(15, { status: "done" }),
  ];
  const { asked, stuck, parts } = arrange(1, cards, { 1: [ask(90, "mira")] }, new Set(), READ);
  expect(asked.map((a) => [a.ask?.id, a.card?.id])).toEqual([[90, 10]]);
  expect(ids(stuck)).toEqual([11]);
  expect(ids(parts[0].doing)).toEqual([12]);
  // what can start comes before what waits
  expect(ids(parts[0].todo)).toEqual([14, 13]);
});

it("lists a question that no task names", () => {
  const { asked } = arrange(1, [card(10, { assignee: "mira" })], { 1: [ask(90, "remy")] }, new Set(), READ);
  expect(asked).toEqual([{ thread: 1, ask: ask(90, "remy"), card: undefined }]);
});

it("takes a stuck subtask out from under its parent, which stays in progress", () => {
  const cards = [
    card(10, { children: [11, 12] }),
    card(11, { parent: 10, assignee: "iris", open: problem("iris") }),
    card(12, { parent: 10 }),
  ];
  const { stuck, parts } = arrange(1, cards, {}, new Set(), READ);
  expect(ids(stuck)).toEqual([11]);
  expect(parts[0].doing.map((e) => [e.card.id, e.kids.map((k) => k.id), e.all])).toEqual([[10, [12], 2]]);
});

it("sets a task whose last turn failed apart from one that is marked as blocked", () => {
  const cards = [
    card(10, { assignee: "iris" }),
    card(11, { assignee: "iris", flags: ["blocked"] }),
    card(12, { assignee: "june", flags: ["blocked"] }),
  ];
  const { stuck, parts } = arrange(1, cards, {}, new Set([11]), READ);
  expect(stuck.map((s) => [s.card.id, s.failed])).toEqual([
    [12, false],
    [11, true],
  ]);
  expect(ids(parts[0].doing)).toEqual([10]);
});

it("keeps the Main thread's own tasks first, then each thread's, those with work in progress before the others", () => {
  const cards = [
    card(10),
    card(20, { group_id: 2, status: "todo" }),
    card(30, { group_id: 3 }),
    card(31, { group_id: 3, status: "done" }),
  ];
  const { parts } = arrange(1, cards, {}, new Set(), READ);
  expect(parts.map((p) => [p.thread, ids(p.doing), ids(p.todo)])).toEqual([
    [1, [10], []],
    [3, [30], []],
    [2, [], [20]],
  ]);
});

it("sets what was handed in since the boss last read apart, the latest first, and each task stands once", () => {
  const result = (message: number, by = "iris") => ({ text: "Works", message, by, at: `2026-12-15T10:${message}:00Z` });
  const cards = [
    card(10, { children: [11, 12] }),
    card(11, { parent: 10, status: "done", result: result(52) }),
    card(12, { parent: 10 }),
    card(13, { open: { kind: "finished", by: "iris", at: "", message: 55 }, result: result(55) }),
    // read, closed by the boss, or in need of them
    card(14, { status: "done", result: result(50) }),
    card(15, { status: "done", result: result(56, "boss") }),
    card(16, { flags: ["needs"], result: result(57) }),
    // its parts came out with it
    card(17, { status: "done", children: [18], result: result(53) }),
    card(18, { parent: 17, status: "done", result: result(51) }),
  ];
  const { asked, fresh, parts } = arrange(1, cards, {}, new Set(), READ);
  expect(fresh.map((c) => c.id)).toEqual([13, 17, 11]);
  expect(asked.map((a) => a.card?.id)).toEqual([16]);
  expect(parts[0].doing.map((e) => [e.card.id, e.kids.map((k) => k.id), e.done])).toEqual([[10, [12], 1]]);
});
