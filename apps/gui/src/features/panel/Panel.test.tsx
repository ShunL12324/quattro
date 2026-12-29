// @vitest-environment happy-dom
// Right-panel proportions, saved splits, short-frame divider clamping, pane toggles, grouped Tasks, and roster controls.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { initI18n } from "../../i18n";
import type { Card, Member } from "../../lib/api";
import type * as StoreModule from "../../lib/store";
import type { OpenStage, PanelView } from "../../lib/store";
import * as overview from "../space/overview";
import { shop } from "../space/scenes";
import { Tasks } from "../tasks/Tasks";
import { Panel } from "./Panel";
import { DEFAULT, keep, saved } from "./shares";

const { toggleViewSpy, showTabSpy, setStageOpenSpy, loadProjectCardsSpy, openCardSpy, store } = vi.hoisted(() => {
  const store = {
    state: {} as Record<string, unknown>,
  };
  return {
    toggleViewSpy: vi.fn<(v: PanelView) => void>(),
    showTabSpy: vi.fn<(...args: unknown[]) => void>(),
    setStageOpenSpy: vi.fn<(stage: OpenStage, open: boolean) => void>(),
    loadProjectCardsSpy: vi.fn<(...args: unknown[]) => Promise<void>>(),
    openCardSpy: vi.fn<(...args: unknown[]) => void>(),
    store,
  };
});

vi.mock("../../lib/store", async (load) => {
  const actual = await load<typeof StoreModule>();
  return {
    ...actual,
    useStore: (select: (s: unknown) => unknown) => select(store.state),
    getState: () => store.state,
    useTeam: (id: number) => (store.state.members as Record<number, Member[]> | undefined)?.[id] ?? [],
    actions: {
      ...actual.actions,
      toggleView: (v: PanelView) => toggleViewSpy(v),
      showTab: (...args: unknown[]) => showTabSpy(...args),
      unfoldTasks: (id: number | null) => {
        store.state.tasksOpenIn = id;
      },
      setStageOpen: (stage: OpenStage, open: boolean) => setStageOpenSpy(stage, open),
      loadProjectCards: (...args: unknown[]) => loadProjectCardsSpy(...args),
      openCard: (...args: unknown[]) => openCardSpy(...args),
    },
  };
});

vi.mock("../space/SpaceView", () => ({
  SpaceView: ({ project, active }: { project: number; active: number }) => (
    <div data-testid="space-view" data-project={project} data-active={active} />
  ),
}));

vi.mock("../space/Counts", () => ({
  Counts: () => <span data-testid="members-counts" />,
}));

vi.mock("../members/Recruit", () => ({
  Recruit: ({ groupId, onClose }: { groupId: number; onClose: () => void }) => (
    <div data-testid="recruit-dialog" data-group={groupId}>
      <button type="button" aria-label="x" onClick={onClose} />
    </div>
  ),
}));

vi.mock("./TabPane", () => ({
  TabPane: ({ tab }: { tab: string }) => <div data-testid={`tab-pane-${tab}`} />,
}));

vi.mock("../tasks/Finished", () => ({
  Finished: ({ cards, onClose }: { cards: Card[]; onClose: () => void }) => (
    <div data-testid="finished-dialog" data-count={cards.length}>
      <button type="button" aria-label="x" onClick={onClose} />
    </div>
  ),
}));

vi.mock("../tasks/NewTaskDialog", () => ({
  NewTaskDialog: ({ groupId, onClose }: { groupId: number; onClose: () => void }) => (
    <div data-testid="new-task-dialog" data-group={groupId}>
      <button type="button" aria-label="x" onClick={onClose} />
    </div>
  ),
}));

let host: HTMLDivElement | null = null;
let root: Root | null = null;

beforeAll(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("QAvatars", { pulsePhase: () => 0 });
  vi.stubGlobal("QIcons", { icon: () => "" });
  await initI18n("en");
});

beforeEach(() => {
  localStorage.removeItem("quattro.panelShares");
  toggleViewSpy.mockReset();
  showTabSpy.mockReset();
  setStageOpenSpy.mockReset();
  loadProjectCardsSpy.mockReset();
  openCardSpy.mockReset();
  store.state = {
    ...shop.read,
    connected: true,
    api: { runs: async () => [] },
    quota: {},
    member: null,
    panelViews: { members: true, tasks: true, project: true },
    panelTab: "changes",
    changes: {},
    changesSeq: 0,
    stagesOpen: { doing: false, todo: false },
    stageShown: { doing: 50, todo: 50 },
    openCard: null,
    // (most tests read the list: unfolded under the map)
    tasksOpenIn: 4,
  };
});

