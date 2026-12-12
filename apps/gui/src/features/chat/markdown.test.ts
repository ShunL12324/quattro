// Windows paths in messages keep their backslashes; Markdown's own escapes still work.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { MarkdownBody } from "./Markdown";

const html = (text: string) =>
  renderToStaticMarkup(createElement(MarkdownBody, { text, names: new Set<string>(), cards: [] }));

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
