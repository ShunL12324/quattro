// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { initI18n } from "../../i18n";
import type { Message } from "../../lib/api";
import { clearDecisionDraft, pruneDecisionDrafts } from "../../lib/decisionDrafts";
import { Decision } from "./Decision";
import { linkDecisionAnswers } from "./decisionLinks";

const postMock = vi.fn();
const failMock = vi.fn();

vi.mock("../../design", () => ({ Icon: () => null }));
vi.mock("../../lib/store", () => ({
  useStore: (pick: (s: unknown) => unknown) => pick({ api: { post: postMock } }),
  actions: {
    fail: (...args: unknown[]) => {
      failMock(...args);
    },
  },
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

  it("ignores system notices when closing open decisions with plain boss messages", () => {
    const list = [
      askMsg(10, "lead", "Ship today?"),
      msg({ id: 11, sender: "boss", kind: "system", text: "System notice" }),
      msg({ id: 12, sender: "boss", kind: "chat", text: "Yes, ship now." }),
    ];
    const { replies } = linkDecisionAnswers(list, lookup(list));
    expect(replies.get(10)).toBe("Yes, ship now.");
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

  it("only points to an answer in words where the boss's own message stands below, open or not", () => {
    act(() =>
      root.render(<Decision m={askMsg(10, "lead")} groupId={1} waiting={false} answeredBelow names={new Set()} />),
    );
    expect(host.querySelector(".decision-done-copy")?.textContent).toBe(
      "Which version should we publish?·Answered below",
    );
    expect(host.querySelector(".answer-given")).toBeNull();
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

function setTextareaValue(el: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  setter.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("Decision drafts", () => {
  let root: Root;
  let host: HTMLElement;

  beforeAll(() => initI18n("en"));

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    postMock.mockReset();
    failMock.mockReset();
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    pruneDecisionDrafts(1, []);
    pruneDecisionDrafts(2, []);
  });

  it("keeps typed reply and picked option across unmount and remount", () => {
    const m = askMsg(101, "lead");
    act(() => root.render(<Decision m={m} groupId={1} waiting names={new Set(["lead"])} />));

    // Pick option B, unmount (e.g. scrolled out of virtual window), and remount.
    act(() => {
      host.querySelectorAll<HTMLButtonElement>(".choice")[1].click();
    });
    expect(host.querySelectorAll(".choice")[1].getAttribute("aria-checked")).toBe("true");

    act(() => root.render(null));
    act(() => root.render(<Decision m={m} groupId={1} waiting names={new Set(["lead"])} />));
    expect(host.querySelectorAll(".choice")[1].getAttribute("aria-checked")).toBe("true");

    // Type a custom reply (clears option pick), unmount (e.g. Inbox closes), and remount.
    act(() => {
      setTextareaValue(host.querySelector<HTMLTextAreaElement>(".decision-reply")!, "Hold until Monday");
    });
    expect(host.querySelectorAll(".choice")[1].getAttribute("aria-checked")).toBe("false");

    act(() => root.render(null));
    act(() => root.render(<Decision m={m} groupId={1} waiting names={new Set(["lead"])} />));
    expect(host.querySelector<HTMLTextAreaElement>(".decision-reply")!.value).toBe("Hold until Monday");
  });

  it("shares live draft state between simultaneous views of the same decision", () => {
    const m = askMsg(102, "lead");
    const other = askMsg(102, "lead");
    act(() =>
      root.render(
        <div>
          <div data-view="chat">
            <Decision m={m} groupId={1} waiting names={new Set(["lead"])} />
          </div>
          <div data-view="inbox">
            <Decision m={other} groupId={1} waiting names={new Set(["lead"])} heading="h2" />
          </div>
          <div data-view="other-group">
            <Decision m={m} groupId={2} waiting names={new Set(["lead"])} />
          </div>
        </div>,
      ),
    );

    const chatBox = host.querySelector('[data-view="chat"]')!;
    const inboxBox = host.querySelector('[data-view="inbox"]')!;
    const otherGroupBox = host.querySelector('[data-view="other-group"]')!;

    act(() => {
      inboxBox.querySelectorAll<HTMLButtonElement>(".choice")[0].click();
    });
    expect(chatBox.querySelectorAll(".choice")[0].getAttribute("aria-checked")).toBe("true");
    expect(otherGroupBox.querySelectorAll(".choice")[0].getAttribute("aria-checked")).toBe("false");

    act(() => {
      setTextareaValue(chatBox.querySelector<HTMLTextAreaElement>(".decision-reply")!, "Ship with note");
    });
    expect(inboxBox.querySelector<HTMLTextAreaElement>(".decision-reply")!.value).toBe("Ship with note");
    expect(inboxBox.querySelectorAll(".choice")[0].getAttribute("aria-checked")).toBe("false");
    expect(otherGroupBox.querySelector<HTMLTextAreaElement>(".decision-reply")!.value).toBe("");
  });

  it("keeps the draft on failed send and clears it once answered", async () => {
    const m = askMsg(103, "lead");
    postMock.mockRejectedValueOnce(new Error("offline"));
    act(() => root.render(<Decision m={m} groupId={1} waiting names={new Set(["lead"])} />));

    act(() => {
      setTextareaValue(host.querySelector<HTMLTextAreaElement>(".decision-reply")!, "Keep this draft");
    });
    await act(async () => {
      host.querySelector<HTMLButtonElement>(".decision-foot .btn.primary")!.click();
    });
    expect(failMock).toHaveBeenCalledTimes(1);
    expect(host.querySelector<HTMLTextAreaElement>(".decision-reply")!.value).toBe("Keep this draft");

    // Remounting after a failed send still restores the draft.
    act(() => root.render(null));
    act(() => root.render(<Decision m={m} groupId={1} waiting names={new Set(["lead"])} />));
    expect(host.querySelector<HTMLTextAreaElement>(".decision-reply")!.value).toBe("Keep this draft");

    // Succeeding clears the draft.
    postMock.mockResolvedValueOnce(undefined);
    await act(async () => {
      host.querySelector<HTMLButtonElement>(".decision-foot .btn.primary")!.click();
    });
    act(() => root.render(null));
    act(() => root.render(<Decision m={m} groupId={1} waiting names={new Set(["lead"])} />));
    expect(host.querySelector<HTMLTextAreaElement>(".decision-reply")!.value).toBe("");

    // Answering from elsewhere (waiting -> false or pruning while unmounted) also clears the draft.
    act(() => {
      host.querySelectorAll<HTMLButtonElement>(".choice")[0].click();
    });
    act(() => root.render(<Decision m={m} groupId={1} waiting={false} names={new Set(["lead"])} />));
    act(() => root.render(<Decision m={m} groupId={1} waiting names={new Set(["lead"])} />));
    expect(host.querySelectorAll(".choice")[0].getAttribute("aria-checked")).toBe("false");

    act(() => {
      setTextareaValue(host.querySelector<HTMLTextAreaElement>(".decision-reply")!, "Stale while scrolled away");
    });
    act(() => root.render(null));
    pruneDecisionDrafts(1, []);
    act(() => root.render(<Decision m={m} groupId={1} waiting names={new Set(["lead"])} />));
    expect(host.querySelector<HTMLTextAreaElement>(".decision-reply")!.value).toBe("");
    clearDecisionDraft(1, 103);
  });
});

describe("Decision stack interaction", () => {
  let root: Root;
  let host: HTMLElement;

  beforeAll(() => initI18n("en"));

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    postMock.mockReset();
    failMock.mockReset();
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    pruneDecisionDrafts(1, []);
  });

  it("uses one column of radio choices, marks only Recommended, starts unselected, and uses Confirm answer", () => {
    const m = msg({
      id: 201,
      sender: "lead",
      kind: "ask",
      text: "Who pays the fee?",
      ask: {
        prompt: "Who pays the fee?",
        options: [
          { id: "A", label: "Shop" },
          { id: "B", label: "Refund" },
        ],
        recommended: "A",
      },
    });
    act(() => root.render(<Decision m={m} groupId={1} waiting names={new Set(["lead"])} />));

    const card = host.querySelector(".decision.open.decision-stack");
    expect(card).not.toBeNull();
    expect(host.querySelector(".choices--grid")).toBeNull();
    const choices = [...host.querySelectorAll<HTMLButtonElement>(".choices [role='radio']")];
    expect(choices).toHaveLength(2);
    expect(choices.every((c) => c.getAttribute("aria-checked") === "false")).toBe(true);
    expect(choices[0].querySelector(".radio-dot")).not.toBeNull();
    expect(choices[0].querySelector("small")?.textContent).toBe("Recommended");
    expect(choices[1].querySelector("small")).toBeNull();
    expect(choices[0].tabIndex).toBe(0);
    expect(choices[1].tabIndex).toBe(-1);

    const textarea = host.querySelector<HTMLTextAreaElement>(".decision-reply")!;
    expect(textarea.placeholder).toBe("Or write your own answer");
    const confirm = host.querySelector<HTMLButtonElement>(".decision-foot .btn.primary")!;
    expect(confirm.textContent).toBe("Confirm answer");
    expect(confirm.disabled).toBe(true);

    // ArrowDown moves selection & roving tabindex cleanly, wrapping around
    act(() => {
      choices[0].focus();
      choices[0].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    });
    expect(choices[1].getAttribute("aria-checked")).toBe("true");
    expect(choices[1].tabIndex).toBe(0);
    expect(choices[0].tabIndex).toBe(-1);
    expect(confirm.disabled).toBe(false);

    // Whitespace-only text does not enable Confirm answer
    act(() => {
      setTextareaValue(textarea, "   ");
    });
    expect(choices[1].getAttribute("aria-checked")).toBe("false");
    expect(confirm.disabled).toBe(true);
  });

  it("handles a free-reply ask with no options and submits written reply on Ctrl+Enter", async () => {
    const m = msg({
      id: 202,
      sender: "lead",
      kind: "ask",
      text: "When should the weekly stock check run?\nThe warehouse closes at 6 pm on Fridays.",
      ask: {
        prompt: "When should the weekly stock check run?\nThe warehouse closes at 6 pm on Fridays.",
        options: [],
        recommended: null,
      },
    });
    postMock.mockResolvedValueOnce(undefined);
    act(() => root.render(<Decision m={m} groupId={1} waiting names={new Set(["lead"])} />));

    expect(host.querySelector(".choices")).toBeNull();
    const textarea = host.querySelector<HTMLTextAreaElement>(".decision-reply")!;
    expect(textarea.placeholder).toBe("Your answer");
    act(() => {
      setTextareaValue(textarea, "Friday at 4 pm");
    });
    await act(async () => {
      textarea.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true, cancelable: true }),
      );
    });
    expect(postMock).toHaveBeenCalledWith(1, "Friday at 4 pm", { reply_to: 202 });
  });

  it("ignores Ctrl+Enter during IME composition and keeps draft on send error", async () => {
    const m = askMsg(203, "lead", "Ship 0.1.122 now?");
    postMock.mockRejectedValueOnce(new Error("network down"));
    act(() => root.render(<Decision m={m} groupId={1} waiting names={new Set(["lead"])} />));

    const textarea = host.querySelector<HTMLTextAreaElement>(".decision-reply")!;
    act(() => setTextareaValue(textarea, "Hold until tomorrow"));

    // IME composing Ctrl+Enter must not submit
    act(() => {
      textarea.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, isComposing: true, bubbles: true }),
      );
    });
    expect(postMock).not.toHaveBeenCalled();

    // Real submit fails -> error reported, draft kept, busy cleared
    const confirm = host.querySelector<HTMLButtonElement>(".decision-foot .btn.primary")!;
    await act(async () => {
      confirm.click();
      await Promise.resolve();
    });
    expect(failMock).toHaveBeenCalledWith("network down");
    expect(textarea.value).toBe("Hold until tomorrow");
    expect(host.querySelector(".decision")?.getAttribute("aria-busy")).toBe("false");
    expect(confirm.disabled).toBe(false);
  });

  it("keeps answered question and answer side by side and expands to read both in full", () => {
    const m = msg({
      id: 204,
      sender: "lead",
      kind: "ask",
      text: "Who pays the fee?\nThe bank keeps 0.30 each time.",
      ask: {
        prompt: "Who pays the fee?\nThe bank keeps 0.30 each time.",
        options: [
          { id: "A", label: "The shop pays it" },
          { id: "B", label: "Take it off the refund" },
        ],
        recommended: "A",
      },
    });
    act(() => root.render(<Decision m={m} groupId={1} waiting={false} choice="A" names={new Set(["lead"])} />));

    const details = host.querySelector<HTMLDetailsElement>("details.decision.answered")!;
    expect(details).not.toBeNull();
    expect(details.querySelector(".decision-done-q")?.textContent).toBe("Who pays the fee?");
    expect(details.querySelector(".decision-done-a")?.textContent).toBe("The shop pays it");
    expect(details.querySelectorAll(".answer-options li")).toHaveLength(2);
    // each once below the line: the question is not repeated, the answer is the marked option
    expect(details.querySelector(".answer-body")?.textContent).not.toContain("Who pays the fee?");
    expect(details.querySelector(".answer-body")?.textContent?.split("The shop pays it")).toHaveLength(2);
    expect(details.querySelector("li.answer-given")?.textContent).toContain("The shop pays it");
  });
});
