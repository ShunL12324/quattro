import type { Virtualizer } from "@tanstack/react-virtual";
import { flushSync } from "react-dom";

import type { Message } from "../../lib/api";
import { centreMessage, chatMessageId } from "../../lib/focus";
import { alertsBoss, callsBoss } from "../../lib/model/messages";
import { AT_END_THRESHOLD_PX, followsFromNear, type Known, nextJumpLatestState, type ScrollBookmark } from "./chatFind";
import { messageOf, stepBack } from "./part";
import { type Row, rowHas } from "./rows";

/** Rows drawn beyond each edge of the view. */
export const OVERSCAN = 10;
/** An older page is asked for when the first row drawn is this close to the oldest one loaded. */
export const PAGE_AHEAD = 12;
export const PAGE = 50;
// The scroller extends under the two floating surfaces (--under-head and --under-dock).
// Reserve the same space in the list so its end and its reading position do not change.
export const UNDER_HEAD = 40;
export const UNDER_DOCK = 80;
export const PAD_END = UNDER_DOCK + 16;
/** How long after the last scroller resize to keep re-pinning while wrapped rows finish measuring. */
const RESIZE_SETTLE_MS = 160;
/** Grace window after user scroll input where resize adjustment holds off so smooth scrolls stay intact (#374). */
const USER_SCROLL_GRACE_MS = 200;
/** Grace window after a programmatic reveal so a concurrent resize never fights its scroll or retry (#560). */
const REVEAL_GRACE_MS = 1000;
/** Keys that scroll the history list directly. */
const SCROLL_KEYS = new Set(["PageUp", "PageDown", "Home", "End", "ArrowUp", "ArrowDown", " "]);

/** Measured row heights by group and row, kept when a conversation leaves the cached views: it opens
 *  again with its rows' real heights. Cleared when the UI or chat font size changes (#603). */
export const heights = new Map<string, number>();
let heightsFontKey = "";

export function syncHeightsFontKey(fontKey: string) {
  if (heightsFontKey !== fontKey) {
    heights.clear();
    heightsFontKey = fontKey;
  }
}

/** The size of the conversation last shown. One prepared out of sight has no size of its own yet: with
 *  this it draws the rows it will show, and opening it only has to show them. */
let lastRect = { width: 0, height: 0 };

export function getLastRect() {
  return lastRect;
}

export function setLastRect(rect: { width: number; height: number }) {
  lastRect = rect;
}

export interface AnchorState {
  key: string;
  top: number;
}

export type ResizeState = { mode: "end" } | { mode: "row"; key: string; top: number };

export interface CommittedScrollState {
  atEnd: boolean;
  anchor: AnchorState | null;
}

export interface JumpSetters {
  setShowLatest: (v: boolean) => void;
  setAwayUnread: (v: number) => void;
  setAwayMention: (v: boolean) => void;
}

function findRowElement(stream: Element | null, key: string): HTMLElement | null {
  if (!stream) return null;
  for (let child = stream.firstElementChild; child; child = child.nextElementSibling) {
    const rowEl = child as HTMLElement;
    if (rowEl.dataset.key === key) return rowEl;
  }
  return null;
}

function alignRowElement(el: HTMLElement, stream: Element | null, key: string, top: number): boolean {
  const rowEl = findRowElement(stream, key);
  if (!rowEl) return false;
  const drift = rowEl.getBoundingClientRect().top - el.getBoundingClientRect().top - top;
  if (Math.abs(drift) > 0.5) el.scrollTop = Math.max(0, el.scrollTop + drift);
  return true;
}

function syncResizePosition(
  el: HTMLElement,
  virtualizer: Virtualizer<HTMLDivElement, Element>,
  state: ResizeState,
  rows: Row[],
  exact = false,
) {
  if (state.mode === "end") {
    if (el.style.overflowAnchor !== "none") el.style.overflowAnchor = "none";
    const vGap = virtualizer.getTotalSize() - (virtualizer.scrollRect?.height ?? 0) - (virtualizer.scrollOffset ?? 0);
    if (vGap > 1 || (exact && el.scrollHeight - el.clientHeight - el.scrollTop > 0.5)) virtualizer.scrollToEnd();
    return;
  }
  if (alignRowElement(el, el.firstElementChild, state.key, state.top)) return;
  const idx = rows.findIndex((r) => r.key === state.key);
  if (idx >= 0) {
    const info = virtualizer.getOffsetForIndex(idx, "start");
    if (info) el.scrollTop = Math.max(0, info[0] - state.top);
  }
}

