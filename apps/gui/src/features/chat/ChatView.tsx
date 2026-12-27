// The conversation (design .conversation): the message stream, which keeps to the bottom, and the dock
// with the composer below it. The stream is a virtual list (@tanstack/react-virtual): only the rows
// near the view are in the page, each measured once drawn, however long the conversation. It is
// anchored to its end: it opens at the newest message and follows new ones while the reader is there;
// older pages arriving above and rows growing out of view keep the reader's rows where they are.
import { measureElement, useVirtualizer, type Virtualizer } from "@tanstack/react-virtual";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useTranslation } from "react-i18next";

import { ChatLoading, EmptyGroup, OfflineBanner } from "../../app/Launch";
import { Icon } from "../../design";
import { useForms } from "../../design/helpers";
import { type Card, errorText, type Member, type Message } from "../../lib/api";
import { chatMessageId, focusComposer, registerReveal } from "../../lib/focus";
import { besideName, dayLabel, hhmm } from "../../lib/format";
import { isPaused } from "../../lib/pause";
import { usePrefs } from "../../lib/prefs";
import { actions, EMPTY, useStore, useTeam, workingMembers } from "../../lib/store";
import { projectOf, threadTitle } from "../../lib/threads";
import { PaneState } from "../../ui/PaneState";
import { Asides } from "./Asides";
import {
  applyFindHighlights,
  AT_END_THRESHOLD_PX,
  chatFind,
  clearFindHighlights,
  foldedAskId,
  followsFromNear,
  getChatFind,
  type Known,
  nextJumpLatestState,
  registerChatScroll,
  resolveDisplayedHitId,
  type ScrollBookmark,
  useChatFind,
} from "./chatFind";
import { chatKeys } from "./chatKeys";
import { Composer } from "./Composer";
import { NewThread } from "./Forks";
import { EventGroup, MessageRow, type Receipt } from "./MessageRow";
import { messageOf, PART_AHEAD, PART_MAX_ROWS, PART_ROWS, partFrom, stepBack } from "./part";
import { betweenMembers, buildRows, estimateRow, foldsAway, type Row, rowHas } from "./rows";
import { Talk } from "./Talk";

/** Rows drawn beyond each edge of the view. */
const OVERSCAN = 10;
/** An older page is asked for when the first row drawn is this close to the oldest one loaded. */
const PAGE_AHEAD = 12;
const PAGE = 50;
// The scroller extends under the two floating surfaces (--under-head and --under-dock).
// Reserve the same space in the list so its end and its reading position do not change.
const UNDER_HEAD = 40;
const UNDER_DOCK = 80;
const PAD_END = UNDER_DOCK + 16;
/** How long after the last scroller resize to keep re-pinning while wrapped rows finish measuring. */
const RESIZE_SETTLE_MS = 160;
/** Grace window after user scroll input where resize adjustment holds off so smooth scrolls stay intact (#374). */
const USER_SCROLL_GRACE_MS = 200;
/** Grace window after a programmatic reveal so a concurrent resize never fights its scroll or retry (#560). */
const REVEAL_GRACE_MS = 1000;
/** Keys that scroll the history list directly. */
const SCROLL_KEYS = new Set(["PageUp", "PageDown", "Home", "End", "ArrowUp", "ArrowDown", " "]);
const EMPTY_IDS = new Set<number>();

/** Measured row heights by group and row, kept when a conversation leaves the cached views: it opens
 *  again with its rows' real heights. Cleared when the UI or chat font size changes (#603). */
const heights = new Map<string, number>();
let heightsFontKey = "";
/** The size of the conversation last shown. One prepared out of sight has no size of its own yet: with
 *  this it draws the rows it will show, and opening it only has to show them. */
let lastRect = { width: 0, height: 0 };

/** What the conversation reads of a member: not its status or activity, which change every step it takes. */
type Seat = Pick<
  Member,
  "id" | "group_id" | "name" | "is_lead" | "title" | "figure" | "role" | "created_at" | "cursor"
>;
/** Written once for each list of members: every change of the store asks for it, in every chat kept open. */
const seatsRead = new WeakMap<Member[], string>();
function seatsOf(members: Member[]) {
  let json = seatsRead.get(members);
  if (json === undefined) {
    json = JSON.stringify(
      members.map(({ id, group_id, name, is_lead, title, figure, role, created_at, cursor }): Seat => {
        return { id, group_id, name, is_lead, title, figure, role, created_at, cursor };
      }),
    );
    seatsRead.set(members, json);
  }
  return json;
}

/**
 * Links boss answers to decisions the same way the daemon closes them (`store::open_asks`):
 * an option pick (`m.answer`), an explicit reply (`reply_to`), or a plain boss message that
 * reaches the asker (no `@`, `@all`, or `@asker`) for that asker's latest open question.
 */
// eslint-disable-next-line react-refresh/only-export-components
export function linkDecisionAnswers(
  messages: readonly Message[],
  byId: { get(id: number): Message | undefined },
): { choices: Map<number, string>; replies: Map<number, string> } {
  const choices = new Map<number, string>();
  const replies = new Map<number, string>();
  const openByAsker = new Map<string, number>();
  const closeIfLatest = (askId: number) => {
    const asker = byId.get(askId)?.sender;
    if (asker && openByAsker.get(asker) === askId) {
      openByAsker.delete(asker);
      return;
    }
    for (const [sender, id] of openByAsker) {
      if (id === askId) {
        openByAsker.delete(sender);
        break;
      }
    }
  };
  for (const m of messages) {
    if (m.kind === "ask") {
      openByAsker.set(m.sender, m.id);
      continue;
    }
    if (m.answer) {
      choices.set(m.answer.ask, m.answer.choice);
      closeIfLatest(m.answer.ask);
    } else if (m.sender === "boss" && m.reply_to && byId.get(m.reply_to)?.kind === "ask") {
      if (m.text.trim() && !replies.has(m.reply_to) && !choices.has(m.reply_to)) replies.set(m.reply_to, m.text);
      closeIfLatest(m.reply_to);
    } else if (m.sender === "boss" && !m.reply_to && m.kind !== "system" && openByAsker.size) {
      const mentions = m.mentions ?? [];
      const toAll = mentions.length === 0 || mentions.includes("all");
      for (const [asker, askId] of [...openByAsker]) {
        if (toAll || mentions.includes(asker)) {
          if (m.text.trim() && !replies.has(askId) && !choices.has(askId)) replies.set(askId, m.text);
          openByAsker.delete(asker);
        }
      }
    }
  }
  return { choices, replies };
}

