// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { initI18n } from "../../i18n";
import type { GlassMapProps, MapTask } from "./contract";
import { GlassMap } from "./GlassMap";

// (its pictures are made while building)
vi.mock("../../design", () => ({ Avatar: () => null, Icon: () => null }));

let root: Root;
let host: HTMLElement;
beforeAll(() => initI18n("en"));
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const task = (id: number, more: Partial<MapTask> = {}): MapTask => ({
  id,
  title: `Task ${id}`,
  state: "running",
  people: [],
  steps: [],
  after: [],
  ...more,
});
const shown = (more: Partial<GlassMapProps> = {}) => {
  const props = {
    tasks: [
      task(1, { state: "done" }),
      task(2, {
        state: "waiting",
        after: [1],
        statusText: "Iris asks you",
        people: [{ id: "iris", name: "Iris", figure: "axolotl", doing: "ask" as const }],
        steps: [
          { text: "Draw both", state: "done" as const },
          { text: "Choose one", state: "now" as const },
        ],
      }),
    ],
    goal: { title: "The rain of the next two hours", done: 1, total: 2 },
    onTask: vi.fn(),
    ...more,
  };
  act(() => root.render(<GlassMap {...props} />));
  return props;
};

const button = (text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent.includes(text))!;
const press = (b: HTMLElement) => act(() => b.click());

it("says everything in words without any glass", () => {
  shown();
  for (const text of ["Iris asks you", "Choose one", "50%"]) expect(host.textContent).toContain(text);
  expect(host.querySelector("[aria-current=step]")?.textContent).toContain("Choose one");
  expect(host.textContent).not.toContain("Task 1");
});

it("says so where there is no task yet, with the goal and without", () => {
  const empty = { title: "The rain", done: 0, total: 0 };
  shown({ tasks: [], goal: empty });
  expect(host.textContent).toContain("The rain");
  expect(host.textContent).toContain("No tasks yet");
  expect(host.textContent).not.toContain("%");
  shown({ tasks: [], goal: null });
  expect(host.querySelector(".gm-sheet")?.textContent).toBe("");
  expect(host.textContent).toContain("No tasks yet");
});

it("breathes at the step somebody works on, and nowhere else", () => {
  const who = (doing: "write" | "rest") => [{ id: doing, name: doing, figure: "cap", doing }];
  const steps = [
    { text: "One", state: "done" as const },
    { text: "Two", state: "now" as const },
  ];
  shown({
    tasks: [
      task(1, { people: who("write"), steps }),
      task(2, { people: who("write"), statusText: "At it" }),
      task(3, { people: who("rest"), steps }),
      task(4, { state: "waiting", people: who("write"), steps }),
    ],
  });
  const at = [...host.querySelectorAll(".gm-breath")].map((b) => b.parentElement?.textContent);
  expect(at).toEqual(["Two", "At it"]);
});

it("leads to the task from anywhere on its card", () => {
  const { onTask } = shown();
  press(button("Task 2"));
  expect(onTask).toHaveBeenCalledExactlyOnceWith(2);
  press(host.querySelector<HTMLElement>("[data-card='2'] .gm-status")!);
  expect(onTask).toHaveBeenCalledTimes(2);
});

it("unfolds what is finished, and folds it again", () => {
  shown();
  const fold = host.querySelector<HTMLElement>("button[aria-expanded]")!;
  press(fold);
  expect(host.textContent).toContain("Task 1");
  expect(fold.getAttribute("aria-expanded")).toBe("true");
  press(fold);
  expect(fold.getAttribute("aria-expanded")).toBe("false");
});

it("follows a drag that leaves the map at once, and lets go out there", () => {
  shown();
  const map = host.querySelector<HTMLElement>(".gm")!;
  const pointer = (at: EventTarget, kind: string, clientX: number) =>
    at.dispatchEvent(new PointerEvent(kind, { bubbles: true, pointerId: 1, button: 0, clientX }));
  vi.spyOn(map, "setPointerCapture").mockReturnValue();
  for (let time = 0; time < 2; time++) {
    pointer(map, "pointerdown", 30);
    pointer(document.body, "pointermove", -10);
    expect(map.classList).toContain("is-dragged");
    pointer(document.body, "pointerup", -400);
    expect(map.classList).not.toContain("is-dragged");
  }
});
