// @vitest-environment happy-dom
// The side panel: one view under its tab, several together with dividers, and the head over the tasks.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { initI18n } from "../../i18n";
import type { Card, Member } from "../../lib/api";
import type * as StoreModule from "../../lib/store";
import type { PanelView } from "../../lib/store";
import { shop } from "../space/scenes";
import { Tasks } from "../tasks/Tasks";
import { Panel } from "./Panel";
import { DEFAULT, LEAST, saved } from "./shares";

const { choosePlaceSpy, setTaskViewSpy, store } = vi.hoisted(() => {
  const store = {
    state: {} as Record<string, unknown>,
  };
  return {
    choosePlaceSpy: vi.fn<(place: string) => void>(),
    setTaskViewSpy: vi.fn<(place: string, view: string) => void>(),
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
      choosePlace: (place: string) => choosePlaceSpy(place),
      setTaskView: (place: string, view: string) => setTaskViewSpy(place, view),
      loadOffice: async () => {},
      loadProjectCards: async () => {},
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
  // (happy-dom has no popovers)
  Object.assign(HTMLElement.prototype, { showPopover: () => {}, hidePopover: () => {} });
  await initI18n("en");
});

beforeEach(() => {
  localStorage.removeItem("quattro.panelHeights");
  choosePlaceSpy.mockReset();
  setTaskViewSpy.mockReset();
  store.state = {
    ...shop.read,
    connected: true,
    api: { runs: async () => [] },
    quota: {},
    member: null,
    panelViews: { members: false, tasks: true, project: false },
    taskViews: { main: "map", thread: "list" },
    panelTab: "files",
    changes: {},
    changesSeq: 0,
    openCard: null,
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

const view = (el: HTMLElement, v: PanelView) => el.querySelector<HTMLElement>(`.panel-view[data-view="${v}"]`);
const showing = (el: HTMLElement) =>
  (["tasks", "members", "project"] as const).filter((v) => view(el, v) && view(el, v)!.style.display !== "none");
const inThread = (cards: Card[]) => {
  store.state.cards = { ...shop.read.cards, 4: cards };
};
const count = (el: HTMLElement) => el.querySelector(".tasks-count")?.textContent;
const newTask = (el: HTMLElement) => el.querySelector<HTMLButtonElement>(".tasks-new");
const together = { members: true, tasks: true, project: true };

it("shows one view, its tab chosen, and nothing of the others", () => {
  const el = renderPanel(4);
  expect(showing(el)).toEqual(["tasks"]);
  expect(el.querySelector(".panel-split, .panel-view-name")).toBeNull();
  const tabs = () => [...el.querySelectorAll<HTMLElement>(".panel-tabs [role=tab]")];
  expect(tabs().map((b) => b.dataset.v)).toEqual(["tasks", "files"]);
  expect(tabs().map((b) => b.textContent)).toEqual(["Tasks", "Files"]);
  expect(el.querySelector(".panel-tabs [aria-selected=true]")?.getAttribute("data-v")).toBe("tasks");

  act(() => tabs()[1].click());
  expect(choosePlaceSpy).toHaveBeenCalledWith("files");
  store.state.panelViews = { members: true, tasks: false, project: false };
  renderPanel(4);
  expect(showing(el)).toEqual(["members"]);
});

it("has over the project's members or documents their name and a way back, and no tabs", () => {
  store.state.panelViews = { members: true, tasks: false, project: false };
  const el = renderPanel(4);
  const head = () => el.querySelector(".panel-tabs-row")!;
  expect(head().querySelector("[role=tab]")).toBeNull();
  expect(head().querySelector("h2")?.textContent).toBe("Members");
  expect(head().querySelector(".btn")?.textContent).toBe("Back");
  store.state.panelViews = { members: false, tasks: false, project: true };
  store.state.panelTab = "library";
  renderPanel(4);
  expect(head().querySelector("h2")?.textContent).toBe("Knowledge");
  store.state.panelViews = { members: false, tasks: true, project: true };
  renderPanel(4);
  expect(head().querySelector("h2")).toBeNull();
});

it("offers beside a view only the others, by the names of their tabs", () => {
  const offered = () => {
    const el = renderPanel(4);
    act(() => el.querySelector<HTMLButtonElement>(".panel-tabs-row > .tool")!.click());
    act(() => document.querySelector<HTMLElement>('[data-action-id="together"]')!.click());
    const items = ["tasks", "members", "files", "library"].flatMap((v) => {
      const item = document.querySelector<HTMLElement>(`[role^=menuitem][data-action-id="${v}"]`);
      return item ? [item.textContent] : [];
    });
    act(() => el.querySelector<HTMLButtonElement>(".panel-tabs-row > .tool")!.click());
    return items;
  };
  expect(offered()).toEqual(["Members", "Files", "Knowledge"]);
  store.state.panelViews = { members: false, tasks: false, project: true };
  expect(offered()).toEqual(["Tasks", "Members"]);
  store.state.panelViews = together;
  expect(offered()).toEqual(["Tasks", "Members", "Files"]);
});

it("shows several under each other, each with its name and a divider between them", () => {
  store.state.panelViews = together;
  const el = renderPanel(4);
  expect(showing(el)).toEqual(["tasks", "members", "project"]);
  expect([...el.querySelectorAll(".panel-view-name")].map((h) => h.textContent)).toEqual(["Tasks", "Members", "Files"]);
  const splits = () =>
    [...el.querySelectorAll<HTMLElement>(".panel-split")].map((s) => `${s.dataset.splitAbove}-${s.dataset.splitBelow}`);
  expect(splits()).toEqual(["tasks-members", "members-project"]);

  store.state.panelViews = { members: false, tasks: true, project: true };
  renderPanel(4);
  expect(splits()).toEqual(["tasks-project"]);
});

it("keeps the least height of both views at a divider, saves a drag, and resets on Home or a double click", () => {
  store.state.panelViews = together;
  const el = renderPanel(4);
  const panel = el.querySelector<HTMLElement>(".panel")!;
  setHeights(panel, { tasks: 400, members: 200, project: 200 });
  const split = panel.querySelector<HTMLElement>(".panel-split")!;
  split.setPointerCapture = vi.fn();
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
    cb(0);
    return 1;
  });
  act(() => {
    split.dispatchEvent(new PointerEvent("pointerdown", { button: 0, clientY: 500, pointerId: 1, bubbles: true }));
    split.dispatchEvent(new PointerEvent("pointermove", { clientY: 100, pointerId: 1, bubbles: true }));
    split.dispatchEvent(new Event("lostpointercapture"));
  });
  const both = DEFAULT.tasks + DEFAULT.members;
  expect(saved().tasks).toBeCloseTo((both * LEAST.tasks) / 600, 1);
  expect(saved().members).toBeCloseTo((both * (600 - LEAST.tasks)) / 600, 1);
  act(() => void split.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
  expect(saved()).toEqual(DEFAULT);

  // a very short frame: in proportion, and nothing at zero
  setHeights(panel, { tasks: 110, members: 50 });
  act(() => void split.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true })));
  expect(saved().tasks).toBeGreaterThan(0);
  expect(saved().members).toBeGreaterThan(0);
  expect(saved().tasks + saved().members).toBeCloseTo(both, 4);
  act(() => void split.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true })));
  expect(saved()).toEqual(DEFAULT);
});

