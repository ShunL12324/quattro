// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { setPref } from "../lib/prefs";
import { BootFailure, EmptyGroup, FirstGroup, LoadingGroups, OfflineBanner } from "./Launch";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (k: string, opts?: Record<string, unknown>) => (opts ? `${k}:${Object.values(opts).join(",")}` : k),
  }),
}));

vi.mock("../design", () => ({
  Avatar: ({ form }: { form?: string }) => <span className="av" data-form={form} />,
  Icon: ({ name }: { name: string }) => <span data-icon={name} />,
}));

vi.mock("../lib/store", () => ({
  actions: { newGroup: vi.fn() },
}));

vi.mock("../lib/focus", () => ({
  focusComposer: vi.fn(),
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

describe("Launch states (D12)", () => {
  it("FirstGroup renders the sculpted crew and new-group CTA", () => {
    const el = render(<FirstGroup />);
    expect(el.querySelectorAll(".launch-crew .av")).toHaveLength(3);
    expect(el.querySelector("h1")?.textContent).toBe("shell.firstGroup.title");
    expect(el.querySelector(".launch-cta")).not.toBeNull();
  });

  it("BootFailure copies the error and invokes retry", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    const onRetry = vi.fn();
    const el = render(<BootFailure error="CONFIG_READ_FAILED" onRetry={onRetry} />);

    expect(el.querySelector(".boot-reason pre")?.textContent).toBe("CONFIG_READ_FAILED");
    const buttons = el.querySelectorAll<HTMLButtonElement>(".launch-actions button");
    expect(buttons).toHaveLength(2);

    await act(async () => {
      buttons[0].click();
    });
    expect(writeText).toHaveBeenCalledWith("CONFIG_READ_FAILED");

    act(() => {
      buttons[1].click();
    });
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("LoadingGroups renders skeleton rows and status label", () => {
    const el = render(<LoadingGroups />);
    expect(el.querySelectorAll(".launch-skeleton .skeleton")).toHaveLength(3);
    expect(el.querySelector('[role="status"]')?.textContent).toContain("shell.loadingGroups");
  });

  it("EmptyGroup hides start CTA when remote host is readonly", () => {
    const editable = render(<EmptyGroup />);
    expect(editable.querySelector("button")).not.toBeNull();
    act(() => root!.unmount());
    root = null;
    editable.remove();

    const readonly = render(<EmptyGroup readonly />);
    expect(readonly.querySelector("button")).toBeNull();
  });

  it("EmptyGroup is one line in the new look", () => {
    setPref("newLook", true);
    const el = render(<EmptyGroup />);
    expect([el.textContent, el.querySelector(".av, button")]).toEqual(["emptyLine", null]);
    setPref("newLook", false);
  });

  it("OfflineBanner renders host status and timestamp", () => {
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
    expect(el.textContent).toContain("office-pc");
    expect(el.querySelector(".offline-since")).not.toBeNull();
  });
});
