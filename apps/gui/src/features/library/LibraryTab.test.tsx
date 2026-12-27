// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { initI18n } from "../../i18n";
import { type LibraryDoc, type LibraryRead } from "../../lib/api";
import { LibraryTab } from "./LibraryTab";

const { api, actions, state } = vi.hoisted(() => {
  const api = {
    library: vi.fn<() => Promise<LibraryDoc[]>>(),
    libraryDoc: vi.fn<() => Promise<LibraryRead>>(),
    libraryWrite: vi.fn(),
    libraryRemove: vi.fn(),
    libraryBatch: vi.fn(),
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
