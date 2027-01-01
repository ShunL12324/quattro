import { describe, expect, it } from "vitest";

import { type Member } from "../../lib/api";
import { projectRows, threadRows } from "./rows";

const at = (name: string, over: Partial<Member> = {}) =>
  ({ name, status: "idle", waiting: null, last_turn_at: null, ...over }) as Member;
const names = (list: Member[]) => list.map((m) => m.name);
const nobody = () => false;
const team = ["lead", "mira", "kai", "noor", "theo"].map((n) => at(n));

describe("the member list", () => {
  it("shows in a thread who does something there, then who worked in it, and the others apart", () => {
    const { busy, rest, others } = threadRows(
      team,
      [
        at("lead"),
        at("mira", { last_turn_at: "2026-12-25T09:00:00Z" }),
        at("kai", { last_turn_at: "2026-12-25T10:00:00Z" }),
        at("noor", { status: "working" }),
      ],
      nobody,
    );
    expect(names(busy)).toEqual(["noor"]);
    expect(names(rest)).toEqual(["kai", "mira"]);
    expect(names(others)).toEqual(["lead", "theo"]);
  });

  it("has the owner of a thread in it before their first turn there", () => {
    const { rest, others } = threadRows(team, [at("lead"), at("mira")], nobody, "lead");
    expect(names(rest)).toEqual(["lead"]);
    expect(names(others)).toEqual(["mira", "kai", "noor", "theo"]);
  });

  it("shows in Headquarters everybody where they are busy", () => {
    const { busy, rest } = projectRows(team, [at("kai"), at("kai", { status: "working", group_id: 7 })], nobody);
    expect(busy.map((m) => [m.name, m.group_id])).toEqual([["kai", 7]]);
    expect(rest).toHaveLength(4);
  });

  it("puts who is blocked after who asks the boss and before who works, and never behind the line at the end", () => {
    const seats = [
      at("mira", { status: "working" }),
      at("kai", { waiting: { kind: "card" } as Member["waiting"] }),
      at("noor"),
      at("theo", { waiting: { kind: "boss" } as Member["waiting"] }),
    ];
    const stuck = (m: Member) => m.name === "noor";
    for (const rows of [threadRows(team, seats, stuck), projectRows(team, seats, stuck)])
      expect(names(rows.busy)).toEqual(["theo", "noor", "mira", "kai"]);
    expect(names(projectRows(team, seats, stuck).rest)).toEqual(["lead"]);
  });

  it("ranks a member waiting for an automatic retry with waiting members, not with failed ones", () => {
    const seats = [
      at("mira", { status: "working" }),
      at("kai", { status: "error", retry: { n: 1, of: 5, at: "2027-01-01T14:35:00Z" } }),
      at("noor", { status: "error", retry: null }),
    ];
    expect(names(threadRows(team, seats, nobody).busy)).toEqual(["noor", "mira", "kai"]);
  });
});
