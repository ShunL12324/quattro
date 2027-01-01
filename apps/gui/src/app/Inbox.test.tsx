// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { Decision } from "../features/chat/Decision";
import i18n, { initI18n } from "../i18n";
import { type Group, type Member, type Message, type RemoteHost, remoteKey } from "../lib/api";
import { clearDecisionDraft } from "../lib/decisionDrafts";
import { Inbox } from "./Inbox";

const postMock = vi.fn();
const asksMock = vi.fn();
const failMock = vi.fn();
const closeMemberMock = vi.fn();
const goToMock = vi.fn();

const mockState: {
  api: { post: typeof postMock; asks: typeof asksMock };
  groups: Group[];
  hosts: RemoteHost[];
  asks: Record<number, Message[]>;
  members: Record<number, Member[]>;
} = {
  api: { post: postMock, asks: asksMock },
  groups: [],
  hosts: [],
  asks: {},
  members: {},
};

vi.mock("../design", () => ({
  Icon: ({ name }: { name: string }) => <span className="svgbox" data-icon={name} />,
  GroupMark: ({ id }: { id: number }) => <span className="group-icon" data-group={id} />,
}));

vi.mock("../lib/store", () => ({
  useStore: (pick: (s: typeof mockState) => unknown) => pick(mockState),
  ChatGroup: ({ children }: { value: number; children: ReactNode }) => <>{children}</>,
  actions: {
    fail: (...args: unknown[]) => {
      failMock(...args);
    },
    closeMember: () => {
      closeMemberMock();
    },
  },
}));

vi.mock("../lib/focus", () => ({
  goTo: (...args: unknown[]) => {
    goToMock(...args);
  },
}));

const makeGroup = (partial: Partial<Group> & Pick<Group, "id" | "name">): Group => ({
  cwd: "/tmp/shop",
  created_at: "2027-01-01T08:00:00Z",
  ...partial,
});

const makeMember = (partial: Partial<Member> & Pick<Member, "name">): Member => ({
  id: 1,
  group_id: 1,
  role: "",
  title: "",
  engine: "claude",
  model: null,
  effort: null,
  instructions: "",
  session_id: null,
  status: "idle",
  activity: "",
  cursor: 0,
  created_at: "2027-01-01T08:00:00Z",
  is_lead: false,
  ...partial,
});

const makeAsk = (
  groupId: number,
  id: number,
  sender: string,
  prompt: string,
  options: { id: string; label: string }[],
): Message => ({
  id,
  group_id: groupId,
  sender,
  kind: "ask",
  text: prompt,
  mentions: [],
  reply_to: null,
  attachments: [],
  created_at: "2027-01-01T09:54:00Z",
  ask: { prompt, options, recommended: options.length ? options[0].id : null },
});

