// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { initI18n } from "../../i18n";
import { MemberWindow } from "./MemberWindow";
import { nameProblem } from "./names";

const { api, actions, state } = vi.hoisted(() => {
  const run = (id: number, status: string) => ({
    id,
    group_id: 2,
    member: "rex",
    engine: "claude",
    status,
    steps: 3,
    started_at: "2026-12-26T04:00:00Z",
    ended_at: (status === "running" ? null : "2026-12-26T04:05:00Z") as string | null,
    error: status === "failed" ? "Connection refused" : null,
  });
  const api = {
    runs: vi.fn(() => Promise.resolve([run(72, "ok"), run(71, "failed")])),
    runLogTail: vi.fn(() => Promise.resolve({ text: "the log\n", before: 0, end: 8 })),
    memberAction: vi.fn(() => Promise.resolve()),
    models: vi.fn(() =>
      Promise.resolve([
        { id: "large", label: "Large", default: true, efforts: ["low", "medium", "high"], default_effort: "medium" },
        { id: "small", label: "Small", default: false, efforts: [], default_effort: null },
      ]),
    ),
  };
  const actions = {
    fail: vi.fn(),
    closeMember: vi.fn(),
    runShown: vi.fn(),
    openCard: vi.fn(),
    retryMember: vi.fn(() => Promise.resolve()),
  };
  const state: Record<string, unknown> = {};
  return { api, actions, state };
});
const { goTo, goToTask, jumpToMessage } = vi.hoisted(() => ({
  goTo: vi.fn(() => Promise.resolve(true)),
  goToTask: vi.fn(() => Promise.resolve()),
  jumpToMessage: vi.fn(() => Promise.resolve()),
}));
vi.mock("../../lib/focus", () => ({ goTo, jumpToMessage }));
vi.mock("../../lib/taskPlace", () => ({ goToTask }));
vi.mock("../../design", () => ({ Icon: () => null, Avatar: () => null }));
vi.mock("../../lib/store", async (original) => ({
  ...(await original<object>()),
  useStore: (pick: (s: unknown) => unknown) => pick(state),
  getState: () => state,
  actions,
}));
vi.mock("./MemberConfig", () => ({ MemberConfigRows: () => null, SettingRow: () => null }));

beforeAll(() => initI18n("en"));

let root: Root;
let host: HTMLElement;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  HTMLElement.prototype.showPopover ??= () => {}; // (missing in happy-dom)
  HTMLElement.prototype.hidePopover ??= () => {};
  Object.assign(state, {
    api,
    active: 2,
    groups: [{ id: 2, name: "Shop" }],
    members: { 2: [{ name: "rex", title: "Mail", engine: "claude", status: "error" }] },
    cards: {},
    asks: {},
    messages: {},
    liveRuns: {},
    retrying: {},
    runSeq: 0,
    runToOpen: null,
  });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  vi.useRealTimers();
  act(() => root.unmount());
  document.body.replaceChildren(); // (a closing window leaves a copy that fades out)
});

const show = () => act(async () => root.render(<MemberWindow groupId={2} name="rex" />));

it("says under the name who the member is: title, engine, model and reasoning effort", async () => {
  const facts = async (set: object) => {
    state.members = { 2: [{ name: "rex", title: "Mail", engine: "claude", status: "idle", ...set }] };
    await show();
    return [...document.querySelectorAll(".profile-facts > span")].map((f) => f.textContent);
  };
  expect(await facts({ model: "large", effort: "high" })).toEqual([
    "Mail",
    "Claude Code",
    "Large",
    "Reasoning effort: High",
  ]);
  // what is left to the default says so
  expect(await facts({ model: null, effort: null })).toEqual([
    "Mail",
    "Claude Code",
    "Large (default)",
    "Reasoning effort: Medium (default)",
  ]);
  // a model without efforts has none to tell; one the list does not know is told by its id
  expect(await facts({ title: "", model: "small", effort: null })).toEqual(["Claude Code", "Small"]);
  expect(await facts({ model: "own-1", effort: null })).toEqual(["Mail", "Claude Code", "own-1"]);
});

