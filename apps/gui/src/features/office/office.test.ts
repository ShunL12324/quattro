import { describe, expect, it } from "vitest";

import { type Group, type Member } from "../../lib/api";
import { officeOf } from "./office";

const now = Date.parse("2026-12-25T12:00:00+08:00");
const thread = (id: number, more: Partial<Group> = {}) =>
  ({ id, project: 1, created_at: `2026-12-2${id}T08:00:00+08:00`, ...more }) as Group;
const main = thread(1, { project: undefined });
const at = (name: string, more: Partial<Member> = {}) =>
  ({ name, status: "idle", waiting: null, last_turn_at: null, ...more }) as Member;

describe("the office", () => {
  const members = {
    1: [at("lead"), at("mira"), at("kai")],
    2: [at("lead", { status: "working" }), at("mira", { status: "working" }), at("kai")],
    3: [at("lead", { status: "working" }), at("mira"), at("kai")],
    4: [at("lead"), at("mira"), at("kai")],
  };

  it("has a room for each thread with somebody in it, and tells who is in none", () => {
    const o = officeOf([main, thread(2), thread(3), thread(4)], members, now);
    expect(o.rooms.map((r) => r.id)).toEqual([3, 2]);
    expect(o.rooms[1].people.map((p) => p.name)).toEqual(["lead", "mira"]);
    expect(o.free).toEqual(["kai"]);
    // the lead works in two rooms and is one person
    expect(o.working).toBe(2);
  });

  it("puts a thread with a question first, also when nobody is in it", () => {
    const o = officeOf([main, thread(2), thread(3), thread(4, { waiting: 1 })], members, now);
    expect(o.rooms.map((r) => r.id)).toEqual([4, 3, 2]);
  });

  it("shows main as a room, after the threads, while somebody works there", () => {
    const busy = { ...members, 1: [at("lead"), at("mira"), at("kai", { status: "error" })] };
    const o = officeOf([main, thread(2)], busy, now);
    expect(o.rooms.map((r) => r.id)).toEqual([2, 1]);
    expect([o.free, o.stuck]).toEqual([[], 1]);
  });
});
