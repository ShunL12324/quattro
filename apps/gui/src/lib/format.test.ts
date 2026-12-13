import { describe, expect, it } from "vitest";

import { askPrompt, shortTitle } from "./format";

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
