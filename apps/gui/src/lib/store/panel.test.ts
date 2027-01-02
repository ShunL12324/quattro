// @vitest-environment happy-dom
import { beforeEach, expect, it } from "vitest";

import type { Group } from "../api";
import { foldPanel, layPanelOver, moveFold, panelFor, showPage, togglePanel } from "./panel";
import { PANEL_FOLDS_KEY, set, state } from "./state";

const thread = (id: number, over: Partial<Group> = {}) => ({ id, project: 1, name: `t${id}`, ...over }) as Group;
const steps = (total: number, done = 0) => ({ work: { steps: { total, done } } }) as unknown as Partial<Group>;
/** A thread opens: is the panel open? */
const enter = (id: number) => {
  set({ active: id });
  panelFor(id);
  return state.panelOpen;
};

beforeEach(() => {
  localStorage.clear();
  set({
    groups: [
      { id: 1, name: "app" } as Group,
      thread(2, steps(3)),
      thread(3, steps(0)),
      thread(4, { ...steps(3, 3), closed_at: "2026-12-30T01:00:00Z" }),
      thread(5, steps(2, 2)),
      thread(6),
    ],
    cards: {},
    active: 2,
    panelOpen: true,
    panelOver: false,
    panelFolds: {},
    panelPage: "tasks",
    schedulesOpen: false,
  });
});

it("opens a closed thread with the panel folded, and every other with it open", () => {
  expect([1, 2, 3, 4, 5, 6].map(enter)).toEqual([true, true, true, false, true, true]);
});

it("opens and folds in the Main thread and in one without tasks too", () => {
  for (const id of [1, 3, 6]) {
    enter(id);
    togglePanel();
    expect(state.panelOpen).toBe(false);
    togglePanel();
    expect(state.panelOpen).toBe(true);
  }
});

it("keeps what the boss chose in a thread, also over a restart, and nothing the app did by itself", () => {
  enter(4);
  togglePanel();
  enter(2);
  // (nobody chose this)
  set({ panelOpen: false });
  expect([enter(2), enter(4)]).toEqual([true, true]);
  enter(2);
  togglePanel();
  expect([enter(5), enter(2)]).toEqual([true, false]);
  expect(JSON.parse(localStorage.getItem(PANEL_FOLDS_KEY)!)).toEqual({ 2: true, 4: false });

  moveFold(2, 5);
  moveFold(4, null);
  expect(state.panelFolds).toEqual({ 5: true });
});

it("leaves the panel alone in a narrow window, where the boss's press is not a choice for the thread", () => {
  layPanelOver(true);
  expect(state.panelOpen).toBe(false);
  expect(enter(5)).toBe(false);
  togglePanel();
  expect(state.panelFolds).toEqual({});
  layPanelOver(false);
  expect(state.panelOpen).toBe(true);
});

it("opens for a page that is asked for, which is no choice for the thread", () => {
  enter(4);
  set({ schedulesOpen: true });
  showPage("members");
  expect([state.panelPage, state.panelOpen, state.schedulesOpen]).toEqual(["members", true, false]);
  foldPanel(true);
  expect([state.panelPage, state.panelOpen, state.panelFolds]).toEqual(["members", false, {}]);
});
