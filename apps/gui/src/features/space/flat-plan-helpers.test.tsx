// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Group } from "../../lib/api";
import { resetActorStageForTest } from "./actor-stage";
import { activityForJob, firstTasks, threadOwnerState } from "./flat-plan-helpers";
import { FlatPlan } from "./FlatPlan";
import type { Job, Zone } from "./model";

const mocks = vi.hoisted(() => ({
  open: vi.fn(),
  openMember: vi.fn(),
  openCard: vi.fn(),
  members: {},
  groups: [] as Group[],
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, string | number>) => {
      if (!params) return key;
      return `${key}(${Object.entries(params)
        .map(([k, v]) => `${k}=${v}`)
        .join(",")})`;
    },
  }),
}));

vi.mock("../../design", () => ({
  Avatar: ({ form }: { form?: string }) => <span data-avatar={form ?? ""} />,
  Icon: ({ name }: { name: string }) => <span data-icon={name} />,
}));

vi.mock("../../lib/store", () => ({
  liveKey: (thread: number, name: string) => `${thread}:${name}`,
  useStore: (select: (s: { members: typeof mocks.members; groups: Group[] }) => unknown) =>
    select({ members: mocks.members, groups: mocks.groups }),
  actions: {
    open: (id: number) => {
      mocks.open(id);
    },
    openMember: (name: string, thread: number) => {
      mocks.openMember(name, thread);
    },
    openCard: (id: number) => {
      mocks.openCard(id);
    },
  },
}));

class FakeResizeObserver {
  private cb: ResizeObserverCallback;
  constructor(cb: ResizeObserverCallback) {
    this.cb = cb;
  }
  observe(target: Element) {
    this.cb(
      [
        {
          target,
          contentRect: { width: 389, height: 321 } as DOMRectReadOnly,
        } as ResizeObserverEntry,
      ],
      this,
    );
  }
  unobserve() {}
  disconnect() {}
}

function makeGroup(id: number, owner: string | null): Group {
  return {
    id,
    project: 7,
    name: `Thread ${id}`,
    title: `Thread ${id}`,
    created_at: "2026-12-29T00:00:00Z",
    work: owner ? { owner, state: "done", goal: null, steps: { done: 0, total: 0 } } : null,
  } as unknown as Group;
}

function busyZone(): Zone {
  const steps: Job[] = [
    { id: 1, title: "Cart totals", who: "kai", state: "done", says: "", after: [], part: "Payment setup" },
    { id: 2, title: "Tax rules", who: "kai", state: "done", says: "", after: [1], part: "Payment setup" },
    { id: 3, title: "Payment token", who: "kai", state: "done", says: "", after: [2], part: "Payment setup" },
    { id: 4, title: "Carrier rates", who: "jun", state: "done", says: "", after: [], part: "Shipping setup" },
    { id: 5, title: "Label format", who: "jun", state: "done", says: "", after: [4], part: "Shipping setup" },
    { id: 6, title: "Tracking link", who: "jun", state: "done", says: "", after: [5], part: "Shipping setup" },
    {
      id: 7,
      title: "Return fee confirmation for international buyers",
      who: "xiaoyu-very-long-member-name",
      state: "ask",
      askId: 701,
      says: "Approve $4 restocking fee?",
      after: [3],
    },
    {
      id: 8,
      title: "Email receipt",
      who: "fang",
      state: "run",
      says: "",
      after: [3, 6],
      checkpoints: [
        { text: "Render order summary", done: true },
        { text: "Attach tax invoice", done: false },
      ],
    },
    {
      id: 9,
      title: "Warehouse sync",
      who: "hao",
      state: "bad",
      says: "Sandbox key missing",
      after: [6],
    },
    {
      id: 10,
      title: "Refund dry run",
      who: "jun-waiting-owner",
      state: "",
      says: "",
      after: [7, 8],
    },
    {
      id: 11,
      title: "Dispatch smoke test",
      who: "mei",
      state: "",
      says: "",
      after: [8, 9],
    },
    {
      id: 12,
      title: "Go live",
      who: "stella",
      state: "",
      says: "",
      after: [10, 11],
    },
  ];
  return {
    id: 50,
    name: "Guest checkout launch",
    standing: "asks",
    steps,
    done: 6,
    total: 12,
    people: [
      { one: { name: "xiaoyu-very-long-member-name", figure: "xiaoyu", does: "ask", since: "" }, at: 7 },
      { one: { name: "fang", figure: "fang", does: "work", since: "" }, at: 8 },
      { one: { name: "hao", figure: "hao", does: "stuck", since: "" }, at: 9 },
      { one: { name: "stella", figure: "stella", does: "work", since: "" }, at: null },
    ],
    front: [{ one: { name: "xiaoyu-very-long-member-name", figure: "xiaoyu", does: "ask", since: "" }, at: 7 }],
    goal: "Launch guest checkout with payment and shipping ready",
    held: {
      is: "ask",
      says: "Approve $4 restocking fee?",
      who: "xiaoyu-very-long-member-name",
      at: 7,
      askId: 701,
      since: "",
      more: 0,
    },
  };
}

