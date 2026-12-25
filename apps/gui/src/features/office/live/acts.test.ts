import { describe, expect, it } from "vitest";

import { type DaemonEvent, type Member, type Message } from "../../../lib/api";
import { actOf } from "./acts";

const members = { 7: [{ name: "lead", is_lead: true }, { name: "kai" }, { name: "mira" }] as Member[] };
const said = (m: Partial<Message>, group_id = 7): DaemonEvent => ({
  kind: "message",
  group_id,
  message: { sender: "kai", kind: "chat", mentions: [], ...m } as Message,
});

describe("what an event lets somebody do", () => {
  it("discuss: a member's message that mentions another member", () => {
    expect(actOf(said({ mentions: ["boss", "kai", "mira"] }), members)).toEqual({
      what: "discuss",
      who: "kai",
      to: ["mira"],
    });
    for (const m of [
      {},
      { mentions: ["boss"] },
      { sender: "boss", mentions: ["mira"] },
      { kind: "system" as const, mentions: ["mira"] },
    ])
      expect(actOf(said(m), members)).toBeNull();
    expect(actOf(said({ mentions: ["mira"] }, 8), members)).toBeNull();
  });

  it("hand in: only what the daemon calls handed back", () => {
    const back: DaemonEvent = { kind: "handed_back", group_id: 7, card: 1, member: "kai" };
    expect(actOf(back, members)).toEqual({ what: "hand", who: "kai", to: ["lead"] });
    expect(actOf({ kind: "card", group_id: 7, card: {} as never }, members)).toBeNull();
  });
});
