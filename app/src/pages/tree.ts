// Monotonic open-set helpers used directly by `Post.tsx` so long posts (600+ comments) stay fast
// while never hiding new replies in older branches or collapsing branches already on screen.
import type { Id } from "@quattro/contract";

export const INITIAL_OPEN_LIMIT = 80;

/** Adds `id` and every ancestor in `parentOf` (cycle-guarded) into `target`. */
export function addWithAncestors(target: Set<Id>, id: Id, parentOf: ReadonlyMap<Id, Id | null>): void {
  let cur: Id | null = id;
  let guard = 0;
  while (cur !== null && !target.has(cur) && guard++ < 512) {
    if (!parentOf.has(cur)) break;
    target.add(cur);
    cur = parentOf.get(cur) ?? null;
  }
}

/** Initial open set for a post: the newest `limit` comments plus all their ancestors. */
export function initialOpenSet(
  ids: readonly Id[],
  parentOf: ReadonlyMap<Id, Id | null>,
  limit = INITIAL_OPEN_LIMIT,
): Set<Id> {
  const open = new Set<Id>();
  const start = Math.max(0, ids.length - limit);
  for (let i = start; i < ids.length; i++) {
    addWithAncestors(open, ids[i], parentOf);
  }
  return open;
}

/**
 * Monotonic open-set updater:
 * - When `prev` is empty and comments arrive, opens the newest `limit` comments plus ancestors.
 * - When new comments arrive (`id > prevMaxId`), adds each new comment plus ancestors without ever
 *   removing anything already in `prev`.
 * - Always ensures `focusId` and `pinnedIds` (plus their ancestors) are open.
 * Returns `prev` unchanged when nothing needs to be added.
 */
export function mergeOpenSet(
  prev: ReadonlySet<Id>,
  opts: {
    ids: readonly Id[];
    prevMaxId: Id;
    parentOf: ReadonlyMap<Id, Id | null>;
    focusId?: Id | null;
    pinnedIds?: readonly Id[];
    limit?: number;
  },
): ReadonlySet<Id> {
  const { ids, prevMaxId, parentOf, focusId, pinnedIds, limit = INITIAL_OPEN_LIMIT } = opts;
  if (ids.length === 0) return prev;

  let next: Set<Id> | null = null;
  const ensure = () => (next ??= new Set(prev));

  if (prev.size === 0) {
    next = initialOpenSet(ids, parentOf, limit);
  } else {
    for (let i = ids.length - 1; i >= 0; i--) {
      const id = ids[i];
      if (id <= prevMaxId) break;
      if (!prev.has(id)) addWithAncestors(ensure(), id, parentOf);
    }
  }

  if (focusId != null && parentOf.has(focusId) && !(next ?? prev).has(focusId)) {
    addWithAncestors(ensure(), focusId, parentOf);
  }
  if (pinnedIds) {
    for (const pid of pinnedIds) {
      if (parentOf.has(pid) && !(next ?? prev).has(pid)) {
        addWithAncestors(ensure(), pid, parentOf);
      }
    }
  }

  return next ?? prev;
}

/** Expands hidden sibling comments and all of their descendants monotonically into `prev`. */
export function expandHidden(
  prev: ReadonlySet<Id>,
  hiddenIds: readonly Id[],
  childrenByParent: ReadonlyMap<Id | null, readonly Id[]>,
): ReadonlySet<Id> {
  if (hiddenIds.length === 0) return prev;
  const next = new Set(prev);
  const stack = [...hiddenIds];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (next.has(id)) continue;
    next.add(id);
    const kids = childrenByParent.get(id);
    if (kids) {
      for (const k of kids) stack.push(k);
    }
  }
  return next;
}