export function ChatView({ groupId }: { groupId: number }) {
  const { t } = useTranslation("chat");
  const { uiSize, chatSize } = usePrefs();
  const fontKey = `${uiSize}:${chatSize}`;
  if (heightsFontKey !== fontKey) {
    heights.clear();
    heightsFontKey = fontKey;
  }
  const taken = useStore((s) => s.messages[groupId] ?? EMPTY) as Message[];
  const sending = useStore((s) => s.sending[groupId] ?? EMPTY) as Message[];
  // the first message of the part this view works with (./part); 0: all that are held
  const [from, setFrom] = useState(0);
  const part = useMemo(() => partFrom(taken, from), [taken, from]);
  const messages = useMemo(() => (sending.length ? [...part, ...sending] : part), [part, sending]);
  const loaded = useStore((s) => !!s.loaded[groupId]);
  const begins = useStore((s) => !!s.groups.find((g) => g.id === groupId)?.draft);
  const closed = useStore((s) => !!s.groups.find((g) => g.id === groupId)?.closed_at);
  // the members as the rows need them (a string, so a member's step does not render the conversation)
  const seatsJson = useStore((s) => seatsOf(s.members[groupId] ?? EMPTY));
  const members = useMemo(() => JSON.parse(seatsJson) as Seat[], [seatsJson]);
  const forms = useForms(members);
  const names = useMemo(() => new Set(Object.keys(forms)), [forms]);
  // what stands beside each name, rebuilt only when that changes (not on every status change)
  const roleKey = JSON.stringify(members.map((m) => [m.name, besideName(m)]));
  const roles = useMemo(() => Object.fromEntries(JSON.parse(roleKey)) as Record<string, string>, [roleKey]);
  const asks = useStore((s) => s.asks[groupId] ?? EMPTY) as Message[];
  const waiting = useMemo(() => new Set(asks.map((m) => m.id)), [asks]);
  // a quoted message or a decision may be further back than the part
  const byId = useMemo(() => ({ get: (id: number) => messageOf(taken, id) }), [taken]);
  // decisions answered with an option (the answer's `choice`) or in words (the boss's reply or plain
  // message reaching the asker, as the daemon closes them), and the last message of each turn (its
  // summary goes under that one). An answer that only says the option ("B: label", as the daemon words
  // a bare pick) shows in place on its decision, not again as a bubble.
  const { choices, replies, lastOfRun, shown, foldedToAsk } = useMemo(() => {
    const { choices, replies } = linkDecisionAnswers(messages, byId);
    const runs = new Map<number, number>();
    const folded = new Set<number>();
    const foldedToAsk = new Map<number, number>();
    for (const m of messages) {
      if (m.answer) {
        const askId = foldedAskId(m, byId);
        if (askId !== null) {
          folded.add(m.id);
          foldedToAsk.set(m.id, askId);
        }
      }
      if (m.run_id && m.sender !== "boss" && m.kind !== "system" && m.kind !== "aside" && !foldsAway(m, names))
        runs.set(m.run_id, m.id);
    }
    const shown = folded.size ? messages.filter((m) => !folded.has(m.id)) : messages;
    return { choices, replies, lastOfRun: new Set(runs.values()), shown, foldedToAsk };
  }, [messages, byId, names]);
  // the boss's latest message: the ones before it keep their receipt line without the readers
  const lastOwn = useMemo(() => {
    for (let i = shown.length - 1; i >= 0; i--)
      if (shown[i].sender === "boss" && shown[i].kind !== "system") return shown[i].id;
    return 0;
  }, [shown]);
  // 已读 under a boss message: who it reached (as the daemon routes it, among the members there when it was
  // sent) and who has picked it up. Asked for the rows drawn only: a chat holds thousands of messages.
  const joined = useMemo(() => members.map((x) => ({ ...x, at: Date.parse(x.created_at) })), [members]);
  const receiptOf = (m: Message): Receipt | undefined => {
    if (m.sender !== "boss" || m.kind !== "chat") return undefined;
    const sent = Date.parse(m.created_at);
    const present = joined.filter((x) => x.at <= sent);
    const ment = m.mentions;
    const replied = m.reply_to ? byId.get(m.reply_to)?.sender : undefined;
    const to = ment.includes("all") ? present : present.filter((x) => ment.includes(x.name) || x.name === replied);
    const reached = to.length ? to : present.filter((x) => x.is_lead);
    const names = (read: boolean) =>
      reached
        .filter((x) => x.cursor >= m.id === read)
        .map((x) => x.name)
        .join(",");
    return { read: names(true), unread: names(false) };
  };
  // Only new arrivals animate. A conversation opened from the rail is visible immediately.
  const [baseline, setBaseline] = useState<number | null>(null);
  if (baseline === null && loaded) setBaseline(taken[taken.length - 1]?.id ?? 0);
  const ready = baseline !== null;
  const rows = useMemo(() => buildRows(shown, names), [shown, names]);
  const latest = useRef(rows);
  latest.current = rows;
  const byIdRef = useRef(byId);
  byIdRef.current = byId;
  const takenRef = useRef(taken);
  takenRef.current = taken;
  const partRef = useRef(part);
  partRef.current = part;

  const find = useChatFind();
  const findHere = find.groupId === groupId;
  const rawCurrentId = findHere ? (find.hits[find.index]?.id ?? null) : null;
  const findCurrentId = rawCurrentId !== null ? resolveDisplayedHitId(rawCurrentId, foldedToAsk) : null;
  const findTerm = findHere ? find.query.trim().toLowerCase() : "";
  const findHitIds = useMemo(
    () =>
      findHere && find.hits.length
        ? new Set(find.hits.map((m) => resolveDisplayedHitId(m.id, foldedToAsk)))
        : EMPTY_IDS,
    [findHere, find.hits, foldedToAsk],
  );

  const scroller = useRef<HTMLDivElement>(null);
  const streamRef = useRef<HTMLDivElement>(null);
  const afterList = useRef<HTMLSpanElement>(null);
  const [keys] = useState(() => chatKeys(scroller, afterList));
  const [showLatest, setShowLatest] = useState(false);
  const [awayUnread, setAwayUnread] = useState(0);
  const [awayMention, setAwayMention] = useState(false);
  const showLatestRef = useRef(false);
  const awayUnreadRef = useRef(0);
  const awayMentionRef = useRef(false);
  // the scroller's width as the list last saw it (reading the element's would lay the page out)
  const width = useRef(lastRect.width || 700);
  // first estimates for unmeasured rows, frozen per row so a width change does not jump the unmounted
  // spacer (.vspace) by thousands of pixels before those rows are ever drawn (#560)
  const estimates = useRef(new Map<string, number>());
  const getItemKey = useCallback((i: number) => rows[i].key, [rows]);
  const estimateSize = useCallback(
    (i: number) => {
      const row = rows[i];
      const key = `${groupId}:${row.key}`;
      const measured = heights.get(key);
      if (measured !== undefined) return measured;
      let est = estimates.current.get(key);
      if (est === undefined) {
        est = estimateRow(row, width.current, chatSize, row.kind === "message" && betweenMembers(row.m, names));
        estimates.current.set(key, est);
      }
      return est;
    },
    [groupId, rows, chatSize, names],
  );
  // Rows drawn in one commit are measured together, after all of their refs: what a ref changes between
  // two measures lays the whole page out again for every row, which was most of the time of opening a
  // group (#card-1069).
  // (this effect stands before the virtualizer's own, which read the sizes)
  const drawn = useRef<HTMLElement[]>([]);
  const measureRow = useRef<((el: HTMLElement | null) => void) | null>(null);
  const rowRef = useCallback((el: HTMLElement | null) => {
    if (el) drawn.current.push(el);
    else measureRow.current?.(null);
  }, []);
  useLayoutEffect(() => {
    for (const el of drawn.current.splice(0)) measureRow.current?.(el);
  });
  // (the rows are not memoized against the virtualizer's functions: MessageRow is memo'd on its data)
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroller.current,
    getItemKey,
    estimateSize,
    measureElement: (el, entry, instance) => {
      // a row's own size, unrounded: rows can be a fraction of a pixel tall, and the library's rounding
      // drifts the list's total from the page by half a pixel a row, so the newest end no longer reads
      // as the end (#594); without an entry (a render) the library returns the size it has
      const h = entry?.borderBoxSize?.[0]?.blockSize ?? measureElement(el, entry, instance);
      const key = `${groupId}:${(el as HTMLElement).dataset.key}`;
      // a row is never empty (its top padding at least): 0 is the conversation hidden by a group
      // switch, which keeps the heights it had
      if (h === 0) return heights.get(key) ?? h;
      heights.set(key, h);
      estimates.current.delete(key);
      return h;
    },
    overscan: OVERSCAN,
    paddingStart: UNDER_HEAD,
    scrollPaddingStart: UNDER_HEAD,
    scrollPaddingEnd: UNDER_DOCK,
    paddingEnd: PAD_END,
    anchorTo: "end",
    followOnAppend: true,
    initialOffset: (v) => v.getTotalSize(),
    initialRect: lastRect,
  });
  measureRow.current = virtualizer.measureElement;
  // Rows that change height above the view (drawn for the first time, a turn's steps arriving, a
  // picture) are held by the browser's scroll anchoring: the rows are in the page's flow, and the
  // anchoring moves a running smooth scroll with them, where a write from here would stop it (#374).
  // At the newest message the list keeps the end in view itself, so the anchoring is off there (both
  // would move the rows).
  virtualizer.shouldAdjustScrollPositionOnItemSizeChange = () => false;
  const rect = virtualizer.scrollRect;
  if (rect?.width) width.current = rect.width;
  useLayoutEffect(() => {
    if (rect?.width) lastRect = rect;
  }, [rect]);
  const atEnd = useRef(true);
  // the end's offset when the list was last there: only a move above it leaves the end. A list that
  // grew before its own scroll landed is still followed.
  const lastEnd = useRef(0);
  // the lowest end the page has had since the last scroll event: a list that lets go of rows takes the view
  // down with it, and the offset last heard of is too far until the event tells
  const lowestEnd = useRef(Infinity);
  const revealing = useRef(0);
  /** Whether the chat is at its end or follows it; one that follows is scrolled there. */
  const keepEnd = useCallback(() => {
    const offset = Math.min(virtualizer.scrollOffset ?? 0, lowestEnd.current);
    const end = virtualizer.getTotalSize() - (virtualizer.scrollRect?.height ?? 0);
    if (end - offset <= AT_END_THRESHOLD_PX) {
      lastEnd.current = end;
      return true;
    }
    if (!atEnd.current || revealing.current || offset < lastEnd.current - AT_END_THRESHOLD_PX) return false;
    virtualizer.scrollToEnd();
    return true;
  }, [virtualizer]);
  // the reading row and its offset from the scroller's top, kept from virtualizer state (no DOM reads)
  // so a width change can restore the reader's place if Chromium drops scroll anchoring on resize
  const anchor = useRef<{ key: string; top: number } | null>(null);
  // settled (atEnd, anchor) from the previous completed rendering frame: promoted in a macrotask
  // after ResizeObserver runs, so a scroll event + flushSync commit fired earlier in the same frame
  // as a width change cannot overwrite the pre-resize state before ResizeObserver sees it
  const committed = useRef<{ atEnd: boolean; anchor: { key: string; top: number } | null }>({
    atEnd: true,
    anchor: null,
  });
  const commitTimer = useRef(0);
  const resizing = useRef<{ mode: "end" } | { mode: "row"; key: string; top: number } | null>(null);
  const lastSize = useRef<{ width: number; height: number } | null>(null);
  const holdUntil = useRef(-Infinity);
  const revealGen = useRef(0);
  const cancelResize = useRef<(() => void) | null>(null);
  const scheduleResizeSync = useRef<(() => void) | null>(null);

  const scheduleCommit = useCallback(() => {
    if (commitTimer.current) return;
    commitTimer.current = window.setTimeout(() => {
      commitTimer.current = 0;
      if (resizing.current) return;
      committed.current = { atEnd: atEnd.current, anchor: anchor.current };
    }, 0);
  }, []);

  const recordAnchor = useCallback(() => {
    const offset = virtualizer.scrollOffset ?? 0;
    const list = virtualizer.getVirtualItems();
    const hit = list.find((it) => it.end - offset > UNDER_HEAD) ?? list.find((it) => it.end - offset > 0);
    if (hit) {
      anchor.current = { key: String(hit.key), top: hit.start - offset };
      scheduleCommit();
    }
  }, [virtualizer, scheduleCommit]);

  // the distance to the end the button was last decided on
  const lastGap = useRef(0);
  const syncLatest = useCallback(
    (known?: number) => {
      if (resizing.current?.mode === "end") return;
      const offset = virtualizer.scrollOffset ?? 0;
      // one that follows its end is on its way there, however far the offset last heard of is
      const gap = atEnd.current
        ? 0
        : Math.max(0, known ?? virtualizer.getTotalSize() - offset - (virtualizer.scrollRect?.height ?? 0));
      lastGap.current = gap;
      const next = nextJumpLatestState(gap, showLatestRef.current, awayUnreadRef.current);
      if (next.show !== showLatestRef.current) {
        showLatestRef.current = next.show;
        setShowLatest(next.show);
      }
      if (next.resetUnread && (awayUnreadRef.current > 0 || awayMentionRef.current)) {
        awayUnreadRef.current = 0;
        awayMentionRef.current = false;
        setAwayUnread(0);
        setAwayMention(false);
      }
    },
    [virtualizer],
  );

  // The rows changed under a reader who is not at the end, and no scroll event tells: the end may have come
  // to them (a turn folded), or gone from under one who was as good as there. The distance is taken from the
  // reading row, as the offset last heard of is wrong once rows above it changed.
  const rowsChanged = useCallback(() => {
    const height = virtualizer.scrollRect?.height;
    const row = anchor.current && virtualizer.getVirtualItems().find((it) => it.key === anchor.current?.key);
    if (!height || !row || !anchor.current || revealing.current) return;
    const offset = row.start - anchor.current.top;
    const gap = virtualizer.getTotalSize() - offset - height;
    const moving = virtualizer.isScrolling || performance.now() < holdUntil.current;
    if (gap <= AT_END_THRESHOLD_PX || followsFromNear(gap, lastGap.current, showLatestRef.current, moving)) {
      atEnd.current = true;
      lastEnd.current = Math.min(offset, virtualizer.scrollOffset ?? 0);
      if (scroller.current) scroller.current.style.overflowAnchor = "none";
      scheduleCommit();
      keepEnd();
    }
    syncLatest(gap);
  }, [virtualizer, keepEnd, scheduleCommit, syncLatest]);

  const scrollToEnd = useCallback(() => {
    revealGen.current += 1;
    virtualizer.cancelScroll();
    cancelResize.current?.();
    const el = scroller.current;
    atEnd.current = true;
    lastEnd.current = virtualizer.scrollOffset ?? 0;
    committed.current = { atEnd: true, anchor: null };
    if (el) el.style.overflowAnchor = "none";
    showLatestRef.current = false;
    awayUnreadRef.current = 0;
    awayMentionRef.current = false;
    setShowLatest(false);
    setAwayUnread(0);
    setAwayMention(false);
    virtualizer.scrollToEnd();
    requestAnimationFrame(() => {
      if (atEnd.current) virtualizer.scrollToEnd();
    });
  }, [virtualizer]);

  const bookmark = useCallback((): ScrollBookmark => {
    const el = scroller.current;
    if (!el) return { atEnd: atEnd.current };
    const gap = el.scrollHeight - el.clientHeight - el.scrollTop;
    if (atEnd.current || gap <= AT_END_THRESHOLD_PX) return { atEnd: true };
    const top = el.getBoundingClientRect().top;
    const stream = streamRef.current;
    if (stream) {
      for (let child = stream.firstElementChild; child; child = child.nextElementSibling) {
        const rowEl = child as HTMLElement;
        if (!rowEl.dataset.key) continue;
        const rect = rowEl.getBoundingClientRect();
        if (rect.bottom > top + UNDER_HEAD) return { atEnd: false, key: rowEl.dataset.key, top: rect.top - top };
      }
    }
    if (anchor.current) return { atEnd: false, key: anchor.current.key, top: anchor.current.top };
    return { atEnd: true };
  }, []);

  const restore = useCallback(
    (mark: ScrollBookmark) => {
      if (mark.atEnd || !mark.key) {
        scrollToEnd();
        return;
      }
      revealGen.current += 1;
      virtualizer.cancelScroll();
      cancelResize.current?.();
      holdUntil.current = Math.max(holdUntil.current, performance.now() + REVEAL_GRACE_MS);
      const el = scroller.current;
      if (!el) return;
      const alignRow = () => {
        const stream = streamRef.current;
        if (!stream) return false;
        for (let child = stream.firstElementChild; child; child = child.nextElementSibling) {
          const rowEl = child as HTMLElement;
          if (rowEl.dataset.key === mark.key) {
            const drift = rowEl.getBoundingClientRect().top - el.getBoundingClientRect().top - (mark.top ?? 0);
            if (Math.abs(drift) > 0.5) el.scrollTop = Math.max(0, el.scrollTop + drift);
            syncLatest();
            return true;
          }
        }
        return false;
      };
      if (alignRow()) return;
      const idx = latest.current.findIndex((r) => r.key === mark.key);
      if (idx < 0) return;
      const gen = revealGen.current;
      revealing.current += 1;
      virtualizer.scrollToIndex(idx, {
        align: "start",
        onSettled: () => {
          if (revealGen.current === gen) alignRow();
          revealing.current = Math.max(0, revealing.current - 1);
          holdUntil.current = Math.max(holdUntil.current, performance.now() + USER_SCROLL_GRACE_MS);
        },
      });
    },
    [scrollToEnd, syncLatest, virtualizer],
  );

  /** The boss opens or closes something in a row: its top stays where it is, also at the end of the chat, which
   *  would otherwise move the row's own line away from under the pointer. `change` draws at once. */
  const holdRow = useCallback(
    (inside: HTMLElement, change: () => void) => {
      const el = scroller.current;
      const row = inside.closest<HTMLElement>(".vrow");
      if (!el || !row) return change();
      const mark = {
        atEnd: false,
        key: row.dataset.key,
        top: row.getBoundingClientRect().top - el.getBoundingClientRect().top,
      };
      atEnd.current = false;
      el.style.overflowAnchor = "auto";
      holdUntil.current = performance.now() + REVEAL_GRACE_MS;
      change();
      // (measured now: the list keeps its end once more, and is put back before anything is painted)
      virtualizer.measureElement(row);
      restore(mark);
      requestAnimationFrame(() => restore(mark));
    },
    [restore, virtualizer],
  );

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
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
      if (commitTimer.current) {
        window.clearTimeout(commitTimer.current);
        commitTimer.current = 0;
      }
    };
    const cancel = () => {
      resizing.current = null;
      clearTimers();
    };
    const sync = () => {
      raf = 0;
      const state = resizing.current;
      if (!state) return;
      if (state.mode === "end") {
        atEnd.current = true;
        el.style.overflowAnchor = "none";
        const gap = el.scrollHeight - el.clientHeight - el.scrollTop;
        if (gap > 0.5 || !virtualizer.isAtEnd(1)) virtualizer.scrollToEnd();
        return;
      }
      const stream = el.firstElementChild;
      let rowEl: HTMLElement | null = null;
      if (stream) {
        for (let child = stream.firstElementChild; child; child = child.nextElementSibling) {
          if ((child as HTMLElement).dataset.key === state.key) {
            rowEl = child as HTMLElement;
            break;
          }
        }
      }
      if (rowEl) {
        const drift = rowEl.getBoundingClientRect().top - el.getBoundingClientRect().top - state.top;
        if (Math.abs(drift) > 0.5) el.scrollTop = Math.max(0, el.scrollTop + drift);
      } else {
        const idx = latest.current.findIndex((r) => r.key === state.key);
        if (idx >= 0) {
          const info = virtualizer.getOffsetForIndex(idx, "start");
          if (info) el.scrollTop = Math.max(0, info[0] - state.top);
        }
      }
    };
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(sync);
    };
    const onUserInput = () => {
      revealGen.current += 1;
      holdUntil.current = Math.max(holdUntil.current, performance.now() + USER_SCROLL_GRACE_MS);
      if (resizing.current) cancel();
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
      lowestEnd.current = Infinity;
      if (resizing.current?.mode === "end") return;
      const end = keepEnd();
      if (end !== atEnd.current) {
        atEnd.current = end;
        scheduleCommit();
      }
      el.style.overflowAnchor = end ? "none" : "auto";
      if (!end && !resizing.current) recordAnchor();
      syncLatest();
    };
    // before the list's own scroll handler, which draws the rows coming into view at once: a reader who leaves
    // the end is held by the anchoring from the first step, also when such a row is not as tall as guessed
    const leaving = () => {
      if (atEnd.current && !resizing.current && el.scrollTop < lastEnd.current - AT_END_THRESHOLD_PX)
        el.style.overflowAnchor = "auto";
    };
    const ro = new ResizeObserver((entries) => {
      const box = entries[entries.length - 1]?.contentRect;
      if (!box || box.width === 0 || box.height === 0) return;
      const prev = lastSize.current;
      lastSize.current = { width: box.width, height: box.height };
      if (!prev) return;
      const widthChanged = Math.abs(box.width - prev.width) > 0.01;
      const heightChanged = Math.abs(box.height - prev.height) > 0.01;
      if (!widthChanged && !heightChanged) return;
      if (revealing.current > 0 || performance.now() < holdUntil.current) return;
      if (!resizing.current) {
        const base = committed.current;
        if (base.atEnd) {
          resizing.current = { mode: "end" };
          atEnd.current = true;
          el.style.overflowAnchor = "none";
        } else if (widthChanged) {
          const saved = base.anchor;
          if (saved) {
            anchor.current = saved;
            resizing.current = { mode: "row", key: saved.key, top: saved.top };
          } else {
            recordAnchor();
            if (anchor.current) resizing.current = { mode: "row", key: anchor.current.key, top: anchor.current.top };
          }
        }
      }
      if (!resizing.current) return;
      // defer layout writes to the next frame so ResizeObserver never loops (#7d6008d)
      schedule();
      if (settle) window.clearTimeout(settle);
      settle = window.setTimeout(() => {
        settle = 0;
        const done = resizing.current;
        if (!done) return;
        sync();
        resizing.current = null;
        if (done.mode === "end") {
          committed.current = { atEnd: true, anchor: null };
        } else {
          anchor.current = { key: done.key, top: done.top };
          committed.current = { atEnd: false, anchor: anchor.current };
        }
        syncLatest();
      }, RESIZE_SETTLE_MS);
    });
    ro.observe(el);
    cancelResize.current = cancel;
    scheduleResizeSync.current = schedule;
    el.addEventListener("scroll", leaving, { passive: true, capture: true });
    el.addEventListener("scroll", follow, { passive: true });
    el.addEventListener("wheel", onUserInput, { passive: true });
    el.addEventListener("touchstart", onUserInput, { passive: true });
    el.addEventListener("pointerdown", onPointerDown, { passive: true });
    el.addEventListener("keydown", onKeyDown, { passive: true });
    return () => {
      clearTimers();
      ro.disconnect();
      cancelResize.current = null;
      scheduleResizeSync.current = null;
      el.removeEventListener("scroll", leaving, { capture: true });
      el.removeEventListener("scroll", follow);
      el.removeEventListener("wheel", onUserInput);
      el.removeEventListener("touchstart", onUserInput);
      el.removeEventListener("pointerdown", onPointerDown);
      el.removeEventListener("keydown", onKeyDown);
    };
  }, [virtualizer, keepEnd, recordAnchor, scheduleCommit, syncLatest]);
  const items = virtualizer.getVirtualItems();
  const renderedKeys = items.map((it) => it.key).join(",");
  // the rows not drawn, as space before and after the drawn ones (the space under the last row is the
  // stream's own padding, part of the list's total as paddingEnd)
  const before = Math.max(0, (items[0]?.start ?? 0) - UNDER_HEAD);
  const after = Math.max(0, virtualizer.getTotalSize() - PAD_END - (items[items.length - 1]?.end ?? 0));

  // Keep the saved reading row current after settled commits, and re-sync after commits that land
  // while a width change is settling. At the end, the end is kept here: the list itself follows only a
  // row added after the last one, not one that comes in above a message still on its way.
  useLayoutEffect(() => {
    if (resizing.current) scheduleResizeSync.current?.();
    else if (!atEnd.current) {
      rowsChanged();
      if (!atEnd.current) recordAnchor();
    } else {
      keepEnd();
      // A list that got shorter (rows let go of, or drawn smaller than estimated) takes the view down with
      // it. That is not the reader leaving, also when it grows again before the scroll event tells.
      const el = scroller.current;
      if (el) lowestEnd.current = Math.min(lowestEnd.current, el.scrollHeight - el.clientHeight);
      lastEnd.current = Math.min(lastEnd.current, lowestEnd.current);
    }
  });

  // What the boss sends is shown: the chat goes to its end, wherever it was.
  const newestSent = sending[sending.length - 1]?.id ?? 0;
  const lastSent = useRef(newestSent);
  useLayoutEffect(() => {
    if (newestSent <= lastSent.current) return;
    lastSent.current = newestSent;
    scrollToEnd();
  }, [newestSent, scrollToEnd]);

  // Live UI or chat font size change: drop stale estimates, re-measure rows, and keep the newest end pinned.
  const prevFont = useRef(fontKey);
  useLayoutEffect(() => {
    if (prevFont.current === fontKey) return;
    prevFont.current = fontKey;
    estimates.current.clear();
    virtualizer.measure();
    // the drawn rows at once: one that keeps its height in another size (a notice, a day) would not be
    // measured again, and its estimate would leave the list's end a few pixels off
    for (const row of streamRef.current?.querySelectorAll<HTMLElement>(":scope > .vrow") ?? []) {
      const h = row.getBoundingClientRect().height;
      if (!h) continue;
      heights.set(`${groupId}:${row.dataset.key}`, h);
      virtualizer.resizeItem(Number(row.dataset.index), h);
    }
    if (!atEnd.current && !committed.current.atEnd) return;
    atEnd.current = true;
    committed.current = { atEnd: true, anchor: null };
    virtualizer.scrollToEnd();
    const frame = requestAnimationFrame(() => {
      if (atEnd.current) virtualizer.scrollToEnd();
    });
    return () => cancelAnimationFrame(frame);
  }, [fontKey, groupId, virtualizer]);

  // Activity disconnects layout effects before hiding this group and reconnects them on return: the
  // reading position (or being at the newest message) is kept across the switch.
  const reading = useRef<{ end: boolean; offset: number } | null>(null);
  useLayoutEffect(() => {
    if (scroller.current) scroller.current.style.overflowAnchor = atEnd.current ? "none" : "auto";
    const saved = reading.current;
    if (saved) {
      atEnd.current = saved.end;
      if (saved.end) virtualizer.scrollToEnd();
      else virtualizer.scrollToOffset(saved.offset);
    }
    return () => {
      // from the list's own state: the element may already be hidden (no size, no offset)
      const offset = virtualizer.scrollOffset ?? 0;
      const end = atEnd.current || virtualizer.getTotalSize() - offset - (virtualizer.scrollRect?.height ?? 0) <= 2;
      reading.current = { end, offset };
    };
  }, [virtualizer]);

  // The part of the chat this view works with. At the newest message, one grown long lets go of its older
  // rows (they stay in the store), but not during a search or a jump, which look for a row further back.
  // Away from it, more comes in once the first rows are near the view: between two moves of the reader if
  // there is time, as the list then writes where it was, and a wheel that has gone on is set back.
  // One or the other, never both: they would undo each other without end.
  const hasMore = useRef(true);
  const top = items[0]?.index ?? 0;
  const scrolling = virtualizer.isScrolling;
  useLayoutEffect(() => {
    if (!ready) return;
    if (atEnd.current) {
      if (rows.length <= PART_MAX_ROWS || revealing.current || findHere) return;
      const first = rows[rows.length - PART_ROWS];
      setFrom(first.kind === "day" || first.kind === "message" ? first.m.id : first.items[0].id);
      hasMore.current = true;
    } else if (part !== taken && top <= (scrolling ? OVERSCAN : PART_AHEAD)) setFrom(stepBack(taken, from));
  }, [ready, rows, findHere, top, scrolling, from, part, taken]);

  // Older pages, asked for while the first rows loaded come near the view.
  const loadingOlder = useRef(false);
  useEffect(() => {
    if (part !== taken || !ready || top > PAGE_AHEAD || loadingOlder.current || !hasMore.current) return;
    let active = true;
    loadingOlder.current = true;
    actions
      .loadOlder(groupId, PAGE)
      .then((more) => {
        if (!more) hasMore.current = false;
      })
      .catch((err) => active && actions.fail(errorText(err)))
      .finally(() => (loadingOlder.current = false));
    return () => {
      active = false;
    };
  }, [groupId, ready, top, part, taken]);

  // Keep CSS.highlights in sync as virtual rows mount/unmount, the current match changes, or a Talk stretch opens.
  const syncFindHighlights = useRef<() => void>(() => {});
  syncFindHighlights.current = () => {
    if (!findHere) return;
    applyFindHighlights(streamRef.current, groupId, findHitIds, findCurrentId, findTerm);
  };
  useLayoutEffect(() => {
    if (!findHere) return;
    applyFindHighlights(streamRef.current, groupId, findHitIds, findCurrentId, findTerm);
    return () => clearFindHighlights();
  }, [findHere, groupId, findHitIds, findCurrentId, findTerm, renderedKeys]);
  const onTalkToggle = useCallback(() => syncFindHighlights.current(), []);

  // Count incoming chat messages that arrive while the reader is scrolled away from the newest end.
  // Visiting history or loading older pages never manufactures an unread count.
  const lastNewestId = useRef<number | null>(null);
  useEffect(() => {
    if (!ready) return;
    const newest = taken[taken.length - 1]?.id ?? 0;
    if (lastNewestId.current === null) {
      lastNewestId.current = newest;
      return;
    }
    if (newest <= lastNewestId.current) return;
    const prev = lastNewestId.current;
    lastNewestId.current = newest;
    if (atEnd.current) return;
    let added = 0;
    let mentioned = false;
    for (let i = shown.length - 1; i >= 0 && shown[i].id > prev; i--) {
      const m = shown[i];
      if (m.kind === "system" || m.kind === "aside" || m.sender === "boss") continue;
      added += 1;
      if (m.mentions.includes("boss") || m.kind === "ask") mentioned = true;
    }
    if (added > 0) {
      awayUnreadRef.current += added;
      setAwayUnread(awayUnreadRef.current);
      if (mentioned && !awayMentionRef.current) {
        awayMentionRef.current = true;
        setAwayMention(true);
      }
      if (!showLatestRef.current) {
        showLatestRef.current = true;
        setShowLatest(true);
      }
    }
  }, [ready, shown, taken]);

  // A message asked for from elsewhere (a quote, the pin, the palette, in-chat find): its row is
  // brought into the drawn range; a folded event opens its run.
  const revealRow = useCallback(
    (id: number, alive?: () => boolean) => {
      const gen = ++revealGen.current;
      const isAlive = () => revealGen.current === gen && (alive ? alive() : true);
      cancelResize.current?.();
      holdUntil.current = Math.max(holdUntil.current, performance.now() + REVEAL_GRACE_MS);
      revealing.current += 1;
      // a row further back than the part: the part reaches there first (an answer shows on its decision)
      const held = takenRef.current;
      const target = Math.min(id, messageOf(held, id)?.answer?.ask ?? id);
      if (partRef.current !== held && target < partRef.current[0].id) flushSync(() => setFrom(stepBack(held, target)));
      return reveal(virtualizer, latest.current, id, groupId, byIdRef.current, isAlive).finally(() => {
        revealing.current = Math.max(0, revealing.current - 1);
        holdUntil.current = Math.max(holdUntil.current, performance.now() + USER_SCROLL_GRACE_MS);
        syncLatest();
      });
    },
    [groupId, syncLatest, virtualizer],
  );
  useEffect(() => registerReveal(groupId, revealRow), [groupId, revealRow]);
  useEffect(
    () =>
      registerChatScroll(groupId, {
        bookmark,
        restore,
        scrollToEnd,
        reveal: revealRow,
        scroller: () => scroller.current,
      }),
    [groupId, bookmark, restore, scrollToEnd, revealRow],
  );

  const handleJumpLatest = useCallback(() => {
    if (getChatFind().groupId === groupId) chatFind.close(false, false);
    scrollToEnd();
    focusComposer();
  }, [groupId, scrollToEnd]);

  const one = (m: Message) => {
    const receipt = receiptOf(m);
    return (
      <MessageRow
        key={m.id}
        m={m}
        forms={forms}
        role={roles[m.sender]}
        names={names}
        groupId={groupId}
        earlier={m.id < lastOwn && m.sender === "boss"}
        waiting={waiting.has(m.id)}
        choice={choices.get(m.id)}
        reply={replies.get(m.id)}
        quoted={m.reply_to ? byId.get(m.reply_to) : undefined}
        readBy={receipt?.read}
        unreadBy={receipt?.unread}
        fresh={baseline !== null && m.id > baseline}
        showsRun={lastOfRun.has(m.id)}
        findCurrent={findCurrentId === m.id}
      />
    );
  };
  const draw = (r: Row) =>
    r.kind === "day" ? (
      <DayLine m={r.m} />
    ) : r.kind === "message" ? (
      one(r.m)
    ) : r.kind === "talk" ? (
      <Talk groupId={groupId} items={r.items} names={names} forms={forms} hold={holdRow} onToggle={onTalkToggle}>
        {one}
      </Talk>
    ) : r.kind === "asides" ? (
      <Asides
        groupId={groupId}
        items={r.items}
        form={forms[r.items[0].sender]}
        last={rows.slice(rows.indexOf(r) + 1).every((x) => x.kind === "asides")}
      />
    ) : (
      <EventGroup groupId={groupId} first={r.items[0].id} count={r.items.length}>
        {r.items.map(one)}
      </EventGroup>
    );

  return (
    <div className="conversation" data-chat-group={groupId}>
      <div
        className="history"
        ref={scroller}
        role="feed"
        aria-label={t("history")}
        tabIndex={0}
        onFocus={keys.onFocus}
        onBlur={keys.onBlur}
        onKeyDown={keys.onKeyDown}
      >
        <div className="stream" ref={streamRef}>
          {!loaded && !messages.length && <ChatLoading />}
          {loaded &&
            !messages.length &&
            (begins ? (
              <NewThread groupId={groupId} />
            ) : closed ? (
              <PaneState text={t("closedThread.empty")} />
            ) : (
              <EmptyGroup />
            ))}
          {before > 0 && <div className="vspace" style={{ height: before }} />}
          {items.map((item) => {
            const r = rows[item.index];
            const prev = rows[item.index - 1];
            // Look across the virtual list boundary, but never group relayed messages, decisions,
            // or messages more than 10 minutes apart.
            const continued =
              r.kind === "message" &&
              prev?.kind === "message" &&
              r.m.kind !== "system" &&
              prev.m.kind !== "system" &&
              r.m.kind !== "ask" &&
              prev.m.kind !== "ask" &&
              r.m.sender === prev.m.sender &&
              !prev.m.meta?.from &&
              !r.m.meta?.from &&
              Math.abs(Date.parse(r.m.created_at) - Date.parse(prev.m.created_at)) <= 10 * 60 * 1000;
            return (
              <div
                key={item.key}
                className={r.kind !== "day" && r.tight ? "vrow tight" : "vrow"}
                data-followup={continued || undefined}
                data-index={item.index}
                data-key={r.key}
                ref={rowRef}
              >
                {draw(r)}
              </div>
            );
          })}
          {after > 0 && <div className="vspace" style={{ height: after }} />}
        </div>
      </div>
      <span ref={afterList} tabIndex={0} aria-hidden="true" onFocus={keys.onAfterFocus} />
      <ChatComposer
        groupId={groupId}
        jumpLatest={
          <JumpLatest show={showLatest} unread={awayUnread} mention={awayMention} onClick={handleJumpLatest} />
        }
      />
    </div>
  );
}

