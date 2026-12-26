// @vitest-environment happy-dom
// What a click in the space leads to: the mark over a thread that says who waits for the boss, and the question card.
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { Names, type Say } from "./names";
import { many } from "./scenes";
import type { Calls } from "./space";
import { SpaceView } from "./SpaceView";
import type { Things, Thread } from "./things";

const space = vi.hoisted(() => ({ calls: undefined as unknown }));
vi.mock("./space", () => ({
  mountSpace: (_: HTMLElement, calls: unknown) => {
    space.calls = calls;
    return new Proxy({}, { get: () => () => {} });
  },
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (k: string) => k }) }));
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
    actions: { loadOffice: never, loadProjectCards: never, loadAsks: never, open: never },
  };
});

let host: HTMLElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  host.className = "team-surface";
});
afterEach(() => {
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("leads to the thread the mark names, and to all of them only when it speaks of several", () => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    measureText: (text: string) => ({ width: text.length * 6 }),
  } as never);
  const names = new Names(host);
  const thread = (id: number) => ({ id, zone: { name: `t${id}` } }) as unknown as Thread;
  const [here, one, other] = [thread(1), thread(2), thread(3)];
  const say = { calls: (t: string) => `${t} waits`, others: (n: number) => `${n} wait` } as Say;
  const mark = (...asking: Thread[]) => {
    const things = { steps: () => asking.map((h) => ({ h, job: { is: "ask" } })) } as unknown as Things;
    names["edges"]({ focus: here, view: {}, goal: {} } as never, things, say, { w: 400, h: 600 }, 40);
    return [...host.querySelectorAll("button span")].find((s) => / waits?$/.test(s.textContent!))!;
  };
  const single = mark(here, one, one);
  expect(single.textContent).toBe("t2 waits");
  expect([names.leads(single), names.home(single)]).toEqual([one, false]);
  const several = mark(one, other);
  expect(several.textContent).toBe("2 wait");
  expect([names.leads(several), names.home(several)]).toEqual([null, true]);
});

it("closes the question when another thread is opened, whichever way", async () => {
  const root = createRoot(host);
  const show = (active: number) => act(async () => root.render(<SpaceView project={many.project} active={active} />));
  const question = () => host.querySelector("[data-question]")?.getAttribute("data-question");
  const { groups } = many.read;
  const asking = groups.find((g) => g.work?.state === "asks")!.id;
  const other = groups.find((g) => g.project !== undefined && g.id !== asking)!.id;
  await show(many.project);
  await vi.waitFor(() => expect(space.calls).toBeDefined());
  await act(async () => (space.calls as Calls).onAsk(asking, { x: 0, y: 0 }));
  expect(question()).toBe(String(asking));
  // (drawn again without going anywhere, it stays)
  await show(many.project);
  expect(question()).toBe(String(asking));
  await show(other);
  expect(question()).toBeUndefined();
  // (nor is it there again on the way back)
  await show(many.project);
  expect(question()).toBeUndefined();
  act(() => root.unmount());
});
