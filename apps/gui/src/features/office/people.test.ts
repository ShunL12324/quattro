import { describe, expect, it } from "vitest";

import { type Member } from "../../lib/api";
import { doing, figuresFor, headOf, LINGER, pictureOf } from "./people";

const now = Date.parse("2026-12-25T12:00:00+08:00");
const member = (over: Partial<Member>) => ({ status: "idle", waiting: null, last_turn_at: null, ...over }) as Member;
const ago = (ms: number) => new Date(now - ms).toISOString();

describe("who is in the room", () => {
  it("shows what somebody does, a question to the boss before anything else", () => {
    expect(doing(member({ status: "working" }), false, now)).toBe("work");
    expect(doing(member({ status: "working" }), true, now)).toBe("ask");
    expect(doing(member({ status: "error" }), false, now)).toBe("stuck");
    expect(doing(member({ waiting: { kind: "card" } as Member["waiting"] }), false, now)).toBe("wait");
  });

  it("keeps who was at work here lately, and nobody else", () => {
    expect(doing(member({ last_turn_at: ago(LINGER - 1000) }), false, now)).toBe("free");
    expect(doing(member({ last_turn_at: ago(LINGER + 1000) }), false, now)).toBeNull();
    expect(doing(member({}), false, now)).toBeNull();
    expect(doing(member({ last_turn_at: undefined }), false, now)).toBe("free");
  });
});

describe("figures", () => {
  const team = (n: number) => Array.from({ length: n }, (_, i) => ({ id: i + 1, name: `m${i}`, is_lead: i === 0 }));

  it("gives nobody the same one before all are taken, and keeps them when somebody joins", () => {
    const small = figuresFor(1, team(12));
    expect(new Set(Object.values(small)).size).toBe(12);
    expect(figuresFor(1, team(20))).toMatchObject(small);
    expect(Object.keys(figuresFor(1, team(60))).length).toBe(60);
  });

  it("has every picture of each", () => {
    for (const f of Object.values(figuresFor(1, team(40))))
      for (const picture of [headOf(f), ...(["work", "ask", "stuck", "wait", "free"] as const).map((d) => pictureOf(f, d))])
        expect(picture).toBeTruthy();
  });
});
