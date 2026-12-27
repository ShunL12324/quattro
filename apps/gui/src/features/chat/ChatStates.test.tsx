// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { EmptyGroup, OfflineBanner } from "./ChatStates";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (k: string, opts?: Record<string, unknown>) => (opts ? `${k}:${Object.values(opts).join(",")}` : k),
  }),
}));

vi.mock("../../design", () => ({
  Icon: ({ name }: { name: string }) => <span data-icon={name} />,
}));

let host: HTMLDivElement | null = null;
let root: ReturnType<typeof createRoot> | null = null;

afterEach(() => {
  vi.restoreAllMocks();
  if (root) {
    act(() => root!.unmount());
    root = null;
  }
  host?.remove();
  host = null;
});

function render(ui: React.ReactNode) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(ui));
  return host;
}

describe("Chat states", () => {
  it("EmptyGroup is one line", () => {
    const el = render(<EmptyGroup />);
    expect([el.textContent, el.querySelector(".av, button")]).toEqual(["emptyLine", null]);
  });

  it("OfflineBanner says host, state and time once, and tooltips only the address", () => {
    const el = render(
      <OfflineBanner
        host={{
          id: 7,
          name: "office-pc",
          address: "192.168.1.42:47821",
          state: "offline",
          since: "2026-12-15T10:00:00.000Z",
          error: null,
        }}
      />,
    );
    expect(el.querySelector('[role="status"]')).not.toBeNull();
    expect(el.textContent).toContain("offline.readonlySince:office-pc,rail.hoststate.offline,");
    expect(el.querySelector(".offline-since")).toBeNull();
    expect(el.querySelector(".offline-note-text")?.getAttribute("aria-description")).toBe("192.168.1.42:47821");
  });

  it("OfflineBanner omits time and tooltip when absent", () => {
    const el = render(
      <OfflineBanner
        host={{
          id: 8,
          name: "lab-mac",
          address: "",
          state: "failed",
          since: "",
          error: null,
        }}
      />,
    );
    expect(el.textContent).toBe("offline.readonly:lab-mac,rail.hoststate.failed");
    expect(el.querySelector(".offline-note-text")?.hasAttribute("data-tip")).toBe(false);
    expect(el.querySelector(".offline-note-text")?.getAttribute("aria-description")).toBeNull();
  });
});
