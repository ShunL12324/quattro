// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { initI18n } from "../../i18n";
import { type Card, type Member, type Message } from "../../lib/api";
import { stageCards } from "../../lib/cards";
import type * as Failed from "../../lib/failed";
import { toneOf } from "../work/tone";
import { AliveRow } from "./AliveRow";
import { solesOf } from "./atTask";
import { stripShownFacts } from "./facts";
import { NewTaskDialog } from "./NewTaskDialog";
import { TaskRow } from "./TaskRow";
import { TaskShell } from "./TaskShell";

const createCardSpy = vi.fn<(...args: unknown[]) => Promise<unknown>>();
const updateCardSpy = vi.fn<(...args: unknown[]) => Promise<unknown>>();
const messagesSpy = vi.fn<(...args: unknown[]) => Promise<unknown>>();
const postSpy = vi.fn<(...args: unknown[]) => Promise<unknown>>();
const asksSpy = vi.fn<(...args: unknown[]) => Promise<Message[]>>();
const memberActionSpy = vi.fn<(...args: unknown[]) => Promise<unknown>>();
const openCardSpy = vi.fn<(...args: unknown[]) => void>();
const toggleCardSpy = vi.fn<(...args: unknown[]) => void>();
const loadCardBodySpy = vi.fn<(...args: unknown[]) => Promise<void>>();
const openMemberSpy = vi.fn<(...args: unknown[]) => void>();
const showMemberLogSpy = vi.fn<(...args: unknown[]) => void>();
const openGroupSpy = vi.fn<(id: number) => Promise<void>>();
const draftSpy = vi.fn<(...args: unknown[]) => void>();
const goToFailureSpy = vi.fn<(...args: unknown[]) => Promise<void>>();
const loadThroughSpy = vi.fn<(...args: unknown[]) => Promise<void>>();

// the fixtures are hoisted with the vi.mock factories that read them
const { MEMBERS, CARDS, STORE_STATE } = vi.hoisted(() => {
  const MEMBERS: Member[] = [
    { name: "lead", role: "Lead", engine: "claude", status: "idle", is_lead: true } as Member,
    { name: "iris", role: "Design", engine: "codex", status: "working", activity: "", is_lead: false } as Member,
    { name: "mira", role: "Frontend", engine: "claude", status: "idle", is_lead: false } as Member,
  ];

  const CARDS: Card[] = [
    {
      id: 10,
      group_id: 1,
      title: "Parent task",
      body: "Original body",
      status: "doing",
      flags: [],
      assignee: "iris",
      parent: null,
      children: [11, 12],
      after: [],
      waiting_on: [],
      unblocks: [],
      usage: null,
      created_by: "lead",
      created_at: "2026-12-15T10:00:00Z",
      updated_at: "2026-12-15T10:05:00Z",
    },
    {
      id: 11,
      group_id: 1,
      title: "Open subtask",
      body: "",
      status: "todo",
      flags: ["blocked"],
      assignee: "mira",
      parent: 10,
      children: [],
      after: [9],
      waiting_on: [9],
      unblocks: [],
      usage: null,
      created_by: "lead",
      created_at: "2026-12-15T10:01:00Z",
      updated_at: "2026-12-15T10:01:00Z",
    },
    {
      id: 12,
      group_id: 1,
      title: "Done subtask",
      body: "",
      status: "done",
      flags: [],
      assignee: "iris",
      parent: 10,
      children: [],
      after: [],
      waiting_on: [],
      unblocks: [],
      usage: null,
      created_by: "lead",
      created_at: "2026-12-15T10:01:00Z",
      updated_at: "2026-12-15T10:02:00Z",
    },
    {
      id: 9,
      group_id: 1,
      title: "Earlier prerequisite",
      body: "",
      status: "doing",
      flags: [],
      assignee: "mira",
      parent: null,
      children: [],
      after: [],
      waiting_on: [],
      unblocks: [11],
      usage: null,
      created_by: "lead",
      created_at: "2026-12-15T09:50:00Z",
      updated_at: "2026-12-15T09:55:00Z",
    },
  ];
  const STORE_STATE: {
    active: number | null;
    taskDetail: number | null;
    messages: Record<number, Message[]>;
    asks: Record<number, Message[]>;
    retrying: Record<string, { messageId?: number; runId?: number; cardId?: number; accepted: boolean; token: number }>;
  } = { active: 1, taskDetail: 10, messages: { 1: [] }, asks: { 1: [] }, retrying: {} };
  return { MEMBERS, CARDS, STORE_STATE };
});

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (k: string, p?: Record<string, unknown>) => {
      if (k === "saidOpen" && p) return `${String(p.what)}: ${String(p.text)}`;
      return k === "waitsOn" && p ? `waitsOn ${String(p.ids)}` : k;
    },
  }),
  initReactI18next: { type: "3rdParty", init() {} },
}));

vi.mock("../../design", () => ({
  Avatar: ({ title }: { title?: string }) => <span data-avatar={title ?? ""} />,
  EngineMark: ({ id }: { id: string }) => <span data-engine={id} />,
  Icon: ({ name }: { name: string }) => <span data-icon={name} />,
}));

vi.mock("../../lib/failed", async (original) => ({
  ...(await original<typeof Failed>()),
  goToFailure: (...args: unknown[]) => goToFailureSpy(...args),
}));

vi.mock("../../lib/useForms", () => ({
  useForms: () => ({ lead: "knot", iris: "band", mira: "petals" }),
}));

vi.mock("../chat/Markdown", () => ({
  MarkdownBody: ({ text }: { text: string }) => <p>{text}</p>,
}));

vi.mock("../../lib/store", async () => {
  const { createContext } = await import("react");
  const api = {
    createCard: (...args: unknown[]) => createCardSpy(...args),
    updateCard: (...args: unknown[]) => updateCardSpy(...args),
    messages: (...args: unknown[]) => messagesSpy(...args),
    post: (...args: unknown[]) => postSpy(...args),
    asks: (...args: unknown[]) => asksSpy(...args),
    memberAction: (...args: unknown[]) => memberActionSpy(...args),
  };
  const store = {
    api,
    groups: [],
    cards: { 1: CARDS },
    members: { 1: MEMBERS },
    get active() {
      return STORE_STATE.active;
    },
    get messages() {
      return STORE_STATE.messages;
    },
    get asks() {
      return STORE_STATE.asks;
    },
    get retrying() {
      return STORE_STATE.retrying;
    },
    openCard: null,
    liveRuns: {},
    get taskDetail() {
      return STORE_STATE.taskDetail;
    },
  };
  return {
    useTeam: () => MEMBERS,
    EMPTY: [],
    ChatGroup: createContext(null),
    InTaskContext: createContext(null),
    liveKey: (id: number, name: string) => `${id}:${name}`,
    useStore: (sel: (s: typeof store) => unknown) => sel(store),
    getState: () => store,
    findCard: (s: typeof store, id: number | null) => s.cards[1].find((c) => c.id === id),
    actions: {
      open: (id: number) => openGroupSpy(id),
      openCard: (...args: unknown[]) => openCardSpy(...args),
      toggleCard: (...args: unknown[]) => toggleCardSpy(...args),
      loadCardBody: (...args: unknown[]) => loadCardBodySpy(...args),
      loadThrough: (...args: unknown[]) => loadThroughSpy(...args),
      openMember: (...args: unknown[]) => openMemberSpy(...args),
      showMemberLog: (...args: unknown[]) => showMemberLogSpy(...args),
      retryMember: (groupId: number, name: string) => memberActionSpy(groupId, name, "retry"),
      fail: vi.fn(),
      draft: (...args: unknown[]) => {
        draftSpy(...args);
      },
    },
  };
});

