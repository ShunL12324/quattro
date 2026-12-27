// @vitest-environment happy-dom
import { act, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { initI18n } from "../../i18n";
import type { Message } from "../../lib/api";
import type { NoticeParams } from "../../lib/notice";
import { Failure } from "./Failure";

const { api, actions, state } = vi.hoisted(() => {
  const done = () => Promise.resolve();
  const api = { memberAction: vi.fn(done), updateCard: vi.fn(done), updateWork: vi.fn(done) };
  const actions = { fail: vi.fn(), showMemberLog: vi.fn(), openCard: vi.fn() };
  const state: Record<string, unknown> = { api, groups: [], members: {}, cards: {}, messages: {} };
  return { api, actions, state };
});
vi.mock("../../design", () => ({ Icon: () => null, Avatar: () => null }));
vi.mock("../../lib/store", () => ({
  useStore: (pick: (s: unknown) => unknown) => pick(state),
  useTeam: (id: number) => (state.members as Record<number, unknown[]>)[id] ?? [],
  getState: () => state,
  actions,
}));

const failed = {
  member: "rex",
  error: "API Error: Connection refused",
  run: 71,
  seconds: 725,
  card: { id: 12, title: "Fix the rounding" },
};
const message = { id: 9, sender: "system", created_at: "2026-12-26T04:00:00Z" } as Message;

beforeAll(() => initI18n("en"));

let root: Root;
let host: HTMLElement;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  HTMLElement.prototype.showPopover ??= () => {}; // (missing in happy-dom)
  state.groups = [
    { id: 1, thread_tasks: true },
    { id: 2, project: 1, title: "Checkout", work: { owner: "mira" } },
  ];
  state.members = {
    2: [
      { name: "rex", status: "error" },
      { name: "mira", status: "idle" },
    ],
  };
  state.cards = { 2: [{ id: 12, assignee: "rex", status: "doing" }] };
  state.messages = { 2: [message] };
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const show = (params: NoticeParams["turn_failed"]) =>
  act(() => root.render(<Failure m={message} groupId={2} failed={params} rowRef={createRef()} />));
const button = (words: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.includes(words));
const click = (words: string) => act(async () => button(words)!.click());
const choose = (name: string) =>
  act(async () =>
    [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((x) => x.textContent?.includes(name))!.click(),
  );

it("says whose turn failed, after how long, why, and on what", () => {
  show(failed);
  for (const words of ["12", "API Error: Connection refused", "#12 Fix the rounding"])
    expect(host.textContent).toContain(words);
  expect(host.textContent).not.toContain("Checkout");
});

it("opens the log of the turn that failed", async () => {
  show(failed);
  await click("Open log");
  expect(actions.showMemberLog).toHaveBeenCalledWith("rex", 71);
});

it("tries again, or gives the task to another member", async () => {
  show(failed);
  await click("Retry");
  expect(api.memberAction).toHaveBeenCalledWith(2, "rex", "retry");
  await click("Give to someone else");
  await choose("Mira");
  expect(api.updateCard).toHaveBeenCalledWith(2, 12, { assignee: "mira" });
});

it("gives on the thread when the member answers for it and had no task", async () => {
  state.groups = [
    { id: 1, thread_tasks: true },
    { id: 2, project: 1, title: "Checkout", work: { owner: "rex" } },
  ];
  show({ ...failed, card: null });
  expect(host.textContent).toContain("Checkout");
  await click("Give to someone else");
  await choose("Mira");
  expect(api.updateWork).toHaveBeenCalledWith(2, { owner: "mira" });
});

it("leaves the buttons to the newest failure of the member", () => {
  const again = (card: number) => ({
    ...message,
    id: 10,
    kind: "system",
    meta: { code: "turn_failed", params: { ...failed, card: { id: card, title: "x" } } },
  });
  const buttons = () => [...host.querySelectorAll(".event-actions button")].map((b) => b.textContent);
  state.messages = { 2: [message, again(12)] };
  show(failed);
  expect(buttons()).toEqual(["Open log"]);
  // at another task: this one can still go to somebody else
  state.messages = { 2: [message, again(13)] };
  show({ ...failed });
  expect(buttons()).toEqual(["Give to someone else", "Open log"]);
});

it("offers only what still has something behind it", () => {
  // someone else has the task by now
  state.cards = { 2: [{ id: 12, assignee: "mira", status: "doing" }] };
  show(failed);
  expect(button("Give to someone else")).toBeUndefined();
  // the member goes on again; an older daemon's notice names neither turn nor task
  state.members = { 2: [{ name: "rex", status: "working" }] };
  show({ member: "rex", error: "it broke" });
  expect([...host.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Open log"]);
});