it("names the task of the current turn with it, and not again among the tasks", async () => {
  state.members = { 2: [{ name: "rex", engine: "claude", status: "working", activity: "" }] };
  const task = { group_id: 2, assignee: "rex", flags: [], labels: [], children: [] };
  state.cards = {
    2: [
      { ...task, id: 5, title: "Checkout form", status: "doing" },
      { ...task, id: 6, title: "Refund fee", status: "todo" },
    ],
  };
  await show();
  const [turn, tasks] = document.querySelectorAll(".profile section");
  expect(turn.textContent).toContain("Checkout form");
  expect(tasks.textContent).toContain("Refund fee");
  expect(tasks.textContent).not.toContain("Checkout form");
});

it("says Failed on the task whose turn failed, and Blocked only where somebody marked it", async () => {
  const task = { group_id: 2, assignee: "rex", labels: [], children: [], flags: ["blocked"] };
  state.cards = {
    2: [
      { ...task, id: 5, title: "Order mails", status: "doing" },
      { ...task, id: 6, title: "Refund fee", status: "todo" },
    ],
  };
  await show();
  expect([...document.querySelectorAll(".task-link")].map((row) => row.textContent)).toEqual([
    "Order mailsFailed",
    "Refund feeBlocked",
  ]);
});

it("shows the question a member waits with on its own line, with source thread separate when elsewhere, and leads to it", async () => {
  const waits = (card: number | null, what: string) =>
    (state.members = {
      2: [{ name: "rex", engine: "claude", status: "idle", waiting: { kind: "boss", card, what, until: null } }],
    });
  const answer = () =>
    act(() => [...document.querySelectorAll("button")].find((b) => b.textContent === "See question in chat")!.click());
  waits(48, "Which colour?");
  await show();
  expect(document.querySelector(".profile-state")!.textContent).toBe("Waiting for you");
  expect(document.querySelector(".profile-detail")!.textContent).toBe("Which colour?");
  expect(document.querySelector(".profile-thread")).toBeNull();
  answer();
  expect(goToTask).toHaveBeenCalledWith(48);
  // where the question is known, it leads to it in the chat
  state.cards = { 2: [{ id: 48, group_id: 2, asks: 7 }] };
  await show();
  answer();
  expect(goTo).toHaveBeenCalledWith(2, 7);
  expect([...document.querySelectorAll("button")].some((b) => b.textContent === "Answer")).toBe(false);
  state.cards = {};

  // asked in the chat from another thread, without a card: question first, thread separate below
  state.groups = [
    { id: 1, name: "Shop", threads: true },
    { id: 2, name: "Shop · Checkout", project: 1, title: "Checkout" },
  ];
  state.active = 1;
  waits(null, "");
  state.asks = { 2: [{ id: 9, sender: "rex", text: "Ship it?" }] };
  await show();
  expect(document.querySelector(".profile-state")!.textContent).toBe("Waiting for you");
  const detail = document.querySelector(".profile-detail")!;
  const thread = document.querySelector(".profile-thread")!;
  expect(detail.textContent).toBe("Ship it?");
  expect(thread.textContent).toBe("Checkout");
  expect(detail.compareDocumentPosition(thread) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  answer();
  expect(actions.closeMember).toHaveBeenCalled();
  expect(goTo).toHaveBeenCalledWith(2, 9);
});

it("shows the current failure in the header only when the latest loaded turn matches member, thread, engine and failure", async () => {
  // Default fixture has run 72 ok before run 71 failed: uncertain, show just the state
  await show();
  expect(document.querySelector(".profile-state")!.textContent).toBe("Failed");
  expect(document.querySelector(".profile-detail")).toBeNull();

  // Matching latest failed run shows the failure line
  api.runs.mockResolvedValueOnce([
    {
      id: 75,
      group_id: 2,
      member: "rex",
      engine: "claude",
      status: "failed",
      steps: 2,
      started_at: "2026-12-26T04:00:00Z",
      ended_at: "2026-12-26T04:01:00Z",
      error: "API Error: Not logged in · Please run /login",
    },
    {
      id: 74,
      group_id: 2,
      member: "rex",
      engine: "claude",
      status: "failed",
      steps: 1,
      started_at: "2026-12-26T03:00:00Z",
      ended_at: "2026-12-26T03:01:00Z",
      error: "Connection lost",
    },
  ]);
  state.runSeq = 1;
  await show();
  expect(document.querySelector(".profile-state")!.textContent).toBe("Failed: Claude Code is not signed in");
  // said once: not in a second line, nor in the newest run's row; an older run keeps its reason
  expect(document.querySelector(".profile-detail")).toBeNull();
  expect(document.querySelector("#run-75 .run-error")).toBeNull();
  expect(document.querySelector("#run-74 .run-error")!.textContent).toBe("Connection lost");

  // Mismatched engine (e.g. member switched engine since last failed run): show just the state
  api.runs.mockResolvedValueOnce([
    {
      id: 76,
      group_id: 2,
      member: "rex",
      engine: "codex",
      status: "failed",
      steps: 2,
      started_at: "2026-12-26T04:00:00Z",
      ended_at: "2026-12-26T04:01:00Z",
      error: "Old engine error",
    },
  ]);
  state.runSeq = 2;
  await show();
  expect(document.querySelector(".profile-state")!.textContent).toBe("Failed");
  expect(document.querySelector("#run-76 .run-error")!.textContent).toBe("Old engine error");
});

it("puts Stop and the newest step first while working; earlier steps, changed files and usage figures unfold", async () => {
  state.members = { 2: [{ name: "rex", title: "Mail", engine: "claude", status: "working", activity: "" }] };
  state.liveRuns = {
    "2:rex": {
      id: 80,
      group_id: 2,
      member: "rex",
      engine: "claude",
      status: "running",
      started_at: "2026-12-26T04:00:00Z",
      ended_at: null,
      steps: 3,
      files: ["src/checkout.tsx"],
      tokens: { input: 1200, cache_read: 5000, cache_write: 0, output: 300 },
      context: { used: 20000, size: 200000 },
      recent: [
        { kind: "read", target: "a.ts" },
        { kind: "edit", target: "b.ts" },
        { kind: "run", target: "pnpm test" },
      ],
    },
  };
  await show();
  expect(document.querySelector(".usage-figures")).toBeNull();
  await act(async () => document.querySelector<HTMLButtonElement>(".profile-fold")!.click());
  const stopBtn = [...document.querySelectorAll("button")].find((b) => b.textContent === "Stop turn")!;
  const nowEl = document.querySelector(".usage-now")!;
  const earlierHead = document.querySelector(".usage-steps")!;
  const filesEl = document.querySelector(".usage-files")!;
  const figuresEl = document.querySelector(".usage-figures")!;
  expect(nowEl.textContent).toContain("3");
  expect(nowEl.textContent).toContain("pnpm");
  expect(earlierHead.textContent).toBe("Earlier steps");
  // Newest step is shown once, not repeated in earlier steps
  expect(document.querySelectorAll(".usage .seq")).toHaveLength(3);
  expect(stopBtn.compareDocumentPosition(nowEl) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(nowEl.compareDocumentPosition(earlierHead) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(earlierHead.compareDocumentPosition(filesEl) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(filesEl.compareDocumentPosition(figuresEl) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it("opens the run a failure names, not the newest", async () => {
  state.runToOpen = 71;
  await show();
  expect(api.runLogTail).toHaveBeenCalledWith(2, 71, 0, expect.any(Number));
  expect(document.getElementById("run-71")!.getAttribute("aria-expanded")).toBe("true");
  expect(document.getElementById("run-72")!.getAttribute("aria-expanded")).toBe("false");
});

it("leads to a failure in the chat, where Retry is, and shows Trying again while retrying", async () => {
  const task = { group_id: 2, assignee: "rex", labels: [], children: [], flags: [] };
  state.cards = { 2: [{ ...task, id: 12, title: "Fix rounding", status: "doing" }] };
  const meta = { code: "turn_failed", params: { member: "rex", card: { id: 12, title: "Fix rounding" } } };
  state.messages = { 2: [{ id: 31, sender: "system", kind: "system", text: "", meta }] };
  await show();
  const named = (words: string) => [...document.querySelectorAll("button")].find((b) => b.textContent === words);
  expect(named("Retry")).toBeUndefined();
  await act(async () => named("See failure in chat")!.click());
  expect(actions.closeMember).toHaveBeenCalled();
  expect(goTo).toHaveBeenCalledWith(2);
  expect(jumpToMessage).toHaveBeenCalledWith(2, 31, true);

  state.retrying = { "2:rex": { accepted: true, token: 1 } };
  await show();
  expect(document.querySelector(".profile-state")?.textContent).toBe("Trying again");
  expect(document.querySelector(".profile-detail")).toBeNull();
  expect(named("See failure in chat")).toBeUndefined();
  expect(document.querySelector(".task-link")?.textContent).toContain("Trying again");
  expect(document.querySelector(".task-link")?.textContent).not.toContain("Failed");
});

it("keeps Retry for a turn that was stopped: the chat has none for it", async () => {
  state.members = { 2: [{ name: "rex", engine: "claude", status: "stopped" }] };
  await show();
  await act(async () => [...document.querySelectorAll("button")].find((b) => b.textContent === "Retry")!.click());
  expect(actions.retryMember).toHaveBeenCalledWith(2, "rex", undefined);
});

it("shows the runs of someone who has left", async () => {
  state.members = { 2: [] };
  await show();
  expect(document.querySelector("dialog h2")!.textContent).toBe("Rex");
  expect(document.querySelectorAll(".run-row")).toHaveLength(2);
  expect(document.querySelector(".profile-setup")).toBeNull();
});

it("shows a retryable failure state when runs cannot be loaded", async () => {
  api.runs.mockRejectedValueOnce(new Error("disk I/O error"));
  await show();
  expect(document.querySelector(".pane-state")?.textContent).toContain("Couldn't load the runs.");
  expect(document.querySelector(".pane-state")?.textContent).toContain("disk I/O error");
  await act(async () => {
    document.querySelector<HTMLButtonElement>(".pane-state button")!.click();
  });
  expect(api.runs).toHaveBeenCalledTimes(2);
  expect(document.querySelectorAll(".run-row")).toHaveLength(2);
});

it("opens a clicked run immediately and retries if loading its log fails", async () => {
  api.runLogTail.mockRejectedValueOnce(new Error("log file missing"));
  await show();
  await act(async () => {
    document.getElementById("run-72")!.click();
  });
  expect(document.getElementById("run-72")!.getAttribute("aria-expanded")).toBe("true");
  expect(document.querySelector(".runlog .pane-state")?.textContent).toContain("log file missing");
  await act(async () => {
    document.querySelector<HTMLButtonElement>(".runlog .pane-state button")!.click();
  });
  expect(api.runLogTail).toHaveBeenCalledTimes(2);
  expect(document.querySelector(".runlog")?.textContent).toContain("the log");
});

it("keeps refreshing a running log every 5 s after a failed read, hiding the error when log text is already shown", async () => {
  vi.useFakeTimers();
  api.runs.mockResolvedValueOnce([
    {
      id: 73,
      group_id: 2,
      member: "rex",
      engine: "claude",
      status: "running",
      steps: 1,
      started_at: "2026-12-26T04:00:00Z",
      ended_at: null,
      error: null,
    },
  ]);
  api.runLogTail
    .mockResolvedValueOnce({ text: "step 1\n", before: 0, end: 7 })
    .mockRejectedValueOnce(new Error("daemon restarting"))
    .mockResolvedValueOnce({ text: "step 2\n", before: 7, end: 14 });
  await show();
  await act(async () => {
    document.getElementById("run-73")!.click();
  });
  expect(document.querySelector(".runlog")?.textContent).toContain("step 1");
  expect(document.querySelector(".runlog .pane-state")).toBeNull();

  // transient failure: keep the existing log on screen and retry in 5 s
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });
  expect(api.runLogTail).toHaveBeenCalledTimes(2);
  expect(document.querySelector(".runlog")?.textContent).toContain("step 1");
  expect(document.querySelector(".runlog .pane-state")).toBeNull();

  // next 5 s tick recovers and appends new output
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });
  expect(api.runLogTail).toHaveBeenCalledTimes(3);
  expect(api.runLogTail).toHaveBeenLastCalledWith(2, 73, 7, expect.any(Number));
  expect(document.querySelector(".runlog")?.textContent).toContain("step 1");
  expect(document.querySelector(".runlog")?.textContent).toContain("step 2");
});

it("shows Retry when a running log fails with no text yet, and recovers automatically on the 5 s tick", async () => {
  vi.useFakeTimers();
  api.runs.mockResolvedValueOnce([
    {
      id: 74,
      group_id: 2,
      member: "rex",
      engine: "claude",
      status: "running",
      steps: 1,
      started_at: "2026-12-26T04:00:00Z",
      ended_at: null,
      error: null,
    },
  ]);
  api.runLogTail
    .mockRejectedValueOnce(new Error("daemon restarting"))
    .mockResolvedValueOnce({ text: "started\n", before: 0, end: 8 });
  await show();
  await act(async () => {
    document.getElementById("run-74")!.click();
  });
  expect(document.querySelector(".runlog .pane-state")?.textContent).toContain("daemon restarting");
  expect(document.querySelector(".runlog .pane-state button")?.textContent).toBe("Retry");

  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });
  expect(api.runLogTail).toHaveBeenCalledTimes(2);
  expect(document.querySelector(".runlog .pane-state")).toBeNull();
  expect(document.querySelector(".runlog")?.textContent).toContain("started");
});

it("rejects names already taken by another member", () => {
  const taken = new Set(["Mei", "dawei"]);
  expect(nameProblem("mei", taken)).toBe("Already used by another member");
  expect(nameProblem("dawei", taken)).toBe("Already used by another member");
  expect(nameProblem("fang", taken)).toBeNull();
});

it("stops polling when history shows the cached live run has ended", async () => {
  vi.useFakeTimers();
  state.liveRuns = { "2:rex": { id: 72, status: "running", started_at: "2026-12-26T04:00:00Z", steps: 1 } };
  await show();
  await act(async () => {
    document.getElementById("run-72")!.click();
  });
  expect(api.runLogTail).toHaveBeenCalledTimes(1);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });
  expect(api.runLogTail).toHaveBeenCalledTimes(1);
});

