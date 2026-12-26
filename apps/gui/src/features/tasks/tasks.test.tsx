// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type Card, type Member } from "../../lib/api";
import { stageCards } from "../../lib/cards";
import { NewTaskDialog } from "./NewTaskDialog";
import { TaskDetail } from "./TaskDetail";
import { TaskRow } from "./TaskRow";

const createCardSpy = vi.fn();
const updateCardSpy = vi.fn();
const messagesSpy = vi.fn();
const openCardSpy = vi.fn();
const closeTaskSpy = vi.fn();
const loadCardBodySpy = vi.fn();
const setStageOpenSpy = vi.fn();

// the fixtures are hoisted with the vi.mock factories that read them
const { MEMBERS, CARDS } = vi.hoisted(() => {
  const MEMBERS: Member[] = [
    { name: "lead", role: "Lead", engine: "claude", status: "idle", is_lead: true } as Member,
    { name: "iris", role: "Design", engine: "codex", status: "working", is_lead: false } as Member,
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
  ];
  return { MEMBERS, CARDS };
});

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
}));

vi.mock("../../design", () => ({
  Avatar: ({ title }: { title?: string }) => <span data-avatar={title ?? ""} />,
  EngineMark: ({ id }: { id: string }) => <span data-engine={id} />,
  Icon: ({ name }: { name: string }) => <span data-icon={name} />,
}));

vi.mock("../../design/helpers", () => ({
  useForms: () => ({ lead: "knot", iris: "band", mira: "petals" }),
}));

vi.mock("../chat/Markdown", () => ({
  MarkdownBody: ({ text }: { text: string }) => <p>{text}</p>,
}));