describe("flat-plan helpers", () => {
  it("knows the first task of each state to jump to", () => {
    const z = busyZone();
    expect(firstTasks(z)).toEqual({
      asks: 1,
      firstAskId: 7,
      firstBadId: 9,
      firstRunId: 8,
    });
  });

  it("resolves actual group owner resting state only when confirmed free and scopes live activity to the task owner seat", () => {
    const active = busyZone();
    const groups = [makeGroup(50, "stella"), makeGroup(51, "tao"), makeGroup(52, null)];
    expect(threadOwnerState(active, groups)).toEqual({ owner: "stella", resting: false });
    expect(
      activityForJob(active, active.steps[7], { "50:fang": { kind: "write", words: "Editing template" } }),
    ).toEqual({
      kind: "write",
      words: "Editing template",
    });
    expect(activityForJob(active, active.steps[0], { "50:kai": { kind: "run", words: "Old run" } })).toBeUndefined();

    const finished: Zone = {
      ...active,
      id: 51,
      standing: "done",
      done: 2,
      total: 2,
      steps: active.steps.slice(0, 2),
      people: [{ one: { name: "tao", figure: "tao", does: "free", since: "" }, at: null }],
      held: null,
    };
    expect(threadOwnerState(finished, groups)).toEqual({ owner: "tao", resting: true });
    // Absent from zone.people -> owner is real but state unknown -> resting is false
    expect(threadOwnerState({ ...finished, people: [] }, groups)).toEqual({ owner: "tao", resting: false });
    // No group owner -> never fabricated
    expect(threadOwnerState({ ...finished, id: 52 }, groups)).toEqual({ owner: "", resting: false });
  });
});

