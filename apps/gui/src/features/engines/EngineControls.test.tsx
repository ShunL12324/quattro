// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";

import i18n, { initI18n } from "../../i18n";
import { EngineControls, type EngineEditor } from "./EngineControls";

vi.mock("../../design", () => ({ Icon: ({ name }: { name: string }) => <span className={`ic-${name}`} /> }));

let box: HTMLElement;
let root: Root;
beforeAll(async () => {
  await initI18n("en");
  const proto = HTMLElement.prototype as HTMLElement & {
    showPopover?: () => void;
    hidePopover?: () => void;
  };
  proto.showPopover ??= () => undefined;
  proto.hidePopover ??= () => undefined;
});
beforeEach(async () => {
  await i18n.changeLanguage("en");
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

test("a working engine shows only its menu with plain edit labels", () => {
  draw(false, null);
  expect(button()).toBeNull();
  expect(menu()).not.toBeNull();
  act(() => menu()!.click());
  const labels = [...document.querySelectorAll(".action-pop [role=menuitem]")].map((el) => el.textContent);
  expect(labels).toEqual(["Edit launch command", "Edit usage script"]);
});

test("a broken engine keeps Edit launch command in sight", () => {
  draw(true, null, false);
  expect(button()?.querySelector(".ic-terminal")).not.toBeNull();
  expect(button()?.textContent).toBe("Edit launch command");
  expect(button()?.getAttribute("aria-expanded")).toBe("false");
  expect(button()?.getAttribute("aria-label")).toBeNull();
  expect(menu()).toBeNull();
  act(() => button()!.click());
  expect(onOpen).toHaveBeenLastCalledWith("launch");
});

test("what is open shows Hide editor with the editor name in aria-label, and focus stays in the row", () => {
  draw(false, "usage");
  expect(button()?.textContent).toBe("Hide editor");
  expect(button()?.getAttribute("aria-expanded")).toBe("true");
  expect(button()?.getAttribute("aria-label")).toBe("Hide editor · Usage script");
  act(() => button()!.click());
  expect(onOpen).toHaveBeenLastCalledWith(null);
  expect(document.activeElement).toBe(menu());

  draw(true, "launch");
  expect(button()?.textContent).toBe("Hide editor");
  expect(button()?.getAttribute("aria-expanded")).toBe("true");
  expect(button()?.getAttribute("aria-label")).toBe("Hide editor · Launch command");
});

test("uses Chinese edit and hide-editor labels in zh-CN", async () => {
  await act(async () => {
    await i18n.changeLanguage("zh-CN");
  });
  draw(true, null, true);
  expect(button()?.textContent).toBe(i18n.t("settings:launch.edit"));
  act(() => menu()!.click());
  const labels = [...document.querySelectorAll(".action-pop [role=menuitem]")].map((el) => el.textContent);
  expect(labels).toEqual([i18n.t("settings:usage.edit")]);

  draw(true, "launch", true);
  expect(button()?.textContent).toBe(i18n.t("settings:engines.hideEditor"));
  expect(button()?.getAttribute("aria-label")).toBe(
    i18n.t("settings:engines.hideEditorLabel", { editor: i18n.t("settings:launch.title") }),
  );
});
