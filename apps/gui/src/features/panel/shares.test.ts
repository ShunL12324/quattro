// @vitest-environment happy-dom
// The heights of the views that are shown together.
import { beforeEach, expect, it } from "vitest";

import { DEFAULT, keep, saved } from "./shares";

beforeEach(() => localStorage.clear());

it("keeps the sizes of a dragged divider, and forgets them with the default ones", () => {
  document.body.innerHTML = '<aside><div class="panel-view" data-view="tasks"></div></aside>';
  const panel = document.querySelector("aside");
  const custom = { members: 30, tasks: 45, project: 25 };
  expect(saved()).toEqual(DEFAULT);
  keep(custom, panel);
  expect(saved()).toEqual(custom);
  expect(panel!.querySelector<HTMLElement>(".panel-view")!.style.flexGrow).toBe("45");
  keep(DEFAULT, panel);
  expect(localStorage.length).toBe(0);
});

it("takes the default sizes when the saved ones cannot be read", () => {
  for (const bad of [
    "null",
    "{",
    '{"members":0,"tasks":50,"project":50}',
    '{"members":"NaN","tasks":20,"project":20}',
  ]) {
    localStorage.setItem("quattro.panelHeights", bad);
    expect(saved()).toEqual(DEFAULT);
  }
});
