// In-conversation message find (design/js/pages/find.js, design/css/find.css):
// searches the group's whole history via GET /groups/{g}/messages?q=…&sender=…&before=…,
// deduplicates hits newest-first, jumps through the virtual list without stealing focus from
// the search field, highlights matches via CSS.highlights, and restores the pre-search scroll
// position on Escape (or stays on the current match on ×).
import { useSyncExternalStore } from "react";

import { errorText, type Message } from "../../lib/api";
import { chatMessageId } from "../../lib/focus";
import { isSearchableMessage } from "../../lib/model/messages";
import { actions, getState } from "../../lib/store";

const SEARCH_PAGE = 500;
const SETTLE_MS = 150;
/** How many older matches remain before the next server page is prefetched. */
const PREFETCH_AHEAD = 10;
/** Max pages to scan when an older daemon ignores `sender` and returns unfiltered rows. */
const MAX_FALLBACK_PAGES = 5;

/** Distance from the newest end (px) that still counts as pinned to bottom, shared by follow & jump-latest. */
export const AT_END_THRESHOLD_PX = 2;
/** Scroll distance above the newest message before "回到最新" appears (matches header height). */
export const LATEST_REVEAL_PX = 48;
/** Within this distance the newest message is read: the pill goes again, less far up than it comes so that it
 *  does not flicker at one line. */
export const LATEST_HIDE_PX = 24;

export interface ScrollBookmark {
  atEnd: boolean;
  /** Virtual row key and its offset from the scroller's top, when not at the newest end. */
  key?: string;
  top?: number;
}

export interface ChatScrollController {
  bookmark: () => ScrollBookmark;
  restore: (mark: ScrollBookmark) => void;
  scrollToEnd: () => void;
  reveal: (id: number, alive?: () => boolean) => Promise<HTMLElement | null>;
  scroller: () => HTMLElement | null;
}

/** Platform-native in-chat find shortcut: ⌘F only on macOS (leaves Ctrl+F for Emacs cursor movement),
 *  Ctrl+F only on Windows/Linux. */
export function isFindShortcut(
  e: Pick<KeyboardEvent, "ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "key">,
  mac: boolean,
): boolean {
  const primary = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  return primary && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "f";
}

/** Messages by id. */
export interface Known {
  get(id: number): Message | undefined;
}

/** If `m` is a bare option pick that folds into its parent decision row in the chat stream,
 *  returns that decision's id; otherwise null. */
export function foldedAskId(m: Message, known: Known): number | null {
  return m.answer && !m.attachments.length && saysOnlyOption(m, known) ? m.answer.ask : null;
}

/** Whether the words of an answer are the option's own ("B: label", or the label written after its letter
 *  on a phone), which its decision row shows already; a note of the boss's own is not. */
export function saysOnlyOption(m: Message, known: Known): boolean {
  if (!m.answer) return false;
  const { ask, choice } = m.answer;
  const label = known.get(ask)?.ask?.options.find((o) => o.id === choice)?.label;
  return !!label && (m.text === `${choice}: ${label}` || m.text === label);
}

/** Map a message id to the rendered row id (a folded bare-choice answer maps to its parent decision). */
export function resolveDisplayedHitId(id: number, foldedToAsk: ReadonlyMap<number, number>): number {
  return foldedToAsk.get(id) ?? id;
}

/** Whether a chat a little above its end goes along when something comes in below: nothing tells its reader
 *  that they left the end, so they did not. One who moves right now decides for themself. */
export function followsFromNear(gap: number, before: number, shown: boolean, moving: boolean): boolean {
  return !shown && !moving && before <= LATEST_REVEAL_PX && gap > before + 0.5;
}

/** Compute the jump-to-latest pill visibility & unread reset from the distance to the newest end. */
export function nextJumpLatestState(
  gap: number,
  wasShown: boolean,
  awayUnread: number,
  revealDistance = LATEST_REVEAL_PX,
): { show: boolean; resetUnread: boolean } {
  if (gap <= LATEST_HIDE_PX) return { show: false, resetUnread: true };
  if (gap > revealDistance || awayUnread > 0) return { show: true, resetUnread: false };
  return { show: wasShown, resetUnread: false };
}

