// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SETTINGS_SECTIONS, type SettingsSection } from "../lib/model/navigation";
import { Settings } from "./Settings";

const healthApi = vi.fn().mockResolvedValue({ version: "0.1.102" });
const enginesApi = vi.fn().mockResolvedValue([]);

const mockState = {
  api: {
    base: "http://127.0.0.1:47821",
    health: healthApi,
    engines: enginesApi,
  },
  appSettings: "appearance" as SettingsSection | null,
};

const listeners = new Set<() => void>();
const notify = () => {
  for (const fn of listeners) fn();
};

const appSettingsAction = vi.fn((open: boolean | SettingsSection) => {
  mockState.appSettings = open === false ? null : open === true ? SETTINGS_SECTIONS[0] : open;
  notify();
});

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (k: string) => k,
  }),
}));

vi.mock("../design", () => ({
  Icon: ({ name }: { name: string }) => <span data-icon={name} />,
}));

vi.mock("../ui/Dialog", () => ({
  DialogLayer: ({ children }: { title: string; onClose: () => void; children: ReactNode }) => (
    <div data-dialog-layer>{children}</div>
  ),
}));

vi.mock("../ui/tooltip", () => ({
  tip: () => ({}),
}));

vi.mock("../features/members/models", () => ({
  reloadEngines: vi.fn(),
}));

vi.mock("../features/stats/StatsSection", () => ({
  StatsSection: () => <div data-section-body="statistics" />,
}));

vi.mock("./Remote", () => ({
  RemoteView: () => <div data-section-body="remote" />,
}));

vi.mock("./settings/AppearanceSection", () => ({
  AppearanceSection: () => <div data-section-body="appearance" />,
}));

vi.mock("./settings/NotificationsSection", () => ({
  NotificationsSection: () => <div data-section-body="notifications" />,
}));

vi.mock("./settings/ChannelsSection", () => ({
  ChannelsSection: () => <div data-section-body="channels" />,
}));

vi.mock("./settings/EnginesSection", () => ({
  EnginesSection: () => <div data-section-body="engines" />,
}));

vi.mock("./settings/UpdateSection", () => ({
  UpdateSection: () => <div data-section-body="updates" />,
}));

vi.mock("./settings/AboutSection", () => ({
  AboutSection: () => <div data-section-body="about" />,
}));

vi.mock("../lib/store", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    actions: {
      appSettings: (open: boolean | SettingsSection) => appSettingsAction(open),
    },
    useStore: <T,>(selector: (s: typeof mockState) => T) =>
      useSyncExternalStore(
        (fn) => {
          listeners.add(fn);
          return () => listeners.delete(fn);
        },
        () => selector(mockState),
      ),
  };
});

let host: HTMLDivElement | null = null;
let root: ReturnType<typeof createRoot> | null = null;

afterEach(() => {
  healthApi.mockClear();
  enginesApi.mockClear();
  appSettingsAction.mockClear();
  mockState.appSettings = "appearance";
  if (root) {
    act(() => root!.unmount());
    root = null;
  }
  host?.remove();
  host = null;
});

function mountSettings(initial: SettingsSection = "appearance") {
  mockState.appSettings = initial;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => {
    root!.render(<Settings />);
  });
}

describe("Settings dialog navigation", () => {
  it("renders all sections in SETTINGS_SECTIONS order with stable data-section ids", () => {
    mountSettings();
    const tabs = [...host!.querySelectorAll<HTMLButtonElement>(".settings-nav [role=tab]")];
    expect(tabs.map((el) => el.dataset.section)).toEqual([...SETTINGS_SECTIONS]);
    expect(host!.querySelector('[data-section-body="appearance"]')).not.toBeNull();
  });

  it("supports ArrowDown, ArrowUp, Home, and End keyboard navigation with wraparound", () => {
    mountSettings("appearance");
    const tablist = host!.querySelector<HTMLElement>(".settings-tabs")!;
    const press = (key: string) => {
      act(() => {
        tablist.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
      });
    };

    press("ArrowDown");
    expect(mockState.appSettings).toBe("notifications");
    expect((document.activeElement as HTMLElement | null)?.dataset.section).toBe("notifications");
    expect(host!.querySelector('[data-section-body="notifications"]')).not.toBeNull();

    press("End");
    expect(mockState.appSettings).toBe("about");
    expect((document.activeElement as HTMLElement | null)?.dataset.section).toBe("about");

    press("ArrowDown");
    expect(mockState.appSettings).toBe("appearance");

    press("ArrowUp");
    expect(mockState.appSettings).toBe("about");

    press("Home");
    expect(mockState.appSettings).toBe("appearance");
    expect((document.activeElement as HTMLElement | null)?.dataset.section).toBe("appearance");
  });

  it("supports direct open, close, and keeps health/engines loading at the dialog mount boundary", () => {
    mountSettings("engines");
    expect(host!.querySelector('[data-section-body="engines"]')).not.toBeNull();
    expect(healthApi).toHaveBeenCalledTimes(1);
    expect(enginesApi).toHaveBeenCalledTimes(1);

    // switching sections does not re-trigger the dialog's mount requests
    act(() => {
      host!.querySelector<HTMLButtonElement>('[data-section="statistics"]')!.click();
    });
    expect(mockState.appSettings).toBe("statistics");
    expect(host!.querySelector('[data-section-body="statistics"]')).not.toBeNull();
    expect(healthApi).toHaveBeenCalledTimes(1);
    expect(enginesApi).toHaveBeenCalledTimes(1);

    // close button closes settings via actions.appSettings(false)
    act(() => {
      host!.querySelector<HTMLButtonElement>(".settings-close")!.click();
    });
    expect(appSettingsAction).toHaveBeenLastCalledWith(false);
    expect(mockState.appSettings).toBeNull();
  });
});
