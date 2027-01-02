// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

import i18n, { initI18n } from "../i18n";
import type { Group } from "../lib/api";
import { partOf } from "../lib/threads";
import { ChatMenu, ThreadHeading, ThreadList } from "./Threads";

const store = vi.hoisted((): { state: Record<string, unknown> } => ({ state: {} }));
const findOpen = vi.hoisted(() => vi.fn());
const slimMatch = vi.hoisted((): { value: boolean } => ({ value: false }));
const loadAsks = vi.hoisted(() => vi.fn());
const lastRun = vi.hoisted((): { value: { engine: string; error: string } | undefined } => ({ value: undefined }));

vi.mock("../lib/store", () => ({
  useStore: (select: (s: unknown) => unknown) => select(store.state),
  useTeam: () => [],
  getState: () => store.state,
  liveKey: () => "",
  lastReadOf: (s: { read: unknown }) => s.read,
  actions: { loadAsks, open: vi.fn(), fork: vi.fn(), newThread: vi.fn() },
}));
vi.mock("../design", () => ({
  Icon: ({ name }: { name: string }) => <span data-icon={name} />,
}));
vi.mock("../features/runs/format", () => ({ useLastRun: () => lastRun.value }));
vi.mock("../features/chat/chatFind", () => ({ chatFind: { open: findOpen } }));
vi.mock("../ui/useMediaQuery", () => ({
  NO_THREAD_COLUMN: "(max-width: 840px)",
  useMediaQuery: () => slimMatch.value,
}));

const project = { id: 1, name: "app", threads: true } as Group;
const thread = (id: number, over: Partial<Group> = {}) =>
  ({ id, project: 1, name: `app ${id}`, title: `t${id}`, last_at: `2026-12-27T0${id}:00:00Z`, ...over }) as Group;

let root: Root;
let host: HTMLElement;
beforeAll(async () => {
  await initI18n("en");
});
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  findOpen.mockReset();
  slimMatch.value = false;
  lastRun.value = undefined;
  await i18n.changeLanguage("en");
  const openPopovers = new WeakSet<Element>();
  const proto = HTMLElement.prototype as HTMLElement & { showPopover: () => void; hidePopover: () => void };
  proto.showPopover = function () {
    openPopovers.add(this);
  };
  proto.hidePopover = function () {
    openPopovers.delete(this);
  };
  const origMatches = Element.prototype.matches;
  vi.spyOn(Element.prototype, "matches").mockImplementation(function (this: Element, sel: string) {
    if (sel === ":popover-open") return openPopovers.has(this);
    return origMatches.call(this, sel);
  });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const blank = { active: 1, unread: {}, drafts: {}, asks: {}, stay: null };
const lastRead = (seen: Record<number, number> = {}) => ({
  seen,
  closings: { since: { 0: "2026-12-27T08:00:00Z" }, read: {} },
});

/** The rows of each part from the top, and how many the line of the closed ones counts. */
function show(threads: Group[], more: Record<string, unknown> = {}) {
  store.state = { groups: [project, ...threads], ...blank, read: lastRead(), ...more };
  act(() => root.render(<ThreadList project={1} onFinished={() => {}} />));
  const rows = (part: string) =>
    [...host.querySelectorAll(`[data-part="${part}"] .thread-row`)].map((r) => r.getAttribute("data-group")).join(" ");
  const closed = /\d+/.exec(host.querySelector('[data-part="closed"] .quiet-line')?.textContent ?? "")?.[0] ?? 0;
  return `${["needs", "result", "moving", "quiet"].map(rows).join(" | ")} | ${closed}`;
}
const pointer = (type: "pointerover" | "pointerout") =>
  act(() => void host.querySelector(".thread-list")!.dispatchEvent(new PointerEvent(type, { bubbles: true })));

