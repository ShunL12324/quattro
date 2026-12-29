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
  it("renders open cards with actors, compact done prerequisites with earlier stubs, completed toggle, and resting owner", async () => {
    const onAsk = vi.fn();
    const root = createRoot(host);
    await act(async () => root.render(<FlatPlan zone={sampleZone()} project={7} onAsk={onAsk} />));

    const plan = host.querySelector(".flat-plan")!;
    expect(plan.getAttribute("data-flat-view")).toBe("plan");
    expect(Number(plan.getAttribute("data-map-content-height"))).toBeGreaterThan(0);
    expect(host.querySelector(".fp-head-title")?.textContent).toBe("Checkout flow");
    expect(host.querySelector(".fp-head-goal")?.textContent).toBe("Accept card payments and send receipts reliably");

    // Current view collapses earlier done work behind one "2 completed" line while keeping direct prerequisite #2 + earlier stub
    const completedBtn = host.querySelector<HTMLButtonElement>("[data-flat-completed]")!;
    expect(completedBtn.disabled).toBe(false);
    expect(completedBtn.getAttribute("aria-expanded")).toBe("false");
    expect(completedBtn.getAttribute("data-done-count")).toBe("2");
    expect(host.querySelector('[data-card-id="1"]')).toBeNull();
    expect(host.querySelector('[data-card-id="2"]')).not.toBeNull();
    expect(host.querySelector('[data-flat-stub="2"]')).not.toBeNull();

    // Open tasks with owners (run/ask/bad/wait/handed) show 3D actors; finished prerequisite (#2) stays compact without a head
    expect(host.querySelector('[data-card-id="3"] [data-task-actor]')).not.toBeNull();
    expect(host.querySelector('[data-card-id="4"] [data-task-actor]')).not.toBeNull();
    expect(host.querySelector('[data-card-id="5"] [data-task-actor]')).not.toBeNull();
    expect(host.querySelector('[data-card-id="6"] [data-task-actor]')).not.toBeNull();
    expect(host.querySelector('[data-card-id="2"] [data-task-actor]')).toBeNull();

    // Waiting task shows prerequisite name quietly; SVG edges are marked data-layout-ignore
    expect(host.querySelector('[data-card-id="6"]')?.textContent).toContain("Address check");
    expect(host.querySelector("svg[data-layout-ignore] path.fp-edge")).not.toBeNull();

    // Opening completed history reveals #1 and switches expanded state
    await act(async () => {
      completedBtn.click();
    });
    expect(completedBtn.getAttribute("aria-expanded")).toBe("true");
    expect(host.querySelector('[data-card-id="1"]')).not.toBeNull();

    // On an all-done thread whose actual owner is confirmed free, header shows the resting owner
    await act(async () => root.render(<FlatPlan zone={allDoneHistoryZone()} project={7} onAsk={onAsk} />));
    expect(host.querySelector(".fp-head-resting")?.textContent).toContain("Stella");
    expect(host.querySelector<HTMLButtonElement>("[data-flat-completed]")?.disabled).toBe(true);
    expect(host.querySelectorAll("[data-flat-area]").length).toBe(2);

    act(() => root.unmount());
  });

  it("handles back, head click, task detail + openCard, exact askId, wire hover, and group folding", async () => {
    const onAsk = vi.fn();
    const root = createRoot(host);
    await act(async () => root.render(<FlatPlan zone={sampleZone()} project={7} onAsk={onAsk} />));

    // Back button opens project overview
    await act(async () => {
      host.querySelector<HTMLButtonElement>("[data-flat-back]")!.click();
    });
    expect(mocks.open).toHaveBeenCalledWith(7);

    // Clicking 3D head opens member profile
    await act(async () => {
      host.querySelector<HTMLElement>('[data-card-id="3"] .fp-head-btn')!.click();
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

    // Clicking direct prerequisite #2 shows earlier-work note in detail
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-card-id="2"] .fp-task-btn')!.click();
    });
    expect(host.querySelector("[data-flat-detail]")?.textContent).toContain("flatPlan.earlierPrereqs");
    await act(async () => {
      host.querySelector<HTMLButtonElement>(".fp-detail-close")!.click();
    });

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

    // All-done grouped history: hovering a crossing wire lights only that wire + its two endpoints on top overlay
    await act(async () => root.render(<FlatPlan zone={allDoneHistoryZone()} project={7} onAsk={onAsk} />));
    const edgeGroup = host.querySelector<SVGGElement>("g[data-flat-edge]")!;
    const hitPath = edgeGroup.querySelector<SVGPathElement>("path.fp-edge-hit")!;
    await act(async () => {
      hitPath.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
    });
    expect(host.querySelector(".fp-world")?.classList.contains("is-tracing")).toBe(true);
    expect(edgeGroup.getAttribute("data-edge-lit")).toBe("1");
    expect(host.querySelectorAll(".fp-edges-top .fp-edge-top").length).toBe(1);
    expect(host.querySelectorAll('[data-flat-task][data-node-related="1"]').length).toBe(2);

    await act(async () => {
      hitPath.dispatchEvent(new PointerEvent("pointerout", { bubbles: true, relatedTarget: null }));
    });
    expect(host.querySelector(".fp-world")?.classList.contains("is-tracing")).toBe(false);

    // Folding and reopening a completed group toggles aria-expanded and hides/restores its cards
    const branchBtn = () => host.querySelector<HTMLButtonElement>('[data-flat-branch="branch:1"]')!;
    expect(branchBtn().getAttribute("aria-expanded")).toBe("true");
    await act(async () => {
      branchBtn().click();
    });
    expect(branchBtn().getAttribute("aria-expanded")).toBe("false");
    expect(host.querySelector('[data-card-id="1"]')).toBeNull();

    await act(async () => {
      branchBtn().click();
    });
    expect(branchBtn().getAttribute("aria-expanded")).toBe("true");
    expect(host.querySelector('[data-card-id="1"]')).not.toBeNull();

    act(() => root.unmount());
  });

  it("keeps a selected finished card open when a new task arrives, then Show opens the new work and clears selection", async () => {
    const onAsk = vi.fn();
    const root = createRoot(host);
    const doneZone = allDoneHistoryZone();
    await act(async () => root.render(<FlatPlan zone={doneZone} project={7} onAsk={onAsk} />));

    // Reader selects finished card #3 in history
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-card-id="3"] .fp-task-btn')!.click();
    });
    expect(host.querySelector("[data-flat-detail]")?.textContent).toContain("Choose calm colours for delays");

    // A new task (#8) arrives while the reader has #3 selected
    const withNewTask: Zone = {
      ...doneZone,
      standing: "working",
      total: 8,
      steps: [
        ...doneZone.steps,
        { id: 8, title: "Let customers change delivery day", who: "fang", state: "run", says: "", after: [6] },
      ],
      people: [...doneZone.people, { one: { name: "fang", figure: "fang", does: "work", since: "" }, at: 8 }],
    };
    await act(async () => root.render(<FlatPlan zone={withNewTask} project={7} onAsk={onAsk} />));

    // History view and selected finished card #3 stay open; Show pill appears above detail
    expect(host.querySelector('[data-card-id="3"]')).not.toBeNull();
    expect(host.querySelector("[data-flat-detail]")?.textContent).toContain("Choose calm colours for delays");
    const pill = host.querySelector<HTMLButtonElement>("[data-flat-pill]")!;
    expect(pill).not.toBeNull();
    expect(pill.getAttribute("data-pill-kind")).toBe("new-task");
    expect(pill.classList.contains("is-top")).toBe(true);
    expect(pill.textContent).toContain("Fang");

    // Clicking Show switches to current work (#8 + direct prerequisite #6) and clears the old selection
    await act(async () => {
      pill.click();
    });
    expect(host.querySelector("[data-flat-detail]")).toBeNull();
    expect(host.querySelector("[data-flat-pill]")).toBeNull();
    expect(host.querySelector('[data-card-id="8"]')).not.toBeNull();
    expect(host.querySelector('[data-card-id="6"]')).not.toBeNull();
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

    // Expand completed history so #10 is visible alongside #3 and #11
    await act(async () => {
      host.querySelector<HTMLButtonElement>("[data-flat-completed]")!.click();
    });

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

    act(() => root.unmount());
  });
});
