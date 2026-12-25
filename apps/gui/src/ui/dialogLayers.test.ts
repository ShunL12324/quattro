import { afterEach, expect, test, vi } from "vitest";

import { closeDialogs, layers } from "./dialogLayers";

afterEach(() => {
  layers.length = 0;
  document.body.innerHTML = "";
});

test("closes the open dialogs from the top, unless a text is being written in one", () => {
  const closed: string[] = [];
  layers.push({ close: vi.fn(() => void closed.push("under")) }, { close: vi.fn(() => void closed.push("top")) });
  document.body.innerHTML = `<dialog class="dialog-layer" open><textarea></textarea></dialog>`;
  const field = document.querySelector("textarea")!;
  field.value = "half a thought";
  expect(closeDialogs()).toBe(false);
  expect(closed).toEqual([]);
  field.value = " ";
  expect(closeDialogs()).toBe(true);
  expect(closed).toEqual(["top", "under"]);
});
