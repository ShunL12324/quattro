// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { initI18n } from "../../i18n";
import { type ChangeRoot, sibling } from "../../lib/api";
import { ChangesList } from "./ChangesList";

const state = vi.hoisted(() => ({ api: {}, changes: {} as object }));
vi.mock("../../design", () => ({ Icon: () => null }));
vi.mock("../../lib/store", () => ({
  EMPTY: [],
  useStore: (pick: (s: unknown) => unknown) => pick(state),
  groupChanges: () => state.changes,
  actions: { fail: vi.fn() },
}));

const at = (branch: string, more: Partial<ChangeRoot> = {}): ChangeRoot => ({
  path: `/w/${branch}`,
  name: branch,
  kind: "worktree",
  branch,
  base: "main",
  files: [{ path: `${branch}.ts`, status: "M", added: 1, removed: 0 }],
  ahead: [],
  recent: [],
  ...more,
});
const roots = [
  at("main", { kind: "repo", base: null }),
  at("q/5-header", { card: 5, thread: 2 }),
  at("q/6-footer", { card: 6, thread: 3 }),
  at("q/7-notes", { card: 7 }),
];
const all = roots.map((r) => r.branch);

let root: Root;
let host: HTMLElement;
beforeAll(() => initI18n("en"));
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

/** The branches listed, and the quiet lines under them. */
function list(changes: object, thread?: number, groupId = 1) {
  state.changes = { roots, placed: true, hidden: 0, partial: false, ...changes };
  act(() => root.render(<ChangesList groupId={groupId} thread={thread} />));
  const texts = (of: string) => [...host.querySelectorAll(of)].map((e) => e.textContent);
  return { branches: texts(".branch-caption > b"), notes: texts(".changes-note").length };
}

it("lists a thread's own branches, or the whole project's", () => {
  expect(list({ hidden: 4 }, 2)).toEqual({ branches: ["q/5-header"], notes: 0 });
  expect(list({ hidden: 4 })).toEqual({ branches: all, notes: 1 });
});

it("knows the thread of a paired computer by the app's key", () => {
  const project = -1_000_001;
  expect(list({}, sibling(project, 3), project).branches).toEqual(["q/6-footer"]);
});

it("says in one line that a thread has no branch, once all are read", () => {
  expect(list({}, 9)).toEqual({ branches: [], notes: 1 });
  expect(host.querySelector(".changes-note")?.textContent).toBe("No changes in this thread yet.");
  list({ partial: true }, 9);
  expect(host.textContent).not.toContain("No changes in this thread");
});

it("lists everything where an older daemon does not say whose the branches are", () => {
  expect(list({ placed: false }, 2).branches).toEqual(all);
});
