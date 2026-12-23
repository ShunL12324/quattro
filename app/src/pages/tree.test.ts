import type { Id } from "@quattro/contract";
import { describe, expect, it } from "vitest";

import { expandHidden, INITIAL_OPEN_LIMIT, initialOpenSet, mergeOpenSet } from "./tree.ts";

function buildFixture600() {
  const ids: Id[] = [];
  const parentOf = new Map<Id, Id | null>();
  const childrenByParent = new Map<Id | null, Id[]>();
  const add = (id: Id, parent: Id | null) => {
    ids.push(id);
    parentOf.set(id, parent);
    let list = childrenByParent.get(parent);
    if (!list) childrenByParent.set(parent, (list = []));
    list.push(id);
  };
  let nextId = 1;
  for (let r = 0; r < 60; r++) {
    const rootId = nextId++;
    add(rootId, null);
    let parent = rootId;
    for (let d = 0; d < 9; d++) {
      const cid = nextId++;
      add(cid, parent);
      parent = cid;
    }
  }
  return { ids, parentOf, childrenByParent, add };
}

describe("comment open-set tree helpers", () => {
  it("opens all comments when total <= INITIAL_OPEN_LIMIT", () => {
    const ids = [1, 2, 3, 4];
    const parentOf = new Map<Id, Id | null>([
      [1, null],
      [2, 1],
      [3, 2],
      [4, null],
    ]);
    const open = initialOpenSet(ids, parentOf);
    expect(open).toEqual(new Set([1, 2, 3, 4]));
  });

  it("keeps deep new replies inside old branches open on reopen and never closes already-open branches", () => {
    const { ids, parentOf, add } = buildFixture600();
    // Simulate a new reply (#601 -> #602) nested deep inside the very oldest branch (#1 -> ... -> #10)
    add(601, 10);
    add(602, 601);

    // Reopening the post includes the newest 80 comments + all ancestors of #602 all the way to root #1
    const reopened = initialOpenSet(ids, parentOf);
    expect(reopened.has(602)).toBe(true);
    expect(reopened.has(601)).toBe(true);
    expect(reopened.has(10)).toBe(true);
    expect(reopened.has(1)).toBe(true);
    // Unrelated old branches (e.g. root #11) stay folded
    expect(reopened.has(11)).toBe(false);

    // Later new comments arriving in another branch only add to the open set, never closing #1..#10 or #521..#600
    add(603, 20);
    const updated = mergeOpenSet(reopened, { ids, prevMaxId: 602, parentOf });
    expect(updated.has(603)).toBe(true);
    expect(updated.has(11)).toBe(true); // root of #20
    expect(updated.has(1)).toBe(true);
    expect(updated.has(523)).toBe(true);
    expect(updated.size).toBeGreaterThan(reopened.size);
  });

  it("expands focusId ancestors and manually expanded hidden subtrees monotonically", () => {
    const { ids, parentOf, childrenByParent } = buildFixture600();
    const initial = initialOpenSet(ids, parentOf);
    expect(initial.size).toBe(INITIAL_OPEN_LIMIT);
    expect(initial.has(5)).toBe(false);

    const focused = mergeOpenSet(initial, { ids, prevMaxId: 600, parentOf, focusId: 5 });
    expect(focused.has(5)).toBe(true);
    expect(focused.has(4)).toBe(true);
    expect(focused.has(1)).toBe(true);
    // Sibling descendants below #5 (#6..#10) stay folded until expanded
    expect(focused.has(6)).toBe(false);

    const expanded = expandHidden(focused, [6], childrenByParent);
    expect(expanded.has(6)).toBe(true);
    expect(expanded.has(10)).toBe(true);
  });
});
