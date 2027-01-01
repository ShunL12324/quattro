import { describe, expect, it } from "vitest";

import { type Job, modelOf } from "../model";
import { branches, many, type Scene, small } from "../scenes";
import type { CrystalInput } from "./grid";
import { type Box, crystalLayout } from "./layout";

const job = (id: number, more: Partial<Job> = {}): Job => ({
  ...{ id, title: `Task ${id}`, who: "ada", state: "", says: "", after: [], ...more },
});
/** A plan as it grows: two after each one, a third of it finished, some of them at work. */
const plan = (count: number): Job[] =>
  Array.from({ length: count }, (_, i) => {
    const third = Math.floor(count / 3);
    const state = i < third ? "done" : i < third + 3 ? "run" : "";
    return job(i + 1, {
      state,
      after: i ? [Math.floor((i + 1) / 2)] : [],
      part: count > 30 ? `Part ${i % 4}` : undefined,
    });
  });
const input = (steps: readonly Job[], width: number, height = 700): CrystalInput => ({
  ...{ steps, width, height, uiSize: 13 },
  ...{ total: steps.length, done: steps.filter((one) => one.state === "done").length },
});
const where = (b: Box) => [b.x, b.y, b.width, b.height].map(Math.round).join();
const meets = (a: Box, b: Box) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

const stepsOf = (scene: Scene, id: number) =>
  modelOf(scene.read, scene.project, scene.forms, null).zones.find((zone) => zone.id === id)!.steps;

const plans = {
  one: [job(1)],
  eight: plan(8),
  "twenty-four": plan(24),
  "eighty-five": plan(85),
  branches: stepsOf(branches, 2),
  parent: stepsOf(small, 2),
  stuck: stepsOf(many, 4),
  "no order": Array.from({ length: 40 }, (_, i) => job(i + 1, { state: i < 20 ? "done" : "" })),
  ring: [job(1, { after: [2] }), job(2, { after: [1] }), job(3, { after: [1] })],
};

describe.each(Object.entries(plans))("crystal map of %s", (_, steps) => {
  it.each([300, 340, 600, 900, 1400])("has no words over each other at %i", (width) => {
    const map = crystalLayout(input(steps, width));
    const words = [
      ...map.tasks.map(({ id, label }) => ({ id: String(id), ...label })),
      ...map.tiers.filter((t) => t.name || t.hiddenDone || t.hiddenTodo).map(({ id, label }) => ({ id, ...label })),
      { id: "goal", ...map.goal.label },
      { id: "tower", ...map.goal.tower },
      ...(map.rest ? [{ id: "rest", ...map.rest.label }] : []),
    ];
    for (const [i, a] of words.entries()) {
      expect(a.width, `room of ${a.id}`).toBeGreaterThan(40);
      for (const b of words.slice(i + 1)) expect(meets(a, b) && `${a.id} ${b.id} ${where(a)} ${where(b)}`).toBe(false);
      for (const { id, blocks } of map.tasks)
        if (String(id) !== a.id) expect(meets(a, blocks) && `${a.id} over blocks of ${id}`).toBe(false);
    }
  });

  it("never draws two tasks in one place, and leaves none out without a word", () => {
    for (const width of [340, 1400]) {
      const map = crystalLayout(input(steps, width));
      expect(new Set(map.scene.tasks.map(({ x, z }) => `${x} ${z}`)).size).toBe(map.scene.tasks.length);
      const hidden = map.tiers.reduce((sum, tier) => sum + tier.hiddenDone + tier.hiddenTodo, 0);
      expect(map.tasks.length + hidden + (map.rest ? map.rest.done + map.rest.todo : 0)).toBe(steps.length);
      expect(map.tasks.length).toBeLessThanOrEqual(24);
    }
  });

  it("has lines that run along x or along z", () => {
    for (const width of [340, 1400])
      for (const { id, points } of crystalLayout(input(steps, width)).scene.routes)
        points
          .slice(1)
          .forEach(([x, , z], i) =>
            expect(Math.abs(x - points[i][0]) < 1e-6 || Math.abs(z - points[i][2]) < 1e-6, id).toBe(true),
          );
  });
});

it("stops a line where a platform has its name", () => {
  const steps = plan(24).map((one) => ({ ...one, part: one.id % 2 ? "Address and delivery on one page" : "Help" }));
  for (const width of [340, 384]) {
    const { scene } = crystalLayout(input(steps, width));
    const cut = scene.routes.filter(({ id }) => scene.routes.some((other) => id.startsWith(`${other.id}-`)));
    expect(cut.length).toBeGreaterThan(0);
    for (const { points } of scene.routes) expect(points.length).toBeGreaterThan(1);
  }
});

it("draws what waits and what is at work before anything else", () => {
  const steps = plan(85).map((one) => (one.id === 80 ? { ...one, state: "ask" as const } : one));
  for (const width of [340, 1400]) {
    const drawn = new Set(crystalLayout(input(steps, width)).tasks.map(({ id }) => id));
    for (const one of steps) if (one.state === "ask" || one.state === "run") expect(drawn).toContain(one.id);
  }
});
