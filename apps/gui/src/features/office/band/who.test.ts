import { describe, expect, it } from "vitest";

import { type Group, type Member } from "../../../lib/api";
import { teamOf } from "../../panel/team";
import { bandOf, bandReader, floorThreads, hold } from "./who";

const now = Date.parse("2026-12-25T12:00:00+08:00");
const work = (state: string) => ({ state }) as Group["work"];
const thread = (id: number, more: Partial<Group> = {}) =>
  ({ id, project: 1, created_at: `2026-12-0${id}T08:00:00+08:00`, work: work("working"), ...more }) as Group;
const main = thread(1, { project: undefined, work: undefined });
const at = (name: string, more: Partial<Member> = {}) =>
  ({
    name,
    is_lead: name === "lead",
    status: "idle",
    waiting: null,
    last_turn_at: null,
    activity: "",
    ...more,
  }) as Member;
const busy = { status: "working" } as const;
const band = (threads: Group[], members: Record<number, Member[]>, here: number | null = null) =>
  bandOf(threads, members, {}, now, here, {});
const where = (b: ReturnType<typeof band>) => b.people.map((p) => [p.name, p.at, p.does]);

describe("the office floor", () => {
  it("puts who works at their thread's desks, the Lead at their own, the others on the sofas", () => {
    const b = band([main, thread(2)], {
      1: [at("lead", busy), at("mira"), at("kai")],
      2: [at("lead"), at("mira", { ...busy, action: { kind: "read", target: "a.ts" } as Member["action"] }), at("kai")],
    });
    expect(where(b)).toEqual([
      ["lead", null, "type"],
      ["mira", "2", "read"],
      ["kai", null, "free"],
    ]);
    expect([b.groups, b.free]).toEqual([[{ id: 2, standing: "working" }], 1]);
  });

  it("has the Lead once: at a thread's desks, or else at their own", () => {
    const threads = [main, thread(2), thread(3)];
    const lead = (inMain: Partial<Member>, in2: Partial<Member>, in3: Partial<Member> = {}) => {
      const b = band(threads, { 1: [at("lead", inMain)], 2: [at("lead", in2)], 3: [at("lead", in3)] });
      expect(b.people.every((p) => p.lead)).toBe(true);
      expect(b.free).toBe([inMain, in2, in3].some((m) => m.status) ? 0 : 1);
      return b.people.map((p) => p.at);
    };
    const [early, late] = ["2026-12-25T11:40:00+08:00", "2026-12-25T11:50:00+08:00"];
    expect(lead({}, {})).toEqual([null]);
    expect(lead(busy, {})).toEqual([null]);
    expect(lead({}, busy)).toEqual(["2"]);
    expect(lead(busy, busy)).toEqual(["2"]);
    expect(lead({}, busy, busy)).toEqual(["2", "3"]);
    // after a turn they stay where it was
    expect(lead({ last_turn_at: early }, { last_turn_at: late })).toEqual(["2"]);
    expect(lead({ last_turn_at: late }, { last_turn_at: early })).toEqual([null]);
    expect(lead(busy, { last_turn_at: late })).toEqual([null]);
  });

  it("counts as free whoever has nothing to do, also at the desk of their last thread", () => {
    const late = "2026-12-25T11:50:00+08:00";
    const team = { 1: [at("lead"), at("nina")], 2: [at("lead"), at("nina", { last_turn_at: late })] };
    const over = band([main, thread(2, { work: work("idle") })], team);
    expect([over.people.map((p) => p.at), over.free]).toEqual([[null, "2"], 2]);
    expect(over.free).toBe(teamOf([1, 2], team).free.length);
    const one = { ...team, 2: [at("lead"), at("nina", busy)] };
    expect(band([main, thread(2)], one).free).toBe(teamOf([1, 2], one).free.length);
  });

  it("has the desks of a closed thread while it is open in the chat, and nobody at them", () => {
    const closed = thread(2, { closed_at: "2026-12-25T11:55:00+08:00", work: work("done") });
    const all = floorThreads([main, closed, thread(3)], 1, 2);
    const b = band(all, { 1: [at("mira")], 2: [at("mira", { last_turn_at: "2026-12-25T11:50:00+08:00" })] }, 2);
    expect(b.groups.map((g) => [g.id, g.standing])).toEqual([
      [3, "working"],
      [2, "done"],
    ]);
    expect(where(b)).toEqual([["mira", null, "free"]]);
    expect(floorThreads([main, closed, thread(3)], 1, null).map((g) => g.id)).toEqual([1, 3]);
  });

  it("seats somebody at work in two threads in both", () => {
    const b = band([main, thread(2), thread(3)], { 1: [at("mira")], 2: [at("mira", busy)], 3: [at("mira", busy)] });
    expect(b.people.map((p) => p.at)).toEqual(["2", "3"]);
    expect(new Set(b.people.map((p) => p.name)).size).toBe(2);
  });

  it("stands the most urgent first, then the newest thread, and leaves out talks at rest that nobody is at", () => {
    const threads = [
      main,
      thread(2),
      thread(3, { work: work("waits") }),
      thread(4),
      thread(5, { work: work("idle") }),
      thread(6, { work: { ...work("working")!, owner: "kai" }, failed: ["kai"] }),
      thread(7, { waiting: 1 }),
      thread(8, { work: work("stopped") }),
      thread(9, { work: { ...work("stopped")!, owner: "kai" }, stopped: ["kai"] }),
    ];
    expect(band(threads, {}).groups.map((g) => [g.id, g.standing])).toEqual([
      [7, "asks"],
      [8, "quiet"],
      [6, "failed"],
      [9, "stopped"],
      [4, "working"],
      [2, "working"],
      [3, "waits"],
    ]);
    // (the Lead's own desk comes after those that need the boss)
    expect(band(threads, {}).ahead).toBe(3);
    // (the open one has its desks in any case: the view goes there)
    expect(band(threads, {}, 5).groups.map((g) => g.id)).toEqual([7, 8, 6, 9, 4, 2, 3, 5]);
  });

  it("keeps whoever has just finished at the desk of the last turn", () => {
    const b = band([main, thread(2), thread(3)], {
      1: [at("mira"), at("kai")],
      2: [
        at("mira", { last_turn_at: "2026-12-25T11:50:00+08:00" }),
        at("kai", { last_turn_at: "2026-12-25T09:00:00+08:00" }),
      ],
      3: [at("mira", { last_turn_at: "2026-12-25T11:40:00+08:00" })],
    });
    expect(b.people.map((p) => p.at)).toEqual(["2", null]);
  });

  it("has a group for main only while members work there", () => {
    const quiet = { 1: [at("lead"), at("mira")] };
    expect(band([main], quiet).groups).toEqual([]);
    expect(band([main], { 1: [at("lead"), at("mira", busy)] }).groups.map((g) => g.id)).toEqual([1]);
  });

  it("leaves a thread answered on the floor where it was for a moment", () => {
    const after = band([main, thread(2), thread(3)], {});
    expect(hold(after, { id: 2, name: "Mei", order: [2, 3], ahead: 1 }).groups).toEqual([
      { id: 2, standing: "idle" },
      { id: 3, standing: "working" },
    ]);
    expect(hold(after, null)).toBe(after);
  });

  it("a thread stops waiting there once its word to the boss is read", () => {
    const to_boss = { message: 40, who: "kai", text: "Blue or green" };
    const read = bandReader(1, {}, null, now);
    const state = { groups: [main, thread(2, { work: { ...work("idle"), to_boss } as Group["work"] })], members: {} };
    const groups = (seen: Record<number, number>) => JSON.parse(read({ ...state, seen })).groups;
    expect(groups({})).toEqual([{ id: 2, standing: "quiet" }]);
    expect(groups({ 2: 40 })).toEqual([]);
  });
});