vi.mock("../../lib/store", () => {
  const api = {
    createCard: (...args: unknown[]) => createCardSpy(...args),
    updateCard: (...args: unknown[]) => updateCardSpy(...args),
    messages: (...args: unknown[]) => messagesSpy(...args),
  };
  const store = {
    api,
    groups: [],
    cards: { 1: CARDS },
    members: { 1: MEMBERS },
    messages: { 1: [] },
    openCard: null,
    taskDetail: 10,
  };
  return {
    useTeam: () => MEMBERS,
    EMPTY: [],
    useStore: (sel: (s: typeof store) => unknown) => sel(store),
    getState: () => store,
    actions: {
      openCard: (...args: unknown[]) => openCardSpy(...args),
      closeTask: (...args: unknown[]) => closeTaskSpy(...args),
      loadCardBody: (...args: unknown[]) => loadCardBodySpy(...args),
      setStageOpen: (...args: unknown[]) => setStageOpenSpy(...args),
      fail: vi.fn(),
      draft: vi.fn(),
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
  openCardSpy.mockReset();
  closeTaskSpy.mockReset();
  loadCardBodySpy.mockReset().mockResolvedValue(undefined);
  setStageOpenSpy.mockReset();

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
      <TaskRow
        card={CARDS[0]}
        cards={CARDS}
        members={MEMBERS}
        forms={{ lead: "knot", iris: "band", mira: "petals" }}
        busy={new Set(["iris"])}
      />,
    );

    expect(el.querySelectorAll(".task-children .child-task-row .tree-joint svg.elbow")).toHaveLength(1);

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

  it("says on a subtask's row on the board that it is blocked or waits for the boss", () => {
    const needs = { ...CARDS[1], id: 13, flags: ["needs"], waiting_on: [] } as Card;
    const parent = { ...CARDS[0], children: [11, 12, 13] };
    const el = render(
      <TaskRow
        card={parent}
        cards={[parent, CARDS[1], CARDS[2], needs]}
        members={MEMBERS}
        forms={{}}
        busy={new Set()}
      />,
    );
    const flags = (id: number) =>
      [...el.querySelectorAll(`.child-task-row[data-sub="${id}"] .task-flag`)].map((f) => f.textContent);
    expect(flags(11)).toEqual(["common:flag.blocked", "waitsOn"]);
    expect(flags(13)).toEqual(["common:flag.needs"]);
  });

  it("reads the body the list left out, and does not offer to edit before it is there", async () => {
    const editItem = (el: HTMLElement) => {
      const tools = el.querySelector<HTMLElement>(".page-tools")!;
      if (!tools.querySelector('[data-action-id="edit"]'))
        act(() => tools.querySelector<HTMLButtonElement>("button[aria-haspopup=menu]")!.click());
      return tools.querySelector<HTMLButtonElement>('[data-action-id="edit"]')!;
    };
    const card = { ...CARDS[2], body_left_out: true };
    render(<TaskDetail card={card} />);
    const dialog = document.querySelector<HTMLElement>(".detail-page")!;
    expect(loadCardBodySpy).toHaveBeenCalledWith(1, 12);
    expect(dialog.textContent).not.toContain("noBody");
    expect(editItem(dialog).disabled).toBe(true);
    await act(async () => root!.render(<TaskDetail card={{ ...card, body: "Full text", body_left_out: false }} />));
    expect(dialog.textContent).toContain("Full text");
    expect(editItem(dialog).disabled).toBe(false);
  });

  it("lists subtasks, edits title/body, and hands over via TaskDetail on its page", async () => {
    render(<TaskDetail card={CARDS[0]} />);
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

    // Re-render TaskDetail with updated title/body (e.g. F2 rename or agent edit) before opening Edit
    const updatedCard: Card = { ...CARDS[0], title: "Fresh title", body: "Fresh body" };
    act(() => root!.render(<TaskDetail card={updatedCard} />));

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
      render(<TaskDetail card={card} />);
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
    expect(closeTaskSpy).toHaveBeenCalled();

    // changed by somebody else meanwhile: it says so
    page = open({ ...CARDS[0], body: "Theirs" });
    expect(editor(page)!.value).toBe("Half a thought");
    expect(page.querySelector(".edit-overtaken")).toBeTruthy();

    updateCardSpy.mockRejectedValueOnce(new Error("offline"));
    await act(async () => page.querySelector<HTMLButtonElement>(".task-editor button[type=submit]")!.click());
    expect(editor(open(CARDS[0]))!.value).toBe("Half a thought");

    page = open(CARDS[0]);
    act(() => page.querySelector<HTMLButtonElement>(".task-editor-foot button")!.click());
    expect(editor(open(CARDS[0]))).toBeNull();

    page = open(CARDS[0]);
    type(page, "Whole");
    await act(async () => page.querySelector<HTMLButtonElement>(".task-editor button[type=submit]")!.click());
    expect(updateCardSpy).toHaveBeenLastCalledWith(1, 10, { body: "Whole" });
    expect(editor(open(CARDS[0]))).toBeNull();
  });

  it("keeps context menu open across rerenders, does not steal focus on blur, and acts on right-clicked subtask", async () => {
    const externalInput = document.createElement("input");
    document.body.append(externalInput);

    const el = render(
      <TaskRow
        card={CARDS[0]}
        cards={CARDS}
        members={MEMBERS}
        forms={{ lead: "knot", iris: "band", mira: "petals" }}
        busy={new Set(["iris"])}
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
        <TaskRow
          card={{ ...CARDS[0] }}
          cards={CARDS}
          members={MEMBERS}
          forms={{ lead: "knot", iris: "band", mira: "petals" }}
          busy={new Set(["iris"])}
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
    const subRow = el.querySelector<HTMLElement>('.child-task-row[data-sub="11"]')!;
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

    render(<TaskDetail card={gone} />);
    const page = document.querySelector<HTMLElement>(".detail-page:not(.leaving)")!;
    expect(page.querySelector(".state-word")?.textContent).toBe("common:stage.dropped");
    expect(page.querySelector(".task-why")?.textContent).toBe("Nobody needs it");
  });
});
