import { describe, expect, it } from "vitest";

import i18n from "../i18n";
import { type Group, groupRef, type ThreadState, type ThreadWork } from "./api";
import {
  arrange,
  draftThread,
  goalLine,
  sameThreads,
  type Seen,
  several,
  standingOf,
  stateOf,
  takesWork,
  threadsOn,
  threadTitle,
  toBossOf,
} from "./threads";

const main = { id: 1, name: "app", created_at: "2026-12-24T08:00:00Z", threads: true } as Group;
const thread = (id: number, at: string, over: Partial<Group> = {}) =>
  ({ id, project: 1, name: `app ${id}`, title: `t${id}`, created_at: at, last_at: at, ...over }) as Group;

const says = (state: ThreadState, more: Partial<ThreadWork> = {}) => ({
  work: { state, owner: "kai", holders: [], waiting_on: [], after: [], ...more } as unknown as ThreadWork,
});
const word = { to_boss: { message: 40, who: "kai", text: "Blue or green" } };
const parts = (list: Group[], seen: Seen = {}, reading?: number) =>
  arrange(list, seen, reading).map((r) => `${r.id} ${r.part}`);

it("the list has what needs the boss, then the open and the closed threads, the latest first in each", () => {
  const list = [
    thread(2, "2026-12-24T09:00:00Z", { waiting: 1 }),
    thread(3, "2026-12-24T10:00:00Z"),
    thread(4, "2026-12-24T11:00:00Z", { closed_at: "2026-12-24T12:00:00Z" }),
    thread(5, "2026-12-24T09:10:00Z", { at_work: ["kai"], origin: { thread: 2, message: 10 } }),
    thread(6, "2026-12-24T08:00:00Z", { closed_at: "2026-12-24T13:00:00Z" }),
    thread(7, "2026-12-24T07:00:00Z", { draft: true }),
    thread(8, "2026-12-24T09:30:00Z", says("idle", word)),
  ];
  expect(parts(list)).toEqual(["8 needs", "2 needs", "7 open", "3 open", "5 open", "6 closed", "4 closed"]);
});

it("a question, an unread last word and a failure with nobody at work need the boss, nothing else does", () => {
  const at = "2026-12-24T09:00:00Z";
  const part = (over: Partial<Group>, seen: Seen = {}) => arrange([thread(2, at, over)], seen)[0].part;
  expect(part({ ...says("asks"), waiting: 1 }, { 2: 99 })).toBe("needs");
  expect(part(says("idle", word))).toBe("needs");
  expect(part(says("idle", word), { 2: 40 })).toBe("open");
  expect(part({ ...says("idle"), failed: ["kai"] })).toBe("needs");
  expect(part({ ...says("working"), failed: ["kai"] })).toBe("open");
  // stuck, stopped, waiting for another thread, at work, at rest
  expect(part(says("idle", { blocked: "No key" }))).toBe("open");
  expect(part({ ...says("stopped"), stopped: ["kai"] })).toBe("open");
  for (const state of ["stopped", "waits", "working", "idle"] as const) expect(part(says(state))).toBe("open");
  // a new thread is a copy of its project's own chat
  expect(part({ ...says("idle", word), draft: true })).toBe("open");
});

it("a thread with its result needs the boss until they have read it, then it is open and at rest", () => {
  const reached = { text: "Three links work", message: 40, by: "kai", at: "2026-12-24T09:00:00Z" };
  const to_boss = { message: 40, who: "kai", text: "Three links work" };
  const how = (over: Partial<Group>, seen: Seen) => {
    const g = thread(2, "2026-12-24T09:00:00Z", over);
    return [standingOf(g, seen), arrange([g], seen)[0].part];
  };
  const read = { 2: 40 };
  expect(how(says("idle", { reached, to_boss }), {})).toEqual(["quiet", "needs"]);
  // the owner stopped or failed after it: no matter
  for (const more of [{}, { stopped: ["kai"] }, { failed: ["kai"] }])
    expect(how({ ...says("idle", { reached, to_boss }), ...more }, read)).toEqual(["idle", "open"]);
  // stopped with a word but no result, it waits for the boss although that was read
  expect(how(says("stopped", { to_boss }), read)).toEqual(["quiet", "needs"]);
  // work that goes on, and a question, say more
  expect(how(says("working", { reached }), read)).toEqual(["working", "open"]);
  expect(how({ ...says("asks", { reached }), waiting: 1 }, read)).toEqual(["asks", "needs"]);
});