/** Resolve the current match index after an older page appends to `hits`.
 *  Preserves the user's live position if they stepped while fetching; only applies `stepToIndex`
 *  when the user has not moved since the fetch started. */
export function resolveMoreHitsIndex(
  liveHits: readonly Message[],
  mergedHits: readonly Message[],
  startIndex: number,
  liveIndex: number,
  stepToIndex?: number,
): { index: number; shouldJump: boolean } {
  if (stepToIndex !== undefined && liveIndex === startIndex && stepToIndex < mergedHits.length) {
    return { index: stepToIndex, shouldJump: true };
  }
  const live = liveHits[liveIndex];
  if (!live) return { index: 0, shouldJump: false };
  const liveAsk = live.answer?.ask;
  const found = mergedHits.findIndex((m) => m.id === live.id || (liveAsk !== undefined && m.id === liveAsk));
  return { index: found >= 0 ? found : Math.min(liveIndex, Math.max(0, mergedHits.length - 1)), shouldJump: false };
}

export interface ChatFindState {
  /** Which group find is open for, or null when closed. */
  groupId: number | null;
  query: string;
  /** Exact sender filter: "" for everyone, "boss" for the boss, or a member name. */
  sender: string;
  /** Matching messages, newest first, deduplicated by id. */
  hits: Message[];
  /** Current match index in `hits` (0 = newest). */
  index: number;
  loading: boolean;
  hasMore: boolean;
  loadingMore: boolean;
  /** Bumped whenever the input should be focused and selected again (e.g. Ctrl/⌘F while open). */
  focusSeq: number;
}

const EMPTY_STATE: ChatFindState = {
  groupId: null,
  query: "",
  sender: "",
  hits: [],
  index: 0,
  loading: false,
  hasMore: false,
  loadingMore: false,
  focusSeq: 0,
};

let state: ChatFindState = EMPTY_STATE;
const listeners = new Set<() => void>();
const controllers = new Map<number, ChatScrollController>();

let origin: ScrollBookmark | null = null;
let savedFocus: HTMLElement | null = null;
let oldestFetchedId: number | null = null;
let debounceTimer: ReturnType<typeof setTimeout> | undefined;
let searchSeq = 0;
let jumpSeq = 0;

function emit() {
  listeners.forEach((l) => l());
}

