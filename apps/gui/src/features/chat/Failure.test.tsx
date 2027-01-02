// @vitest-environment happy-dom
import { act, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

import i18n, { initI18n } from "../../i18n";
import zhChat from "../../i18n/locales/zh-CN/chat.json";
import type { Message } from "../../lib/api";
import type { NoticeParams } from "../../lib/notice";
import { Failure } from "./Failure";

const { api, actions, state, goToTask } = vi.hoisted(() => {
  const done = () => Promise.resolve();
  const api = { memberAction: vi.fn(done), updateCard: vi.fn(done), updateWork: vi.fn(done), runs: vi.fn() };
  const actions = { fail: vi.fn(), showMemberLog: vi.fn(), retryMember: vi.fn(done) };
  const state: Record<string, unknown> = {
    api,
    groups: [],
    members: {},
    cards: {},
    messages: {},
    retrying: {},
    runSeq: 0,
  };
  return { api, actions, state, goToTask: vi.fn() };
});
vi.mock("../../design", () => ({ Icon: () => null, Avatar: () => null }));
vi.mock("../../lib/taskPlace", () => ({ goToTask }));
vi.mock("../../lib/store", () => ({
  useStore: (pick: (s: unknown) => unknown) => pick(state),
  useTeam: (id: number) => (state.members as Record<number, unknown[]>)[id] ?? [],
  getState: () => state,
  findCard: (s: { cards: Record<number, { id: number }[]> }, id: number) =>
    Object.values(s.cards)
      .flat()
      .find((c) => c.id === id),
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

/** The member's newest turns, newest first; 71 is the one that failed. */
const turns = (...list: [number, string][]) => {
  api.runs.mockImplementation(() => Promise.resolve([...list, [71, "failed"]].map(([id, status]) => ({ id, status }))));
  state.runSeq = (state.runSeq as number) + 1;
};
const is = (status: string) => (state.members = { 2: [{ name: "rex", title: "Performance", status }] });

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
      { name: "rex", title: "Performance", engine: "codex", status: "error" },
      { name: "mira", title: "App", status: "idle" },
    ],
  };
  state.active = 2;
  state.cards = { 2: [{ id: 12, group_id: 2, assignee: "rex", status: "doing" }] };
  state.messages = { 2: [message] };
  state.retrying = {};
  turns();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const show = (params: NoticeParams["turn_failed"]) =>
  act(async () => root.render(<Failure m={message} groupId={2} failed={params} rowRef={createRef()} />));
const says = () => host.querySelector(".failure-line .failure-state")?.textContent;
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
  await show(failed);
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
  expect(goToTask).toHaveBeenCalledWith(12);

  await toggleOpen();
  expect(host.querySelector(".failure-record .failure-state")?.textContent).toBe("Failed after 12m 05s");
  await click("Open log");
  expect(actions.showMemberLog).toHaveBeenCalledWith("rex", 71);
});

it("falls back to the generic failure title when the error text is blank", async () => {
  await show({ ...failed, error: "   ", seconds: undefined });
  expect(host.querySelector(".failure-cause b")?.textContent).toBe("Rex's turn failed");
  await toggleOpen();
  expect(host.querySelector(".failure-record .failure-state")?.textContent).toBe("Failed");
});

it("shows Retry as the primary button when eligible and keeps Open log, Give and Copy error in …", async () => {
  await show(failed);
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
  await show(failed);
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
  await show({ ...failed, card: null });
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
  await show(failed);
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
  await show(failed);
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
  await show({ ...failed });
  expect(host.querySelector(".failure-quiet")).not.toBeNull();
  await openMore();
  expect(menuItems().map((x) => x.dataset.actionId)).toEqual(["give", "log", "copy"]);
});

it("folds a failure the member went on from to one quiet line and opens the full record with log", async () => {
  // someone else has the task by now, failure still stands -> compact card without Give
  state.cards = { 2: [{ id: 12, assignee: "mira", status: "doing" }] };
  await show(failed);
  expect(primaryButton().textContent).toBe("Retry");
  await openMore();
  expect(menuItems().map((x) => x.dataset.actionId)).toEqual(["retry", "log", "copy"]);
  await openMore();

  // the member goes on again; an older daemon's notice names neither turn nor task -> quiet line that claims nothing
  state.members = { 2: [{ name: "rex", status: "working" }] };
  await show({ member: "rex", error: "it broke" });
  expect(host.querySelector(".failure-quiet")).not.toBeNull();
  expect(host.querySelector(".failure-line .failure-state")?.textContent).toBe("Failed");
  await toggleOpen();
  await click("Open log");
  expect(actions.showMemberLog).toHaveBeenCalledWith("rex", undefined);
  await openMore();
  expect(menuItems().map((x) => x.dataset.actionId)).toEqual(["log", "copy"]);
});

