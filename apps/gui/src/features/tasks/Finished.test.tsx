// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { initI18n } from "../../i18n";
import { type Card } from "../../lib/api";
import type * as StoreModule from "../../lib/store";
import { Tasks } from "./Tasks";

const { state, toggleCard } = vi.hoisted(() => ({
  state: {},
  toggleCard: vi.fn<(id: number) => void>(),
}));
vi.mock("../../design", () => ({ Icon: () => <svg />, Avatar: () => <span /> }));
vi.mock("../../lib/store", async (load) => {
  const actual = await load<typeof StoreModule>();
  const nothing = () => Promise.resolve();
  return {
    ...actual,
    useStore: (select: (s: unknown) => unknown) => select(state),
    useTeam: () => [],
    actions: {
      ...actual.actions,
      toggleCard,
      loadClosedCards: nothing,
      loadOffice: nothing,
      loadProjectCards: nothing,
    },
  };
});

const card = (id: number, more: Partial<Card>) =>
  ({
    ...{ id, group_id: 4, title: `Task ${id}`, body: "", status: "done", flags: [], assignee: null, parent: null },
    ...{ children: [], after: [], waiting_on: [], unblocks: [], usage: null, created_by: "lead" },
    ...{ created_at: "2026-12-15T10:00:00Z", updated_at: `2026-12-15T10:00:${id}Z` },
    ...more,
  }) as Card;

let host: HTMLDivElement;
let root: Root;
const render = (groupId: number, cards: Card[], more: object = {}) => {
  Object.assign(state, {
    groups: [
      { id: 1, name: "Shop" },
      { id: 4, name: "Checkout", project: 1 },
    ],
    cards: { 1: [], 4: cards },
    members: {},
    messages: {},
    api: { messages: () => Promise.resolve([]) },
    panelViews: { members: true, tasks: true, project: true },
    asks: {},
    liveRuns: {},
    openCard: null,
    taskDetail: null,
    taskFrom: null,
    retrying: {},
    active: groupId,
    seen: {},
    closings: { since: {}, read: {} },
    stay: null,
    ...more,
  });
  act(() => root.render(<Tasks groupId={groupId} />));
};
const line = () => host.querySelector<HTMLButtonElement>(".task-rest > .quiet-line");
const rows = () => [...document.querySelectorAll<HTMLButtonElement>(".task-rest .task-card .task-body")];

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // happy-dom has no popovers
  HTMLElement.prototype.showPopover ??= () => {};
  HTMLElement.prototype.hidePopover ??= () => {};
  toggleCard.mockClear();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren(); // (a closing window stays until its animation ends)
  vi.unstubAllGlobals();
});

it("lists and opens a finished subtask of an open task, also when nothing else is finished", () => {
  render(4, [
    card(10, { status: "doing", children: [11, 12] }),
    card(11, { parent: 10 }),
    card(12, { parent: 10, status: "todo" }),
  ]);
  expect(line()!.querySelector(".board-count")?.textContent).toBe("1");
  act(() => line()!.click());
  expect(rows().map((r) => r.querySelector(".task-title")?.textContent)).toEqual(["Task 11"]);
  act(() => rows()[0].click());
  expect(toggleCard).toHaveBeenCalledExactlyOnceWith(11);
});

it("keeps a finished task in one row with its subtasks, and leaves dropped ones out", () => {
  render(4, [
    card(20, { children: [21, 22] }),
    card(21, { parent: 20 }),
    card(22, { parent: 20 }),
    card(30, { status: "doing", children: [31, 32] }),
    card(31, { parent: 30 }),
    card(32, { parent: 30, dropped: "Not needed" }),
  ]);
  act(() => line()!.click());
  expect(rows().map((r) => r.querySelector(".task-title")?.textContent)).toEqual(["Task 31", "Task 20"]);
});

it("lists only whole tasks in the overview", () => {
  render(1, [card(20, {}), card(30, { status: "doing", children: [31] }), card(31, { parent: 30 })]);
  act(() => line()!.click());
  expect(rows().map((r) => r.querySelector(".task-title")?.textContent)).toEqual(["Task 20"]);
});

it("finds a finished task by its name or number, once there are many", () => {
  render(4, [card(20, {}), card(21, {})]);
  act(() => line()!.click());
  expect(host.querySelector(".task-rest input")).toBeNull();

  const many = Array.from({ length: 30 }, (_, i) => card(20 + i, {}));
  render(4, many);
  const input = host.querySelector<HTMLInputElement>(".task-rest input")!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "#27");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(rows().map((r) => r.querySelector(".task-title")?.textContent)).toEqual(["Task 27"]);
});

it("unfolds the finished for a task a link leads to", () => {
  render(4, [card(20, {}), card(21, {})]);
  expect(line()!.getAttribute("aria-expanded")).toBe("false");
  Object.assign(state, { taskDetail: 20, openCard: 20 });
  act(() => root.render(<Tasks key="again" groupId={4} />));
  expect(line()!.getAttribute("aria-expanded")).toBe("true");
  expect(host.querySelector("#task-20")!.classList.contains("is-open")).toBe(true);
});

const part = (name: string) =>
  [...host.querySelectorAll(`.task-section[data-section="${name}"] .task-copy`)].map((c) =>
    [...c.children].map((x) => x.textContent),
  );
const handedIn = (message: number) => ({ text: "It works", message, by: "iris", at: "2026-12-15T10:00:00Z" });

it("shows a new result near the top until the boss leaves the thread, then under Finished", () => {
  const cards = [
    card(20, { assignee: "iris", result: handedIn(40) }),
    card(21, {}),
    card(22, { status: "doing", assignee: "mira" }),
  ];
  // they came when 30 was the last they had seen, and have read everything since
  render(4, cards, { seen: { 4: 41 }, stay: { id: 4, seen: 30 } });
  expect(part("result")).toEqual([["Task 20", "Iris · It works"]]);
  expect([...host.querySelectorAll(".task-section")].map((s) => s.getAttribute("data-section"))).toEqual([
    "result",
    "doing",
  ]);
  expect(line()!.querySelector(".board-count")?.textContent).toBe("1");
  render(4, cards, { seen: { 4: 41 }, stay: { id: 4, seen: 41 } });
  expect(part("result")).toEqual([]);
  expect(line()!.querySelector(".board-count")?.textContent).toBe("2");
});

it("says in the Main thread which thread a new result is from", () => {
  render(1, [card(20, { assignee: "iris", result: handedIn(40) })]);
  expect(part("result")).toEqual([["Task 20", "It works", "Iris · Checkout"]]);
  expect(line()).toBeNull();
});

it("says in plain words what only the boss can repair", async () => {
  await initI18n("en");
  const error = "agy session/new: Authentication required";
  render(4, [card(20, { status: "doing", assignee: "iris" })], {
    members: { 4: [{ name: "iris", engine: "agy", status: "error", activity: error }] },
  });
  expect(host.querySelector(".chat-link.bad")?.textContent).toBe("Antigravity is not signed in");
});