function set(patch: Partial<ChatFindState>) {
  state = { ...state, ...patch };
  emit();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useChatFind(): ChatFindState {
  return useSyncExternalStore(subscribe, () => state);
}

export function getChatFind(): ChatFindState {
  return state;
}

export function registerChatScroll(groupId: number, controller: ChatScrollController) {
  controllers.set(groupId, controller);
  return () => {
    if (controllers.get(groupId) === controller) controllers.delete(groupId);
  };
}

// ------------------------------------------------------------------ highlight helpers

interface HighlightRegistryLike {
  set(name: string, highlight: unknown): void;
  delete(name: string): void;
}
type HighlightCtor = new (...ranges: AbstractRange[]) => unknown;

function highlights(): HighlightRegistryLike | undefined {
  return typeof CSS !== "undefined" ? (CSS as unknown as { highlights?: HighlightRegistryLike }).highlights : undefined;
}

function HighlightClass(): HighlightCtor | undefined {
  return (globalThis as unknown as { Highlight?: HighlightCtor }).Highlight;
}

export function clearFindHighlights() {
  const reg = highlights();
  reg?.delete("chat-hit");
  reg?.delete("chat-active");
}

/** Deduplicate by visible row (collapsing a decision and its folded option answer into one hit),
 *  drop app events and words said while working, apply client-side filter (safety net for older daemons), and sort newest-first. */
export function filterSearchHits(
  messages: Message[],
  term: string,
  sender: string,
  extraKnown: readonly Message[] = [],
): Message[] {
  const lower = term.trim().toLowerCase();
  const known = new Map<number, Message>();
  for (const m of extraKnown) known.set(m.id, m);
  for (const m of messages) known.set(m.id, m);

  const byRow = new Map<number, Message>();
  for (const m of messages) {
    if (!isSearchableMessage(m)) continue;
    if (sender && m.sender !== sender) continue;
    if (lower && !m.text.toLowerCase().includes(lower) && !m.sender.toLowerCase().includes(lower)) continue;
    const rowId = foldedAskId(m, known) ?? m.id;
    const existing = byRow.get(rowId);
    // When both the decision and its folded bare-choice answer match, keep the decision row itself.
    if (!existing || m.id === rowId) byRow.set(rowId, m);
  }
  return [...byRow.values()].sort((a, b) => b.id - a.id);
}

/** Find all case-insensitive text ranges of `lowerTerm` inside a rendered message row,
 *  without mutating Markdown DOM or line breaks (design/js/pages/find.js matches()). */
export function findTextRanges(row: HTMLElement, lowerTerm: string): Range[] {
  if (!lowerTerm) return [];
  const ranges: Range[] = [];
  for (const el of row.querySelectorAll(".by b, .rp-title b, .text, .decision")) {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = (node.nodeValue ?? "").toLowerCase();
      for (let at = text.indexOf(lowerTerm); at >= 0; at = text.indexOf(lowerTerm, at + lowerTerm.length)) {
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + lowerTerm.length);
        ranges.push(range);
      }
    }
  }
  return ranges;
}

/** Synchronize CSS.highlights (`chat-hit`, `chat-active`) for the currently mounted virtual rows. */
export function applyFindHighlights(
  stream: HTMLElement | null,
  groupId: number,
  hitIds: Set<number>,
  currentId: number | null,
  lowerTerm: string,
) {
  const reg = highlights();
  const Ctor = HighlightClass();
  if (!reg || !Ctor || !stream || !lowerTerm || !hitIds.size) {
    clearFindHighlights();
    return;
  }
  const allRanges: Range[] = [];
  const activeRanges: Range[] = [];
  for (const row of stream.querySelectorAll<HTMLElement>(".message[id], .rp-between[id]")) {
    const prefix = `g${groupId}-m`;
    if (!row.id.startsWith(prefix)) continue;
    const id = Number(row.id.slice(prefix.length));
    if (!hitIds.has(id)) continue;
    const ranges = findTextRanges(row, lowerTerm);
    if (!ranges.length) continue;
    allRanges.push(...ranges);
    if (id === currentId) activeRanges.push(...ranges);
  }
  if (allRanges.length) reg.set("chat-hit", new Ctor(...allRanges));
  else reg.delete("chat-hit");
  if (activeRanges.length) reg.set("chat-active", new Ctor(...activeRanges));
  else reg.delete("chat-active");
}

// ------------------------------------------------------------------ navigation & fetching

async function loadAndRevealHit(
  groupId: number,
  hit: Message,
  alive: () => boolean,
): Promise<{ row: HTMLElement; scroller: HTMLElement | null } | null> {
  const loaded = getState().messages[groupId] ?? [];
  const oldestLoaded = loaded[0]?.id ?? Infinity;
  // If a folded answer matched without its parent decision in `hits`, ensure the parent decision is loaded too.
  const loadTarget = hit.answer ? Math.min(hit.id, hit.answer.ask) : hit.id;
  if (loadTarget < oldestLoaded) {
    try {
      await actions.loadThrough(groupId, loadTarget, alive);
    } catch (err) {
      if (alive()) actions.fail(errorText(err));
      return null;
    }
    if (!alive()) return null;
  }

  const ctrl = controllers.get(groupId);
  if (!ctrl) return null;
  let row = await ctrl.reveal(hit.id, alive);
  // If loadThrough just committed new rows to the store, wait a frame for React to commit them.
  if (!row && alive()) {
    await new Promise<void>((r) => {
      requestAnimationFrame(() => r());
    });
    if (!alive()) return null;
    row = await ctrl.reveal(hit.id, alive);
  }
  if (!row || !alive()) return null;
  return { row, scroller: ctrl.scroller() };
}

