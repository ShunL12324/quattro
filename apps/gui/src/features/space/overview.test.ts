// Pure data shaping for the flat 2D project overview and deduplicated Members panel.
import { describe, expect, it } from "vitest";

import type { Link, Model, One, Zone } from "./model";
import {
  activeHeadsOf,
  isRestingZone,
  mainTargetCard,
  overviewLinkPairs,
  shownInMapNames,
  splitOverviewZones,
  zoneGlyph,
  zoneRelations,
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

    const { active, resting } = splitOverviewZones([main, asking, waiting, finished, idle]);
    expect(active.map((z) => z.id)).toEqual([1, 2, 3]);
    expect(resting.map((z) => z.id)).toEqual([4, 5]);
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

  it("selects done, wait, and rest glyphs accurately for quiet rows", () => {
    expect(zoneGlyph(makeZone({ done: 4, total: 4, standing: "done" }))).toBe("done");
    expect(
      zoneGlyph(
        makeZone({ standing: "waits", held: { is: "waits", says: "A", who: "", at: null, since: "", more: 0 } }),
      ),
    ).toBe("wait");
    expect(zoneGlyph(makeZone({ standing: "idle", done: 1, total: 3 }))).toBe("rest");
  });

  it("directs waiting links from prerequisite to dependent and resolves shared file counts", () => {
    const zones = [makeZone({ id: 10, name: "Returns" }), makeZone({ id: 20, name: "Warehouse sync" })];
    const links: Link[] = [{ a: 10, b: 20, files: 2, waits: 20 }];
    expect(overviewLinkPairs(links)).toEqual([{ from: 10, to: 20, kind: "waits" }]);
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
