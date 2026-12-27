import { describe, expect, it } from "vitest";

import i18n from "../i18n";
import { type Group, groupRef, type ThreadState, type ThreadWork } from "./api";
import {
  arrange,
  draftThread,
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

describe("arrange", () => {
  it("puts what waits for the boss first, then who is at work, rests, is done, the latest first in each", () => {
    const list = [
      thread(2, "2026-12-24T09:00:00Z"),
      thread(3, "2026-12-24T10:00:00Z"),
      thread(4, "2026-12-24T09:30:00Z", { closed_at: "2026-12-24T12:00:00Z", waiting: 1 }),
      thread(5, "2026-12-24T09:10:00Z", { at_work: ["kai"] }),
      thread(6, "2026-12-24T09:20:00Z", { waited_for: ["kai"] }),
      thread(7, "2026-12-24T08:30:00Z", { waiting: 1, at_work: ["kai"] }),
    ];
    expect(arrange(list).map((r) => `${r.id} ${r.part}`)).toEqual([
      "7 needs",
      "6 busy",
      "5 busy",
      "3 still",
      "2 still",
      "4 done",
    ]);
  });

  it("sets a thread in under the one it was split off, in the same part only", () => {
    const list = [
      thread(2, "2026-12-24T09:00:00Z"),
      thread(3, "2026-12-24T11:00:00Z"),
      thread(4, "2026-12-24T12:00:00Z", { origin: { thread: 2, message: 10 } }),
      thread(5, "2026-12-24T12:00:00Z", { origin: { thread: 1, message: 11 } }),
      thread(6, "2026-12-24T12:00:00Z", { origin: { thread: 2, message: 12 }, waiting: 1 }),
    ];
    expect(arrange(list).map((r) => `${r.id}${r.inset ? " in" : ""}`)).toEqual(["6", "5", "3", "2", "4 in"]);
  });
});

it("what failed or was stopped is apart from the questions, and what waits from those at work", () => {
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
    thread(7, at(7), { draft: true }),
    thread(8, at(8), { ...work("done"), closed_at: at(9) }),
  ];
  expect(arrange(list).map((r) => `${r.id} ${r.part}`)).toEqual([
    "7 new",
    "6 needs",
    "10 needs",
    "17 needs",
    "2 failed",
    "14 failed",
    "11 failed",
    "15 failed",
    "12 failed",
    "9 stopped",
    "5 busy",
    "16 busy",
    "3 waits",
    "4 still",
    "13 still",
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
  const how = (g: Group, seen: Seen) => [standingOf(g, seen), arrange([g], seen)[0].part, toBossOf(g, seen)?.message];
  const unread = ["quiet", "needs", 40];
  const rest = ["idle", "still", undefined];
  // never opened, read up to the one before, read in another thread only
  for (const seen of [{}, { 2: 39 }, { 3: 99 }] as Seen[]) expect(how(says("idle"), seen)).toEqual(unread);
  // read, or more after it was
  for (const seen of [{ 2: 40 }, { 2: 41 }]) expect(how(says("idle"), seen)).toEqual(rest);
  // read, then a newer one
  expect(how(says("idle", {}, to(52)), { 2: 40 })).toEqual(["quiet", "needs", 52]);
  // answered, or an older daemon
  expect(how(says("idle", {}, null), {})).toEqual(rest);
  // a decision beside it waits, read or not
  for (const seen of [{}, { 2: 99 }] as Seen[])
    expect(how(says("asks", { waiting: 2 }), seen)).toEqual(["asks", "needs", undefined]);
  // one whose owner stopped without a result waits as before
  expect(how(says("stopped"), { 2: 99 }).slice(0, 2)).toEqual(["quiet", "needs"]);
  expect(how(says("stopped", { failed: ["kai"] }), {})).toEqual(["failed", "failed", undefined]);
  expect(how(says("stopped", { stopped: ["kai"] }), {})).toEqual(["stopped", "stopped", undefined]);
  expect(how(says("idle", { closed_at: "2026-12-24T10:00:00Z" }), {})).toEqual(["done", "done", undefined]);
});

it("a thread at rest with a stuck task stands with what needs the boss, not under Resting", () => {
  const has = (state: ThreadState, more: Partial<Group> = {}, said: Partial<ThreadWork> = {}) => {
    const work = { state, owner: "kai", holders: [], waiting_on: [], after: [], blocked: "No key", ...said };
    const g = thread(2, "2026-12-24T09:00:00Z", { work: work as unknown as ThreadWork, ...more });
    return [standingOf(g, {}), arrange([g])[0].part];
  };
  expect(has("idle")).toEqual(["blocked", "blocked"]);
  expect(has("stopped")).toEqual(["blocked", "blocked"]);
  // what says more comes first: a turn that failed, somebody stopped, a word to the boss, work that goes on
  expect(has("idle", { failed: ["kai"] })).toEqual(["failed", "failed"]);
  expect(has("idle", { stopped: ["kai"] })).toEqual(["stopped", "stopped"]);
  expect(has("idle", {}, { to_boss: { message: 4, who: "kai", text: "Which key" } })).toEqual(["quiet", "needs"]);
  expect(has("working")).toEqual(["working", "busy"]);
  expect(has("idle", {}, { blocked: undefined })).toEqual(["idle", "still"]);
});

it("a project's own chat is Headquarters; a title shows without its code marks", () => {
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
  it("stands on top, is its project's to the daemon and takes no tasks", () => {
    const draft = draftThread(main, "new");
    const list = [draft, thread(2, "2026-12-24T09:00:00Z", { waiting: 1 })];
    expect(arrange(list).map((r) => `${r.id} ${r.part}`)).toEqual([`${draft.id} new`, "2 needs"]);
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

  it("stands in the list by its state; a stopped one waits for the boss too", () => {
    const states: ThreadState[] = ["idle", "working", "waits", "stopped"];
    const placed = arrange(states.map((s, i) => thread(i + 2, at, { work: work(s) })));
    expect(placed.map((r) => [r.id, r.part])).toEqual([
      [5, "needs"],
      [3, "busy"],
      [4, "waits"],
      [2, "still"],
    ]);
  });

  it("shows a question, its answer and the end before the daemon has worked out the state", () => {
    expect(stateOf(thread(2, at, { waiting: 1, work: work("working") }))).toBe("asks");
    expect(stateOf(thread(2, at, { waiting: 0, work: work("asks") }))).toBe("idle");
    expect(stateOf(thread(2, at, { closed_at: at, work: work("working") }))).toBe("done");
  });
});
