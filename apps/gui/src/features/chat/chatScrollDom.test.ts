// @vitest-environment happy-dom
import type { Virtualizer } from "@tanstack/react-virtual";
import { afterEach, expect, it, vi } from "vitest";

import { ChatScrollController } from "./chatScrollDom";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("lets the reader leave the end by the first step after the chat got another height", () => {
  vi.useFakeTimers();
  let resized: (height: number) => void = () => {};
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(tell: (entries: { contentRect: { width: number; height: number } }[]) => void) {
        resized = (height) => tell([{ contentRect: { width: 600, height } }]);
      }
      observe() {}
      disconnect() {}
    },
  );
  const el = document.createElement("div");
  const list = {
    scrollOffset: 0,
    scrollRect: { width: 600, height: 400 },
    getTotalSize: () => 1000,
    getVirtualItems: () => [],
    scrollToEnd: vi.fn(),
  };
  const virtualizer = list as unknown as Virtualizer<HTMLDivElement, Element>;
  const scrolledTo = (offset: number) => {
    list.scrollOffset = offset;
    el.dispatchEvent(new Event("scroll"));
  };
  const scroll = new ChatScrollController();
  // while the chat opened it was shorter than its window
  scroll.lastEnd = -280;
  const detach = scroll.attachObservers(el, virtualizer, {
    setShowLatest: () => {},
    setAwayUnread: () => {},
    setAwayMention: () => {},
  });

  resized(400);
  list.scrollRect.height = 500;
  resized(500);
  scrolledTo(500);
  vi.advanceTimersByTime(400);
  list.scrollToEnd.mockClear();

  scrolledTo(400);
  expect(scroll.atEnd).toBe(false);
  expect(list.scrollToEnd).not.toHaveBeenCalled();
  detach();
});
