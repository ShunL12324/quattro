import { describe, expect, it } from "vitest";

import { type Group, groupRef, type ThreadState, type ThreadWork } from "./api";
import { arrange, draftThread, several, stateOf, takesWork, threadsOn } from "./threads";

const main = { id: 1, name: "app", created_at: "2026-12-24T08:00:00Z", threads: true } as Group;
const thread = (id: number, at: string, over: Partial<Group> = {}) =>
  ({ id, project: 1, name: `app ${id}`, title: `t${id}`, created_at: at, last_at: at, ...over }) as Group;

describe("arrange", () => {
  it("puts main first, then what waits for the boss, is at work, rests, is done, the latest first in each", () => {
    const list = [
      thread(2, "2026-12-24T09:00:00Z"),
      thread(3, "2026-12-24T10:00:00Z"),
      thread(4, "2026-12-24T09:30:00Z", { closed_at: "2026-12-24T12:00:00Z", waiting: 1 }),
      thread(5, "2026-12-24T09:10:00Z", { at_work: ["kai"] }),
      thread(6, "2026-12-24T09:20:00Z", { waited_for: ["kai"] }),
      thread(7, "2026-12-24T08:30:00Z", { waiting: 1, at_work: ["kai"] }),
      main,
    ];
    expect(arrange(list).map((r) => `${r.id} ${r.part}`)).toEqual([
      "1 main",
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
      main,
      thread(2, "2026-12-24T09:00:00Z"),
      thread(3, "2026-12-24T11:00:00Z"),
      thread(4, "2026-12-24T12:00:00Z", { origin: { thread: 2, message: 10 } }),
      thread(5, "2026-12-24T12:00:00Z", { origin: { thread: 1, message: 11 } }),
      thread(6, "2026-12-24T12:00:00Z", { origin: { thread: 2, message: 12 }, waiting: 1 }),
    ];
    expect(arrange(list).map((r) => `${r.id}${r.inset ? " in" : ""}`)).toEqual(["1", "6", "5", "3", "2", "4 in"]);
  });
});

it("a project on an older computer, its threads switched off there, shows as one with a single chat", () => {
  const list = [main, thread(2, "2026-12-24T09:00:00Z")];
  expect([threadsOn(list, 2), several(list, 1)]).toEqual([true, true]);
  const off = [{ ...main, threads: false }, list[1]];
  expect([threadsOn(off, 2), several(off, 1)]).toEqual([false, false]);
});

describe("a thread not begun", () => {
  it("stands right under main, is its project's to the daemon and takes no tasks", () => {
    const draft = draftThread(main, "new");
    const list = [draft, thread(2, "2026-12-24T09:00:00Z", { waiting: 1 }), main];
    expect(arrange(list).map((r) => `${r.id} ${r.part}`)).toEqual([`1 main`, `${draft.id} main`, "2 needs"]);
    expect(groupRef(draft.id)).toEqual(groupRef(main.id));
    const forks = [0, 1, 2].map((n) => draftThread({ ...main, id: -3_000_042 }, "new", null, n).id);
    expect(new Set(forks).size).toBe(3);
    for (const id of forks) expect(groupRef(id)).toEqual({ host: 3, id: 42 });
    expect(arrange([main, draftThread(main, "new", { thread: 1, message: 9 })]).map((r) => r.inset)).toEqual([
      false,
      false,
    ]);
    expect([1, 2, draft.id].map((id) => takesWork(list, id))).toEqual([true, true, false]);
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
      [4, "busy"],
      [3, "busy"],
      [2, "still"],
    ]);
  });

  it("shows a question, its answer and the end before the daemon has worked out the state", () => {
    expect(stateOf(thread(2, at, { waiting: 1, work: work("working") }))).toBe("asks");
    expect(stateOf(thread(2, at, { waiting: 0, work: work("asks") }))).toBe("idle");
    expect(stateOf(thread(2, at, { closed_at: at, work: work("working") }))).toBe("done");
  });
});
