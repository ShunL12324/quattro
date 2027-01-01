// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { initI18n } from "../../i18n";
import { type LibraryDoc } from "../../lib/api";
import { Organizer } from "./Organizer";

const { api, actions, state } = vi.hoisted(() => {
  const api = {
    libraryBatch: vi.fn(),
  };
  const actions = { fail: vi.fn() };
  const state: Record<string, unknown> = {};
  return { api, actions, state };
});

vi.mock("../../design", () => ({ Icon: () => null }));
vi.mock("../../lib/store", async (original) => ({
  ...(await original<object>()),
  useStore: (pick: (s: unknown) => unknown) => pick(state),
  actions,
}));

beforeAll(() => initI18n("en"));

const DOCS: LibraryDoc[] = [
  { name: "alpha.md", summary: "", by: "lead", updated_at: "2026-12-27T07:00:00Z", size: 10 },
  { name: "beta.md", summary: "", by: "lead", updated_at: "2026-12-27T07:00:00Z", size: 20 },
];

let root: Root;
let host: HTMLElement;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  Object.assign(state, { api });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
});

it("keeps the way back outside the scrollable document list", () => {
  const onBack = vi.fn();
  act(() => root.render(<Organizer groupId={2} docs={DOCS} onBack={onBack} />));
  const list = host.querySelector('.panel-tab[role="group"]')!;
  const back = host.querySelector<HTMLButtonElement>(".organizer-back")!;
  expect(list.querySelectorAll("[data-doc]")).toHaveLength(DOCS.length);
  expect(list.contains(back)).toBe(false);
  act(() => back.click());
  expect(onBack).toHaveBeenCalledOnce();
});

it("places back and selection count on the first row and folder, Move and quiet destructive Remove on the second", () => {
  act(() => root.render(<Organizer groupId={2} docs={DOCS} onBack={() => {}} />));
  const row1 = host.querySelector(".organizer-bar")!;
  const row2 = host.querySelector(".batch-head")!;
  expect(row1.querySelector(".organizer-back")).not.toBeNull();
  expect(row1.querySelector(".batch-count")).not.toBeNull();
  expect(row1.querySelector(".collection")).toBeNull();

  expect(row2.querySelector(".collection")).not.toBeNull();
  expect(row2.querySelector(".folder-count")).toBeNull();
  const move = row2.querySelector<HTMLButtonElement>(".batch-move")!;
  const remove = row2.querySelector<HTMLButtonElement>(".batch-remove")!;
  expect(move.textContent).toBe("Move");
  expect(remove.textContent).toBe("Remove");
  expect(remove.classList.contains("destructive")).toBe(true);
  expect(remove.classList.contains("ghost")).toBe(false);
  expect(remove.disabled).toBe(true);

  act(() => host.querySelector<HTMLButtonElement>('[data-doc="alpha.md"] .candidate')!.click());
  expect(remove.disabled).toBe(false);
});

it("ignores a second Undo click while the first undo is still in flight", async () => {
  let resolveUndo!: () => void;
  api.libraryBatch
    .mockResolvedValueOnce({ undo: { ops: [{ op: "restore", name: "alpha.md", version: 1 }] } })
    .mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveUndo = resolve;
        }),
    );

  act(() => root.render(<Organizer groupId={2} docs={DOCS} onBack={() => {}} />));

  // Select alpha.md and remove it so the Undo bar appears
  const candidate = host.querySelector<HTMLButtonElement>('[data-doc="alpha.md"] .candidate')!;
  act(() => candidate.click());
  const discard = [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Remove")!;
  await act(async () => discard.click());
  expect(api.libraryBatch).toHaveBeenCalledTimes(1);

  // Double-click Undo before the first request resolves
  const undo = host.querySelector<HTMLButtonElement>(".batch-undo button")!;
  act(() => {
    undo.click();
    undo.click();
  });
  expect(undo.disabled).toBe(true);
  expect(api.libraryBatch).toHaveBeenCalledTimes(2);

  // Resolve and verify the batch is cleared
  await act(async () => resolveUndo());
  expect(host.querySelector(".batch-undo")).toBeNull();
});

it("disables Undo while a pack operation is running", async () => {
  let resolveSecondPack!: (res: { undo: { ops: unknown[] } }) => void;
  api.libraryBatch
    .mockResolvedValueOnce({ undo: { ops: [{ op: "restore", name: "alpha.md", version: 1 }] } })
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSecondPack = resolve;
        }),
    );

  act(() => root.render(<Organizer groupId={2} docs={DOCS} onBack={() => {}} />));

  // First pack: remove alpha.md
  act(() => host.querySelector<HTMLButtonElement>('[data-doc="alpha.md"] .candidate')!.click());
  const discard = [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Remove")!;
  await act(async () => discard.click());

  // Start second pack: remove beta.md
  act(() => host.querySelector<HTMLButtonElement>('[data-doc="beta.md"] .candidate')!.click());
  act(() => discard.click());

  const undo = host.querySelector<HTMLButtonElement>(".batch-undo button")!;
  expect(undo.disabled).toBe(true);
  act(() => undo.click());
  expect(api.libraryBatch).toHaveBeenCalledTimes(2);

  await act(async () => resolveSecondPack({ undo: { ops: [] } }));
  expect(undo.disabled).toBe(false);
});

it("re-enables Undo after a failed undo so it can be retried", async () => {
  api.libraryBatch
    .mockResolvedValueOnce({ undo: { ops: [{ op: "restore", name: "alpha.md", version: 1 }] } })
    .mockRejectedValueOnce(new Error("boom"))
    .mockResolvedValueOnce({ undo: { ops: [] } });

  act(() => root.render(<Organizer groupId={2} docs={DOCS} onBack={() => {}} />));

  act(() => host.querySelector<HTMLButtonElement>('[data-doc="alpha.md"] .candidate')!.click());
  const discard = [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Remove")!;
  await act(async () => discard.click());

  const undo = host.querySelector<HTMLButtonElement>(".batch-undo button")!;
  await act(async () => undo.click());
  expect(actions.fail).toHaveBeenCalledTimes(1);
  expect(undo.disabled).toBe(false);

  await act(async () => undo.click());
  expect(api.libraryBatch).toHaveBeenCalledTimes(3);
  expect(host.querySelector(".batch-undo")).toBeNull();
});
