// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { initI18n } from "../../i18n";
import { type LibraryDoc, type LibraryRead, type LibraryVersion } from "../../lib/api";
import { setConfirmHost } from "../../ui/confirmAction";
import { LibraryTab } from "./LibraryTab";

const { api, actions, state } = vi.hoisted(() => {
  const api = {
    library: vi.fn<() => Promise<LibraryDoc[]>>(),
    libraryDoc: vi.fn<() => Promise<LibraryRead>>(),
    libraryVersions: vi.fn<() => Promise<LibraryVersion[]>>(),
    libraryRestore: vi.fn<() => Promise<void>>(),
    libraryWrite: vi.fn<() => Promise<LibraryDoc>>(),
    libraryRemove: vi.fn<() => Promise<void>>(),
    libraryBatch: vi.fn<() => Promise<void>>(),
    libraryRawUrl: vi.fn((_g: number, name: string) => `/raw/${name}`),
  };
  const actions = {
    fail: vi.fn(),
    libraryOpened: vi.fn(),
    viewImages: vi.fn(),
  };
  const state: Record<string, unknown> = {};
  return { api, actions, state };
});

vi.mock("../../design", () => ({ Icon: () => null, Avatar: () => null }));
vi.mock("../../lib/store", async (original) => ({
  ...(await original<object>()),
  useStore: (pick: (s: unknown) => unknown) => pick(state),
  getState: () => state,
  actions,
}));
vi.mock("../chat/Markdown", () => ({ MarkdownBody: ({ text }: { text: string }) => <div>{text}</div> }));

beforeAll(() => initI18n("en"));

const DOC: LibraryDoc = {
  name: "notes.md",
  summary: "Saved summary",
  by: "lead",
  updated_at: "2026-12-27T07:00:00Z",
  size: 12,
};

const READ: LibraryRead = {
  ...DOC,
  path: "/library/notes.md",
  text: "Saved body",
  too_large: false,
};

let root: Root;
let host: HTMLElement;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  HTMLElement.prototype.showPopover ??= () => {};
  HTMLElement.prototype.hidePopover ??= () => {};
  api.library.mockResolvedValue([DOC]);
  api.libraryDoc.mockResolvedValue(READ);
  api.libraryVersions.mockResolvedValue([]);
  api.libraryRestore.mockResolvedValue(undefined);
  api.libraryWrite.mockResolvedValue(DOC);
  api.libraryRemove.mockResolvedValue(undefined);
  api.libraryBatch.mockResolvedValue(undefined);
  Object.assign(state, {
    api,
    groups: [{ id: 2, name: "Shop" }],
    members: { 2: [] },
    librarySeq: {},
    libraryOpen: null,
  });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(() => {
  setConfirmHost(null);
  act(() => root.unmount());
  document.body.replaceChildren();
});

