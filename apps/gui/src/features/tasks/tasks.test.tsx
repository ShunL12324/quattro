// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { initI18n } from "../../i18n";
import { type Card, type Member, type Message } from "../../lib/api";
import { stageCards } from "../../lib/cards";
import { AliveRow } from "./AliveRow";
import { stripShownFacts } from "./facts";
import { NewTaskDialog } from "./NewTaskDialog";
import { TaskRow } from "./TaskRow";
import { TaskShell } from "./TaskShell";
import { toneOf } from "./tone";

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
    InTask: createContext(null),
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
  STORE_STATE.taskDetail = card.id;
  return (
    <TaskShell card={card} members={MEMBERS} forms={{}} hint="">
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

  it("reads the body the list left out, and does not offer to edit before it is there", async () => {
    const editItem = (el: HTMLElement) => {
      const tools = el.querySelector<HTMLElement>(".page-tools")!;
      if (!tools.querySelector('[data-action-id="edit"]'))
        act(() => tools.querySelector<HTMLButtonElement>("button[aria-haspopup=menu]")!.click());
      return tools.querySelector<HTMLButtonElement>('[data-action-id="edit"]')!;
    };
    const card = { ...CARDS[2], body_left_out: true };
    render(<OpenTask card={card} />);
    const dialog = document.querySelector<HTMLElement>(".detail-page")!;
    expect(loadCardBodySpy).toHaveBeenCalledWith(1, 12);
    expect(dialog.textContent).not.toContain("noBody");
    expect(editItem(dialog).disabled).toBe(true);
    await act(async () => root!.render(<OpenTask card={{ ...card, body: "Full text", body_left_out: false }} />));
    expect(dialog.textContent).toContain("Full text");
    expect(editItem(dialog).disabled).toBe(false);
  });

  it("lists subtasks, edits title/body, and hands over", async () => {
    render(<OpenTask card={CARDS[0]} />);
    const dialog = document.querySelector<HTMLElement>(".detail-page")!;

    // The subtasks are the board's rows; the finished ones are behind one line
    const rows = () => [...dialog.querySelectorAll(".subtask-sec .task-card")].map((n) => n.getAttribute("data-task"));
    expect(rows()).toEqual(["11"]);
    await act(async () => dialog.querySelector<HTMLButtonElement>(".subtask-sec .quiet-line")!.click());
    expect(rows()).toEqual(["11", "12"]);

    // The page's tools: Edit and the Hand over submenu
    const toolsHost = dialog.querySelector<HTMLElement>(".page-tools")!;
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
      return document.querySelector<HTMLElement>(".detail-page:not(.leaving)")!;
    };
    const editor = (page: HTMLElement) => page.querySelector<HTMLTextAreaElement>(".task-editor textarea");
    const type = (page: HTMLElement, text: string) => {
      act(() => page.querySelector<HTMLButtonElement>(".page-tools button[aria-haspopup=menu]")!.click());
      act(() => page.querySelector<HTMLButtonElement>('[data-action-id="edit"]')!.click());
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(editor(page), text);
        editor(page)!.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };
    type(open(CARDS[0]), "Half a thought");

    // another task has its own text; Back leaves with the text kept
    expect(editor(open(CARDS[1]))).toBeNull();
    let page = open(CARDS[0]);
    expect(editor(page)!.value).toBe("Half a thought");
    expect(page.querySelector(".edit-overtaken")).toBeNull();
    act(() => page.querySelector<HTMLButtonElement>(".page-head .btn")!.click());
    expect(toggleCardSpy).toHaveBeenCalled();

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

  it("offers Retry in the list only on the task that failed, and shows Trying again while retrying", () => {
    const row = (failed: boolean) =>
      render(<AliveRow card={CARDS[3]} failed={failed} members={MEMBERS} forms={{}} soles={new Set([9])} />);
    const el = row(true);
    act(() => el.querySelector<HTMLButtonElement>(".task-answer")!.click());
    expect(memberActionSpy).toHaveBeenCalledWith(1, "mira", "retry");

    STORE_STATE.retrying = { "1:mira": { cardId: CARDS[3].id, accepted: true, token: 1 } };
    act(() => root!.unmount());
    const retryingRow = row(true);
    expect(retryingRow.querySelector(".task-answer")).toBeNull();
    expect(retryingRow.querySelector(".task-retrying")?.textContent).toBe("chat:notice.retrying");

    STORE_STATE.retrying = {};
    act(() => root!.unmount());
    expect(row(false).querySelector(".task-answer")).toBeNull();
  });

  it("keeps context menu open across rerenders, does not steal focus on blur, and acts on right-clicked subtask", async () => {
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
    const page = document.querySelector<HTMLElement>(".detail-page:not(.leaving)")!;
    expect(page.querySelector(".state-word")?.textContent).toBe("common:stage.dropped");
    expect(page.querySelector(".task-why")?.textContent).toBe("Nobody needs it");
  });

  it("names the first task a subtask waits for and counts the others", () => {
    const card = { ...CARDS[1], waiting_on: [12, 99] } as Card;
    const el = render(<TaskRow card={card} cards={CARDS} members={MEMBERS} forms={{}} busy={new Set()} />);
    expect(el.querySelector(".task-waits-on .clip")?.textContent).toBe(`waitsOn ${CARDS[2].title}`);
    expect(el.querySelector(".task-more-waits")?.textContent).toBe("+1");
  });

  it("explains why a task stands still (boss ask, open problem, failed turn, named prerequisites) and orders subtasks before the description", async () => {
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
    let page = document.querySelector<HTMLElement>(".detail-page:not(.leaving)")!;
    expect(page.querySelector(".state-word")?.textContent).toBe("common:flag.needs");
    // Open boss ask renders the chat's Decision card right on the task page (no tinted fault hold)
    expect(page.querySelectorAll(".task-hold")).toHaveLength(0);
    const decision = page.querySelector<HTMLElement>(".task-hold-decision .decision.open.decision-stack")!;
    expect(decision).toBeTruthy();
    expect(decision.querySelector("h3")?.textContent).toBe("Should checkout accept gift cards?");
    const choices = [...decision.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    expect(choices).toHaveLength(2);
    expect(choices[0]?.textContent).toContain("Yes, accept them");
    expect(decision.querySelector("textarea.decision-reply")).toBeTruthy();
    const confirmBtn = decision.querySelector<HTMLButtonElement>(".decision-foot .btn.primary")!;
    expect(confirmBtn.disabled).toBe(true);
    // Blocked / problem asks nothing of the boss: one quiet line, no tinted box or icon
    const quiet = page.querySelector<HTMLElement>(".task-hold-quiet")!;
    expect(quiet).toBeTruthy();
    expect(quiet.textContent).toContain("Gateway timed out");
    expect(quiet.querySelector("svg")).toBeNull();
    expect(quiet.querySelector("button")?.textContent).toBe("openInChat");
    // How far it is (its subtasks) comes before the long description
    const summary = page.querySelector(".task-summary")!;
    const subtasksSec = page.querySelector(".subtask-sec")!;
    expect(subtasksSec.compareDocumentPosition(summary) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // Choosing an option and confirming answers right from the task page, same as in chat, and settles the card
    act(() => choices[0].click());
    expect(confirmBtn.disabled).toBe(false);
    await act(async () => confirmBtn.click());
    expect(postSpy).toHaveBeenCalledWith(1, "", { reply_to: 501, choice: "A" });
    expect(page.querySelector(".task-hold-decision .decision.answered")?.textContent).toContain("Yes, accept them");

    // Clicking the owner opens the member window
    act(() => page.querySelector<HTMLButtonElement>(".task-owner-line")!.click());
    expect(openMemberSpy).toHaveBeenCalledWith("iris", 1);

    // A failed turn shows its error, Retry and Open log on the task it was at, marked as blocked or not, and names unmet prerequisites once (not duplicated in CardLinks)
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
    page = document.querySelector<HTMLElement>(".detail-page:not(.leaving)")!;
    expect(page.querySelector(".state-word")?.textContent).toBe("common:flag.failed");
    const failedHold = page.querySelector<HTMLElement>(".task-hold.bad")!;
    expect(failedHold.textContent).toContain("429 quota exceeded");
    expect(failedHold.querySelector<HTMLElement>("[data-icon]")?.dataset.icon).toBe("error");
    // The line above the title says "failed" already: the card starts with who and when
    expect(failedHold.querySelector(".task-hold-label")).toBeNull();
    expect(page.querySelector(".waiting-chip")?.textContent).toContain("Earlier prerequisite");
    // Parent and unmet waiting_on are not repeated in CardLinks
    expect(page.querySelector(".task-links")).toBeNull();
    expect(page.textContent.split("Earlier prerequisite")).toHaveLength(2);
    // Clicking Open log calls showMemberLog with (member, run, group_id)
    act(() => failedHold.querySelector<HTMLButtonElement>("button")!.click());
    expect(showMemberLogSpy).toHaveBeenCalledWith("mira", 77, 1);
    act(() => failedHold.querySelectorAll<HTMLButtonElement>("button")[1].click());
    expect(memberActionSpy).toHaveBeenCalledWith(1, "mira", "retry");
    // while retrying, the task page says Trying again and hides the red failure hold
    STORE_STATE.retrying = { "1:mira": { cardId: CARDS[1].id, accepted: true, token: 1 } };
    act(() => root!.unmount());
    render(<OpenTask card={CARDS[1]} />);
    page = document.querySelector<HTMLElement>(".detail-page:not(.leaving)")!;
    expect(page.querySelector(".state-word")?.textContent).toBe("chat:notice.retrying");
    expect(page.querySelector(".task-hold.bad")).toBeNull();
    STORE_STATE.retrying = {};
    // the member's other task did not fail
    act(() => root!.unmount());
    render(<OpenTask card={CARDS[3]} />);
    page = document.querySelector<HTMLElement>(".detail-page:not(.leaving)")!;
    expect(page.querySelector(".state-word")?.textContent).toBe("common:stage.doing");
    expect(page.querySelector(".task-hold.bad")).toBeNull();

    // toneOf agrees with the row for open problems and questions
    expect(toneOf({ ...CARDS[0], open: { kind: "problem", by: "iris", at: "", message: 1, text: "x" } })).toBe("bad");
    expect(toneOf({ ...CARDS[0], open: { kind: "question", by: "iris", at: "", message: 2, text: "x" } })).toBe("warn");
  });

  it("says on the page of a task what its member does at it now, and nothing while they are elsewhere", () => {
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
      const page = document.querySelector<HTMLElement>(".detail-page:not(.leaving)")!;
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
    const el = () => document.querySelector<HTMLElement>(".detail-page:not(.leaving)")!;
    render(<OpenTask card={handed} />);
    expect(el().textContent.split(result.text)).toHaveLength(2);
    expect(el().querySelector(".task-facts")?.textContent).toContain(result.text);
    expect(el().querySelector(".task-hold")).toBeNull();

    // an older daemon gives no result, and a problem is another message: both stay above as quiet lines
    for (const card of [
      { ...handed, result: undefined },
      { ...handed, open: { kind: "problem", by: "iris", at, message: 701, text: "Gateway timed out" } } as Card,
    ]) {
      act(() => root!.unmount());
      render(<OpenTask card={card} />);
      expect(el().querySelector(".task-hold")).toBeNull();
      expect(el().querySelector(".task-hold-quiet")?.textContent).toContain(card.open!.text);
    }
  });

  it("shows a retryable PaneState when a left-out body fails to load, and submits NewTaskDialog on Enter", async () => {
    loadCardBodySpy.mockRejectedValueOnce(new Error("network down")).mockResolvedValueOnce(undefined);
    const card = { ...CARDS[2], body_left_out: true };
    render(<OpenTask card={card} />);
    await act(async () => {});
    const page = document.querySelector<HTMLElement>(".detail-page:not(.leaving)")!;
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

  it("keeps the page scroll position when resizing a long description, and marks named waits for truncation", () => {
    const longCard: Card = {
      ...CARDS[0],
      body: Array.from({ length: 60 }, (_, i) => `Line ${i + 1} of a long description`).join("\n"),
    };
    render(<OpenTask card={longCard} />);
    const page = document.querySelector<HTMLElement>(".detail-page:not(.leaving)")!;

    // Open in-place editor
    const toolsHost = page.querySelector<HTMLElement>(".page-tools")!;
    act(() => toolsHost.querySelector<HTMLButtonElement>("button[aria-haspopup=menu]")!.click());
    act(() => toolsHost.querySelector<HTMLButtonElement>('[data-action-id="edit"]')!.click());

    const scroller = page.querySelector<HTMLElement>(".page-body")!;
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
    let page = document.querySelector<HTMLElement>(".detail-page:not(.leaving)")!;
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
    page = document.querySelector<HTMLElement>(".detail-page:not(.leaving)")!;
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
    page = document.querySelector<HTMLElement>(".detail-page:not(.leaving)")!;

    const resultEl = page.querySelector<HTMLElement>(".task-fact-result")!;
    const blocks = [...page.querySelectorAll<HTMLElement>(".task-fact-block")];
    expect(resultEl).toBeTruthy();
    expect(blocks).toHaveLength(2);
    expect(resultEl.compareDocumentPosition(blocks[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(page.querySelectorAll(".task-checkpoint")).toHaveLength(2);
    expect(page.querySelectorAll(".task-check-at")).toHaveLength(1);
    expect(page.querySelector(".task-summary")).toBeNull();

    // Clicking View in chat closes task page to jump to result.message
    act(() => resultEl.querySelector<HTMLButtonElement>("button")!.click());
    expect(toggleCardSpy).toHaveBeenCalled();

    // Opening editor still shows the complete raw body
    const moreBtn = page.querySelector<HTMLButtonElement>(".page-tools button[aria-haspopup=menu]")!;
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
    chat2.append(row802, row804, composer2);
    document.body.append(chat2);

    try {
      render(<OpenTask card={threadCard} />);
      const page = document.querySelector<HTMLElement>(".detail-page:not(.leaving)")!;

      // Answering from Headquarters posts directly to the task's thread (2)
      const replyInput = page.querySelector<HTMLTextAreaElement>(".task-hold-decision textarea.decision-reply")!;
      const setReply = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      act(() => {
        setReply.call(replyInput, "Approved");
        replyInput.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () => page.querySelector<HTMLButtonElement>(".task-hold-decision .btn.primary")!.click());
      expect(postSpy).toHaveBeenCalledWith(2, "Approved", { reply_to: 801 });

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
      const moreBtn = page.querySelector<HTMLButtonElement>(".page-tools button[aria-haspopup=menu]")!;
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
      for (const link of [".task-hold.warn button", ".task-fact-result button"]) {
        STORE_STATE.active = 1;
        openGroupSpy.mockClear();
        loadThroughSpy.mockClear();
        render(<OpenTask card={card} />);
        const page = document.querySelector<HTMLElement>(".detail-page:not(.leaving)")!;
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

  it("validates empty titles, restores focus, and handles Escape, Back, and Ctrl+Enter in the task editor", async () => {
    render(<OpenTask card={CARDS[0]} />);
    const page = document.querySelector<HTMLElement>(".detail-page:not(.leaving)")!;
    const openEdit = () => {
      act(() => page.querySelector<HTMLButtonElement>(".page-tools button[aria-haspopup=menu]")!.click());
      act(() => page.querySelector<HTMLButtonElement>('[data-action-id="edit"]')!.click());
    };
    const setInput = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;

    // Unchanged editor: Back closes only the editor, not the task page
    openEdit();
    expect(page.querySelector(".pdetail.task-reader-detail.is-editing")).toBeTruthy();
    act(() => page.querySelector<HTMLButtonElement>(".page-head .btn")!.click());
    expect(page.querySelector(".task-editor")).toBeNull();
    expect(toggleCardSpy).not.toHaveBeenCalled();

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
    const page = document.querySelector<HTMLElement>(".detail-page:not(.leaving)")!;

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

  it("answers own-word replies on the task page, omits repeated state words on quiet holds, and uses named focusable dates", async () => {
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
      const page = document.querySelector<HTMLElement>(".detail-page:not(.leaving)")!;
      expect(page.querySelectorAll(".task-hold")).toHaveLength(0);

      // Free-reply decision card on the task page posts typed text directly as a reply
      const decision = page.querySelector<HTMLElement>(".task-hold-decision .decision.open.decision-stack")!;
      expect(decision.textContent).toContain("Keep the old export?");
      const replyInput = decision.querySelector<HTMLTextAreaElement>("textarea.decision-reply")!;
      const setReply = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      act(() => {
        setReply.call(replyInput, "Drop the old export");
        replyInput.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () => decision.querySelector<HTMLButtonElement>(".decision-foot .btn.primary")!.click());
      expect(postSpy).toHaveBeenCalledWith(1, "Drop the old export", { reply_to: 800 });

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
      const blockedQuiet = document.querySelector<HTMLElement>(".detail-page:not(.leaving) .task-hold-quiet")!;
      expect(blockedQuiet.querySelector(".task-hold-text")?.textContent).toBe("Need brand colours");

      act(() => root!.unmount());
      const missingReason: Card = {
        ...CARDS[0],
        assignee: "iris",
        open: { kind: "problem", by: "mira", at: "2025-01-01T12:00:00Z", message: 802, text: "" },
      };
      render(<OpenTask card={missingReason} />);
      const fallbackHold = document.querySelector<HTMLElement>(".detail-page:not(.leaving) .task-hold-quiet")!;
      expect(fallbackHold.querySelector(".task-hold-text")?.textContent).toBe("open.problem");
      expect(document.querySelector(".detail-page:not(.leaving) .task-hold")).toBeNull();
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

  it("shows a neutral auto-retry box on the task page and a red Tried N times box after the last try", () => {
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
    let page = document.querySelector<HTMLElement>(".detail-page:not(.leaving)")!;
    expect(page.querySelector(".state-word")?.className).not.toContain("bad");
    expect(page.querySelector(".task-hold.bad")).toBeNull();
    const retryHold = page.querySelector<HTMLElement>(".task-hold")!;
    expect(retryHold.querySelector<HTMLElement>("[data-icon]")?.dataset.icon).toBe("retry");
    expect(retryHold.querySelector<HTMLElement>(".task-hold-text")?.textContent).toBe("chat:notice.connectionLost");
    expect(retryHold.querySelector<HTMLElement>(".task-hold-text")?.hasAttribute("data-tip")).toBe(true);
    expect(retryHold.querySelector<HTMLElement>(".task-hold-text")?.getAttribute("aria-description")).toBe(
      "API Error: 502 Bad Gateway",
    );
    expect(retryHold.querySelector(".task-hold-label")?.textContent).toContain("14:35");
    expect(retryHold.querySelector(".task-hold-label")?.textContent).toContain("2");
    const retryButtons = [...retryHold.querySelectorAll<HTMLButtonElement>("button")];
    act(() => retryButtons[retryButtons.length - 1].click());
    expect(memberActionSpy).toHaveBeenCalledWith(1, "mira", "retry");

    // after the fifth failed try: red failure hold with Tried 5 times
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
    page = document.querySelector<HTMLElement>(".detail-page:not(.leaving)")!;
    const badHold = page.querySelector<HTMLElement>(".task-hold.bad")!;
    expect(badHold).toBeTruthy();
    expect(badHold.querySelector(".task-hold-meta")?.textContent).toContain("chat:notice.triedTimes");
  });
});
