// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useThreadActions } from "../../app/threadActions";
import type { Group } from "../../lib/api";
import { whole } from "../../lib/store/merge";
import { ChatComposer } from "./ChatDock";

const { open, closeThread, state } = vi.hoisted(() => {
  const open = vi.fn(() => Promise.resolve());
  const closeThread = vi.fn(() => Promise.resolve());
  return {
    open,
    closeThread,
    state: {
      api: { closeThread },
      groups: [] as Group[],
      cards: {},
      pause: { all: false, projects: [] },
      hosts: [],
    },
  };
});

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (k: string, opts?: Record<string, unknown>) => (opts ? `${k}:${Object.values(opts).join(",")}` : k),
  }),
}));

vi.mock("../../design", () => ({
  Icon: ({ name }: { name: string }) => <span data-icon={name} />,
}));

vi.mock("../../lib/store", () => ({
  useStore: (pick: (s: unknown) => unknown) => pick(state),
  getState: () => state,
  useTeam: () => [],
  workingMembers: () => [],
  EMPTY: [],
  actions: { open, fail: vi.fn(), goOn: vi.fn(), fork: vi.fn() },
}));

vi.mock("../../lib/useForms", () => ({
  useForms: () => ({}),
}));

vi.mock("./Composer", () => ({
  Composer: () => <div data-testid="composer" />,
}));

const group = (id: number, extra: Partial<Group> = {}): Group => ({
  id,
  name: `g${id}`,
  cwd: "/p",
  created_at: "2026-12-30T00:00:00Z",
  ...extra,
});

let root: Root;
let host: HTMLElement;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const render = (groupId: number, groups: Group[]) => {
  state.groups = groups;
  act(() => root.render(<ChatComposer groupId={groupId} />));
};

const buttons = () => [...host.querySelectorAll<HTMLButtonElement>(".closed-thread button")];

describe("ChatComposer closed thread line", () => {
  it("says first how the thread ended, then that it is closed", () => {
    render(2, [
      group(1, { threads: true }),
      group(2, { project: 1, title: "Buttons", closed_at: "2026-12-30T01:00:00Z", result: "Live since Monday" }),
    ]);
    expect(host.querySelector(".closed-thread > .fill")?.textContent).toBe("Live since MondayclosedThread.text");
  });

  it("names the thread a merged thread goes on in, opens it on click, and hides Reopen", () => {
    render(2, [
      group(1, { threads: true }),
      group(2, { project: 1, title: "Old plan", closed_at: "2026-12-30T01:00:00Z", merged_into: 3 }),
      group(3, { project: 1, title: "Task canvas" }),
    ]);

    const bar = host.querySelector(".closed-thread");
    expect(bar).not.toBeNull();
    expect(bar?.textContent).toContain("closedThread.merged");
    expect(buttons()).toHaveLength(1);
    expect(buttons()[0].textContent).toBe("closedThread.goesOn:Task canvas");

    act(() => buttons()[0].click());
    expect(open).toHaveBeenCalledWith(3);
  });

  it("still links to the target thread when the target is closed too", () => {
    render(2, [
      group(1, { threads: true }),
      group(2, { project: 1, title: "Old plan", closed_at: "2026-12-30T01:00:00Z", merged_into: 3 }),
      group(3, { project: 1, title: "Task canvas", closed_at: "2026-12-30T02:00:00Z" }),
    ]);

    expect(buttons()).toHaveLength(1);
    expect(buttons()[0].textContent).toBe("closedThread.goesOn:Task canvas");
    act(() => buttons()[0].click());
    expect(open).toHaveBeenCalledWith(3);
  });

  it("keeps Reopen hidden and falls back to the origin/main link if the merged target is gone", () => {
    render(2, [
      group(1, { threads: true }),
      group(2, { project: 1, title: "Old plan", closed_at: "2026-12-30T01:00:00Z", merged_into: 99 }),
    ]);

    const bar = host.querySelector(".closed-thread");
    expect(bar?.textContent).toContain("closedThread.merged");
    expect(buttons()).toHaveLength(1);
    expect(buttons()[0].textContent).toContain("closedThread.back:");
    act(() => buttons()[0].click());
    expect(open).toHaveBeenCalledWith(1);
  });

  it("keeps the normal closed line with Back and Reopen when not merged", async () => {
    render(2, [
      group(1, { threads: true }),
      group(2, { project: 1, title: "Old plan", closed_at: "2026-12-30T01:00:00Z" }),
    ]);

    const bar = host.querySelector(".closed-thread");
    expect(bar?.textContent).toContain("closedThread.text");
    expect(buttons()).toHaveLength(2);
    expect(buttons()[0].textContent).toContain("closedThread.back:");
    expect(buttons()[1].textContent).toBe("closedThread.reopen");

    await act(async () => {
      buttons()[1].click();
    });
    expect(closeThread).toHaveBeenCalledWith(2, false);
  });

  it("shows nothing for merging_into while the thread is still open", () => {
    render(2, [
      group(1, { threads: true }),
      group(2, { project: 1, title: "Old plan", merging_into: 3 }),
      group(3, { project: 1, title: "Task canvas" }),
    ]);

    expect(host.querySelector(".closed-thread")).toBeNull();
    expect(host.querySelector('[data-testid="composer"]')).not.toBeNull();
  });

  it("hides Reopen in thread actions when merged_into is set, and keeps it otherwise", () => {
    let ids: string[] = [];
    function Probe({ g }: { g: Group }) {
      ids = useThreadActions(g, () => {}).map((a) => a.id);
      return null;
    }
    const merged = group(2, { project: 1, title: "Old", closed_at: "2026-12-30T01:00:00Z", merged_into: 3 });
    const plain = group(4, { project: 1, title: "Done", closed_at: "2026-12-30T01:00:00Z" });
    state.groups = [group(1, { threads: true }), merged, group(3, { project: 1, title: "Target" }), plain];

    act(() => root.render(<Probe g={merged} />));
    expect(ids).not.toContain("reopen");

    act(() => root.render(<Probe g={plain} />));
    expect(ids).toContain("reopen");
  });

  it("names the origin action after the source message or source chat", () => {
    let originLabel: string | undefined;
    function Probe({ g }: { g: Group }) {
      originLabel = useThreadActions(g, () => {}).find((a) => a.id === "origin")?.label;
      return null;
    }
    const fromMsg = group(2, { project: 1, title: "From message", origin: { thread: 1, message: 42 } });
    const fromChat = group(3, { project: 1, title: "From chat", origin: { thread: 1, message: null } });
    state.groups = [group(1, { threads: true }), fromMsg, fromChat];

    act(() => root.render(<Probe g={fromMsg} />));
    expect(originLabel).toBe("threads.toOrigin");

    act(() => root.render(<Probe g={fromChat} />));
    expect(originLabel).toBe("threads.toOriginChat");
  });

  it("clears merged_into and merging_into when a group event omits them", () => {
    const reopened = {
      ...group(2, { project: 1, closed_at: "2026-12-30T01:00:00Z", merged_into: 3, merging_into: 3 }),
      ...whole(group(2, { project: 1 })),
    };
    expect(reopened.closed_at).toBeUndefined();
    expect(reopened.merged_into).toBeUndefined();
    expect(reopened.merging_into).toBeUndefined();
  });
});
