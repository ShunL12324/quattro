// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, expect, it, vi } from "vitest";

import { initI18n } from "../i18n";
import { Since } from "./Since";

beforeAll(() => initI18n("en"));
afterEach(() => vi.useRealTimers());

it("goes on by the minute with one timer for all, and hints when it lasts long", () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers({ now: new Date("2026-12-26T10:00:00Z") });
  const host = document.createElement("div");
  const root = createRoot(host);
  act(() =>
    root.render(
      <>
        <Since at="2026-12-26T09:46:30Z" from={60} long={900} />
        <Since at="2026-12-26T09:59:30Z" from={60} />
        <Since at="2026-12-23T09:00:00Z" />
      </>,
    ),
  );
  const shown = () => [...host.querySelectorAll("time")].map((x) => x.textContent);
  expect(shown()).toEqual(["13 min", "3 days"]);
  expect(vi.getTimerCount()).toBe(1);
  act(() => {
    vi.advanceTimersByTime(60_000);
  });
  expect(shown()).toEqual(["14 min", "1 min", "3 days"]);
  expect(host.querySelector("[data-long]")).toBeNull();
  act(() => {
    vi.advanceTimersByTime(60_000);
  });
  expect(host.querySelector("[data-long]")?.textContent).toBe("15 min");
  act(() => root.unmount());
  expect(vi.getTimerCount()).toBe(0);
});
