// @vitest-environment happy-dom
// The side panel: the tasks with their head, and the line of the changed files under them.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { initI18n } from "../../i18n";
import type { Card, Member } from "../../lib/api";
import type * as StoreModule from "../../lib/store";
import { Tasks } from "../tasks/Tasks";
import { shop } from "../work/scenes";
import { Panel } from "./Panel";

const { showChangesSpy, setTaskViewSpy, store } = vi.hoisted(() => {
  const store = {
    state: {} as Record<string, unknown>,
  };
  return {
    showChangesSpy: vi.fn<() => void>(),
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
      showChanges: () => showChangesSpy(),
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

vi.mock("../tasks/Finished", () => ({
  Finished: ({ cards }: { cards: Card[] }) => <div data-testid="finished-tasks" data-count={cards.length} />,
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
  showChangesSpy.mockReset();
  setTaskViewSpy.mockReset();
  store.state = {
    ...shop.read,
    connected: true,
    api: { runs: async () => [] },
    quota: {},
    member: null,
    taskViews: { main: "map", thread: "list" },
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

const inThread = (cards: Card[]) => {
  store.state.cards = { ...shop.read.cards, 4: cards };
};
const count = (el: HTMLElement) => el.querySelector(".tasks-count")?.textContent;
const newTask = (el: HTMLElement) => el.querySelector<HTMLButtonElement>(".tasks-new");

it("says under a thread's tasks how many files it changed, and opens their window", () => {
  const line = () => renderPanel(4).querySelector<HTMLButtonElement>(".panel > .quiet-line");
  expect(line()).toBeNull();
  const files = ["a.ts", "b.ts"].map((path) => ({ path, status: "M", added: 1, removed: 0 }));
  const own = { path: "/w", name: "w", branch: "q/1", kind: "worktree", thread: 4, files, ahead: [], recent: [] };
  const cwd = shop.read.groups.find((g) => g.id === shop.project)?.cwd;
  store.state.changes = { [shop.project]: { cwd, roots: [own], hidden: 0, partial: false } };
  // (a new number: what was worked out from the old state is not kept)
  store.state.changesSeq = 1;
  expect(line()?.textContent).toMatch(/^Changed files\s*2$/);
  act(() => line()!.click());
  expect(showChangesSpy).toHaveBeenCalledOnce();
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
  const done = (shop.read.cards[4] ?? []).filter((c) => c.status === "done" && !c.dropped).length;
  expect(el.querySelector('[data-testid="finished-tasks"]')?.getAttribute("data-count")).toBe(String(done));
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

it("has the work in progress open in the list", () => {
  const el = renderPanel(4);
  expect(el.querySelector('.task-section[data-section="doing"] .task-card')).toBeTruthy();
});
