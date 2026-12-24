import { describe, expect, it } from "vitest";

import { figureFor, headOf, pictureOf } from "../../design/figures";
import { type Member } from "../../lib/api";
import { doing, LINGER } from "./seats";

const now = Date.parse("2026-12-25T12:00:00+08:00");
const member = (over: Partial<Member>) => ({ status: "idle", waiting: null, last_turn_at: null, ...over }) as Member;
const waits = (kind: string) => ({ kind }) as Member["waiting"];
const ago = (ms: number) => new Date(now - ms).toISOString();

describe("who is in the room", () => {
  it("shows what somebody does", () => {
    expect(doing(member({ status: "working" }), now)).toBe("work");
    expect(doing(member({ status: "error" }), now)).toBe("stuck");
    expect(doing(member({ waiting: waits("boss") }), now)).toBe("ask");
    expect(doing(member({ waiting: waits("card") }), now)).toBe("wait");
  });

  it("keeps who worked here lately, and nobody else", () => {
    expect(doing(member({ last_turn_at: ago(LINGER - 1000) }), now)).toBe("free");
    expect(doing(member({ last_turn_at: ago(LINGER + 1000) }), now)).toBeNull();
    expect(doing(member({ status: "stopped", last_turn_at: ago(1000) }), now)).toBe("free");
    expect(doing(member({}), now)).toBeNull();
    expect(doing(member({ last_turn_at: undefined }), now)).toBe("free");
  });
});

describe("figures", () => {
  it("has every picture of each, and gives nobody the same one before all are taken", () => {
    const taken: string[] = [];
    for (let i = 0; i < 40; i++) {
      const f = figureFor(`1:m${i}`, { taken });
      if (new Set(taken).size === taken.length && taken.length < 23) expect(taken).not.toContain(f);
      taken.push(f);
    }
    expect(taken.filter((f) => f === taken[0]).length).toBeLessThanOrEqual(2);
    for (const f of [...taken, figureFor("lead", { lead: true })]) {
      expect(headOf(f)).toBeTruthy();
      for (const d of ["work", "ask", "stuck", "wait", "free"] as const) expect(pictureOf(f, d)).toBeTruthy();
    }
  });
});
