// @vitest-environment happy-dom
import { act, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { beforeAll, expect, it, vi } from "vitest";

import { initI18n } from "../i18n";
import { PaneState } from "./PaneState";

beforeAll(() => initI18n("en"));

function show(ui: ReactElement) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement("div");
  act(() => createRoot(host).render(ui));
  return host.querySelector<HTMLElement>(".pane-state")!;
}

it("says why reading failed and reads it again", () => {
  const retry = vi.fn();
  const pane = show(<PaneState text="The files couldn't be read." error={new Error("disk gone")} onRetry={retry} />);
  expect(pane.dataset.state).toBe("failed");
  expect(pane.getAttribute("role")).toBe("alert");
  expect(pane.querySelector("small")!.textContent).toBe("disk gone");
  act(() => pane.querySelector("button")!.click());
  expect(retry).toHaveBeenCalledOnce();
});

it("offers its action only where there is nothing", () => {
  const word = "Add";
  const add = <button type="button">{word}</button>;
  expect(show(<PaneState text="No files yet.">{add}</PaneState>).querySelector("button")).not.toBeNull();
  // reading again after a failure: the failure is gone while it lasts
  const again = show(
    <PaneState loading text="Loading…" error={new Error("disk gone")} onRetry={vi.fn()}>
      {add}
    </PaneState>,
  );
  expect(again.dataset.state).toBe("loading");
  expect(again.textContent).toBe("Loading…");
});
