// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Group } from "../../lib/api";
import { FlatPlan } from "./FlatPlan";
import type { Job, Zone } from "./model";

const mocks = vi.hoisted(() => {
  const members: Record<number, unknown[]> = {};
  const groups: Group[] = [];
  return {
    open: vi.fn(),
    openMember: vi.fn(),
    openCard: vi.fn(),
    members,
    groups,
  };
});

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
  Avatar: ({ form, working }: { form?: string; working?: boolean }) => (
    <span data-avatar={form ?? ""} data-working={working ? "1" : "0"} />
  ),
  Icon: ({ name }: { name: string }) => <span data-icon={name} />,
}));

vi.mock("../tasks/NewTaskDialog", () => ({
  NewTaskDialog: ({ groupId, onClose }: { groupId: number; onClose: () => void }) => (
    <div data-new-task-dialog={groupId}>
      <button type="button" data-close-new-task="" onClick={onClose} />
    </div>
  ),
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
          contentRect: { width: 389, height: 420 } as DOMRectReadOnly,
        } as ResizeObserverEntry,
      ],
      this,
    );
  }
  unobserve() {}
  disconnect() {}
}

function makeGroup(id: number, owner: string | null, closed = false): Group {
  return {
    id,
    project: 7,
    name: `Thread ${id}`,
    title: `Thread ${id}`,
    closed_at: closed ? "2026-12-29T00:00:00Z" : null,
    created_at: "2026-12-29T00:00:00Z",
    work: owner ? { owner, state: "working", goal: null, steps: { done: 0, total: 0 } } : null,
  } as unknown as Group;
}

function sampleZone(): Zone {
  const steps: Job[] = [
    {
      id: 1,
      title: "Card validator",
      who: "kai",
      state: "done",
      says: "",
      after: [],
      part: "Checkout setup",
      result: "Validates card numbers and expiry",
    },
    {
      id: 2,
      title: "Stripe token",
      who: "kai",
      state: "done",
      says: "",
      after: [1],
      part: "Checkout setup",
      result: "Tokens round-trip in test mode",
    },
    {
      id: 3,
      title: "Address check",
      who: "nils",
      state: "run",
      says: "",
      after: [2],
      outcome: "Catch invalid postal codes before charge",
      checkpoints: [
        { text: "Parse postal formats", done: true },
        { text: "Return field-level errors", done: false },
      ],
    },
    {
      id: 4,
      title: "Currency rounding policy for multi-region orders with very long title text",
      who: "mira",
      state: "ask",
      askId: 401,
      says: "Round tax per line item or on the final total?",
      after: [2],
    },
    {
      id: 5,
      title: "Webhook retry queue",
      who: "rex",
      state: "bad",
      says: "Sandbox webhook secret missing",
      after: [2],
    },
    {
      id: 6,
      title: "Send receipt email",
      who: "wren",
      state: "",
      says: "",
      after: [3, 4],
    },
    {
      id: 7,
      title: "Audit log export",
      who: "pip",
      state: "handed",
      says: "",
      after: [2],
    },
  ];
  return {
    id: 42,
    name: "Checkout flow",
    standing: "asks",
    steps,
    done: 2,
    total: 7,
    people: [
      { one: { name: "nils", figure: "nils", does: "work", since: "" }, at: 3 },
      { one: { name: "mira", figure: "mira", does: "ask", since: "" }, at: 4 },
      { one: { name: "rex", figure: "rex", does: "stuck", since: "" }, at: 5 },
      { one: { name: "stella", figure: "stella", does: "work", since: "" }, at: null },
    ],
    front: [{ one: { name: "mira", figure: "mira", does: "ask", since: "" }, at: 4 }],
    goal: "Accept card payments and send receipts reliably",
    held: {
      is: "ask",
      says: "Round tax per line item or on the final total?",
      who: "mira",
      at: 4,
      askId: 401,
      since: "",
      more: 0,
    },
  };
}

