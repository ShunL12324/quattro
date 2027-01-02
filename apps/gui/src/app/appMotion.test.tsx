// @vitest-environment happy-dom
import { act, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../design/motion", () => ({ ms: () => 200, reduced: () => false, token: () => "linear" }));

import { usePanelMotion } from "./appMotion";

/** One moving element whose animation ends when the test says so. */
let end: () => void;
const panel = document.createElement("div");
const app = document.createElement("div");

beforeEach(() => {
  panel.animate = vi.fn(() => ({
    finished: new Promise<void>((done) => {
      end = done;
    }),
    cancel: vi.fn(),
    reverse: vi.fn(),
  })) as unknown as typeof panel.animate;
});
afterEach(() => {
  act(() => root.unmount());
  vi.restoreAllMocks();
});

let root: ReturnType<typeof createRoot>;
let now: { shown: boolean; laid: boolean };

function Probe({ open, place }: { open: boolean; place: string }) {
  const state = usePanelMotion(
    open,
    () => app,
    ["no-panel"],
    () => [panel],
    () => [{}, {}],
    place,
  );
  useLayoutEffect(() => {
    now = state;
  });
  return null;
}
const show = (open: boolean, place: string) => act(() => root.render(<Probe open={open} place={place} />));
const start = () => {
  root = createRoot(document.createElement("div"));
  show(false, "1 false");
};

describe("the right panel's motion", () => {
  it("slides when it is opened by hand, and gets its column at the end", async () => {
    start();
    show(true, "1 false");
    expect(now).toEqual({ shown: true, laid: false });
    await act(async () => end());
    expect(now).toEqual({ shown: true, laid: true });
  });

  it("is simply there when the tasks arrive, and gone in a thread without them", () => {
    start();
    show(true, "1 true");
    expect(now).toEqual({ shown: true, laid: true });
    show(false, "2 false");
    expect(now).toEqual({ shown: false, laid: false });
    expect(panel.animate).not.toHaveBeenCalled();
  });

  it("ends a slide on the way when the thread changes", () => {
    start();
    show(true, "1 true");
    show(false, "1 true");
    expect(now).toEqual({ shown: true, laid: false });
    show(false, "2 false");
    expect(now).toEqual({ shown: false, laid: false });
  });
});
