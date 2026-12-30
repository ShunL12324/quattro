// Pure data shaping for the flat 2D project overview and deduplicated Members panel.
import { describe, expect, it } from "vitest";

import type { Link, Model, One, Zone } from "./model";
import {
  activeHeadsOf,
  hasMap,
  inColumns,
  isRestingZone,
  mainTargetCard,
  shownInMapNames,
  splitOverviewZones,
  zoneRelations,
  zoneStateOf,
} from "./overview";

const one = (name: string, does: One["does"]): One => ({ name, figure: name, does, since: "" });

function makeZone(overrides: Partial<Zone> = {}): Zone {
  return {
    id: 10,
    name: "Refunds",
    standing: "working",
    steps: [],
    done: 0,
    total: 0,
    people: [],
    front: [],
    goal: "Process returns cleanly",
    held: null,
    ...overrides,
  };
}

describe("overview data shaping", () => {
  it("keeps active/held/main zones above and resting/finished open threads in Resting", () => {
    const main = makeZone({ id: 1, name: "Main", goal: null, standing: "idle" });
    const asking = makeZone({
      id: 2,
      name: "Returns",
      standing: "asks",
      held: { is: "ask", says: "Approve $4 fee?", who: "xiaoyu", at: 21, since: "", more: 0 },
    });
    const waiting = makeZone({
      id: 3,
      name: "Warehouse sync",
      standing: "waits",
      held: { is: "waits", says: "Returns", who: "", at: null, since: "", more: 0 },
    });
    const finished = makeZone({
      id: 4,
      name: "Dark mode list",
      standing: "done",
      done: 4,
      total: 4,
      people: [{ one: one("tao", "free"), at: null }],
    });
    const idle = makeZone({
      id: 5,
      name: "Pricing notes",
      standing: "idle",
      people: [{ one: one("lin", "free"), at: null }],
    });

    expect(isRestingZone(main)).toBe(false);
    expect(isRestingZone(asking)).toBe(false);
    expect(isRestingZone(waiting)).toBe(false);
    expect(isRestingZone(finished)).toBe(true);
    expect(isRestingZone(idle)).toBe(true);
    // (stands still: with work left it is no matter at rest)
    expect(isRestingZone(makeZone({ standing: "quiet", done: 2, total: 2 }))).toBe(true);
    expect(isRestingZone(makeZone({ standing: "quiet", done: 1, total: 2 }))).toBe(false);

    const { active, resting } = splitOverviewZones([main, asking, waiting, finished, idle]);
    expect(active.map((z) => z.id)).toEqual([1, 2, 3]);
    expect(resting.map((z) => z.id)).toEqual([5, 4]);
  });

  it("orders active 3D heads as ask > bad > run, caps at 3, and ignores free/waiting people", () => {
    const z = makeZone({
      people: [
        { one: one("hao", "work"), at: 1 },
        { one: one("tao", "free"), at: null },
        { one: one("dawei", "stuck"), at: 2 },
        { one: one("jun", "wait"), at: 3 },
        { one: one("xiaoyu", "ask"), at: 4 },
        { one: one("fang", "work"), at: 5 },
        { one: one("mei", "work"), at: 6 },
      ],
    });
    const { heads, more } = activeHeadsOf(z);
    expect(heads.map((h) => [h.one.name, h.mark])).toEqual([
      ["xiaoyu", "ask"],
      ["dawei", "bad"],
      ["hao", "run"],
    ]);
    expect(more).toBe(2);
  });

  it("leaves out who sits on the small map already", () => {
    const z = makeZone({
      people: [
        { one: one("hao", "work"), at: 1 },
        { one: one("mei", "work"), at: null },
      ],
    });
    expect(activeHeadsOf(z, ["hao"]).heads.map((h) => h.one.name)).toEqual(["mei"]);
  });

  it("says in one word how a thread stands", () => {
    const held = (is: "ask" | "bad" | "waits" | "failed", over = false) =>
      makeZone({
        held: { is, says: "", who: "", at: null, since: "", more: 0, over },
        people: [{ one: one("hao", "work"), at: 1 }],
      });
    expect(zoneStateOf(held("ask"))).toBe("ask");
    expect(zoneStateOf(held("bad"))).toBe("bad");
    expect(zoneStateOf(held("waits"))).toBeNull();
    expect(zoneStateOf(held("failed", true))).toBe("run");
    expect(zoneStateOf(makeZone())).toBeNull();
  });

  it("rests a finished thread whose last turn broke off, and puts threads with work left first", () => {
    const over = makeZone({
      id: 6,
      standing: "failed",
      done: 2,
      total: 2,
      held: { is: "failed", says: "Lost", who: "tao", at: null, since: "", more: 0, over: true },
      people: [{ one: one("tao", "stuck"), at: null }],
    });
    const left = makeZone({ id: 7, standing: "idle", done: 1, total: 2 });
    expect(splitOverviewZones([over, left]).resting.map((z) => z.id)).toEqual([7, 6]);
  });

  it("draws a map only while there is work left", () => {
    const done = { id: 1, title: "Totals", who: "Lin", state: "done" as const, says: "", after: [] };
    expect(hasMap(makeZone())).toBe(false);
    expect(hasMap(makeZone({ steps: [done] }))).toBe(false);
    expect(hasMap(makeZone({ steps: [done, { ...done, id: 2, state: "" }] }))).toBe(true);
  });

  it("puts each thread where the most room is left, in order", () => {
    expect(inColumns([9, 2, 3, 1, 5], 2, (h) => h)).toEqual([[9], [2, 3, 1, 5]]);
    expect(inColumns([], 3, () => 1)).toEqual([[], [], []]);
  });

  it("names the threads one waits for, and resolves shared file counts", () => {
    const zones = [makeZone({ id: 10, name: "Returns" }), makeZone({ id: 20, name: "Warehouse sync" })];
    const links: Link[] = [{ a: 10, b: 20, files: 2, waits: 20 }];
    expect(zoneRelations(zones[1], links, zones)).toEqual({
      waitsOn: ["Returns"],
      shares: [{ thread: "Returns", count: 2 }],
    });
  });

  it("picks the most urgent open card for Main thread navigation", () => {
    const z = makeZone({
      id: 1,
      goal: null,
      steps: [
        { id: 11, title: "Draft copy", who: "hao", state: "run", says: "", after: [] },
        { id: 12, title: "Confirm fee", who: "xiaoyu", state: "ask", says: "$4?", after: [] },
      ],
    });
    expect(mainTargetCard(z)).toBe(12);
    expect(mainTargetCard(makeZone({ id: 1, goal: null, steps: [] }))).toBeNull();
  });

  it("deduplicates people already shown on active tasks while leaving unlinked active and waiting owners for MemberList", () => {
    const model: Model = {
      zones: [
        makeZone({
          id: 10,
          steps: [
            { id: 101, title: "Active step", who: "hao", state: "run", says: "", after: [] },
            { id: 102, title: "Waiting step", who: "jun", state: "", says: "", after: [101] },
          ],
          people: [
            { one: one("hao", "work"), at: 101 },
            { one: one("unlinked", "work"), at: null },
            { one: one("jun", "wait"), at: 102 },
          ],
        }),
        makeZone({
          id: 11,
          done: 2,
          total: 2,
          standing: "done",
          steps: [
            { id: 201, title: "Done step", who: "tao", state: "done", says: "", after: [] },
            { id: 202, title: "Done step 2", who: "tao", state: "done", says: "", after: [201] },
          ],
          people: [{ one: one("tao", "free"), at: null }],
        }),
      ],
      links: [],
    };
    expect([...shownInMapNames(model, 10, 1)].sort()).toEqual(["hao"]);
    expect([...shownInMapNames(model, 11, 1)].sort()).toEqual(["tao"]);
    expect([...shownInMapNames(model, 1, 1)].sort()).toEqual(["hao", "unlinked"]);
  });
});
