// @vitest-environment happy-dom
// Members among themselves: one line, and all of it by who talks with whom on a click.
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

import { initI18n } from "../../i18n";
import type { Message } from "../../lib/api";
import { applyFindHighlights, chatMessageId } from "./chatFind";
import { Talk } from "./Talk";

vi.mock("../../design", async (load) => ({ ...(await load<object>()), Icon: () => null }));

const say = (id: number, sender: string, to: string, text: string) =>
  ({ id, sender, mentions: [to], text, kind: "chat", attachments: [], created_at: "2026-01-15T10:00:00Z" }) as never;
const items: Message[] = [
  say(1, "mei", "jun", "Which?"),
  say(2, "chen", "hao", "When?"),
  say(3, "jun", "mei", "The second"),
];

it("folds to who and the latest, stays open when drawn again, and shows each exchange", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  await initI18n("en");
  const host = document.body.appendChild(document.createElement("div"));
  const show = async () => {
    const root = createRoot(host);
    await act(async () =>
      root.render(
        <Talk
          groupId={1}
          items={items}
          names={new Set(["mei", "jun", "chen", "hao"])}
          forms={{}}
          hold={(_, change) => change()}
        >
          {(m) => <p key={m.id}>{m.text}</p>}
        </Talk>,
      ),
    );
    return root;
  };
  const root = await show();
  expect(host.querySelector(".rp-foldlabel")!.textContent).toMatch(/Mei.*Jun.*2/);
  expect(host.querySelector(".rp-foldsub")!.textContent).toContain("The second");
  expect(host.querySelector("p")).toBeNull();
  await act(async () => host.querySelector("button")!.click());
  expect([...host.querySelectorAll("section")].map((s) => s.querySelectorAll("p").length)).toEqual([2, 1]);
  act(() => root.unmount());
  const again = await show();
  expect(host.querySelectorAll("p")).toHaveLength(3);
  act(() => again.unmount());
  host.remove();
});

it("notifies onToggle after expanding so find highlights apply immediately to revealed Talk rows", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  await initI18n("en");
  const registry = new Map<string, { ranges: Range[] }>();
  const prevCss = Object.getOwnPropertyDescriptor(globalThis, "CSS");
  const prevHighlight = Object.getOwnPropertyDescriptor(globalThis, "Highlight");
  class FakeHighlight {
    ranges: Range[];
    constructor(...ranges: Range[]) {
      this.ranges = ranges;
    }
  }
  Object.defineProperty(globalThis, "CSS", { value: { highlights: registry }, configurable: true, writable: true });
  Object.defineProperty(globalThis, "Highlight", { value: FakeHighlight, configurable: true, writable: true });

  const talkItems: Message[] = [
    say(101, "mei", "jun", "Looking at the needle"),
    say(102, "jun", "mei", "Found the needle here"),
  ];
  const host = document.body.appendChild(document.createElement("div"));
  const sync = () => applyFindHighlights(host, 2, new Set([101, 102]), 102, "needle");
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <Talk
          groupId={2}
          items={talkItems}
          names={new Set(["mei", "jun"])}
          forms={{}}
          hold={(_, change) => change()}
          onToggle={sync}
        >
          {(m) => (
            <article key={m.id} className="rp-between" id={chatMessageId(2, m.id)}>
              <div>
                <div className="rp-title">
                  <b>{m.sender}</b>
                </div>
                <div className="text quiet">
                  <p>{m.text}</p>
                </div>
              </div>
            </article>
          )}
        </Talk>,
      ),
    );
    // Initially collapsed: no Talk rows in DOM yet, so no highlights.
    sync();
    expect(registry.get("chat-hit")).toBeUndefined();
    expect(registry.get("chat-active")).toBeUndefined();

    // Programmatic click (as ChatView reveal() does without changing virtual keys): onToggle reapplies highlights.
    await act(async () => host.querySelector<HTMLElement>('[aria-expanded="false"]')!.click());
    expect(registry.get("chat-hit")?.ranges.map((r) => r.toString())).toEqual(["needle", "needle"]);
    expect(registry.get("chat-active")?.ranges.map((r) => r.toString())).toEqual(["needle"]);

    // Collapsing clears highlights for the folded rows.
    await act(async () => host.querySelector<HTMLElement>('[aria-expanded="true"]')!.click());
    expect(registry.get("chat-hit")).toBeUndefined();
    expect(registry.get("chat-active")).toBeUndefined();
  } finally {
    act(() => root.unmount());
    host.remove();
    if (prevCss) Object.defineProperty(globalThis, "CSS", prevCss);
    else delete (globalThis as { CSS?: unknown }).CSS;
    if (prevHighlight) Object.defineProperty(globalThis, "Highlight", prevHighlight);
    else delete (globalThis as { Highlight?: unknown }).Highlight;
  }
});
