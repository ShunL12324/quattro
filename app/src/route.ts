// Address as state: `/<project id>/<post n>#c<comment id>`, plus `/<project id>` for project home
// and `/` when no project is selected yet. Uses History API so Back/Forward work natively, and
// keeps scroll position + open pieces of work per history entry in memory while the window lives.
import { type Id } from "@quattro/contract";
import { useCallback, useSyncExternalStore } from "react";

export type Route =
  | { page: "empty" }
  | { page: "home"; project: Id }
  | { page: "post"; project: Id; postN: number; comment: Id | null }
  | { page: "members"; project: Id; member: Id | null }
  | { page: "settings" };

export type NavKind = "init" | "push" | "replace" | "pop";

export type OpenWorksUpdater = ReadonlySet<Id> | ((prev: ReadonlySet<Id> | undefined) => ReadonlySet<Id>);

interface HistoryEntryState {
  qKey: string;
  /** Project id of the immediately preceding history entry when it was that project's Home page. */
  prevHome?: Id;
}

const positiveInt = (s: string | undefined): number | null => {
  if (!s || !/^\d+$/.test(s)) return null;
  const n = Number(s);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};

export function parseRoute(pathname: string, hash = ""): Route {
  const parts = pathname.split("/").filter(Boolean);
  if (parts[0] === "settings") return { page: "settings" };
  const project = positiveInt(parts[0]);
  if (project === null) return { page: "empty" };
  if (parts[1] === "members") {
    const member = positiveInt(parts[2]);
    return { page: "members", project, member };
  }
  const postN = positiveInt(parts[1]);
  if (postN === null) return { page: "home", project };
  const m = /^#?c(\d+)$/.exec(hash);
  const comment = m ? positiveInt(m[1]) : null;
  return { page: "post", project, postN, comment };
}

export function formatRoute(route: Route): string {
  if (route.page === "empty") return "/";
  if (route.page === "settings") return "/settings";
  if (route.page === "home") return `/${route.project}`;
  if (route.page === "members") {
    return route.member !== null ? `/${route.project}/members/${route.member}` : `/${route.project}/members`;
  }
  return `/${route.project}/${route.postN}${route.comment !== null ? `#c${route.comment}` : ""}`;
}

/** Formats `route` for `history.pushState`/`replaceState` while preserving any `?query` parameters
 *  (e.g. `?url=…&token=…` used in browser/layout tests). */
function historyUrl(route: Route): string {
  const search = typeof window !== "undefined" ? window.location.search : "";
  if (!search) return formatRoute(route);
  const path =
    route.page === "empty"
      ? "/"
      : route.page === "settings"
        ? "/settings"
        : route.page === "home"
          ? `/${route.project}`
          : route.page === "members"
            ? route.member !== null
              ? `/${route.project}/members/${route.member}`
              : `/${route.project}/members`
            : `/${route.project}/${route.postN}`;
  const hash = route.page === "post" && route.comment !== null ? `#c${route.comment}` : "";
  return `${path}${search}${hash}`;
}

function sameRoute(a: Route, b: Route): boolean {
  if (a.page !== b.page) return false;
  if (a.page === "empty" || a.page === "settings") return true;
  if (a.page === "home" && b.page === "home") return a.project === b.project;
  if (a.page === "members" && b.page === "members") return a.project === b.project && a.member === b.member;
  if (a.page === "post" && b.page === "post") {
    return a.project === b.project && a.postN === b.postN && a.comment === b.comment;
  }
  return false;
}

function samePost(a: Route, b: Route): boolean {
  return a.page === "post" && b.page === "post" && a.project === b.project && a.postN === b.postN;
}

function readStateKey(state: unknown): string | null {
  if (typeof state === "object" && state !== null && "qKey" in state) {
    const k = (state as Partial<HistoryEntryState>).qKey;
    if (typeof k === "string" && k.length > 0) return k;
  }
  return null;
}

function readStatePrevHome(state: unknown): Id | undefined {
  if (typeof state === "object" && state !== null && "prevHome" in state) {
    const p = (state as Partial<HistoryEntryState>).prevHome;
    if (typeof p === "number" && Number.isSafeInteger(p) && p > 0) return p;
  }
  return undefined;
}

