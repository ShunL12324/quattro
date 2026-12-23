import { afterEach, expect, it, vi } from "vitest";

import { setTheme, theme } from "./theme.ts";

afterEach(() => vi.unstubAllGlobals());

it("follows the computer until a theme is chosen", () => {
  const light = Object.assign(new EventTarget(), { matches: true });
  vi.stubGlobal("matchMedia", () => light);
  const turn = (matches: boolean) => {
    light.matches = matches;
    light.dispatchEvent(new Event("change"));
  };
  expect(theme()).toBe("dark");
  setTheme("system");
  expect(theme()).toBe("light");
  turn(false);
  expect(theme()).toBe("dark");
  setTheme("light");
  turn(true);
  turn(false);
  expect(theme()).toBe("light");
});
