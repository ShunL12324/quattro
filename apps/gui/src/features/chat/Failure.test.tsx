// @vitest-environment happy-dom
import { act, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

import i18n, { initI18n } from "../../i18n";
import zhChat from "../../i18n/locales/zh-CN/chat.json";
import type { Message } from "../../lib/api";
import type { NoticeParams } from "../../lib/notice";
import { Failure } from "./Failure";

const { api, actions, state } = vi.hoisted(() => {
  const done = () => Promise.resolve();
  const api = { memberAction: vi.fn(done), updateCard: vi.fn(done), updateWork: vi.fn(done) };
  const actions = { fail: vi.fn(), showMemberLog: vi.fn(), openCard: vi.fn(), retryMember: vi.fn(done) };
  const state: Record<string, unknown> = { api, groups: [], members: {}, cards: {}, messages: {}, retrying: {} };
  return { api, actions, state };
});
vi.mock("../../design", () => ({ Icon: () => null, Avatar: () => null }));
vi.mock("../../lib/store", () => ({
  useStore: (pick: (s: unknown) => unknown) => pick(state),
  useTeam: (id: number) => (state.members as Record<number, unknown[]>)[id] ?? [],
  getState: () => state,
  liveKey: (groupId: number, name: string) => `${groupId}:${name}`,
  actions,
}));

const failed = {
  member: "rex",
  error: "API Error: Connection refused",
  run: 71,
  seconds: 725,
  card: { id: 12, title: "Fix the rounding" },
};
const message = { id: 9, sender: "system", created_at: "2026-12-26T04:00:00Z" } as Message;

beforeAll(() => initI18n("en"));

let root: Root;
let host: HTMLElement;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  HTMLElement.prototype.showPopover ??= () => {}; // (missing in happy-dom)
  HTMLElement.prototype.hidePopover ??= () => {};
  state.groups = [
    { id: 1, thread_tasks: true },
    { id: 2, project: 1, title: "Checkout", work: { owner: "mira" } },
  ];
  state.members = {
    2: [
      { name: "rex", title: "Performance", status: "error" },
      { name: "mira", title: "App", status: "idle" },
    ],
  };
  state.cards = { 2: [{ id: 12, assignee: "rex", status: "doing" }] };
  state.messages = { 2: [message] };
  state.retrying = {};
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const show = (params: NoticeParams["turn_failed"]) =>
  act(() => root.render(<Failure m={message} groupId={2} failed={params} rowRef={createRef()} />));
const button = (words: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.includes(words));
const moreButton = () => host.querySelector<HTMLButtonElement>(".failure-report button[aria-haspopup='menu']")!;
const primaryButton = () => host.querySelector<HTMLButtonElement>(".failure-actions > .btn")!;
const click = (words: string) => act(async () => button(words)!.click());
const openMore = () => act(async () => moreButton().click());
const toggleOpen = () =>
  act(async () => host.querySelector<HTMLButtonElement>(".failure-cause, .failure-line")!.click());
const menuItems = () => [...document.querySelectorAll<HTMLElement>("[role=menuitem]")];
const choose = (name: string) =>
  act(async () =>
    menuItems()
      .find((x) => x.textContent?.includes(name))!
      .click(),
  );

it("shows a compact two-line card when Retry stands, moving duration and Open log into the opened form", async () => {
  show(failed);
  expect(host.querySelector(".failure-compact")).not.toBeNull();
  const cause = host.querySelector(".failure-cause b")?.textContent;
  expect(cause).toBe("API Error: Connection refused");
  const owner = host.querySelector(".failure-owner")?.textContent;
  expect(owner).toContain("Rex · Performance");
  expect(owner).toContain("Fix the rounding");
  expect(host.textContent).not.toContain("Failed after 12m 05s");
  expect(host.textContent).not.toContain("Checkout");

  const task = host.querySelector<HTMLButtonElement>(".failure-task")!;
  act(() => task.click());
  expect(actions.openCard).toHaveBeenCalledWith(12);

  await toggleOpen();
  expect(host.querySelector(".failure-record .failure-state")?.textContent).toBe("Failed after 12m 05s");
  await click("Open log");
  expect(actions.showMemberLog).toHaveBeenCalledWith("rex", 71);
});

it("falls back to the generic failure title when the error text is blank", async () => {
  show({ ...failed, error: "   ", seconds: undefined });
  expect(host.querySelector(".failure-cause b")?.textContent).toBe("Rex's turn failed");
  await toggleOpen();
  expect(host.querySelector(".failure-record .failure-state")?.textContent).toBe("Failed");
});

it("shows Retry as the primary button when eligible and keeps Open log, Give and Copy error in …", async () => {
  show(failed);
  expect(primaryButton().textContent).toBe("Retry");
  await click("Retry");
  expect(actions.retryMember).toHaveBeenCalledWith(2, "rex", { messageId: 9, runId: 71, cardId: 12 });

  await openMore();
  expect(menuItems().map((x) => x.textContent?.replace(/C$/, ""))).toEqual([
    "Retry",
    "Give to someone else",
    "Open log",
    "Copy error",
  ]);
  await choose("Open log");
  expect(actions.showMemberLog).toHaveBeenCalledWith("rex", 71);
});

it("gives the task to another member through the … submenu", async () => {
  show(failed);
  await openMore();
  await choose("Give to someone else");
  await choose("Mira");
  expect(api.updateCard).toHaveBeenCalledWith(2, 12, { assignee: "mira" });
});

it("shows thread title as plain text and gives on the thread when the member answers for it without a task", async () => {
  state.groups = [
    { id: 1, thread_tasks: true },
    { id: 2, project: 1, title: "Checkout", work: { owner: "rex" } },
  ];
  show({ ...failed, card: null });
  expect(host.querySelector(".failure-task")).toBeNull();
  expect(host.querySelector(".failure-owner")?.textContent).toContain("Checkout");
  await openMore();
  await choose("Give to someone else");
  await choose("Mira");
  expect(api.updateWork).toHaveBeenCalledWith(2, { owner: "mira" });
});

it("opens the same eligible actions from right click and Shift+F10, and toggles details with Enter", async () => {
  const writeText = vi.fn(() => Promise.resolve());
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  show(failed);
  const row = host.querySelector<HTMLElement>(".event-line")!;

  act(() => {
    row.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "Enter" }));
  });
  expect(host.querySelector(".failure-record")).not.toBeNull();

  act(() => {
    row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 20, clientY: 30 }));
  });
  expect(menuItems().map((x) => x.dataset.actionId)).toEqual(["retry", "give", "log", "copy"]);
  await choose("Copy error");
  expect(writeText).toHaveBeenCalledWith("API Error: Connection refused");

  act(() => {
    row.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "F10", shiftKey: true }));
  });
  expect(menuItems().map((x) => x.dataset.actionId)).toEqual(["retry", "give", "log", "copy"]);
});

