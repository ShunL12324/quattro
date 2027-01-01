// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import i18n, { initI18n } from "../../i18n";
import { type Group, type Member, type Paused, type RemoteHost, remoteKey, type Schedule } from "../../lib/api";
import { SchedulesView } from "./SchedulesView";

interface MockState {
  schedules: Schedule[];
  schedulesLoaded: boolean;
  groups: Group[];
  members: Record<number, Member[]>;
  pause: Paused;
  hosts: RemoteHost[];
}

const emptyPause: Paused = { all: null, projects: [], waiting: [] };

const mock = vi.hoisted(() => {
  const state: MockState = {
    schedules: [],
    schedulesLoaded: true,
    groups: [],
    members: {},
    pause: { all: null, projects: [], waiting: [] },
    hosts: [],
  };
  return {
    state,
    open: vi.fn<(id: number) => Promise<void>>(),
    stopSchedule: vi.fn<(groupId: number, id: number) => Promise<void>>(),
    confirmAction:
      vi.fn<(req: { title: string; body?: unknown; action: string; danger?: boolean }) => Promise<boolean>>(),
  };
});

vi.mock("../../lib/store", () => ({
  useStore: (select: (s: MockState) => unknown) => select(mock.state),
  actions: {
    open: (id: number) => mock.open(id),
    stopSchedule: (groupId: number, id: number) => mock.stopSchedule(groupId, id),
  },
}));
vi.mock("../../ui/confirmAction", () => ({
  confirmAction: (req: { title: string; body?: unknown; action: string; danger?: boolean }) => mock.confirmAction(req),
}));
vi.mock("../../design", () => ({
  Avatar: () => null,
  GroupMark: () => null,
  Icon: () => null,
}));

const makeSchedule = (over: Partial<Schedule> = {}): Schedule => ({
  id: 1,
  group_id: 1,
  project_id: 1,
  project_name: "Shop",
  thread_title: null,
  member_id: 1,
  member: "Lin",
  note: "Send daily summary",
  due_at: new Date(Date.now() + 3_600_000).toISOString(),
  cmd: null,
  cwd: null,
  every: 60,
  card: null,
  created_at: new Date(Date.now() - 86_400_000).toISOString(),
  checks: 0,
  last_at: null,
  last_code: null,
  last_out: null,
  repeat: { kind: "daily", at: "09:00" },
  runs: 2,
  last_fired_at: new Date(Date.now() - 3_600_000).toISOString(),
  last_run_status: "ok",
  last_run_error: null,
  last_run_at: new Date(Date.now() - 3_500_000).toISOString(),
  last_msg_id: 42,
  last_skipped_at: null,
  ...over,
});

const groups: Group[] = [
  { id: 1, name: "Shop", cwd: "~/shop", created_at: "2026-12-01T00:00:00Z" },
  { id: 2, project: 1, name: "Shop · Checkout", title: "Checkout", cwd: "~/shop", created_at: "2026-12-02T00:00:00Z" },
  { id: 10, name: "Docs", cwd: "~/docs", created_at: "2026-12-03T00:00:00Z" },
];

let root: Root | null = null;
let host: HTMLElement | null = null;

beforeAll(async () => {
  await initI18n("en");
});

