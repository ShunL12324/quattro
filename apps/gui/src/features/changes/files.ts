// What the lists of changed files share: a file's status, a branch's commits, and a diff to open.
import i18n from "../../i18n";
import { type Card, type ChangeRoot, type Commit, type DiffText, type Group, sibling } from "../../lib/api";

/** An open diff target. Heading getters run on render so they follow a language switch. */
export interface OpenDiff {
  key: string;
  /** One file whose name is the title: the lines need not say it again. */
  oneFile?: boolean;
  title: () => string;
  /** What the title does not say: the folder, the branch, who and when. */
  sub: () => string;
  commits?: Commit[];
  load: () => Promise<DiffText>;
  reveal?: string;
}

/** git's one-letter status → the key of its name (`changes:status.<name>`). */
const STATUS = { M: "modified", A: "added", "?": "added", D: "deleted", R: "moved", U: "conflict" } as const;
export const statusOf = (s: string) => STATUS[s as keyof typeof STATUS];
export const statusLetter = (s: string) => (s === "?" ? "A" : s);

/** A path as its name and the folder it is in ("" at the top). */
export function splitPath(path: string) {
  const cut = path.replace(/[\\/]+$/, "").lastIndexOf("/") + 1;
  return { name: path.slice(cut), dir: path.slice(0, Math.max(0, cut - 1)) };
}

export function joinPath(dir: string, rel: string) {
  return `${dir.replace(/[\\/]+$/, "")}/${rel}`;
}

/** An older daemon lists at most 30 commits ahead and no total: 30 may then mean more. */
const AHEAD_LISTED = 30;

/** A root's commits not yet in its base, counted ("30+" when an older daemon gives no total). */
export function aheadCount(r: ChangeRoot, key: "ahead" | "commitCount") {
  const base = r.base ?? "";
  if (r.ahead_total !== undefined) return i18n.t(`changes:${key}`, { count: r.ahead_total, base });
  return r.ahead.length >= AHEAD_LISTED
    ? i18n.t(`changes:${key}`, { count: r.ahead.length, base, context: "more" })
    : i18n.t(`changes:${key}`, { count: r.ahead.length, base });
}

/** Cards of a project indexed by id, plus the card ids that belong to the open thread. */
export function indexProjectCards(
  groups: Group[],
  allCards: Record<number, Card[]>,
  projectId: number,
  activeId: number,
  inThread: boolean,
) {
  const cardById = new Map<number, Card>();
  const threadCardIds = new Set<number>();
  const addCards = (list: Card[] | undefined) => {
    if (!list) return;
    for (const c of list) cardById.set(c.id, c);
  };
  for (const g of groups) {
    if (g.id === projectId || g.project === projectId) addCards(allCards[g.id]);
  }
  addCards(allCards[projectId]);
  if (inThread) {
    const own = allCards[activeId];
    addCards(own);
    if (own) for (const c of own) threadCardIds.add(c.id);
  }
  return { cardById, threadCardIds };
}

/** Splits changed roots into this thread's and the rest of the project when an open thread has changes of its own. */
export function partitionChanges(
  roots: ChangeRoot[],
  inThread: boolean,
  projectId: number,
  activeId: number,
  threadCardIds: Set<number>,
) {
  const working = roots.filter((r) => r.files.length > 0);
  const waiting = roots.filter((r) => !r.files.length && r.ahead.length > 0);
  const isOwn = (r: ChangeRoot) => {
    if (!inThread) return false;
    if (r.thread !== undefined) return sibling(projectId, r.thread) === activeId;
    if (r.card !== undefined) return threadCardIds.has(r.card);
    return false;
  };
  const ownWorking = inThread ? working.filter(isOwn) : [];
  const ownWaiting = inThread ? waiting.filter(isOwn) : [];
  const ownRoots = [...ownWorking, ...ownWaiting];
  const split = inThread && ownRoots.length > 0;
  const restRoots = split ? [...working.filter((r) => !isOwn(r)), ...waiting.filter((r) => !isOwn(r))] : [];
  const orderedRoots = split ? [...ownRoots, ...restRoots] : [...working, ...waiting];
  const defaultExpandedPath = split
    ? ownWorking.length === 1
      ? ownWorking[0].path
      : ownWorking.length === 0 && ownWaiting.length === 1
        ? ownWaiting[0].path
        : null
    : working.length === 1
      ? working[0].path
      : null;
  return { working, waiting, ownRoots, restRoots, split, orderedRoots, defaultExpandedPath };
}
