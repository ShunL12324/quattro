import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";

import { Button, Dialog, Frame, ImageView, TextInput, WindowButton } from "./index.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let minimized = 0;

function Sample() {
  const [open, set] = useState<"form" | "sure" | "image">();
  const close = () => set(undefined);
  const no = () => {};
  return (
    <Frame
      rail="rail"
      windowButtons={<WindowButton kind="minimize" label="minimize" onClick={() => (minimized += 1)} />}
    >
      <button id="form" onClick={() => set("form")} />
      <button id="image" onClick={() => set("image")} />
      {open === "form" && (
        <Dialog
          key="form"
          title="t"
          actions={<Button onClick={() => set("sure")}>next</Button>}
          onSubmit={no}
          onClose={close}
        >
          <TextInput label="name" value="" onChange={no} />
        </Dialog>
      )}
      {open === "sure" && (
        <Dialog key="sure" title="t" actions={<Button onClick={close}>yes</Button>} onSubmit={no} onClose={close}>
          sure?
        </Dialog>
      )}
      {open === "image" && <ImageView src="" alt="a" closeLabel="close" onClose={close} />}
    </Frame>
  );
}

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)!;
const click = (selector: string) =>
  act(async () => {
    $(selector).focus();
    $(selector).click();
  });
const escape = () =>
  act(async () => void document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true })));

beforeEach(async () => {
  minimized = 0;
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(<Sample />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
});

test.each(["form", "image"])("over the page (%s): the page is shut off, the window's buttons are not", async (kind) => {
  await click("#" + kind);
  expect([$("nav").inert, $("main").inert]).toEqual([true, true]);
  expect($(".layer").contains(document.activeElement)).toBe(true);

  expect($("[data-window]").closest("[inert], .layer")).toBe(null);
  await click("[data-window]");
  expect(minimized).toBe(1);
  expect($(".layer")).not.toBe(null);

  $(".layer").querySelector<HTMLElement>("input, button")!.focus();
  await escape();
  expect($(".layer")).toBe(null);
  expect([$("nav").inert, $("main").inert]).toEqual([false, false]);
  expect(document.activeElement).toBe($("#" + kind));
});

test("one that takes another's place gives the focus back to where the first was opened", async () => {
  await click("#form");
  await click(".dialog .button");
  expect($("main").inert).toBe(true);
  await click(".dialog .button");
  expect($("main").inert).toBe(false);
  expect(document.activeElement).toBe($("#form"));
});
