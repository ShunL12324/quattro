// @vitest-environment happy-dom
import { act, useSyncExternalStore } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type Api, ApiError, type RemoteHost, remoteKey, type Run } from "../../lib/api";
import { useRun } from "./runs";

interface MockState {
  api: Api | null;
  connected: boolean | null;
  hosts: RemoteHost[];
  liveRuns: Record<string, Run>;
}

const { getMockState, setMockState, subscribeMock } = vi.hoisted(() => {
  let state: MockState = { api: null, connected: true, hosts: [], liveRuns: {} };
  const listeners = new Set<() => void>();
  return {
    getMockState: () => state,
    setMockState: (patch: Partial<MockState>) => {
      state = { ...state, ...patch };
      listeners.forEach((l) => l());
    },
    subscribeMock: (l: () => void) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
  };
});

vi.mock("../../lib/store", () => ({
  liveKey: (groupId: number, member: string) => `${groupId}:${member}`,
  useStore: <T,>(select: (s: MockState) => T) => useSyncExternalStore(subscribeMock, () => select(getMockState())),
}));

function Probe({ groupId, runId }: { groupId: number; runId: number }) {
  const run = useRun(groupId, runId, "iris", true);
  return <div data-testid="run" data-run={run ? `${run.id}:${run.status}` : "none"} />;
}

const makeRun = (id: number): Run => ({
  id,
  group_id: 1,
  member_id: 1,
  member: "iris",
  engine: "claude",
  status: "ok",
  started_at: "2026-12-27T10:00:00Z",
  ended_at: "2026-12-27T10:00:05Z",
  error: null,
  log_path: "",
  steps: 0,
  files: [],
});

const runSpy = vi.fn();
let root: Root;
let host: HTMLElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  runSpy.mockReset();
  setMockState({
    api: { run: runSpy } as unknown as Api,
    connected: true,
    hosts: [],
    liveRuns: {},
  });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const shown = () => host.querySelector('[data-testid="run"]')?.getAttribute("data-run");

describe("useRun retry on transient errors (F9)", () => {
  it("does not cache transient failures and retries on remount", async () => {
    runSpy
      .mockRejectedValueOnce(new ApiError(null, {}, "service unavailable", 503))
      .mockResolvedValueOnce(makeRun(101));

    await act(async () => {
      root.render(<Probe groupId={1} runId={101} />);
    });
    expect(runSpy).toHaveBeenCalledTimes(1);
    expect(shown()).toBe("none");

    // Unmount and remount (e.g. switching chats or scrolling back): should retry and succeed.
    await act(async () => {
      root.unmount();
      root = createRoot(host);
      root.render(<Probe groupId={1} runId={101} />);
    });
    expect(runSpy).toHaveBeenCalledTimes(2);
    expect(shown()).toBe("101:ok");
  });

  it("retries a mounted row automatically when a paired host comes back online", async () => {
    const remoteGroupId = remoteKey(2, 5);
    setMockState({
      hosts: [{ id: 2, name: "mac", address: "10.0.0.2", state: "online", since: "", error: null }],
    });
    runSpy.mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValueOnce(makeRun(102));

    await act(async () => {
      root.render(<Probe groupId={remoteGroupId} runId={102} />);
    });
    expect(runSpy).toHaveBeenCalledTimes(1);
    expect(shown()).toBe("none");

    // Host drops offline, then returns online while the row stays mounted.
    await act(async () => {
      setMockState({
        hosts: [{ ...getMockState().hosts[0], state: "offline" }],
      });
    });
    await act(async () => {
      setMockState({
        hosts: [{ ...getMockState().hosts[0], state: "online" }],
      });
    });
    expect(runSpy).toHaveBeenCalledTimes(2);
    expect(shown()).toBe("102:ok");
  });

  it("retries a mounted local row automatically when daemon connection recovers", async () => {
    runSpy.mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValueOnce(makeRun(104));

    await act(async () => {
      root.render(<Probe groupId={1} runId={104} />);
    });
    expect(runSpy).toHaveBeenCalledTimes(1);
    expect(shown()).toBe("none");

    await act(async () => {
      setMockState({ connected: false });
    });
    await act(async () => {
      setMockState({ connected: true });
    });
    expect(runSpy).toHaveBeenCalledTimes(2);
    expect(shown()).toBe("104:ok");
  });

  it("caches 404 missing runs as null and does not retry them", async () => {
    runSpy.mockRejectedValue(new ApiError(null, {}, "not found", 404));

    await act(async () => {
      root.render(<Probe groupId={1} runId={103} />);
    });
    expect(runSpy).toHaveBeenCalledTimes(1);
    expect(shown()).toBe("none");

    await act(async () => {
      root.unmount();
      root = createRoot(host);
      root.render(<Probe groupId={1} runId={103} />);
    });
    expect(runSpy).toHaveBeenCalledTimes(1);
  });
});