function revealMatchInRow(row: HTMLElement, scroller: HTMLElement | null, lower: string) {
  // Open a collapsed answered decision if the match lives inside its folded body.
  const details = row.querySelector<HTMLDetailsElement>("details.decision.answered:not([open])");
  if (details) {
    const summary = details.querySelector("summary");
    const inSummary = summary ? (summary.textContent ?? "").toLowerCase().includes(lower) : false;
    if (!inSummary && (details.textContent ?? "").toLowerCase().includes(lower)) details.open = true;
  }
  // Centre the first matched text range when the message is tall.
  const ranges = findTextRanges(row, lower);
  if (!scroller || !ranges.length) return;
  const target = ranges[0].getBoundingClientRect();
  const box = scroller.getBoundingClientRect();
  if (target.height <= 0 || box.height <= 0) return;
  const delta = target.top + target.height / 2 - box.top - box.height / 2;
  if (Math.abs(delta) > 4) {
    scroller.scrollTop = Math.max(
      0,
      Math.min(scroller.scrollHeight - scroller.clientHeight, scroller.scrollTop + delta),
    );
  }
}

async function jumpToHit(groupId: number, hit: Message, term: string) {
  const seq = ++jumpSeq;
  const alive = () => seq === jumpSeq && state.groupId === groupId && getState().active === groupId;
  const revealed = await loadAndRevealHit(groupId, hit, alive);
  const lower = term.trim().toLowerCase();
  if (revealed && lower) revealMatchInRow(revealed.row, revealed.scroller, lower);
}

async function fetchInitial(groupId: number, term: string, sender: string, seq: number) {
  const api = getState().api;
  if (!api) {
    if (seq === searchSeq) set({ loading: false });
    return;
  }
  try {
    let before: number | undefined;
    let combined: Message[] = [];
    let hasMore = false;
    for (let page = 0; page < MAX_FALLBACK_PAGES; page++) {
      const raw = await api.messages(groupId, {
        q: term || undefined,
        sender: sender || undefined,
        before,
        limit: SEARCH_PAGE,
      });
      if (seq !== searchSeq || state.groupId !== groupId) return;
      oldestFetchedId = raw.length ? raw[0].id : null;
      hasMore = raw.length >= SEARCH_PAGE;
      combined = filterSearchHits([...combined, ...raw], term, sender, getState().messages[groupId]);
      if (combined.length > 0 || !hasMore || oldestFetchedId === null) break;
      before = oldestFetchedId;
    }
    if (seq !== searchSeq || state.groupId !== groupId) return;
    set({ hits: combined, index: 0, loading: false, hasMore, loadingMore: false });
    if (combined.length > 0) void jumpToHit(groupId, combined[0], term);
  } catch (err) {
    if (seq !== searchSeq || state.groupId !== groupId) return;
    set({ loading: false, hasMore: false, loadingMore: false });
    actions.fail(errorText(err));
  }
}

