import { describe, expect, it } from "vitest";

import { separateLists, tokenize } from "./tokenize.ts";

describe("separateLists", () => {
  it("inserts a blank line when an unindented sentence follows a list", () => {
    expect(separateLists("- one\n- two\nNext.")).toBe("- one\n- two\n\nNext.");
    expect(separateLists("1. first\n2. second\nDone.")).toBe("1. first\n2. second\n\nDone.");
  });

  it("keeps indented continuations and fenced code blocks untouched", () => {
    expect(separateLists("- one\n  continued")).toBe("- one\n  continued");
    expect(separateLists("```\n- one\nNext\n```")).toBe("```\n- one\nNext\n```");
  });
});

describe("tokenize", () => {
  const names = new Set(["kai", "iris", "stella", "rex"]);

  it("turns known member @mentions and @boss into mention links", () => {
    expect(tokenize("请 @iris 和 @boss 看一下", names)).toBe(
      "请 [@iris](mention:iris) 和 [@boss](mention:boss) 看一下",
    );
  });

  it("ignores unknown names, emails, and mentions inside code", () => {
    expect(tokenize("email foo@kai.dev and `@iris` and @nobody", names)).toBe(
      "email foo@kai.dev and `@iris` and @nobody",
    );
  });

  it("preserves Windows path backslashes outside code", () => {
    expect(tokenize("see C:\\Users\\Shun\\.quattro and \\\\server\\share\\_x", names)).toBe(
      "see C:\\\\Users\\\\Shun\\\\.quattro and \\\\\\\\server\\\\share\\\\_x",
    );
    expect(tokenize("run `C:\\Users\\.cache`", names)).toBe("run `C:\\Users\\.cache`");
  });
});