it("has the map only while it is chosen, for the main thread and for threads apart", () => {
  const el = renderPanel(4);
  const map = () => el.querySelector('[data-testid="space-view"]');
  expect(map()).toBeNull();
  expect(el.querySelector(".task-tab")).toBeTruthy();
  act(() => el.querySelector<HTMLButtonElement>('.tasks-head [data-v="map"]')!.click());
  expect(setTaskViewSpy).toHaveBeenCalledWith("thread", "map");

  store.state.taskViews = { main: "map", thread: "map" };
  renderPanel(4);
  expect(map()).toBeTruthy();

  store.state.taskViews = { main: "map", thread: "list" };
  renderPanel(shop.project);
  expect(map()).toBeTruthy();
  expect(count(el)).toMatch(/^\d+ open threads?$/);
  act(() => el.querySelector<HTMLButtonElement>('.tasks-head [data-v="list"]')!.click());
  expect(setTaskViewSpy).toHaveBeenLastCalledWith("main", "list");

  store.state.panelViews = { members: true, tasks: false, project: false };
  renderPanel(shop.project);
  expect(showing(el)).toEqual(["members"]);
});

it("says over the list how much of the thread is done, and leaves its goal to the heading", () => {
  const card = { ...shop.read.cards[4][0], children: [], parent: null, dropped: null, status: "done" } as Card;
  // subtasks count, not their parent, and none dropped: as on the map
  inThread([
    { ...card, id: 901, children: [902, 903, 904] },
    { ...card, id: 902, parent: 901 },
    { ...card, id: 903, parent: 901, status: "doing" },
    { ...card, id: 904, parent: 901, dropped: "Not needed" },
    { ...card, id: 905, status: "todo" },
  ]);
  store.state.groups = shop.read.groups.map((g) =>
    g.id === 4 && g.work ? { ...g, work: { ...g.work, outcome: "Everybody can pay on one page." } } : g,
  );
  const el = renderPanel(4);
  expect(el.textContent).not.toContain("Everybody can pay on one page.");
  expect(count(el)).toBe("1 of 3 done");
  expect(el.querySelector<HTMLElement>(".tasks-bar i")?.style.width).toMatch(/^33\.3/);

  inThread([]);
  renderPanel(4);
  expect(count(el)).toBe("");
  expect(el.querySelector(".tasks-bar")).toBeNull();
  act(() => newTask(el)!.click());
  expect(el.querySelector('[data-testid="new-task-dialog"]')?.getAttribute("data-group")).toBe("4");
  // it belongs to its thread
  renderPanel(5);
  expect(el.querySelector('[data-testid="new-task-dialog"]')).toBeNull();
});

