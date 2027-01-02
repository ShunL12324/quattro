import i18n from "i18next";
import { beforeAll, expect, test } from "vitest";

import { initI18n } from "../../i18n";
import type { Group } from "../../lib/api";
import { modelOf, nowReader, type Zone } from "../work/model";
import { many, type Scene, SCENES, shop } from "../work/scenes";
import { mapGoalOf, mapTasksOf } from "./mapTasks";

beforeAll(() => initI18n("en"));

const t = () => i18n.getFixedT("en", "app");
function mapOf({ read, project, forms }: Scene, id: number) {
  const model = modelOf(read, project, forms, null);
  const now = nowReader(model, "broke off")(read);
  const zone = model.zones.find((z) => z.id === id)!;
  const tasks = mapTasksOf(zone, now, t());
  return { zone, tasks, task: (n: number) => tasks.find((x) => x.id === n)! };
}

test("says of each task how it stands, who is at it and what they do", () => {
  const { task } = mapOf(many, 4);
  expect(task(41)).toMatchObject({ state: "done", people: [], after: [] });
  expect(task(41).statusText).toBeUndefined();
  expect(task(42)).toMatchObject({ state: "stuck", after: [41] });
  expect(task(42).statusText).toMatch(/^The bank's test account is locked/);
  expect(task(43)).toMatchObject({ state: "running", people: [{ id: "clara", figure: "rui", doing: "read" }] });
  expect(task(43).statusText).toBe("Clara is reading up");
  expect(task(44)).toMatchObject({ state: "later", people: [] });
});

test("a task that waits for the boss says the question, a broken one why it broke", () => {
  expect(mapOf(many, 3).task(33)).toMatchObject({
    state: "waiting",
    statusText: "May a storm warning ring at night, also when the phone is silent?",
  });
  expect(mapOf(many, 8).task(82).state).toBe("failed");
});

test("the first open point is the one worked on, and only at a task that goes on", () => {
  for (const s of Object.values(SCENES))
    for (const z of modelOf(s.read, s.project, s.forms, null).zones)
      for (const x of mapOf(s, z.id).tasks) {
        const at = x.steps.filter((p) => p.state === "now");
        expect(at.length).toBeLessThanOrEqual(x.state === "done" || x.state === "later" ? 0 : 1);
      }
  expect(
    mapOf(many, 2)
      .task(24)
      .steps.map((p) => p.state),
  ).toContain("now");
  // (a task that names no points has none: nothing is made up)
  expect(mapOf(many, 2).task(25).steps).toEqual([]);
});

test("the goal: how much of it is done, and what came of it at the end; none where nobody wrote one", () => {
  const { zone } = mapOf(shop, 4);
  const group = shop.read.groups.find((g) => g.id === 4);
  expect(mapGoalOf(zone, group, t())).toEqual({ title: zone.goal, done: zone.done, total: zone.total });
  expect(mapGoalOf({ ...zone, goal: "" }, group, t())).toBeNull();
  // (no task yet: only what it is for)
  const none = { title: zone.goal, done: 0, total: 0 };
  expect(mapGoalOf({ ...zone, done: 0, total: 0, steps: [] }, group, t())).toEqual(none);
  const over: Zone = { ...zone, done: zone.total };
  const closed = { ...group, result: "Sold **twice** as much" } as Group;
  expect(mapGoalOf(over, closed, t())?.result?.sentence).toBe("Sold twice as much");
});
