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
    onAnswer: vi.fn(),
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

it("leads to the task and to its question", () => {
  const { onTask, onAnswer } = shown();
  press(button("Task 2"));
  expect(onTask).toHaveBeenCalledExactlyOnceWith(2);
  press(button("Answer"));
  expect(onAnswer).toHaveBeenCalledExactlyOnceWith(2);
  expect(onTask).toHaveBeenCalledTimes(1);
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
