// @vitest-environment happy-dom
import { act, Activity } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

import { Pane } from "./Pane";

it("restores both axes after a hidden tab returns and resets them for a new Changes request", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const show = (mode: "visible" | "hidden", seq: string) =>
    act(() =>
      root.render(
        <Activity mode={mode}>
          <Pane label="Changes" role="tabpanel" seq={seq}>
            <div />
          </Pane>
        </Activity>,
      ),
    );
  try {
    show("visible", "1");
    const pane = host.querySelector<HTMLDivElement>('[role="tabpanel"]')!;
    let height = 80;
    Object.defineProperty(pane, "clientHeight", { get: () => height });
    Object.defineProperty(pane, "scrollHeight", { value: 400 });
    pane.scrollTop = 140;
    pane.scrollLeft = 35;
    pane.dispatchEvent(new Event("scroll"));
    show("hidden", "1");
    // Simulate Chromium clearing the offset while the tab has no layout box.
    height = 0;
    pane.scrollTop = pane.scrollLeft = 0;
    pane.dispatchEvent(new Event("scroll"));
    height = 80;
    show("visible", "1");
    expect(host.querySelector('[role="tabpanel"]')).toBe(pane);
    expect([pane.scrollTop, pane.scrollLeft]).toEqual([140, 35]);
    expect(pane.classList.contains("scrolled")).toBe(true);
    show("visible", "2");
    expect([pane.scrollTop, pane.scrollLeft]).toEqual([0, 0]);
    expect(pane.classList.contains("scrolled")).toBe(false);
    expect(pane.classList.contains("more")).toBe(true);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
