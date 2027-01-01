import { expect, it } from "vitest";

import type { Card, Member, Message } from "./api";
import { failedTasks } from "./failed";

const card = (id: number, more: Partial<Card> = {}) =>
  ({
    id,
    group_id: 1,
    title: `Task ${id}`,
    status: "doing",
    flags: [],
    assignee: "iris",
    children: [],
    ...more,
  }) as Card;
const iris = { name: "iris", status: "error", activity: "429" } as Member;
const failure = (named: number | null) =>
  ({
    ...{ id: 5, sender: "system", kind: "system", text: "" },
    meta: {
      code: "turn_failed",
      params: { member: "iris", error: "429", card: named && { id: named, title: "" } },
    },
  }) as unknown as Message;
const ids = (cards: Card[], messages?: Message[], member = iris) =>
  failedTasks({ members: { 1: [member] }, cards: { 1: cards }, messages: messages && { 1: messages } }, 1).map(
    (f) => f.card,
  );

it("of a member's two tasks only the one the failed turn was at has failed", () => {
  expect(ids([card(1), card(2)], [failure(1)])).toEqual([1]);
  // the turn was at no task
  expect(ids([card(1)], [failure(null)])).toEqual([]);
});

it("names the only task in progress where the chat is not read, and none of several", () => {
  expect(ids([card(1), card(2, { status: "todo" })])).toEqual([1]);
  expect(ids([card(1), card(2)])).toEqual([]);
});

it("a bare mark gives way to the failure, a reported problem or a question to the boss does not", () => {
  const problem = { kind: "problem", text: "No key" } as Card["open"];
  expect(ids([card(1, { flags: ["blocked"] })], [failure(1)])).toEqual([1]);
  expect(ids([card(1, { open: problem })], [failure(1)])).toEqual([]);
  expect(ids([card(1, { flags: ["needs"] })], [failure(1)])).toEqual([]);
});

it("is over once the member goes on, or the task went to somebody else", () => {
  expect(ids([card(1)], [failure(1)], { ...iris, status: "working" })).toEqual([]);
  expect(ids([card(1, { assignee: "june" })], [failure(1)])).toEqual([]);
});
