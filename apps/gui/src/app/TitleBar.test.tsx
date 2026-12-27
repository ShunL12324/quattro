// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const winMock = vi.hoisted(() => vi.fn());

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (k: string) => k, i18n: { language: "en" } }) }));
vi.mock("../design", () => ({ Icon: () => null, LogoMark: () => null, Wordmark: () => null }));
vi.mock("../design/helpers", () => ({ iconMotion: vi.fn() }));
vi.mock("../lib/api", () => ({ inTauri: true }));
vi.mock("../lib/store", () => ({
  useStore: (select: (s: { draining: boolean; connected: boolean; waitsFor: string[]; api: null }) => unknown) =>
    select({ draining: false, connected: true, waitsFor: [], api: null }),
  actions: {},
}));
vi.mock("../lib/platform", () => ({ isMac: false, win: winMock }));

import { TitleBar } from "./TitleBar";

let root: Root;
let host: HTMLElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  winMock.mockReset();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("catches window handle rejections on resize and caption button clicks", async () => {
  interface RejectionEmitter {
    on: (event: "unhandledRejection", fn: (reason: unknown) => void) => void;
    off: (event: "unhandledRejection", fn: (reason: unknown) => void) => void;
  }
  const nodeProcess = (globalThis as { process?: RejectionEmitter }).process;
  expect(nodeProcess).toBeDefined();

  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => {
    unhandled.push(reason);
  };
  nodeProcess?.on("unhandledRejection", onUnhandled);
  try {
    winMock.mockRejectedValue(new Error("window detached"));
    act(() => root.render(<TitleBar railCompact={false} onToggleRail={() => {}} lights={null} />));

    await act(async () => {
      window.dispatchEvent(new Event("resize"));
      for (const btn of host.querySelectorAll<HTMLButtonElement>(".win-btns button")) btn.click();
      await new Promise<void>((r) => {
        setTimeout(r, 0);
      });
    });

    expect(winMock).toHaveBeenCalled();
    expect(unhandled).toEqual([]);
  } finally {
    nodeProcess?.off("unhandledRejection", onUnhandled);
  }
});
