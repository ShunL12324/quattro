// O(N) comment tree builder and folding plan for long posts (600+ comments within 300 ms on 4x CPU).
// Follows next-architecture.md section 4: keep <= ~200 comments open at once, always keeping the
// newest comments, active/pending branches, and the target comment's ancestors expanded.
import type { Comment, Id } from "@quattro/contract";

export const FOLD_LIMIT = 80;

export interface CommentTree {
  roots: Comment[];
  children: Map<Id, Comment[]>;
  byId: Map<Id, Comment>;
}

/** Builds a parent -> sorted-children tree in O(N). Comments whose parent is missing fall back to roots. */
export function buildTree(comments: readonly Comment[]): CommentTree {
  const byId = new Map<Id, Comment>();
  for (const c of comments) byId.set(c.id, c);

  const roots: Comment[] = [];
  const children = new Map<Id, Comment[]>();
  const sorted = [...comments].sort((a, b) => a.id - b.id);

  for (const c of sorted) {
    if (c.parent !== null && byId.has(c.parent)) {
      let list = children.get(c.parent);
      if (!list) children.set(c.parent, (list = []));
      list.push(c);
    } else {
      roots.push(c);
    }
  }
  return { roots, children, byId };
}

/** Every ancestor comment id from `targetId`'s parent up to the root (inclusive of `targetId`). */
export function ancestorsOf(tree: CommentTree, targetId: Id | null): Set<Id> {
  const out = new Set<Id>();
  let cur = targetId;
  while (cur !== null && !out.has(cur)) {
    const node = tree.byId.get(cur);
    if (!node) break;
    out.add(cur);
    cur = node.parent;
  }
  return out;
}

/** Counts a comment plus all its descendants. */
export function countSubtree(tree: CommentTree, id: Id, cache: Map<Id, number>): number {
  const hit = cache.get(id);
  if (hit !== undefined) return hit;
  let total = 1;
  for (const child of tree.children.get(id) ?? []) total += countSubtree(tree, child.id, cache);
  cache.set(id, total);
  return total;
}

export interface FoldPlan {
  /** Comments whose child replies are collapsed (maps comment id -> hidden descendant count). */
  foldedChildren: Map<Id, number>;
  /** Number of oldest root threads hidden at the top of the tree (0 when all roots are shown). */
  foldedRoots: number;
  /** Total hidden comments across the folded root threads. */
  foldedRootComments: number;
}

/**
 * Decides which older branches stay folded so the initial mount stays under `limit` comments while
 * keeping newest activity, manually expanded branches, pending targets, and `focusId` visible.
 */
export function buildFoldPlan(
  tree: CommentTree,
  opts: {
    limit?: number;
    expandedIds?: ReadonlySet<Id>;
    rootsExpanded?: boolean;
    pinnedIds?: ReadonlySet<Id>;
    focusId?: Id | null;
  } = {},
): FoldPlan {
  const limit = opts.limit ?? FOLD_LIMIT;
  const total = tree.byId.size;
  const foldedChildren = new Map<Id, number>();
  if (total <= limit) return { foldedChildren, foldedRoots: 0, foldedRootComments: 0 };

  const sizeCache = new Map<Id, number>();
  const keepOpen = new Set<Id>(opts.expandedIds);
  for (const id of ancestorsOf(tree, opts.focusId ?? null)) keepOpen.add(id);
  if (opts.pinnedIds) {
    for (const pin of opts.pinnedIds) {
      for (const id of ancestorsOf(tree, pin)) keepOpen.add(id);
    }
  }

  // First, check if walking from the newest roots backwards fits within `limit`.
  let visible = 0;
  let foldedRoots = 0;
  let foldedRootComments = 0;

  // Decide which roots to keep visible from newest to oldest unless rootsExpanded is set.
  const keepRoot = new Set<Id>();
  if (opts.rootsExpanded) {
    for (const r of tree.roots) keepRoot.add(r.id);
  } else {
    for (let i = tree.roots.length - 1; i >= 0; i--) {
      const r = tree.roots[i];
      const pinned = keepOpen.has(r.id);
      const branchSize = countSubtree(tree, r.id, sizeCache);
      if (pinned || visible < limit || keepRoot.size === 0) {
        keepRoot.add(r.id);
        visible += Math.min(branchSize, limit);
      }
    }
    // Only collapse a contiguous prefix of oldest unpinned roots so order never scrambles.
    let firstKept = 0;
    while (firstKept < tree.roots.length && !keepRoot.has(tree.roots[firstKept].id)) {
      foldedRoots += 1;
      foldedRootComments += countSubtree(tree, tree.roots[firstKept].id, sizeCache);
      firstKept += 1;
    }
  }

  // Within the visible roots, fold any large non-pinned, non-newest child subtrees if still over budget.
  let remaining = Math.max(0, total - foldedRootComments);
  if (remaining > limit) {
    const startIdx = opts.rootsExpanded ? 0 : foldedRoots;
    // Collect foldable parents from oldest to newest; fold oldest subtrees first until <= limit.
    const candidates: Comment[] = [];
    const walk = (nodes: Comment[]) => {
      for (const n of nodes) {
        const kids = tree.children.get(n.id);
        if (kids && kids.length > 0) {
          if (!keepOpen.has(n.id)) candidates.push(n);
          walk(kids);
        }
      }
    };
    walk(tree.roots.slice(startIdx));

    // Reserve the newest comment's ancestor chain so the latest reply is always visible.
    let newestId: Id | null = null;
    for (const id of tree.byId.keys()) if (newestId === null || id > newestId) newestId = id;
    const newestChain = ancestorsOf(tree, newestId);

    const skipped = new Set<Id>();
    const markDesc = (id: Id) => {
      for (const kid of tree.children.get(id) ?? []) {
        skipped.add(kid.id);
        markDesc(kid.id);
      }
    };

    for (const c of candidates) {
      if (remaining <= limit) break;
      if (skipped.has(c.id) || newestChain.has(c.id)) continue;
      const hidden = countSubtree(tree, c.id, sizeCache) - 1;
      if (hidden > 0) {
        foldedChildren.set(c.id, hidden);
        markDesc(c.id);
        remaining -= hidden;
      }
    }
  }

  return { foldedChildren, foldedRoots, foldedRootComments };
}