afterEach(() => {
  if (root) {
    act(() => root!.unmount());
    root = null;
  }
  host?.remove();
  host = null;
  vi.restoreAllMocks();
});

function renderPanel(active = 4) {
  if (!host) {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  }
  act(() => root!.render(<Panel project={shop.project} active={active} tasks={<Tasks groupId={active} />} />));
  return host;
}

function setHeights(panel: HTMLElement, heights: Partial<Record<PanelView, number>>) {
  for (const [view, h] of Object.entries(heights)) {
    const el = panel.querySelector<HTMLElement>(`:scope > .panel-view[data-view="${view}"]`);
    if (el) Object.defineProperty(el, "offsetHeight", { configurable: true, value: h });
  }
}

it("applies the new 57/21/22 default proportions to new users and preserves saved splits for returning users", () => {
  expect(saved()).toEqual(DEFAULT);
  expect(DEFAULT).toEqual({ members: 57, tasks: 21, project: 22 });

  const el = renderPanel(4);
  const grow = (v: PanelView) => el.querySelector<HTMLElement>(`.panel-view[data-view="${v}"]`)?.style.flexGrow;
  expect([grow("members"), grow("tasks"), grow("project")]).toEqual(["57", "21", "22"]);

  // Returning user with saved divider positions keeps them across mount and pane toggle
  const custom = { members: 30, tasks: 45, project: 25 };
  keep(custom, null);
  expect(saved()).toEqual(custom);
  renderPanel(4);
  store.state.panelViews = { members: true, tasks: false, project: true };
  renderPanel(4);
  store.state.panelViews = { members: true, tasks: true, project: true };
  renderPanel(4);
  expect([grow("members"), grow("tasks"), grow("project")]).toEqual(["30", "45", "25"]);

  // Invalid persisted payloads fall back cleanly to the new defaults
  for (const bad of ["null", '{"members":0,"tasks":50,"project":50}', '{"members":"NaN","tasks":20,"project":20}']) {
    localStorage.setItem("quattro.panelShares", bad);
    expect(saved()).toEqual(DEFAULT);
  }
});

it("enforces per-view divider minimums, handles short frames safely, persists drags, and resets on Home or double-click", () => {
  const el = renderPanel(4);
  const panel = el.querySelector<HTMLElement>(".panel")!;
  setHeights(panel, { members: 440, tasks: 160, project: 170 });

  const split = panel.querySelector<HTMLElement>('.panel-split[data-split-above="members"][data-split-below="tasks"]')!;
  expect(split).toBeTruthy();
  split.setPointerCapture = vi.fn();

  // Dragging far up clamps Members at 180 px (not 76 px) and releases cleanly on lostpointercapture
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
    cb(0);
    return 1;
  });
  act(() => {
    split.dispatchEvent(new PointerEvent("pointerdown", { button: 0, clientY: 500, pointerId: 1, bubbles: true }));
    split.dispatchEvent(new PointerEvent("pointermove", { clientY: 100, pointerId: 1, bubbles: true }));
    split.dispatchEvent(new Event("lostpointercapture"));
  });
  const afterUp = saved();
  expect(afterUp.members).toBeCloseTo((78 * 180) / 600, 1);
  expect(afterUp.tasks).toBeCloseTo((78 * 420) / 600, 1);

  // Double-click resets back to defaults and clears localStorage
  act(() => {
    split.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  });
  expect(localStorage.getItem("quattro.panelShares")).toBeNull();
  expect(saved()).toEqual(DEFAULT);

  // Short frame (both = 160 px < 180 + 76): scales proportionally without inverting bounds or hitting zero
  setHeights(panel, { members: 110, tasks: 50, project: 50 });
  act(() => {
    split.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
  });
  const afterShort = saved();
  expect(afterShort.members).toBeGreaterThan(0);
  expect(afterShort.tasks).toBeGreaterThan(0);
  expect(afterShort.members + afterShort.tasks).toBeCloseTo(DEFAULT.members + DEFAULT.tasks, 4);

  // Home restores default shares
  act(() => {
    split.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }));
  });
  expect(saved()).toEqual(DEFAULT);
});

