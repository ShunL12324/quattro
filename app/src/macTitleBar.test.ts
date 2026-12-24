import { clearMocks, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { afterEach, expect, it } from "vitest";

import { matchTitleBar } from "./macTitleBar.ts";
import { setPrefs } from "./prefs.ts";

const root = document.documentElement;

afterEach(() => {
  clearMocks();
  root.removeAttribute("style");
  setPrefs({ theme: "system" });
});

it("keeps the Mac title bar in the colour and theme of the page", async () => {
  const calls: unknown[] = [];
  mockWindows("main");
  mockIPC((command, args) => void calls.push([command, (args as { value: unknown }).value]));
  setPrefs({ theme: "system" });
  root.style.setProperty("--base", "#101012");
  matchTitleBar();
  expect(calls).toEqual([
    ["plugin:window|set_theme", null],
    ["plugin:window|set_background_color", "#101012"],
  ]);

  calls.length = 0;
  setPrefs({ theme: "light" });
  root.style.setProperty("--base", "#e3e5e9");
  root.dataset.theme = "light";
  await new Promise((done) => setTimeout(done));
  expect(calls).toEqual([
    ["plugin:window|set_theme", "light"],
    ["plugin:window|set_background_color", "#e3e5e9"],
  ]);
});
