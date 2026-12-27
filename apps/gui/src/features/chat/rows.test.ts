// The conversation's rows: day dividers, messages, and runs of ordinary events folded into one line.
import { describe, expect, it } from "vitest";

import type { Message } from "../../lib/api";
import { betweenMembers, buildRows, estimateRow, exchanges, foldsAway, rowHas } from "./rows";

let next = 1;
const msg = (over: Partial<Message> & { at: string }): Message =>
  ({
    id: next++,
    sender: "lead",
    kind: "chat",
    text: "hi",
    attachments: [],
    mentions: [],
    created_at: over.at,
    ...over,
  }) as unknown as Message;
const event = (at: string, code = "card_moved") =>
  msg({ at, sender: "system", kind: "system", meta: { code, params: {} } } as never);

const NAMES = new Set(["kai", "mira", "jun"]);

describe("buildRows", () => {
  it("folds what members say to each other into one line, up to a message for the boss", () => {
    const to = (sender: string, ...mentions: string[]) => msg({ at: "2026-12-15T10:00:00", sender, mentions });
    const a = to("kai", "mira");
    const b = to("jun", "kai");
    const c = to("mira", "kai");
    const all = [a, b, c, to("kai"), to("mira", "kai", "boss"), to("boss", "kai"), to("kai", "jun")];
    const rows = buildRows(all, NAMES);
    expect(rows.map((r) => r.kind)).toEqual(["day", "talk", "message", "message", "message", "talk"]);
    expect(rowHas(rows[1], b.id)).toBe(true);
    expect(exchanges([a, b, c], NAMES)).toEqual([[a, c], [b]]);
  });

  it("starts each day with its divider", () => {
    const rows = buildRows([msg({ at: "2026-12-14T10:00:00" }), msg({ at: "2026-12-15T10:00:00" })], NAMES);
    expect(rows.map((r) => r.kind)).toEqual(["day", "message", "day", "message"]);
  });

  it("folds two or more ordinary events of one day, and sets events close under events", () => {
    const a = event("2026-12-15T10:00:00");
    const b = event("2026-12-15T10:01:00");
    const c = msg({ at: "2026-12-15T10:02:00" });
    const d = event("2026-12-15T10:03:00");
    const rows = buildRows([a, b, c, d], NAMES);
    expect(rows.map((r) => r.kind)).toEqual(["day", "events", "message", "message"]);
    expect(rows[1].key).toBe(`g${a.id}`);
    expect(rowHas(rows[1], b.id)).toBe(true);
    expect(rows.map((r) => r.kind !== "day" && r.tight)).toEqual([false, false, false, false]);
  });

  it("never folds away what waits for the boss, or what has an action", () => {
    for (const code of ["chain_paused", "turn_failed", "thread_closed", "thread_started"]) {
      const held = event("2026-12-15T10:01:00", code);
      const rows = buildRows(
        [event("2026-12-15T10:00:00"), held, event("2026-12-15T10:02:00"), event("2026-12-15T10:03:00")],
        NAMES,
      );
      expect(rows.map((r) => r.kind)).toEqual(["day", "message", "message", "events"]);
      expect(rowHas(rows[2], held.id)).toBe(true);
    }
  });

  it("keeps one line per member for what is said while working, until the next message", () => {
    const aside = (at: string, sender: string) => msg({ at, sender, kind: "aside" });
    const a = aside("2026-12-15T10:00:00", "kai");
    const b = aside("2026-12-15T10:01:00", "mira");
    const c = event("2026-12-15T10:02:00");
    const d = aside("2026-12-15T10:03:00", "kai");
    const said = msg({ at: "2026-12-15T10:04:00" });
    const later = aside("2026-12-15T10:05:00", "kai");
    const rows = buildRows([a, b, c, d, said, later], NAMES);
    expect(rows.map((r) => r.kind)).toEqual(["day", "message", "asides", "asides", "message", "asides"]);
    expect(rows[2].kind === "asides" && rows[2].items).toEqual([a, d]);
    expect(rowHas(rows[3], b.id)).toBe(true);
    expect(rowHas(rows[5], later.id)).toBe(true);
  });

  it("keeps a row's key when older messages arrive above it", () => {
    const later = msg({ at: "2026-12-15T12:00:00" });
    const older = msg({ at: "2026-12-15T09:00:00" });
    const key = (rows: ReturnType<typeof buildRows>) => rows.find((r) => rowHas(r, later.id))?.key;
    expect(key(buildRows([older, later], NAMES))).toBe(key(buildRows([later], NAMES)));
  });

  it("scales message height estimates with chat font size", () => {
    const body = String.fromCharCode(0x4e2d).repeat(120);
    const [, row] = buildRows([msg({ at: "2026-12-15T12:00:00", text: body })], NAMES);
    const hMin = estimateRow(row, 600, 13);
    const hDef = estimateRow(row, 600, 14);
    const hMax = estimateRow(row, 600, 20);
    expect(hMin).toBeLessThan(hDef);
    expect(hMax).toBeGreaterThan(hDef);
  });

  it("handles all four message kinds consistently for folding and height estimates", () => {
    const chat = msg({ at: "2026-12-15T10:00:00", sender: "kai", mentions: ["mira"], kind: "chat" });
    const ask = msg({ at: "2026-12-15T10:01:00", sender: "kai", mentions: ["mira"], kind: "ask" });
    const sys = event("2026-12-15T10:02:00");
    const aside = msg({ at: "2026-12-15T10:03:00", sender: "kai", mentions: ["mira"], kind: "aside" });

    expect(betweenMembers(chat, NAMES)).toBe(true);
    expect(foldsAway(chat, NAMES)).toBe(true);
    expect(betweenMembers(ask, NAMES)).toBe(false);
    expect(foldsAway(ask, NAMES)).toBe(false);
    expect(betweenMembers(sys, NAMES)).toBe(false);
    expect(betweenMembers(aside, NAMES)).toBe(false);

    // An ask stays its own message row even when mentioning a teammate, and reserves decision space.
    const rows = buildRows([chat, ask, sys, aside], NAMES);
    expect(rows.map((r) => r.kind)).toEqual(["day", "talk", "message", "message", "asides"]);
    const [, chatRow] = buildRows([msg({ at: "2026-12-15T10:00:00", sender: "kai", text: "Pick one" })], NAMES);
    const [, askRow] = buildRows(
      [msg({ at: "2026-12-15T10:00:00", sender: "kai", kind: "ask", text: "Pick one" })],
      NAMES,
    );
    const [, sysRow] = buildRows([sys], NAMES);
    expect(estimateRow(askRow, 600)).toBe(estimateRow(chatRow, 600) + 220);
    expect(estimateRow(sysRow, 600)).toBe(24 + 28);
  });
});