let host: HTMLDivElement | null = null;
let root: ReturnType<typeof createRoot> | null = null;
const openPopovers = new WeakSet<Element>();

beforeEach(() => {
  createCardSpy.mockReset().mockResolvedValue({ ...CARDS[0], id: 99, parent: null });
  updateCardSpy.mockReset().mockResolvedValue(CARDS[0]);
  messagesSpy.mockReset().mockResolvedValue([]);
  postSpy.mockReset().mockResolvedValue(undefined);
  asksSpy.mockReset().mockResolvedValue([]);
  memberActionSpy.mockReset().mockResolvedValue(undefined);
  openCardSpy.mockReset();
  toggleCardSpy.mockReset();
  goToFailureSpy.mockReset().mockResolvedValue(undefined);
  loadCardBodySpy.mockReset().mockResolvedValue(undefined);
  openMemberSpy.mockReset();
  showMemberLogSpy.mockReset();
  openGroupSpy.mockReset().mockImplementation(async (id: number) => {
    STORE_STATE.active = id;
    STORE_STATE.taskDetail = null;
  });
  draftSpy.mockReset();
  loadThroughSpy.mockReset().mockResolvedValue(undefined);
  STORE_STATE.active = 1;
  STORE_STATE.taskDetail = 10;
  STORE_STATE.messages = { 1: [] };
  STORE_STATE.asks = { 1: [] };
  STORE_STATE.retrying = {};

  const proto = HTMLElement.prototype as HTMLElement & {
    showPopover: () => void;
    hidePopover: () => void;
  };
  proto.showPopover = function () {
    openPopovers.add(this);
  };
  proto.hidePopover = function () {
    openPopovers.delete(this);
  };
  const dialogProto = HTMLDialogElement.prototype as HTMLDialogElement & {
    showModal: () => void;
    close: () => void;
  };
  dialogProto.showModal = function () {
    this.setAttribute("open", "");
  };
  dialogProto.close = function () {
    this.removeAttribute("open");
  };
  const origMatches = Element.prototype.matches;
  vi.spyOn(Element.prototype, "matches").mockImplementation(function (this: Element, sel: string) {
    if (sel === ":popover-open") return openPopovers.has(this);
    return origMatches.call(this, sel);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  if (root) {
    act(() => root!.unmount());
    root = null;
  }
  host?.remove();
  host = null;
});

/** A task unfolded in its row. */
function OpenTask({ card }: { card: Card }) {
  // eslint-disable-next-line react-hooks/immutability -- the made-up store, set before the row reads it
  STORE_STATE.taskDetail = card.id;
  return (
    <TaskShell card={card} members={MEMBERS} forms={{}} soles={solesOf(CARDS)} hint="">
      {null}
    </TaskShell>
  );
}

function render(ui: React.ReactNode) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(ui));
  return host;
}

