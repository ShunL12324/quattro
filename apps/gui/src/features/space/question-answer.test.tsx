// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Card, Group, Member, Message } from "../../lib/api";
import { actions, getState } from "../../lib/store";
import { set } from "../../lib/store/state";
import { refreshAsks } from "../../lib/store/tasks";
import { modelOf, type Read } from "./model";
import { SpaceView } from "./SpaceView";

const mocks = vi.hoisted(() => ({
  open: vi.fn(),
  openMember: vi.fn(),
  openCard: vi.fn(),
  asks: vi.fn(),
  onAnsweredById: new Map<number, () => void>(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, string | number>) =>
      params
        ? `${key}(${Object.entries(params)
            .map(([k, v]) => `${k}=${v}`)
            .join(",")})`
        : key,
  }),
}));

vi.mock("../../design", () => ({
  Avatar: ({ form }: { form?: string }) => <span data-avatar={form ?? ""} />,
  Icon: ({ name }: { name: string }) => <span data-icon={name} />,
}));

vi.mock("../../design/figures", () => ({
  headOf: () => "",
  figureFor: () => "f1",
}));

vi.mock("./TaskActor", () => ({
  TaskActor: ({ act: pose }: { act: string }) => <span data-task-actor="" data-act={pose} />,
}));

vi.mock("../chat/Decision", () => ({
  Decision: ({ m, onAnswered }: { m: Message; onAnswered?: () => void }) => {
    if (onAnswered) mocks.onAnsweredById.set(m.id, onAnswered);
    return (
      <div className="decision" data-decision-id={m.id}>
        <span data-decision-prompt="">{m.ask?.prompt ?? m.text}</span>
        <button type="button" data-decision-send="" onClick={() => onAnswered?.()} aria-label={String(m.id)} />
      </div>
    );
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

function makeAsk(id: number, sender: string, prompt: string): Message {
  return {
    id,
    group_id: 20,
    sender,
    text: prompt,
    kind: "ask",
    ask: { prompt, options: [] },
    mentions: ["boss"],
    created_at: `2026-12-28T10:0${id % 10}:00Z`,
  } as unknown as Message;
}

function makeCard(id: number, title: string, assignee: string, extra: Partial<Card> = {}): Card {
  return {
    id,
    group_id: 20,
    title,
    status: "doing",
    assignee,
    flags: [],
    after: [],
    waiting_on: [],
    children: [],
    parent: null,
    open: null,
    asks: null,
    updated_at: "2026-12-28T10:00:00Z",
    ...extra,
  } as unknown as Card;
}

function makeMember(name: string, extra: Partial<Member> = {}): Member {
  return {
    name,
    is_lead: name === "stella",
    status: "idle",
    activity: "",
    action: null,
    waiting: null,
    last_turn_at: null,
    ...extra,
  } as unknown as Member;
}

function makeGroups(waiting = 2): Group[] {
  return [
    { id: 10, name: "Shop", threads: true, created_at: "2026-12-28T09:00:00Z" } as unknown as Group,
    {
      id: 20,
      project: 10,
      name: "Checkout",
      title: "Checkout",
      waiting,
      created_at: "2026-12-28T09:05:00Z",
      work: {
        owner: "stella",
        state: waiting > 0 ? "asks" : "working",
        goal: "Ship checkout cleanly",
        steps: { done: 0, total: 2 },
      },
    } as unknown as Group,
  ];
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

let panelHost: HTMLElement;
let surfaceHost: HTMLElement;

const origLoadOffice = actions.loadOffice;
const origLoadProjectCards = actions.loadProjectCards;
const origLoadAsks = actions.loadAsks;
const origOpen = actions.open;
const origOpenMember = actions.openMember;
const origOpenCard = actions.openCard;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  mocks.open.mockReset();
  mocks.openMember.mockReset();
  mocks.openCard.mockReset();
  mocks.asks.mockReset();

  actions.loadOffice = async () => {};
  actions.loadProjectCards = async () => {};
  actions.loadAsks = async () => {};
  actions.open = async (id: number) => {
    mocks.open(id);
  };
  actions.openMember = (name: string, thread?: number | null) => {
    mocks.openMember(name, thread);
  };
  actions.openCard = (id: number) => {
    mocks.openCard(id);
  };

  panelHost = document.body.appendChild(document.createElement("div"));
  panelHost.className = "panel";
  surfaceHost = panelHost.appendChild(document.createElement("div"));
  surfaceHost.className = "team-surface";

  set({
    api: { asks: mocks.asks } as unknown as ReturnType<typeof getState>["api"],
    connected: true,
    groups: makeGroups(2),
    members: {
      10: [makeMember("stella"), makeMember("mira"), makeMember("hao")],
      20: [
        makeMember("stella"),
        makeMember("mira", {
          waiting: { kind: "boss", card: 1, what: "Return fee", since: "", until: null, wakeup: null, pid: null },
        }),
        makeMember("hao", {
          waiting: { kind: "boss", card: 2, what: "Receipt policy", since: "", until: null, wakeup: null, pid: null },
        }),
      ],
    },
    cards: {
      10: [],
      20: [
        makeCard(1, "Return fee", "mira", { flags: ["needs"], asks: 101 }),
        makeCard(2, "Receipt policy", "hao", { flags: ["needs"], asks: 102 }),
      ],
    },
    asks: {
      20: [makeAsk(101, "mira", "Charge a flat return fee?"), makeAsk(102, "hao", "Send PDF receipts automatically?")],
    },
    liveRuns: {},
    seen: {},
  });
});

afterEach(() => {
  actions.loadOffice = origLoadOffice;
  actions.loadProjectCards = origLoadProjectCards;
  actions.loadAsks = origLoadAsks;
  actions.open = origOpen;
  actions.openMember = origOpenMember;
  actions.openCard = origOpenCard;
  panelHost.remove();
  for (const el of document.body.querySelectorAll(".band-card")) el.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Answer decision binding, live resolution, fallback, and portal placement", () => {
  it("opens the exact decision for card and detail Answer on two simultaneous questions and closes when it resolves", async () => {
    const root = createRoot(surfaceHost);
    await act(async () => root.render(<SpaceView project={10} active={20} />));

    // Clicking Answer on the SECOND task card opens decision 102, NOT 101.
    await act(async () => {
      surfaceHost.querySelector<HTMLButtonElement>('[data-card-id="2"] [data-flat-ask]')!.click();
    });
    const card = () => document.body.querySelector<HTMLElement>(".band-card");
    expect(card()?.getAttribute("data-ask-id")).toBe("102");
    expect(card()?.querySelector("[data-decision-prompt]")?.textContent).toBe("Send PDF receipts automatically?");

    // Popover is portaled outside the clipped .team-surface container.
    expect(surfaceHost.querySelector(".band-card")).toBeNull();
    expect(card()?.parentElement).toBe(document.body);

    // Switching to the first task's Answer opens decision 101.
    await act(async () => {
      surfaceHost.querySelector<HTMLButtonElement>('[data-card-id="1"] [data-flat-ask]')!.click();
    });
    expect(card()?.getAttribute("data-ask-id")).toBe("101");
    expect(card()?.querySelector("[data-decision-prompt]")?.textContent).toBe("Charge a flat return fee?");

    // Selecting task 2 and clicking Answer inside FlatPlanDetail opens exact decision 102.
    await act(async () => {
      surfaceHost.querySelector<HTMLButtonElement>('[data-card-id="2"] .fp-task-btn')!.click();
    });
    await act(async () => {
      surfaceHost.querySelector<HTMLButtonElement>("[data-flat-detail] [data-flat-ask]")!.click();
    });
    expect(card()?.getAttribute("data-ask-id")).toBe("102");

    // When decision 102 resolves while open (decision 101 still pending), the popover closes without switching to 101.
    await act(async () => {
      set((s) => ({
        asks: { ...s.asks, 20: [makeAsk(101, "mira", "Charge a flat return fee?")] },
        groups: makeGroups(1),
      }));
    });
    expect(card()).toBeNull();

    act(() => root.unmount());
  });

  it("looks up the exact askId when s.asks is unloaded and ignores a late fetch after resolution", async () => {
    const firstFetch = deferred<Message[]>();
    mocks.asks.mockReturnValueOnce(firstFetch.promise);
    set({ asks: {} });

    const root = createRoot(surfaceHost);
    await act(async () => root.render(<SpaceView project={10} active={20} />));

    // Open Answer on card 2 (askId 102) before s.asks[20] is loaded.
    await act(async () => {
      surfaceHost.querySelector<HTMLButtonElement>('[data-card-id="2"] [data-flat-ask]')!.click();
    });
    expect(mocks.asks).toHaveBeenCalledWith(20);

    // Store updates first: 102 resolved, only 101 remains.
    await act(async () => {
      set((s) => ({
        asks: { ...s.asks, 20: [makeAsk(101, "mira", "Charge a flat return fee?")] },
        groups: makeGroups(1),
      }));
    });
    expect(document.body.querySelector(".band-card")).toBeNull();

    // Now the earlier api.asks(20) call resolves late containing stale [101, 102]: must NOT reopen 102.
    await act(async () => {
      firstFetch.resolve([
        makeAsk(101, "mira", "Charge a flat return fee?"),
        makeAsk(102, "hao", "Send PDF receipts automatically?"),
      ]);
      await Promise.resolve();
    });
    expect(document.body.querySelector(".band-card")).toBeNull();

    // Fresh unloaded lookup for card 2 resolves [101, 102] and selects exact 102 (never list[0] = 101).
    const secondFetch = deferred<Message[]>();
    mocks.asks.mockReturnValueOnce(secondFetch.promise);
    await act(async () => {
      set({ asks: {}, groups: makeGroups(2) });
    });
    await act(async () => {
      surfaceHost.querySelector<HTMLButtonElement>('[data-card-id="2"] [data-flat-ask]')!.click();
    });
    await act(async () => {
      secondFetch.resolve([
        makeAsk(101, "mira", "Charge a flat return fee?"),
        makeAsk(102, "hao", "Send PDF receipts automatically?"),
      ]);
      await Promise.resolve();
    });
    expect(document.body.querySelector(".band-card")?.getAttribute("data-ask-id")).toBe("102");

    // In-flight refreshAsks invalidates an earlier Question fetch even before s.asks[20] is populated.
    await act(async () => {
      surfaceHost.querySelector<HTMLButtonElement>('[data-card-id="2"] [data-flat-ask]')!.click();
    });
    expect(document.body.querySelector(".band-card")).toBeNull();
    const stalePopupFetch = deferred<Message[]>();
    const newerRefresh = deferred<Message[]>();
    mocks.asks.mockReturnValueOnce(stalePopupFetch.promise).mockReturnValueOnce(newerRefresh.promise);
    await act(async () => {
      set({ asks: {}, groups: makeGroups(2) });
    });
    await act(async () => {
      surfaceHost.querySelector<HTMLButtonElement>('[data-card-id="2"] [data-flat-ask]')!.click();
    });
    const refreshPromise = refreshAsks(20);
    await act(async () => {
      stalePopupFetch.resolve([
        makeAsk(101, "mira", "Charge a flat return fee?"),
        makeAsk(102, "hao", "Send PDF receipts automatically?"),
      ]);
      await Promise.resolve();
    });
    expect(document.body.querySelector(".band-card")).toBeNull();
    await act(async () => {
      newerRefresh.resolve([makeAsk(101, "mira", "Charge a flat return fee?")]);
      await refreshPromise;
    });
    expect(document.body.querySelector(".band-card")).toBeNull();

    act(() => root.unmount());
  });

  it("drops stale out-of-order refreshAsks responses so a resolved decision cannot be reopened in store", async () => {
    const slow = deferred<Message[]>();
    const fast = deferred<Message[]>();
    mocks.asks.mockReturnValueOnce(slow.promise).mockReturnValueOnce(fast.promise);

    const p1 = refreshAsks(20);
    const p2 = refreshAsks(20);

    fast.resolve([makeAsk(101, "mira", "Charge a flat return fee?")]);
    await p2;
    expect(getState().asks[20].map((m) => m.id)).toEqual([101]);

    slow.resolve([
      makeAsk(101, "mira", "Charge a flat return fee?"),
      makeAsk(102, "hao", "Send PDF receipts automatically?"),
    ]);
    await p1;
    expect(getState().asks[20].map((m) => m.id)).toEqual([101]);
  });

  it("matches flag/member-only asks only when unambiguous and keeps detail reachable without misrouting", async () => {
    const baseRead = (): Read => ({
      groups: makeGroups(2),
      members: {
        10: [makeMember("stella"), makeMember("mira"), makeMember("hao")],
        20: [makeMember("stella"), makeMember("mira"), makeMember("hao")],
      },
      cards: { 10: [], 20: [] },
      asks: { 20: [] },
      liveRuns: {},
      seen: {},
    });

    // 1. Unambiguous: card has flags:["needs"] (no c.asks), mira has 1 unclaimed pending ask -> resolves to 201.
    const unambiguous: Read = {
      ...baseRead(),
      cards: { 10: [], 20: [makeCard(1, "Return fee", "mira", { flags: ["needs"], asks: null })] },
      asks: { 20: [makeAsk(201, "mira", "Allow free returns?")] },
    };
    const z1 = modelOf(unambiguous, 10, {}, 20).zones.find((z) => z.id === 20)!;
    expect(z1.steps[0].askId).toBe(201);

    // 2. Different member's ask only: mira's card must NOT steal hao's decision.
    const wrongMember: Read = {
      ...baseRead(),
      cards: { 10: [], 20: [makeCard(1, "Return fee", "mira", { flags: ["needs"], asks: null })] },
      asks: { 20: [makeAsk(202, "hao", "Send PDF receipts?")] },
    };
    const z2 = modelOf(wrongMember, 10, {}, 20).zones.find((z) => z.id === 20)!;
    expect(z2.steps[0].state).toBe("ask");
    expect(z2.steps[0].askId).toBeNull();

    // 3. Ambiguous: mira has TWO unclaimed pending asks -> must NOT pick arbitrarily.
    const ambiguous: Read = {
      ...baseRead(),
      cards: { 10: [], 20: [makeCard(1, "Return fee", "mira", { flags: ["needs"], asks: null })] },
      asks: {
        20: [makeAsk(201, "mira", "Question A?"), makeAsk(203, "mira", "Question B?")],
      },
    };
    const z3 = modelOf(ambiguous, 10, {}, 20).zones.find((z) => z.id === 20)!;
    expect(z3.steps[0].askId).toBeNull();

    // Render wrong-member case in SpaceView: no Answer button on card or detail, but detail + Open task stay reachable.
    set({
      cards: wrongMember.cards,
      asks: wrongMember.asks,
      members: wrongMember.members,
    });
    const root = createRoot(surfaceHost);
    await act(async () => root.render(<SpaceView project={10} active={20} />));
    expect(surfaceHost.querySelector('[data-card-id="1"] [data-flat-ask]')).toBeNull();
    await act(async () => {
      surfaceHost.querySelector<HTMLButtonElement>('[data-card-id="1"] .fp-task-btn')!.click();
    });
    expect(surfaceHost.querySelector("[data-flat-detail]")).not.toBeNull();
    expect(surfaceHost.querySelector("[data-flat-detail] [data-flat-ask]")).toBeNull();
    await act(async () => {
      surfaceHost.querySelector<HTMLButtonElement>("[data-flat-open-card]")!.click();
    });
    expect(mocks.openCard).toHaveBeenCalledWith(1);

    act(() => root.unmount());
  });

  it("preserves first-pending behavior in overview and bounds portaled popover against the full panel height", async () => {
    vi.spyOn(panelHost, "getBoundingClientRect").mockReturnValue({
      x: 1000,
      y: 44,
      left: 1000,
      top: 44,
      right: 1389,
      bottom: 888,
      width: 389,
      height: 844,
      toJSON: () => ({}),
    });
    vi.spyOn(surfaceHost, "getBoundingClientRect").mockReturnValue({
      x: 1000,
      y: 44,
      left: 1000,
      top: 44,
      right: 1389,
      bottom: 224,
      width: 389,
      height: 180,
      toJSON: () => ({}),
    });
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1440 });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 900 });

    const root = createRoot(surfaceHost);
    // Overview (active === project = 10) opens first pending decision (101).
    await act(async () => root.render(<SpaceView project={10} active={10} />));
    await act(async () => {
      surfaceHost.querySelector<HTMLButtonElement>('[data-ov-row="20"] [data-flat-ask]')!.click();
    });
    const pop = document.body.querySelector<HTMLElement>(".band-card")!;
    expect(pop).not.toBeNull();
    expect(pop.getAttribute("data-ask-id")).toBe("101");
    expect(surfaceHost.contains(pop)).toBe(false);
    // Max height uses full panel height (844 - 20 = 824), NOT the 180px clipped Members pane.
    expect(Number.parseInt(pop.style.maxHeight, 10)).toBeGreaterThan(600);

    // If first pending decision (101) resolves while open, overview popover closes cleanly without switching to 102.
    await act(async () => {
      set((s) => ({
        asks: { ...s.asks, 20: [makeAsk(102, "hao", "Send PDF receipts automatically?")] },
        groups: makeGroups(1),
      }));
    });
    expect(document.body.querySelector(".band-card")).toBeNull();

    act(() => root.unmount());
  });

  it("ignores a slow onAnswered callback from an earlier question once another question is opened", async () => {
    mocks.onAnsweredById.clear();
    const root = createRoot(surfaceHost);
    await act(async () => root.render(<SpaceView project={10} active={20} />));

    // Open ask 101 on task 1 and capture its in-flight onAnswered callback.
    await act(async () => {
      surfaceHost.querySelector<HTMLButtonElement>('[data-card-id="1"] [data-flat-ask]')!.click();
    });
    expect(document.body.querySelector(".band-card")?.getAttribute("data-ask-id")).toBe("101");
    const staleOnAnswered = mocks.onAnsweredById.get(101);
    expect(staleOnAnswered).toBeDefined();

    // Before 101's send finishes, switch to task 2's ask 102.
    await act(async () => {
      surfaceHost.querySelector<HTMLButtonElement>('[data-card-id="2"] [data-flat-ask]')!.click();
    });
    expect(document.body.querySelector(".band-card")?.getAttribute("data-ask-id")).toBe("102");

    // When 101's slow request finally resolves and invokes its old onAnswered, 102 must remain open.
    await act(async () => {
      staleOnAnswered?.();
    });
    expect(document.body.querySelector(".band-card")?.getAttribute("data-ask-id")).toBe("102");

    act(() => root.unmount());
  });
});
