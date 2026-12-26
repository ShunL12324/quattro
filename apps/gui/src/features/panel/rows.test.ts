import { describe, expect, it } from "vitest";

import { type Member } from "../../lib/api";
import { projectRows, threadRows } from "./rows";

const at = (name: string, over: Partial<Member> = {}) =>
  ({ name, status: "idle", waiting: null, last_turn_at: null, ...over }) as Member;
const names = (list: Member[]) => list.map((m) => m.name);
const team = ["lead", "mira", "kai", "noor", "theo"].map((n) => at(n));

describe("the member list", () => {
  it("shows in a thread what they do there, then who worked in it, and nobody who only has a seat", () => {
    const { busy, rest } = threadRows(team, [
      at("lead"),
      at("mira", { last_turn_at: "2026-12-25T09:00:00Z" }),
      at("kai", { last_turn_at: "2026-12-25T10:00:00Z" }),
      at("noor", { status: "working" }),
      at("theo", { status: "error" }),
    ]);
    expect(names(busy)).toEqual(["theo", "noor", "kai", "mira"]);
    expect(names(rest)).toEqual(["lead"]);
  });

  it("shows in Headquarters everybody where they are busy", () => {
    const { busy, rest } = projectRows(team, [at("kai"), at("kai", { status: "working", group_id: 7 })]);
    expect(busy.map((m) => [m.name, m.group_id])).toEqual([["kai", 7]]);
    expect(rest).toHaveLength(4);
  });
});
