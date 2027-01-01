import { describe, expect, it, vi } from "vitest";

import i18n, { initI18n } from "../i18n";
import zhChat from "../i18n/locales/zh-CN/chat.json";
import { askPrompt, dayKey, fileNames, namedWhen, runError, shortTitle, triesAgainText } from "./format";

describe("dayKey", () => {
  it("works out each timestamp once, however many a chat holds", () => {
    const start = Date.parse("2026-12-24T12:00:00Z");
    const times = Array.from({ length: 30000 }, (_, i) => new Date(start + i * 1000).toISOString());
    const first = times.map(dayKey);
    const worked = vi.spyOn(Date.prototype, "getDate");
    const again = times.map(dayKey);
    const calls = worked.mock.calls.length;
    worked.mockRestore();
    expect(calls).toBe(0);
    expect(again).toEqual(first);
  });
});

describe("fileNames", () => {
  it("tells files of the same name apart by their folder, and names each file once", () => {
    expect(fileNames(["src/a/index.ts", "src/b/index.ts", "src/rank.ts", "src/rank.ts"])).toEqual([
      "a/index.ts",
      "b/index.ts",
      "rank.ts",
    ]);
    expect(fileNames(["C:\\x\\ui\\a.ts", "C:\\y\\ui\\a.ts", "a.ts"])).toEqual(["x/ui/a.ts", "y/ui/a.ts", "a.ts"]);
  });
});

describe("askPrompt", () => {
  const options = [
    { id: "A", label: "yes" },
    { id: "B", label: "no" },
  ];

  it("reads the prompt back from the text, where the file links point at the kept copies", () => {
    const m = {
      text: "See\n\n![pair](attachment:20261212-1-a.png)\n\n- A: yes (recommended)\n- B: no",
      ask: { prompt: "See\n\n![pair](<C:/x/a.png>)", options },
    };
    expect(askPrompt(m)).toBe("See\n\n![pair](attachment:20261212-1-a.png)");
  });

  it("keeps the stored prompt when the text is not prompt plus options", () => {
    const m = { text: "something else", ask: { prompt: "question", options } };
    expect(askPrompt(m)).toBe("question");
  });

  it("is the text for a message that is not a decision", () => {
    expect(askPrompt({ text: "hi", ask: null })).toBe("hi");
  });
});

describe("shortTitle", () => {
  it("keeps a short title whole", () => {
    expect(shortTitle("  Release   v0.1.32 ")).toBe("Release v0.1.32");
  });

  it("cuts a long title and ends on a word for Latin text", () => {
    expect(shortTitle("Sync library files across paired computers")).toBe("Sync library files…");
  });

  it("counts characters, not bytes, and adds the ellipsis", () => {
    const cut = shortTitle("x".repeat(25));
    expect(cut.endsWith("…")).toBe(true);
    expect(Array.from(cut)).toHaveLength(21);
  });
});

describe("namedWhen", () => {
  it("shows a time today and a named local date earlier, never a slash date like progress", async () => {
    await initI18n("en");
    const today = new Date();
    today.setHours(9, 15, 0, 0);
    expect(namedWhen(today.toISOString())).toMatch(/^\d{2}:\d{2}$/);
    const earlier = "2025-01-01T12:00:00Z";
    const en = namedWhen(earlier);
    expect(en).not.toContain("/");
    expect(en).toContain("Jan");

    await i18n.changeLanguage("zh-CN");
    const zh = namedWhen(earlier);
    expect(zh).not.toContain("/");
    expect(zh).toBe(new Intl.DateTimeFormat("zh-CN", { month: "short", day: "numeric" }).format(new Date(earlier)));

    await i18n.changeLanguage("en");
  });
});

describe("runError", () => {
  it("strips raw backticks cleanly while keeping the command text and line breaks", () => {
    expect(runError("Sign-in for Codex has expired. Run `codex login` on this computer, then try again.")).toBe(
      "Sign-in for Codex has expired. Run codex login on this computer, then try again.",
    );
    expect(runError("Check ``foo`` and `bar`\n```\ncodex login\n```\nUnclosed `cmd")).toBe(
      "Check foo and bar\ncodex login\n\nUnclosed cmd",
    );
  });
});

describe("triesAgainText", () => {
  it("formats today as HH:MM and another local day with date, with optional count in English and Chinese", async () => {
    await initI18n("en");
    const today = new Date();
    today.setHours(14, 35, 0, 0);
    const todayIso = today.toISOString();
    expect(triesAgainText(todayIso)).toBe("Tries again at 14:35");
    expect(triesAgainText(todayIso, { n: 2, of: 5 })).toBe("Tries again at 14:35 (2 of 5)");

    const otherDay = "2025-01-02T09:15:00Z";
    const enOther = triesAgainText(otherDay);
    expect(enOther).toMatch(/^Tries again at Jan \d+ \d{2}:\d{2}$/);

    await i18n.changeLanguage("zh-CN");
    expect(triesAgainText(todayIso)).toBe(zhChat.notice.triesAgain.replace("{{time}}", "14:35"));
    expect(triesAgainText(todayIso, { n: 2, of: 5 })).toBe(
      zhChat.notice.triesAgainCount.replace("{{time}}", "14:35").replace("{{n}}", "2").replace("{{of}}", "5"),
    );
    const zhDate = new Intl.DateTimeFormat("zh-CN", { month: "short", day: "numeric" }).format(new Date(otherDay));
    expect(triesAgainText(otherDay)).toContain(zhDate);
    expect(triesAgainText(otherDay)).toContain(zhChat.notice.triesAgain.replace("{{time}} ", ""));

    await i18n.changeLanguage("en");
  });
});