function countAwayUnread(shown: Message[], prev: number) {
  let added = 0;
  let mentioned = false;
  for (let i = shown.length - 1; i >= 0 && shown[i].id > prev; i--) {
    const m = shown[i];
    if (!alertsBoss(m)) continue;
    added += 1;
    if (callsBoss(m)) mentioned = true;
  }
  return { added, mentioned };
}

interface RevealOptions {
  virtualizer: Virtualizer<HTMLDivElement, Element>;
  rows: Row[];
  id: number;
  groupId: number;
  byId?: Known;
  alive?: () => boolean;
}

/** Scrolls message `id`'s row into view and resolves with its element (null if not loaded or cancelled). */
function revealMessage({
  virtualizer,
  rows,
  id,
  groupId,
  byId,
  alive = () => true,
}: RevealOptions): Promise<HTMLElement | null> {
  let targetId = id;
  let index = rows.findIndex((r) => rowHas(r, targetId));
  // Bare choice answers are folded into their parent decision row.
  if (index < 0) {
    const askId = byId?.get(id)?.answer?.ask;
    if (askId) {
      targetId = askId;
      index = rows.findIndex((r) => rowHas(r, targetId));
    }
  }
  if (index < 0) return Promise.resolve(null);
  const found = () => {
    const at = chatMessageId(groupId, targetId);
    const row = rows[index];
    // said between members: the stretch is built once it is open
    if (row.kind === "talk" && !document.getElementById(at))
      document
        .getElementById(`${chatMessageId(groupId, row.items[0].id)}-talk`)
        ?.querySelector<HTMLElement>('[aria-expanded="false"]')
        ?.click();
    const el = document.getElementById(at);
    // an event folded into a run: open the run so it shows
    const run = el?.closest("details");
    if (run && !run.open) run.open = true;
    return el;
  };
  // The list scrolls to the row by its sizes as they were when it started; the rows drawn on the way
  // may measure differently from their estimates, so the drawn row is centred by its place in the
  // page once it is there (the rows in view then hold still, by the browser's scroll anchoring). A
  // scroll that ends before the row is drawn is retried unless it was superseded (`!alive()`).
  return new Promise((resolve) => {
    const attempt = (left: number) => {
      if (!alive()) return resolve(null);
      virtualizer.scrollToIndex(index, {
        align: "center",
        onSettled: () => {
          if (!alive()) return resolve(null);
          const el = found();
          if (!el && left > 0) return attempt(left - 1);
          if (el) centreMessage(el);
          resolve(el);
        },
      });
    };
    attempt(3);
  });
}

/** Mutable scroll, anchor, resize, and reveal controller for a single mounted ChatView. */
export class ChatScrollController {
  latest: Row[] = [];
  byId: Known = { get: () => undefined };
  taken: Message[] = [];
  part: Message[] = [];
  getScroller: () => HTMLDivElement | null = () => null;
  getStream: () => HTMLDivElement | null = () => null;
  atEnd = true;
  // the end's offset when the list was last there: only a move above it leaves the end. A list that
  // grew before its own scroll landed is still followed.
  lastEnd = 0;
  // the lowest end the page has had since the last scroll event: a list that lets go of rows takes the view
  // down with it, and the offset last heard of is too far until the event tells
  lowestEnd = Infinity;
  revealing = 0;
  // the reading row and its offset from the scroller's top, kept from virtualizer state (no DOM reads)
  // so a width change can restore the reader's place if Chromium drops scroll anchoring on resize
  anchor: AnchorState | null = null;
  // settled (atEnd, anchor) from the previous completed rendering frame: promoted in a macrotask
  // after ResizeObserver runs, so a scroll event + flushSync commit fired earlier in the same frame
  // as a width change cannot overwrite the pre-resize state before ResizeObserver sees it
  committed: CommittedScrollState = { atEnd: true, anchor: null };
  commitTimer = 0;
  resizing: ResizeState | null = null;
  lastSize: { width: number; height: number } | null = null;
  holdUntil = -Infinity;
  revealGen = 0;
  cancelResize: (() => void) | null = null;
  scheduleResizeSync: (() => void) | null = null;
  lastGap = 0;
  showLatest = false;
  awayUnread = 0;
  awayMention = false;
  reading: { end: boolean; offset: number } | null = null;
  hasMore = true;
  loadingOlder = false;
  lastNewestId: number | null = null;
  syncFindHighlights: () => void = () => {};