/** Floating shortcut above the composer's top-right to jump back to the newest message (design/css/find.css). */
function JumpLatest({
  show,
  unread,
  mention,
  onClick,
}: {
  show: boolean;
  unread: number;
  mention: boolean;
  onClick: () => void;
}) {
  const { t } = useTranslation("chat");
  const ariaLabel = unread
    ? mention
      ? t("latest.ariaNewMention", { count: unread })
      : t("latest.ariaNew", { count: unread })
    : t("latest.label");
  return (
    <button type="button" className="jump-latest" hidden={!show} aria-label={ariaLabel} onClick={onClick}>
      <Icon name="end" size={16} />
      {unread > 0 ? <span>{t("latest.newCount", { count: unread })}</span> : t("latest.label")}
      {unread > 0 && mention && <span className="latest-mention">{t("latest.mention")}</span>}
    </button>
  );
}

/** A day's divider, with the time of its first message. */
function DayLine({ m }: { m: Message }) {
  const { t } = useTranslation("chat");
  return <div className="notice day">{t("dayTime", { day: dayLabel(m.created_at), time: hhmm(m.created_at) })}</div>;
}

/** Scrolls message `id`'s row into view and resolves with its element (null if not loaded or cancelled). */
function reveal(
  virtualizer: Virtualizer<HTMLDivElement, Element>,
  rows: Row[],
  id: number,
  groupId: number,
  byId?: Known,
  alive: () => boolean = () => true,
): Promise<HTMLElement | null> {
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
          el?.scrollIntoView({ block: "center" });
          resolve(el);
        },
      });
    };
    attempt(3);
  });
}

