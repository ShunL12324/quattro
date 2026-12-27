import { measureElement, useVirtualizer } from "@tanstack/react-virtual";
import {
  type FocusEvent,
  type KeyboardEvent,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { errorText, type Message } from "../../lib/api";
import { focusComposer, registerReveal } from "../../lib/focus";
import { actions } from "../../lib/store";
import {
  applyFindHighlights,
  chatFind,
  clearFindHighlights,
  getChatFind,
  type Known,
  registerChatScroll,
  type ScrollBookmark,
} from "./chatFind";
import { chatKeys } from "./chatKeys";
import {
  ChatScrollController,
  getLastRect,
  heights,
  OVERSCAN,
  PAD_END,
  PAGE,
  PAGE_AHEAD,
  setLastRect,
  UNDER_DOCK,
  UNDER_HEAD,
} from "./chatScrollDom";
import { PART_AHEAD, PART_MAX_ROWS, PART_ROWS, stepBack } from "./part";
import { betweenMembers, estimateRow, type Row } from "./rows";

export interface ChatScrollOptions {
  groupId: number;
  fontKey: string;
  chatSize: number;
  from: number;
  setFrom: (next: number) => void;
  taken: Message[];
  sending: Message[];
  part: Message[];
  shown: Message[];
  rows: Row[];
  names: Set<string>;
  byId: Known;
  ready: boolean;
  findHere: boolean;
  findCurrentId: number | null;
  findTerm: string;
  findHitIds: Set<number>;
  scroller: RefObject<HTMLDivElement | null>;
  streamRef: RefObject<HTMLDivElement | null>;
  afterList: RefObject<HTMLSpanElement | null>;
}

function useChatVirtualizer({
  groupId,
  rows,
  chatSize,
  names,
  scroller,
}: {
  groupId: number;
  rows: Row[];
  chatSize: number;
  names: Set<string>;
  scroller: RefObject<HTMLDivElement | null>;
}) {
  // the scroller's width as the list last saw it (reading the element's would lay the page out)
  const width = useRef(getLastRect().width || 700);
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
  // eslint-disable-next-line react-hooks/incompatible-library -- TanStack Virtual returns non-memoizable helpers; MessageRow is memo'd on its data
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
    initialRect: getLastRect(),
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
    if (rect?.width) setLastRect(rect);
  }, [rect]);
  return { virtualizer, rowRef, estimates };
}

function useChatKeyboard(scroller: RefObject<HTMLDivElement | null>, afterList: RefObject<HTMLSpanElement | null>) {
  const keysRef = useRef<ReturnType<typeof chatKeys> | null>(null);
  useLayoutEffect(() => {
    keysRef.current = chatKeys(scroller, afterList);
  }, [scroller, afterList]);
  const onFocus = useCallback((e: FocusEvent<HTMLElement>) => keysRef.current?.onFocus(e), []);
  const onBlur = useCallback((e: FocusEvent<HTMLElement>) => keysRef.current?.onBlur(e), []);
  const onKeyDown = useCallback((e: KeyboardEvent<HTMLElement>) => keysRef.current?.onKeyDown(e), []);
  const onAfterFocus = useCallback(() => keysRef.current?.onAfterFocus(), []);
  return useMemo(() => ({ onFocus, onBlur, onKeyDown, onAfterFocus }), [onFocus, onBlur, onKeyDown, onAfterFocus]);
}