it("folds to a one-line Trying again notice while a retry is queued and goes on saying so once it runs", async () => {
  state.members = { 2: [{ name: "rex", title: "Performance", status: "idle" }] };
  state.retrying = { "2:rex": { messageId: 9, runId: 71, accepted: true, token: 1 } };
  await show(failed);
  expect(host.querySelector(".failure-quiet")).not.toBeNull();
  const badge = host.querySelector(".failure-line .failure-state")!;
  expect(badge.textContent).toBe("Trying again");
  expect(badge.classList.contains("retrying")).toBe(true);

  await act(async () => {
    await i18n.changeLanguage("zh-CN");
  });
  await show(failed);
  expect(host.querySelector(".failure-line .failure-state")?.textContent).toBe(zhChat.notice.retrying);

  await act(async () => {
    await i18n.changeLanguage("en");
  });

  // an older failure does not show Trying again when a newer failure is retried
  state.retrying = { "2:rex": { messageId: 10, runId: 72, accepted: true, token: 2 } };
  await show(failed);
  expect(host.querySelector(".failure-line .failure-state")?.textContent).toBe("Failed");
  expect(host.querySelector(".failure-line .failure-state")?.classList.contains("retrying")).toBe(false);

  // retrying triggered from another surface (no messageId) folds the latest failure to Trying again
  state.members = { 2: [{ name: "rex", title: "Performance", status: "error" }] };
  state.retrying = { "2:rex": { cardId: 12, accepted: true, token: 4 } };
  await show(failed);
  expect(host.querySelector(".failure-quiet")).not.toBeNull();
  expect(host.querySelector(".failure-line .failure-state")?.textContent).toBe("Trying again");

  // once the member starts working, the quiet line still says Trying again and the opened form keeps duration
  state.members = { 2: [{ name: "rex", title: "Performance", status: "working" }] };
  state.retrying = { "2:rex": { messageId: 9, runId: 71, accepted: true, token: 3 } };
  await show(failed);
  expect(host.querySelector(".failure-quiet")).not.toBeNull();
  expect(host.querySelector(".failure-line .failure-state")?.textContent).toBe("Trying again");
  await toggleOpen();
  expect(host.querySelector(".failure-record .failure-state")?.textContent).toBe("Failed after 12m 05s");
});

it("says what is to be repaired, and the engine's own words in full without backticks when opened", async () => {
  await show({
    ...failed,
    error: "Sign-in for Codex has expired.\nRun `codex login` on this computer, then try again.",
  });
  expect(host.querySelector(".failure-cause b")?.textContent).toBe("Codex is not signed in");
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
  await show({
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
  await show({ ...failed, error: "API Error: 502 Bad Gateway" });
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
  await show({ ...failed, error: "API Error: 502 Bad Gateway" });
  expect(host.querySelector(".failure-line .failure-state")?.textContent).toBe("Failed");
});

it("shows the compact card with Tried 5 times after the last failed try", async () => {
  await show({ ...failed, error: "API Error: 502 Bad Gateway", tries: 5 });
  expect(host.querySelector(".failure-compact")).not.toBeNull();
  expect(host.querySelector(".failure-tries")?.textContent).toBe("Tried 5 times");
  expect(primaryButton().textContent).toBe("Retry");
  expect(host.querySelector(".failure-cause b")?.textContent).toBe("Connection lost");
  await toggleOpen();
  expect(host.textContent?.match(/Tried 5 times/g)).toHaveLength(1);
  expect(host.querySelector(".failure-full")?.textContent).toBe("API Error: 502 Bad Gateway");
  await toggleOpen();

  await act(async () => {
    await i18n.changeLanguage("zh-CN");
  });
  await show({ ...failed, error: "API Error: 502 Bad Gateway", tries: 5 });
  expect(host.querySelector(".failure-tries")?.textContent).toBe(
    zhChat.notice.triedTimes_other.replace("{{count}}", "5"),
  );
  await act(async () => {
    await i18n.changeLanguage("en");
  });
});

it("says Recovered only once a turn after the failure succeeded", async () => {
  const lost = { ...failed, error: "API Error: 502 Bad Gateway", retry: { n: 1, of: 5, at: "2026-12-26T04:02:00Z" } };
  // a try runs: it may fail as the last one did
  is("working");
  turns([72, "running"]);
  await show(lost);
  expect(says()).toBe("Trying again");
  expect(host.querySelector(".failure-summary")?.textContent).toBe("Connection lost");

  // it failed again, without a notice of its own, and the next one runs
  is("error");
  turns([72, "failed"]);
  await show({ ...lost });
  // (idle for a moment before the next try begins)
  is("idle");
  await show({ ...lost });
  expect(says()).toBe("");
  is("working");
  turns([73, "running"], [72, "failed"]);
  await show({ ...lost });
  expect(says()).toBe("Trying again");

  // it succeeded, and stays so in the turns after it
  is("idle");
  turns([73, "ok"], [72, "failed"]);
  await show({ ...lost });
  expect(says()).toBe("Recovered");
  is("working");
  turns([74, "running"], [73, "ok"], [72, "failed"]);
  await show({ ...lost });
  expect(says()).toBe("Recovered");
});

it("reads what came of a failure after a reload, and claims nothing before that", async () => {
  let tell = (_: unknown) => {};
  const pending = () =>
    api.runs.mockImplementation(
      () =>
        new Promise((done) => {
          tell = done;
        }),
    );
  const read = (...list: [number, string][]) =>
    act(async () => tell([...list, [71, "failed"]].map(([id, status]) => ({ id, status }))));
  is("working");
  pending();
  await show(failed);
  expect(says()).toBe("");
  await read([72, "running"]);
  expect(says()).toBe("Trying again");

  // the turn just ended: nothing is claimed until it is known how
  is("idle");
  pending();
  await show({ ...failed });
  expect(says()).toBe("");
  await read([72, "ok"]);
  expect(says()).toBe("Recovered");
});

it("does not say Recovered for a member who has not run since", async () => {
  is("idle");
  await show(failed);
  expect(says()).toBe("Failed");
});
