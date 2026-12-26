// @vitest-environment happy-dom
// The side panel: a thread's page with its steps and changes, the members in Headquarters, and what an older daemon
// does not say is left out.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { initI18n } from "../../i18n";
import { type Api, type Card } from "../../lib/api";
import * as focus from "../../lib/focus";
import { actions, getState } from "../../lib/store";
import { TaskDetail } from "../tasks/TaskDetail";
import { Panel } from "./Panel";

vi.mock("../../design", async (load) => ({ ...(await load<object>()), Icon: () => null }));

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
    messages: vi
      .fn()
      .mockResolvedValue([
        { id: 5, sender: "boss", kind: "chat", mentions: [], text: "Put it on one page", created_at: at },
      ]),
    updateWork: vi.fn().mockResolvedValue({}),
    diff: vi.fn().mockResolvedValue({ text: "" }),
  };
  Object.assign(getState(), { api: api as unknown as Api, groups, cards: { 2: cards }, members: {}, active: 2 });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  Object.assign(getState(), { changes: {}, taskDetail: null });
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
  // a step at work opens in place, with what was said about it
  expect(getState().taskDetail).toBeFalsy();
  expect(part("live")!.querySelector(".rp-livestep .rp-between")!.textContent).toContain("Put it on one page");
  expect(host.querySelector('[aria-current="page"]')).toBeNull();
  await click('[data-part="live"] .rp-link');
  expect(getState().taskDetail).toBe(10);
  // its row stays marked while that page is open
  const marked = [...host.querySelectorAll('.rp-row[aria-current="page"]')];
  expect(marked.map((x) => x.querySelector(".rp-title")!.textContent)).toEqual(["step 10"]);
  // one not begun, with nothing written on it, has nothing to open
  expect(part("next")!.querySelector<HTMLButtonElement>(".rp-row")!.disabled).toBe(true);
});

it("calls a card a step on its page in a thread, and a task elsewhere", async () => {
  Object.assign(getState(), { cards: { 2: cards, 9: [{ ...cards[0], group_id: 9 }] } });
  const page = async (group_id: number) => {
    const c = { ...cards[0], group_id } as unknown as Card;
    await act(async () => root.render(<TaskDetail key={group_id} card={c} />));
    return document.querySelector(".detail-page:not(.leaving)")!.textContent!;
  };
  const step = await page(2);
  expect(step).toContain("Step record");
  expect(step).toContain("Nobody has mentioned this step in the chat yet");
  expect(step).not.toMatch(/task/i);
  expect(await page(9)).toContain("Task record");
});

it("a thread waits for the boss with a word to them until they read it, one click from that message", async () => {
  const jump = vi.spyOn(focus, "goTo").mockResolvedValue();
  const to_boss = { message: 40, who: "bo", text: "Blue or green" };
  const at3 = group(3, { project: 1, work: { ...work, state: "idle", steps: { done: 0, total: 0 }, to_boss } });
  Object.assign(getState(), { groups: [...groups.slice(0, 2), at3], seen: { 3: 39 } });
  await show(3);
  expect(host.querySelector(".rp-top")!.textContent).toContain("Waiting for you");
  await click(".rp-state-ask");
  expect(jump).toHaveBeenCalledWith(3, 40);
  Object.assign(getState(), { seen: { 3: 40 } });
  await show(2);
  await show(3);
  expect(host.querySelector(".rp-top")!.textContent).not.toContain("Waiting for you");
  jump.mockRestore();
});

it("says that a step's member failed, there and in the thread, and lets that member try again", async () => {
  const bo = { id: 7, group_id: 2, name: "bo", title: "", engine: "claude", status: "error", activity: "" };
  const own = [
    card(20, "doing", { assignee: "bo" }),
    card(21, "todo", { assignee: "bo" }),
    card(22, "doing", { assignee: "bo", open: { kind: "finished", by: "bo", message: 1, at } }),
    card(23, "doing", { assignee: "mei" }),
  ];
  const at2 = { ...groups[1], failed: ["bo"] };
  const held = { ...work, steps: { done: 0, total: 4 }, state: "idle", holders: ["bo", "mei"] };
  api.runs = vi.fn().mockResolvedValue([{ status: "failed", error: "Signed out" }]);
  api.memberAction = vi.fn().mockResolvedValue({});
  const base = { members: { 2: [bo] }, cards: { 2: own } };
  Object.assign(getState(), { ...base, groups: [groups[0], { ...at2, work: held }] });
  await show(2);
  const rows = [...host.querySelectorAll(".rp-row")].map((r) => r.textContent!);
  expect(rows.filter((r) => r.includes("Failed"))).toEqual([expect.stringContaining("step 20")]);
  expect(host.querySelector(".is-stuck")!.textContent).toContain("step 20");
  expect(host.querySelector(".rp-top")!.textContent).toContain("Failed");
  expect(host.querySelector(".rp-failed")!.textContent).toContain("Bo: Signed out");
  await click(".rp-failed button");
  expect(api.memberAction).toHaveBeenCalledWith(2, "bo", "retry");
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

it("shows a project of an older computer, its threads no tasks, without what it does not say", async () => {
  api.facts.mockRejectedValue(new Error("404"));
  api.office = vi.fn().mockRejectedValue(new Error("404"));
  const member = { id: 1, group_id: 1, name: "mei", title: "", engine: "claude", status: "idle", role: "" };
  Object.assign(getState(), {
    groups: [group(1, { threads: true }), group(2, { project: 1 })],
    members: { 1: [member], 2: [{ ...member, group_id: 2 }] },
  });
  await show(1);
  expect(part("free")!.textContent).toBe("Free1Mei");
  await show(2);
  expect(part("steps")).not.toBeNull();
});

it("says in Headquarters what each member does anywhere in the project", async () => {
  const member = (name: string, group_id: number, more = {}) => ({
    ...{ id: group_id * 10 + name.length, group_id, name, title: "", engine: "claude", status: "idle", activity: "" },
    ...{ action: null, waiting: null, is_lead: false, role: "", ...more },
  });
  const edits = { status: "working", action: { kind: "edit", target: "src/a.ts", since: at } };
  const asks = { waiting: { kind: "boss", what: "Which colour?", since: at, until: null, card: null } };
  const names = ["mei", "jun", "theo", "bo"];
  let read = (_: unknown[]) => {};
  api.office = vi.fn(() => new Promise((r) => (read = r)));
  api.runs = vi.fn().mockResolvedValue([{ status: "failed", error: "Signed out" }]);
  api.asks = vi.fn().mockResolvedValue([]);
  Object.assign(getState(), { members: { 1: names.map((n) => member(n, 1)) } });
  await show(1);
  expect(part("free")).toBeNull(); // (not known yet)
  await act(async () =>
    read([
      ...names.map((n) => member(n, 1)),
      member("mei", 2, edits),
      member("jun", 3, asks),
      member("theo", 3),
      member("bo", 3, { status: "error" }),
    ]),
  );
  expect(part("ask")!.textContent).toContain("JunWhich colour?");
  expect(part("work")!.textContent).toContain("In progress1Mei");
  expect(part("work")!.textContent).toContain("a.ts");
  expect(part("stuck")!.textContent).toContain("BoSigned out");
  expect(part("free")!.textContent).toBe("Free1Theo");
  const open = vi.spyOn(actions, "open").mockResolvedValue(undefined);
  await click('[data-part="work"] .rp-row');
  expect(open).toHaveBeenCalledWith(2);
  open.mockRestore();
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
