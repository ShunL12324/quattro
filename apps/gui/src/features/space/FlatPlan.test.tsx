// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Group } from "../../lib/api";
import { FlatPlan } from "./FlatPlan";
import type { Job, Zone } from "./model";
import * as treeLayout from "./tree-layout";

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
    expect(host.querySelector(".fp-goal-title")?.textContent).toBe("Accept card payments and send receipts reliably");

    // Finished tasks are not on the map: only the goal counts them.
    expect(host.querySelector("[data-flat-goal] [data-flat-sum]")?.textContent).toBe(
      "flatPlan.sumDone(done=2,count=7)flatPlan.sumLeft(count=5)",
    );
    const shown = [...host.querySelectorAll("[data-flat-task]")].map((el) => Number(el.getAttribute("data-card-id")));
    expect(shown.sort((a, b) => a - b)).toEqual([3, 4, 5, 6, 7]);

    // Only tasks in progress have a person; waiting and handed-in ones do not.
    const seated = [...host.querySelectorAll("[data-flat-task]")].filter((el) => el.querySelector("[data-task-actor]"));
    expect(seated.map((el) => Number(el.getAttribute("data-card-id"))).sort((a, b) => a - b)).toEqual([3, 4, 5]);
    expect(host.querySelector("svg.fp-links g.fp-line")).not.toBeNull();

    // On an all-done thread whose actual owner is confirmed free, header shows the resting owner
    await act(async () => root.render(<FlatPlan zone={allDoneHistoryZone()} project={7} onAsk={onAsk} />));
    expect(host.querySelector(".fp-head-resting")?.textContent).toContain("Stella");
    expect(host.querySelector("[data-flat-goal] [data-flat-rest]")).not.toBeNull();
    expect(host.querySelectorAll("[data-flat-task]")).toHaveLength(0);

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

    // Pointing at a task lights its way to the goal, and dims the rest.
    const task = host.querySelector<HTMLElement>('[data-card-id="3"]')!;
    const point = (type: string, movementX: number) =>
      act(async () => void task.dispatchEvent(new PointerEvent(type, { bubbles: true, movementX })));
    // (not when the map only came to lie under a pointer that rests)
    await point("pointerover", 0);
    await point("pointermove", 0);
    expect(host.querySelector(".fp-world")?.classList.contains("is-tracing")).toBe(false);
    await point("pointermove", 2);
    expect(host.querySelector(".fp-world")?.classList.contains("is-tracing")).toBe(true);
    const related = [...host.querySelectorAll('[data-flat-task][data-node-related="1"]')];
    expect(related.map((el) => el.getAttribute("data-card-id")).sort()).toEqual(["3", "6"]);
    await act(async () => {
      task.dispatchEvent(new PointerEvent("pointerout", { bubbles: true, relatedTarget: null }));
    });
    expect(host.querySelector(".fp-world")?.classList.contains("is-tracing")).toBe(false);

    act(() => root.unmount());
  });

  it("fades a finished task out, joins what it stood between, and takes it away", async () => {
    const root = createRoot(host);
    const zone = sampleZone();
    await act(async () => root.render(<FlatPlan zone={zone} project={7} onAsk={vi.fn()} />));

    const steps = zone.steps.map((job) => (job.id === 6 ? { ...job, state: "done" as const } : job));
    await act(async () => root.render(<FlatPlan zone={{ ...zone, steps, done: 3 }} project={7} onAsk={vi.fn()} />));
    const leaving = host.querySelector<HTMLElement>('[data-card-id="6"]')!;
    expect(leaving.classList.contains("is-leaving")).toBe(true);
    expect(leaving.hasAttribute("inert")).toBe(true);
    expect(host.querySelectorAll("[data-flat-task]")).toHaveLength(4);
    expect(host.querySelector("[data-flat-sum]")?.textContent).toContain("done=3");

    await act(async () => {
      leaving.dispatchEvent(new Event("animationend", { bubbles: true }));
    });
    expect(host.querySelector('[data-card-id="6"]')).toBeNull();

    act(() => root.unmount());
  });

  it("lets each finished task fade to its end, also when more changes meanwhile", async () => {
    const root = createRoot(host);
    const zone = sampleZone();
    const show = (done: number[], title = "") => {
      const steps = zone.steps.map((job) => ({
        ...job,
        state: done.includes(job.id) ? ("done" as const) : job.state,
        title: job.id === 5 && title ? title : job.title,
      }));
      return act(async () => root.render(<FlatPlan zone={{ ...zone, steps }} project={7} onAsk={vi.fn()} />));
    };
    const card = (id: number) => host.querySelector<HTMLElement>(`[data-card-id="${id}"]`);
    const end = (id: number) =>
      act(async () => void card(id)!.dispatchEvent(new Event("animationend", { bubbles: true })));

    await show([]);
    await show([3]);
    const first = card(3)!;
    // Another task changes, then the one it led to finishes as well.
    await show([3], "Webhook retry queue, with a limit");
    expect(card(3)).toBe(first);
    await show([3, 6]);
    expect(card(3)).toBe(first);
    expect(first.classList.contains("is-leaving")).toBe(true);
    expect(card(6)!.classList.contains("is-leaving")).toBe(true);

    await end(3);
    expect(card(3)).toBeNull();
    expect(card(6)).not.toBeNull();
    // Opened again while it fades: it is a task as before.
    await show([3]);
    expect(host.querySelectorAll('[data-card-id="6"]')).toHaveLength(1);
    expect(card(6)!.classList.contains("is-leaving")).toBe(false);

    act(() => root.unmount());
  });

  it("never moves an element in the page when tasks finish, so that all of them glide", async () => {
    const root = createRoot(host);
    const zone = sampleZone();
    const show = (done: number[]) => {
      const steps = zone.steps.map((job) => (done.includes(job.id) ? { ...job, state: "done" as const } : job));
      return act(async () => root.render(<FlatPlan zone={{ ...zone, steps }} project={7} onAsk={vi.fn()} />));
    };
    await show([]);
    const world = host.querySelector(".fp-world")!;
    const tasks = () => [...world.querySelectorAll(".fp-task")];
    const before = tasks();
    const insert = vi.spyOn(world, "insertBefore");
    const append = vi.spyOn(world, "appendChild");

    await show([3]);
    await show([3, 6]);
    expect(world.querySelectorAll(".is-leaving")).toHaveLength(2);
    expect(tasks()).toEqual(before);
    const placed = [...insert.mock.calls, ...append.mock.calls].map(([node]) => node);
    expect(before.filter((task) => placed.includes(task))).toEqual([]);

    act(() => root.unmount());
  });

  it("takes a finished task away at once with reduced motion", async () => {
    document.documentElement.dataset.motion = "reduce";
    const root = createRoot(host);
    const zone = sampleZone();
    await act(async () => root.render(<FlatPlan zone={zone} project={7} onAsk={vi.fn()} />));
    const steps = zone.steps.map((job) => (job.id === 6 ? { ...job, state: "done" as const } : job));
    await act(async () => root.render(<FlatPlan zone={{ ...zone, steps }} project={7} onAsk={vi.fn()} />));
    expect(host.querySelector('[data-card-id="6"]')).toBeNull();
    act(() => root.unmount());
    delete document.documentElement.dataset.motion;
  });

  it("lays the map out again only when a task changed", async () => {
    const root = createRoot(host);
    const zone = sampleZone();
    await act(async () => root.render(<FlatPlan zone={zone} project={7} onAsk={vi.fn()} />));
    const lay = vi.spyOn(treeLayout, "layTree");

    // The same tasks read anew, a step ticked, and a picked task.
    const again = structuredClone(zone);
    again.steps[2].checkpoints![1].done = true;
    await act(async () => root.render(<FlatPlan zone={again} project={7} onAsk={vi.fn()} />));
    expect(host.querySelectorAll('[data-card-id="3"] .fp-task-points i.is-done')).toHaveLength(2);
    await act(async () => host.querySelector<HTMLButtonElement>('[data-card-id="3"] .fp-task-btn')!.click());
    expect(lay).not.toHaveBeenCalled();

    const changed = structuredClone(again);
    changed.steps[5].title = "Send the receipt by email and by post";
    await act(async () => root.render(<FlatPlan zone={changed} project={7} onAsk={vi.fn()} />));
    expect(lay).toHaveBeenCalledTimes(1);

    act(() => root.unmount());
  });

  it("keeps a selected task open when a new one arrives, then Show opens the new work and clears selection", async () => {
    const onAsk = vi.fn();
    const root = createRoot(host);
    const zone = sampleZone();
    for (let id = 21; id < 33; id++)
      zone.steps.push({
        id,
        title: `Later step ${id}`,
        who: "kai",
        state: "",
        says: "",
        after: [id === 21 ? 6 : id - 1],
      });
    await act(async () => root.render(<FlatPlan zone={zone} project={7} onAsk={onAsk} />));
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-card-id="4"] .fp-task-btn')!.click();
    });
    expect(host.querySelector("[data-flat-detail]")?.textContent).toContain("Currency rounding");

    // A new task (#8) arrives out of sight, near the goal, while the reader has #4 selected
    const withNewTask: Zone = {
      ...zone,
      total: 20,
      steps: [
        ...zone.steps,
        { id: 8, title: "Let customers change delivery day", who: "fang", state: "", says: "", after: [32] },
      ],
    };
    await act(async () => root.render(<FlatPlan zone={withNewTask} project={7} onAsk={onAsk} />));
    expect(host.querySelector("[data-flat-detail]")?.textContent).toContain("Currency rounding");
    const pill = host.querySelector<HTMLButtonElement>("[data-flat-pill]")!;
    expect(pill.getAttribute("data-pill-kind")).toBe("new-task");
    expect(pill.classList.contains("is-top")).toBe(true);
    expect(pill.textContent).toContain("Fang");

    await act(async () => {
      pill.click();
    });
    expect(host.querySelector("[data-flat-detail]")).toBeNull();
    expect(host.querySelector("[data-flat-pill]")).toBeNull();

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
    expect(host.querySelector("[data-flat-sum]")).toBeNull();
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
    zone.steps.push({ id: 11, title: "Future follow-up by nils", who: "nils", state: "", says: "", after: [3] });
    mocks.members = {
      42: [
        { name: "nils", status: "working", activity: "", action: { kind: "run", target: "pnpm test" }, waiting: null },
        { name: "stella", status: "working", activity: "", action: { kind: "read", target: "copy.md" }, waiting: null },
      ],
    };
    const root = createRoot(host);
    await act(async () => root.render(<FlatPlan zone={zone} project={7} onAsk={onAsk} />));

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
