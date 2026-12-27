import { describe, expect, it } from "vitest";

import {
  alertsBoss,
  callsBoss,
  canFoldBetweenMembers,
  canGroupAsFollowup,
  collectsChatMedia,
  countsAsUnread,
  isSearchableMessage,
  type MessageKind,
  showsRunSummary,
  updatesLastAt,
  updatesLastLine,
} from "./messages";

const ALL_KINDS: MessageKind[] = ["chat", "ask", "system", "aside"];

describe("message kind rules", () => {
  it("defines searchability, media collection, follow-up grouping, folding, and rail updates per kind", () => {
    expect(ALL_KINDS.map((kind) => isSearchableMessage({ kind }))).toEqual([true, true, false, false]);
    expect(ALL_KINDS.map((kind) => collectsChatMedia({ kind }))).toEqual([true, true, false, false]);
    expect(ALL_KINDS.map((kind) => canGroupAsFollowup({ kind }))).toEqual([true, false, false, false]);
    expect(ALL_KINDS.map((kind) => canFoldBetweenMembers({ kind }))).toEqual([true, false, false, false]);
    expect(ALL_KINDS.map((kind) => updatesLastAt({ kind }))).toEqual([true, true, true, false]);
    expect(ALL_KINDS.map((kind) => updatesLastLine({ kind }))).toEqual([true, true, false, true]);
  });

  it("keeps unread counts distinct from boss alerts and run summaries", () => {
    expect(ALL_KINDS.map((kind) => countsAsUnread({ kind, sender: "kai" }))).toEqual([true, true, true, false]);
    expect(ALL_KINDS.map((kind) => countsAsUnread({ kind, sender: "boss" }))).toEqual([false, false, false, false]);

    expect(ALL_KINDS.map((kind) => alertsBoss({ kind, sender: "kai" }))).toEqual([true, true, false, false]);
    expect(ALL_KINDS.map((kind) => alertsBoss({ kind, sender: "boss" }))).toEqual([false, false, false, false]);

    expect(ALL_KINDS.map((kind) => showsRunSummary({ kind, sender: "kai" }))).toEqual([true, true, false, false]);
    expect(ALL_KINDS.map((kind) => showsRunSummary({ kind, sender: "boss" }))).toEqual([false, false, false, false]);
  });

  it("treats asks as calling the boss even without an explicit mention", () => {
    expect(callsBoss({ kind: "chat", mentions: [] })).toBe(false);
    expect(callsBoss({ kind: "chat", mentions: ["boss"] })).toBe(true);
    expect(callsBoss({ kind: "ask", mentions: [] })).toBe(true);
    expect(callsBoss({ kind: "system", mentions: [] })).toBe(false);
    expect(callsBoss({ kind: "aside", mentions: [] })).toBe(false);
  });

  it("falls back safely for an unknown future wire kind without folding it as chatter", () => {
    const unknown = "status" as MessageKind;
    expect(isSearchableMessage({ kind: unknown })).toBe(true);
    expect(collectsChatMedia({ kind: unknown })).toBe(true);
    expect(countsAsUnread({ kind: unknown, sender: "kai" })).toBe(true);
    expect(alertsBoss({ kind: unknown, sender: "kai" })).toBe(true);
    expect(callsBoss({ kind: unknown, mentions: [] })).toBe(false);
    expect(canFoldBetweenMembers({ kind: unknown })).toBe(false);
  });
});