it("the thread the boss reads stays where it was until they leave it or answer", () => {
  const at = "2026-12-24T09:00:00Z";
  const read = { 2: 40 };
  expect(parts([thread(2, at, says("idle", word))], read, 2)).toEqual(["2 needs"]);
  expect(parts([thread(2, at, says("idle", word))], read)).toEqual(["2 open"]);
  expect(parts([thread(2, at, says("idle"))], read, 2)).toEqual(["2 open"]);
  expect(parts([thread(2, at, says("working"))], read, 2)).toEqual(["2 open"]);
});

it("an order can be held while messages come, but not when a thread closes, opens or comes", () => {
  const [a, b] = [thread(2, "2026-12-24T09:00:00Z"), thread(3, "2026-12-24T10:00:00Z")];
  const held = arrange([a, b], {});
  const same = (...list: Group[]) => sameThreads(held, arrange(list, {}));
  expect(same({ ...a, last_at: "2026-12-24T11:00:00Z" }, b)).toBe(true);
  expect(same({ ...a, waiting: 1 }, b)).toBe(true);
  expect(same({ ...a, closed_at: "2026-12-24T11:00:00Z" }, b)).toBe(false);
  expect(same(a)).toBe(false);
});

it("a thread says that it failed or was stopped before that it waits, and at work before a helper that failed", () => {
  const work = (state: ThreadState, holders?: string[]) => ({
    work: { state, owner: "kai", holders, waiting_on: [], after: [] } as unknown as ThreadWork,
  });
  const at = (n: number) => `2026-12-24T09:0${n}:00Z`;
  const list = [
    thread(2, at(2), { ...work("stopped"), failed: ["kai"] }),
    thread(9, at(2), { ...work("stopped"), stopped: ["kai"] }),
    thread(10, at(2), work("stopped")),
    // (its owner failed while it waits, or with no goal; a helper that failed is the owner's matter)
    thread(11, at(1), { ...work("waits"), failed: ["kai"] }),
    thread(12, at(0), { ...work("idle"), failed: ["kai"] }),
    thread(13, at(1), { ...work("idle"), failed: ["mira"] }),
    // (one with a step there holds it up, but not while others are at work or the boss is asked)
    thread(14, at(1), { ...work("idle", ["mira"]), failed: ["mira"] }),
    thread(15, at(0), { ...work("waits", ["june", "mira"]), failed: ["mira"] }),
    thread(16, at(1), { ...work("working", ["mira"]), failed: ["mira"] }),
    thread(17, at(1), { ...work("asks", ["mira"]), waiting: 1, failed: ["mira"] }),
    thread(3, at(3), work("waits")),
    thread(4, at(4), work("idle")),
    thread(5, at(5), work("working")),
    thread(6, at(6), { ...work("asks"), waiting: 1 }),
    thread(8, at(8), { ...work("done"), closed_at: at(9) }),
  ];
  expect(list.map((g) => `${g.id} ${standingOf(g, {})}`)).toEqual([
    "2 failed",
    "9 stopped",
    "10 quiet",
    "11 failed",
    "12 failed",
    "13 idle",
    "14 failed",
    "15 failed",
    "16 working",
    "17 asks",
    "3 waits",
    "4 idle",
    "5 working",
    "6 asks",
    "8 done",
  ]);
});

it("a message to the boss makes a thread at rest wait for them until they have read it", () => {
  const to = (message: number) => ({ message, who: "mira", text: "Blue or green" });
  const says = (state: ThreadState, more: Partial<Group> = {}, to_boss: ReturnType<typeof to> | null = to(40)) =>
    thread(2, "2026-12-24T09:00:00Z", {
      work: { state, owner: "kai", holders: [], waiting_on: [], after: [], to_boss } as unknown as ThreadWork,
      ...more,
    });
  const how = (g: Group, seen: Seen) => [standingOf(g, seen), toBossOf(g, seen)?.message];
  const unread = ["quiet", 40];
  const rest = ["idle", undefined];
  // never opened, read up to the one before, read in another thread only
  for (const seen of [{}, { 2: 39 }, { 3: 99 }] as Seen[]) expect(how(says("idle"), seen)).toEqual(unread);
  // read, or more after it was
  for (const seen of [{ 2: 40 }, { 2: 41 }]) expect(how(says("idle"), seen)).toEqual(rest);
  // read, then a newer one
  expect(how(says("idle", {}, to(52)), { 2: 40 })).toEqual(["quiet", 52]);
  // answered, or an older daemon
  expect(how(says("idle", {}, null), {})).toEqual(rest);
  // a decision beside it waits, read or not
  for (const seen of [{}, { 2: 99 }] as Seen[])
    expect(how(says("asks", { waiting: 2 }), seen)).toEqual(["asks", undefined]);
  // one whose owner stopped without a result waits as before
  expect(how(says("stopped"), { 2: 99 })[0]).toBe("quiet");
  expect(how(says("stopped", { failed: ["kai"] }), {})).toEqual(["failed", undefined]);
  expect(how(says("stopped", { stopped: ["kai"] }), {})).toEqual(["stopped", undefined]);
  expect(how(says("idle", { closed_at: "2026-12-24T10:00:00Z" }), {})).toEqual(["done", undefined]);
});

