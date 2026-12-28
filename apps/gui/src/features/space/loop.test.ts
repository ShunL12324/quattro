import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { Loop } from "./loop";

let waiting = new Map<number, FrameRequestCallback>();
let id = 0;
let now = 5000;
beforeEach(() => {
  waiting = new Map();
  vi.stubGlobal("requestAnimationFrame", (f: FrameRequestCallback) => (waiting.set(++id, f), id));
  vi.stubGlobal("cancelAnimationFrame", (i: number) => waiting.delete(i));
});
afterEach(() => vi.unstubAllGlobals());
/** The screen shows `n` pictures of its own, so many a second, each a little early or late. */
function screen(hz: number, n: number) {
  for (let i = 0; i < n; i++) {
    now += 1000 / hz;
    const all = [...waiting.values()];
    waiting.clear();
    for (const f of all) f(now + (i % 3) * 0.2 - 0.2);
  }
}
/** Something always moves, and messages come in between: how many pictures are drawn in a second. */
function drawn(hz: number) {
  let pictures = 0;
  const loop = new Loop(() => {
    pictures++;
    loop.ask();
  });
  loop.show();
  loop.ask();
  for (let i = 0; i < hz; i++) {
    loop.ask();
    screen(hz, 1);
  }
  loop.hide();
  return pictures;
}

test.each([
  [60, 60],
  [120, 60],
  [144, 72],
  [165, 82],
])("a screen of %i Hz gets about %i pictures a second, however many are asked for", (hz, most) => {
  expect(Math.abs(drawn(hz) - most)).toBeLessThanOrEqual(1);
});

test("hidden, nothing is drawn: not what is asked for then, nor what was asked for before", () => {
  const draw = vi.fn();
  const loop = new Loop(draw);
  loop.ask();
  expect(waiting.size).toBe(0);
  loop.show();
  loop.ask();
  expect(waiting.size).toBe(1);
  loop.hide();
  for (let i = 0; i < 20; i++) loop.ask();
  expect(waiting.size).toBe(0);
  screen(165, 20);
  expect(draw).not.toHaveBeenCalled();
  loop.show();
  loop.ask();
  screen(165, 3);
  expect(draw).toHaveBeenCalledTimes(1);
});

test("after a rest the first step is as long as any other, and a slow picture is no leap", () => {
  const steps: number[] = [];
  const loop = new Loop((seconds) => void steps.push(seconds));
  loop.show();
  loop.ask();
  screen(60, 1);
  now += 3000;
  loop.ask();
  screen(60, 1);
  now += 60;
  loop.ask();
  screen(60, 1);
  expect(steps).toEqual([1 / 60, 1 / 60, 0.05]);
});

test("slow pictures wait between draws, carry real elapsed time, yield to ask, and stop on hide", () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const steps: number[] = [];
    const loop = new Loop((seconds) => {
      steps.push(seconds);
      loop.slow();
    });
    loop.show();
    loop.ask();
    screen(60, 1);
    expect(waiting.size).toBe(0);

    // Waiting 1 second in 60 Hz ticks yields ~10-12 slow frames carrying real time (~0.09-0.1s), not 60
    const before = steps.length;
    for (let i = 0; i < 60; i++) {
      vi.advanceTimersByTime(1000 / 60);
      screen(60, 1);
    }
    const slowSteps = steps.slice(before);
    expect(slowSteps.length).toBeGreaterThanOrEqual(8);
    expect(slowSteps.length).toBeLessThanOrEqual(13);
    const total = slowSteps.reduce((a, b) => a + b, 0);
    expect(total).toBeGreaterThan(0.85);
    expect(total).toBeLessThan(1.15);

    // A normal ask() preempts a pending slow timer immediately
    loop.ask();
    expect(waiting.size).toBe(1);
    const countBeforeAsk = steps.length;
    screen(60, 1);
    expect(steps.length).toBe(countBeforeAsk + 1);

    // hide() cancels any pending slow timer so nothing fires later
    const countBeforeHide = steps.length;
    loop.hide();
    vi.advanceTimersByTime(500);
    expect(waiting.size).toBe(0);
    screen(60, 5);
    expect(steps.length).toBe(countBeforeHide);
  } finally {
    vi.useRealTimers();
  }
});

test("work pictures pace faster than slow, preempt slow, yield to ask, and stop on hide", () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const steps: number[] = [];
    let mode: "work" | "slow" = "work";
    const loop = new Loop((seconds) => {
      steps.push(seconds);
      if (mode === "work") loop.work();
      else loop.slow();
    });
    loop.show();
    loop.ask();
    screen(60, 1);

    const before = steps.length;
    for (let i = 0; i < 60; i++) {
      vi.advanceTimersByTime(1000 / 60);
      screen(60, 1);
    }
    const workSteps = steps.slice(before);
    expect(workSteps.length).toBeGreaterThanOrEqual(16);
    expect(workSteps.length).toBeLessThanOrEqual(24);
    const total = workSteps.reduce((a, b) => a + b, 0);
    expect(total).toBeGreaterThan(0.85);
    expect(total).toBeLessThan(1.15);

    // work() preempts a slower pending timer
    mode = "slow";
    loop.hide();
    loop.show();
    loop.slow();
    loop.work();
    vi.advanceTimersByTime(50);
    expect(waiting.size).toBe(1);
    const countAfterPreempt = steps.length;
    screen(60, 1);
    expect(steps.length).toBe(countAfterPreempt + 1);

    // hide() cancels any pending work timer
    const countBeforeHide = steps.length;
    loop.work();
    loop.hide();
    vi.advanceTimersByTime(200);
    expect(waiting.size).toBe(0);
    screen(60, 5);
    expect(steps.length).toBe(countBeforeHide);
  } finally {
    vi.useRealTimers();
  }
});