  /** Whether the list is at its end now; if so, that place is the one a reader leaves from. */
  private reachedEnd(virtualizer: Virtualizer<HTMLDivElement, Element>, offset: number): boolean {
    const end = virtualizer.getTotalSize() - (virtualizer.scrollRect?.height ?? 0);
    if (end - offset > AT_END_THRESHOLD_PX) return false;
    this.lastEnd = end;
    return true;
  }

  /** Whether the chat is at its end or follows it; one that follows is scrolled there. */
  keepEnd(virtualizer: Virtualizer<HTMLDivElement, Element>): boolean {
    const offset = Math.min(virtualizer.scrollOffset ?? 0, this.lowestEnd);
    if (this.reachedEnd(virtualizer, offset)) return true;
    if (!this.atEnd || this.revealing || offset < this.lastEnd - AT_END_THRESHOLD_PX) return false;
    virtualizer.scrollToEnd();
    return true;
  }

  scheduleCommit() {
    if (this.commitTimer) return;
    this.commitTimer = window.setTimeout(() => {
      this.commitTimer = 0;
      if (this.resizing) return;
      this.committed = { atEnd: this.atEnd, anchor: this.anchor };
    }, 0);
  }

  recordAnchor(virtualizer: Virtualizer<HTMLDivElement, Element>) {
    const offset = virtualizer.scrollOffset ?? 0;
    const list = virtualizer.getVirtualItems();
    const hit = list.find((it) => it.end - offset > UNDER_HEAD) ?? list.find((it) => it.end - offset > 0);
    if (hit) {
      this.anchor = { key: String(hit.key), top: hit.start - offset };
      this.scheduleCommit();
    }
  }

  syncLatest(virtualizer: Virtualizer<HTMLDivElement, Element>, setters: JumpSetters, known?: number) {
    if (this.resizing?.mode === "end") return;
    const offset = virtualizer.scrollOffset ?? 0;
    // one that follows its end is on its way there, however far the offset last heard of is
    const gap = this.atEnd
      ? 0
      : Math.max(0, known ?? virtualizer.getTotalSize() - offset - (virtualizer.scrollRect?.height ?? 0));
    this.lastGap = gap;
    const next = nextJumpLatestState(gap, this.showLatest, this.awayUnread);
    if (next.show !== this.showLatest) {
      this.showLatest = next.show;
      setters.setShowLatest(next.show);
    }
    if (next.resetUnread && (this.awayUnread > 0 || this.awayMention)) {
      this.awayUnread = 0;
      this.awayMention = false;
      setters.setAwayUnread(0);
      setters.setAwayMention(false);
    }
  }

  // The rows changed under a reader who is not at the end, and no scroll event tells: the end may have come
  // to them (a turn folded), or gone from under one who was as good as there. The distance is taken from the
  // reading row, as the offset last heard of is wrong once rows above it changed.
  rowsChanged(virtualizer: Virtualizer<HTMLDivElement, Element>, scroller: HTMLElement | null, setters: JumpSetters) {
    const height = virtualizer.scrollRect?.height;
    const row = this.anchor && virtualizer.getVirtualItems().find((it) => it.key === this.anchor?.key);
    if (!height || !row || !this.anchor || this.revealing) return;
    const offset = row.start - this.anchor.top;
    const gap = virtualizer.getTotalSize() - offset - height;
    const moving = virtualizer.isScrolling || performance.now() < this.holdUntil;
    if (gap <= AT_END_THRESHOLD_PX || followsFromNear(gap, this.lastGap, this.showLatest, moving)) {
      this.atEnd = true;
      this.lastEnd = Math.min(offset, virtualizer.scrollOffset ?? 0);
      if (scroller) scroller.style.overflowAnchor = "none";
      this.scheduleCommit();
      this.keepEnd(virtualizer);
    }
    this.syncLatest(virtualizer, setters, gap);
  }

  scrollToEnd(virtualizer: Virtualizer<HTMLDivElement, Element>, scroller: HTMLElement | null, setters: JumpSetters) {
    this.revealGen += 1;
    virtualizer.cancelScroll();
    this.cancelResize?.();
    this.atEnd = true;
    this.lastEnd = virtualizer.scrollOffset ?? 0;
    this.committed = { atEnd: true, anchor: null };
    if (scroller) scroller.style.overflowAnchor = "none";
    this.showLatest = false;
    this.awayUnread = 0;
    this.awayMention = false;
    setters.setShowLatest(false);
    setters.setAwayUnread(0);
    setters.setAwayMention(false);
    virtualizer.scrollToEnd();
    requestAnimationFrame(() => {
      if (this.atEnd) virtualizer.scrollToEnd();
    });
  }