describe("Inbox", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeAll(async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    HTMLElement.prototype.showPopover ??= () => {};
    HTMLElement.prototype.hidePopover ??= () => {};
    await initI18n("en");
  });

  beforeEach(async () => {
    await i18n.changeLanguage("en");
    postMock.mockReset().mockResolvedValue(undefined);
    asksMock.mockReset().mockResolvedValue([]);
    failMock.mockReset();
    closeMemberMock.mockReset();
    goToMock.mockReset().mockResolvedValue(true);

    // happy-dom dialog polyfill for showModal/close
    if (!HTMLDialogElement.prototype.showModal) {
      HTMLDialogElement.prototype.showModal = function showModal() {
        this.setAttribute("open", "");
      };
    }
    if (!HTMLDialogElement.prototype.close) {
      HTMLDialogElement.prototype.close = function close() {
        this.removeAttribute("open");
      };
    }

    mockState.groups = [
      makeGroup({ id: 1, name: "Shop", threads: true }),
      makeGroup({ id: 2, name: "Checkout on one page", project: 1, waiting: 1 }),
    ];
    mockState.hosts = [];
    mockState.members = {
      1: [makeMember({ name: "lin", is_lead: true }), makeMember({ name: "xiaoyu", title: "Payments" })],
    };
    mockState.asks = {
      1: [
        makeAsk(1, 50, "lin", "When should the weekly stock check run?\nThe warehouse closes at 6 pm on Fridays.", []),
      ],
      2: [
        makeAsk(2, 51, "xiaoyu", "Who pays the fee when an order is refunded?\nThe bank keeps 0.30 each time.", [
          { id: "A", label: "The shop pays it" },
          { id: "B", label: "Take it off the refund" },
        ]),
      ],
    };

    clearDecisionDraft(1, 50);
    clearDecisionDraft(2, 51);

    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    clearDecisionDraft(1, 50);
    clearDecisionDraft(2, 51);
  });

  it("renders Project / Thread source link, sender with job and time, decision-stack card, and focuses the dialog", () => {
    const onClose = vi.fn();
    act(() => root.render(<Inbox onClose={onClose} />));

    const dialog = host.querySelector<HTMLDialogElement>("dialog.dialog-layer");
    expect(dialog).not.toBeNull();
    expect(dialog?.querySelector('[data-dialog="inbox"]')).not.toBeNull();
    expect(document.activeElement).toBe(dialog);

    const sources = [...host.querySelectorAll(".inbox-group-head.inbox-source")];
    expect(sources).toHaveLength(2);

    const mainLink = sources[0].querySelector<HTMLButtonElement>(".inbox-group-link")!;
    expect(mainLink.getAttribute("aria-label")).toBe("Open in chat · Shop / Main thread");
    expect(mainLink.querySelector(".inbox-separator")?.textContent).toBe("/");
    expect(mainLink.querySelector('[data-icon="arrow-right"]')).not.toBeNull();
    expect(sources[0].querySelector(".inbox-meta")?.textContent).toContain("Lin · Lead");
    expect(sources[0].querySelector(".inbox-meta time")).not.toBeNull();

    const threadLink = sources[1].querySelector<HTMLButtonElement>(".inbox-group-link")!;
    expect(threadLink.getAttribute("aria-label")).toBe("Open in chat · Shop / Checkout on one page");
    expect(sources[1].querySelector(".inbox-meta")?.textContent).toContain("Xiaoyu · Payments");

    // Both cards use the shared .decision-stack structure with h2 headings
    const cards = [...host.querySelectorAll(".decision.open.decision-stack")];
    expect(cards).toHaveLength(2);
    expect(cards[0].querySelector("h2")?.textContent).toContain("When should the weekly stock check run?");
    expect(cards[1].querySelector("h2")?.textContent).toContain("Who pays the fee when an order is refunded?");
    expect(cards[0].querySelector(".choices")).toBeNull();
    expect(cards[1].querySelectorAll(".choices .choice")).toHaveLength(2);
  });

  it("omits absent thread segment and separator when a project has no child threads, and shows remote host", () => {
    const remoteId = remoteKey(3, 9);
    mockState.hosts = [
      {
        id: 3,
        name: "MacBook Pro",
        address: "192.168.1.5:47821",
        state: "online",
        since: "2027-01-01T08:00:00Z",
        error: null,
      },
    ];
    mockState.groups = [makeGroup({ id: remoteId, name: "Studio" })];
    mockState.members = { [remoteId]: [makeMember({ name: "lead", is_lead: true })] };
    mockState.asks = {
      [remoteId]: [makeAsk(remoteId, 77, "lead", "Ship the draft?", [{ id: "A", label: "Yes" }])],
    };

    act(() => root.render(<Inbox onClose={vi.fn()} />));

    const link = host.querySelector<HTMLButtonElement>(".inbox-group-link")!;
    expect(link.querySelector(".inbox-separator")).toBeNull();
    expect(link.querySelector(".inbox-thread")).toBeNull();
    expect(link.querySelector(".inbox-host")?.textContent).toBe("· MacBook Pro");
    expect(link.getAttribute("aria-label")).toBe("Open in chat · Studio · MacBook Pro");
    // Avoids duplicating "Lead · Lead" when the handle itself is "lead"
    expect(host.querySelector(".inbox-meta")?.textContent).not.toContain("Lead · Lead");
  });

  it("jumps to the exact message in chat while preserving a typed draft", () => {
    const onClose = vi.fn();
    act(() => root.render(<Inbox onClose={onClose} />));

    // Type a reply in the second card (Checkout on one page, message 51)
    const boxes = [...host.querySelectorAll<HTMLTextAreaElement>("textarea.decision-reply")];
    const nativeValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    act(() => {
      nativeValue.call(boxes[1], "Split the fee in half");
      boxes[1].dispatchEvent(new Event("input", { bubbles: true }));
    });

    const threadLink = host.querySelectorAll<HTMLButtonElement>(".inbox-group-link")[1];
    act(() => threadLink.click());

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(closeMemberMock).toHaveBeenCalledTimes(1);
    expect(goToMock).toHaveBeenCalledWith(2, 51);

    // Mount the same decision card in chat and verify the draft survived the jump
    act(() => root.render(<Decision m={mockState.asks[2][0]} groupId={2} waiting names={new Set(["xiaoyu"])} />));
    expect(host.querySelector<HTMLTextAreaElement>("textarea.decision-reply")?.value).toBe("Split the fee in half");
  });

  it("collapses an answered decision in place even after it leaves store.asks", async () => {
    act(() => root.render(<Inbox onClose={vi.fn()} />));

    const choiceA = host.querySelectorAll<HTMLButtonElement>(".choices .choice")[0];
    act(() => choiceA.click());
    const confirmButtons = [...host.querySelectorAll<HTMLButtonElement>(".decision-foot button.btn.primary")];
    await act(async () => {
      confirmButtons[1].click();
      await Promise.resolve();
    });

    expect(postMock).toHaveBeenCalledWith(2, "", { choice: "A", reply_to: 51 });

    // Simulate SSE clearing the answered ask from store.asks and re-render
    mockState.asks = { ...mockState.asks, 2: [] };
    act(() => root.render(<Inbox onClose={vi.fn()} />));

    const answered = host.querySelector("details.decision.answered");
    expect(answered).not.toBeNull();
    expect(answered?.querySelector(".decision-done-a")?.textContent).toBe("The shop pays it");
  });
});
