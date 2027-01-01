import { expect, it } from "vitest";

import type { Card, Group, ThreadWork } from "./api";
import { type Closings, firstListed, newResultOf } from "./newResult";

const at = (hour: number) => `2026-12-24T${String(hour).padStart(2, "0")}:00:00Z`;
const closings: Closings = { since: { 0: at(9) }, read: {} };
const seen = (ids: Record<number, number>) => ({ seen: ids, closings });
const text = (it: Card | Group, read = seen({})) => newResultOf(it, read)?.text;

it("a task's result is new until the boss has read its message, wherever that was written", () => {
  const card = (result: object | null) => ({ id: 5, group_id: 2, title: "Cart", result }) as unknown as Card;
  const result = { text: "Works", message: 40, by: "kai", at: at(10) };
  expect(newResultOf(card(result), seen({ 2: 39 }))).toMatchObject({ text: "Works", at: at(10) });
  expect(text(card(result), seen({ 2: 40 }))).toBeUndefined();
  // the task moved here from another chat
  expect(text(card({ ...result, group_id: 7 }), seen({ 2: 99 }))).toBe("Works");
  expect(text(card({ ...result, group_id: 7 }), seen({ 7: 40 }))).toBeUndefined();
  // none, from an older daemon, or the boss's own words
  for (const none of [null, undefined, { ...result, by: "boss" }]) expect(text(card(none as null))).toBeUndefined();
});

const thread = (over: Partial<Group>) => ({ id: 2, project: 1, name: "a", last_message_id: 80, ...over }) as Group;

it("an open thread has news with its result only, not with any other unread message", () => {
  const reached = { text: "Live", message: 40, by: "kai", at: at(10) };
  const g = thread({ work: { reached } as unknown as ThreadWork });
  expect(text(g, seen({ 2: 39 }))).toBe("Live");
  expect(text(g, seen({ 2: 40 }))).toBeUndefined();
  expect(text(thread({}))).toBeUndefined();
  expect(text(thread({ work: {} as ThreadWork }))).toBeUndefined();
});

it("a closed thread has news when it was closed since, with a result, and that was not read", () => {
  const g = thread({ closed_at: at(10), result: "Live" });
  const read = (more: Partial<Closings>) => ({ seen: {}, closings: { ...closings, ...more } });
  expect(newResultOf(g, read({}))).toEqual({ text: "Live", at: at(10) });
  expect(text(g, read({ read: { 2: at(10) } }))).toBeUndefined();
  // read, opened again, closed again
  expect(text(g, read({ read: { 2: at(8) } }))).toBe("Live");
  expect(text({ ...g, closed_at: at(9) }, read({}))).toBeUndefined();
  expect(text({ ...g, result: undefined }, read({}))).toBeUndefined();
  expect(text({ ...g, merged_into: 3 }, read({}))).toBeUndefined();
  // a paired computer goes by its own clock, and has no news before its threads were listed once
  expect(text({ ...g, host: 3 }, read({}))).toBeUndefined();
  expect(text({ ...g, host: 3 }, read({ since: { 0: at(23), 3: at(9) } }))).toBe("Live");
});

it("what was closed before a computer's threads were first listed is no news", () => {
  const groups = [thread({ closed_at: at(8) }), thread({ closed_at: at(11) }), thread({ host: 3, closed_at: at(20) })];
  const none: Closings = { since: {}, read: {} };
  const first = firstListed(none, groups, [0]);
  expect(first.since).toEqual({ 0: at(11) });
  expect(firstListed(first, [thread({ closed_at: at(12) })], [0])).toBe(first);
  // one that could not be reached is taken later; one with nothing closed has news from the first closing on
  expect(firstListed(first, groups, [0, 3, 4]).since).toEqual({ 0: at(11), 3: at(20), 4: "" });
  const empty = { seen: {}, closings: firstListed(none, [], [0]) };
  expect(text(thread({ closed_at: at(10), result: "Live" }), empty)).toBe("Live");
});