it("offers no List/Map switch in a closed thread without tasks, and shows its list", () => {
  store.state.groups = shop.read.groups.map((g) => (g.id === 4 ? { ...g, closed_at: "2026-09-01T10:00:00Z" } : g));
  store.state.taskViews = { main: "list", thread: "map" };
  const cards = { 4: shop.read.cards[4] };
  store.state.cards = { 4: [] };
  const el = renderPanel(4);
  expect(el.querySelector(".tasks-head .seg")).toBeNull();
  expect(el.querySelector('[data-testid="space-view"]')).toBeNull();

  store.state.cards = cards;
  renderPanel(4);
  expect(el.querySelector(".tasks-head .seg")).toBeTruthy();
  expect(el.querySelector('[data-testid="space-view"]')).toBeTruthy();
});

it("hides the List/Map switch and progress bar in an empty Main thread, keeping New task", () => {
  store.state.groups = shop.read.groups.filter((g) => g.id === shop.project);
  store.state.cards = { [shop.project]: [] };
  const el = renderPanel(shop.project);
  expect(el.querySelector(".tasks-head .seg")).toBeNull();
  expect(el.querySelector(".tasks-bar")).toBeNull();
  expect(newTask(el)).toBeTruthy();

  const card = { ...shop.read.cards[4][0], group_id: shop.project, children: [], parent: null, dropped: null } as Card;
  store.state.cards = { [shop.project]: [card] };
  renderPanel(shop.project);
  expect(el.querySelector(".tasks-head .seg")).toBeTruthy();
  expect(el.querySelector(".tasks-bar")).toBeNull();
});

it("has no New task in a closed thread, and keeps its finished tasks", () => {
  store.state.groups = shop.read.groups.map((g) => (g.id === 4 ? { ...g, closed_at: "2026-12-28T00:00:00Z" } : g));
  const el = renderPanel(4);
  expect(newTask(el)).toBeNull();
  act(() => el.querySelector<HTMLButtonElement>(".task-tab .quiet-line")!.click());
  const done = (shop.read.cards[4] ?? []).filter((c) => c.status === "done" && !c.dropped).length;
  expect(el.querySelector('[data-testid="finished-dialog"]')?.getAttribute("data-count")).toBe(String(done));
});

it("says of a closed thread without tasks only that it is closed: how it ended stands under the chat", () => {
  inThread([]);
  store.state.groups = shop.read.groups.map((g) =>
    g.id === 4 ? { ...g, closed_at: "2026-12-28T00:00:00Z", result: "Live since Monday" } : g,
  );
  const el = renderPanel(4);
  expect(el.textContent).not.toContain("Live since Monday");
  expect(el.querySelector(".task-tab")?.textContent).toBe("This thread is closed");
});

it("has the work in progress open in the list, and the add member window from the members", () => {
  const el = renderPanel(4);
  expect(el.querySelector('.task-section[data-section="doing"] .task-card')).toBeTruthy();
  store.state.panelViews = { members: true, tasks: false, project: false };
  renderPanel(4);
  act(() => el.querySelector<HTMLButtonElement>(".members-head .btn")!.click());
  expect(el.querySelector('[data-testid="recruit-dialog"]')).toBeTruthy();
});