  bookmark(el: HTMLElement | null, stream: HTMLElement | null): ScrollBookmark {
    if (!el) return { atEnd: this.atEnd };
    const gap = el.scrollHeight - el.clientHeight - el.scrollTop;
    if (this.atEnd || gap <= AT_END_THRESHOLD_PX) return { atEnd: true };
    const top = el.getBoundingClientRect().top;
    if (stream) {
      for (let child = stream.firstElementChild; child; child = child.nextElementSibling) {
        const rowEl = child as HTMLElement;
        if (!rowEl.dataset.key) continue;
        const rect = rowEl.getBoundingClientRect();
        if (rect.bottom > top + UNDER_HEAD) return { atEnd: false, key: rowEl.dataset.key, top: rect.top - top };
      }
    }
    if (this.anchor) return { atEnd: false, key: this.anchor.key, top: this.anchor.top };
    return { atEnd: true };
  }

  restore(
    mark: ScrollBookmark,
    virtualizer: Virtualizer<HTMLDivElement, Element>,
    el: HTMLElement | null,
    stream: HTMLElement | null,
    setters: JumpSetters,
  ) {
    if (mark.atEnd || !mark.key) {
      this.scrollToEnd(virtualizer, el, setters);
      return;
    }
    this.revealGen += 1;
    virtualizer.cancelScroll();
    this.cancelResize?.();
    this.holdUntil = Math.max(this.holdUntil, performance.now() + REVEAL_GRACE_MS);
    if (!el) return;
    const align = () => {
      if (!mark.key || !alignRowElement(el, stream, mark.key, mark.top ?? 0)) return false;
      this.syncLatest(virtualizer, setters);
      return true;
    };
    if (align()) return;
    const idx = this.latest.findIndex((r) => r.key === mark.key);
    if (idx < 0) return;
    const gen = this.revealGen;
    this.revealing += 1;
    virtualizer.scrollToIndex(idx, {
      align: "start",
      onSettled: () => {
        if (this.revealGen === gen) align();
        this.revealing = Math.max(0, this.revealing - 1);
        this.holdUntil = Math.max(this.holdUntil, performance.now() + USER_SCROLL_GRACE_MS);
      },
    });
  }

  /** Restores reading position on Activity mount and saves it on unmount. */
  mountActivity(virtualizer: Virtualizer<HTMLDivElement, Element>): () => void {
    const el = this.getScroller();
    if (el) el.style.overflowAnchor = this.atEnd ? "none" : "auto";
    if (this.reading) {
      this.atEnd = this.reading.end;
      if (this.reading.end) virtualizer.scrollToEnd();
      else virtualizer.scrollToOffset(this.reading.offset);
    }
    return () => {
      // from the list's own state: the element may already be hidden (no size, no offset)
      const offset = virtualizer.scrollOffset ?? 0;
      const end = this.atEnd || virtualizer.getTotalSize() - offset - (virtualizer.scrollRect?.height ?? 0) <= 2;
      this.reading = { end, offset };
    };
  }

  /** The boss opens or closes something in a row: its top stays where it is, also at the end of the chat, which
   *  would otherwise move the row's own line away from under the pointer. `change` draws at once. */
  holdRow(opts: {
    inside: HTMLElement;
    change: () => void;
    virtualizer: Virtualizer<HTMLDivElement, Element>;
    setters: JumpSetters;
  }) {
    const { inside, change, virtualizer, setters } = opts;
    const el = this.getScroller();
    const stream = this.getStream();
    const row = inside.closest<HTMLElement>(".vrow");
    if (!el || !row) return change();
    const mark = {
      atEnd: false,
      key: row.dataset.key,
      top: row.getBoundingClientRect().top - el.getBoundingClientRect().top,
    };
    this.atEnd = false;
    el.style.overflowAnchor = "auto";
    this.holdUntil = performance.now() + REVEAL_GRACE_MS;
    change();
    // (measured now: the list keeps its end once more, and is put back before anything is painted)
    virtualizer.measureElement(row);
    this.restore(mark, virtualizer, el, stream, setters);
    requestAnimationFrame(() => this.restore(mark, virtualizer, el, stream, setters));
  }

