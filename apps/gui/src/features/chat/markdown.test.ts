// Windows paths in messages keep their backslashes; Markdown's own escapes still work.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { MarkdownBody } from "./Markdown";
import { tokenize } from "./tokenize";

const html = (text: string) => renderToStaticMarkup(createElement(MarkdownBody, { text, names: new Set<string>() }));

describe("backslashes", () => {
  it("keeps a Windows path as written", () => {
    expect(html("see C:\\Users\\Shun\\.claude\\jobs for it")).toContain("C:\\Users\\Shun\\.claude\\jobs");
    expect(html("share \\\\server\\share\\_x")).toContain("\\\\server\\share\\_x");
  });

  it("leaves code alone", () => {
    expect(html("run `C:\\Users\\.cache`")).toContain("<code>C:\\Users\\.cache</code>");
  });

  it("still lets a backslash at a word's start escape", () => {
    expect(html("\\*not italic\\*")).toContain("*not italic");
    expect(html("\\*not italic\\*")).not.toContain("<em>");
  });
});

describe("card references", () => {
  const tok = (text: string) => tokenize(text, new Set());

  it("links every #N and #card-N, keeping the words as written", () => {
    expect(tok("see #12 and #card-5.")).toBe("see [#12](card:12) and [#card-5](card:5).");
  });

  it("leaves code and a link's own text alone", () => {
    expect(tok("run `#12`")).toBe("run `#12`");
    expect(tok("[#12](https://x/pull/12)")).toBe("[#12](https://x/pull/12)");
    expect(tok("[PR #12](https://x/pull/12)")).toBe("[PR #12](https://x/pull/12)");
  });
});
