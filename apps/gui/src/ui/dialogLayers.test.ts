import { afterEach, expect, test } from "vitest";

import { closeDialogs, layers, pushLayer, topDialog } from "./dialogLayers";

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

test("Esc closes the top dialog, and a setting counts as being written only while it has the focus", () => {
  const closed: string[] = [];
  const under = document.body.appendChild(document.createElement("section"));
  const close = pushLayer({ el: under, close: () => void closed.push("under") });
  const off = pushLayer({ el: document.createElement("div"), close: () => void closed.push("top") });
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
  expect(closed).toEqual(["top"]);
  off();
  expect(topDialog()?.el).toBe(under);

  const setting = under.appendChild(document.createElement("textarea"));
  setting.dataset.saves = "";
  setting.value = "run the tests first";
  setting.focus();
  expect(closeDialogs()).toBe(false);
  setting.blur();
  expect(closeDialogs()).toBe(true);
  close();
  under.remove();
});
