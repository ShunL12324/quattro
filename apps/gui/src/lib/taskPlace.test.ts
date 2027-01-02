import { beforeEach, expect, it, vi } from "vitest";

import type { Card, Message } from "./api";
import { goToFailure } from "./failed";
import { goTo } from "./focus";
import { goToTask } from "./taskPlace";

const state = vi.hoisted(() => {
  const empty: {
    card: { id?: number };
    messages: Record<number, Message[]>;
    found: Message[];
    failed: { card: number; member: string }[];
  } = { card: {}, messages: {}, found: [], failed: [] };
  return empty;
});
vi.mock("./focus", () => ({ goTo: vi.fn(() => Promise.resolve(true)) }));
vi.mock("./failed", () => ({ failedTasks: () => state.failed, goToFailure: vi.fn(() => Promise.resolve()) }));
vi.mock("./store", () => ({
  getState: () => ({ messages: state.messages, api: { messages: () => Promise.resolve(state.found) } }),
  findCard: (_: unknown, id: number) => (state.card.id === id ? state.card : undefined),
}));

const said = (id: number, text: string, more: Partial<Message> = {}) =>
  ({ id, text, kind: "chat", created_at: `2026-01-0${id}T10:00:00Z`, ...more }) as Message;
const card = (more: Partial<Card> = {}) => {
  state.card = { id: 12, group_id: 7, created_at: "2026-01-03T00:00:00Z", asks: null, ...more };
};

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(state, { messages: {}, found: [], failed: [] });
  card();
});

it("leads to the question that waits, before anything else said of the task", async () => {
  card({ asks: 50, result: { text: "", message: 40, by: "ada", at: "" } });
  await goToTask(12);
  expect(goTo).toHaveBeenCalledExactlyOnceWith(7, 50);
});

it("leads to where it broke off", async () => {
  state.failed = [{ card: 12, member: "ada" }];
  await goToTask(12);
  expect(goToFailure).toHaveBeenCalledExactlyOnceWith(7, "ada");
  expect(goTo).not.toHaveBeenCalled();
});

it("leads to what was handed in, also in another chat", async () => {
  card({ result: { text: "", message: 40, by: "ada", at: "" } });
  await goToTask(12);
  expect(goTo).toHaveBeenLastCalledWith(7, 40);
  card({ open: { kind: "finished", by: "ada", message: 41, at: "", text: "", group_id: 2 } });
  await goToTask(12);
  expect(goTo).toHaveBeenLastCalledWith(2, 41);
});

it("else leads to the last words that name it, a notice only where nobody did", async () => {
  state.messages = { 7: [said(4, "I begin with #card-12"), said(5, "`#12` in code"), said(6, "and #120")] };
  state.found = [said(2, "Plan: #12"), said(8, "moved #12", { kind: "system" })];
  await goToTask(12);
  expect(goTo).toHaveBeenLastCalledWith(7, 4);
  state.messages = {};
  state.found = [said(8, "moved #12", { kind: "system" })];
  await goToTask(12);
  expect(goTo).toHaveBeenLastCalledWith(7, 8);
});

it("where nobody named it, leads to what was said when it was made, or just to the chat", async () => {
  state.messages = { 7: [said(2, "before"), said(4, "after"), said(5, "later")] };
  await goToTask(12);
  expect(goTo).toHaveBeenLastCalledWith(7, 4);
  state.messages = {};
  await goToTask(12);
  expect(goTo).toHaveBeenLastCalledWith(7, null);
  await goToTask(99);
  expect(goTo).toHaveBeenCalledTimes(2);
});
