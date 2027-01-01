// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

import { CrystalPicture } from "./CrystalPicture";
import type { CrystalLayout } from "./layout";
import type { Opening } from "./stage";

const stage = vi.hoisted(() => ({ show: vi.fn(), leave: vi.fn(), resize: vi.fn(), update: vi.fn() }));
vi.mock("./stage", () => ({ crystalStage: () => stage }));

const layout = { narrow: true, scene: {}, camera: {} } as unknown as CrystalLayout;
const view = { x: 0, y: 0, scale: 1 };
const size = { width: 300, height: 400 };
const lost = () => {};

it("is seen only with the picture of the map that is open now, also on the way back", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const place = document.createElement("div");
  const root = createRoot(place);
  const open = (thread: string) => {
    act(() =>
      root.render(
        <div>
          <div data-canvas-world="" />
          <CrystalPicture {...{ layout, view, size, thread }} onUnavailable={lost} />
        </div>,
      ),
    );
    return stage.update.mock.lastCall![3] as Opening;
  };
  const seen = () => place.querySelector(".cm-picture")!.classList.contains("is-ready");
  const ready = (opening: Opening) => {
    const [, user] = stage.show.mock.lastCall as [Element, { ready: (opening: Opening) => void }];
    act(() => user.ready(opening));
  };

  const first = open("1:2");
  ready(first);
  expect(seen()).toBe(true);
  const other = open("1:3");
  expect(seen()).toBe(false);
  ready(first);
  expect(seen()).toBe(false);
  const back = open("1:2");
  expect(seen()).toBe(false);
  ready(other);
  expect(seen()).toBe(false);
  ready(back);
  expect(seen()).toBe(true);
  act(() => root.unmount());
  vi.unstubAllGlobals();
});