function makeState(qKey: string, prevHome?: Id): HistoryEntryState {
  return prevHome !== undefined ? { qKey, prevHome } : { qKey };
}

function readScrollerTop(): number | null {
  if (typeof document === "undefined") return null;
  const el = document.querySelector<HTMLElement>("[data-scroll]");
  return el ? el.scrollTop : null;
}

const allocKey = (): string =>
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `e-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

// Browsers cap session history around 50 entries; keep an LRU bound so long days never leak entry maps.
const MAX_HISTORY_ENTRIES = 100;

const seenEntries = new Set<string>();
const prevHomeByEntry = new Map<string, Id>();
const scrollByEntry = new Map<string, number>();
const openWorksByEntry = new Map<string, Map<Id, ReadonlySet<Id>>>();

function touchEntry(key: string): void {
  seenEntries.delete(key);
  seenEntries.add(key);
  while (seenEntries.size > MAX_HISTORY_ENTRIES) {
    const oldest = seenEntries.values().next().value;
    if (oldest === undefined || oldest === currentEntryKey) break;
    seenEntries.delete(oldest);
    prevHomeByEntry.delete(oldest);
    scrollByEntry.delete(oldest);
    openWorksByEntry.delete(oldest);
  }
}

const routeListeners = new Set<() => void>();
const jumpListeners = new Set<() => void>();
const entryListeners = new Set<() => void>();
const openWorksListeners = new Map<Id, Set<() => void>>();

let current: Route =
  typeof window !== "undefined" ? parseRoute(window.location.pathname, window.location.hash) : { page: "empty" };
let currentEntryKey: string = (() => {
  if (typeof window !== "undefined") {
    const existing = readStateKey(window.history.state);
    const existingPrevHome = readStatePrevHome(window.history.state);
    if (existing) {
      seenEntries.add(existing);
      if (existingPrevHome !== undefined) prevHomeByEntry.set(existing, existingPrevHome);
      return existing;
    }
    const key = allocKey();
    seenEntries.add(key);
    try {
      window.history.replaceState(makeState(key), "", historyUrl(current));
    } catch {
      // ignore restricted history environments (e.g. opaque origins)
    }
    return key;
  }
  const key = allocKey();
  seenEntries.add(key);
  return key;
})();

let navKind: NavKind = "init";
let jumpCounter = current.page === "post" && current.comment !== null ? 1 : 0;
let activeJumpSeq = jumpCounter;

function emit(set: Set<() => void>) {
  for (const fn of [...set]) fn();
}

function emitOpenWorksFor(postId: Id) {
  const set = openWorksListeners.get(postId);
  if (set) emit(set);
}

function emitAllOpenWorks() {
  for (const set of openWorksListeners.values()) emit(set);
}

function captureCurrentScroll() {
  const top = readScrollerTop();
  if (top !== null) scrollByEntry.set(currentEntryKey, top);
}

function syncFromLocation() {
  if (typeof window === "undefined") return;
  const next = parseRoute(window.location.pathname, window.location.hash);
  const stateKey = readStateKey(window.history.state);
  const statePrevHome = readStatePrevHome(window.history.state);
  const isKnown = stateKey !== null && seenEntries.has(stateKey);

  let nextEntryKey: string;
  let nextNavKind: NavKind;
  if (isKnown) {
    nextEntryKey = stateKey;
    if (statePrevHome !== undefined) prevHomeByEntry.set(nextEntryKey, statePrevHome);
    nextNavKind = "pop";
  } else {
    nextEntryKey = stateKey ?? allocKey();
    if (statePrevHome !== undefined) prevHomeByEntry.set(nextEntryKey, statePrevHome);
    try {
      window.history.replaceState(makeState(nextEntryKey, statePrevHome), "", historyUrl(next));
    } catch {
      // ignore
    }
    nextNavKind = "push";
  }

  const entryChanged = nextEntryKey !== currentEntryKey;
  const routeChanged = !sameRoute(current, next);
  if (!entryChanged && !routeChanged) return;

  current = next;
  currentEntryKey = nextEntryKey;
  touchEntry(nextEntryKey);
  navKind = nextNavKind;

  if (nextNavKind === "pop") {
    activeJumpSeq = 0;
  } else if (next.page === "post" && next.comment !== null) {
    jumpCounter += 1;
    activeJumpSeq = jumpCounter;
  } else {
    activeJumpSeq = 0;
  }

  if (routeChanged) emit(routeListeners);
  if (entryChanged) {
    emit(entryListeners);
    emitAllOpenWorks();
  }
  emit(jumpListeners);
}

if (typeof window !== "undefined") {
  window.addEventListener("popstate", syncFromLocation);
  window.addEventListener("hashchange", syncFromLocation);
}

export function getRoute(): Route {
  return current;
}

export function getEntryKey(): string {
  return currentEntryKey;
}

export function getNavKind(): NavKind {
  return navKind;
}

/** Active jump sequence number for `#c<id>`: increments on each explicit jump (including a re-jump
 *  to the comment already in the address), and is `0` on Back/Forward so saved scroll is restored. */
