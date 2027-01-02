// @vitest-environment happy-dom
// The side panel: what the map is given of a thread, and where its clicks lead.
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

const { showChanges, seen, store } = vi.hoisted(() => {
  const seen: { map?: GlassMapProps } = {};
  const store: { state: Record<string, unknown> } = { state: {} };
  return { showChanges: vi.fn<() => void>(), seen, store };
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
      showChanges: () => showChanges(),
      loadOffice: async () => {},
      loadProjectCards: async () => {},
    },
  };
});
vi.mock("../../lib/focus", () => ({ goTo: vi.fn(() => Promise.resolve(true)) }));
vi.mock("../../lib/taskPlace", () => ({ goToTask: vi.fn(() => Promise.resolve()) }));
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
  map.onAnswer(33);
  expect(goTo).toHaveBeenLastCalledWith(3, 900);
});

it("counts the files the thread changed, and opens them", async () => {
  expect((await show(4)).files).toBeUndefined();
  const files = ["a.ts", "b.ts"].map((path) => ({ path, status: "M", added: 1, removed: 0 }));
  const own = { path: "/w", name: "w", branch: "q/1", kind: "worktree", thread: 4, files, ahead: [], recent: [] };
  store.state = {
    ...store.state,
    ...{ changes: { [many.project]: { cwd: "", roots: [own], hidden: 0, partial: false } }, changesSeq: 1 },
  };
  const map = await show(4);
  expect(map.files).toBe(2);
  map.onFiles?.();
  expect(showChanges).toHaveBeenCalledOnce();
});
