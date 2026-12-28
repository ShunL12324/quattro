// @vitest-environment happy-dom
// What a click in SpaceView leads to: opening a question popover and closing it when switching threads.
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { many } from "./scenes";
import { SpaceView } from "./SpaceView";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (k: string) => k }) }));
vi.mock("../../design", () => ({
  Avatar: ({ form }: { form?: string }) => <span data-avatar={form ?? ""} />,
  Icon: ({ name }: { name: string }) => <span data-icon={name} />,
}));
vi.mock("./Question", () => ({ Question: ({ thread }: { thread: number }) => <i data-question={thread} /> }));
vi.mock("../../lib/store", async (load) => {
  const { many } = await import("./scenes");
  const state = { ...many.read, connected: true };
  const never = async () => {};
  return {
    ...(await load<object>()),
    useStore: (select: (s: unknown) => unknown) => select(state),
    getState: () => state,
    useTeam: () => [],
    actions: {
      loadOffice: never,
      loadProjectCards: never,
      loadAsks: never,
      open: never,
      openMember: never,
      openCard: never,
    },
  };
});

class FakeResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

let host: HTMLElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  host = document.body.appendChild(document.createElement("div"));
  host.className = "team-surface";
});
afterEach(() => {
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("closes the question when another thread is opened, whichever way", async () => {
  const root = createRoot(host);
  const show = (active: number) => act(async () => root.render(<SpaceView project={many.project} active={active} />));
  const question = () => host.querySelector("[data-question]")?.getAttribute("data-question");
  const { groups } = many.read;
  const asking = groups.find((g) => g.work?.state === "asks")!.id;
  const other = groups.find((g) => g.project !== undefined && g.id !== asking)!.id;

  await show(many.project);
  const askButton = host.querySelector<HTMLButtonElement>(`[data-ov-row="${asking}"] [data-flat-ask]`)!;
  expect(askButton).not.toBeNull();
  await act(async () => {
    askButton.click();
  });
  expect(question()).toBe(String(asking));

  // Drawn again without going anywhere, the question stays open.
  await show(many.project);
  expect(question()).toBe(String(asking));

  // Switching to another thread closes the question.
  await show(other);
  expect(question()).toBeUndefined();

  // Returning to overview keeps it closed.
  await show(many.project);
  expect(question()).toBeUndefined();
  act(() => root.unmount());
});