it("folds superseded failures to one quiet line and keeps Give eligible per task when opened", async () => {
  const again = (card: number) => ({
    ...message,
    id: 10,
    kind: "system",
    meta: { code: "turn_failed", params: { ...failed, card: { id: card, title: "x" } } },
  });
  state.messages = { 2: [message, again(12)] };
  show(failed);
  expect(host.querySelector(".failure-quiet")).not.toBeNull();
  expect(host.querySelector(".failure-actions")).toBeNull();
  expect(host.querySelector(".failure-line")?.textContent).toContain("Rex");
  expect(host.querySelector(".failure-line")?.textContent).toContain("API Error: Connection refused");
  expect(host.querySelector(".failure-line .failure-state")?.textContent).toBe("Failed");

  await toggleOpen();
  expect(host.querySelector(".failure-full")?.textContent).toBe("API Error: Connection refused");
  await openMore();
  expect(menuItems().map((x) => x.dataset.actionId)).toEqual(["log", "copy"]);
  await openMore();

  // newer failure on another task: still quiet one-line, but this task can still be given away
  state.messages = { 2: [message, again(13)] };
  show({ ...failed });
  expect(host.querySelector(".failure-quiet")).not.toBeNull();
  await openMore();
  expect(menuItems().map((x) => x.dataset.actionId)).toEqual(["give", "log", "copy"]);
});