  // A message asked for from elsewhere (a quote, the pin, the palette, in-chat find): its row is
  // brought into the drawn range; a folded event opens its run.
  revealRow(opts: {
    id: number;
    groupId: number;
    setFrom: (next: number) => void;
    virtualizer: Virtualizer<HTMLDivElement, Element>;
    setters: JumpSetters;
    alive?: () => boolean;
  }) {
    const { id, groupId, setFrom, virtualizer, setters, alive } = opts;
    const gen = ++this.revealGen;
    const isAlive = () => this.revealGen === gen && (alive ? alive() : true);
    this.cancelResize?.();
    this.holdUntil = Math.max(this.holdUntil, performance.now() + REVEAL_GRACE_MS);
    this.revealing += 1;
    // a row further back than the part: the part reaches there first (an answer shows on its decision)
    const held = this.taken;
    const target = Math.min(id, messageOf(held, id)?.answer?.ask ?? id);
    // eslint-disable-next-line @eslint-react/dom-no-flush-sync -- expands the message slice synchronously so revealMessage() can measure and scroll to the target row
    if (this.part !== held && target < this.part[0].id) flushSync(() => setFrom(stepBack(held, target)));
    return revealMessage({
      virtualizer,
      rows: this.latest,
      id,
      groupId,
      byId: this.byId,
      alive: isAlive,
    }).finally(() => {
      this.revealing = Math.max(0, this.revealing - 1);
      this.holdUntil = Math.max(this.holdUntil, performance.now() + USER_SCROLL_GRACE_MS);
      this.syncLatest(virtualizer, setters);
    });
  }

  afterCommit(virtualizer: Virtualizer<HTMLDivElement, Element>, scroller: HTMLElement | null, setters: JumpSetters) {
    if (this.resizing) this.scheduleResizeSync?.();
    else if (!this.atEnd) {
      this.rowsChanged(virtualizer, scroller, setters);
      if (!this.atEnd) this.recordAnchor(virtualizer);
    } else {
      this.keepEnd(virtualizer);
      // A list that got shorter (rows let go of, or drawn smaller than estimated) takes the view down with
      // it. That is not the reader leaving, also when it grows again before the scroll event tells.
      if (scroller) this.lowestEnd = Math.min(this.lowestEnd, scroller.scrollHeight - scroller.clientHeight);
      this.lastEnd = Math.min(this.lastEnd, this.lowestEnd);
    }
  }

  onAwayMessages(shown: Message[], taken: Message[], setters: JumpSetters) {
    const newest = taken[taken.length - 1]?.id ?? 0;
    if (this.lastNewestId === null) {
      this.lastNewestId = newest;
      return;
    }
    if (newest <= this.lastNewestId) return;
    const prev = this.lastNewestId;
    this.lastNewestId = newest;
    if (this.atEnd) return;
    const { added, mentioned } = countAwayUnread(shown, prev);
    if (added > 0) {
      this.awayUnread += added;
      setters.setAwayUnread(this.awayUnread);
      if (mentioned && !this.awayMention) {
        this.awayMention = true;
        setters.setAwayMention(true);
      }
      if (!this.showLatest) {
        this.showLatest = true;
        setters.setShowLatest(true);
      }
    }
  }

  private beginResize(el: HTMLElement, virtualizer: Virtualizer<HTMLDivElement, Element>, widthChanged: boolean) {
    const base = this.committed;
    if (base.atEnd) {
      this.atEnd = true;
      if (el.style.overflowAnchor !== "none") el.style.overflowAnchor = "none";
      return { mode: "end" as const };
    }
    if (!widthChanged) return null;
    if (base.anchor) {
      this.anchor = base.anchor;
      return { mode: "row" as const, key: base.anchor.key, top: base.anchor.top };
    }
    this.recordAnchor(virtualizer);
    return this.anchor ? { mode: "row" as const, key: this.anchor.key, top: this.anchor.top } : null;
  }