beforeEach(async () => {
  await i18n.changeLanguage("en");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mock.open.mockReset().mockResolvedValue(undefined);
  mock.stopSchedule.mockReset().mockResolvedValue(undefined);
  mock.confirmAction.mockReset().mockResolvedValue(true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  vi.unstubAllGlobals();
});

function render(over: Partial<MockState> = {}) {
  mock.state = {
    schedules: [],
    schedulesLoaded: true,
    groups,
    members: {},
    pause: emptyPause,
    hosts: [],
    ...over,
  };
  act(() => root?.render(<SchedulesView />));
}

describe("SchedulesView", () => {
  it("renders a calm empty state with no create form when nothing is scheduled", () => {
    render({ schedules: [], schedulesLoaded: true });
    expect(host?.textContent).toContain("No schedules yet");
    expect(host?.querySelector("form")).toBeNull();
    expect(host?.querySelector("input")).toBeNull();
  });

  it("groups timed schedules by project, shows paused tag, jumps to thread on click, and stops on button click", async () => {
    const s1 = makeSchedule({
      id: 11,
      group_id: 2,
      project_id: 1,
      project_name: "Shop",
      thread_title: "Checkout",
      note: "Run tests",
    });
    const s2 = makeSchedule({ id: 12, group_id: 10, project_id: 10, project_name: "Docs", note: "Audit links" });
    render({
      schedules: [s2, s1],
      pause: { all: null, projects: [{ project: 1, since: "2026-12-28T00:00:00Z" }], waiting: [] },
    });

    const projectHeads = [...(host?.querySelectorAll(".sched-group-name") ?? [])].map((el) => el.textContent);
    expect(projectHeads).toEqual(["Shop", "Docs"]);
    expect(host?.querySelector(".sched-group.is-paused .sched-tag.is-paused")?.textContent).toBe("Paused");

    const openBtns = host?.querySelectorAll<HTMLButtonElement>(".sched-open") ?? [];
    act(() => openBtns[0].click());
    expect(mock.open).toHaveBeenCalledWith(2);

    const stopBtns = host?.querySelectorAll<HTMLButtonElement>(".sched-stop") ?? [];
    expect(stopBtns[0].classList.contains("btn")).toBe(true);
    expect(stopBtns[0].classList.contains("mini")).toBe(true);
    expect(stopBtns[0].textContent).toBe("End schedule");
    await act(async () => {
      stopBtns[0].click();
    });
    expect(mock.confirmAction).toHaveBeenCalledWith({
      title: "End this schedule?",
      body: "“Run tests” will be removed, and its text and times are deleted.",
      action: "End schedule",
      danger: true,
    });
    expect(mock.stopSchedule).toHaveBeenCalledWith(2, 11);
  });

  it("does not stop the schedule when the confirmation is cancelled", async () => {
    mock.confirmAction.mockResolvedValueOnce(false);
    render({ schedules: [makeSchedule({ id: 7, group_id: 1, note: "Weekly report" })] });

    const stopBtn = host?.querySelector<HTMLButtonElement>(".sched-stop");
    await act(async () => {
      stopBtn?.click();
    });
    expect(mock.confirmAction).toHaveBeenCalledWith({
      title: "End this schedule?",
      body: "“Weekly report” will be removed, and its text and times are deleted.",
      action: "End schedule",
      danger: true,
    });
    expect(mock.stopSchedule).not.toHaveBeenCalled();
    expect(stopBtn?.disabled).toBe(false);
    expect(stopBtn?.textContent).toBe("End schedule");
  });

  it("asks before ending a condition check as well", async () => {
    mock.confirmAction.mockResolvedValueOnce(false);
    const check = makeSchedule({
      id: 98,
      group_id: 2,
      project_id: 1,
      note: "Watch deploy",
      due_at: null,
      cmd: ["check-deploy"],
      repeat: null,
    });
    render({ schedules: [check] });

    const toggle = host?.querySelector<HTMLButtonElement>(".sched-checks .quiet-line");
    act(() => toggle?.click());

    const stopBtn = host?.querySelector<HTMLButtonElement>(".sched-check-row .sched-stop");
    expect(stopBtn?.classList.contains("btn")).toBe(true);
    expect(stopBtn?.classList.contains("mini")).toBe(true);
    await act(async () => {
      stopBtn?.click();
    });
    expect(mock.confirmAction).toHaveBeenCalledWith({
      title: "End this schedule?",
      body: "“Watch deploy” will be removed, and its text and times are deleted.",
      action: "End schedule",
      danger: true,
    });
    expect(mock.stopSchedule).not.toHaveBeenCalled();
  });

  it("shows an inline alert if stopping a schedule fails", async () => {
    mock.stopSchedule.mockRejectedValueOnce(new Error("daemon busy"));
    render({ schedules: [makeSchedule({ id: 5, group_id: 1 })] });

    const stopBtn = host?.querySelector<HTMLButtonElement>(".sched-stop");
    await act(async () => {
      stopBtn?.click();
    });
    expect(host?.querySelector('[role="alert"]')?.textContent).toContain("daemon busy");
  });

  it("folds --when condition checks behind a collapsed QuietLine and never displays raw command or output", () => {
    const check = makeSchedule({
      id: 99,
      group_id: 2,
      project_id: 1,
      project_name: "Shop",
      thread_title: "Checkout",
      member: "Mei",
      note: "Wait for CI build",
      due_at: null,
      cmd: ["secret-cmd", "--token=xyz"],
      cwd: "/private/build/dir",
      every: 120,
      checks: 4,
      last_out: "RAW_STDERR_LEAK_42",
      repeat: null,
    });
    render({ schedules: [check] });

    const toggle = host?.querySelector<HTMLButtonElement>(".sched-checks .quiet-line");
    expect(toggle).not.toBeNull();
    expect(toggle?.getAttribute("aria-expanded")).toBe("false");
    expect(toggle?.textContent).toContain("Condition checks running");

    act(() => toggle?.click());
    expect(toggle?.getAttribute("aria-expanded")).toBe("true");
    expect(host?.textContent).toContain("Wait for CI build");
    expect(host?.textContent).toContain("Every 2 min · 4 checks");
    expect(host?.textContent).not.toContain("secret-cmd");
    expect(host?.textContent).not.toContain("--token=xyz");
    expect(host?.textContent).not.toContain("/private/build/dir");
    expect(host?.textContent).not.toContain("RAW_STDERR_LEAK_42");
  });

  it("shows failed cause without single-line clipping, exposes full cause and time on hover and focus, and renders narrow labels", async () => {
    const stamp = new Date(2026, 11, 28, 9, 0, 0).toISOString();
    const failed = makeSchedule({
      id: 21,
      last_run_status: "failed",
      last_run_error: "Sign-in for Antigravity has expired",
      last_run_at: stamp,
    });
    const skipped = makeSchedule({
      id: 22,
      note: "Hourly sync",
      last_run_status: "ok",
      last_run_at: stamp,
      last_skipped_at: stamp,
    });
    render({ schedules: [failed, skipped] });

    const rows = [...(host?.querySelectorAll(".sched-row") ?? [])];
    expect(rows).toHaveLength(2);

    const failedOpen = rows[0].querySelector<HTMLButtonElement>(".sched-open");
    const failedLast = rows[0].querySelector<HTMLElement>(".sched-last.is-failed");
    const failedText = failedLast?.querySelector<HTMLElement>(".sched-last-text");
    expect(failedText?.textContent).toBe("Failed · Sign-in for Antigravity has expired");
    expect(failedText?.classList.contains("clip")).toBe(false);
    expect(failedLast?.getAttribute("aria-description")).toContain("Sign-in for Antigravity has expired");
    expect(failedLast?.getAttribute("aria-description")).toContain("09:00");
    expect(failedOpen?.getAttribute("aria-description")).toContain("Sign-in for Antigravity has expired");
    expect(failedOpen?.getAttribute("aria-description")).toContain("09:00");

    const labels = [...rows[0].querySelectorAll(".sched-field-label")].map((el) => el.textContent);
    expect(labels).toEqual(["Next", "Last run"]);

    const skippedOpen = rows[1].querySelector<HTMLButtonElement>(".sched-open");
    expect(skippedOpen?.getAttribute("aria-description")).toContain("while previous run was still going");

    await act(async () => {
      await i18n.changeLanguage("zh-CN");
    });
    render({ schedules: [failed] });
    const zhLabels = [...(host?.querySelectorAll(".sched-field-label") ?? [])].map((el) => el.textContent);
    expect(zhLabels).toEqual([i18n.t("app:schedules.field.next"), i18n.t("app:schedules.field.lastRun")]);
  });

  it("keeps offline and stopping states distinct on the Stop action", async () => {
    let resolveStop!: () => void;
    mock.stopSchedule.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveStop = resolve;
        }),
    );
    const local = makeSchedule({ id: 31, group_id: 1, project_id: 1, note: "Local job" });
    const remoteGroupId = remoteKey(1, 1);
    const remote = makeSchedule({
      id: 32,
      group_id: remoteGroupId,
      project_id: remoteGroupId,
      project_name: "RemoteProj",
      note: "Remote job",
    });
    render({
      schedules: [local, remote],
      hosts: [
        {
          id: 1,
          name: "Studio Mac",
          address: "192.168.1.20:47821",
          state: "offline",
          since: "2026-12-28T09:00:00Z",
          error: null,
        },
      ],
    });

    const groupsEls = [...(host?.querySelectorAll(".sched-group") ?? [])];
    expect(groupsEls[1]?.textContent).toContain("Offline");
    const stopBtns = [...(host?.querySelectorAll<HTMLButtonElement>(".sched-stop") ?? [])];
    expect(stopBtns[1]?.disabled).toBe(true);

    await act(async () => {
      stopBtns[0].click();
      await Promise.resolve();
    });
    expect(stopBtns[0].disabled).toBe(true);
    expect(stopBtns[0].textContent).toBe("Ending…");

    await act(async () => {
      resolveStop();
      await Promise.resolve();
    });
    expect(stopBtns[0].disabled).toBe(false);
  });
});
