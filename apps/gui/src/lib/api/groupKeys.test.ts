import { describe, expect, it } from "vitest";

import type { Group, ThreadWork } from "./conversations";
import { groupRef, relabel, remoteEvent, remoteGroup, remoteKey, sibling } from "./groupKeys";

describe("chat keys on a paired computer", () => {
  it("keeps the computer when resolving another chat in the same project", () => {
    expect(groupRef(sibling(remoteKey(8, 31), 42))).toEqual({ host: 8, id: 42 });
    expect(sibling(31, 42)).toBe(42);
  });

  it("maps nested group references without changing message or card IDs or the source", () => {
    const original = { rows: [{ id: 9, group_id: 3, waiting_on: [2, 4] }] };
    expect(relabel(original, 8)).toEqual({ rows: [{ id: 9, group_id: remoteKey(8, 3), waiting_on: [2, 4] }] });
    expect(original.rows[0].group_id).toBe(3);
  });
});

describe("which chats of a paired computer's project share files", () => {
  it("names them by the app's own keys", () => {
    const g = remoteGroup({ id: 1, shares: [{ threads: [1, 4], files: 3 }] } as Group, 2);
    expect(g.shares).toEqual([{ threads: [remoteKey(2, 1), remoteKey(2, 4)], files: 3 }]);
    expect(g.shares?.[0].threads[0]).toBe(g.id);
  });
});

describe("what a paired computer's thread waits for", () => {
  const work = { after: [4, 5], waiting_on: [4] } as ThreadWork;
  const keyed = { after: [remoteKey(2, 4), remoteKey(2, 5)], waiting_on: [remoteKey(2, 4)] };

  it("is named by the app's own keys, in the list and when it changes", () => {
    expect(remoteGroup({ id: 1, work } as Group, 2).work).toEqual(keyed);
    expect(remoteEvent({ kind: "work", group_id: 1, work }, 2)).toEqual({
      kind: "work",
      group_id: remoteKey(2, 1),
      work: keyed,
    });
  });
});

describe("where a paired computer's merged thread goes on", () => {
  it("names merged_into and merging_into by the app's own keys", () => {
    const g = remoteGroup({ id: 3, project: 1, merged_into: 7, merging_into: 8 } as Group, 2);
    expect(g.merged_into).toBe(remoteKey(2, 7));
    expect(g.merging_into).toBe(remoteKey(2, 8));
  });
});