async function loadMoreHits(groupId: number, stepToIndex?: number) {
  if (!state.hasMore || state.loadingMore || oldestFetchedId === null || state.groupId !== groupId) return;
  const api = getState().api;
  if (!api) return;
  const seq = searchSeq;
  const term = state.query.trim();
  const sender = state.sender;
  const startIndex = state.index;
  set({ loadingMore: true });
  try {
    const raw = await api.messages(groupId, {
      q: term || undefined,
      sender: sender || undefined,
      before: oldestFetchedId,
      limit: SEARCH_PAGE,
    });
    if (seq !== searchSeq || state.groupId !== groupId) return;
    // eslint-disable-next-line require-atomic-updates -- guarded by state.loadingMore and seq === searchSeq
    oldestFetchedId = raw.length ? raw[0].id : null;
    const hasMore = raw.length >= SEARCH_PAGE;
    const merged = filterSearchHits([...state.hits, ...raw], term, sender, getState().messages[groupId]);
    const { index: nextIndex, shouldJump } = resolveMoreHitsIndex(
      state.hits,
      merged,
      startIndex,
      state.index,
      stepToIndex,
    );
    set({ hits: merged, index: nextIndex, hasMore, loadingMore: false });
    if (shouldJump && merged[nextIndex]) void jumpToHit(groupId, merged[nextIndex], term);
  } catch (err) {
    if (seq !== searchSeq || state.groupId !== groupId) return;
    set({ loadingMore: false });
    actions.fail(errorText(err));
  }
}

function scheduleSearch(immediate: boolean) {
  clearTimeout(debounceTimer);
  const seq = ++searchSeq;
  jumpSeq++;
  const groupId = state.groupId;
  if (groupId === null) return;
  const term = state.query.trim();
  const sender = state.sender;
  clearFindHighlights();
  oldestFetchedId = null;
  if (!term && !sender) {
    set({ hits: [], index: 0, loading: false, hasMore: false, loadingMore: false });
    return;
  }
  set({ hits: [], index: 0, loading: true, hasMore: false, loadingMore: false });
  if (immediate) {
    void fetchInitial(groupId, term, sender, seq);
  } else {
    debounceTimer = setTimeout(() => void fetchInitial(groupId, term, sender, seq), SETTLE_MS);
  }
}

// ------------------------------------------------------------------ public actions

export const chatFind = {
  open(groupId: number, returnFocus?: HTMLElement | null) {
    if (state.groupId === groupId) {
      set({ focusSeq: state.focusSeq + 1 });
      return;
    }
    clearTimeout(debounceTimer);
    searchSeq++;
    jumpSeq++;
    clearFindHighlights();
    origin = controllers.get(groupId)?.bookmark() ?? null;
    savedFocus = returnFocus ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    oldestFetchedId = null;
    state = { ...EMPTY_STATE, groupId, focusSeq: state.focusSeq + 1 };
    emit();
  },

  close(restore: boolean, refocus = true) {
    if (state.groupId === null) return;
    clearTimeout(debounceTimer);
    searchSeq++;
    jumpSeq++;
    clearFindHighlights();
    const groupId = state.groupId;
    const mark = origin;
    const focusTarget = savedFocus;
    origin = null;
    savedFocus = null;
    oldestFetchedId = null;
    state = { ...EMPTY_STATE, focusSeq: state.focusSeq };
    emit();
    if (restore && mark) {
      controllers.get(groupId)?.restore(mark);
    }
    if (refocus) {
      requestAnimationFrame(() => {
        if (focusTarget?.isConnected) focusTarget.focus({ preventScroll: true });
        else document.querySelector<HTMLElement>(".chat-pane .find-trigger")?.focus({ preventScroll: true });
      });
    }
  },

  setQuery(query: string, composing = false) {
    if (state.groupId === null) return;
    set({ query });
    if (!composing) scheduleSearch(false);
  },

  setSender(sender: string) {
    if (state.groupId === null) return;
    set({ sender });
    scheduleSearch(true);
  },

  step(delta: 1 | -1) {
    const groupId = state.groupId;
    if (groupId === null || !state.hits.length) return;
    const next = state.index + delta;
    if (next < 0) return;
    if (next < state.hits.length) {
      set({ index: next });
      void jumpToHit(groupId, state.hits[next], state.query.trim());
      if (delta > 0 && state.hasMore && !state.loadingMore && next >= state.hits.length - PREFETCH_AHEAD) {
        void loadMoreHits(groupId);
      }
    } else if (delta > 0 && state.hasMore && !state.loadingMore) {
      void loadMoreHits(groupId, next);
    }
  },
};

export { chatMessageId };
