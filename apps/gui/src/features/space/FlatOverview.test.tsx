// @vitest-environment happy-dom
// Verifies FlatOverview on real scene data: active & resting rows, member head clicks, thread navigation,
// the link to a question in its chat, Main task navigation, and empty/loading states.
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { initI18n } from "../../i18n";
import { set, state } from "../../lib/store/state";
import { type Model, modelOf } from "../work/model";
import { many, SCENES } from "../work/scenes";
import { firstTasks } from "./flat-plan-helpers";
import { FlatOverview } from "./FlatOverview";
import { splitOverviewZones } from "./overview";

const mocks = vi.hoisted(() => ({
  open: vi.fn(),
  goTo: vi.fn(),
  openCard: vi.fn(),
  openMember: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  initReactI18next: { type: "3rdParty", init: () => undefined },
  useTranslation: () => ({ t: (k: string, o?: Record<string, unknown>) => (o ? `${k}:${JSON.stringify(o)}` : k) }),
}));
vi.mock("../../design", () => ({
  Avatar: ({ form }: { form?: string }) => <span data-avatar={form ?? ""} />,
  Icon: ({ name }: { name: string }) => <span data-icon={name} />,
}));
vi.mock("../runs/format", async (load) => ({
  ...(await load<object>()),
  useLastRun: (_thread: number, _member: object, on: boolean) =>
    on ? { engine: "agy", error: "Sign-in has expired" } : undefined,
}));
vi.mock("../../lib/focus", () => ({ goTo: mocks.goTo }));
vi.mock("../../lib/store", async (load) => ({
  ...(await load<object>()),
  actions: {
    open: mocks.open,
    openCard: mocks.openCard,
    openMember: mocks.openMember,
  },
}));

let host: HTMLElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  mocks.open.mockReset();
  mocks.goTo.mockReset();
  mocks.openCard.mockReset();
  mocks.openMember.mockReset();
  host = document.body.appendChild(document.createElement("div"));
});

const openResting = () => act(async () => host.querySelector<HTMLButtonElement>(".quiet-line")?.click());