it("moves a thread between open and closed at once, also with the pointer over the list", () => {
  expect(show([thread(2), thread(3)])).toBe(" |  |  | 3 2 | 0");
  pointer("pointerover");
  // a message alone does not move a row away from under the pointer
  expect(show([thread(2, { last_at: "2026-12-27T09:00:00Z" }), thread(3)])).toBe(" |  |  | 3 2 | 0");
  expect(show([thread(2), thread(3, { closed_at: "2026-12-27T10:00:00Z" })])).toBe(" |  |  | 2 | 1");
  expect(show([thread(2), thread(3)])).toBe(" |  |  | 3 2 | 0");
});

const work = { state: "idle", owner: "kai", holders: [], waiting_on: [], after: [] };
const said = { ...work, to_boss: { message: 40, who: "kai", text: "Done" } };
const has = (id: number, w: object, over: Partial<Group> = {}) => thread(id, { work: w as Group["work"], ...over });

it("shows what needs the boss above the others, and no such part without one", () => {
  expect(show([has(2, said), thread(3)])).toBe("2 |  |  | 3 | 0");
  expect([...host.querySelectorAll("section")].map((s) => s.dataset.part)).toEqual(["needs", "quiet"]);
  expect(show([thread(2), thread(3)])).toBe(" |  |  | 3 2 | 0");
  expect([...host.querySelectorAll("section")].map((s) => s.dataset.part)).toEqual(["quiet"]);
});

const reached = { text: "Both prices show in the cart", message: 40, by: "kai", at: "2026-12-27T09:00:00Z" };
const last = { who: "kai", text: "Anything else?" };

it("has a new result of its own, with what came out as its line, until the boss has left the thread", () => {
  const open = has(2, { ...work, reached, to_boss: said.to_boss }, { last_line: last });
  const closed = thread(3, { closed_at: "2026-12-27T10:00:00Z", result: "Live since Monday" });
  const old = thread(4, { closed_at: "2026-12-27T07:00:00Z", result: "Long ago" });
  const threads = [open, closed, old, thread(5, { last_line: last })];
  const more = { unread: { 2: 1, 5: 4 }, drafts: { 2: { text: "And now" } } };
  expect(show(threads, more)).toBe(" | 3 2 |  | 5 | 1");
  const line = (id: number) => host.querySelector(`[data-group="${id}"] .thread-preview`)?.textContent;
  expect([line(2), line(3)]).toEqual(["Both prices show in the cart1", "Live since Monday"]);
  expect(host.querySelectorAll('[data-part="result"] .thread-done-mark').length).toBe(2);
  // nothing is asked there
  expect(host.querySelector('[data-part="result"] .thread-indicator')).toBeNull();
  const stay = { id: 2, seen: 0, part: partOf(open, lastRead()) };
  expect(show(threads, { active: 2, stay })).toBe(" | 3 2 |  | 5 | 1");
  expect(line(2)).toBe("Both prices show in the cart");
  expect(show(threads, { read: lastRead({ 2: 40 }) })).toBe(" | 3 |  | 5 2 | 1");
});

it("says what the boss answered without the letter of the option", () => {
  show([thread(2, { last_line: { who: "boss", text: "A: Yes" } })]);
  expect(host.querySelector(".thread-preview")?.textContent).toBe("You: Yes");
});

it("reads the question of a thread nobody opened yet, and a draft does not cover it", () => {
  const asks = has(2, { ...work, state: "asks" }, { waiting: 1, last_line: last });
  loadAsks.mockReset();
  show([asks, thread(3)]);
  expect(loadAsks).toHaveBeenCalledExactlyOnceWith([2]);
  const ask = { id: 10, text: "@boss see below", ask: { prompt: "The bank keeps 0.30. Who pays the fee?" } };
  show([asks], { asks: { 2: [ask] }, drafts: { 2: { text: "We do" } } });
  expect(host.querySelector(".thread-preview")?.textContent).toBe("Who pays the fee?");
});

it("moves an answered thread at once, but not from under the pointer", () => {
  const asks = has(2, { ...work, state: "asks" }, { waiting: 1 });
  const answered = has(2, { ...work, state: "asks" }, { waiting: 0 });
  expect(show([asks, thread(3)], { active: 2 })).toBe("2 |  |  | 3 | 0");
  expect(show([answered, thread(3)], { active: 2 })).toBe(" |  |  | 3 2 | 0");
  expect(show([asks, thread(3)], { active: 2 })).toBe("2 |  |  | 3 | 0");
  pointer("pointerover");
  expect(show([answered, thread(3)], { active: 2 })).toBe("2 |  |  | 3 | 0");
  pointer("pointerout");
  expect(show([answered, thread(3)], { active: 2 })).toBe(" |  |  | 3 2 | 0");
});

