// Windows paths in messages keep their backslashes; Markdown's own escapes still work.
import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { initI18n } from "../../i18n";
import { type Card, type Group, remoteKey } from "../../lib/api";
import { ChatGroup, findCard, getState } from "../../lib/store";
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

  it("takes the number after the word thread for a thread's, never for a task's", () => {
    expect(tok("goes on in thread #2, see #2")).toBe("goes on in thread [#2](thread:2), see [#2](card:2)");
    expect(tok("Thread **#2** and thread #card-3")).toBe("Thread **[#2](thread:2)** and thread [#card-3](card:3)");
    expect(tok("threads #2, #3 and #4; #5")).toBe(
      "threads [#2](thread:2), [#3](thread:3) and [#4](thread:4); [#5](card:5)",
    );
    expect(tok("@boss thread #2")).toBe("[@boss](mention:boss) thread [#2](thread:2)");
  });

  it("leaves code and a link's own text alone", () => {
    expect(tok("run `#12`")).toBe("run `#12`");
    expect(tok("[#12](https://x/pull/12)")).toBe("[#12](https://x/pull/12)");
    expect(tok("[PR #12](https://x/pull/12)")).toBe("[PR #12](https://x/pull/12)");
  });

  describe("TaskRef resolution across project threads and hosts", () => {
    const saved = { active: getState().active, groups: getState().groups, cards: getState().cards };
    const mount = (node: ReactNode) => {
      const host = document.createElement("div");
      document.body.appendChild(host);
      const root = createRoot(host);
      act(() => root.render(node));
      const markup = host.innerHTML;
      act(() => root.unmount());
      host.remove();
      return markup;
    };
    afterEach(() => {
      Object.assign(getState(), saved);
    });

    it("resolves thread chips from Headquarters, sibling threads, and outside ChatGroup while respecting host and project boundaries", () => {
      const remoteMain = remoteKey(1, 1);
      const remoteThread = remoteKey(1, 2);
      const groups = [
        { id: 1, name: "alpha" },
        { id: 2, name: "alpha", project: 1, title: "Thread A" },
        { id: 3, name: "alpha", project: 1, title: "Thread B" },
        { id: 10, name: "beta" },
        { id: remoteMain, name: "remote-alpha", host: 1 },
        { id: remoteThread, name: "remote-alpha", project: remoteMain, host: 1, title: "Remote thread" },
      ] as Group[];
      const card = (id: number, group_id: number, title: string) => ({ id, group_id, title }) as Card;
      const cards: Record<number, Card[]> = {
        1: [card(1, 1, "Main card")],
        2: [card(20, 2, "Thread A card")],
        3: [card(30, 3, "Thread B card")],
        10: [card(40, 10, "Other project card")],
        [remoteMain]: [card(20, remoteMain, "Remote main card")],
        [remoteThread]: [card(50, remoteThread, "Remote thread card")],
      };
      Object.assign(getState(), { active: 1, groups, cards });

      // Outside ChatGroup (e.g. TaskDetail without provider) while Headquarters is active: resolves thread cards
      const outside = mount(
        createElement(MarkdownBody, {
          text: "see #card-20, #card-30, #card-40, #card-50",
          names: new Set<string>(),
        }),
      );
      expect(outside).toContain('class="task-ref"');
      expect(outside).toContain("Thread A card");
      expect(outside).toContain("Thread B card");
      expect(outside).not.toContain("Other project card");
      expect(outside).not.toContain("Remote thread card");

      // Inside a thread's ChatGroup: resolves sibling thread and main cards, not remote card with same id
      const inThread = mount(
        createElement(
          ChatGroup.Provider,
          { value: 3 },
          createElement(MarkdownBody, { text: "see #20 and #1", names: new Set<string>() }),
        ),
      );
      expect(inThread).toContain("Thread A card");
      expect(inThread).toContain("Main card");
      expect(inThread).not.toContain("Remote main card");

      // Inside a paired computer's ChatGroup: resolves that paired project's cards, never local ones
      const inRemote = mount(
        createElement(
          ChatGroup.Provider,
          { value: remoteMain },
          createElement(MarkdownBody, { text: "see #20, #50, #30", names: new Set<string>() }),
        ),
      );
      expect(inRemote).toContain("Remote main card");
      expect(inRemote).toContain("Remote thread card");
      expect(inRemote).not.toContain("Thread A card");
      expect(inRemote).not.toContain("Thread B card");

      // "thread #3" is the thread, also where a task has its number; none of that number is left as written
      const threads = mount(
        createElement(
          ChatGroup.Provider,
          { value: 2 },
          createElement(MarkdownBody, { text: "thread #3, thread #20", names: new Set<string>() }),
        ),
      );
      expect(threads).toContain("Thread B");
      expect(threads).not.toContain("card");
      expect(threads).toContain("thread #20");

      expect(findCard(getState(), 20, remoteThread)?.title).toBe("Remote main card");
      expect(findCard(getState(), 30, remoteThread)).toBeUndefined();
    });
  });
});

describe("mentions", () => {
  it("matches member names case-insensitively and normalizes mention URLs", () => {
    const names = new Set(["mei", "Hao"]);
    expect(tokenize("@Mei and @hao and @Boss", names)).toBe(
      "[@Mei](mention:mei) and [@hao](mention:hao) and [@Boss](mention:boss)",
    );
  });

  // the same texts as the daemon's test (model.rs, mentions_inside_code_do_not_count)
  it.each([
    ["write `@fe` or ``a ` @all``", []],
    ['so:\n```sh\nsay "@fe"\n\n@all\n```\ndone', []],
    ["- so:\n  ~~~\n  @fe\n  ~~~", []],
    ["@be2 run `say @fe`, @ops too", ["be2", "ops"]],
    ["```\n@fe\n```\n@be2 ok", ["be2"]],
    ["a ` stays, @fe", ["fe"]],
    ["```\n@fe never closed", []],
    ["```\n```\n@fe", ["fe"]],
  ])("marks no mention inside code: %j", (text, marked) => {
    const out = renderToStaticMarkup(createElement(MarkdownBody, { text, names: new Set(["fe", "be2", "ops"]) }));
    expect([...out.matchAll(/class="mention[^>]*>@(\w+)/g)].map((m) => m[1])).toEqual(marked);
    expect(out).not.toContain("mention:");
  });

  it("renders capitalized @mentions as mention chips", () => {
    const out = renderToStaticMarkup(
      createElement(MarkdownBody, { text: "@Mei check with @Boss", names: new Set(["mei"]) }),
    );
    expect(out).toContain('class="mention "');
    expect(out).toContain('class="mention mention--boss"');
  });
});

describe("library links", () => {
  beforeAll(() => initI18n("en"));

  it("renders lib: links with stray or invalid percent escapes without throwing", () => {
    const malformed = html("[notes](lib:100%done.md)");
    expect(malformed).toContain("notes");
    expect(malformed).toContain('aria-description="Open 100%done.md in the knowledge base"');
    const badUtf8 = html("[bad](lib:%FF.md)");
    expect(badUtf8).toContain("bad");
    expect(badUtf8).toContain('aria-description="Open %FF.md in the knowledge base"');
    const valid = html("[encoded](lib:100%25done.md)");
    expect(valid).toContain("encoded");
    expect(valid).toContain('aria-description="Open 100%done.md in the knowledge base"');
  });
});
