// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Card, Group, Member, Message } from "../../lib/api";
import { actions, getState } from "../../lib/store";
import { set } from "../../lib/store/state";
import { refreshAsks } from "../../lib/store/tasks";
import { modelOf, type Read } from "../work/model";
import { SpaceView } from "./SpaceView";

const mocks = vi.hoisted(() => ({
  open: vi.fn(),
  openMember: vi.fn(),
  openCard: vi.fn(),
  asks: vi.fn(),
  goTo: vi.fn(),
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

vi.mock("../../lib/focus", () => ({ goTo: mocks.goTo }));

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
  mocks.goTo.mockReset();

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
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Questions on the map", () => {
  it("leads to exactly the question of the task, from its piece and from its details, and opens no form", async () => {
    const root = createRoot(surfaceHost);
    await act(async () => root.render(<SpaceView project={10} active={20} />));
    const click = (where: string) => act(async () => surfaceHost.querySelector<HTMLButtonElement>(where)!.click());

    await click('[data-card-id="2"] .chat-link');
    await click('[data-card-id="1"] .chat-link');
    await click('[data-card-id="2"] .fp-task-btn');
    await click("[data-flat-detail] .chat-link");
    expect(mocks.goTo.mock.calls).toEqual([
      [20, 102],
      [20, 101],
      [20, 102],
    ]);
    expect(document.querySelector(".decision, textarea")).toBeNull();

    act(() => root.unmount());
  });

  it("leads from the row of a thread to the question its line shows", async () => {
    const root = createRoot(surfaceHost);
    await act(async () => root.render(<SpaceView project={10} active={10} />));
    await act(async () => surfaceHost.querySelector<HTMLButtonElement>('[data-ov-row="20"] .chat-link')!.click());
    expect(mocks.goTo.mock.calls).toEqual([[20, 101]]);
    expect(document.querySelector(".decision, textarea")).toBeNull();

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

    // Render wrong-member case in SpaceView: no link on card or detail, but detail + Open task stay reachable.
    set({
      cards: wrongMember.cards,
      asks: wrongMember.asks,
      members: wrongMember.members,
    });
    const root = createRoot(surfaceHost);
    await act(async () => root.render(<SpaceView project={10} active={20} />));
    expect(surfaceHost.querySelector('[data-card-id="1"] .chat-link')).toBeNull();
    await act(async () => {
      surfaceHost.querySelector<HTMLButtonElement>('[data-card-id="1"] .fp-task-btn')!.click();
    });
    expect(surfaceHost.querySelector("[data-flat-detail]")).not.toBeNull();
    expect(surfaceHost.querySelector("[data-flat-detail] .chat-link")).toBeNull();
    await act(async () => {
      surfaceHost.querySelector<HTMLButtonElement>("[data-flat-open-card]")!.click();
    });
    expect(mocks.openCard).toHaveBeenCalledWith(1);

    act(() => root.unmount());
  });
});
