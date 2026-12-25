// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from "vitest";

const load = () => {
  vi.resetModules();
  return import("./prefs");
};
beforeEach(() => {
  localStorage.clear();
  delete document.documentElement.dataset.look;
});

it("the new look is off until it is switched on, and stays as it was left", async () => {
  const look = () => document.documentElement.dataset.look;
  const first = await load();
  first.startPrefs();
  expect([first.initialPrefs().newLook, look()]).toEqual([false, undefined]);
  first.setPref("newLook", true);
  expect(look()).toBe("new");

  const again = await load();
  delete document.documentElement.dataset.look;
  again.startPrefs();
  expect([again.initialPrefs().newLook, look()]).toEqual([true, "new"]);
  again.setPref("newLook", false);
  expect(look()).toBeUndefined();
});
