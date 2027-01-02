// @vitest-environment happy-dom
// The side panel: its tabs, what the map is given of a thread, and where its clicks lead.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { initI18n } from "../../i18n";
import type { Member } from "../../lib/api";
import { goTo } from "../../lib/focus";
import type * as StoreModule from "../../lib/store";
import { goToTask } from "../../lib/taskPlace";
import type { GlassMapProps } from "../glassmap/contract";
import { many } from "../work/scenes";
import { Panel } from "./Panel";

const { seen, store } = vi.hoisted(() => {
  const seen: { map?: GlassMapProps } = {};
  const store: { state: Record<string, unknown> } = { state: {} };
  return { seen, store };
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
      loadOffice: async () => {},
      loadProjectCards: async () => {},
    },
  };
});
vi.mock("../../lib/focus", () => ({ goTo: vi.fn(() => Promise.resolve(true)) }));
vi.mock("../../lib/taskPlace", () => ({ goToTask: vi.fn(() => Promise.resolve()) }));
vi.mock("../members/MembersTab", () => ({ MembersTab: () => <div data-testid="members" /> }));
vi.mock("./TabPane", () => ({ TabPane: ({ page }: { page: string }) => <div data-testid={page} /> }));
vi.mock("../glassmap/GlassMap", () => ({
  GlassMap: (props: GlassMapProps) => {
    seen.map = props;
    return <div data-testid="map" />;
  },
}));

let host: HTMLDivElement;
let root: Root;

beforeAll(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("QAvatars", { pulsePhase: () => 0 });
  await initI18n("en");
});

beforeEach(() => {
  vi.clearAllMocks();
  seen.map = undefined;
  store.state = { ...many.read, connected: true, changes: {}, changesSeq: 0 };
  host = document.createElement("div");
  root = createRoot(host);
});

afterEach(() => act(() => root.unmount()));

async function show(active: number, hidden = false) {
  await act(async () => root.render(<Panel project={many.project} active={active} hidden={hidden} />));
  return seen.map!;
}

it("gives the map the thread's tasks and its goal, and says when nobody sees it", async () => {
  const map = await show(4);
  expect(map.tasks.map((x) => x.id)).toEqual([41, 42, 43, 44, 45]);
  expect(map.goal).toMatchObject({ done: 1, total: 5 });
  expect(map.hidden).toBe(false);
  expect((await show(4, true)).hidden).toBe(true);
});

it("leads to the task, and to the question of one that waits", async () => {
  const map = await show(3);
  map.onTask(34);
  expect(goToTask).toHaveBeenLastCalledWith(34);
  map.onTask(33);
  expect(goTo).toHaveBeenLastCalledWith(3, 900);
});

it("shows the Main thread's own tasks, and for a thread without tasks only its goal", async () => {
  const main = await show(many.project);
  const own = (many.read.cards[many.project] ?? []).filter((c) => !c.dropped && !c.children?.length);
  expect(main.tasks.map((x) => x.id).filter((id) => id > 0)).toEqual(own.map((c) => c.id).sort((a, b) => a - b));

  const groups = many.read.groups.map((g) => (g.id === 4 ? { ...g, work: { ...g.work!, goal: "Sell more" } } : g));
  store.state = { ...store.state, groups, cards: { ...many.read.cards, 4: [] } };
  const empty = await show(4);
  expect(empty.tasks).toEqual([]);
  expect(empty.goal).toMatchObject({ done: 0, total: 0 });
  expect(empty.goal?.result).toBeUndefined();
});

it("keeps the map at rest under another page, and a page's tab away while nothing changed", async () => {
  await show(4);
  const tabs = () => [...host.querySelectorAll("[role=tab]")].map((b) => b.getAttribute("data-v"));
  expect(tabs()).toEqual(["tasks", "files", "members", "library", "settings"]);
  store.state = { ...store.state, panelPage: "members" };
  const map = await show(4);
  expect(map.hidden).toBe(true);
  expect(host.querySelector("[data-testid=members]")).not.toBeNull();
  // (the tab of what changed went away under the boss: back to the tasks)
  store.state = { ...store.state, panelPage: "changes" };
  expect((await show(4)).hidden).toBe(false);
});
