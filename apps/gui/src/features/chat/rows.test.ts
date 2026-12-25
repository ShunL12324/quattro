// The conversation's rows: day dividers, messages, and runs of ordinary events folded into one line.
import { describe, expect, it } from "vitest";

import type { Message } from "../../lib/api";
import { buildRows, estimateRow, exchanges, rowHas } from "./rows";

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

describe("buildRows", () => {
  it("folds what members say to each other into one line in the new look, up to a message for the boss", () => {
    const names = new Set(["kai", "mira", "jun"]);
    const to = (sender: string, ...mentions: string[]) => msg({ at: "2026-12-15T10:00:00", sender, mentions });
    const a = to("kai", "mira");
    const b = to("jun", "kai");
    const c = to("mira", "kai");
    const all = [a, b, c, to("kai"), to("mira", "kai", "boss"), to("boss", "kai"), to("kai", "jun")];
    const rows = buildRows(all, names);
    expect(rows.map((r) => r.kind)).toEqual(["day", "talk", "message", "message", "message", "talk"]);
    expect(rowHas(rows[1], b.id)).toBe(true);
    expect(exchanges([a, b, c], names)).toEqual([[a, c], [b]]);
    // today's look: a row each
    expect(buildRows(all).filter((r) => r.kind === "message")).toHaveLength(all.length);
  });

  it("starts each day with its divider", () => {
    const rows = buildRows([msg({ at: "2026-12-14T10:00:00" }), msg({ at: "2026-12-15T10:00:00" })]);
    expect(rows.map((r) => r.kind)).toEqual(["day", "message", "day", "message"]);
  });

  it("folds two or more ordinary events of one day, and sets events close under events", () => {
    const a = event("2026-12-15T10:00:00");
    const b = event("2026-12-15T10:01:00");
    const c = msg({ at: "2026-12-15T10:02:00" });
    const d = event("2026-12-15T10:03:00");
    const rows = buildRows([a, b, c, d]);
    expect(rows.map((r) => r.kind)).toEqual(["day", "events", "message", "message"]);
    expect(rows[1].key).toBe(`g${a.id}`);
    expect(rowHas(rows[1], b.id)).toBe(true);
    expect(rows.map((r) => r.kind !== "day" && r.tight)).toEqual([false, false, false, false]);
  });

  it("never folds away what waits for the boss, or what has an action", () => {
    for (const code of ["chain_paused", "turn_failed", "thread_closed", "thread_started"]) {
      const held = event("2026-12-15T10:01:00", code);
      const rows = buildRows([
        event("2026-12-15T10:00:00"),
        held,
        event("2026-12-15T10:02:00"),
        event("2026-12-15T10:03:00"),
      ]);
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
    const rows = buildRows([a, b, c, d, said, later]);
    expect(rows.map((r) => r.kind)).toEqual(["day", "message", "asides", "asides", "message", "asides"]);
    expect(rows[2].kind === "asides" && rows[2].items).toEqual([a, d]);
    expect(rowHas(rows[3], b.id)).toBe(true);
    expect(rowHas(rows[5], later.id)).toBe(true);
  });

  it("keeps a row's key when older messages arrive above it", () => {
    const later = msg({ at: "2026-12-15T12:00:00" });
    const older = msg({ at: "2026-12-15T09:00:00" });
    const key = (rows: ReturnType<typeof buildRows>) => rows.find((r) => rowHas(r, later.id))?.key;
    expect(key(buildRows([older, later]))).toBe(key(buildRows([later])));
  });

  it("scales message height estimates with chat font size", () => {
    const body = String.fromCharCode(0x4e2d).repeat(120);
    const [, row] = buildRows([msg({ at: "2026-12-15T12:00:00", text: body })]);
    const hMin = estimateRow(row, 600, 13);
    const hDef = estimateRow(row, 600, 14);
    const hMax = estimateRow(row, 600, 20);
    expect(hMin).toBeLessThan(hDef);
    expect(hMax).toBeGreaterThan(hDef);
  });
});
