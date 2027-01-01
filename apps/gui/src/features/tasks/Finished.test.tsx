// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { type Card } from "../../lib/api";
import type * as StoreModule from "../../lib/store";
import { Tasks } from "./Tasks";

const { state, openCard } = vi.hoisted(() => ({
  state: {},
  openCard: vi.fn<(id: number) => void>(),
}));
vi.mock("../../design", () => ({ Icon: () => <svg />, Avatar: () => <span /> }));
vi.mock("../../lib/store", async (load) => {
  const actual = await load<typeof StoreModule>();
  const nothing = () => Promise.resolve();
  return {
    ...actual,
    useStore: (select: (s: unknown) => unknown) => select(state),
    useTeam: () => [],
    actions: { ...actual.actions, openCard, loadClosedCards: nothing, loadOffice: nothing, loadProjectCards: nothing },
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
const render = (groupId: number, cards: Card[]) => {
  Object.assign(state, {
    groups: [
      { id: 1, name: "Shop" },
      { id: 4, name: "Checkout", project: 1 },
    ],
    cards: { 1: [], 4: cards },
    members: {},
    panelViews: { members: true, tasks: true, project: true },
    tasksOpenIn: 4,
    asks: {},
    liveRuns: {},
    openCard: null,
    active: groupId,
  });
  act(() => root.render(<Tasks groupId={groupId} />));
};
const line = () => host.querySelector<HTMLButtonElement>('.task-tab .quiet-line[aria-haspopup="dialog"]');
const rows = () => [...document.querySelectorAll<HTMLButtonElement>(".finished-row")];

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // happy-dom has no popovers
  HTMLElement.prototype.showPopover ??= () => {};
  HTMLElement.prototype.hidePopover ??= () => {};
  openCard.mockClear();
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
  expect(rows().map((r) => r.querySelector(".fill")?.textContent)).toEqual(["Task 11"]);
  act(() => rows()[0].click());
  expect(openCard).toHaveBeenCalledExactlyOnceWith(11);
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
  expect(rows().map((r) => r.querySelector(".fill")?.textContent)).toEqual(["Task 31", "Task 20"]);
});

it("lists only whole tasks in the overview", () => {
  render(1, [card(20, {}), card(30, { status: "doing", children: [31] }), card(31, { parent: 30 })]);
  act(() => line()!.click());
  expect(rows().map((r) => r.querySelector(".fill")?.textContent)).toEqual(["Task 20"]);
});
