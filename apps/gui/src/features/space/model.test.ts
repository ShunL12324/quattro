import { expect, test } from "vitest";

import { modelOf, type Read } from "./model";

const card = (id: number, assignee: string, status: string, more = {}) => ({
  ...{ id, group_id: 2, title: `Step ${id}`, status, assignee, flags: [], updated_at: "2026-01-01T00:00:00Z" },
  ...more,
});
/** Two members in a row: the first one's step is stuck, and both wait for it. */
const read = (second: string) => {
  const wait = { kind: "card", card: 1 };
  const members = ["lead", "nina", "omar"].map((name) => ({
    ...{ name, is_lead: name === "lead", status: "idle", last_turn_at: null },
    waiting: name === "lead" ? null : wait,
  }));
  const group = { name: "", created_at: "2026-01-01T00:00:00Z" };
  return {
    groups: [
      { ...group, id: 1, threads: true },
      { ...group, id: 2, project: 1, title: "Thread", work: { state: "waits", goal: "Goal" } },
    ],
    members: { 1: members.map((m) => ({ ...m, waiting: null })), 2: members },
    cards: {
      2: [
        card(1, "nina", "doing", { open: { kind: "problem", text: "No photos" } }),
        card(2, second, "todo", { after: [1], waiting_on: [1] }),
      ],
    },
    ...{ liveRuns: {}, seen: {} },
  } as unknown as Read;
};
const places = (r: Read) => {
  const zone = modelOf(r, 1, {}, 2, Date.parse("2026-01-01T00:01:00Z")).zones.find((z) => z.id === 2)!;
  return { steps: zone.steps, at: Object.fromEntries(zone.people.map((p) => [p.one.name, p.at])) };
};

test("who waits for a step stands at their own, not at the one they wait for", () => {
  const { steps, at } = places(read("omar"));
  expect(steps[0].state).toBe("bad");
  expect(at).toMatchObject({ nina: 1, omar: 2 });
});

test("who waits for somebody else's step and has none stands at none", () => {
  expect(places(read("")).at).toMatchObject({ nina: 1, omar: null });
});