export function getJumpSeq(): number {
  return activeJumpSeq;
}

export function saveCurrentScroll(top: number): void {
  scrollByEntry.set(currentEntryKey, top);
}

export function getSavedScroll(entryKey = currentEntryKey): number | undefined {
  return scrollByEntry.get(entryKey);
}

export function getOpenWorks(postId: Id | null, entryKey = currentEntryKey): ReadonlySet<Id> | undefined {
  if (postId === null) return undefined;
  return openWorksByEntry.get(entryKey)?.get(postId);
}

export function setOpenWorks(postId: Id, next: OpenWorksUpdater): void {
  let byPost = openWorksByEntry.get(currentEntryKey);
  if (!byPost) {
    byPost = new Map();
    openWorksByEntry.set(currentEntryKey, byPost);
  }
  const prev = byPost.get(postId);
  const resolved = typeof next === "function" ? next(prev) : next;
  if (prev === resolved) return;
  byPost.set(postId, resolved);
  emitOpenWorksFor(postId);
}

export function subscribeRoute(listener: () => void): () => void {
  routeListeners.add(listener);
  return () => routeListeners.delete(listener);
}

export function subscribeJump(listener: () => void): () => void {
  jumpListeners.add(listener);
  return () => jumpListeners.delete(listener);
}

export function subscribeEntry(listener: () => void): () => void {
  entryListeners.add(listener);
  return () => entryListeners.delete(listener);
}

function subscribeOpenWorks(postId: Id, listener: () => void): () => void {
  let set = openWorksListeners.get(postId);
  if (!set) {
    set = new Set();
    openWorksListeners.set(postId, set);
  }
  set.add(listener);
  return () => {
    set.delete(listener);
    if (set.size === 0) openWorksListeners.delete(postId);
  };
}

export function navigate(route: Route, options?: { replace?: boolean }): void {
  captureCurrentScroll();

  const url = historyUrl(route);
  const isSame = sameRoute(current, route);

  // Re-jumping to the `#c<id>` already in the address lights it again without pushing a duplicate entry.
  if (isSame && route.page === "post" && route.comment !== null) {
    navKind = "push";
    jumpCounter += 1;
    activeJumpSeq = jumpCounter;
    emit(jumpListeners);
    return;
  }

  let entryChanged = false;
  if (options?.replace || isSame) {
    navKind = "replace";
    if (typeof window !== "undefined") {
      try {
        window.history.replaceState(makeState(currentEntryKey, prevHomeByEntry.get(currentEntryKey)), "", url);
      } catch {
        // ignore
      }
    }
  } else {
    const prevKey = currentEntryKey;
    const prevHome = current.page === "home" ? current.project : undefined;
    const nextKey = allocKey();
    if (prevHome !== undefined) prevHomeByEntry.set(nextKey, prevHome);
    // Jumping within the same post starts from what is currently open, while the old entry keeps its own snapshot.
    if (samePost(current, route)) {
      const prevOpen = openWorksByEntry.get(prevKey);
      if (prevOpen && prevOpen.size > 0) {
        const cloned = new Map<Id, ReadonlySet<Id>>();
        for (const [pid, set] of prevOpen) cloned.set(pid, new Set(set));
        openWorksByEntry.set(nextKey, cloned);
      }
    }
    currentEntryKey = nextKey;
    touchEntry(nextKey);
    navKind = "push";
    entryChanged = true;
    if (typeof window !== "undefined") {
      try {
        window.history.pushState(makeState(nextKey, prevHome), "", url);
      } catch {
        // ignore
      }
    }
  }

  if (route.page === "post" && route.comment !== null) {
    jumpCounter += 1;
    activeJumpSeq = jumpCounter;
  } else {
    activeJumpSeq = 0;
  }

  if (!isSame) {
    current = route;
    emit(routeListeners);
  }
  if (entryChanged) {
    emit(entryListeners);
    emitAllOpenWorks();
  }
  emit(jumpListeners);
}

