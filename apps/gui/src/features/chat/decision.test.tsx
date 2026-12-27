// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { initI18n } from "../../i18n";
import type { Message } from "../../lib/api";
import { linkDecisionAnswers } from "./ChatView";
import { Decision } from "./Decision";

vi.mock("../../design", () => ({ Icon: () => null }));
vi.mock("../../lib/store", () => ({
  useStore: (pick: (s: unknown) => unknown) => pick({ api: null }),
  actions: { fail: vi.fn() },
}));

const msg = (partial: Partial<Message> & Pick<Message, "id" | "sender">): Message => ({
  group_id: 1,
  kind: "chat",
  text: "",
  mentions: [],
  reply_to: null,
  attachments: [],
  created_at: "2026-12-27T08:23:00Z",
  ...partial,
});

const askMsg = (id: number, sender: string, prompt = "Which version should we publish?"): Message =>
  msg({
    id,
    sender,
    kind: "ask",
    text: prompt,
    ask: {
      prompt,
      options: [
        { id: "A", label: "First version" },
        { id: "B", label: "Second version" },
      ],
      recommended: null,
    },
  });

const lookup = (list: Message[]) => {
  const map = new Map(list.map((m) => [m.id, m]));
  return { get: (id: number) => map.get(id) };
};

describe("linkDecisionAnswers", () => {
  it("links a plain boss message without reply_to to the open decision", () => {
    const list = [askMsg(10, "lead"), msg({ id: 11, sender: "boss", text: "Publish the second version after lunch." })];
    const { choices, replies } = linkDecisionAnswers(list, lookup(list));
    expect(choices.size).toBe(0);
    expect(replies.get(10)).toBe("Publish the second version after lunch.");
  });

  it("matches daemon routing: @all and @asker answer it, @someoneElse or reply to another message leaves it open", () => {
    const list = [
      askMsg(10, "lead"),
      msg({ id: 11, sender: "mei", text: "Build is green." }),
      msg({ id: 12, sender: "boss", text: "Thanks Mei", mentions: ["mei"] }),
      msg({ id: 13, sender: "boss", text: "Looks good", reply_to: 11 }),
      msg({ id: 14, sender: "boss", text: "@lead Ship option B", mentions: ["lead"] }),
      msg({ id: 15, sender: "boss", text: "One more thing later" }),
    ];
    const { replies } = linkDecisionAnswers(list, lookup(list));
    expect(replies.get(10)).toBe("@lead Ship option B");
  });

  it("links a plain message only to the asker's latest open question", () => {
    const list = [
      askMsg(10, "lead", "First question?"),
      askMsg(11, "lead", "Second question?"),
      msg({ id: 12, sender: "boss", text: "Go ahead with the second." }),
    ];
    const { replies } = linkDecisionAnswers(list, lookup(list));
    expect(replies.has(10)).toBe(false);
    expect(replies.get(11)).toBe("Go ahead with the second.");
  });

  it("closes all open askers reached by a plain message with no @ or @all", () => {
    const list = [
      askMsg(10, "lead", "Ship today?"),
      askMsg(11, "mei", "Include the chart?"),
      msg({ id: 12, sender: "boss", text: "Yes to both.", mentions: ["all"] }),
    ];
    const { replies } = linkDecisionAnswers(list, lookup(list));
    expect(replies.get(10)).toBe("Yes to both.");
    expect(replies.get(11)).toBe("Yes to both.");
  });

  it("does not attach a later plain message after an option choice or attachment-only reply closed the ask", () => {
    const list = [
      askMsg(10, "lead", "Pick one?"),
      msg({ id: 11, sender: "boss", reply_to: 10, text: "B: Second version", answer: { ask: 10, choice: "B" } }),
      askMsg(12, "mei", "Send the receipt?"),
      msg({ id: 13, sender: "boss", text: "   ", attachments: ["receipt.png"] }),
      msg({ id: 14, sender: "boss", text: "Unrelated follow-up" }),
    ];
    const { choices, replies } = linkDecisionAnswers(list, lookup(list));
    expect(choices.get(10)).toBe("B");
    expect(replies.has(10)).toBe(false);
    expect(replies.has(12)).toBe(false);
  });
});

describe("Decision folded row", () => {
  let root: Root;
  let host: HTMLElement;

  beforeAll(() => initI18n("en"));

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it("shows question and answer when answered via a plain chat message", () => {
    act(() =>
      root.render(
        <Decision
          m={askMsg(10, "lead", "Which version should we publish?")}
          groupId={1}
          waiting={false}
          reply="Publish the second version after lunch."
          names={new Set(["lead"])}
        />,
      ),
    );
    const summary = host.querySelector("summary")!;
    expect(summary.querySelector(".decision-done-q")?.textContent).toBe("Which version should we publish?");
    expect(summary.querySelector(".decision-done-a")?.textContent).toBe("Publish the second version after lunch.");
  });

  it("keeps the question in the folded row even when no answer text is known", () => {
    act(() =>
      root.render(
        <Decision
          m={askMsg(10, "lead", "Which version should we publish?")}
          groupId={1}
          waiting={false}
          names={new Set(["lead"])}
        />,
      ),
    );
    const summary = host.querySelector("summary")!;
    expect(summary.querySelector(".decision-done-q")?.textContent).toBe("Which version should we publish?");
    expect(summary.querySelector(".decision-done-a")?.textContent).toBe("Answered");
  });
});
