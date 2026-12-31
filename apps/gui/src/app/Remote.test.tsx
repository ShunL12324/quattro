// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import i18n, { initI18n } from "../i18n";
import type { RemoteHost, RemoteHostStatus } from "../lib/api";
import { RemoteView } from "./Remote";

const remoteHostApi = vi.fn();
const remoteNearbyApi = vi.fn().mockResolvedValue([]);
const remoteDecideApi = vi.fn().mockResolvedValue(undefined);
const remoteHostAction = vi.fn();

const mockState = {
  api: {
    remoteHost: remoteHostApi,
    remoteNearby: remoteNearbyApi,
    remoteDecide: remoteDecideApi,
  },
  remoteHost: null as RemoteHostStatus | null,
  hosts: [] as RemoteHost[],
};

vi.mock("../design", () => ({
  Icon: ({ name }: { name: string }) => <span data-icon={name} />,
}));

vi.mock("../lib/store", () => ({
  actions: {
    remoteHost: (h: RemoteHostStatus | null) => {
      mockState.remoteHost = h;
      remoteHostAction(h);
    },
    fail: vi.fn(),
  },
  useStore: (selector: (s: typeof mockState) => unknown) => selector(mockState),
}));

let host: HTMLDivElement | null = null;
let root: ReturnType<typeof createRoot> | null = null;

beforeAll(async () => {
  await initI18n("en");
});

beforeEach(async () => {
  await i18n.changeLanguage("en");
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(() => {
  remoteHostApi.mockReset();
  remoteNearbyApi.mockResolvedValue([]);
  remoteDecideApi.mockClear();
  remoteHostAction.mockClear();
  mockState.remoteHost = null;
  mockState.hosts = [];
  if (root) {
    act(() => root!.unmount());
    root = null;
  }
  host?.remove();
  host = null;
});

describe("RemoteView", () => {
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
    expect(host.textContent).toContain("Could not read remote control status");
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

  it("names both directions plainly and puts pending requests before the join code and paired devices", async () => {
    mockState.remoteHost = {
      enabled: true,
      port: 47822,
      addresses: ["192.168.1.10"],
      name: "Work PC",
      invite: {
        code: "ABCD-EFGH-JKLM",
        expires_at: new Date(Date.now() + 600_000).toISOString(),
      },
      requests: [
        {
          id: 7,
          name: "Travel MacBook",
          os: "macos",
          address: "192.168.1.44",
          at: new Date().toISOString(),
        },
      ],
      devices: [
        {
          id: 1,
          name: "Studio Mac",
          os: "macos",
          paired_at: "2026-12-20T09:00:00Z",
          online: true,
          last_seen: null,
        },
      ],
    };
    mockState.hosts = [
      {
        id: 2,
        name: "Office Mini",
        address: "192.168.1.25:47821",
        state: "online",
        since: "2026-12-28T09:00:00Z",
        error: null,
      },
    ];

    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);

    await act(async () => {
      root!.render(<RemoteView />);
      await Promise.resolve();
    });

    const headings = [...host.querySelectorAll(".settings-section-title")].map((el) => el.firstChild?.textContent);
    expect(headings).toEqual(["Share this computer's projects", "Use projects on other computers"]);
    expect(host.querySelectorAll(".settings-section-title .field-help")).toHaveLength(2);

    const hostSection = host.querySelectorAll("section.local-host")[0];
    const hostText = hostSection.textContent ?? "";
    const reqIdx = hostText.indexOf("Travel MacBook wants to connect");
    const codeIdx = hostText.indexOf("ABCD-EFGH-JKLM");
    const devIdx = hostText.indexOf("Studio Mac");
    expect(reqIdx).toBeGreaterThan(-1);
    expect(codeIdx).toBeGreaterThan(reqIdx);
    expect(devIdx).toBeGreaterThan(codeIdx);
    expect(hostText).toContain("macOS · 192.168.1.44");

    const guestSection = host.querySelectorAll("section.local-host")[1];
    expect(guestSection.textContent).toContain("Office Mini");
    expect(guestSection.querySelector("form.remote-join")).not.toBeNull();

    const allowBtn = [...hostSection.querySelectorAll<HTMLButtonElement>(".remote-actions button")].find(
      (b) => b.textContent === "Allow",
    );
    expect(allowBtn).not.toBeUndefined();
    await act(async () => {
      allowBtn!.click();
    });
    expect(remoteDecideApi).toHaveBeenCalledWith(7, true);
  });
});
