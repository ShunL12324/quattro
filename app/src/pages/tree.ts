// Tree, segment-ordering, initial-open-works, and monotonic open-set helpers used directly by
// `Post.tsx` so long posts (600+ comments, single tree or split into pieces) stay fast while never
// hiding new replies in older branches or collapsing branches already on screen.
import type { Id, Work } from "@quattro/contract";

export const INITIAL_OPEN_LIMIT = 80;

export type PostSegment = { kind: "work"; id: Id } | { kind: "tree"; rootIds: Id[] };

/** Walks up `parentOf` (cycle-guarded) to the top-level root comment id, or `null` if unknown. */
export function rootOf(id: Id, parentOf: ReadonlyMap<Id, Id | null>): Id | null {
  if (!parentOf.has(id)) return null;
  let cur: Id = id;
  let guard = 0;
  while (guard++ < 512) {
    const parent = parentOf.get(cur) ?? null;
    if (parent === null || !parentOf.has(parent)) return cur;
    cur = parent;
  }
  return cur;
}

/** Collects `rootId` and every descendant id sorted ascending. */
export function collectSubtreeIds(rootId: Id, childrenByParent: ReadonlyMap<Id | null, readonly Id[]>): Id[] {
  const out: Id[] = [];
  const seen = new Set<Id>();
  const stack: Id[] = [rootId];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    const kids = childrenByParent.get(id);
    if (kids) {
      for (const k of kids) stack.push(k);
    }
  }
  out.sort((a, b) => a - b);
  return out;
}

/**
 * Returns comment ids belonging to ordinary (non-work) root comments in ascending id order so
 * folded pieces of work never count in the ordinary open set.
 */
export function collectOrdinaryIds(
  rootIds: readonly Id[],
  workIdSet: ReadonlySet<Id>,
  allIds: readonly Id[],
  childrenByParent: ReadonlyMap<Id | null, readonly Id[]>,
): readonly Id[] {
  if (workIdSet.size === 0) return allIds;
  const out: Id[] = [];
  const seen = new Set<Id>();
  for (const rid of rootIds) {
    if (workIdSet.has(rid)) continue;
    const stack: Id[] = [rid];
    while (stack.length > 0) {
      const id = stack.pop()!;
      if (seen.has(id)) continue;
      seen.add(id);
      out.push(id);
      const kids = childrenByParent.get(id);
      if (kids) {
        for (const k of kids) stack.push(k);
      }
    }
  }
  out.sort((a, b) => a - b);
  return out;
}

/**
 * Orders pieces of work and ordinary root comments by ascending id: each piece is a `Work`, and
 * consecutive ordinary root comments share a single `Tree`.
 */
export function buildPostSegments(rootIds: readonly Id[], workIds: readonly Id[]): PostSegment[] {
  if (workIds.length === 0) {
    return rootIds.length > 0 ? [{ kind: "tree", rootIds: [...rootIds] }] : [];
  }
  const workSet = new Set(workIds);
  const merged: Id[] = [];
  let i = 0;
  let j = 0;
  while (i < rootIds.length && j < workIds.length) {
    const a = rootIds[i];
    const b = workIds[j];
    if (a < b) {
      merged.push(a);
      i++;
    } else if (b < a) {
      merged.push(b);
      j++;
    } else {
      merged.push(a);
      i++;
      j++;
    }
  }
  while (i < rootIds.length) merged.push(rootIds[i++]);
  while (j < workIds.length) merged.push(workIds[j++]);

  const segments: PostSegment[] = [];
  for (const id of merged) {
    if (workSet.has(id)) {
      segments.push({ kind: "work", id });
    } else {
      const last = segments.at(-1);
      if (last && last.kind === "tree") last.rootIds.push(id);
      else segments.push({ kind: "tree", rootIds: [id] });
    }
  }
  return segments;
}

/**
 * Initial open pieces when opening a post (per contract/README.md + Step 3):
 * a piece is folded unless the address points into it, it is asking the boss, it is the only one
 * not done, or it is not done and the boss wrote in it.
 */
export function computeInitialOpenWorks(opts: {
  works: readonly Pick<Work, "id" | "state">[];
  parentOf: ReadonlyMap<Id, Id | null>;
  bossCommentIds: readonly Id[];
  focusId?: Id | null;
}): Set<Id> {
  const { works, parentOf, bossCommentIds, focusId } = opts;
  const open = new Set<Id>();
  if (works.length === 0) return open;

  const workSet = new Set(works.map((w) => w.id));
  const notDone = works.filter((w) => w.state !== "done");

  if (focusId != null) {
    const focusRoot = rootOf(focusId, parentOf);
    if (focusRoot !== null && workSet.has(focusRoot)) open.add(focusRoot);
    else if (workSet.has(focusId)) open.add(focusId);
  }

  for (const w of notDone) {
    if (w.state === "asking") open.add(w.id);
  }

  if (notDone.length === 1) {
    open.add(notDone[0].id);
  }

  if (notDone.length > 0 && bossCommentIds.length > 0) {
    const notDoneSet = new Set(notDone.map((w) => w.id));
    for (const cid of bossCommentIds) {
      const root = rootOf(cid, parentOf);
      if (root !== null && notDoneSet.has(root)) open.add(root);
    }
  }

  return open;
}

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

/** Initial open set for a tree: the newest `limit` comments plus all their ancestors. */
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
