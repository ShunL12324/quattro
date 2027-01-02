// @vitest-environment happy-dom
import { act, Activity } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { actions, getState } from "../../lib/store";
import { DetailPage } from "./DetailPage";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

vi.mock("../../design", () => ({ Icon: () => null }));

let root: Root;
const close = { file: vi.fn(), task: vi.fn() };
const file = (
  <DetailPage label="file" wide onClose={close.file}>
    <i />
  </DetailPage>
);
const task = (
  <DetailPage label="task" onClose={close.task}>
    <i />
  </DetailPage>
);
const draw = (ui: React.ReactNode) => act(() => root.render(ui));
const page = (label: string) => document.querySelector<HTMLElement>(`.detail-page[aria-label=${label}]:not(.leaving)`)!;
const escape = () =>
  act(() => void document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  window.matchMedia = vi.fn().mockReturnValue({ matches: true });
  document.body.innerHTML = '<div class="desktop"><button>row</button><main></main><div class="page-host"></div></div>';
  root = createRoot(document.querySelector("main")!);
  vi.clearAllMocks();
});
afterEach(() => act(() => root.unmount()));

it("shows the newest page over the panel and closes it first", () => {
  const app = document.querySelector<HTMLElement>(".desktop")!;
  draw([<div key="a">{file}</div>]);
  expect(app.dataset.page).toBe("wide");
  draw([<div key="a">{file}</div>, <div key="b">{task}</div>]);
  expect(app.dataset.page).toBe("detail");
  expect(page("file").hasAttribute("data-under")).toBe(true);
  escape();
  expect([close.task.mock.calls.length, close.file.mock.calls.length]).toEqual([1, 0]);
  draw([<div key="a">{file}</div>]);
  expect(page("file").hasAttribute("data-under")).toBe(false);
  escape();
  expect(close.file).toHaveBeenCalledTimes(1);
  draw(null);
  expect(app.dataset.page).toBeUndefined();
});

it("is out of sight with its tab, and there again when the tab shows", () => {
  const app = document.querySelector<HTMLElement>(".desktop")!;
  draw(<Activity mode="visible">{file}</Activity>);
  draw(<Activity mode="hidden">{file}</Activity>);
  expect(page("file").hidden).toBe(true);
  expect(app.dataset.page).toBeUndefined();
  escape();
  expect(close.file).not.toHaveBeenCalled();
  draw(<Activity mode="visible">{file}</Activity>);
  expect(page("file").hidden).toBe(false);
  expect(app.dataset.page).toBe("wide");
});

it("folds a panel that lies over it, which is back with the last page's end", () => {
  const open = () => getState().panelOpen;
  draw(file);
  expect(open()).toBe(true); // beside the conversation: nothing changes
  draw(null);
  document.querySelector(".desktop")!.classList.add("threaded");
  draw([<div key="a">{file}</div>]);
  expect(open()).toBe(false);
  draw([<div key="a">{file}</div>, <div key="b">{task}</div>]);
  draw([<div key="a">{file}</div>]);
  expect(open()).toBe(false);
  draw(null);
  expect(open()).toBe(true);
  // one that was closed before stays closed
  act(() => actions.foldPanel(true));
  draw(file);
  draw(null);
  expect(open()).toBe(false);
  act(() => actions.foldPanel(false));
});
