// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { EngineControls, type EngineEditor } from "./EngineControls";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (k: string) => k }) }));
vi.mock("../../design", () => ({ Icon: ({ name }: { name: string }) => <span className={`ic-${name}`} /> }));

let box: HTMLElement;
let root: Root;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  box = document.body.appendChild(document.createElement("div"));
  root = createRoot(box);
});
afterEach(() => {
  act(() => root.unmount());
  box.remove();
});

const onOpen = vi.fn();
const draw = (broken: boolean, open: EngineEditor | null, usage = true) =>
  act(() => root.render(<EngineControls name="Codex" broken={broken} usage={usage} open={open} onOpen={onOpen} />));
const button = () => box.querySelector<HTMLButtonElement>(".engine-launch-toggle");
const menu = () => box.querySelector<HTMLButtonElement>("[aria-haspopup=menu]");

test("a working engine shows only its menu", () => {
  draw(false, null);
  expect(button()).toBeNull();
  expect(menu()).not.toBeNull();
});

test("a broken engine keeps its launch command in sight", () => {
  draw(true, null, false);
  expect(button()?.querySelector(".ic-terminal")).not.toBeNull();
  expect(menu()).toBeNull();
  act(() => button()!.click());
  expect(onOpen).toHaveBeenLastCalledWith("launch");
});

test("what is open has a button that closes it, and the focus stays in the row", () => {
  draw(false, "usage");
  expect(button()?.getAttribute("aria-expanded")).toBe("true");
  act(() => button()!.click());
  expect(onOpen).toHaveBeenLastCalledWith(null);
  expect(document.activeElement).toBe(menu());
});
