// @vitest-environment happy-dom
import { beforeEach, expect, it } from "vitest";

import type { Card, Group } from "../api";
import {
  choosePlace,
  closePlace,
  foldPanel,
  layPanelOver,
  moveFold,
  openPlace,
  panelFor,
  placeAlone,
  togglePanel,
  toggleView,
} from "./panel";
import { PANEL_FOLDS_KEY, PANEL_KEY, set, state } from "./state";
import { openCard } from "./views";

const TASKS = { tasks: true, members: false, project: false };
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
    panelViews: TASKS,
    panelTab: "changes",
    panelOpen: true,
    panelOver: false,
    panelFolds: {},
    wayBack: null,
    schedulesOpen: false,
  });
});

it("opens a closed thread, or one without tasks, with the panel folded, and every other with it open", () => {
  expect([1, 2, 3, 4, 5].map(enter)).toEqual([true, true, false, false, true]);
  // without the thread's count, its tasks say it
  set({ cards: { 6: [] } });
  expect(enter(6)).toBe(false);
  set({ cards: { 6: [{ id: 9 } as Card] } });
  expect(enter(6)).toBe(true);
});

it("keeps what the boss chose in a thread, also over a restart, and nothing the app did by itself", () => {
  enter(4);
  togglePanel();
  enter(2);
  foldPanel(true);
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

it("opens the panel for a link to a task", () => {
  expect(enter(4)).toBe(false);
  set({ cards: { 4: [{ id: 9, group_id: 4 } as Card] } });
  openCard(9);
  expect(state.panelOpen).toBe(true);
  expect(state.panelFolds).toEqual({});
});

it("leads back from the project's members and documents to what the panel showed", () => {
  choosePlace("files");
  openPlace("members");
  expect([placeAlone(state), state.panelOpen]).toEqual(["members", true]);
  // from one to the other the way back stays
  openPlace("library");
  expect(placeAlone(state)).toBe("library");
  closePlace();
  expect([state.panelViews.project, state.panelTab, state.panelOpen]).toEqual([true, "files", true]);
  // it is not what the next start begins with
  expect(JSON.parse(localStorage.getItem(PANEL_KEY)!)).toMatchObject({ members: false, project: true, tab: "files" });

  enter(3);
  openPlace("members");
  expect(state.panelOpen).toBe(true);
  closePlace();
  expect(state.panelOpen).toBe(false);
});

it("keeps the project's members open from thread to thread, and goes back to the thread it is in", () => {
  openPlace("members");
  enter(4);
  expect([placeAlone(state), state.panelOpen]).toEqual(["members", true]);
  closePlace();
  expect([state.panelViews, state.panelOpen]).toEqual([TASKS, false]);
});

it("shows the members under the tasks, which is no place of its own", () => {
  toggleView("members");
  expect([placeAlone(state), state.panelViews.tasks, state.panelViews.members]).toEqual([null, true, true]);
  toggleView("members");
  expect(state.panelViews).toEqual(TASKS);
});
