// @vitest-environment happy-dom
// An entry of the project opens its page in the place of the chat.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { initI18n } from "../../i18n";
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
  actions.closePlace();
});

it("opens a page, keeps what is in it, and Esc closes it", () => {
  act(() => actions.openPlace("files"));
  const field = host.querySelector<HTMLInputElement>('input[aria-label="files"]')!;
  field.value = "kept";
  act(() => actions.openPlace("settings"));
  expect(getState().place).toBe("settings");
  act(() => actions.openPlace("files"));
  expect(host.querySelector<HTMLInputElement>('input[aria-label="files"]')!.value).toBe("kept");
  act(() => {
    field.value = "";
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
  });
  expect(getState().place).toBeNull();
});