it("folds recovered failures to one quiet line and opens the full record with log", async () => {
  // someone else has the task by now, failure still stands -> compact card without Give
  state.cards = { 2: [{ id: 12, assignee: "mira", status: "doing" }] };
  show(failed);
  expect(primaryButton().textContent).toBe("Retry");
  await openMore();
  expect(menuItems().map((x) => x.dataset.actionId)).toEqual(["retry", "log", "copy"]);
  await openMore();

  // the member goes on again; an older daemon's notice names neither turn nor task -> quiet Recovered line
  state.members = { 2: [{ name: "rex", status: "working" }] };
  show({ member: "rex", error: "it broke" });
  expect(host.querySelector(".failure-quiet")).not.toBeNull();
  expect(host.querySelector(".failure-line .failure-state")?.textContent).toBe("Recovered");
  await toggleOpen();
  await click("Open log");
  expect(actions.showMemberLog).toHaveBeenCalledWith("rex", undefined);
  await openMore();
  expect(menuItems().map((x) => x.dataset.actionId)).toEqual(["log", "copy"]);
});

it("folds to a one-line Trying again notice while a retry is queued and switches to Recovered once running", async () => {
  state.members = { 2: [{ name: "rex", title: "Performance", status: "idle" }] };
  state.retrying = { "2:rex": { messageId: 9, runId: 71, accepted: true, token: 1 } };
  show(failed);
  expect(host.querySelector(".failure-quiet")).not.toBeNull();
  const badge = host.querySelector(".failure-line .failure-state")!;
  expect(badge.textContent).toBe("Trying again");
  expect(badge.classList.contains("retrying")).toBe(true);

  await act(async () => {
    await i18n.changeLanguage("zh-CN");
  });
  show(failed);
  expect(host.querySelector(".failure-line .failure-state")?.textContent).toBe(zhChat.notice.retrying);

  await act(async () => {
    await i18n.changeLanguage("en");
  });

  // an older failure does not show Trying again when a newer failure is retried
  state.retrying = { "2:rex": { messageId: 10, runId: 72, accepted: true, token: 2 } };
  show(failed);
  expect(host.querySelector(".failure-line .failure-state")?.textContent).toBe("Recovered");
  expect(host.querySelector(".failure-line .failure-state")?.classList.contains("retrying")).toBe(false);

  // retrying triggered from another surface (no messageId) folds the latest failure to Trying again
  state.members = { 2: [{ name: "rex", title: "Performance", status: "error" }] };
  state.retrying = { "2:rex": { cardId: 12, accepted: true, token: 4 } };
  show(failed);
  expect(host.querySelector(".failure-quiet")).not.toBeNull();
  expect(host.querySelector(".failure-line .failure-state")?.textContent).toBe("Trying again");

  // once the member starts working, the quiet line shows Recovered and the opened form keeps duration
  state.members = { 2: [{ name: "rex", title: "Performance", status: "working" }] };
  state.retrying = { "2:rex": { messageId: 9, runId: 71, accepted: true, token: 3 } };
  show(failed);
  expect(host.querySelector(".failure-quiet")).not.toBeNull();
  expect(host.querySelector(".failure-line .failure-state")?.textContent).toBe("Recovered");
  await toggleOpen();
  expect(host.querySelector(".failure-record .failure-state")?.textContent).toBe("Failed after 12m 05s");
});

