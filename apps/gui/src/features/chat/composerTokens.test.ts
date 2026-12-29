import { describe, expect, it } from "vitest";

import type { Card } from "../../lib/api";
import type { Teammate } from "../../lib/store";
import {
  draftMentions,
  matchPickerEntries,
  mentionBackspaceStart,
  renderDraftMirror,
  tokenBeforeCaret,
} from "./composerTokens";

const members = new Map([
  ["wren", "wren"],
  ["lead", "lead"],
]);
const canonicalName = (raw: string) => {
  const low = raw.toLowerCase();
  return low === "all" ? "all" : members.get(low);
};
const cardIds = new Set([12, 42]);

describe("composerTokens", () => {
  it("highlights valid @mentions and #card refs outside code and escapes HTML", () => {
    const html = renderDraftMirror(
      "Hi @Wren & @nobody, check #12, #card-42, #999 and `@wren #12` <tag>\n",
      canonicalName,
      cardIds,
    );
    expect(html).toBe(
      'Hi <span class="tok-at">@Wren</span> &amp; @nobody, check <span class="tok-task">#12</span>, <span class="tok-task">#card-42</span>, #999 and `@wren #12` &lt;tag&gt;\n ',
    );
  });

  it("does not take the number of a thread for a task", () => {
    expect(renderDraftMirror("thread #12, #42", canonicalName, cardIds)).toBe(
      'thread #12, <span class="tok-task">#42</span>',
    );
  });

  it("ignores @mentions inside fenced code blocks in mirror and wake targets", () => {
    const text = "```\n@wren\n```\nping @LEAD and `@all`";
    expect(renderDraftMirror(text, canonicalName, cardIds)).not.toContain('<span class="tok-at">@wren</span>');
    expect([...draftMentions(text, canonicalName)]).toEqual(["lead"]);
  });

  it("includes reply target and @all in wake targets", () => {
    expect([...draftMentions("hello", canonicalName, "wren")]).toEqual(["wren"]);
    expect([...draftMentions("@ALL look", canonicalName, "lead")]).toEqual(["all", "lead"]);
  });

  it("detects @ and # completion tokens before caret while ignoring mid-word prefixes", () => {
    expect(tokenBeforeCaret("hello @wr", 9)).toEqual({ kind: "@", q: "wr", start: 7 });
    const cjk = String.fromCodePoint(0x4e2d, 0x6587);
    expect(tokenBeforeCaret(`@${cjk}`, 3)).toEqual({ kind: "@", q: cjk, start: 1 });
    expect(tokenBeforeCaret("see #card-4", 11)).toEqual({ kind: "#", q: "card-4", start: 5 });
    expect(tokenBeforeCaret("a@wr", 4)).toBeNull();
    expect(tokenBeforeCaret("site/@wr", 8)).toBeNull();
    expect(tokenBeforeCaret("foo#12", 6)).toBeNull();
  });

  it("deletes inserted @name (with optional trailing space) as one unit on backspace", () => {
    expect(mentionBackspaceStart("hi @wren ", 9, canonicalName)).toBe(3);
    expect(mentionBackspaceStart("@all", 4, canonicalName)).toBe(0);
    expect(mentionBackspaceStart("hi @nobody ", 11, canonicalName)).toBeNull();
    expect(mentionBackspaceStart("a@wren ", 7, canonicalName)).toBeNull();
  });

  it("matches @mention members (prefix-first + @all) and open #cards for the picker", () => {
    const team = [
      { id: 1, name: "nora", role: "frontend", title: "Frontend" },
      { id: 2, name: "wren", role: "builder", title: "Design" },
    ] as Teammate[];
    const cards = [
      { id: 12, title: "Fix chat scroll", status: "doing" },
      { id: 120, title: "Done task", status: "done" },
      { id: 45, title: "Split composer", status: "todo" },
    ] as Card[];

    const atMatches = matchPickerEntries({ kind: "@", q: "w", start: 1, sel: 0 }, team, cards, "everyone");
    expect(atMatches.map((e) => e.word)).toEqual(["wren"]);

    const allMatches = matchPickerEntries({ kind: "@", q: "al", start: 1, sel: 0 }, team, cards, "everyone");
    expect(allMatches.map((e) => e.word)).toEqual(["all"]);

    const idMatches = matchPickerEntries({ kind: "#", q: "card-12", start: 1, sel: 0 }, team, cards, "everyone");
    expect(idMatches.map((e) => e.word)).toEqual(["12"]);

    const titleMatches = matchPickerEntries({ kind: "#", q: "composer", start: 1, sel: 0 }, team, cards, "everyone");
    expect(titleMatches.map((e) => e.word)).toEqual(["45"]);
  });
});