describe("FlatPlan canvas view", () => {
  let host: HTMLElement;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    HTMLElement.prototype.showPopover ??= () => {}; // (missing in happy-dom)
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    mocks.open.mockReset();
    mocks.openMember.mockReset();
    mocks.openCard.mockReset();
    mocks.members = {};
    mocks.groups = [makeGroup(50, "stella"), makeGroup(52, "tao")];
    host = document.body.appendChild(document.createElement("div"));
  });

  afterEach(() => {
    host.remove();
    resetActorStageForTest();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("draws open tasks with their steps, state and person, waiting ones with their title and what else they need, and lights the way to the goal", async () => {
    const onAsk = vi.fn();
    const root = createRoot(host);
    await act(async () => root.render(<FlatPlan zone={busyZone()} project={7} onAsk={onAsk} />));

    const askTask = host.querySelector('[data-card-id="7"]')!;
    expect(askTask.querySelector("[data-flat-ask]")?.textContent).toContain("flatPlan.answer");
    expect(askTask.querySelector(".fp-task-step")?.textContent).toBe("Approve $4 restocking fee?");
    // Without WebGL a drawn person and a mark stand in.
    expect(askTask.querySelector("[data-task-actor]")?.getAttribute("data-actor-mode")).toBe("fallback");
    expect(askTask.querySelector(".fp-head-mark.is-ask")).not.toBeNull();

    // How many of its steps are finished, as a row of small bars.
    const runTask = host.querySelector('[data-card-id="8"]')!;
    expect(runTask.querySelector(".fp-task-points")?.getAttribute("aria-label")).toBe(
      "flatPlan.checkpoints(done=1,total=2)",
    );
    expect(runTask.querySelectorAll(".fp-task-points i.is-done")).toHaveLength(1);

    // A waiting task has no person and no state line.
    const waitTask = host.querySelector('[data-card-id="10"]')!;
    expect(waitTask.querySelector(".fp-task-title")?.textContent).toBe("Refund dry run");
    expect(waitTask.querySelector(".fp-figure")).toBeNull();
    expect(waitTask.querySelector(".fp-task-meta")).toBeNull();

    // One line per task that is open; what a task needs besides is said in words.
    expect(host.querySelectorAll(".fp-links g.fp-line")).toHaveLength(6);
    const more = [...host.querySelectorAll("[data-flat-task]")].filter((el) => el.querySelector(".fp-task-more"));
    expect(more.length).toBeGreaterThan(0);
    expect(more[0].querySelector(".fp-task-more")?.textContent).toBe("flatPlan.needsMore(count=1)");

    // A picked task: its way to the goal, and a dashed line to the task that waits for it without a line of its own.
    await act(async () => {
      runTask.querySelector<HTMLButtonElement>(".fp-task-btn")!.click();
    });
    expect(host.querySelector(".fp-world")?.classList.contains("is-tracing")).toBe(true);
    expect(waitTask.getAttribute("data-node-related")).toBe("1");
    expect(host.querySelector('[data-card-id="11"]')?.getAttribute("data-node-related")).toBe("1");
    expect(host.querySelector('[data-card-id="12"]')?.getAttribute("data-node-related")).toBe("1");
    expect(host.querySelector('[data-card-id="9"]')?.getAttribute("data-node-related")).toBeNull();
    expect(host.querySelectorAll("path[data-flat-wait]")).toHaveLength(1);
    expect(host.querySelector("[data-flat-detail]")).not.toBeNull();

    // Escape closes detail and clears highlight
    await act(async () => {
      host.querySelector(".flat-plan")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(host.querySelector("[data-flat-detail]")).toBeNull();
    expect(host.querySelector(".fp-world")?.classList.contains("is-tracing")).toBe(false);
    expect(host.querySelectorAll("path[data-flat-wait]")).toHaveLength(0);

    // The menu's way to the first blocked task jumps to #9 and opens its details
    await act(async () => {
      host.querySelector<HTMLButtonElement>(".fp-controls [aria-haspopup]")!.click();
    });
    await act(async () => {
      [...document.querySelectorAll<HTMLElement>("[role^='menuitem']")]
        .find((item) => item.textContent?.includes("flatPlan.jump.bad"))!
        .click();
    });
    expect(host.querySelector("[data-flat-detail]")?.textContent).toContain("Warehouse sync");

    act(() => root.unmount());
  });

  it("omits overlay marks when live 3D WebGL actors render and shows the resting owner on the goal of finished threads", async () => {
    const fakeCanvas = document.createElement("canvas");
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
      () =>
        ({
          clearRect: vi.fn(),
          drawImage: vi.fn(),
        }) as unknown as CanvasRenderingContext2D,
    );
    resetActorStageForTest(() => ({
      canvas: fakeCanvas,
      sync: vi.fn(),
      stepLive: () => "work" as const,
      stepOne: vi.fn(),
      stepStill: vi.fn(),
      render: vi.fn(),
      dispose: vi.fn(),
    }));

    const onAsk = vi.fn();
    const root = createRoot(host);
    await act(async () => root.render(<FlatPlan zone={busyZone()} project={7} onAsk={onAsk} />));

    const askTask = host.querySelector('[data-card-id="7"]')!;
    expect(askTask.querySelector('[data-task-actor][data-actor-mode="live"]')).not.toBeNull();
    expect(askTask.querySelector(".fp-head-mark")).toBeNull();

    // Finished thread shows confirmed resting owner asleep on the goal
    const finished: Zone = {
      ...busyZone(),
      id: 52,
      standing: "done",
      done: 3,
      total: 3,
      steps: busyZone().steps.slice(0, 3),
      people: [{ one: { name: "tao", figure: "tao", does: "free", since: "" }, at: null }],
      held: null,
    };
    await act(async () => root.render(<FlatPlan zone={finished} project={7} onAsk={onAsk} />));
    expect(host.querySelector("[data-flat-goal] [data-flat-rest] [data-task-actor]")).not.toBeNull();
    expect(host.querySelector("[data-flat-sum]")?.textContent).toContain("flatPlan.allDone");
    expect(host.querySelectorAll("[data-flat-task]")).toHaveLength(0);

    act(() => root.unmount());
  });
});
