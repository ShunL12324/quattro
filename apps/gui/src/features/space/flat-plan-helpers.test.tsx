// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetActorStageForTest } from "./actor-stage";
import { activityForJob, initialFocusBox, relatedGraph, restingPeople, urgentCounts } from "./flat-plan-helpers";
import { FlatPlan } from "./FlatPlan";
import type { Job, Zone } from "./model";

const mocks = vi.hoisted(() => ({
  open: vi.fn(),
  openMember: vi.fn(),
  openCard: vi.fn(),
  members: {},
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
  useStore: (select: (s: { members: typeof mocks.members }) => unknown) => select({ members: mocks.members }),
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

  it("prioritizes ask > bad > run > quiet for initialFocusBox and counts urgent states", () => {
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
    expect(urgentCounts(z)).toEqual({ asks: 1, blocked: 1 });
  });

  it("shows resting owners on empty/done threads only and scopes live activity to the task owner seat", () => {
    const active = busyZone();
    expect(restingPeople(active)).toEqual([]);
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
    expect(restingPeople(finished).map((p) => p.one.name)).toEqual(["tao"]);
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

    // Narrow 3-up ask card uses short flatPlan.answer action
    const askCard = host.querySelector('[data-card-id="7"]')!;
    expect(askCard.querySelector("[data-flat-ask]")?.textContent).toBe("flatPlan.answer");
    expect(askCard.querySelector("[data-task-actor]")?.getAttribute("data-actor-mode")).toBe("fallback");
    expect(askCard.querySelector(".fp-head-mark.is-ask")).not.toBeNull();

    // Narrow 3-up working card shows real checkpoint count 1/2 in place of running label
    const runCard = host.querySelector('[data-card-id="8"]')!;
    expect(runCard.querySelector(".fp-task-status.is-run")?.textContent).toBe("1/2");

    // Waiting card shows both prerequisite name and waiting owner
    const waitCard = host.querySelector('[data-card-id="10"]')!;
    expect(waitCard.querySelector(".fp-quiet-meta")?.textContent).toContain("Return fee confirmation");
    expect(waitCard.querySelector(".fp-quiet-owner")?.textContent).toContain("Jun");

    // Selecting middle shared task highlights upstream folded branches and downstream checks
    await act(async () => {
      runCard.querySelector<HTMLButtonElement>(".fp-task-btn")!.click();
    });
    expect(host.querySelectorAll('path.fp-edge[data-edge-lit="1"]').length).toBeGreaterThanOrEqual(4);
    expect(host.querySelector('[data-flat-branch="branch:1"]')?.getAttribute("data-node-related")).toBe("1");
    expect(host.querySelector('[data-flat-branch="branch:4"]')?.getAttribute("data-node-related")).toBe("1");
    expect(waitCard.getAttribute("data-node-related")).toBe("1");
    expect(host.querySelector('[data-card-id="11"]')?.getAttribute("data-node-related")).toBe("1");
    expect(host.querySelector("[data-flat-detail]")).not.toBeNull();

    // Escape closes detail and clears highlight
    await act(async () => {
      host.querySelector(".flat-plan")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(host.querySelector("[data-flat-detail]")).toBeNull();
    expect(host.querySelectorAll('path.fp-edge[data-edge-lit="1"]').length).toBe(0);

    // Folding and reopening two finished branches independently keeps outgoing edges intact
    const branch1 = () => host.querySelector<HTMLButtonElement>('[data-flat-branch="branch:1"]')!;
    const branch4 = () => host.querySelector<HTMLButtonElement>('[data-flat-branch="branch:4"]')!;
    expect(branch1().getAttribute("aria-expanded")).toBe("false");
    expect(branch4().getAttribute("aria-expanded")).toBe("false");
    await act(async () => {
      branch1().click();
    });
    expect(branch1().getAttribute("aria-expanded")).toBe("true");
    expect(branch4().getAttribute("aria-expanded")).toBe("false");
    expect(host.querySelector('[data-card-id="1"]')).not.toBeNull();
    expect(host.querySelector('[data-card-id="4"]')).toBeNull();

    act(() => root.unmount());
  });

  it("omits overlay marks when live 3D WebGL actors render and shows resting owners on finished threads", async () => {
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

    // Finished thread shows resting owner quietly
    const finished: Zone = {
      ...busyZone(),
      id: 52,
      standing: "done",
      done: 2,
      total: 2,
      steps: busyZone().steps.slice(0, 2),
      people: [{ one: { name: "tao", figure: "tao", does: "free", since: "" }, at: null }],
      held: null,
    };
    await act(async () => root.render(<FlatPlan zone={finished} project={7} onAsk={onAsk} />));
    expect(host.querySelector(".fp-unlinked")?.textContent).toContain("Tao");

    act(() => root.unmount());
  });
});