it("a thread at rest with a stuck task is blocked, unless something says more", () => {
  const has = (state: ThreadState, more: Partial<Group> = {}, said: Partial<ThreadWork> = {}) => {
    const work = { state, owner: "kai", holders: [], waiting_on: [], after: [], blocked: "No key", ...said };
    const g = thread(2, "2026-12-24T09:00:00Z", { work: work as unknown as ThreadWork, ...more });
    return standingOf(g, {});
  };
  expect(has("idle")).toBe("blocked");
  expect(has("stopped")).toBe("blocked");
  // what says more comes first: a turn that failed, somebody stopped, a word to the boss, work that goes on
  expect(has("idle", { failed: ["kai"] })).toBe("failed");
  expect(has("idle", { stopped: ["kai"] })).toBe("stopped");
  expect(has("idle", {}, { to_boss: { message: 4, who: "kai", text: "Which key" } })).toBe("quiet");
  expect(has("working")).toBe("working");
  expect(has("idle", {}, { blocked: undefined })).toBe("idle");
});

it("a project's own chat is the Main thread; a title shows without its code marks", () => {
  expect(threadTitle(main)).toBe(i18n.t("app:threads.frontDesk"));
  const titled = (title: string) => threadTitle({ ...main, id: 2, project: 1, title });
  expect(["Run `sleep 240` in", "Run `sle", "`"].map(titled)).toEqual(["Run sleep 240 in", "Run sle", "`"]);
});

it("a project on an older computer, its threads switched off there, shows as one with a single chat", () => {
  const list = [main, thread(2, "2026-12-24T09:00:00Z")];
  expect([threadsOn(list, 2), several(list, 1)]).toEqual([true, true]);
  const off = [{ ...main, threads: false }, list[1]];
  expect([threadsOn(off, 2), several(off, 1)]).toEqual([false, false]);
});

describe("a thread not begun", () => {
  it("stands on top of the open ones, is its project's to the daemon and takes no tasks", () => {
    const draft = draftThread(main, "new");
    const list = [draft, thread(2, "2026-12-24T09:00:00Z", { waiting: 1 })];
    expect(parts(list)).toEqual(["2 needs", `${draft.id} open`]);
    expect(groupRef(draft.id)).toEqual(groupRef(main.id));
    const forks = [0, 1, 2].map((n) => draftThread({ ...main, id: -3_000_042 }, "new", null, n).id);
    expect(new Set(forks).size).toBe(3);
    for (const id of forks) expect(groupRef(id)).toEqual({ host: 3, id: 42 });
    expect([2, draft.id].map((id) => takesWork(list, id))).toEqual([true, false]);
  });
});

describe("a thread that is a task", () => {
  const at = "2026-12-24T09:00:00Z";
  const work = (state: ThreadState) =>
    ({ goal: "", owner: "kai", state, since: at, note: null, steps: { done: 0, total: 0 } }) as unknown as ThreadWork;

  it("stands among the open ones in any state, and tells which state that is", () => {
    const states: ThreadState[] = ["idle", "working", "waits", "stopped"];
    const threads = states.map((s, i) => thread(i + 2, at, { work: work(s) }));
    expect(arrange(threads, {}).map((r) => r.part)).toEqual(["open", "open", "open", "open"]);
    expect(threads.map(stateOf)).toEqual(states);
  });

  it("shows a question, its answer and the end before the daemon has worked out the state", () => {
    expect(stateOf(thread(2, at, { waiting: 1, work: work("working") }))).toBe("asks");
    expect(stateOf(thread(2, at, { waiting: 0, work: work("asks") }))).toBe("idle");
    expect(stateOf(thread(2, at, { closed_at: at, work: work("working") }))).toBe("done");
  });
});

it("a thread's goal in one line: its outcome, else the goal's first line, and not its name again", () => {
  const goal = (outcome: string, goal: string, over: Partial<Group> = {}) =>
    goalLine(thread(2, "2026-12-24T08:00:00Z", { ...says("working", { outcome, goal }), ...over }));
  expect(goal("Pay on one page.", "Something longer")).toBe("Pay on one page.");
  expect(goal("", "# Pay at once\n\nMore of it")).toBe("Pay at once");
  expect(goal("", "")).toBe("");
  expect(goal("", "Pay at once", { title: "Pay at once" })).toBe("");
  expect(goalLine(main)).toBe("");
});