/** A closed thread takes no messages: in the composer's place, that it is done and the way to open it again. */
function ClosedThread({ groupId, offline }: { groupId: number; offline: boolean }) {
  const { t } = useTranslation("chat");
  const api = useStore((s) => s.api);
  const [busy, setBusy] = useState(false);
  // where the line that says it is done stands: the thread it was split off, else main
  const told = useStore((s) => {
    const g = s.groups.find((x) => x.id === groupId);
    const from = s.groups.find((x) => x.id === g?.origin?.thread && !x.closed_at);
    return from ?? s.groups.find((x) => x.id === g?.project);
  });
  const reopen = () => {
    setBusy(true);
    void api
      ?.closeThread(groupId, false)
      .catch((e) => actions.fail(errorText(e)))
      .finally(() => setBusy(false));
  };
  return (
    <div className="closed-thread">
      <Icon name="done" size={16} />
      <span className="fill">{t("closedThread.text")}</span>
      {told && (
        <button type="button" className="btn ghost mini" onClick={() => void actions.open(told.id)}>
          <span className="clip">{t("closedThread.back", { thread: threadTitle(told) })}</span>
        </button>
      )}
      <button type="button" className="btn mini" disabled={busy || offline} onClick={reopen}>
        <Icon name="restore" size={14} />
        {t("closedThread.reopen")}
      </button>
    </div>
  );
}

