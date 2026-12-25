import { describe, expect, it } from "vitest";

import { figureFor, headOf, pictureOf } from "../../design/figures";
import { type Member } from "../../lib/api";
import { atThread, doing, LINGER, seatsOf } from "./seats";

const now = Date.parse("2026-12-25T12:00:00+08:00");
const member = (over: Partial<Member>) => ({ status: "idle", waiting: null, last_turn_at: null, ...over }) as Member;
const waits = (kind: string) => ({ kind }) as Member["waiting"];
const ago = (ms: number) => new Date(now - ms).toISOString();

describe("who is in the room", () => {
  it("shows what somebody does", () => {
    expect(doing(member({ status: "working" }))).toBe("work");
    expect(doing(member({ status: "error" }))).toBe("stuck");
    expect(doing(member({ waiting: waits("boss") }))).toBe("ask");
    expect(doing(member({ waiting: waits("card") }))).toBe("wait");
    expect(doing(member({}))).toBe("free");
  });

  it("seats the whole team beside its list, also when nobody has worked for long or ever", () => {
    const team = [member({ name: "lead" }), member({ name: "kai", last_turn_at: ago(9 * LINGER) })];
    team.push(member({ name: "mira", status: "working" }));
    expect(seatsOf(team, { lead: "lin", kai: "bo", mira: "yan" })).toEqual([
      { name: "lead", figure: "lin", doing: "free" },
      { name: "kai", figure: "bo", doing: "free" },
      { name: "mira", figure: "yan", doing: "work" },
    ]);
  });

  it("keeps in a thread's room of the Office who is at it or was lately, and nobody else", () => {
    expect(atThread(member({ status: "error" }), now)).toBe(true);
    expect(atThread(member({ last_turn_at: ago(LINGER - 1000) }), now)).toBe(true);
    expect(atThread(member({ status: "stopped", last_turn_at: ago(1000) }), now)).toBe(true);
    expect(atThread(member({ last_turn_at: ago(LINGER + 1000) }), now)).toBe(false);
    expect(atThread(member({}), now)).toBe(false);
    expect(atThread(member({ last_turn_at: undefined }), now)).toBe(true);
  });
});

describe("figures", () => {
  it("has every picture of each, and gives nobody the same one before all are taken", () => {
    const taken: string[] = [];
    for (let i = 0; i < 40; i++) {
      const f = figureFor(`1:m${i}`, { taken });
      if (taken.length < 11) expect(taken).not.toContain(f);
      taken.push(f);
    }
    expect(taken.filter((f) => f === taken[0]).length).toBeLessThanOrEqual(4);
    for (const f of [...taken, figureFor("lead", { lead: true })]) {
      expect(headOf(f)).toBeTruthy();
      for (const d of ["work", "ask", "stuck", "wait", "free"] as const) expect(pictureOf(f, d)).toBeTruthy();
    }
  });
});