function allDoneHistoryZone(): Zone {
  const steps: Job[] = [
    { id: 1, title: "Sketch delivery steps", who: "kai", state: "done", says: "", after: [] },
    { id: 2, title: "Draw courier map", who: "kai", state: "done", says: "", after: [1] },
    { id: 3, title: "Choose calm colours for delays", who: "nils", state: "done", says: "", after: [2] },
    { id: 4, title: "Combine parcels in one timeline", who: "mira", state: "done", says: "", after: [2] },
    { id: 5, title: "Review timeline on phones", who: "rex", state: "done", says: "", after: [3, 4] },
    { id: 6, title: "Review with a screen reader", who: "wren", state: "done", says: "", after: [3, 4] },
    { id: 7, title: "Clean up old order emails", who: "pip", state: "done", says: "", after: [] },
  ];
  return {
    id: 43,
    name: "Order page updates",
    standing: "done",
    steps,
    done: 7,
    total: 7,
    people: [{ one: { name: "stella", figure: "stella", does: "free", since: "" }, at: null }],
    front: [],
    goal: "Make the order page easier to follow",
    held: null,
  };
}

let host: HTMLElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  mocks.open.mockReset();
  mocks.openMember.mockReset();
  mocks.openCard.mockReset();
  mocks.groups = [makeGroup(42, "stella"), makeGroup(43, "stella"), makeGroup(98, "stella"), makeGroup(99, "lead")];
  mocks.members = {
    42: [
      { name: "nils", status: "working", activity: "", waiting: null },
      { name: "stella", status: "working", activity: "", waiting: null },
    ],
  };
  host = document.body.appendChild(document.createElement("div"));
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => ({
    x: 0,
    y: 0,
    top: 0,
    left: 0,
    right: 389,
    bottom: 420,
    width: 389,
    height: 420,
    toJSON: () => ({}),
  }));
});