export function openProject(project: Id, options?: { replace?: boolean }): void {
  navigate({ page: "home", project }, options);
}

export function openPost(project: Id, postN: number, comment: Id | null = null, options?: { replace?: boolean }): void {
  navigate({ page: "post", project, postN, comment }, options);
}

export function openMembers(project: Id, member: Id | null = null, options?: { replace?: boolean }): void {
  navigate({ page: "members", project, member }, options);
}

export function openSettings(options?: { replace?: boolean }): void {
  navigate({ page: "settings" }, options);
}

/** Leaves a post for its project's Home: uses `history.back()` when the previous entry is already
 *  that project's Home (so Home keeps its scroll position), otherwise pushes Home. */
export function leavePost(project: Id): void {
  const prevHome =
    prevHomeByEntry.get(currentEntryKey) ??
    (typeof window !== "undefined" ? readStatePrevHome(window.history.state) : undefined);
  if (prevHome === project && typeof window !== "undefined") {
    goBack();
    return;
  }
  openProject(project);
}

export function goBack(): void {
  captureCurrentScroll();
  if (typeof window !== "undefined") window.history.back();
}

export function goForward(): void {
  captureCurrentScroll();
  if (typeof window !== "undefined") window.history.forward();
}

export function useRoute(): Route {
  return useSyncExternalStore(subscribeRoute, getRoute, getRoute);
}

export function useJumpSeq(): number {
  return useSyncExternalStore(subscribeJump, getJumpSeq, getJumpSeq);
}

export function useEntryKey(): string {
  return useSyncExternalStore(subscribeEntry, getEntryKey, getEntryKey);
}

/** Pieces of work open in `postId` for the current history entry (`undefined` until set). */
export function useOpenWorks(
  postId: Id | null,
): readonly [ReadonlySet<Id> | undefined, (next: OpenWorksUpdater) => void] {
  const open = useSyncExternalStore(
    useCallback((cb) => (postId === null ? () => {} : subscribeOpenWorks(postId, cb)), [postId]),
    () => getOpenWorks(postId),
    () => undefined,
  );
  const set = useCallback(
    (next: OpenWorksUpdater) => {
      if (postId !== null) setOpenWorks(postId, next);
    },
    [postId],
  );
  return [open, set] as const;
}

/** Resets in-memory route state for unit tests. */
export function _resetRouteForTests(route: Route = { page: "empty" }): void {
  seenEntries.clear();
  prevHomeByEntry.clear();
  scrollByEntry.clear();
  openWorksByEntry.clear();
  current = route;
  currentEntryKey = allocKey();
  seenEntries.add(currentEntryKey);
  navKind = "init";
  jumpCounter = route.page === "post" && route.comment !== null ? 1 : 0;
  activeJumpSeq = jumpCounter;
  if (typeof window !== "undefined") {
    try {
      window.history.replaceState(makeState(currentEntryKey), "", historyUrl(route));
    } catch {
      // ignore
    }
  }
  emit(routeListeners);
  emit(entryListeners);
  emitAllOpenWorks();
  emit(jumpListeners);
}