it("strips raw backticks from failure text and shows multi-line errors in full when opened", async () => {
  show({
    ...failed,
    error: "Sign-in for Codex has expired.\nRun `codex login` on this computer, then try again.",
  });
  expect(host.querySelector(".failure-cause b")?.textContent).toBe("Sign-in for Codex has expired.");
  await toggleOpen();
  expect(host.querySelector(".failure-full")?.textContent).toBe(
    "Sign-in for Codex has expired.\nRun codex login on this computer, then try again.",
  );
});

it("shows the quiet line with live auto-retry schedule, raw error tooltip, and Retry in opened record and menu", async () => {
  const today = new Date();
  today.setHours(14, 35, 0, 0);
  const at = today.toISOString();
  state.members = {
    2: [
      { name: "rex", title: "Performance", status: "error", retry: { n: 2, of: 5, at } },
      { name: "mira", title: "App", status: "idle" },
    ],
  };
  // message params may carry an older retry time; UI reads live member.retry
  show({
    ...failed,
    error: "API Error: 502 Bad Gateway",
    retry: { n: 1, of: 5, at: "2026-01-01T00:00:00Z" },
  });
  expect(host.querySelector(".failure-quiet")).not.toBeNull();
  expect(host.querySelector(".failure-compact")).toBeNull();
  const summary = host.querySelector<HTMLElement>(".failure-line .failure-summary")!;
  expect(summary.textContent).toBe("Connection lost");
  expect(summary.hasAttribute("data-tip")).toBe(true);
  expect(summary.getAttribute("aria-description")).toBe("API Error: 502 Bad Gateway");
  const badge = host.querySelector(".failure-line .failure-state")!;
  expect(badge.textContent).toBe("Tries again at 14:35 (2 of 5)");
  expect(badge.classList.contains("retrying")).toBe(false);

  await toggleOpen();
  expect(host.querySelector(".failure-full")?.textContent).toBe("API Error: 502 Bad Gateway");
  await click("Retry");
  expect(actions.retryMember).toHaveBeenCalledWith(2, "rex", { messageId: 9, runId: 71, cardId: 12 });

  // Chinese wording
  await act(async () => {
    await i18n.changeLanguage("zh-CN");
  });
  show({ ...failed, error: "API Error: 502 Bad Gateway" });
  expect(host.querySelector(".failure-line .failure-summary")?.textContent).toBe(zhChat.notice.connectionLost);
  expect(host.querySelector(".failure-line .failure-state")?.textContent).toBe(
    zhChat.notice.triesAgainCount.replace("{{time}}", "14:35").replace("{{n}}", "2").replace("{{of}}", "5"),
  );
  await act(async () => {
    await i18n.changeLanguage("en");
  });

  // an older failure notice does not show member.retry
  const newer = {
    ...message,
    id: 10,
    kind: "system",
    meta: { code: "turn_failed", params: { ...failed } },
  };
  state.messages = { 2: [message, newer] };
  show({ ...failed, error: "API Error: 502 Bad Gateway" });
  expect(host.querySelector(".failure-line .failure-state")?.textContent).toBe("Failed");
});

it("shows the compact card with Tried 5 times after the last failed try", async () => {
  show({ ...failed, error: "API Error: 502 Bad Gateway", tries: 5 });
  expect(host.querySelector(".failure-compact")).not.toBeNull();
  expect(host.querySelector(".failure-tries")?.textContent).toBe("Tried 5 times");
  expect(primaryButton().textContent).toBe("Retry");

  await act(async () => {
    await i18n.changeLanguage("zh-CN");
  });
  show({ ...failed, error: "API Error: 502 Bad Gateway", tries: 5 });
  expect(host.querySelector(".failure-tries")?.textContent).toBe(
    zhChat.notice.triedTimes_other.replace("{{count}}", "5"),
  );
  await act(async () => {
    await i18n.changeLanguage("en");
  });
});
