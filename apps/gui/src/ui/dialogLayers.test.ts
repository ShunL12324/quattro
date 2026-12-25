import { afterEach, expect, test } from "vitest";

import { closeDialogs, layers } from "./dialogLayers";

afterEach(() => {
  layers.length = 0;
});

test("closes the open dialogs from the top, unless a text is being written in one", () => {
  const closed: string[] = [];
  const open = (name: string) => {
    const el = document.createElement("div");
    layers.push({ el, close: () => void closed.push(name) });
    return el;
  };
  const field = document.createElement("textarea");
  open("under").append(field);
  open("top");
  field.value = "half a thought";
  expect(closeDialogs()).toBe(false);
  expect(closed).toEqual([]);
  field.value = " ";
  expect(closeDialogs()).toBe(true);
  expect(closed).toEqual(["top", "under"]);
});
