import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Markdown } from "./Markdown.tsx";

const members = new Set(["kai", "iris", "stella", "rex"]);
const html = (body: string, youLabel = "你") =>
  renderToStaticMarkup(createElement(Markdown, { body, members, youLabel }));

describe("Markdown", () => {
  it("wraps content in kit Prose and renders @mentions via kit Mention", () => {
    const out = html("请 @iris 和 @boss 看一下。");
    expect(out).toContain("data-prose");
    expect(out).toContain("@iris</span>");
    expect(out).toContain('<span data-you="true">@你</span>');
  });

  it("renders lists, inline code, tables, and autolinks without className or style", () => {
    const out = html(
      [
        "希望：",
        "",
        "- 第一点 `pnpm check`",
        "- 第二点 https://example.com/docs",
        "紧跟在列表后的段落。",
        "",
        "| 列 | 值 |",
        "| --- | --- |",
        "| A | 1 |",
      ].join("\n"),
    );
    expect(out).toContain("<ul>");
    expect(out).toContain("<code>pnpm check</code>");
    expect(out).toContain('href="https://example.com/docs"');
    expect(out).toContain("</ul><p>紧跟在列表后的段落。</p>");
    expect(out).toContain("<table>");
  });

  it("preserves Windows paths and leaves code mentions untouched", () => {
    const out = html("看 `C:\\Users\\Shun\\.quattro` 和 `@iris` 以及 C:\\work\\quattro\\.env");
    expect(out).toContain("<code>C:\\Users\\Shun\\.quattro</code>");
    expect(out).toContain("<code>@iris</code>");
    expect(out).toContain("C:\\work\\quattro\\.env");
  });

  it("strips unsafe javascript: links", () => {
    const out = html("[click](javascript:alert(1))");
    expect(out).not.toContain("javascript:");
  });
});
