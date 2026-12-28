// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
  Avatar: ({ form, working }: { form?: string; working?: boolean }) => (
    <span data-avatar={form ?? ""} data-working={working ? "1" : "0"} />
  ),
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
    this.cb([{ target } as ResizeObserverEntry], this);
  }
  unobserve() {}
  disconnect() {}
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
    held: { is: "ask", says: "Round tax per line item or on the final total?", who: "mira", at: 4, since: "", more: 0 },
  };
}

let host: HTMLElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  mocks.open.mockReset();
  mocks.openMember.mockReset();
  mocks.openCard.mockReset();
  mocks.members = {
    42: [
      { name: "nils", status: "working", activity: "", waiting: null },
      { name: "stella", status: "working", activity: "", waiting: null },
    ],
  };
  host = document.body.appendChild(document.createElement("div"));
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const idx = this.dataset.rowKey ? Array.from(this.parentElement?.children ?? []).indexOf(this) : 0;
    const top = Math.max(0, idx) * 36;
    return {
      x: 0,
      y: top,
      top,
      left: 0,
      right: 360,
      bottom: top + 34,
      width: 360,
      height: 34,
      toJSON: () => ({}),
    };
  });
  Object.defineProperty(HTMLElement.prototype, "scrollHeight", { configurable: true, get: () => 280 });
});

