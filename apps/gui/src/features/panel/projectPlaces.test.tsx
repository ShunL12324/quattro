// @vitest-environment happy-dom
// The new look: an entry of the project opens its page in the place of the chat; without it, the panel's tab.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { initI18n } from "../../i18n";
import { setPref } from "../../lib/prefs";
import { actions, getState } from "../../lib/store";
import { ProjectPlaces } from "./ProjectPlaces";

vi.mock("../../design", async (load) => ({ ...(await load<object>()), Icon: () => null }));
vi.mock("./TabPane", () => ({ TabPane: ({ tab }: { tab: string }) => <input aria-label={tab} /> }));

let host: HTMLDivElement;
let root: Root;
beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  await initI18n("en");
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  act(() => root.render(<ProjectPlaces groupId={1} />));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  setPref("newLook", false);
  actions.closePlace();
});

it("opens the panel's tab in today's app", () => {
  act(() => actions.showTab("files"));
  expect(getState()).toMatchObject({ panelTab: "files", place: null });
  expect(host.querySelector(".place-page")).toBeNull();
});

it("opens a page with the new look, keeps what is in it, and Esc closes it", () => {
  setPref("newLook", true);
  act(() => actions.showTab("files"));
  const field = host.querySelector<HTMLInputElement>('input[aria-label="files"]')!;
  field.value = "kept";
  act(() => actions.showTab("settings"));
  expect(getState().place).toBe("settings");
  act(() => actions.showTab("files"));
  expect(host.querySelector<HTMLInputElement>('input[aria-label="files"]')!.value).toBe("kept");
  act(() => {
    field.value = "";
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
  });
  expect(getState().place).toBeNull();
});