async function openEditor() {
  await act(async () => root.render(<LibraryTab groupId={2} />));
  await act(async () => {
    host.querySelector<HTMLButtonElement>(".document")!.click();
  });
  const edit = [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Edit")!;
  await act(async () => edit.click());
}

it("keeps Summary, Body and Save disabled until an edited document finishes loading", async () => {
  let resolveEdit!: (d: LibraryRead) => void;
  // First call loads DocView; second call loads Editor
  api.libraryDoc.mockResolvedValueOnce(READ).mockImplementationOnce(
    () =>
      new Promise<LibraryRead>((resolve) => {
        resolveEdit = resolve;
      }),
  );

  await openEditor();

  const dialog = document.querySelector<HTMLElement>('[data-dialog="document"]')!;
  const summary = dialog.querySelector<HTMLInputElement>("input")!;
  const body = dialog.querySelector<HTMLTextAreaElement>("textarea")!;
  const save = [...dialog.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Save")!;
  expect(summary.readOnly).toBe(true);
  expect(document.activeElement).toBe(summary);
  expect(body.disabled).toBe(true);
  expect(save.disabled).toBe(true);

  await act(async () => resolveEdit(READ));

  expect(summary.readOnly).toBe(false);
  expect(body.disabled).toBe(false);
  expect(save.disabled).toBe(false);
  expect(summary.value).toBe("Saved summary");
  expect(body.value).toBe("Saved body");
});

it("offers Retry when loading a document to edit fails, and recovers on retry", async () => {
  api.libraryDoc.mockResolvedValueOnce(READ).mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(READ);

  await openEditor();

  const dialog = document.querySelector<HTMLElement>('[data-dialog="document"]')!;
  const pane = dialog.querySelector<HTMLElement>(".pane-state")!;
  expect(pane.dataset.state).toBe("failed");
  expect(pane.textContent).toContain("offline");
  expect(actions.fail).not.toHaveBeenCalled();

  const retry = pane.querySelector<HTMLButtonElement>("button")!;
  await act(async () => retry.click());

  const summary = dialog.querySelector<HTMLInputElement>("input")!;
  const body = dialog.querySelector<HTMLTextAreaElement>("textarea")!;
  expect(summary.readOnly).toBe(false);
  expect(body.disabled).toBe(false);
  expect(summary.value).toBe("Saved summary");
  expect(body.value).toBe("Saved body");
});

it("ignores late load errors after the editor dialog closes", async () => {
  let rejectEdit!: (e: Error) => void;
  api.libraryDoc.mockResolvedValueOnce(READ).mockImplementationOnce(
    () =>
      new Promise<LibraryRead>((_resolve, reject) => {
        rejectEdit = reject;
      }),
  );

  await openEditor();

  const dialog = document.querySelector<HTMLElement>('[data-dialog="document"]')!;
  const cancel = [...dialog.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Cancel")!;
  await act(async () => cancel.click());
  expect(document.querySelector('dialog [data-dialog="document"]')).toBeNull();

  await act(async () => {
    rejectEdit(new Error("late failure"));
    await Promise.resolve();
  });

  expect(actions.fail).not.toHaveBeenCalled();
  expect(document.querySelector(".pane-state")).toBeNull();
});

function typeInput(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

it("creates a new document, focuses its first field, and opens it after save", async () => {
  const created: LibraryDoc = { ...DOC, name: "rules/taste.md", summary: "Our rules" };
  api.libraryWrite.mockResolvedValueOnce(created);
  api.libraryDoc.mockResolvedValueOnce({ ...READ, ...created, text: "# Taste" });

  await act(async () => root.render(<LibraryTab groupId={2} />));
  const newBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "New")!;
  await act(async () => newBtn.click());

  const dialog = document.querySelector<HTMLElement>('[data-dialog="document"]')!;
  const [nameInput, summaryInput] = [...dialog.querySelectorAll<HTMLInputElement>("input")];
  const bodyInput = dialog.querySelector<HTMLTextAreaElement>("textarea")!;
  const save = [...dialog.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Save")!;

  expect(document.activeElement).toBe(nameInput);
  expect(save.disabled).toBe(true);

  act(() => typeInput(nameInput, "rules/taste.md"));
  expect(save.disabled).toBe(true);
  act(() => typeInput(summaryInput, "Our rules"));
  act(() => typeInput(bodyInput, "# Taste"));
  expect(save.disabled).toBe(false);

  await act(async () => save.click());
  expect(api.libraryWrite).toHaveBeenCalledWith(2, "rules/taste.md", expect.any(Blob), {
    mode: "add",
    summary: "Our rules",
  });
  expect(document.querySelector('dialog [data-dialog="document"]')).toBeNull();
  expect(document.querySelector(".doc-reader .pdetail-title")?.textContent).toBe("taste.md");
});

it("keeps an edited draft across close, flags remote changes, discards on cancel, and saves on Ctrl+S", async () => {
  await openEditor();

  const getDialog = () => document.querySelector<HTMLElement>('dialog [data-dialog="document"]')!;
  act(() => typeInput(getDialog().querySelector<HTMLTextAreaElement>("textarea")!, "Local draft"));

  // Closing via the dialog's close button preserves the draft
  const closeBtn = getDialog().querySelector<HTMLButtonElement>('.modal-title-tools button[aria-label="Close"]')!;
  await act(async () => closeBtn.click());
  expect(document.querySelector('dialog [data-dialog="document"]')).toBeNull();

  // Remote changed meanwhile: reopening keeps the draft and shows the overtaken notice
  api.libraryDoc.mockResolvedValueOnce({ ...READ, text: "Remote body" });
  const editBtn = [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Edit")!;
  await act(async () => editBtn.click());
  expect(getDialog().querySelector<HTMLTextAreaElement>("textarea")!.value).toBe("Local draft");
  expect(getDialog().querySelector(".edit-overtaken")).toBeTruthy();

  // Cancel discards the draft so reopening loads fresh remote text
  const cancelBtn = [...getDialog().querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent === "Cancel",
  )!;
  await act(async () => cancelBtn.click());

  api.libraryDoc.mockResolvedValueOnce({ ...READ, text: "Fresh remote" });
  await act(async () => editBtn.click());
  const textarea = getDialog().querySelector<HTMLTextAreaElement>("textarea")!;
  expect(textarea.value).toBe("Fresh remote");
  expect(getDialog().querySelector(".edit-overtaken")).toBeNull();

  // Ctrl+S saves in put mode
  act(() => typeInput(textarea, "Saved via shortcut"));
  await act(async () => {
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "s", ctrlKey: true, bubbles: true, cancelable: true }));
  });
  expect(api.libraryWrite).toHaveBeenCalledWith(2, "notes.md", expect.any(Blob), {
    mode: "put",
    summary: "Saved summary",
  });
});

it("steps through folder-ordered documents, loads earlier versions with retry, and restores after confirmation", async () => {
  const folderDoc: LibraryDoc = { ...DOC, name: "guides/start.md", summary: "Start guide" };
  api.library.mockResolvedValue([DOC, folderDoc]);
  api.libraryDoc
    .mockResolvedValueOnce({ ...READ, ...folderDoc, text: "---\nsummary: Start guide\n---\nHello guide" })
    .mockResolvedValueOnce(READ);
  api.libraryVersions
    .mockRejectedValueOnce(new Error("versions offline"))
    .mockResolvedValueOnce([{ id: "v1", saved_at: "2026-12-26T07:00:00Z", size: 42 }]);
  setConfirmHost((req) => req.resolve(true));

  await act(async () => root.render(<LibraryTab groupId={2} />));
  const docButtons = [...host.querySelectorAll<HTMLButtonElement>(".document")];
  expect(docButtons.map((b) => b.querySelector(".doc-title")?.textContent)).toEqual(["start.md", "notes.md"]);

  // Open first doc (guides/start.md), verify frontmatter stripped, step next to notes.md
  await act(async () => docButtons[0].click());
  expect(document.querySelector(".doc-text")?.textContent).toBe("Hello guide");
  const nextBtn = document.querySelector<HTMLButtonElement>(
    '.detail-page:not(.leaving) .detail-pager button[aria-label="Next"]',
  )!;
  await act(async () => nextBtn.click());
  expect(document.querySelector(".doc-reader .pdetail-title")?.textContent).toBe("notes.md");

  // Open Earlier versions from doc actions menu: fails first, retries, then restores v1
  const moreBtn = document.querySelector<HTMLButtonElement>(
    ".detail-page:not(.leaving) .page-tools button[aria-haspopup=menu]",
  )!;
  act(() => moreBtn.click());
  await act(async () => document.querySelector<HTMLButtonElement>('[data-action-id="versions"]')!.click());

  const retryBtn = document.querySelector<HTMLButtonElement>('.doc-versions [data-state="failed"] button')!;
  expect(retryBtn).toBeTruthy();
  await act(async () => retryBtn.click());

  const restoreBtn = [...document.querySelectorAll<HTMLButtonElement>(".doc-version button")].find(
    (b) => b.textContent === "Restore",
  )!;
  await act(async () => restoreBtn.click());
  expect(api.libraryRestore).toHaveBeenCalledWith(2, "notes.md", "v1");
});

it("moves/renames keeping extension, deletes with confirmation, and restores focus after context menu Escape", async () => {
  setConfirmHost((req) => req.resolve(true));
  await act(async () => root.render(<LibraryTab groupId={2} />));

  // Open row context menu via Shift+F10, close with Escape -> focus returns to the row
  const rowBtn = host.querySelector<HTMLButtonElement>(".document")!;
  act(() => {
    rowBtn.focus();
    rowBtn.dispatchEvent(new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true, cancelable: true }));
  });
  const menu = document.querySelector<HTMLElement>("[role=menu]")!;
  expect(menu).toBeTruthy();
  act(() => {
    menu.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  });
  expect(document.querySelector("[role=menu]")).toBeNull();
  expect(document.activeElement).toBe(rowBtn);

  // Open Document actions via context menu: rename without extension appends .md
  act(() => {
    rowBtn.dispatchEvent(new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true, cancelable: true }));
  });
  await act(async () => document.querySelector<HTMLButtonElement>('[data-action-id="move"]')!.click());

  const moveInput = document.querySelector<HTMLInputElement>('[data-dialog="doc-actions"] input')!;
  act(() => typeInput(moveInput, "archive/renamed"));
  await act(async () => {
    moveInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  });
  expect(api.libraryBatch).toHaveBeenCalledWith(2, {
    ops: [{ op: "move", from: "notes.md", to: "archive/renamed.md" }],
  });

  // Delete inside Document actions confirms and calls libraryRemove
  await act(async () => {
    rowBtn.dispatchEvent(new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true, cancelable: true }));
  });
  await act(async () => document.querySelector<HTMLButtonElement>('[data-action-id="move"]')!.click());
  const delBtn = document.querySelector<HTMLButtonElement>(".btn.destructive")!;
  await act(async () => delBtn.click());
  expect(api.libraryRemove).toHaveBeenCalledWith(2, "notes.md");
});