it("updates pane toggles and visible dividers cleanly when panes are turned on and off", () => {
  const el = renderPanel(4);
  const buttons = [...el.querySelectorAll<HTMLButtonElement>(".view-switch .tool[data-panel-view]")];
  expect(buttons.map((b) => [b.dataset.panelView, b.getAttribute("aria-pressed")])).toEqual([
    ["members", "true"],
    ["tasks", "true"],
    ["project", "true"],
  ]);
  act(() => buttons[1].click());
  expect(toggleViewSpy).toHaveBeenCalledWith("tasks");

  // Hiding Tasks leaves one divider connecting Members directly to Project
  store.state.panelViews = { members: true, tasks: false, project: true };
  renderPanel(4);
  const splitsAfterHideTasks = [...el.querySelectorAll<HTMLElement>(".panel-split")].map((s) => [
    s.dataset.splitAbove,
    s.dataset.splitBelow,
  ]);
  expect(splitsAfterHideTasks).toEqual([["members", "project"]]);

  // Hiding Members removes the Members pane and leaves only Tasks/Project
  store.state.panelViews = { members: false, tasks: true, project: true };
  renderPanel(4);
  expect(el.querySelector('.panel-view[data-view="members"]')).toBeNull();
  const splitsAfterHideMembers = [...el.querySelectorAll<HTMLElement>(".panel-split")].map((s) => [
    s.dataset.splitAbove,
    s.dataset.splitBelow,
  ]);
  expect(splitsAfterHideMembers).toEqual([["tasks", "project"]]);
});

it("omits MembersHead in thread view, keeps roster controls reachable, and keeps MembersHead in project overview", () => {
  const el = renderPanel(4);
  // Thread view: no MembersHead, collapsed roster line shows count and working summary
  expect(el.querySelector(".team-surface > .view-head")).toBeNull();
  const teamList = el.querySelector<HTMLElement>(".team-list")!;
  expect(teamList.dataset.open).toBe("false");
  const rosterBtn = teamList.querySelector<HTMLButtonElement>(".quiet-line")!;
  expect(rosterBtn.getAttribute("aria-expanded")).toBe("false");
  expect(rosterBtn.querySelector(".quiet-detail")?.textContent).toContain("working");

  // Expanding the roster reveals members and Recruit button
  act(() => rosterBtn.click());
  expect(teamList.dataset.open).toBe("true");
  expect(teamList.querySelector(".team-roster-body")).toBeTruthy();
  const addBtn = teamList.querySelector<HTMLButtonElement>(".team-roster-add")!;
  expect(addBtn).toBeTruthy();
  act(() => addBtn.click());
  expect(el.querySelector('[data-testid="recruit-dialog"]')).toBeTruthy();

  // Switching to another thread collapses the roster again
  renderPanel(5);
  expect(el.querySelector<HTMLElement>(".team-list")?.dataset.open).toBe("false");

  // Project overview keeps MembersHead with counts and invite tool, without thread-only roster add/detail
  renderPanel(shop.project);
  expect(el.querySelector(".team-surface > .view-head")).toBeTruthy();
  expect(el.querySelector('[data-testid="members-counts"]')).toBeTruthy();
  const overviewToggle = el.querySelector<HTMLButtonElement>(".team-list .quiet-line")!;
  expect(overviewToggle.querySelector(".quiet-detail")).toBeNull();
  act(() => overviewToggle.click());
  expect(el.querySelector(".team-roster-add")).toBeNull();
});

it("starts Tasks grouped by counts, keeps all task actions reachable, and hides New task on closed threads", () => {
  const cards = shop.read.cards[4] ?? [];
  const expectedDone = cards.filter((c) => c.status === "done" && !c.dropped).length;
  const expectedOpen = cards.filter((c) => c.status === "doing" || c.status === "todo").length;

  const el = renderPanel(4);
  expect(tasksLine(el).querySelector(".board-count")?.textContent).toBe(String(expectedOpen + expectedDone));

  const doingBtn = el.querySelector<HTMLButtonElement>('.board-stage[data-stage="doing"] .board-stage-title')!;
  const todoBtn = el.querySelector<HTMLButtonElement>('.board-stage[data-stage="todo"] .board-stage-title')!;
  expect(doingBtn.getAttribute("aria-expanded")).toBe("false");
  expect(todoBtn.getAttribute("aria-expanded")).toBe("false");

  // Toggling In progress calls setStageOpen
  act(() => doingBtn.click());
  expect(setStageOpenSpy).toHaveBeenCalledWith("doing", true);

  // Opening New task and Done dialog works cleanly
  act(() => newTask(el)!.click());
  expect(el.querySelector('[data-testid="new-task-dialog"]')).toBeTruthy();
  act(() => el.querySelector<HTMLButtonElement>(".task-tab .quiet-line")!.click());
  expect(el.querySelector('[data-testid="finished-dialog"]')?.getAttribute("data-count")).toBe(String(expectedDone));

  // Closed thread hides New task while keeping task groups and Finished accessible
  store.state.groups = shop.read.groups.map((g) => (g.id === 4 ? { ...g, closed_at: "2026-12-28T00:00:00Z" } : g));
  renderPanel(4);
  expect(el.querySelector(".tasks-view > .view-head button.btn")).toBeNull();
  expect(el.querySelector(".task-tab .quiet-line")).toBeTruthy();
});