/** Above the composer while the boss has paused this project or everything: what is written waits. */
function PausedNote({ groupId }: { groupId: number }) {
  const { t } = useTranslation("chat");
  const all = useStore((s) => !!s.pause.all);
  const project = useStore((s) => {
    const g = s.groups.find((x) => x.id === groupId);
    return g ? projectOf(g) : groupId;
  });
  return (
    <div className="composer-notice">
      <Icon name="pause" size={14} />
      <span className="fill">{t(all ? "byBoss.all" : "byBoss.project")}</span>
      <button type="button" className="btn mini" onClick={() => void actions.goOn(all ? null : project)}>
        <Icon name="play" size={14} />
        {t("byBoss.goOn")}
      </button>
    </div>
  );
}

/** The composer with what it reads of the group (members, cards, paused, remote offline), so their changes render it alone. */
function ChatComposer({ groupId, jumpLatest }: { groupId: number; jumpLatest?: ReactNode }) {
  const { t } = useTranslation(["chat", "common"]);
  const members = useTeam(groupId);
  const cards = useStore((s) => s.cards[groupId] ?? EMPTY) as Card[];
  const forms = useForms(members);
  const byBoss = useStore((s) => isPaused(s.pause, s.groups, groupId));
  const offlineHost = useStore((s) => {
    const h = s.groups.find((g) => g.id === groupId)?.host;
    if (h === undefined) return undefined;
    const host = s.hosts.find((x) => x.id === h);
    return host && host.state !== "online" ? host : undefined;
  });
  const working = workingMembers(members);
  const closed = useStore((s) => !!s.groups.find((g) => g.id === groupId)?.closed_at);
  // opened again here: who was stopped when it closed stays so until spoken to, which is said once
  const [reopened, setReopened] = useState(false);
  if (closed && !reopened) setReopened(true);
  const stopped = reopened ? members.filter((m) => m.status === "stopped").map((m) => m.name) : [];
  const still = stopped.length
    ? t("closedThread.stopped", { count: stopped.length, names: stopped.join(t("common:listSeparator")) })
    : null;
  if (closed)
    return (
      <div className="compose-area">
        {offlineHost && <OfflineBanner host={offlineHost} />}
        <div className="dock">
          {jumpLatest}
          <ClosedThread groupId={groupId} offline={!!offlineHost} />
        </div>
      </div>
    );
  return (
    <div className="compose-area">
      {offlineHost && <OfflineBanner host={offlineHost} />}
      <Composer
        groupId={groupId}
        members={members}
        cards={cards}
        forms={forms}
        before={jumpLatest}
        remoteHost={offlineHost}
        notice={
          byBoss ? (
            <PausedNote groupId={groupId} />
          ) : still && !working.length && !offlineHost ? (
            <div className="composer-notice">{still}</div>
          ) : null
        }
      />
    </div>
  );
}