  attachObservers(el: HTMLElement, virtualizer: Virtualizer<HTMLDivElement, Element>, setters: JumpSetters) {
    let raf = 0;
    let settle = 0;
    const clearTimers = () => {
      if (raf) {
        cancelAnimationFrame(raf);
        raf = 0;
      }
      if (settle) {
        window.clearTimeout(settle);
        settle = 0;
      }
      if (this.commitTimer) {
        window.clearTimeout(this.commitTimer);
        this.commitTimer = 0;
      }
    };
    const cancel = () => {
      this.resizing = null;
      clearTimers();
    };
    const sync = (exact = false) => {
      raf = 0;
      if (!this.resizing) return;
      if (this.resizing.mode === "end") this.atEnd = true;
      syncResizePosition(el, virtualizer, this.resizing, this.latest, exact);
    };
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(() => sync(false));
    };
    const onUserInput = () => {
      this.revealGen += 1;
      this.holdUntil = Math.max(this.holdUntil, performance.now() + USER_SCROLL_GRACE_MS);
      if (this.resizing) cancel();
    };
    // Clicking an action inside a message (like Reply) is not a user scroll; letting it trip holdUntil
    // would stop the scroller from staying pinned while the reply bar opens and shrinks .history.
    const onPointerDown = (e: PointerEvent) => {
      if ((e.target as HTMLElement | null)?.closest("button, summary, a, input, textarea, label")) return;
      onUserInput();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.ctrlKey && !e.metaKey && !e.altKey && SCROLL_KEYS.has(e.key)) onUserInput();
    };
    // after the list's own scroll handler (added before this one): its offset is current, and reading
    // it lays nothing out (#498)
    const follow = () => {
      this.lowestEnd = Infinity;
      if (this.resizing?.mode === "end") {
        // the resize keeps the end itself, but where that is must be known after it: with the place from
        // before, the reader's first step up counts as following and is taken back
        this.reachedEnd(virtualizer, virtualizer.scrollOffset ?? 0);
        return;
      }
      const end = this.keepEnd(virtualizer);
      if (end !== this.atEnd) {
        this.atEnd = end;
        this.scheduleCommit();
      }
      const anchorMode = end ? "none" : "auto";
      if (el.style.overflowAnchor !== anchorMode) el.style.overflowAnchor = anchorMode;
      if (!end && !this.resizing) this.recordAnchor(virtualizer);
      this.syncLatest(virtualizer, setters);
    };
    // before the list's own scroll handler, which draws the rows coming into view at once: a reader who leaves
    // the end is held by the anchoring from the first step, also when such a row is not as tall as guessed
    const leaving = () => {
      if (this.atEnd && !this.resizing && el.scrollTop < this.lastEnd - AT_END_THRESHOLD_PX) {
        if (el.style.overflowAnchor !== "auto") el.style.overflowAnchor = "auto";
      }
    };
    const ro = new ResizeObserver((entries) => {
      const box = entries[entries.length - 1]?.contentRect;
      if (!box || box.width === 0 || box.height === 0) return;
      const prev = this.lastSize;
      this.lastSize = { width: box.width, height: box.height };
      if (!prev) return;
      const widthChanged = Math.abs(box.width - prev.width) > 0.01;
      const heightChanged = Math.abs(box.height - prev.height) > 0.01;
      if ((!widthChanged && !heightChanged) || this.revealing > 0 || performance.now() < this.holdUntil) return;
      if (!this.resizing) this.resizing = this.beginResize(el, virtualizer, widthChanged);
      if (!this.resizing) return;
      // defer layout writes to the next frame so ResizeObserver never loops (#7d6008d)
      schedule();
      if (settle) window.clearTimeout(settle);
      settle = window.setTimeout(() => {
        settle = 0;
        const done = this.resizing;
        if (!done) return;
        sync(true);
        this.resizing = null;
        if (done.mode === "end") this.committed = { atEnd: true, anchor: null };
        else {
          this.anchor = { key: done.key, top: done.top };
          this.committed = { atEnd: false, anchor: this.anchor };
        }
        this.syncLatest(virtualizer, setters);
      }, RESIZE_SETTLE_MS);
    });
    ro.observe(el);
    this.cancelResize = cancel;
    this.scheduleResizeSync = schedule;
    el.addEventListener("scroll", leaving, { passive: true, capture: true });
    el.addEventListener("scroll", follow, { passive: true });
    el.addEventListener("wheel", onUserInput, { passive: true });
    el.addEventListener("touchstart", onUserInput, { passive: true });
    el.addEventListener("pointerdown", onPointerDown, { passive: true });
    el.addEventListener("keydown", onKeyDown, { passive: true });
    return () => {
      clearTimers();
      ro.disconnect();
      this.cancelResize = null;
      this.scheduleResizeSync = null;
      el.removeEventListener("scroll", leaving, { capture: true });
      el.removeEventListener("scroll", follow);
      el.removeEventListener("wheel", onUserInput);
      el.removeEventListener("touchstart", onUserInput);
      el.removeEventListener("pointerdown", onPointerDown);
      el.removeEventListener("keydown", onKeyDown);
    };
  }
}
