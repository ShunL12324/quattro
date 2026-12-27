// @vitest-environment happy-dom
import { act, useSyncExternalStore } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Api, EngineStatus, RemoteHost } from "../../lib/api";

type MiniState = { api: Api | null; hosts: RemoteHost[] };

const storeListeners = new Set<() => void>();
let miniState: MiniState = { api: null, hosts: [] };
const setMiniState = (patch: Partial<MiniState>) => {
  miniState = { ...miniState, ...patch };
  storeListeners.forEach((l) => l());
};

vi.mock("../../lib/store", () => ({
  useStore: <T,>(select: (s: MiniState) => T): T =>
    useSyncExternalStore(
      (l) => {
        storeListeners.add(l);
        return () => storeListeners.delete(l);
      },
      () => select(miniState),
    ),
}));

let hostEl: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.resetModules();
  storeListeners.clear();
  hostEl = document.body.appendChild(document.createElement("div"));
  root = createRoot(hostEl);
});

afterEach(() => {
  act(() => root.unmount());
  hostEl.remove();
});

const hostOf = (id: number, state: RemoteHost["state"], since: string): RemoteHost => ({
  id,
  name: "Mac mini",
  address: "10.0.0.2:47822",
  state,
  since,
  error: null,
});

const codexOnly: EngineStatus[] = [
  { id: "claude", available: false, missing: true, error: null },
  { id: "codex", available: true, missing: false, error: null },
  { id: "agy", available: false, missing: true, error: null },
];

describe("paired host engine status (E9)", () => {
  it("retries after an initial failure when the paired host comes back online while mounted", async () => {
    const engines = vi
      .fn<(host: number | null) => Promise<EngineStatus[]>>()
      .mockRejectedValueOnce(new Error("host offline"))
      .mockResolvedValueOnce(codexOnly);
    miniState = {
      api: { engines } as unknown as Api,
      hosts: [hostOf(2, "online", "2026-12-27T07:00:00Z")],
    };

    const { MachineContext, useDefaultEngine, useEngineStatus } = await import("./models");
    function Probe() {
      const list = useEngineStatus();
      const def = useDefaultEngine();
      return (
        <div data-default={def} data-count={list.length}>
          {list.map((s) => `${s.id}:${s.available}`).join(",")}
        </div>
      );
    }

    await act(async () => {
      root.render(
        <MachineContext.Provider value={2}>
          <Probe />
        </MachineContext.Provider>,
      );
    });
    // Initial request failed; only one request sent (deduped across useEngineStatus + useDefaultEngine).
    expect(engines).toHaveBeenCalledTimes(1);
    expect(engines).toHaveBeenCalledWith(2);
    expect(hostEl.querySelector("[data-default]")?.getAttribute("data-default")).toBe("claude");

    // Host drops offline, then returns online while the picker stays mounted.
    await act(async () => {
      setMiniState({ hosts: [hostOf(2, "offline", "2026-12-27T07:01:00Z")] });
    });
    expect(engines).toHaveBeenCalledTimes(1);

    await act(async () => {
      setMiniState({ hosts: [hostOf(2, "online", "2026-12-27T07:02:00Z")] });
    });
    await vi.waitFor(() => expect(hostEl.querySelector("[data-default]")?.getAttribute("data-default")).toBe("codex"));
    expect(engines).toHaveBeenCalledTimes(2);
    expect(hostEl.querySelector("[data-count]")?.getAttribute("data-count")).toBe("3");
  });

  it("retries on remount after a failed fetch and refreshes after an unmounted reconnect", async () => {
    const engines = vi
      .fn<(host: number | null) => Promise<EngineStatus[]>>()
      .mockRejectedValueOnce(new Error("temporary"))
      .mockResolvedValueOnce(codexOnly)
      .mockResolvedValueOnce([
        { id: "claude", available: true, missing: false, error: null },
        { id: "codex", available: true, missing: false, error: null },
        { id: "agy", available: false, missing: true, error: null },
      ]);
    miniState = {
      api: { engines } as unknown as Api,
      hosts: [hostOf(3, "online", "2026-12-27T07:00:00Z")],
    };

    const { MachineContext, useDefaultEngine } = await import("./models");
    function Probe() {
      return <span data-default={useDefaultEngine()} />;
    }

    const mount = () =>
      act(async () => {
        root.render(
          <MachineContext.Provider value={3}>
            <Probe />
          </MachineContext.Provider>,
        );
      });

    await mount();
    expect(engines).toHaveBeenCalledTimes(1);

    // Unmount and remount after failure: retries immediately even without a state change.
    await act(async () => root.render(null));
    await mount();
    await vi.waitFor(() => expect(hostEl.querySelector("span")?.getAttribute("data-default")).toBe("codex"));
    expect(engines).toHaveBeenCalledTimes(2);

    // Unmount, host reconnects with a new `since` epoch, remount: fetches fresh engine list.
    await act(async () => root.render(null));
    setMiniState({ hosts: [hostOf(3, "online", "2026-12-27T07:05:00Z")] });
    await mount();
    await vi.waitFor(() => expect(hostEl.querySelector("span")?.getAttribute("data-default")).toBe("claude"));
    expect(engines).toHaveBeenCalledTimes(3);
  });
});