it("puts distinct state marks beside the time on line one and full preview on line two", () => {
  const tAsk = has(2, { ...work, state: "asks" }, { waiting: 2 });
  const tMention = has(3, said);
  const tFailed = has(4, { ...work, state: "stopped" }, { failed: ["kai"] });
  const tBlocked = has(5, { ...work, state: "idle", blocked: "Waiting for carrier data" });
  const tWorking = has(6, { ...work, state: "working" });
  const tIdle = thread(7, { last_line: { who: "kai", text: "Finished cart" } });
  show([tAsk, tMention, tFailed, tBlocked, tWorking, tIdle], {
    asks: { 2: [{ id: 10, text: "Who pays the refund fee?" }] },
    unread: { 7: 3 },
    drafts: { 6: { text: "Draft reply" } },
  });

  const row = (id: number) => host.querySelector<HTMLElement>(`.thread-row[data-group="${id}"]`)!;
  expect(row(2).dataset.state).toBe("ask");
  expect(row(2).querySelector(".thread-subject .thread-indicator")?.textContent).toBe("Waiting for you");
  expect(row(2).querySelector(".thread-preview")?.textContent).toContain("Who pays the refund fee?");
  expect(row(2).querySelector(".thread-preview .thread-call")?.textContent).toBe("2");

  expect(row(3).dataset.state).toBe("mention");
  expect(row(3).querySelector(".thread-subject .thread-indicator")?.textContent).toBe("Waiting for you");
  expect(row(3).querySelector(".thread-preview")?.textContent).toContain("Done");

  expect(row(4).dataset.state).toBe("failed");
  expect(row(4).querySelector('.thread-subject .thread-indicator [data-icon="error"]')).not.toBeNull();

  expect(row(5).dataset.state).toBe("blocked");
  expect(row(5).querySelector('.thread-subject .thread-indicator [data-icon="stage-blocked"]')).not.toBeNull();
  expect(row(5).querySelector(".thread-preview")?.textContent).toContain("Waiting for carrier data");

  expect(row(6).dataset.state).toBe("working");
  expect(row(6).hasAttribute("data-draft")).toBe(true);
  expect(row(6).querySelector(".thread-subject .thread-indicator")?.textContent).toBe("1 at work");
  expect(row(6).querySelector(".thread-preview")?.textContent).toContain("Draft reply");

  expect(row(7).dataset.state).toBe("idle");
  expect(row(7).classList.contains("unread")).toBe(true);
  expect(row(7).querySelector(".thread-subject .thread-indicator")).toBeNull();
  expect(row(7).querySelector(".thread-preview .thread-new")?.textContent).toBe("3");
});

it("keeps closed check mark, inline rename preview and thread menu wording", () => {
  const closed = thread(2, { closed_at: "2026-12-27T10:00:00Z", result: "Shipped" });
  const open = thread(3, { last_line: { who: "kai", text: "Checking logs" } });
  show([closed, open], { active: 2 });

  const closedRow = host.querySelector<HTMLElement>('.thread-row[data-group="2"]')!;
  expect(closedRow.querySelector(".thread-done-mark")).not.toBeNull();

  const openRow = host.querySelector<HTMLElement>('.thread-row[data-group="3"]')!;
  act(() => {
    openRow.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 40 }));
  });
  const menuText = host.querySelector(".action-pop")?.textContent ?? "";
  expect(menuText).toContain("Start a thread from this chat");
  expect(menuText).toContain("Rename");
  expect(menuText).toContain("Close thread");

  act(() => {
    openRow.dispatchEvent(new KeyboardEvent("keydown", { key: "F2", bubbles: true }));
  });
  expect(host.querySelector(".thread-list .rename input")).not.toBeNull();
  expect(host.querySelector(".thread-list .rename .thread-preview")?.textContent).toContain("Checking logs");
});

