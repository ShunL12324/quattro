import { expect, it } from "vitest";

import type { Card, Member, Message } from "./api";
import { failedTasks, isRetrying, retryingCard } from "./failed";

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

it("drops from failedTasks and reports retryingCard while a retry is queued or starting", () => {
  const retrying = { "1:iris": { cardId: 1, accepted: true, token: 1 } };
  const s = { members: { 1: [iris] }, cards: { 1: [card(1), card(2)] }, messages: { 1: [failure(1)] }, retrying };
  expect(isRetrying(s, 1, "iris")).toBe(true);
  expect(failedTasks(s, 1)).toEqual([]);
  expect(retryingCard(s, 1, "iris")).toBe(1);

  // still retrying while daemon returns idle before the new turn begins (also without explicit cardId)
  const queued = {
    ...s,
    members: { 1: [{ ...iris, status: "idle" as const }] },
    retrying: { "1:iris": { accepted: true, token: 1 } },
  };
  expect(isRetrying(queued, 1, "iris")).toBe(true);
  expect(retryingCard(queued, 1, "iris")).toBe(1);

  // cleared as soon as the member is working
  const running = { ...s, members: { 1: [{ ...iris, status: "working" as const }] } };
  expect(isRetrying(running, 1, "iris")).toBe(false);
  expect(retryingCard(running, 1, "iris")).toBeUndefined();
});

it("carries live member.retry and final tries count on failedTasks", () => {
  const retry = { n: 2, of: 5, at: "2027-01-01T14:35:00Z" };
  const waiting = { ...iris, retry };
  const withRetry = failedTasks(
    { members: { 1: [waiting] }, cards: { 1: [card(1)] }, messages: { 1: [failure(1)] } },
    1,
  );
  expect(withRetry[0]?.retry).toEqual(retry);

  const finalMsg = {
    ...failure(1),
    meta: { code: "turn_failed", params: { member: "iris", error: "502", tries: 5, card: { id: 1, title: "" } } },
  } as unknown as Message;
  const finalFailed = failedTasks({ members: { 1: [iris] }, cards: { 1: [card(1)] }, messages: { 1: [finalMsg] } }, 1);
  expect(finalFailed[0]?.retry).toBeNull();
  expect(finalFailed[0]?.tries).toBe(5);
});
