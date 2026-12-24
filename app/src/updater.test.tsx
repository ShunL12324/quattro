// The way of an update through the app: found quietly, told on the settings page, done on a click.
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { type Runtime, RuntimeProvider } from "./hooks.tsx";
import { Settings } from "./pages/Settings.tsx";
import { Store } from "./store.ts";
import { getText } from "./text.ts";
import { _resetUpdaterForTests, checkForUpdate } from "./updater.ts";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

beforeEach(() => vi.stubEnv("DEV", false));
afterEach(() => {
  _resetUpdaterForTests();
  clearMocks();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

const t = getText().settings.update;

async function open() {
  const box = document.body.appendChild(document.createElement("div"));
  const root = createRoot(box);
  const runtime = { store: new Store(), connection: {} } as Runtime;
  await act(async () =>
    root.render(
      <RuntimeProvider runtime={runtime}>
        <Settings />
      </RuntimeProvider>,
    ),
  );
  const button = (label: string) => [...box.querySelectorAll("button")].find((b) => b.textContent === label);
  return { box, button, close: () => act(async () => root.unmount()) };
}

it("offers a newer version, downloads it on a click and restarts", async () => {
  const calls: string[] = [];
  mockIPC((command) => {
    calls.push(command);
    if (command === "plugin:updater|check") return { rid: 1, currentVersion: "0.5.0", version: "0.5.1", rawJson: {} };
    if (command === "plugin:updater|download") return 2;
    return undefined;
  });
  const page = await open();
  await act(async () => checkForUpdate(true));
  expect(page.box.textContent).toContain(t.installNote("0.5.1"));
  await act(async () => page.button(t.install)!.click());
  await vi.waitFor(() => expect(calls.at(-1)).toBe("plugin:process|restart"));
  const steps = calls.filter((c) => /updater\|(check|download|install)|process/.test(c));
  expect(steps).toEqual([
    "plugin:updater|check",
    "plugin:updater|download",
    "plugin:updater|install",
    "plugin:process|restart",
  ]);
  await page.close();
});

it("does not blame the network when nothing was released yet", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  mockIPC((command) => {
    if (command === "plugin:updater|check") throw "Could not fetch a valid release JSON from the remote";
    return undefined;
  });
  const page = await open();
  await act(async () => page.button(t.check)!.click());
  await vi.waitFor(() => expect(page.box.textContent).toContain(t.noneYet));
  expect(page.box.textContent).not.toContain(t.checkFailed);
  expect(page.button(t.check)).toBeTruthy();
  await page.close();
});

it("says a failure only to who asked, and can be tried again", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  let there = false;
  mockIPC((command) => {
    if (command === "plugin:updater|check") {
      if (!there) throw new Error("offline");
      return { rid: 1, currentVersion: "0.5.0", version: "0.5.1", rawJson: {} };
    }
    if (command === "plugin:updater|download") throw new Error("the signature is wrong");
    return undefined;
  });
  const page = await open();
  await act(async () => checkForUpdate(true));
  expect(page.box.textContent).not.toContain(t.checkFailed);
  await act(async () => page.button(t.check)!.click());
  await vi.waitFor(() => expect(page.box.textContent).toContain(t.checkFailed));

  there = true;
  await act(async () => page.button(t.retry)!.click());
  await vi.waitFor(() => expect(page.button(t.install)).toBeTruthy());
  await act(async () => page.button(t.install)!.click());
  await vi.waitFor(() => expect(page.box.textContent).toContain(t.installFailed));
  // what is there now is looked up again
  await act(async () => page.button(t.retry)!.click());
  await vi.waitFor(() => expect(page.button(t.install)).toBeTruthy());
  await page.close();
});
