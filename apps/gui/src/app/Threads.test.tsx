// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { Group } from "../lib/api";
import { ThreadList } from "./Threads";

const store = vi.hoisted((): { state: Record<string, unknown> } => ({ state: {} }));
vi.mock("../lib/store", () => ({
  useStore: (select: (s: unknown) => unknown) => select(store.state),
  useTeam: () => [],
  getState: () => store.state,
  actions: {},
}));
vi.mock("../design", () => ({ Icon: () => null }));
vi.mock("../features/runs/format", () => ({ useLastRun: () => undefined }));

const project = { id: 1, name: "app", threads: true } as Group;
const thread = (id: number, over: Partial<Group> = {}) =>
  ({ id, project: 1, name: `app ${id}`, title: `t${id}`, last_at: `2026-12-27T0${id}:00:00Z`, ...over }) as Group;

let root: Root;
let host: HTMLElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

/** The rows of each part from the top, and how many the line of the closed ones counts. */
function show(threads: Group[], more: Record<string, unknown> = {}) {
  store.state = { groups: [project, ...threads], active: 1, unread: {}, drafts: {}, asks: {}, seen: {}, ...more };
  act(() => root.render(<ThreadList project={1} onFinished={() => {}} />));
  const rows = (part: string) =>
    [...host.querySelectorAll(`[data-part="${part}"] .thread-row`)].map((r) => r.getAttribute("data-group")).join(" ");
  const closed = /\d+/.exec(host.querySelector('[data-part="closed"] .quiet-line')?.textContent ?? "")?.[0] ?? 0;
  return `${rows("needs")} | ${rows("open")} | ${closed}`;
}
const pointer = (type: "pointerover" | "pointerout") =>
  act(() => void host.querySelector(".thread-list")!.dispatchEvent(new PointerEvent(type, { bubbles: true })));

it("moves a thread between open and closed at once, also with the pointer over the list", () => {
  expect(show([thread(2), thread(3)])).toBe(" | 3 2 | 0");
  pointer("pointerover");
  // a message alone does not move a row away from under the pointer
  expect(show([thread(2, { last_at: "2026-12-27T09:00:00Z" }), thread(3)])).toBe(" | 3 2 | 0");
  expect(show([thread(2), thread(3, { closed_at: "2026-12-27T10:00:00Z" })])).toBe(" | 2 | 1");
  expect(show([thread(2), thread(3)])).toBe(" | 3 2 | 0");
});

const work = { state: "idle", owner: "kai", holders: [], waiting_on: [], after: [] };
const said = { ...work, to_boss: { message: 40, who: "kai", text: "Done" } };
const has = (id: number, w: object, over: Partial<Group> = {}) => thread(id, { work: w as Group["work"], ...over });

it("shows what needs the boss above the open threads, and no such part without one", () => {
  expect(show([has(2, said), thread(3)])).toBe("2 | 3 | 0");
  expect([...host.querySelectorAll("section")].map((s) => s.dataset.part)).toEqual(["needs", "open"]);
  expect(show([thread(2), thread(3)])).toBe(" | 3 2 | 0");
  expect([...host.querySelectorAll("section")].map((s) => s.dataset.part)).toEqual(["open"]);
});

it("leaves a thread in its place while the boss reads it, and moves it when they go to another", () => {
  const threads = [has(2, said), thread(3)];
  const read = { seen: { 2: 40 } };
  expect(show(threads)).toBe("2 | 3 | 0");
  expect(show(threads, { active: 2, ...read })).toBe("2 | 3 | 0");
  expect(show(threads, { active: 3, ...read })).toBe(" | 3 2 | 0");
  // read before: opened again it stays among the open ones
  expect(show(threads, { active: 2, ...read })).toBe(" | 3 2 | 0");
});

it("moves an answered thread at once, but not from under the pointer", () => {
  const asks = has(2, { ...work, state: "asks" }, { waiting: 1 });
  const answered = has(2, { ...work, state: "asks" }, { waiting: 0 });
  expect(show([asks, thread(3)], { active: 2 })).toBe("2 | 3 | 0");
  expect(show([answered, thread(3)], { active: 2 })).toBe(" | 3 2 | 0");
  expect(show([asks, thread(3)], { active: 2 })).toBe("2 | 3 | 0");
  pointer("pointerover");
  expect(show([answered, thread(3)], { active: 2 })).toBe("2 | 3 | 0");
  pointer("pointerout");
  expect(show([answered, thread(3)], { active: 2 })).toBe(" | 3 2 | 0");
});
