import type { Comment } from "@quattro/contract";
import { describe, expect, it } from "vitest";

import { ancestorsOf, buildFoldPlan, buildTree, countSubtree, FOLD_LIMIT } from "./tree.ts";

function makeComment(id: number, parent: number | null): Comment {
  return {
    id,
    rev: id,
    key: `c${id}`,
    post: 1,
    parent,
    author: id % 2 === 0 ? 1 : null,
    body: `Comment #${id}`,
    created_at: 1_798_000_000_000 + id * 1000,
  };
}

describe("comment tree", () => {
  it("groups replies by parent and sorts by id", () => {
    const comments = [makeComment(3, 1), makeComment(1, null), makeComment(2, 1), makeComment(4, null)];
    const tree = buildTree(comments);
    expect(tree.roots.map((c) => c.id)).toEqual([1, 4]);
    expect(tree.children.get(1)?.map((c) => c.id)).toEqual([2, 3]);
    expect(ancestorsOf(tree, 3)).toEqual(new Set([3, 1]));
  });

  it("never folds a post with <= FOLD_LIMIT comments", () => {
    const comments = Array.from({ length: FOLD_LIMIT }, (_, i) => makeComment(i + 1, i === 0 ? null : i));
    const tree = buildTree(comments);
    const plan = buildFoldPlan(tree);
    expect(plan.foldedRoots).toBe(0);
    expect(plan.foldedChildren.size).toBe(0);
  });

  it("folds a 600-comment post down to <= FOLD_LIMIT while keeping focusId ancestors open", () => {
    // 60 root threads, each with a 9-reply chain (600 comments total)
    const comments: Comment[] = [];
    let nextId = 1;
    for (let r = 0; r < 60; r++) {
      const rootId = nextId++;
      comments.push(makeComment(rootId, null));
      let parent = rootId;
      for (let d = 0; d < 9; d++) {
        const id = nextId++;
        comments.push(makeComment(id, parent));
        parent = id;
      }
    }
    const tree = buildTree(comments);
    expect(tree.byId.size).toBe(600);

    // Default fold keeps <= ~200 comments visible
    const plan = buildFoldPlan(tree);
    const visibleDefault = 600 - plan.foldedRootComments - [...plan.foldedChildren.values()].reduce((a, b) => a + b, 0);
    expect(visibleDefault).toBeLessThanOrEqual(FOLD_LIMIT + 10);
    expect(plan.foldedRoots).toBeGreaterThan(0);

    // Jumping to an old comment (#5, inside root #1) keeps its entire ancestor chain open
    const focusPlan = buildFoldPlan(tree, { focusId: 5 });
    expect(focusPlan.foldedRoots).toBe(0);
    for (const id of ancestorsOf(tree, 5)) {
      expect(focusPlan.foldedChildren.has(id)).toBe(false);
    }
    // And total visible stays bounded by folding other older branches
    const visibleFocused =
      600 - focusPlan.foldedRootComments - [...focusPlan.foldedChildren.values()].reduce((a, b) => a + b, 0);
    expect(visibleFocused).toBeLessThanOrEqual(FOLD_LIMIT + 20);
    expect(countSubtree(tree, 1, new Map())).toBe(10);
  });
});
