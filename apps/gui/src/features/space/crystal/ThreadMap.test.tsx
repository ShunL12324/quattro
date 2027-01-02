// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Job, Zone } from "../../work/model";
import { ThreadMap } from "./ThreadMap";

const mocks = vi.hoisted(() => ({
  goTo: vi.fn(),
  goToFailure: vi.fn(),
  openMember: vi.fn(),
  openCard: vi.fn(),
  setTaskView: vi.fn(),
  /** What the graphics card does. */
  card: { starts: true, asked: 0, breaks: false, lost: () => {} },
}));

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("../../../design", () => ({
  Avatar: () => <span />,
  Icon: ({ name }: { name: string }) => <span data-icon={name} />,
}));
vi.mock("../../../lib/focus", () => ({ goTo: mocks.goTo }));
vi.mock("../../../lib/failed", () => ({ goToFailure: mocks.goToFailure }));
vi.mock("../../chat/runs", () => ({ useNow: () => Date.now() }));
vi.mock("../../../lib/store", () => {
  const state = { members: {}, groups: [{ id: 2, project: 1 }], active: 2 };
  return {
    liveKey: (thread: number, name: string) => `${thread}:${name}`,
    useStore: (select: (s: typeof state) => unknown) => select(state),
    getState: () => state,
    actions: { openMember: mocks.openMember, openCard: mocks.openCard, setTaskView: mocks.setTaskView },
  };
});
vi.mock("./stage", () => ({ crystalStage: () => (mocks.card.asked++, mocks.card.starts ? {} : null) }));
vi.mock("./CrystalPicture", () => ({
  CrystalPicture: ({ onUnavailable }: { onUnavailable: () => void }) => {
    if (mocks.card.breaks) throw new Error("the picture broke");
    mocks.card.lost = onUnavailable;
    return <canvas />;
  },
}));

class FakeResizeObserver {
  constructor(private cb: ResizeObserverCallback) {}
  observe(target: Element) {
    const contentRect = { width: 900, height: 560 } as DOMRectReadOnly;
    this.cb([{ target, contentRect } as ResizeObserverEntry], this);
  }
  unobserve() {}
  disconnect() {}
}

const job = (id: number, more: Partial<Job>): Job => ({
  ...{ id, title: `Task ${id}`, who: "ada", state: "", says: "", after: [], ...more },
});
const STEPS = [
  job(1, { state: "done" }),
  job(2, { state: "run", after: [1] }),
  job(3, { state: "ask", askId: 401, who: "mira", after: [1] }),
  job(4, { state: "run", member: "broke", who: "rex", after: [2] }),
  job(-5, { state: "ask", askId: 402, who: "kai" }),
];
const zoneOf = (steps: Job[], id = 2) =>
  ({
    ...{ id, title: "Rain", name: "Rain", people: [], steps, more: 0 },
    ...{ total: steps.length, done: steps.filter((one) => one.state === "done").length },
  }) as unknown as Zone;

describe("the task map of a thread", () => {
  let root: Root;
  let place: HTMLElement;
  const show = (steps = STEPS, thread = 2) =>
    act(() => root.render(<ThreadMap zone={zoneOf(steps, thread)} project={1} />));
  const look = () => place.querySelector("[data-flat-view]")?.getAttribute("data-map-look") ?? "plain";
  const click = (selector: string) => act(() => place.querySelector<HTMLElement>(selector)!.click());

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    Object.assign(mocks.card, { starts: true, asked: 0, breaks: false });
    place = document.body.appendChild(document.createElement("div"));
    root = createRoot(place);
  });
  afterEach(() => {
    act(() => root.unmount());
    place.remove();
    vi.clearAllMocks();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("opens a task by its name and by its blocks", () => {
    show();
    click("[data-card-id='2'] .cm-name");
    click("[data-card-id='1'] .cm-blocks");
    expect(mocks.openCard.mock.calls).toEqual([[2], [1]]);
  });

  it("opens who is at it", () => {
    show();
    click("[data-card-id='2'] .cm-face");
    expect(mocks.openMember).toHaveBeenCalledWith("ada", 2);
  });

  it("leads to a question and to a failure in the chat", () => {
    show();
    click("[data-card-id='3'] .cm-go");
    expect(mocks.goTo).toHaveBeenLastCalledWith(2, 401);
    click("[data-card-id='4'] .cm-go");
    expect(mocks.goToFailure).toHaveBeenLastCalledWith(2, "rex");
  });

  it("leads to the chat with a question that names no task", () => {
    show();
    click(".cm-task:not([data-card-id]) .cm-name");
    expect(mocks.goTo).toHaveBeenLastCalledWith(2, 402);
    expect(mocks.openCard).not.toHaveBeenCalled();
  });

  it("opens the list at the finished and at the coming tasks that are not drawn", () => {
    show(Array.from({ length: 60 }, (_, i) => job(i + 1, { state: i < 30 ? "done" : "" })));
    expect(place.querySelectorAll(".cm-task").length).toBeLessThanOrEqual(24);
    for (const [at, isOne] of [(id: number) => id <= 30, (id: number) => id > 30].entries()) {
      act(() => place.querySelectorAll<HTMLElement>(".cm-more button")[at].click());
      const [id] = mocks.openCard.mock.lastCall as [number];
      expect(isOne(id)).toBe(true);
      expect(place.querySelector(`[data-card-id='${id}']`)).toBeNull();
    }
  });

  it("opens a new task that is not drawn in the list", () => {
    const running = Array.from({ length: 24 }, (_, i) => job(i + 1, { state: "run" }));
    show(running);
    act(() => {
      const viewport = place.querySelector<HTMLElement>(".fp-viewport")!;
      viewport.dispatchEvent(new WheelEvent("wheel", { deltaY: 40, bubbles: true, cancelable: true }));
    });
    show([...running, job(25, {})]);
    expect(place.querySelector("[data-card-id='25']")).toBeNull();
    click("[data-flat-pill]");
    expect(mocks.openCard).toHaveBeenCalledWith(25);
  });

  it("leaves the graphics card alone in a thread without tasks", () => {
    show([]);
    expect(look()).toBe("plain");
    expect(mocks.card.asked).toBe(0);
  });

  it("is the plain map where the crystal one cannot start", () => {
    mocks.card.starts = false;
    show();
    expect(look()).toBe("plain");
    expect(place.querySelector("[data-flat-view='plan']")).not.toBeNull();
  });

  it("becomes the plain map when the graphics card is lost", () => {
    show();
    expect(look()).toBe("crystal");
    act(() => mocks.card.lost());
    expect(look()).toBe("plain");
    expect(place.querySelectorAll("[data-flat-task]").length).toBeGreaterThan(0);
  });

  it("tries again in the next thread, and not before", () => {
    show();
    act(() => mocks.card.lost());
    show([...STEPS]);
    expect(look()).toBe("plain");
    expect(mocks.card.asked).toBe(1);
    show(STEPS, 3);
    expect(look()).toBe("crystal");
    expect(mocks.card.asked).toBe(2);
  });

  it("is the plain map after an error in the crystal one", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.card.breaks = true;
    show();
    expect(look()).toBe("plain");
    expect(place.querySelector("[data-flat-view='plan']")).not.toBeNull();
  });
});