it("renders one title in wide mode without a Main breadcrumb, and a popover button at 840px", () => {
  const open = thread(2, { title: "Checkout on one page" });
  store.state = { groups: [project, open], ...blank, read: lastRead(), active: 2 };
  act(() => root.render(<ThreadHeading group={open} />));
  expect(host.querySelector(".hq-back")).toBeNull();
  expect(host.querySelector("h2.conversation-title")?.textContent).toBe("Checkout on one page");
  expect(host.querySelector("h2.conversation-title button")).toBeNull();

  slimMatch.value = true;
  act(() => root.render(<ThreadHeading group={open} />));
  const btn = host.querySelector<HTMLButtonElement>("h2.conversation-title.thread-heading > button");
  expect(btn).not.toBeNull();
  expect(btn?.getAttribute("popovertarget")).toBe("thread-pop");
  expect(btn?.getAttribute("aria-label")).toBe("app · Checkout on one page");
});

it("shows a direct search button when search is the only chat action, and a menu when more exist", () => {
  const open = thread(2, { title: "Checkout on one page" });
  store.state = { groups: [project, open], ...blank, read: lastRead(), active: 1 };

  act(() => root.render(<ChatMenu group={project} onRename={() => {}} />));
  const direct = host.querySelector<HTMLButtonElement>(".head-more > button")!;
  expect(direct.getAttribute("aria-haspopup")).toBeNull();
  expect(direct.getAttribute("aria-label")).toBe("Search in this chat");
  expect(direct.querySelector('[data-icon="search"]')).not.toBeNull();
  act(() => direct.click());
  expect(findOpen).toHaveBeenCalledWith(1);

  act(() => root.render(<ChatMenu group={open} onRename={() => {}} />));
  const more = host.querySelector<HTMLButtonElement>(".head-more > button")!;
  expect(more.getAttribute("aria-haspopup")).toBe("menu");
  expect(more.getAttribute("aria-label")).toBe("More");
});

it("shows clean failure text without raw backticks in the thread list", () => {
  lastRun.value = { engine: "codex", error: "No model `gpt-9`, choose another one." };
  const failed = has(2, { ...work, owner: "ravi" }, { failed: ["ravi"] });
  show([failed]);
  const line = host.querySelector('.thread-row[data-group="2"] .thread-preview')?.textContent ?? "";
  expect(line).toBe("No model gpt-9, choose another one.");
});

it("says what is to be repaired in the words Decisions has for it", () => {
  lastRun.value = { engine: "agy", error: "agy session/new: Authentication required" };
  show([has(2, { ...work, owner: "ravi" }, { failed: ["ravi"] })]);
  expect(host.querySelector('.thread-row[data-group="2"] .thread-preview')?.textContent).toBe(
    "Antigravity is not signed in",
  );
});

it("keeps a thread with an auto-retrying member under In progress in ordinary grey, not Need you", () => {
  const today = new Date();
  today.setHours(14, 35, 0, 0);
  const at = today.toISOString();
  const ownerWaiting = has(2, { ...work, owner: "kai" }, { failed: [], retrying: [{ name: "kai", at }] });
  const helperWaiting = has(3, { ...work, owner: "kai" }, { failed: [], retrying: [{ name: "mira", at }] });
  expect(show([ownerWaiting, helperWaiting])).toBe(" |  | 3 2 |  | 0");

  const row2 = host.querySelector<HTMLElement>('.thread-row[data-group="2"]')!;
  expect(row2.dataset.state).toBe("idle");
  expect(row2.querySelector('.thread-indicator [data-icon="error"]')).toBeNull();
  expect(row2.querySelector(".thread-preview")?.textContent).toBe("Tries again at 14:35");

  const row3 = host.querySelector<HTMLElement>('.thread-row[data-group="3"]')!;
  expect(row3.dataset.state).toBe("idle");
  expect(row3.querySelector(".thread-preview")?.textContent).toBe("Mira: Tries again at 14:35");
});
