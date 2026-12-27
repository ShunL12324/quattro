// Windows paths in messages keep their backslashes; Markdown's own escapes still work.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { MarkdownBody } from "./Markdown";
import { separateLists, tokenize } from "./tokenize";

// the class every block carries for its spacing says nothing here
const html = (text: string) =>
  renderToStaticMarkup(createElement(MarkdownBody, { text, names: new Set<string>() })).replace(
    / class="md-block"/g,
    "",
  );

describe("list separation", () => {
  it("starts a new paragraph when an unindented sentence follows a list without a blank line", () => {
    expect(html("- one\n- two\nNext sentence.")).toBe("<ul><li>one</li><li>two</li></ul><p>Next sentence.</p>");
    expect(html("1. first\n2. second\nDone.")).toBe("<ol><li>first</li><li>second</li></ol><p>Done.</p>");
  });

  it("separates an unindented sentence after a multi-line or nested list item", () => {
    expect(html("- one\n  continued\nNext sentence.")).toBe("<ul><li>one\ncontinued</li></ul><p>Next sentence.</p>");
    expect(html("- one\n  - nested\nNext sentence.")).toContain("</ul><p>Next sentence.</p>");
  });

  it("keeps indented continuations inside the list item and leaves fenced code untouched", () => {
    expect(html("- one\n  continued")).toBe("<ul><li>one\ncontinued</li></ul>");
    expect(separateLists("```\n- one\nNext\n```")).toBe("```\n- one\nNext\n```");
  });
});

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
    // an opening bracket stays with its chip when the line wraps
    expect(tok("done (#12)")).toBe("done (\u2060[#12](card:12))");
    // i18n-ignore: a Chinese sample is the point of this line
    expect(tok("完成（#12）")).toBe("完成（\u2060[#12](card:12)）");
  });

  it("leaves code and a link's own text alone", () => {
    expect(tok("run `#12`")).toBe("run `#12`");
    expect(tok("[#12](https://x/pull/12)")).toBe("[#12](https://x/pull/12)");
    expect(tok("[PR #12](https://x/pull/12)")).toBe("[PR #12](https://x/pull/12)");
  });
});

describe("mentions", () => {
  it("matches member names case-insensitively and normalizes mention URLs", () => {
    const names = new Set(["mei", "Hao"]);
    expect(tokenize("@Mei and @hao and @Boss", names)).toBe(
      "[@Mei](mention:mei) and [@hao](mention:hao) and [@Boss](mention:boss)",
    );
  });

  it("renders capitalized @mentions as mention chips", () => {
    const out = renderToStaticMarkup(
      createElement(MarkdownBody, { text: "@Mei check with @Boss", names: new Set(["mei"]) }),
    );
    expect(out).toContain('class="mention "');
    expect(out).toContain('class="mention mention--boss"');
  });
});
