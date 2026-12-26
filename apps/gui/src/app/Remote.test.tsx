// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { RemoteView } from "./Remote";

const remoteHostApi = vi.fn();
const remoteNearbyApi = vi.fn().mockResolvedValue([]);
const remoteHostAction = vi.fn();

const mockState = {
  api: {
    remoteHost: remoteHostApi,
    remoteNearby: remoteNearbyApi,
  },
  remoteHost: null as null | {
    enabled: boolean;
    port: number;
    addresses: string[];
    name: string;
    invite: null;
    requests: [];
    devices: [];
  },
  hosts: [],
};

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (k: string) => k,
  }),
}));

vi.mock("../design", () => ({
  Icon: ({ name }: { name: string }) => <span data-icon={name} />,
}));

vi.mock("../lib/store", () => ({
  actions: {
    remoteHost: (h: typeof mockState.remoteHost) => {
      mockState.remoteHost = h;
      remoteHostAction(h);
    },
    fail: vi.fn(),
  },
  useStore: (selector: (s: typeof mockState) => unknown) => selector(mockState),
}));

let host: HTMLDivElement | null = null;
let root: ReturnType<typeof createRoot> | null = null;

afterEach(() => {
  remoteHostApi.mockReset();
  remoteNearbyApi.mockResolvedValue([]);
  remoteHostAction.mockClear();
  mockState.remoteHost = null;
  if (root) {
    act(() => root!.unmount());
    root = null;
  }
  host?.remove();
  host = null;
});

describe("RemoteView host load failure", () => {
  it("shows a failed state with Retry when reading remote host fails, and retries cleanly", async () => {
    remoteHostApi.mockRejectedValueOnce(new Error("daemon unreachable"));
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);

    await act(async () => {
      root!.render(<RemoteView />);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(host.querySelector(".pane-state")).not.toBeNull();
    expect(host.textContent).toContain("remote.host.loadFailed");
    expect(host.textContent).toContain("daemon unreachable");

    const retry = host.querySelector<HTMLButtonElement>(".pane-state button");
    expect(retry).not.toBeNull();

    remoteHostApi.mockResolvedValueOnce({
      enabled: false,
      port: 47822,
      addresses: [],
      name: "Work PC",
      invite: null,
      requests: [],
      devices: [],
    });

    await act(async () => {
      retry!.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(remoteHostApi).toHaveBeenCalledTimes(2);
    expect(remoteHostAction).toHaveBeenCalledTimes(1);
  });
});
