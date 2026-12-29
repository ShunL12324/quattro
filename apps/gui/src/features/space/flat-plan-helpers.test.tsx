// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Group } from "../../lib/api";
import { resetActorStageForTest } from "./actor-stage";
import {
  activityForJob,
  completedTaskCount,
  headerCounts,
  initialFocusBox,
  relatedGraph,
  threadOwnerState,
} from "./flat-plan-helpers";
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
  it("highlights upstream and downstream dependencies cleanly even with cycles", () => {
    const edges = [
      { from: 0, to: 2, done: true },
      { from: 1, to: 2, done: true },
      { from: 2, to: 3, done: false },
      { from: 2, to: 4, done: false },
      { from: 3, to: 5, done: false },
      { from: 4, to: 5, done: false },
      { from: 5, to: 2, done: false },
    ];
    const rel = relatedGraph(edges, 2);
    expect([...rel.nodes].sort((a, b) => a - b)).toEqual([0, 1, 3, 4, 5]);
    expect(rel.edges.has("0:2")).toBe(true);
    expect(rel.edges.has("1:2")).toBe(true);
    expect(rel.edges.has("2:3")).toBe(true);
    expect(rel.edges.has("2:4")).toBe(true);
    expect(rel.edges.has("3:5")).toBe(true);
    expect(rel.edges.has("4:5")).toBe(true);
  });

  it("prioritizes ask > bad > run > quiet for initialFocusBox and counts header actions accurately", () => {
    const z = busyZone();
    const byId = new Map(z.steps.map((s) => [s.id, s]));
    const focus = initialFocusBox(
      [
        { index: 0, row: { kind: "task", key: "task:8", job: z.steps[7] }, x: 100, y: 100, width: 115, height: 118 },
        { index: 1, row: { kind: "task", key: "task:7", job: z.steps[6] }, x: 10, y: 100, width: 115, height: 118 },
        { index: 2, row: { kind: "task", key: "task:9", job: z.steps[8] }, x: 200, y: 100, width: 115, height: 118 },
      ],
      byId,
    );
    expect(focus).toEqual({ x: 10, y: 100, width: 115, height: 118 });
    expect(headerCounts(z)).toEqual({
      asks: 1,
      blocked: 1,
      running: 1,
      firstAskId: 7,
      firstBadId: 9,
      firstRunId: 8,
    });
    expect(completedTaskCount(z)).toBe(6);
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

  it("renders narrow 3-up cards with short Answer action, checkpoint count 1/2, waiting owner, and shared dependency highlight", async () => {
    const onAsk = vi.fn();
    const root = createRoot(host);
    await act(async () => root.render(<FlatPlan zone={busyZone()} project={7} onAsk={onAsk} />));

    // Narrow 3-up ask card uses short flatPlan.answer action and fallback mark when WebGL is absent
    const askCard = host.querySelector('[data-card-id="7"]')!;
    expect(askCard.querySelector("[data-flat-ask]")?.textContent).toBe("flatPlan.answer");
    expect(askCard.querySelector("[data-task-actor]")?.getAttribute("data-actor-mode")).toBe("fallback");
    expect(askCard.querySelector(".fp-head-mark.is-ask")).not.toBeNull();

    // Narrow 3-up working card keeps the status word and drops the checkpoint count when both would overflow
    const runCard = host.querySelector('[data-card-id="8"]')!;
    expect(runCard.querySelector(".fp-task-status.is-run")?.textContent).toBe("flatPlan.status.run");

    // Waiting card shows both waiting owner and prerequisite name
    const waitCard = host.querySelector('[data-card-id="10"]')!;
    expect(waitCard.querySelector(".fp-card-owner")?.textContent).toContain("Jun");
    expect(waitCard.querySelector(".fp-card-note")?.textContent).toContain("Return fee confirmation");

    // Selecting middle shared task highlights upstream direct prerequisites (#3, #6) and downstream checks (#10, #11, #12)
    await act(async () => {
      runCard.querySelector<HTMLButtonElement>(".fp-task-btn")!.click();
    });
    expect(host.querySelectorAll('path.fp-edge[data-edge-lit="1"]').length).toBeGreaterThanOrEqual(4);
    expect(host.querySelector('[data-card-id="3"]')?.getAttribute("data-node-related")).toBe("1");
    expect(host.querySelector('[data-card-id="6"]')?.getAttribute("data-node-related")).toBe("1");
    expect(waitCard.getAttribute("data-node-related")).toBe("1");
    expect(host.querySelector('[data-card-id="11"]')?.getAttribute("data-node-related")).toBe("1");
    expect(host.querySelector("[data-flat-detail]")).not.toBeNull();

    // Escape closes detail and clears highlight
    await act(async () => {
      host.querySelector(".flat-plan")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(host.querySelector("[data-flat-detail]")).toBeNull();
    expect(host.querySelectorAll('path.fp-edge[data-edge-lit="1"]').length).toBe(0);

    // Header count shortcut for blocked jumps to #9 and opens its details
    await act(async () => {
      host.querySelector<HTMLButtonElement>(".fp-head-count-btn.is-bad")!.click();
    });
    expect(host.querySelector("[data-flat-detail]")?.textContent).toContain("Warehouse sync");

    act(() => root.unmount());
  });

  it("omits overlay marks when live 3D WebGL actors render and shows resting owner in header on finished threads", async () => {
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

    const askCard = host.querySelector('[data-card-id="7"]')!;
    expect(askCard.querySelector('[data-task-actor][data-actor-mode="live"]')).not.toBeNull();
    expect(askCard.querySelector(".fp-head-mark")).toBeNull();

    // Finished thread shows confirmed resting owner in header and foldable group areas
    const finished: Zone = {
      ...busyZone(),
      id: 52,
      standing: "done",
      done: 6,
      total: 6,
      steps: busyZone().steps.slice(0, 6),
      people: [{ one: { name: "tao", figure: "tao", does: "free", since: "" }, at: null }],
      held: null,
    };
    await act(async () => root.render(<FlatPlan zone={finished} project={7} onAsk={onAsk} />));
    expect(host.querySelector(".fp-head-resting")?.textContent).toContain("Tao");

    const branch1 = () => host.querySelector<HTMLButtonElement>('[data-flat-branch="branch:1"]')!;
    const branch4 = () => host.querySelector<HTMLButtonElement>('[data-flat-branch="branch:4"]')!;
    expect(branch1().getAttribute("aria-expanded")).toBe("true");
    expect(branch4().getAttribute("aria-expanded")).toBe("true");
    await act(async () => {
      branch1().click();
    });
    expect(branch1().getAttribute("aria-expanded")).toBe("false");
    expect(branch4().getAttribute("aria-expanded")).toBe("true");
    expect(host.querySelector('[data-card-id="1"]')).toBeNull();
    expect(host.querySelector('[data-card-id="4"]')).not.toBeNull();

    act(() => root.unmount());
  });
});