afterEach(() => {
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("FlatPlan", () => {
  it("draws tasks in progress with their person, says how much is done, and puts the lead to sleep when all is", async () => {
    const onAsk = vi.fn();
    const root = createRoot(host);
    await act(async () => root.render(<FlatPlan zone={sampleZone()} project={7} onAsk={onAsk} />));

    const plan = host.querySelector(".flat-plan")!;
    expect(plan.getAttribute("data-flat-view")).toBe("plan");
    expect(Number(plan.getAttribute("data-map-content-height"))).toBeGreaterThan(0);
    expect(host.querySelector(".fp-head-title")?.textContent).toBe("Checkout flow");
    expect(host.querySelector(".fp-head-goal")?.textContent).toBe("Accept card payments and send receipts reliably");

    // Two finished tasks stand where they are: one stop for both would say less and save nothing.
    expect(host.querySelector("[data-flat-sum]")?.textContent).toBe(
      "flatPlan.sumDone(done=2,count=7) · flatPlan.sumLeft(count=5)",
    );
    expect(host.querySelector("[data-flat-completed]")).toBeNull();
    expect(host.querySelectorAll("[data-flat-task]")).toHaveLength(7);
    expect(host.querySelector("[data-flat-end]")).not.toBeNull();

    // Only tasks in progress have a person; finished, waiting and handed-in ones do not.
    const seated = [...host.querySelectorAll("[data-flat-task]")].filter((el) => el.querySelector("[data-task-actor]"));
    expect(seated.map((el) => Number(el.getAttribute("data-card-id"))).sort((a, b) => a - b)).toEqual([3, 4, 5]);
    expect(host.querySelector("svg[data-layout-ignore] path.fp-link")).not.toBeNull();

    // On an all-done thread whose actual owner is confirmed free, header shows the resting owner
    await act(async () => root.render(<FlatPlan zone={allDoneHistoryZone()} project={7} onAsk={onAsk} />));
    expect(host.querySelector(".fp-head-resting")?.textContent).toContain("Stella");
    expect(host.querySelector("[data-flat-rest]")?.textContent).toContain("Stella");
    expect(host.querySelectorAll("[data-flat-task]")).toHaveLength(7);

    act(() => root.unmount());
  });

  it("handles back, head click, task detail + openCard, exact askId, and tracing a path", async () => {
    const onAsk = vi.fn();
    const root = createRoot(host);
    await act(async () => root.render(<FlatPlan zone={sampleZone()} project={7} onAsk={onAsk} />));

    // Back button opens project overview
    await act(async () => {
      host.querySelector<HTMLButtonElement>("[data-flat-back]")!.click();
    });
    expect(mocks.open).toHaveBeenCalledWith(7);

    // Clicking the person opens member profile
    await act(async () => {
      host.querySelector<HTMLElement>('[data-card-id="3"] .fp-figure')!.click();
    });
    expect(mocks.openMember).toHaveBeenCalledWith("nils", 42);

    // Clicking task opens detail strip with checkpoints & full title; Open task calls openCard
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-card-id="3"] .fp-task-btn')!.click();
    });
    const detail = host.querySelector("[data-flat-detail]")!;
    expect(detail).not.toBeNull();
    expect(detail.textContent).toContain("Parse postal formats");
    await act(async () => {
      detail.querySelector<HTMLButtonElement>("[data-flat-open-card]")!.click();
    });
    expect(mocks.openCard).toHaveBeenCalledWith(3);

    // Escape closes detail strip
    await act(async () => {
      host.querySelector(".flat-plan")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(host.querySelector("[data-flat-detail]")).toBeNull();

    // Clicking Answer button calls onAsk with thread id, coordinates, and exact askId 401
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-card-id="4"] [data-flat-ask]')!.click();
    });
    expect(onAsk).toHaveBeenCalledTimes(1);
    const [askThread, askPos, askId] = onAsk.mock.calls[0] as [number, { x: number; y: number }, number];
    expect(askThread).toBe(42);
    expect(typeof askPos.x).toBe("number");
    expect(typeof askPos.y).toBe("number");
    expect(askId).toBe(401);

    // Pointing at a task darkens its whole path and dims the rest.
    await act(async () => root.render(<FlatPlan zone={allDoneHistoryZone()} project={7} onAsk={onAsk} />));
    const task = host.querySelector<HTMLElement>('[data-card-id="3"]')!;
    await act(async () => {
      task.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
    });
    expect(host.querySelector(".fp-world")?.classList.contains("is-tracing")).toBe(true);
    const related = [...host.querySelectorAll('[data-flat-task][data-node-related="1"]')];
    expect(related.map((el) => el.getAttribute("data-card-id")).sort()).toEqual(["1", "2", "3", "5", "6"]);
    // (finished tasks stand in one row, in the order they were done)
    const lines = [...host.querySelectorAll(`[data-edge-lit="1"]`)];
    expect(lines.map((el) => `${el.getAttribute("data-edge-from")}-${el.getAttribute("data-edge-to")}`)).toEqual([
      "1-2",
      "2-3",
      "5-6",
    ]);
    await act(async () => {
      task.dispatchEvent(new PointerEvent("pointerout", { bubbles: true, relatedTarget: null }));
    });
    expect(host.querySelector(".fp-world")?.classList.contains("is-tracing")).toBe(false);

    act(() => root.unmount());
  });

  it("keeps a selected finished card open when a new task arrives, then Show opens the new work and clears selection", async () => {
    const onAsk = vi.fn();
    const root = createRoot(host);
    const doneZone = allDoneHistoryZone();
    for (let id = 21; id < 33; id++)
      doneZone.steps.push({ id, title: `Earlier step ${id}`, who: "kai", state: "done", says: "", after: [] });
    await act(async () => root.render(<FlatPlan zone={doneZone} project={7} onAsk={onAsk} />));

    // Reader opens the finished work and selects card #1 in it
    await act(async () => host.querySelector<HTMLButtonElement>("[data-flat-completed]")!.click());
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-card-id="1"] .fp-task-btn')!.click();
    });
    expect(host.querySelector("[data-flat-detail]")?.textContent).toContain("Sketch delivery steps");

    // A new task (#8) arrives while the reader has #1 selected
    const withNewTask: Zone = {
      ...doneZone,
      standing: "working",
      total: 20,
      steps: [
        ...doneZone.steps,
        { id: 8, title: "Let customers change delivery day", who: "fang", state: "run", says: "", after: [6] },
      ],
      people: [...doneZone.people, { one: { name: "fang", figure: "fang", does: "work", since: "" }, at: 8 }],
    };
    await act(async () => root.render(<FlatPlan zone={withNewTask} project={7} onAsk={onAsk} />));

    // History view and selected finished card #1 stay open; Show pill appears above detail
    expect(host.querySelector('[data-card-id="1"]')).not.toBeNull();
    expect(host.querySelector("[data-flat-detail]")?.textContent).toContain("Sketch delivery steps");
    const pill = host.querySelector<HTMLButtonElement>("[data-flat-pill]")!;
    expect(pill).not.toBeNull();
    expect(pill.getAttribute("data-pill-kind")).toBe("new-task");
    expect(pill.classList.contains("is-top")).toBe(true);
    expect(pill.textContent).toContain("Fang");

    // Clicking Show switches to current work (#8 after one stop for all that is finished) and clears the old selection
    await act(async () => {
      pill.click();
    });
    expect(host.querySelector("[data-flat-detail]")).toBeNull();
    expect(host.querySelector("[data-flat-pill]")).toBeNull();
    expect(host.querySelector('[data-card-id="8"]')).not.toBeNull();
    expect(host.querySelector('[data-card-id="6"]')).toBeNull();
    expect(host.querySelector('[data-card-id="1"]')).toBeNull();
    expect(host.querySelector<HTMLButtonElement>("[data-flat-completed]")?.getAttribute("aria-expanded")).toBe("false");

    act(() => root.unmount());
  });

  it("handles empty threads with actual owner, read-only threads, and off-card questions without fake owners or counts", async () => {
    const onAsk = vi.fn();
    const root = createRoot(host);

    // 1. Genuinely empty writable thread with actual owner from group.work.owner (even if absent from zone.front)
    const emptyOwned: Zone = {
      id: 98,
      name: "Gift cards",
      standing: "idle",
      steps: [],
      done: 0,
      total: 0,
      people: [],
      front: [],
      goal: null,
      held: null,
    };
    await act(async () => root.render(<FlatPlan zone={emptyOwned} project={7} onAsk={onAsk} />));
    expect(host.querySelector("[data-flat-empty]")).not.toBeNull();
    expect(host.querySelector(".fp-empty-actor [data-task-actor]")).not.toBeNull();
    expect(host.querySelector(".fp-empty-sub")?.textContent).toContain("Stella");
    // Owner state is unknown (absent from zone.people), so no fake "resting" label in header
    expect(host.querySelector(".fp-head-resting")).toBeNull();
    // Clicking New task opens NewTaskDialog for this thread
    await act(async () => {
      host.querySelector<HTMLButtonElement>("[data-flat-new-task]")!.click();
    });
    expect(host.querySelector('[data-new-task-dialog="98"]')).not.toBeNull();

    // 2. Archived / read-only empty thread with no owner omits actor and New task button
    mocks.groups = [...mocks.groups, makeGroup(97, null, true)];
    const emptyReadOnly: Zone = { ...emptyOwned, id: 97 };
    await act(async () => root.render(<FlatPlan zone={emptyReadOnly} project={7} onAsk={onAsk} />));
    expect(host.querySelector(".fp-empty-actor")).toBeNull();
    expect(host.querySelector("[data-flat-new-task]")).toBeNull();

    // 3. Zero real tasks with a pending negative-ID off-card question keeps Answer + one New task, excludes from completed count
    const offCardOnly: Zone = {
      id: 99,
      name: "Quiet thread",
      standing: "stopped",
      steps: [{ id: -99.5, title: "", who: "lead", state: "ask", askId: 9901, says: "Ship tonight?", after: [] }],
      done: 0,
      total: 0,
      people: [{ one: { name: "lead", figure: "lead", does: "ask", since: "" }, at: -99.5 }],
      front: [{ one: { name: "lead", figure: "lead", does: "ask", since: "" }, at: -99.5 }],
      goal: null,
      held: { is: "stopped", says: "", who: "lead", at: null, since: "", more: 0 },
    };
    await act(async () => root.render(<FlatPlan zone={offCardOnly} project={7} onAsk={onAsk} />));
    expect(host.querySelector(".fp-notice.is-wait")).not.toBeNull();
    expect(host.querySelector("[data-flat-completed]")).toBeNull();
    expect(host.querySelector("[data-flat-new-task]")).not.toBeNull();
    const askRow = host.querySelector('[data-job-state="ask"]')!;
    expect(askRow.textContent).toContain("Ship tonight?");
    await act(async () => {
      askRow.querySelector<HTMLButtonElement>(".fp-task-btn")!.click();
    });
    expect(host.querySelector("[data-flat-open-card]")).toBeNull();
    expect(host.querySelector("[data-flat-detail] [data-flat-ask]")).not.toBeNull();

    act(() => root.unmount());
  });

  it("scopes live activity strictly to the task where the owner sits", async () => {
    const onAsk = vi.fn();
    const zone = sampleZone();
    // Without checkpoints the map says what the person is doing.
    zone.steps = zone.steps.map((job) => (job.id === 3 ? { ...job, checkpoints: [] } : job));
    zone.steps.push(
      { id: 10, title: "Earlier setup by nils", who: "nils", state: "done", says: "", after: [] },
      { id: 11, title: "Future follow-up by nils", who: "nils", state: "", says: "", after: [3] },
    );
    mocks.members = {
      42: [
        { name: "nils", status: "working", activity: "", action: { kind: "run", target: "pnpm test" }, waiting: null },
        { name: "stella", status: "working", activity: "", action: { kind: "read", target: "copy.md" }, waiting: null },
      ],
    };
    const root = createRoot(host);
    await act(async () => root.render(<FlatPlan zone={zone} project={7} onAsk={onAsk} />));

    const history = host.querySelector<HTMLButtonElement>("[data-flat-completed]")!;
    expect(history.getAttribute("data-done-count")).toBe("3");
    await act(async () => history.click());
    expect(history.getAttribute("aria-expanded")).toBe("true");

    expect(host.querySelector('[data-card-id="3"]')?.textContent).toContain("run.now.run pnpm");
    expect(host.querySelector('[data-card-id="10"]')?.textContent).not.toContain("run.now.run");
    expect(host.querySelector('[data-card-id="11"]')?.textContent).not.toContain("run.now.run");

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-card-id="10"] .fp-task-btn')!.click();
    });
    expect(host.querySelector("[data-flat-detail]")?.textContent).not.toContain("run.now.run");

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-card-id="11"] .fp-task-btn')!.click();
    });
    expect(host.querySelector("[data-flat-detail]")?.textContent).not.toContain("run.now.run");

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-card-id="3"] .fp-task-btn')!.click();
    });
    expect(host.querySelector("[data-flat-detail]")?.textContent).toContain("run.now.run pnpm");

    act(() => root.unmount());
  });

  it("omits the blocked header shortcut on a failed turn with no blocked task while keeping the failure notice", async () => {
    const onAsk = vi.fn();
    const failedEmpty: Zone = {
      ...sampleZone(),
      name: "Gift cards",
      goal: "",
      steps: [],
      people: [{ one: { name: "stella", figure: "star", does: "stuck", since: "" }, at: null }],
      held: { is: "failed", says: "Turn failed", who: "stella", at: null, since: "", more: 0, askId: null },
      done: 0,
      total: 0,
    };
    const root = createRoot(host);
    await act(async () => root.render(<FlatPlan zone={failedEmpty} project={7} onAsk={onAsk} />));

    expect(host.querySelector(".fp-head-count-btn.is-bad")).toBeNull();
    expect(host.querySelector(".fp-head-resting")).toBeNull();
    expect(host.querySelector(".fp-notice.is-bad")?.textContent).toContain("Turn failed");
    expect(host.querySelector("[data-flat-empty]")).not.toBeNull();

    // Once every task is finished, the same broken turn is one quiet line.
    const over: Zone = { ...allDoneHistoryZone(), held: { ...failedEmpty.held!, over: true } };
    await act(async () => root.render(<FlatPlan zone={over} project={7} onAsk={onAsk} />));
    expect(host.querySelector(".fp-notice.is-bad")).toBeNull();
    expect(host.querySelector(".fp-notice.is-wait")?.textContent).toBe("flatPlan.heldBrokeOff(name=Stella)");

    act(() => root.unmount());
  });
});