it("keeps unlinked active members visible above the roster toggle without duplicating people on the map", () => {
  const members4 = shop.read.members[4] ?? [];
  const onMapNames = new Set(members4.map((m) => m.name));
  vi.spyOn(overview, "shownInMapNames").mockReturnValue(onMapNames);
  const offMap: Member = {
    ...(members4[0] ?? ({} as Member)),
    id: 999,
    group_id: 4,
    name: "zoe",
    title: "QA",
    status: "working",
    activity: "Checking logs",
    waiting: null,
  };
  store.state.members = {
    ...shop.read.members,
    [shop.project]: [...(shop.read.members[shop.project] ?? []), { ...offMap, group_id: shop.project }],
    4: [...members4, offMap],
  };
  const el = renderPanel(4);
  const directBusy = [...el.querySelectorAll<HTMLElement>(".team-list > .team-busy > .member")].map(
    (row) => row.dataset.who,
  );
  expect(directBusy).toEqual(["zoe"]);
  const toggle = el.querySelector<HTMLButtonElement>(".team-list > .quiet-line")!;
  expect(toggle.querySelector(".clip")?.textContent).toBe("Others");
});

const inThread = (cards: Card[]) => {
  store.state.cards = { ...shop.read.cards, 4: cards };
};
const view = (el: HTMLElement, v: PanelView) => el.querySelector<HTMLElement>(`.panel-view[data-view="${v}"]`);
const tasksLine = (el: HTMLElement) => el.querySelector<HTMLButtonElement>(".tasks-line > .quiet-line")!;
const newTask = (el: HTMLElement) => el.querySelector<HTMLButtonElement>(".tasks-view > .view-head button.btn");

it("leaves the New task button of an empty thread to the map, and has it in one line when the map is off", () => {
  inThread([]);
  const el = renderPanel(4);
  expect(view(el, "tasks")?.style.display).toBe("none");
  expect(view(el, "project")?.style.display).not.toBe("none");
  expect(el.querySelectorAll(".panel-split")).toHaveLength(1);
  expect(newTask(el)).toBeNull();

  store.state.panelViews = { members: false, tasks: true, project: true };
  renderPanel(4);
  expect(view(el, "tasks")?.style.display).not.toBe("none");
  expect(el.querySelector(".tasks-empty-note")?.textContent).toBe("No tasks in this thread yet.");
  act(() => newTask(el)!.click());
  expect(el.querySelector('[data-testid="new-task-dialog"]')).toBeTruthy();
});

it("keeps the dropped tasks in reach when nothing else is left, with one New task button", () => {
  const card = shop.read.cards[4][0];
  inThread([{ ...card, children: [], parent: null, status: "done", dropped: "Not needed" }]);
  const el = renderPanel(4);
  expect(view(el, "tasks")?.style.display).not.toBe("none");
  expect(el.querySelector(".task-tab .quiet-line")?.textContent).toContain("Dropped");
  expect(tasksLine(el).textContent).toBe("Tasks");
  expect(newTask(el)).toBeNull();

  store.state.panelViews = { members: false, tasks: true, project: true };
  renderPanel(4);
  expect(newTask(el)).toBeTruthy();
});

