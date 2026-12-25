// @vitest-environment happy-dom
// The new look's side panel: a thread's page with its steps and changes, today's panel without the switch, and what
// an older daemon does not say is left out.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { initI18n } from "../../i18n";
import { type Api } from "../../lib/api";
import { setPref } from "../../lib/prefs";
import { getState } from "../../lib/store";
import { Panel } from "./Panel";

vi.mock("../../design", async (load) => ({ ...(await load<object>()), Icon: () => null }));
vi.mock("./MemberList", () => ({ MemberList: () => <p data-members /> }));
vi.mock("./TabPane", () => ({ TabPane: () => null }));

const at = "2026-01-15T10:00:00Z";
const group = (id: number, more = {}) => ({ id, name: `t${id}`, title: `t${id}`, cwd: "/x", created_at: at, ...more });
const work = { goal: "One page", owner: "mei", state: "working", since: at, note: null, after: [], waiting_on: [] };
const groups = [
  group(1, { threads: true, thread_tasks: true }),
  group(2, { project: 1, work: { ...work, steps: { done: 1, total: 3 } } }),
  group(3, { project: 1, work: { ...work, goal: "Other", state: "idle", steps: { done: 0, total: 0 } } }),
];
const card = (id: number, status: string, more = {}) => ({
  id,
  group_id: 2,
  title: `step ${id}`,
  body: "",
  status,
  flags: [],
  assignee: null,
  created_at: at,
  updated_at: at,
  ...more,
});
const cards = [
  card(10, "doing", { children: [11] }),
  card(11, "doing", { parent: 10 }),
  card(12, "todo", { waiting_on: [11] }),
  card(13, "done"),
];
const file = (path: string) => ({ path, status: "M", added: 2, removed: 1 });
const roots = [
  { path: "/x", name: "x", kind: "repo", branch: "main", base: null, files: [], ahead: [], recent: [] },
  { path: "/w", name: "x", kind: "worktree", branch: "b", base: "main", files: [], ahead: [], recent: [] },
].map((r, i) => (i ? { ...r, card: 11, thread: 2, files: ["a", "b", "c", "d", "e", "f", "g/h"].map(file) } : r));
const facts = [
  {
    card: 13,
    moment: "done",
    by: "mei",
    at,
    since: { base: "main", commits: [{ id: "abcd", subject: "s" }], files: [{ path: "old.ts", added: 5, removed: 0 }] },
    checks: [{ member: "mei", what: "pnpm test", at, took: 1, code: 0 }],
  },
];

let host: HTMLDivElement;
let root: Root;
let api: Record<string, ReturnType<typeof vi.fn>>;
beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  await initI18n("en");
  api = {
    facts: vi.fn().mockResolvedValue(facts),
    changes: vi.fn().mockResolvedValue({ roots, placed: true }),
    messages: vi.fn().mockResolvedValue([{ id: 5, sender: "boss", kind: "chat", text: "Put it on one page" }]),
    updateWork: vi.fn().mockResolvedValue({}),
    diff: vi.fn().mockResolvedValue({ text: "" }),
  };
  Object.assign(getState(), { api: api as unknown as Api, groups, cards: { 2: cards }, members: {}, active: 2 });
  setPref("newLook", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  setPref("newLook", false);
  Object.assign(getState(), { changes: {}, changesSeq: {}, taskDetail: null });
});
const show = (id: number) => act(async () => root.render(<Panel groupId={id} />));
const part = (name: string) => host.querySelector(`[data-part="${name}"]`);
const click = (selector: string) => act(async () => host.querySelector<HTMLElement>(selector)!.click());

it("shows a thread's goal, steps, proof and files on one page", async () => {
  await show(2);
  expect(host.querySelector(".rp-top")!.textContent).toBe("In progress1 of 3 steps");
  expect(host.querySelector(".rp-goal")!.textContent).toBe("One page");
  expect(part("live")!.querySelector(".rp-children")!.textContent).toContain("step 11");
  expect(part("next")!.textContent).toContain("Waits for “step 11”");
  expect(part("steps")!.textContent).toContain("1 finished");
  await click('[data-part="steps"] .rp-foldline');
  expect(part("steps")!.textContent).toContain("1 file· 1 check passed");
  expect(part("changes")!.textContent).toContain("8 files");
  expect(part("changes")!.textContent).toContain("2 more");
  await click(".rp-goal");
  expect(host.textContent).toContain("Put it on one page");
  await click(".rp-goal");
  await click('[data-part="live"] .rp-row');
  expect(getState().taskDetail).toBe(10);
});

it("keeps what was unfolded and where it was scrolled to while another thread is shown", async () => {
  await show(2);
  await click(".rp-goal");
  const scroll = host.querySelector<HTMLElement>(".rp-scroll")!;
  act(() => {
    scroll.scrollTop = 40;
    scroll.dispatchEvent(new Event("scroll"));
  });
  await show(3);
  expect(host.querySelector(".rp-goal")!.getAttribute("aria-expanded")).toBe("false");
  expect(scroll.scrollTop).toBe(0);
  expect(part("changes")).toBeNull();
  await show(2);
  expect(host.querySelector(".rp-goal")!.getAttribute("aria-expanded")).toBe("true");
  expect(scroll.scrollTop).toBe(40);
});

it("claims no changes and no proof where the daemon does not say whose they are", async () => {
  api.facts.mockRejectedValue(new Error("404"));
  api.changes.mockResolvedValue({ roots });
  await show(2);
  expect(part("changes")).toBeNull();
  expect(part("steps")!.textContent).not.toContain("file");
  expect(part("live")).not.toBeNull();
});

it("leaves today's panel to the main chat and to everyone without the switch", async () => {
  await show(1);
  expect(host.querySelector(".rp")).toBeNull();
  setPref("newLook", false);
  await show(2);
  expect(host.querySelector(".rp")).toBeNull();
  expect(host.querySelector("[data-members]")).not.toBeNull();
});

it("saves a changed goal", async () => {
  await show(2);
  await click(".rp-goalline .tool");
  const field = host.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, "Two pages");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }));
  });
  expect(api.updateWork).toHaveBeenCalledWith(2, { goal: "Two pages" });
});
