import { expect, test } from "vitest";

import type { Group, Paused } from "./api";
import { isPaused, waitingIn } from "./pause";

const groups = [{ id: 1 }, { id: 2, project: 1 }, { id: 3 }, { id: 4, host: 7 }] as Group[];
const pause: Paused = {
  all: null,
  projects: [{ project: 1, since: "2026-01-15T10:00:00Z" }],
  waiting: [{ project: 1, members: 2 }],
};

test("a project is paused with its threads", () => {
  expect([1, 2, 3, 4].map((id) => isPaused(pause, groups, id))).toEqual([true, true, false, false]);
  expect(isPaused(pause, groups, null)).toBe(false);
});

test("everything is this computer's projects only", () => {
  const all = { ...pause, all: "2026-01-15T10:00:00Z", waiting: [...pause.waiting, { project: 3, members: 1 }] };
  expect([1, 2, 3, 4].map((id) => isPaused(all, groups, id))).toEqual([true, true, true, false]);
  expect([waitingIn(all), waitingIn(all, 3), waitingIn(all, 9)]).toEqual([3, 1, 0]);
});
