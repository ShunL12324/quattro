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

test("a page of the panel stays while one writes in it, and a dialog lies over every page", () => {
  const closed: string[] = [];
  const page = document.body.appendChild(document.createElement("section"));
  const dialog = document.createElement("div");
  pushLayer({ el: page, close: () => void closed.push("page"), page: true });
  expect(topDialog()).toBeUndefined();
  pushLayer({ el: dialog, close: () => void closed.push("dialog") });
  pushLayer({ el: page, close: () => void closed.push("later page"), page: true });
  expect(topDialog()?.el).toBe(dialog);
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
  expect(closed).toEqual(["dialog"]);

  // a setting that saves when it is left: only while it has the focus; so does the line of a form
  const setting = page.appendChild(document.createElement("textarea"));
  setting.dataset.saves = "";
  setting.value = "run the tests first";
  const line = page.appendChild(document.createElement("input"));
  line.value = "a new title";
  for (const field of [setting, line]) {
    field.focus();
    expect(closeDialogs()).toBe(false);
    field.blur();
  }
  expect(closeDialogs()).toBe(true);
  page.remove();
});