afterEach(() => {
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("FlatPlan", () => {
  it("renders combined task cards, selective 3D heads, waiting text, SVG edges, and resting owners on finished threads", async () => {
    const onAsk = vi.fn();
    const root = createRoot(host);
    await act(async () => root.render(<FlatPlan zone={sampleZone()} project={7} onAsk={onAsk} />));

    expect(host.querySelector(".flat-plan")?.getAttribute("data-flat-view")).toBe("plan");
    expect(host.querySelector(".fp-head-title")?.textContent).toBe("Checkout flow");
    expect(host.querySelector(".fp-head-goal")?.textContent).toBe("Accept card payments and send receipts reliably");

    // 3D heads appear on run/ask/bad rows, not on quiet wait/done rows
    const runRow = host.querySelector('[data-card-id="3"]')!;
    const askRow = host.querySelector('[data-card-id="4"]')!;
    const badRow = host.querySelector('[data-card-id="5"]')!;
    const waitRow = host.querySelector('[data-card-id="6"]')!;
    const doneRow = host.querySelector('[data-card-id="1"]')!;
    expect(runRow.querySelector("[data-avatar]")).not.toBeNull();
    expect(askRow.querySelector("[data-avatar]")).not.toBeNull();
    expect(badRow.querySelector("[data-avatar]")).not.toBeNull();
    expect(waitRow.querySelector("[data-avatar]")).toBeNull();
    expect(doneRow.querySelector("[data-avatar]")).toBeNull();

    // Waiting task shows prerequisite name quietly; active unlinked member stays in MemberList (not duplicated here)
    expect(waitRow.textContent).toContain("Address check");
    expect(host.querySelector(".fp-unlinked")).toBeNull();

    // SVG dependency rail is present and marked data-layout-ignore
    const svg = host.querySelector("svg[data-layout-ignore]");
    expect(svg).not.toBeNull();
    expect(svg!.querySelectorAll("path.fp-edge").length).toBeGreaterThan(0);

    // On an all-done thread with resting owners, RestingBar shows them without repeating active people
    const doneZone: Zone = {
      ...sampleZone(),
      id: 43,
      standing: "done",
      steps: sampleZone().steps.slice(0, 2),
      done: 2,
      total: 2,
      people: [{ one: { name: "stella", figure: "stella", does: "free", since: "" }, at: null }],
      front: [],
      held: null,
    };
    await act(async () => root.render(<FlatPlan zone={doneZone} project={7} onAsk={onAsk} />));
    expect(host.querySelector(".fp-unlinked")?.textContent).toContain("Stella");

    act(() => root.unmount());
  });

  it("handles back, head click, task detail + openCard, question trigger, branch fold and keyboard", async () => {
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
      host.querySelector<HTMLButtonElement>('[data-card-id="3"] .fp-head-btn')!.click();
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

    // Clicking question button calls onAsk with thread id and coordinates
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-card-id="4"] [data-flat-ask]')!.click();
    });
    expect(onAsk).toHaveBeenCalledTimes(1);
    const [askThread, askAt] = onAsk.mock.calls[0] as [number, { x: number; y: number }];
    expect(askThread).toBe(42);
    expect(typeof askAt.x).toBe("number");
    expect(typeof askAt.y).toBe("number");

    // Folding and reopening completed branch preserves outgoing dependency edges
    const branchBtn = () => host.querySelector<HTMLButtonElement>("[data-flat-branch]")!;
    expect(branchBtn().getAttribute("aria-expanded")).toBe("true");
    await act(async () => {
      branchBtn().click();
    });
    expect(branchBtn().getAttribute("aria-expanded")).toBe("false");
    expect(host.querySelector('[data-card-id="1"]')).toBeNull();
    expect(host.querySelectorAll("path.fp-edge").length).toBeGreaterThan(0);

    await act(async () => {
      branchBtn().click();
    });
    expect(branchBtn().getAttribute("aria-expanded")).toBe("true");
    expect(host.querySelector('[data-card-id="1"]')).not.toBeNull();

    act(() => root.unmount());
  });

  it("handles off-card questions, empty plans, and thread-level notices gracefully", async () => {
    const onAsk = vi.fn();
    const zone: Zone = {
      id: 99,
      name: "Quiet thread",
      standing: "stopped",
      steps: [{ id: -99.5, title: "", who: "lead", state: "ask", says: "Ship tonight?", after: [] }],
      done: 0,
      total: 0,
      people: [{ one: { name: "lead", figure: "lead", does: "ask", since: "" }, at: -99.5 }],
      front: [{ one: { name: "lead", figure: "lead", does: "ask", since: "" }, at: -99.5 }],
      goal: null,
      held: { is: "stopped", says: "", who: "lead", at: null, since: "", more: 0 },
    };
    const root = createRoot(host);
    await act(async () => root.render(<FlatPlan zone={zone} project={7} onAsk={onAsk} />));

    expect(host.querySelector(".fp-notice.is-wait")).not.toBeNull();
    const askRow = host.querySelector('[data-job-state="ask"]')!;
    expect(askRow.textContent).toContain("Ship tonight?");
    await act(async () => {
      askRow.querySelector<HTMLButtonElement>(".fp-task-btn")!.click();
    });
    expect(host.querySelector("[data-flat-open-card]")).toBeNull();
    expect(host.querySelector("[data-flat-detail] [data-flat-ask]")).not.toBeNull();

    act(() => root.unmount());
  });

  it("scopes live activity strictly to the task where the owner sits without duplicating unlinked active members", async () => {
    const onAsk = vi.fn();
    const zone = sampleZone();
    // Give nils a finished card (#10) and a future card (#11) in addition to his active card (#3),
    // and give both nils (at #3) and stella (unlinked, at null) live activity.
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

    // Active card (#3) shows nils's live command; finished (#10) and future (#11) do not.
    expect(host.querySelector('[data-card-id="3"]')?.textContent).toContain("run.now.run pnpm");
    expect(host.querySelector('[data-card-id="10"]')?.textContent).not.toContain("run.now.run");
    expect(host.querySelector('[data-card-id="11"]')?.textContent).not.toContain("run.now.run");

    // Active unlinked member stella is owned by MemberList above the roster toggle, not duplicated in .fp-unlinked.
    expect(host.querySelector(".fp-unlinked")).toBeNull();

    // Opening finished card #10 or future card #11 in detail does not show nils's live command.
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-card-id="10"] .fp-task-btn')!.click();
    });
    expect(host.querySelector("[data-flat-detail]")?.textContent).not.toContain("run.now.run");

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-card-id="11"] .fp-task-btn')!.click();
    });
    expect(host.querySelector("[data-flat-detail]")?.textContent).not.toContain("run.now.run");

    // Opening active card #3 in detail shows nils's live command.
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-card-id="3"] .fp-task-btn')!.click();
    });
    expect(host.querySelector("[data-flat-detail]")?.textContent).toContain("run.now.run pnpm");

    act(() => root.unmount());
  });
});
