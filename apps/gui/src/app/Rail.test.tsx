// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { Group } from "../lib/api";
import { Rail } from "./Rail";

const store = vi.hoisted(() => ({ state: {} }));
const loadMembers = vi.hoisted(() => vi.fn());
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (k: string) => k }) }));
vi.mock("../lib/store", () => ({
  useStore: (select: (s: unknown) => unknown) => select(store.state),
  getState: () => store.state,
  threadToOpen: (id: number) => id,
  liveKey: (thread: number, member: string) => `${thread}:${member}`,
  actions: { loadMembers },
}));
vi.mock("../design", () => ({ Avatar: () => null, GroupMark: () => null, Icon: () => null }));
vi.mock("../lib/updater", () => ({ useUpdate: () => ({ kind: "idle" }), installUpdate: vi.fn() }));
vi.mock("../features/quota/Quota", () => ({ QuotaChip: () => null }));
vi.mock("./PauseRow", () => ({ PauseRow: () => null }));
vi.mock("./SwitchRow", () => ({ SwitchRow: () => null }));
vi.mock("./Palette", () => ({ Palette: () => null }));

const project = { id: 1, name: "app", threads: true, last_message_id: 10, last_mention_id: 10 } as Group;
const thread = (id: number, over: Partial<Group> = {}) =>
  ({ id, project: 1, name: `app ${id}`, title: `t${id}`, last_message_id: 20, last_mention_id: 20, ...over }) as Group;
const other = { id: 9, name: "other" } as Group;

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

/** What the project's row shows at its end, with another project open. */
function badge(threads: Group[], seen: Record<number, number>, unread: Record<number, number> = {}) {
  store.state = {
    api: null,
    groups: [project, ...threads, other],
    groupsLoaded: true,
    active: other.id,
    schedulesOpen: false,
    schedules: [],
    seen,
    unread,
    hosts: [],
  };
  act(() => root.render(<Rail onOpenInbox={() => {}} />));
  return host.querySelector('[data-group="1"] .pill')?.textContent ?? "";
}

it("keeps the @ while a message to the boss is unread in the project or an open thread of it", () => {
  expect(badge([thread(2)], { 1: 9, 2: 20 }, { 1: 1 })).toBe("@");
  expect(badge([thread(2)], { 1: 10, 2: 19 }, { 2: 1 })).toBe("@");
  expect(badge([thread(2)], { 1: 10, 2: 20 })).toBe("");
});

it("counts a failure only the boss can repair with the questions, and reads why somebody failed where it is not known", () => {
  const count = (activity?: string) => {
    store.state = {
      ...{ api: null, groupsLoaded: true, active: other.id, schedulesOpen: false, schedules: [] },
      ...{ seen: {}, unread: {}, hosts: [], messages: {}, retrying: {} },
      groups: [project, thread(2, { waiting: 2 }), thread(3, { failed: ["dawei"] }), other],
      members: activity === undefined ? {} : { 3: [{ name: "dawei", engine: "agy", status: "error", activity }] },
    };
    act(() => root.render(<Rail onOpenInbox={() => {}} />));
    return host.querySelector(".inbox .counter")?.textContent;
  };
  expect(count()).toBe("2");
  expect(loadMembers).toHaveBeenCalledWith([3]);
  expect(count("agy session/new: Authentication required")).toBe("3");
  expect(count("API Error: 502")).toBe("2");
});

it("shows nothing for what was left unread in a finished thread", () => {
  const closed_at = "2026-12-27T00:00:00Z";
  expect(badge([thread(2, { closed_at })], { 1: 10, 2: 19 }, { 2: 1 })).toBe("");
  // an open one beside it still counts
  expect(badge([thread(2, { closed_at }), thread(3)], { 1: 10 }, { 2: 1, 3: 4 })).toBe("@");
});

it("slides the rail highlight by root project when switching from an open thread to another project", () => {
  const calls: { el: Element; keyframes: unknown }[] = [];
  const orig = HTMLElement.prototype.animate;
  HTMLElement.prototype.animate = function (keyframes) {
    calls.push({ el: this, keyframes });
    return { effect: {} } as unknown as Animation;
  };
  try {
    store.state = {
      api: null,
      groups: [project, thread(2), other],
      groupsLoaded: true,
      active: 2,
      schedulesOpen: false,
      schedules: [],
      seen: {},
      unread: {},
      hosts: [],
    };
    act(() => root.render(<Rail onOpenInbox={() => {}} />));
    calls.length = 0;

    // Switching threads within the same project does not slide the rail.
    store.state = { ...store.state, active: 1 };
    act(() => root.render(<Rail onOpenInbox={() => {}} />));
    expect(calls).toHaveLength(0);

    // Switching from thread 2 back to another project slides the rail indicator onto `other`.
    store.state = { ...store.state, active: 2 };
    act(() => root.render(<Rail onOpenInbox={() => {}} />));
    store.state = { ...store.state, active: other.id };
    act(() => root.render(<Rail onOpenInbox={() => {}} />));
    expect(calls).toHaveLength(1);
    expect(calls[0].el.getAttribute("data-group")).toBe(String(other.id));
  } finally {
    HTMLElement.prototype.animate = orig;
  }
});

it("gives Search, Decisions and Schedules accessible names and tooltips when the rail collapses", () => {
  store.state = {
    api: null,
    groups: [project, { ...thread(2), waiting: 2 }, other],
    groupsLoaded: true,
    active: 1,
    schedulesOpen: false,
    schedules: [{ id: 1, due_at: "2027-01-02T09:00:00Z" }],
    seen: {},
    unread: {},
    hosts: [],
  };
  act(() => root.render(<Rail onOpenInbox={() => {}} />));

  const search = host.querySelector<HTMLButtonElement>(".search-trigger")!;
  const inbox = host.querySelector<HTMLButtonElement>(".inbox")!;
  const schedules = host.querySelector<HTMLButtonElement>(".rail-schedules")!;

  expect(search.getAttribute("aria-label")).toBe("rail.search");
  expect(search.hasAttribute("data-tip")).toBe(true);
  expect(search.getAttribute("aria-description")).toBe("rail.searchKeys");

  expect(inbox.getAttribute("aria-label")).toBe("rail.inbox · rail.needYou");
  expect(inbox.hasAttribute("data-tip")).toBe(true);
  expect(inbox.getAttribute("aria-description")).toBe("rail.inbox · rail.needYou");

  expect(schedules.getAttribute("aria-label")).toBe("rail.schedules");
  expect(schedules.hasAttribute("data-tip")).toBe(true);
  expect(schedules.getAttribute("aria-description")).toBe("rail.schedules");
});