function useChatScrollAuxEffects({
  groupId,
  fontKey,
  from,
  setFrom,
  taken,
  sending,
  part,
  shown,
  rows,
  ready,
  findHere,
  findCurrentId,
  findTerm,
  findHitIds,
  scroller,
  streamRef,
  virtualizer,
  estimates,
  top,
  renderedKeys,
  getCtrl,
  setters,
}: {
  groupId: number;
  fontKey: string;
  from: number;
  setFrom: (next: number) => void;
  taken: Message[];
  sending: Message[];
  part: Message[];
  shown: Message[];
  rows: Row[];
  ready: boolean;
  findHere: boolean;
  findCurrentId: number | null;
  findTerm: string;
  findHitIds: Set<number>;
  scroller: RefObject<HTMLDivElement | null>;
  streamRef: RefObject<HTMLDivElement | null>;
  virtualizer: ReturnType<typeof useChatVirtualizer>["virtualizer"];
  estimates: RefObject<Map<string, number>>;
  top: number;
  renderedKeys: string;
  getCtrl: () => ChatScrollController;
  setters: {
    setShowLatest: (v: boolean) => void;
    setAwayUnread: (v: number) => void;
    setAwayMention: (v: boolean) => void;
  };
}) {
  // What the boss sends is shown: the chat goes to its end, wherever it was.
  const newestSent = sending[sending.length - 1]?.id ?? 0;
  const lastSent = useRef(newestSent);
  useLayoutEffect(() => {
    if (newestSent <= lastSent.current) return;
    lastSent.current = newestSent;
    getCtrl().scrollToEnd(virtualizer, scroller.current, setters);
  }, [newestSent, virtualizer, scroller, getCtrl, setters]);

  // Live UI or chat font size change: drop stale estimates, re-measure rows, and keep the newest end pinned.
  const prevFont = useRef(fontKey);
  useLayoutEffect(() => {
    if (prevFont.current === fontKey) return;
    prevFont.current = fontKey;
    const ctrl = getCtrl();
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
    if (!ctrl.atEnd && !ctrl.committed.atEnd) return;
    ctrl.atEnd = true;
    ctrl.committed = { atEnd: true, anchor: null };
    virtualizer.scrollToEnd();
    const frame = requestAnimationFrame(() => {
      if (ctrl.atEnd) virtualizer.scrollToEnd();
    });
    return () => cancelAnimationFrame(frame);
  }, [fontKey, groupId, virtualizer, estimates, streamRef, getCtrl]);

  // Activity disconnects layout effects before hiding this group and reconnects them on return: the
  // reading position (or being at the newest message) is kept across the switch.
  useLayoutEffect(() => getCtrl().mountActivity(virtualizer), [virtualizer, getCtrl]);

  // The part of the chat this view works with. At the newest message, one grown long lets go of its older
  // rows (they stay in the store), but not during a search or a jump, which look for a row further back.
  // Away from it, more comes in once the first rows are near the view: between two moves of the reader if
  // there is time, as the list then writes where it was, and a wheel that has gone on is set back.
  // One or the other, never both: they would undo each other without end.
  const scrolling = virtualizer.isScrolling;
  useLayoutEffect(() => {
    if (!ready) return;
    const ctrl = getCtrl();
    if (ctrl.atEnd) {
      if (rows.length <= PART_MAX_ROWS || ctrl.revealing || findHere) return;
      const first = rows[rows.length - PART_ROWS];
      setFrom(first.kind === "day" || first.kind === "message" ? first.m.id : first.items[0].id);
      ctrl.hasMore = true;
    } else if (part !== taken && top <= (scrolling ? OVERSCAN : PART_AHEAD)) setFrom(stepBack(taken, from));
  }, [ready, rows, findHere, top, scrolling, from, part, taken, setFrom, getCtrl]);

  // Older pages, asked for while the first rows loaded come near the view.
  useEffect(() => {
    const ctrl = getCtrl();
    if (part !== taken || !ready || top > PAGE_AHEAD || ctrl.loadingOlder || !ctrl.hasMore) return;
    let active = true;
    ctrl.loadingOlder = true;
    actions
      .loadOlder(groupId, PAGE)
      .then((more) => {
        if (!more) ctrl.hasMore = false;
      })
      .catch((err) => active && actions.fail(errorText(err)))
      .finally(() => (ctrl.loadingOlder = false));
    return () => {
      active = false;
    };
  }, [groupId, ready, top, part, taken, getCtrl]);

  // Keep CSS.highlights in sync as virtual rows mount/unmount, the current match changes, or a Talk stretch opens.
  useLayoutEffect(() => {
    if (!findHere) return;
    applyFindHighlights(streamRef.current, groupId, findHitIds, findCurrentId, findTerm);
    return () => clearFindHighlights();
  }, [findHere, groupId, findHitIds, findCurrentId, findTerm, renderedKeys, streamRef]);

  // Count incoming chat messages that arrive while the reader is scrolled away from the newest end.
  // Visiting history or loading older pages never manufactures an unread count.
  useEffect(() => {
    if (!ready) return;
    getCtrl().onAwayMessages(shown, taken, setters);
  }, [ready, shown, taken, getCtrl, setters]);
}