afterEach(() => {
  vi.useRealTimers();
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("FlatOverview", () => {
  it("renders real project threads, navigates threads and members, and leads to a question in its chat", async () => {
    const model = modelOf(many.read, many.project, {}, null);
    const root = createRoot(host);

    await act(async () => root.render(<FlatOverview model={model} project={many.project} known now={{}} />));

    expect(host.querySelector('.flat-overview[data-flat-view="overview"]')).not.toBeNull();
    // What rests is behind one line, and unfolds in place.
    const { active, resting } = splitOverviewZones(model.zones);
    expect(resting.length).toBeGreaterThan(0);
    expect(host.querySelectorAll("[data-flat-thread]")).toHaveLength(active.length);
    await openResting();
    const rows = [...host.querySelectorAll<HTMLElement>("[data-flat-thread]")];
    expect(rows.length).toBe(model.zones.length);

    // Clicking a 3D head opens that member directly.
    const head = host.querySelector<HTMLButtonElement>(".flat-ov-head");
    expect(head).not.toBeNull();
    await act(async () => head!.click());
    expect(mocks.openMember).toHaveBeenCalledTimes(1);

    // A question is answered in the chat: the row leads to the one its line shows, not just the first of the thread.
    const link = host.querySelector<HTMLButtonElement>(".chat-link")!;
    expect(link.textContent).toContain("questionInChat");
    const askingId = Number(link.closest("[data-ov-row]")!.getAttribute("data-ov-row"));
    await act(async () => link.click());
    expect(mocks.goTo.mock.calls).toEqual([
      [askingId, model.zones.find((z) => z.id === askingId)!.held!.askId ?? null],
    ]);

    // Clicking a non-Main thread row opens that thread.
    const threadBtn = rows.find((el) => el.tagName === "BUTTON" && Number(el.dataset.threadId) !== many.project)!;
    await act(async () => threadBtn.click());
    expect(mocks.open).toHaveBeenCalledWith(Number(threadBtn.dataset.threadId));

    act(() => root.unmount());
  });

  it.each(Object.entries(SCENES))(
    "says how many questions each thread has, and draws its tree: %s",
    async (_, scene) => {
      const model = modelOf(scene.read, scene.project, {}, null);
      const root = createRoot(host);
      await act(async () => root.render(<FlatOverview model={model} project={scene.project} known now={{}} />));
      await openResting();
      // each thread with work left has its tree, with every task that is not finished
      for (const zone of model.zones) {
        const row = host.querySelector(`[data-ov-row="${zone.id}"]`)!;
        const open = zone.steps.filter((step) => step.state !== "done").length;
        expect(row.querySelectorAll(".flat-ov-map-tree rect")).toHaveLength(open);
        expect(row.querySelectorAll(".flat-ov-map-goal")).toHaveLength(open ? 1 : 0);
        if (!row.querySelector(".chat-link")) continue;
        const { asks } = firstTasks(zone);
        const word = asks > 1 ? `flatPlan.countAsk:{"count":${asks}}` : "flatPlan.status.ask";
        expect(row.querySelector(".flat-ov-standing b")!.textContent).toBe(word);
      }
      act(() => root.unmount());
    },
  );

  it("draws no bar in the goal of a thread that counts no task yet", async () => {
    const root = createRoot(host);
    const step = { id: -1, title: "Which colour?", who: "Lin", state: "ask" as const, says: "", after: [] };
    const zone = { id: 5, name: "Shop", standing: "ask", steps: [step], done: 0, total: 0, people: [], front: [] };
    const model = { zones: [{ ...zone, goal: "The shop opens", held: null }], links: [] } as Model;
    await act(async () => root.render(<FlatOverview model={model} project={1} known now={{}} />));
    expect(host.querySelectorAll(".flat-ov-map-tree rect")).toHaveLength(1);
    expect(host.querySelectorAll(".flat-ov-map-goal rect")).toHaveLength(1);
    act(() => root.unmount());
  });

  it("says why a turn broke off, and for whom a thread waits", async () => {
    await initI18n("en");
    const root = createRoot(host);
    const bare = { steps: [], done: 0, total: 0, people: [], front: [], goal: "" };
    const failed = { is: "failed", says: "", who: "dawei", at: null, since: "", more: 0 };
    const last = { who: "dawei", text: "Waiting for the parcel service." };
    const zones = [
      { ...bare, id: 5, name: "Search", standing: "failed", held: failed, last },
      { ...bare, id: 6, name: "Mails", standing: "waits", held: null, last },
    ];
    await act(async () =>
      root.render(<FlatOverview model={{ zones, links: [] } as unknown as Model} project={1} known now={{}} />),
    );
    const line = (id: number) => host.querySelector(`[data-ov-row="${id}"] .flat-ov-line`)!.textContent;
    expect(line(5)).toBe('threads.line:{"who":"Dawei","text":"Antigravity is not signed in"}');
    expect(line(6)).toBe('threads.line:{"who":"Dawei","text":"Waiting for the parcel service."}');
    act(() => root.unmount());
  });

  it("handles empty projects cleanly while loading and once loaded", async () => {
    const empty: Model = { zones: [], links: [] };
    const root = createRoot(host);

    await act(async () => root.render(<FlatOverview model={empty} project={999} known={false} now={{}} />));
    expect(host.querySelector(".flat-ov-empty")).toBeNull();

    await act(async () => root.render(<FlatOverview model={empty} project={999} known now={{}} />));
    expect(host.querySelector(".flat-ov-empty")?.textContent).toBe("office.allFree");

    // with nothing to draw, a lead who is tried again is still not free
    await initI18n("en");
    const before = state.groups;
    const at = new Date(2027, 0, 1, 17, 15).toISOString();
    vi.useFakeTimers({ now: new Date(at), toFake: ["Date"] }); // (the time stands without its date only on the same day)
    await act(async () =>
      set({
        groups: [
          { id: 999, name: "Orchard", cwd: "", created_at: at, threads: true, retrying: [{ name: "lead", at }] },
        ],
      }),
    );
    expect(host.querySelector(".flat-ov-empty")?.textContent).toBe(
      'threads.line:{"who":"Lead","text":"Tries again at 17:15"}',
    );
    await act(async () => set({ groups: before }));

    act(() => root.unmount());
  });
});
