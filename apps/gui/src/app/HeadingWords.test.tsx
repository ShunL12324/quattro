// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

import i18n, { initI18n } from "../i18n";
import type { Group, Member } from "../lib/api";
import { set, state } from "../lib/store/state";
import { HeadingLine, HeadingOwner } from "./HeadingWords";
import { ProjectPlaces } from "./ProjectPlaces";

const member = (id: number, name: string, is_lead = false) =>
  ({ id, group_id: 1, name, is_lead, status: "idle" }) as Member;
const main = { id: 1, name: "app", threads: true } as Group;
const thread = (over: Partial<Group> = {}) =>
  ({
    id: 2,
    project: 1,
    title: "Checkout",
    work: { owner: "kai", goal: "# Pay on one page\n\n- cards\n- bank", outcome: "", steps: { total: 1, done: 0 } },
    ...over,
  }) as unknown as Group;

let root: Root;
let host: HTMLElement;
beforeAll(async () => {
  await initI18n("en");
});
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await i18n.changeLanguage("en");
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
const show = (group: Group) => {
  act(() => {
    set({ groups: [main, group].filter((g, i, all) => all.indexOf(g) === i), active: group.id });
    set({ members: { 1: [member(1, "lin", true), member(2, "kai")], 2: [member(1, "lin", true), member(2, "kai")] } });
    root.render(
      <>
        <HeadingOwner group={group} />
        <HeadingLine group={group} />
      </>,
    );
  });
};
const owner = () => host.querySelector(".heading-owner")?.textContent ?? "";

it("says over an open thread who leads it and its goal in one line", () => {
  show(thread());
  expect(owner()).toMatch(/^kai/i);
  expect(host.querySelector(".heading-goal")?.textContent).toBe("Pay on one page");
});

it("says over a closed thread when it was closed, and not its goal", () => {
  show(thread({ closed_at: "2026-12-30T01:00:00Z", result: "Live since Monday" }));
  expect(owner()).toMatch(/^kai/i);
  expect(host.querySelector(".heading-goal")).toBeNull();
  expect(host.querySelector("time.heading-line-two")?.getAttribute("datetime")).toBe("2026-12-30T01:00:00Z");
  expect(host.textContent).not.toContain("Live since Monday");
});

it("has the lead over the main thread, and no goal", () => {
  show(main);
  expect(owner()).toMatch(/^lin/i);
  expect(host.querySelector(".heading-line-two")).toBeNull();
});

it("opens the project's members, documents and settings, each in its window", () => {
  act(() => {
    set({ place: null });
    root.render(<ProjectPlaces />);
  });
  const buttons = [...host.querySelectorAll<HTMLButtonElement>("button")];
  expect(buttons.map((b) => b.textContent)).toEqual(["Members", "Knowledge", "Project settings"]);
  const opened = buttons.map((b) => {
    act(() => b.click());
    return state.place;
  });
  expect(opened).toEqual(["members", "library", "settings"]);
  act(() => set({ place: null }));
});
