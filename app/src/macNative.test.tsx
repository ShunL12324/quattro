// What the page does with macOS: notification clicks and permission, and ⌘-clicks on links.
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { type Runtime, RuntimeProvider } from "./hooks.tsx";
import { openCommandClicks } from "./macLinks.ts";
import { listenNotificationClicks } from "./notify.ts";
import { Settings } from "./pages/Settings.tsx";
import { _resetPrefsForTests } from "./prefs.ts";
import { Store } from "./store.ts";
import { getText } from "./text.ts";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

beforeEach(() => {
  localStorage.clear();
  _resetPrefsForTests();
});
afterEach(() => {
  clearMocks();
  document.body.replaceChildren();
});

it("opens the post of the click that started the app, and of later clicks, once each", async () => {
  let clicked: { project: number; postN: number } | null = { project: 2, postN: 7 };
  let signal: (() => void) | undefined;
  mockIPC((command, args) => {
    if (command === "take_clicked_post") {
      const post = clicked;
      clicked = null;
      return post;
    }
    if (command === "plugin:event|listen") {
      const { handler } = args as { handler: number };
      const internals = (
        window as unknown as { __TAURI_INTERNALS__: { runCallback: (id: number, e: unknown) => void } }
      ).__TAURI_INTERNALS__;
      signal = () => internals.runCallback(handler, { event: "notify-open", id: 1, payload: null });
      return 1;
    }
    return undefined;
  });
  const opened = vi.fn();
  listenNotificationClicks(opened);
  await vi.waitFor(() => expect(opened).toHaveBeenCalledTimes(1));
  expect(opened).toHaveBeenLastCalledWith(2, 7);

  clicked = { project: 2, postN: 8 };
  signal!();
  await vi.waitFor(() => expect(opened).toHaveBeenCalledTimes(2));
  expect(opened).toHaveBeenLastCalledWith(2, 8);
});

it("shows notifications as off, and why, while the Mac refuses them", async () => {
  let allowed = false;
  mockIPC((command) => (command === "allow_notifications" ? allowed : undefined));
  const t = getText().settings;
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
  const on = () => box.querySelector<HTMLInputElement>('[role="switch"]')!.checked;
  await vi.waitFor(() => expect(on()).toBe(false));
  expect(box.textContent).toContain(t.notifyBlocked);

  allowed = true;
  await act(async () => void window.dispatchEvent(new Event("focus")));
  await vi.waitFor(() => expect(on()).toBe(true));
  expect(box.textContent).toContain(t.notifyNote);
  await act(async () => root.unmount());
});

it("opens a link in the browser on ⌘-click, and leaves plain clicks and other addresses alone", () => {
  const calls: unknown[] = [];
  mockIPC((command, args) => void calls.push([command, args]));
  const stop = openCommandClicks();
  document.body.innerHTML =
    '<a id="web" href="https://example.com/a"><b>a</b></a><a id="file" href="file:///etc/x">b</a>';
  const click = (at: string, metaKey: boolean) => {
    const e = new MouseEvent("click", { bubbles: true, cancelable: true, composed: true, metaKey });
    document.querySelector(at)!.dispatchEvent(e);
    return e.defaultPrevented;
  };
  expect(click("#web b", true)).toBe(true);
  expect(calls).toEqual([["plugin:opener|open_url", { url: "https://example.com/a" }]]);
  click("#web b", false);
  click("#file", true);
  stop();
  expect(calls).toHaveLength(1);
});