it("shows only Trying again without Blocked on a retrying task row", async () => {
  state.members = { 2: [{ name: "rex", title: "Performance", engine: "claude", status: "error" }] };
  state.cards = {
    2: [{ id: 12, group_id: 2, title: "Fix the rounding", assignee: "rex", status: "doing", flags: ["blocked"] }],
  };
  state.retrying = { "2:rex": { cardId: 12, accepted: true, token: 1 } };
  await show();
  const flags = [...document.querySelectorAll(".task-links .task-flag")].map((el) => el.textContent);
  expect(flags).toEqual(["Trying again"]);
});

it("shows when the next automatic try comes in neutral tone on the member window and its task link", async () => {
  const today = new Date();
  today.setHours(14, 35, 0, 0);
  state.members = {
    2: [
      {
        name: "rex",
        title: "Performance",
        engine: "claude",
        status: "error",
        retry: { n: 2, of: 5, at: today.toISOString() },
      },
    ],
  };
  state.cards = {
    2: [{ id: 12, group_id: 2, title: "Fix the rounding", assignee: "rex", status: "doing", flags: [] }],
  };
  await show();
  const statusEl = document.querySelector<HTMLElement>(".profile-state")!;
  expect(statusEl.textContent).toBe("Tries again at 14:35");
  expect(statusEl.className).not.toContain("bad");
  expect(document.querySelector(".chat-link")?.className.trim()).toBe("chat-link");
  expect(document.querySelector(".task-link")?.textContent).toBe("Fix the roundingTries again at 14:35");
  expect(document.querySelector(".task-link .task-flag")?.classList.contains("dim")).toBe(true);
});