describe("Silver D6 tasks", () => {
  it("creates a task via POST /cards and validates empty titles", async () => {
    const onClose = vi.fn();
    const el = render(<NewTaskDialog groupId={1} onClose={onClose} />);
    const submit = el.querySelector<HTMLButtonElement>("[data-submit]")!;

    await act(async () => submit.click());
    expect(createCardSpy).not.toHaveBeenCalled();
    expect(el.querySelector("[role=alert]")?.textContent).toBe("titleRequired");

    const titleInput = el.querySelector<HTMLInputElement>("input.input")!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      setValue.call(titleInput, "Ship Silver D6");
      titleInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => submit.click());
    expect(createCardSpy).toHaveBeenCalledWith(1, expect.objectContaining({ title: "Ship Silver D6" }));
    expect(onClose).toHaveBeenCalled();
  });

  it("renames a board task row inline on F2 and renders SVG tree joints for open subtasks", async () => {
    STORE_STATE.taskDetail = null;
    const el = render(
      <AliveRow
        card={CARDS[0]}
        kids={[CARDS[1]]}
        members={MEMBERS}
        forms={{ lead: "knot", iris: "band", mira: "petals" }}
        soles={new Set([10])}
      />,
    );

    expect(el.querySelectorAll(".task-children .task-card.child .tree-joint svg.elbow")).toHaveLength(1);

    const rowBtn = el.querySelector<HTMLButtonElement>(".task-body")!;
    act(() => {
      rowBtn.dispatchEvent(new KeyboardEvent("keydown", { key: "F2", bubbles: true }));
    });

    const input = el.querySelector<HTMLInputElement>(".rename input")!;
    expect(input).toBeTruthy();
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      setValue.call(input, "Renamed parent");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const form = el.querySelector<HTMLFormElement>(".rename")!;
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(updateCardSpy).toHaveBeenCalledWith(1, 10, { title: "Renamed parent" });
  });

  it("reads the body the list left out, and opens the editor only once it is there", async () => {
    const card = { ...CARDS[2], body_left_out: true };
    render(<OpenTask card={card} />);
    const row = document.querySelector<HTMLElement>(".task-card.is-open")!;
    expect(loadCardBodySpy).toHaveBeenCalledWith(1, 12);
    expect(row.textContent).toContain("bodyLoading");
    act(() => row.querySelector<HTMLButtonElement>(".task-line button[aria-haspopup=menu]")!.click());
    act(() => row.querySelector<HTMLButtonElement>('[data-action-id="edit"]')!.click());
    expect(row.querySelector(".task-editor")).toBeNull();
    await act(async () => root!.render(<OpenTask card={{ ...card, body: "Full text", body_left_out: false }} />));
    expect(row.querySelector<HTMLTextAreaElement>(".task-editor textarea")!.value).toBe("Full text");
    act(() => row.querySelector<HTMLButtonElement>(".task-editor-foot button")!.click());
    expect(row.querySelector(".task-summary")?.textContent).toContain("Full text");
  });

  it("folds on Escape and on a second click, and keeps the focus on its row", () => {
    const el = render(<OpenTask card={CARDS[0]} />);
    const button = el.querySelector<HTMLButtonElement>(".task-body")!;
    expect(button.getAttribute("aria-expanded")).toBe("true");
    act(() => button.click());
    expect(toggleCardSpy).toHaveBeenCalledExactlyOnceWith(10);
    // from anywhere in what is unfolded
    const inside = el.querySelector<HTMLButtonElement>(".task-view .quiet-line")!;
    inside.focus();
    act(() => void inside.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(toggleCardSpy).toHaveBeenCalledTimes(2);
    expect(document.activeElement).toBe(button);
  });

  it("lists subtasks, edits title/body, and hands over", async () => {
    render(<OpenTask card={CARDS[0]} />);
    const dialog = document.querySelector<HTMLElement>(".task-card.is-open")!;

    // The subtasks are the board's rows; the finished ones are behind one line
    const rows = () => [...dialog.querySelectorAll(".subtask-sec .task-card")].map((n) => n.getAttribute("data-task"));
    expect(rows()).toEqual(["11"]);
    await act(async () => dialog.querySelector<HTMLButtonElement>(".subtask-sec .quiet-line")!.click());
    expect(rows()).toEqual(["11", "12"]);

    // Behind the row's "…": Edit and the Hand over submenu
    const toolsHost = dialog.querySelector<HTMLElement>(".task-line")!;
    const moreBtn = toolsHost.querySelector<HTMLButtonElement>("button[aria-haspopup=menu]")!;
    act(() => moreBtn.click());
    const handOverItem = toolsHost.querySelector<HTMLButtonElement>('[data-action-id="handover"]')!;
    act(() => handOverItem.click());
    const miraItem = toolsHost.querySelector<HTMLButtonElement>('[data-action-id="assign-mira"]')!;
    await act(async () => miraItem.click());
    expect(updateCardSpy).toHaveBeenCalledWith(1, 10, { assignee: "mira" });

    // The row is drawn again with updated title/body (e.g. F2 rename or agent edit) before opening Edit
    const updatedCard: Card = { ...CARDS[0], title: "Fresh title", body: "Fresh body" };
    act(() => root!.render(<OpenTask card={updatedCard} />));

    // Open Edit task from Actions menu: verify fresh values and changed-only PATCH
    updateCardSpy.mockClear();
    act(() => moreBtn.click());
    const editItem = toolsHost.querySelector<HTMLButtonElement>('[data-action-id="edit"]')!;
    act(() => editItem.click());

    const titleField = dialog.querySelector<HTMLInputElement>(".task-editor input.input")!;
    const bodyField = dialog.querySelector<HTMLTextAreaElement>(".task-editor textarea.input")!;
    expect(titleField.value).toBe("Fresh title");
    expect(bodyField.value).toBe("Fresh body");

    // Edit only the title while body changes externally: PATCH must send ONLY { title }
    const setInput = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      setInput.call(titleField, "Updated title");
      titleField.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const saveBtn = dialog.querySelector<HTMLButtonElement>(".task-editor button[type=submit]")!;
    await act(async () => saveBtn.click());
    expect(updateCardSpy).toHaveBeenCalledWith(1, 10, { title: "Updated title" });
  });

  it("keeps what is written in a task for the next time, until it is saved or cancelled", async () => {
    const open = (card: Card) => {
      if (root) act(() => root!.unmount());
      render(<OpenTask card={card} />);
      return document.querySelector<HTMLElement>(".task-card.is-open")!;
    };
    const editor = (page: HTMLElement) => page.querySelector<HTMLTextAreaElement>(".task-editor textarea");
    const type = (page: HTMLElement, text: string) => {
      act(() => page.querySelector<HTMLButtonElement>(".task-line button[aria-haspopup=menu]")!.click());
      act(() => page.querySelector<HTMLButtonElement>('[data-action-id="edit"]')!.click());
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(editor(page), text);
        editor(page)!.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };
    type(open(CARDS[0]), "Half a thought");

    // another task has its own text; folding it keeps the text
    expect(editor(open(CARDS[1]))).toBeNull();
    let page = open(CARDS[0]);
    expect(editor(page)!.value).toBe("Half a thought");
    expect(page.querySelector(".edit-overtaken")).toBeNull();
    act(() => page.querySelector<HTMLButtonElement>(".task-body")!.click());
    expect(toggleCardSpy).toHaveBeenCalledWith(10);

    // changed by somebody else meanwhile: it says so
    page = open({ ...CARDS[0], body: "Theirs" });
    expect(editor(page)!.value).toBe("Half a thought");
    expect(page.querySelector(".edit-overtaken")).toBeTruthy();

    updateCardSpy.mockRejectedValueOnce(new Error("offline"));
    await act(async () => page.querySelector<HTMLButtonElement>(".task-editor button[type=submit]")!.click());
    expect(editor(open(CARDS[0]))!.value).toBe("Half a thought");

    const cancelPage = open(CARDS[0]);
    act(() => cancelPage.querySelector<HTMLButtonElement>(".task-editor-foot button")!.click());
    expect(editor(open(CARDS[0]))).toBeNull();

    const savePage = open(CARDS[0]);
    type(savePage, "Whole");
    await act(async () => savePage.querySelector<HTMLButtonElement>(".task-editor button[type=submit]")!.click());
    expect(updateCardSpy).toHaveBeenLastCalledWith(1, 10, { body: "Whole" });
    expect(editor(open(CARDS[0]))).toBeNull();
  });

  it("shows a plain timer as Back in 2 h in Tasks, and only a condition wake-up as Waits for a condition", async () => {
    await initI18n("en");
    const mira = MEMBERS.find((m) => m.name === "mira")!;
    const prev = mira.waiting;
    onTestFinished(() => {
      mira.waiting = prev;
    });
    const until = new Date(Date.now() + 2 * 3600_000 + 60_000).toISOString();
    mira.waiting = {
      kind: "wakeup",
      what: "check build",
      since: new Date().toISOString(),
      until,
      wakeup: 1,
      card: null,
      pid: null,
    };
    const timerRow = render(<AliveRow card={CARDS[3]} members={MEMBERS} forms={{}} soles={new Set([9])} />);
    expect(timerRow.querySelector(".task-now")?.textContent).toContain("Back in 2 h");
    act(() => root!.unmount());

    mira.waiting = { ...mira.waiting, until: null };
    const condRow = render(<AliveRow card={CARDS[3]} members={MEMBERS} forms={{}} soles={new Set([9])} />);
    expect(condRow.querySelector(".task-now")?.textContent).toContain("Waits for a condition");
  });

  it("leads from a failed task in the list to its failure in the chat, and says Trying again while retrying", () => {
    STORE_STATE.taskDetail = null;
    const row = (failed: boolean) =>
      render(
        <AliveRow
          card={CARDS[3]}
          why={failed ? "429 quota exceeded" : undefined}
          failed={failed}
          members={MEMBERS}
          forms={{}}
          soles={new Set([9])}
        />,
      );
    const link = row(true).querySelector<HTMLButtonElement>(".task-under .chat-link.bad")!;
    expect(link.textContent).toBe("429 quota exceeded");
    act(() => link.click());
    expect(goToFailureSpy).toHaveBeenCalledWith(1, "mira");
    // the way there neither tries again nor unfolds the row
    expect(memberActionSpy).not.toHaveBeenCalled();
    expect(toggleCardSpy).not.toHaveBeenCalled();

    STORE_STATE.retrying = { "1:mira": { cardId: CARDS[3].id, accepted: true, token: 1 } };
    act(() => root!.unmount());
    const retryingRow = row(true);
    expect(retryingRow.querySelector(".chat-link")).toBeNull();
    expect(retryingRow.querySelector(".task-retrying")?.textContent).toBe("chat:notice.retrying");

    STORE_STATE.retrying = {};
    act(() => root!.unmount());
    expect(row(false).querySelector(".chat-link")).toBeNull();
  });

  it("says who has a blocked task and its thread in full in the Main thread, under the reason", () => {
    STORE_STATE.taskDetail = null;
    const lines = (why: string) => {
      const row = render(
        <AliveRow card={CARDS[3]} why={why} where="Checkout" members={MEMBERS} forms={{}} soles={new Set()} />,
      );
      return [...row.querySelectorAll(".task-copy > small")].map((n) => n.textContent);
    };
    expect(lines("No colours yet")).toEqual(["No colours yet", "Mira · Checkout"]);
    act(() => root!.unmount());
    expect(lines("")).toEqual(["Mira · Checkout"]);
  });

  it("keeps context menu open across rerenders, does not steal focus on blur, and acts on right-clicked subtask", async () => {
    STORE_STATE.taskDetail = null;
    const externalInput = document.createElement("input");
    document.body.append(externalInput);

    const el = render(
      <AliveRow
        card={CARDS[0]}
        kids={[CARDS[1]]}
        members={MEMBERS}
        forms={{ lead: "knot", iris: "band", mira: "petals" }}
        soles={new Set([10])}
      />,
    );

    // Right-click parent row, then force a rerender: menu stays open
    const article = el.querySelector<HTMLElement>(".task-card")!;
    act(() => {
      article.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 60 }),
      );
    });
    expect(el.querySelector("[role=menu]")).toBeTruthy();

    act(() =>
      root!.render(
        <AliveRow
          card={{ ...CARDS[0] }}
          kids={[CARDS[1]]}
          members={MEMBERS}
          forms={{ lead: "knot", iris: "band", mira: "petals" }}
          soles={new Set([10])}
        />,
      ),
    );
    expect(el.querySelector("[role=menu]")).toBeTruthy();

    // Moving focus outside the menu closes it without bouncing focus back to the task row
    act(() => {
      externalInput.focus();
      el.querySelector<HTMLElement>("[role=menu]")!.dispatchEvent(
        new FocusEvent("focusout", { bubbles: true, relatedTarget: externalInput }),
      );
    });
    expect(el.querySelector("[role=menu]")).toBeNull();
    expect(document.activeElement).toBe(externalInput);
    externalInput.remove();

    // Right-clicking a subtask row opens a menu that acts on the subtask (id 11), not the parent (id 10)
    const subRow = el.querySelector<HTMLElement>('.task-card.child[data-task="11"]')!;
    act(() => {
      subRow.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 50, clientY: 90 }),
      );
    });
    const completeItem = el.querySelector<HTMLButtonElement>('[data-action-id="toggle-status"]')!;
    expect(completeItem).toBeTruthy();
    await act(async () => completeItem.click());
    expect(updateCardSpy).toHaveBeenCalledWith(1, 11, { status: "done" });
  });

  it("shows a dropped task with its reason, without the tick, and leaves it out of the finished count", () => {
    const gone = { ...CARDS[2], id: 13, title: "Dropped subtask", dropped: "Nobody needs it" } as Card;
    const parent = { ...CARDS[0], children: [11, 12, 13] };
    const all = [parent, CARDS[1], CARDS[2], gone];
    STORE_STATE.taskDetail = null;
    const row = (card: Card) =>
      render(<TaskRow card={card} cards={all} members={MEMBERS} forms={{}} busy={new Set()} />);
    expect(row(parent).querySelector(".task-count")?.textContent).toBe("1/2");
    const el = row(gone);
    expect(el.querySelector('[data-icon="done"]')).toBeNull();
    expect(el.textContent).toContain("Nobody needs it");
    // (an older daemon says nothing about it: finished as before)
    expect(row(CARDS[2]).querySelector('[data-icon="done"]')).toBeTruthy();
    expect(stageCards([gone, CARDS[2]], "done").map((c) => c.id)).toEqual([12]);
    expect(stageCards([gone, CARDS[2]], "dropped").map((c) => c.id)).toEqual([13]);

    render(<OpenTask card={gone} />);
    const page = document.querySelector<HTMLElement>(".task-card.is-open")!;
    expect(page.querySelector(".state-word")?.textContent).toBe("common:stage.dropped");
    expect(page.querySelector(".task-why")?.textContent).toBe("Nobody needs it");
  });

  it("names the first task a subtask waits for and counts the others", () => {
    const card = { ...CARDS[1], waiting_on: [12, 99] } as Card;
    const el = render(<TaskRow card={card} cards={CARDS} members={MEMBERS} forms={{}} busy={new Set()} />);
    expect(el.querySelector(".task-waits-on .clip")?.textContent).toBe(`waitsOn ${CARDS[2].title}`);
    expect(el.querySelector(".task-more-waits")?.textContent).toBe("+1");
  });

  it("explains why a task stands still (boss ask, open problem, failed turn, named prerequisites) and puts the description before the subtasks", async () => {
    const askMsg = {
      id: 501,
      group_id: 1,
      sender: "iris",
      text: "Should checkout accept gift cards?",
      kind: "ask",
      created_at: "2026-12-15T10:10:00Z",
      ask: {
        prompt: "Should checkout accept gift cards?",
        options: [
          { id: "A", label: "Yes, accept them" },
          { id: "B", label: "No, cards only" },
        ],
        recommended: "A",
      },
    } as unknown as Message;
    STORE_STATE.asks = { 1: [askMsg] };

    const needsCard: Card = {
      ...CARDS[0],
      flags: ["needs"],
      asks: 501,
      open: { kind: "problem", by: "iris", at: "2026-12-15T10:12:00Z", message: 502, text: "Gateway timed out" },
    };
    render(<OpenTask card={needsCard} />);
    let page = document.querySelector<HTMLElement>(".task-card.is-open")!;
    // the question is answered in the chat, beside the list: the row leads to it, and says so once
    expect(page.querySelector(".state-word")).toBeNull();
    expect(page.querySelector(".decision, textarea")).toBeNull();
    expect([...page.querySelectorAll(".chat-link.warn")].map((n) => n.textContent)).toEqual(["seeQuestion"]);
    // Blocked / problem asks nothing of the boss: one quiet line, no tinted box or icon
    const quiet = page.querySelector<HTMLElement>(".task-hold-quiet")!;
    expect(quiet).toBeTruthy();
    expect(quiet.textContent).toContain("Gateway timed out");
    expect(quiet.querySelector("svg")).toBeNull();
    expect(quiet.querySelector("button")?.textContent).toBe("openInChat");
    // The description shows only its start: the subtasks come after it
    const summary = page.querySelector(".task-summary")!;
    const subtasksSec = page.querySelector(".subtask-sec")!;
    expect(summary.compareDocumentPosition(subtasksSec) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // The face of who has it opens the member window
    act(() => page.querySelector<HTMLButtonElement>(".task-face")!.click());
    expect(openMemberSpy).toHaveBeenCalledWith("iris", 1);

    // A failed turn shows its error as the way to it in the chat, on the task it was at, and names unmet prerequisites once (not duplicated in CardLinks)
    STORE_STATE.asks = { 1: [] };
    STORE_STATE.messages = {
      1: [
        {
          id: 601,
          group_id: 1,
          sender: "system",
          text: "",
          kind: "system",
          created_at: "2026-12-15T10:20:00Z",
          meta: {
            code: "turn_failed",
            params: { member: "mira", error: "429 quota exceeded", run: 77, card: { id: 11 } },
          },
        } as unknown as Message,
      ],
    };
    if (root) act(() => root!.unmount());
    const { status, activity } = MEMBERS[2];
    onTestFinished(() => void Object.assign(MEMBERS[2], { status, activity }));
    Object.assign(MEMBERS[2], { status: "error", activity: "429 quota exceeded" });
    onTestFinished(() => void Object.assign(CARDS[1], { flags: ["blocked"] }));
    Object.assign(CARDS[1], { flags: [] });
    render(<OpenTask card={CARDS[1]} />);
    page = document.querySelector<HTMLElement>(".task-card.is-open")!;
    expect(page.querySelector(".state-word")).toBeNull();
    const failure = page.querySelector<HTMLButtonElement>(".chat-link.bad")!;
    expect(failure.textContent).toContain("429 quota exceeded");
    expect(page.querySelector(".waiting-chip")?.textContent).toContain("Earlier prerequisite");
    // Parent and unmet waiting_on are not repeated in CardLinks
    expect(page.querySelector(".task-links")).toBeNull();
    expect(page.textContent.split("Earlier prerequisite")).toHaveLength(2);
    act(() => failure.click());
    expect(goToFailureSpy).toHaveBeenCalledWith(1, "mira");
    // The record of the failed run and its error are behind the row's "…"
    act(() => page.querySelector<HTMLButtonElement>(".task-line button[aria-haspopup=menu]")!.click());
    expect(page.querySelector('[data-action-id="copy-error"]')).toBeTruthy();
    act(() => page.querySelector<HTMLButtonElement>('[data-action-id="log"]')!.click());
    expect(showMemberLogSpy).toHaveBeenCalledWith("mira", 77, 1);
    // while retrying, it says Trying again, with no red link
    STORE_STATE.retrying = { "1:mira": { cardId: CARDS[1].id, accepted: true, token: 1 } };
    act(() => root!.unmount());
    render(<OpenTask card={CARDS[1]} />);
    page = document.querySelector<HTMLElement>(".task-card.is-open")!;
    expect(page.querySelector(".state-word")?.textContent).toBe("chat:notice.retrying");
    expect(page.querySelector(".chat-link")).toBeNull();
    STORE_STATE.retrying = {};
    // the member's other task did not fail
    act(() => root!.unmount());
    render(<OpenTask card={CARDS[3]} />);
    page = document.querySelector<HTMLElement>(".task-card.is-open")!;
    expect(page.querySelector(".state-word")?.textContent).toBe("common:stage.doing");
    expect(page.querySelector(".chat-link")).toBeNull();

    // toneOf agrees with the row for open problems and questions
    expect(toneOf({ ...CARDS[0], open: { kind: "problem", by: "iris", at: "", message: 1, text: "x" } })).toBe("bad");
    expect(toneOf({ ...CARDS[0], open: { kind: "question", by: "iris", at: "", message: 2, text: "x" } })).toBe("warn");
  });

  it("says in an unfolded task what its member does at it now, and nothing while they are elsewhere", () => {
    const iris = MEMBERS[1];
    const card: Card = { ...CARDS[0], id: 20, children: [] };
    const other: Card = { ...card, id: 21 };
    onTestFinished(() => {
      delete iris.action;
      CARDS.splice(4);
    });
    iris.action = { kind: "edit", target: "src/paypal.ts" };
    CARDS.push(card);
    const words = () => {
      const page = document.querySelector<HTMLElement>(".task-card.is-open")!;
      return [page.querySelector(".state-word")?.textContent, page.querySelector(".task-step")?.textContent];
    };
    render(<OpenTask card={card} />);
    expect(words()).toEqual(["app:flatPlan.status.run", "run.now.edit paypal.ts"]);

    // what holds it up comes first
    act(() => root!.unmount());
    render(<OpenTask card={{ ...card, flags: ["blocked"] }} />);
    expect(words()).toEqual(["common:flag.blocked", undefined]);

    // with two tasks in progress nobody can say which one it is
    act(() => root!.unmount());
    CARDS.push(other);
    render(<OpenTask card={{ ...card }} />);
    expect(words()).toEqual(["common:stage.doing", undefined]);
  });

  it("shows what was handed in once, under Result, and what else is open beside it", () => {
    const at = "2026-12-15T10:12:00Z";
    const result = { text: "The page takes gift cards", message: 700, by: "iris", at };
    const handed: Card = {
      ...CARDS[0],
      result,
      open: { kind: "finished", by: "iris", at, message: 700, text: result.text },
    };
    const el = () => document.querySelector<HTMLElement>(".task-card.is-open")!;
    render(<OpenTask card={handed} />);
    expect(el().textContent.split(result.text)).toHaveLength(2);
    expect(el().querySelector(".task-facts")?.textContent).toContain(result.text);
    expect(el().querySelector(".task-hold-quiet")).toBeNull();

    // an older daemon gives no result, and a problem is another message: both stay above as quiet lines
    for (const card of [
      { ...handed, result: undefined },
      { ...handed, open: { kind: "problem", by: "iris", at, message: 701, text: "Gateway timed out" } } as Card,
    ]) {
      act(() => root!.unmount());
      render(<OpenTask card={card} />);
      expect(el().querySelector(".task-hold-quiet")?.textContent).toContain(card.open!.text);
    }
  });

  it("shows a retryable PaneState when a left-out body fails to load, and submits NewTaskDialog on Enter", async () => {
    loadCardBodySpy.mockRejectedValueOnce(new Error("network down")).mockResolvedValueOnce(undefined);
    const card = { ...CARDS[2], body_left_out: true };
    render(<OpenTask card={card} />);
    await act(async () => {});
    const page = document.querySelector<HTMLElement>(".task-card.is-open")!;
    const retryBtn = page.querySelector<HTMLButtonElement>('[data-state="failed"] button')!;
    expect(retryBtn).toBeTruthy();
    await act(async () => retryBtn.click());
    expect(loadCardBodySpy).toHaveBeenCalledTimes(2);

    if (root) act(() => root!.unmount());
    const onClose = vi.fn();
    const el = render(<NewTaskDialog groupId={1} onClose={onClose} />);
    const titleInput = el.querySelector<HTMLInputElement>("input.input")!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    // Without a title: the error stays, and the main button is off, until a letter is there
    const main = el.querySelector<HTMLButtonElement>("[data-submit]")!;
    act(() => main.click());
    expect(titleInput.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(titleInput);
    expect(main.disabled).toBe(true);
    const type = (text: string) =>
      act(() => {
        setValue.call(titleInput, text);
        titleInput.dispatchEvent(new Event("input", { bubbles: true }));
      });
    type(" ");
    expect(main.disabled).toBe(true);
    type("E");
    expect(main.disabled).toBe(false);
    expect(titleInput.getAttribute("aria-invalid")).toBeNull();
    act(() => {
      setValue.call(titleInput, "Enter submits");
      titleInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      titleInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(createCardSpy).toHaveBeenCalledWith(1, expect.objectContaining({ title: "Enter submits" }));
    expect(onClose).toHaveBeenCalled();
  });

  it("keeps the list where it is when resizing a long description, and marks named waits for truncation", () => {
    const longCard: Card = {
      ...CARDS[0],
      body: Array.from({ length: 60 }, (_, i) => `Line ${i + 1} of a long description`).join("\n"),
    };
    render(
      <div className="ptab-body" style={{ overflowY: "auto" }}>
        <OpenTask card={longCard} />
      </div>,
    );
    const page = document.querySelector<HTMLElement>(".task-card.is-open")!;

    // Open in-place editor
    const toolsHost = page.querySelector<HTMLElement>(".task-line")!;
    act(() => toolsHost.querySelector<HTMLButtonElement>("button[aria-haspopup=menu]")!.click());
    act(() => toolsHost.querySelector<HTMLButtonElement>('[data-action-id="edit"]')!.click());

    const scroller = document.querySelector<HTMLElement>(".ptab-body")!;
    const textarea = page.querySelector<HTMLTextAreaElement>("textarea.task-edit-body")!;
    scroller.scrollTop = 640;

    // Simulate browser clamping scroller.scrollTop whenever textarea height briefly resets to "auto"
    Object.defineProperty(textarea, "scrollHeight", {
      configurable: true,
      get() {
        if (textarea.style.height === "auto") scroller.scrollTop = 120;
        return 1200;
      },
    });

    const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    act(() => {
      setValue.call(textarea, `${longCard.body}\nLine 61`);
      textarea.setSelectionRange(20, 20);
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(scroller.scrollTop).toBe(640);
    // Cancel so the kept draft for card #1 does not leak into later tests
    act(() => page.querySelector<HTMLButtonElement>(".task-editor-foot button.ghost")!.click());
  });

  it("shows outcome, checkpoints, and result in the right order, deduplicates matching body lines, and keeps full text in the editor", async () => {
    // Old cards without facts render no task-facts container
    render(<OpenTask card={CARDS[0]} />);
    let page = document.querySelector<HTMLElement>(".task-card.is-open")!;
    expect(page.querySelector(".task-facts")).toBeNull();

    // stripShownFacts edge cases: **Outcome:**, case-insensitive, second Outcome: kept, fenced code kept, mismatched kept
    const rawBody = [
      "**Outcome:** Fast search",
      "Outcome: Second line stays",
      "- [x] Done step",
      "* [X] Uppercase X step",
      "+ [ ] Open step",
      "- [ ] Different wording stays",
      "```md",
      "Outcome: Fast search",
      "- [x] Done step",
      "```",
      "Extra context",
    ].join("\n");
    const stripped = stripShownFacts(rawBody, {
      outcome: "Fast search",
      checkpoints: [
        { text: "Done step", done: true, at: "2026-12-15T10:15:00Z" },
        { text: "Uppercase X step", done: true, at: null },
        { text: "Open step", done: false, at: null },
      ],
    });
    expect(stripped).toContain("Outcome: Second line stays");
    expect(stripped).toContain("- [ ] Different wording stays");
    expect(stripped).toContain("```md\nOutcome: Fast search\n- [x] Done step\n```");
    expect(stripped).toContain("Extra context");
    expect(stripped).not.toContain("**Outcome:** Fast search");
    expect(stripped).not.toContain("* [X] Uppercase X step");
    expect(stripped).not.toContain("+ [ ] Open step");

    // Running card with 0/3 checkpoints and a ~333-char outcome: full outcome shown, neutral 0/3 count (no %, no warning)
    const longOutcome =
      "Customers on mobile and desktop get ranked search results in under 80 ms across 50,000 catalog items while typing, older in-flight queries cancel cleanly so results never jump backwards, keyboard arrow selection stays intact after every keystroke, and the empty-query state returns to recent items with no extra round trip to the server.";
    const runningWithFacts: Card = {
      ...CARDS[0],
      body: `Outcome: ${longOutcome}\n- [ ] Step one\n- [ ] Step two\n- [ ] Step three`,
      outcome: longOutcome,
      checkpoints: [
        { text: "Step one", done: false, at: null },
        { text: "Step two", done: false, at: null },
        { text: "Step three", done: false, at: null },
      ],
    };
    if (root) act(() => root!.unmount());
    render(<OpenTask card={runningWithFacts} />);
    page = document.querySelector<HTMLElement>(".task-card.is-open")!;
    expect(page.querySelector(".task-outcome-text")?.textContent).toBe(longOutcome);
    const factsEl = page.querySelector<HTMLElement>(".task-facts")!;
    expect(factsEl.querySelector(".board-count")?.textContent).toBe("0/3");
    expect(factsEl.textContent).not.toContain("%");
    expect(factsEl.querySelector(".warn, .bad")).toBeNull();

    // Finished card: Result comes before Outcome and Checkpoints; empty-after-strip hides noBody; editor keeps raw body
    const fullCardBody = "Outcome: Fast search\n- [x] Done step\n- [x] Null time step";
    const doneWithFacts: Card = {
      ...CARDS[2],
      body: fullCardBody,
      outcome: "Fast search",
      checkpoints: [
        { text: "Done step", done: true, at: "2026-12-15T10:15:00Z" },
        { text: "Null time step", done: true, at: null },
      ],
      result: { text: "Merged and verified at 34 ms.", message: 901, by: "iris", at: "2026-12-15T10:30:00Z" },
    };
    if (root) act(() => root!.unmount());
    render(<OpenTask card={doneWithFacts} />);
    page = document.querySelector<HTMLElement>(".task-card.is-open")!;

    const resultEl = page.querySelector<HTMLElement>(".task-fact-result")!;
    const blocks = [...page.querySelectorAll<HTMLElement>(".task-fact-block")];
    expect(resultEl).toBeTruthy();
    expect(blocks).toHaveLength(2);
    expect(resultEl.compareDocumentPosition(blocks[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(page.querySelectorAll(".task-checkpoint")).toHaveLength(2);
    expect(page.querySelectorAll(".task-check-at")).toHaveLength(1);
    expect(page.querySelector(".task-summary")).toBeNull();

    // View in chat leaves it unfolded beside the chat
    act(() => resultEl.querySelector<HTMLButtonElement>("button")!.click());
    expect(toggleCardSpy).not.toHaveBeenCalled();

    // Opening editor still shows the complete raw body
    const moreBtn = page.querySelector<HTMLButtonElement>(".task-line button[aria-haspopup=menu]")!;
    act(() => moreBtn.click());
    act(() => page.querySelector<HTMLButtonElement>('[data-action-id="edit"]')!.click());
    expect(page.querySelector<HTMLTextAreaElement>(".task-editor textarea")!.value).toBe(fullCardBody);
  });

  it("switches to the task's thread when jumping to messages or citing from Headquarters", async () => {
    const threadCard: Card = {
      ...CARDS[0],
      id: 42,
      group_id: 2,
      flags: ["needs"],
      asks: 801,
      open: { kind: "problem", by: "iris", at: "2026-12-15T10:12:00Z", message: 802, text: "Stuck" },
      result: { text: "Handed in", message: 803, by: "iris", at: "2026-12-15T10:15:00Z" },
    };
    const askMsg = {
      id: 801,
      group_id: 2,
      sender: "iris",
      text: "Approve?",
      kind: "ask",
      created_at: "2026-12-15T10:10:00Z",
    } as unknown as Message;
    const relatedMsg = {
      id: 804,
      group_id: 2,
      sender: "mira",
      text: "Working on #card-42",
      kind: "chat",
      created_at: "2026-12-15T10:14:00Z",
    } as unknown as Message;
    STORE_STATE.active = 1;
    STORE_STATE.taskDetail = 42;
    STORE_STATE.asks = { 2: [askMsg] };
    STORE_STATE.messages = { 2: [relatedMsg] };

    const chat2 = document.createElement("div");
    chat2.dataset.chatGroup = "2";
    const row801 = document.createElement("article");
    row801.id = "g2-m801";
    row801.tabIndex = -1;
    row801.scrollIntoView = vi.fn();
    const row802 = document.createElement("article");
    row802.id = "g2-m802";
    row802.tabIndex = -1;
    row802.scrollIntoView = vi.fn();
    const row804 = document.createElement("article");
    row804.id = "g2-m804";
    row804.tabIndex = -1;
    row804.scrollIntoView = vi.fn();
    const composer2 = document.createElement("div");
    composer2.className = "composer";
    const textarea2 = document.createElement("textarea");
    composer2.append(textarea2);
    chat2.append(row801, row802, row804, composer2);
    document.body.append(chat2);

    try {
      render(<OpenTask card={threadCard} />);
      const page = document.querySelector<HTMLElement>(".task-card.is-open")!;

      // its question stands in the chat of its thread (2)
      await act(async () => {
        page.querySelector<HTMLButtonElement>(".chat-link.warn")!.click();
        await new Promise<void>((r) => {
          setTimeout(r, 20);
        });
      });
      expect(openGroupSpy).toHaveBeenCalledWith(2);
      expect(row801.scrollIntoView).toHaveBeenCalled();
      expect(document.activeElement).toBe(row801);
      STORE_STATE.active = 1;
      STORE_STATE.taskDetail = 42;
      openGroupSpy.mockClear();

      // View in chat jump switches from Headquarters (1) to thread (2) and focuses g2-m802
      await act(async () => {
        page.querySelector<HTMLButtonElement>(".task-hold-quiet button")!.click();
        await new Promise<void>((r) => {
          setTimeout(r, 20);
        });
      });
      expect(openGroupSpy).toHaveBeenCalledWith(2);
      expect(row802.scrollIntoView).toHaveBeenCalled();
      expect(document.activeElement).toBe(row802);

      // Related message jump also switches from Headquarters (1) to thread (2)
      STORE_STATE.active = 1;
      STORE_STATE.taskDetail = 42;
      openGroupSpy.mockClear();
      await act(async () => {
        page.querySelector<HTMLButtonElement>(".task-msg")!.click();
        await new Promise<void>((r) => {
          setTimeout(r, 20);
        });
      });
      expect(openGroupSpy).toHaveBeenCalledWith(2);
      expect(row804.scrollIntoView).toHaveBeenCalled();
      expect(document.activeElement).toBe(row804);

      // Cite in chat drafts into thread 2, switches to thread 2, and focuses its composer
      STORE_STATE.active = 1;
      STORE_STATE.taskDetail = 42;
      openGroupSpy.mockClear();
      draftSpy.mockClear();
      const moreBtn = page.querySelector<HTMLButtonElement>(".task-line button[aria-haspopup=menu]")!;
      act(() => moreBtn.click());
      await act(async () => {
        page.querySelector<HTMLButtonElement>('[data-action-id="cite"]')!.click();
        await new Promise<void>((r) => {
          setTimeout(r, 20);
        });
      });
      expect(draftSpy).toHaveBeenCalledWith(2, expect.any(Function));
      expect(openGroupSpy).toHaveBeenCalledWith(2);
      expect(document.activeElement).toBe(textarea2);

      // Cite in chat from TaskRow context menu also switches from Headquarters (1) to thread (2)
      if (root) act(() => root!.unmount());
      STORE_STATE.active = 1;
      openGroupSpy.mockClear();
      draftSpy.mockClear();
      textarea2.blur();
      const el = render(
        <TaskRow card={threadCard} cards={[threadCard]} members={MEMBERS} forms={{}} busy={new Set()} />,
      );
      act(() => {
        el.querySelector<HTMLElement>(".task-card")!.dispatchEvent(
          new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }),
        );
      });
      await act(async () => {
        el.querySelector<HTMLButtonElement>('[data-action-id="cite"]')!.click();
        await new Promise<void>((r) => {
          setTimeout(r, 20);
        });
      });
      expect(draftSpy).toHaveBeenCalledWith(2, expect.any(Function));
      expect(openGroupSpy).toHaveBeenCalledWith(2);
      expect(document.activeElement).toBe(textarea2);
    } finally {
      chat2.remove();
    }
  });

  it("opens a moved task's question and result in the chat they were said in, else in the task's own", async () => {
    const at = "2026-12-15T10:12:00Z";
    const moved: Card = {
      ...CARDS[0],
      id: 42,
      group_id: 2,
      open: { kind: "question", by: "iris", at, message: 802, text: "Which colour?", group_id: 3 },
      result: { text: "Handed in", message: 803, by: "iris", at, group_id: 3 },
    };
    // an older daemon does not say the chat
    const older: Card = {
      ...moved,
      open: { ...moved.open!, group_id: undefined },
      result: { ...moved.result!, group_id: undefined },
    };
    STORE_STATE.messages = {};
    STORE_STATE.asks = {};
    for (const [card, chat] of [
      [moved, 3],
      [older, 2],
    ] as const) {
      for (const link of [".task-hold-link", ".task-fact-result button"]) {
        STORE_STATE.active = 1;
        openGroupSpy.mockClear();
        loadThroughSpy.mockClear();
        render(<OpenTask card={card} />);
        const page = document.querySelector<HTMLElement>(".task-card.is-open")!;
        await act(async () => {
          page.querySelector<HTMLButtonElement>(link)!.click();
          await new Promise<void>((r) => {
            setTimeout(r, 20);
          });
        });
        expect(openGroupSpy).toHaveBeenCalledWith(chat);
        expect(loadThroughSpy.mock.lastCall?.slice(0, 2)).toEqual([chat, link.includes("hold") ? 802 : 803]);
        act(() => root!.unmount());
        root = null;
        host!.remove();
      }
    }
  });

  it("validates empty titles, restores focus, and handles Escape and Ctrl+Enter in the task editor", async () => {
    render(<OpenTask card={CARDS[0]} />);
    const page = document.querySelector<HTMLElement>(".task-card.is-open")!;
    const openEdit = () => {
      act(() => page.querySelector<HTMLButtonElement>(".task-line button[aria-haspopup=menu]")!.click());
      act(() => page.querySelector<HTMLButtonElement>('[data-action-id="edit"]')!.click());
    };
    const setInput = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;

    // Unchanged editor: Escape closes the editor without propagating
    openEdit();
    const form1 = page.querySelector<HTMLFormElement>(".task-editor")!;
    act(() => {
      form1.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(page.querySelector(".task-editor")).toBeNull();
    expect(toggleCardSpy).not.toHaveBeenCalled();

    // Empty title shows alert, keeps Save disabled, and focuses the title input
    openEdit();
    const titleField = page.querySelector<HTMLInputElement>("input.task-edit-title")!;
    const saveBtn = page.querySelector<HTMLButtonElement>(".task-editor button[type=submit]")!;
    act(() => {
      setInput.call(titleField, "   ");
      titleField.dispatchEvent(new Event("input", { bubbles: true }));
    });
    // Dirty editor ignores Escape so typed text is not discarded
    const form2 = page.querySelector<HTMLFormElement>(".task-editor")!;
    act(() => {
      form2.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(page.querySelector(".task-editor")).toBeTruthy();

    await act(async () => saveBtn.click());
    expect(updateCardSpy).not.toHaveBeenCalled();
    expect(page.querySelector(".task-editor [role=alert]")?.textContent).toBe("titleRequired");
    expect(titleField.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(titleField);
    expect(saveBtn.disabled).toBe(true);

    // Typing a real title clears the error and Ctrl+Enter saves
    act(() => {
      setInput.call(titleField, "Saved via shortcut");
      titleField.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(saveBtn.disabled).toBe(false);
    await act(async () => {
      form2.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true, cancelable: true }),
      );
    });
    expect(updateCardSpy).toHaveBeenCalledWith(1, 10, { title: "Saved via shortcut" });
    expect(page.querySelector(".task-editor")).toBeNull();
  });

  it("shows related messages outside code with an expand toggle and unfolds the usage record", async () => {
    const relatedMsgs = [1, 2, 3, 4].map(
      (n) =>
        ({
          id: 900 + n,
          group_id: 1,
          sender: "mira",
          text: `Update ${n} for #card-10`,
          kind: "chat",
          created_at: `2026-12-15T10:0${n}:00Z`,
        }) as unknown as Message,
    );
    const codeOnly = {
      id: 905,
      group_id: 1,
      sender: "mira",
      text: "Ignore `#card-10` inside code",
      kind: "chat",
      created_at: "2026-12-15T10:05:00Z",
    } as unknown as Message;
    messagesSpy.mockResolvedValueOnce([...relatedMsgs, codeOnly]);

    const cardWithUsage: Card = {
      ...CARDS[0],
      usage: { runs: 2, input: 1200, cache_read: 500, cache_write: 100, output: 400 },
    };
    render(<OpenTask card={cardWithUsage} />);
    await act(async () => {});
    const page = document.querySelector<HTMLElement>(".task-card.is-open")!;

    // Related shows newest 3 non-code mentions first, then all 4 on expand
    const msgTexts = () => [...page.querySelectorAll(".task-msg-text")].map((n) => n.textContent);
    expect(msgTexts()).toEqual(["Update 4 for #10", "Update 3 for #10", "Update 2 for #10"]);
    const moreBtn = page.querySelector<HTMLButtonElement>(".task-related-more")!;
    expect(moreBtn).toBeTruthy();
    act(() => moreBtn.click());
    expect(msgTexts()).toHaveLength(4);
    expect(page.textContent).not.toContain("Ignore `#card-10`");

    // Unfolding record reveals usage runs/tokens and timestamps
    const recordToggle = page.querySelector<HTMLButtonElement>(".task-history .quiet-line")!;
    act(() => recordToggle.click());
    expect(page.querySelector(".task-usage")?.textContent).toContain("2.2k");
    expect(page.querySelector(".task-facts-line")).toBeTruthy();
  });

  it("says an open report in one quiet line, without a state word already said, and with named focusable dates", async () => {
    const prevTitle = MEMBERS[2].title;
    MEMBERS[2].title = "App";
    try {
      const card: Card = {
        ...CARDS[0],
        assignee: "iris",
        flags: ["needs"],
        asks: 800,
        open: { kind: "sent_back", by: "mira", at: "2025-01-01T12:00:00Z", message: 801, text: "Check narrow width" },
      };
      STORE_STATE.asks = {
        1: [
          {
            id: 800,
            group_id: 1,
            sender: "iris",
            text: "Keep the old export?",
            kind: "ask",
            created_at: "2025-01-01T12:00:00Z",
          } as unknown as Message,
        ],
      };
      render(<OpenTask card={card} />);
      const page = document.querySelector<HTMLElement>(".task-card.is-open")!;
      // Quiet hold (sent_back, different sender): one quiet line with sender, named date, and View in chat link
      const quiet1 = page.querySelector<HTMLElement>(".task-hold-quiet")!;
      expect(quiet1).toBeTruthy();
      expect(quiet1.querySelector("svg")).toBeNull();
      expect(quiet1.textContent).toContain("Mira · App");
      expect(quiet1.textContent).toContain("open.sent_back: Check narrow width");
      expect(quiet1.querySelector("button")?.textContent).toBe("openInChat");
      const time1 = quiet1.querySelector<HTMLElement>("time.task-time")!;
      expect(time1.tabIndex).toBe(0);
      expect(time1.textContent).not.toContain("/");
      expect(time1.hasAttribute("data-tip")).toBe(true);
      expect(time1.getAttribute("aria-description")).toBeTruthy();

      // When the title line already says the state (Blocked), leave the word out of the quiet line
      act(() => root!.unmount());
      STORE_STATE.asks = { 1: [] };
      const blockedReason: Card = {
        ...CARDS[0],
        assignee: "iris",
        open: { kind: "problem", by: "mira", at: "2025-01-01T12:00:00Z", message: 803, text: "Need brand colours" },
      };
      render(<OpenTask card={blockedReason} />);
      const blockedQuiet = document.querySelector<HTMLElement>(".task-card.is-open .task-hold-quiet")!;
      expect(blockedQuiet.querySelector(".task-hold-text")?.textContent).toBe("Need brand colours");

      act(() => root!.unmount());
      const missingReason: Card = {
        ...CARDS[0],
        assignee: "iris",
        open: { kind: "problem", by: "mira", at: "2025-01-01T12:00:00Z", message: 802, text: "" },
      };
      render(<OpenTask card={missingReason} />);
      const fallbackHold = document.querySelector<HTMLElement>(".task-card.is-open .task-hold-quiet")!;
      expect(fallbackHold.querySelector(".task-hold-text")?.textContent).toBe("open.problem");
    } finally {
      Object.assign(MEMBERS[2], { title: prevTitle });
    }
  });

  it("orders NewTaskDialog fields and tab stops Title, Assign to, Parent task, Waits for, Description with 3 rows", () => {
    const el = render(<NewTaskDialog groupId={1} onClose={vi.fn()} />);
    const labels = [...el.querySelectorAll(".field > .lbl")].map((n) => n.textContent);
    expect(labels).toEqual(["titleLabel", "assigneeLabel", "parentLabel", "afterLabel", "bodyLabel"]);
    const controls = [...el.querySelectorAll<HTMLElement>(".field input, .field button, .field textarea")];
    expect(controls.map((c) => c.tagName)).toEqual(["INPUT", "BUTTON", "BUTTON", "BUTTON", "TEXTAREA"]);
    expect(controls[4].getAttribute("rows")).toBe("3");
  });

  it("leads from an unfolded task to its failed turn, quiet while it will be tried again and red after the last try", () => {
    const today = new Date();
    today.setHours(14, 35, 0, 0);
    const at = today.toISOString();
    const { status, activity, retry } = MEMBERS[2];
    onTestFinished(() => void Object.assign(MEMBERS[2], { status, activity, retry }));
    onTestFinished(() => void Object.assign(CARDS[1], { flags: ["blocked"] }));

    Object.assign(CARDS[1], { flags: [] });
    STORE_STATE.asks = { 1: [] };
    STORE_STATE.messages = {
      1: [
        {
          id: 605,
          group_id: 1,
          sender: "system",
          text: "",
          kind: "system",
          created_at: "2026-12-15T10:20:00Z",
          meta: {
            code: "turn_failed",
            params: { member: "mira", error: "API Error: 502 Bad Gateway", run: 88, card: { id: 11 } },
          },
        } as unknown as Message,
      ],
    };
    Object.assign(MEMBERS[2], {
      status: "error",
      activity: "API Error: 502 Bad Gateway",
      retry: { n: 2, of: 5, at },
    });

    render(<OpenTask card={CARDS[1]} />);
    let page = document.querySelector<HTMLElement>(".task-card.is-open")!;
    expect(page.querySelector(".state-word")?.className).not.toContain("bad");
    const again = page.querySelector<HTMLButtonElement>(".chat-link")!;
    expect(again.className).not.toContain("bad");
    expect(again.textContent).toBe("chat:notice.connectionLost");
    act(() => again.click());
    expect(goToFailureSpy).toHaveBeenCalledWith(1, "mira");

    // after the fifth failed try: the red link
    act(() => root!.unmount());
    STORE_STATE.messages = {
      1: [
        {
          id: 606,
          group_id: 1,
          sender: "system",
          text: "",
          kind: "system",
          created_at: "2026-12-15T10:30:00Z",
          meta: {
            code: "turn_failed",
            params: { member: "mira", error: "API Error: 502 Bad Gateway", run: 89, tries: 5, card: { id: 11 } },
          },
        } as unknown as Message,
      ],
    };
    Object.assign(MEMBERS[2], { status: "error", activity: "API Error: 502 Bad Gateway", retry: null });
    render(<OpenTask card={CARDS[1]} />);
    page = document.querySelector<HTMLElement>(".task-card.is-open")!;
    expect(page.querySelector(".chat-link.bad")?.textContent).toBe("chat:notice.connectionLost");
  });
});