it("counts the tasks of a thread as its map does: subtasks, not their parent, and none dropped", () => {
  const card = { ...shop.read.cards[4][0], children: [], parent: null, dropped: null, status: "done" } as Card;
  inThread([
    { ...card, id: 901, children: [902, 903, 904] },
    { ...card, id: 902, parent: 901 },
    { ...card, id: 903, parent: 901 },
    { ...card, id: 904, parent: 901, dropped: "Not needed" },
    { ...card, id: 905 },
  ]);
  const el = renderPanel(4);
  expect(tasksLine(el).textContent).toBe("Tasks3");
  // all of them are finished: the heading has said how many
  const finished = () => el.querySelector<HTMLButtonElement>('.task-tab .quiet-line[aria-haspopup="dialog"]')!;
  expect(finished().querySelector(".board-count")).toBeNull();
  act(() => finished().click());
  expect(el.querySelector('[data-testid="finished-dialog"]')?.getAttribute("data-count")).toBe("2");

  inThread([...(store.state.cards as Record<number, Card[]>)[4], { ...card, id: 906, status: "todo" }]);
  renderPanel(4);
  expect(tasksLine(el).textContent).toBe("Tasks4");
  expect(finished().querySelector(".board-count")?.textContent).toBe("3");

  // a finished subtask of an open task counts too, as over the map
  inThread([
    ...(store.state.cards as Record<number, Card[]>)[4],
    { ...card, id: 907, status: "doing", children: [908, 909] },
    { ...card, id: 908, parent: 907 },
    { ...card, id: 909, parent: 907, status: "doing" },
  ]);
  renderPanel(4);
  expect(tasksLine(el).textContent).toBe("Tasks6");
  expect(finished().querySelector(".board-count")?.textContent).toBe("4");
});

it("starts the tasks under the map as one line that unfolds, with New task beside it", () => {
  store.state.tasksOpenIn = null;
  const el = renderPanel(4);
  const splits = () =>
    [...el.querySelectorAll<HTMLElement>(".panel-split")].map((s) => `${s.dataset.splitAbove}-${s.dataset.splitBelow}`);
  expect(tasksLine(el).getAttribute("aria-expanded")).toBe("false");
  expect(el.querySelector(".task-tab")).toBeNull();
  expect(view(el, "tasks")?.dataset.folded).toBe("true");
  expect(splits()).toEqual(["members-project"]);

  // New task leaves it folded
  act(() => newTask(el)!.click());
  expect(el.querySelector('[data-testid="new-task-dialog"]')).toBeTruthy();
  renderPanel(4);
  expect(el.querySelector(".task-tab")).toBeNull();

  const line = tasksLine(el);
  act(() => line.click());
  renderPanel(4);
  // (the same button: the focus stays on it)
  expect(tasksLine(el)).toBe(line);
  expect(line.getAttribute("aria-expanded")).toBe("true");
  expect(el.querySelector(".task-tab .board-stage")).toBeTruthy();
  expect(splits()).toEqual(["members-tasks", "tasks-project"]);

  // another thread starts folded; with the map off, and in the overview, there is no line
  renderPanel(5);
  expect(tasksLine(el).getAttribute("aria-expanded")).toBe("false");
  store.state.panelViews = { members: false, tasks: true, project: true };
  renderPanel(5);
  expect(tasksLine(el)).toBeNull();
  expect(el.querySelector(".task-tab")).toBeTruthy();
  store.state.panelViews = { members: true, tasks: true, project: true };
  renderPanel(shop.project);
  expect(tasksLine(el)).toBeNull();
  expect(splits()).toEqual(["members-tasks", "tasks-project"]);
});

it("divides what the folded line leaves by the saved sizes, and gives the tasks theirs back unfolded", () => {
  const custom = { members: 30, tasks: 45, project: 25 };
  keep(custom, null);
  store.state.tasksOpenIn = null;
  const el = renderPanel(4);
  const grow = () => (["members", "tasks", "project"] as const).map((v) => Number(view(el, v)!.style.flexGrow));
  expect(grow()).toEqual([30, 0, 25]);

  // the one divider moves height between map and project; the tasks' share stays as it was
  setHeights(el.querySelector<HTMLElement>(".panel")!, { members: 440, tasks: 32, project: 360 });
  const split = el.querySelector<HTMLElement>(".panel-split")!;
  act(() => void split.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })));
  expect(saved().members).toBeCloseTo((55 * 456) / 800, 5);
  expect(saved().tasks).toBe(45);
  expect(saved().members + saved().project).toBeCloseTo(55, 5);
  expect(grow()[1]).toBe(0);

  const kept = saved();
  act(() => tasksLine(el).click());
  renderPanel(4);
  expect(grow()).toEqual([kept.members, 45, kept.project]);
  act(() => tasksLine(el).click());
  renderPanel(4);
  expect(grow()).toEqual([kept.members, 0, kept.project]);
  expect(saved()).toEqual(kept);

  const again = el.querySelector<HTMLElement>(".panel-split")!;
  act(() => void again.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true })));
  expect(localStorage.getItem("quattro.panelShares")).toBeNull();
});