export function useChatScroll(opts: ChatScrollOptions) {
  const {
    groupId,
    fontKey,
    chatSize,
    from,
    setFrom,
    taken,
    sending,
    part,
    shown,
    rows,
    names,
    byId,
    ready,
    findHere,
    findCurrentId,
    findTerm,
    findHitIds,
    scroller,
    streamRef,
    afterList,
  } = opts;
  const keys = useChatKeyboard(scroller, afterList);
  const [showLatest, setShowLatest] = useState(false);
  const [awayUnread, setAwayUnread] = useState(0);
  const [awayMention, setAwayMention] = useState(false);
  const setters = useMemo(() => ({ setShowLatest, setAwayUnread, setAwayMention }), []);

  const ctrlRef = useRef<ChatScrollController | null>(null);
  const getCtrl = useCallback(() => {
    ctrlRef.current ??= new ChatScrollController();
    return ctrlRef.current;
  }, []);

  const { virtualizer, rowRef, estimates } = useChatVirtualizer({ groupId, rows, chatSize, names, scroller });

  useLayoutEffect(() => {
    const ctrl = getCtrl();
    ctrl.latest = rows;
    ctrl.byId = byId;
    ctrl.taken = taken;
    ctrl.part = part;
    ctrl.getScroller = () => scroller.current;
    ctrl.getStream = () => streamRef.current;
    ctrl.syncFindHighlights = () => {
      if (!findHere) return;
      applyFindHighlights(streamRef.current, groupId, findHitIds, findCurrentId, findTerm);
    };
  });

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    return getCtrl().attachObservers(el, virtualizer, setters);
  }, [virtualizer, scroller, getCtrl, setters]);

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
    getCtrl().afterCommit(virtualizer, scroller.current, setters);
  });

  useChatScrollAuxEffects({
    groupId,
    fontKey,
    from,
    setFrom,
    taken,
    sending,
    part,
    shown,
    rows,
    ready,
    findHere,
    findCurrentId,
    findTerm,
    findHitIds,
    scroller,
    streamRef,
    virtualizer,
    estimates,
    top: items[0]?.index ?? 0,
    renderedKeys,
    getCtrl,
    setters,
  });

  const revealRow = useCallback(
    (id: number, alive?: () => boolean) => getCtrl().revealRow({ id, groupId, setFrom, virtualizer, setters, alive }),
    [groupId, setFrom, virtualizer, getCtrl, setters],
  );
  const holdRow = useCallback(
    (inside: HTMLElement, change: () => void) => getCtrl().holdRow({ inside, change, virtualizer, setters }),
    [virtualizer, getCtrl, setters],
  );
  const onTalkToggle = useCallback(() => getCtrl().syncFindHighlights(), [getCtrl]);
  const handleJumpLatest = useCallback(() => {
    if (getChatFind().groupId === groupId) chatFind.close(false, false);
    const ctrl = getCtrl();
    ctrl.scrollToEnd(virtualizer, ctrl.getScroller(), setters);
    focusComposer();
  }, [groupId, virtualizer, getCtrl, setters]);

  useEffect(() => registerReveal(groupId, revealRow), [groupId, revealRow]);
  useEffect(
    () =>
      registerChatScroll(groupId, {
        bookmark: () => getCtrl().bookmark(scroller.current, streamRef.current),
        restore: (mark: ScrollBookmark) =>
          getCtrl().restore(mark, virtualizer, scroller.current, streamRef.current, setters),
        scrollToEnd: () => getCtrl().scrollToEnd(virtualizer, scroller.current, setters),
        reveal: revealRow,
        scroller: () => scroller.current,
      }),
    [groupId, virtualizer, scroller, streamRef, revealRow, getCtrl, setters],
  );

  return {
    keys,
    rowRef,
    items,
    before,
    after,
    showLatest,
    awayUnread,
    awayMention,
    holdRow,
    handleJumpLatest,
    onTalkToggle,
  };
}
