// The conversation (design .conversation): the message stream, which keeps to the bottom, and the dock
// with the composer below it. The stream is a virtual list (@tanstack/react-virtual): only the rows
// near the view are in the page, each measured once drawn, however long the conversation. It is
// anchored to its end: it opens at the newest message and follows new ones while the reader is there;
// older pages arriving above and rows growing out of view keep the reader's rows where they are.
import { measureElement, useVirtualizer, type Virtualizer } from "@tanstack/react-virtual";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { useForms } from "../../design/helpers";
import { type Card, errorText, type Member, type Message } from "../../lib/api";
import { chatMessageId, registerReveal } from "../../lib/focus";
import { dayLabel, hhmm, roleLabel } from "../../lib/format";
import { actions, EMPTY, useStore, workingMembers } from "../../lib/store";
import { Composer } from "./Composer";
import { EventGroup, MessageRow, type Receipt } from "./MessageRow";
import { buildRows, estimateRow, type Row, rowHas } from "./rows";

/** Rows drawn beyond each edge of the view. */
const OVERSCAN = 10;
/** An older page is asked for when the first row drawn is this close to the oldest one loaded. */
const PAGE_AHEAD = 12;
const PAGE = 50;
/** The kit's space under the last message (.stream padding-bottom, --lg). */
const PAD_END = 16;

/** Measured row heights by group and row, kept when a conversation leaves the cached views: it opens
 *  again with its rows' real heights. */
const heights = new Map<string, number>();

/** What the conversation reads of a member: not its status or activity, which change every step it takes. */
type Seat = Pick<Member, "id" | "group_id" | "name" | "is_lead" | "role" | "created_at" | "cursor">;
const seatsOf = (members: Member[] | undefined) =>
  JSON.stringify(
    (members ?? EMPTY).map((m: Member): Seat => {
      const { id, group_id, name, is_lead, role, created_at, cursor } = m;
      return { id, group_id, name, is_lead, role, created_at, cursor };
    }),
  );

export function ChatView({ groupId }: { groupId: number }) {
  const { t } = useTranslation("chat");
  const messages = useStore((s) => s.messages[groupId] ?? EMPTY);
  const loaded = useStore((s) => !!s.loaded[groupId]);
  // the members as the rows need them (a string, so a member's step does not render the conversation)
  const seatsJson = useStore((s) => seatsOf(s.members[groupId]));
  const members = useMemo(() => JSON.parse(seatsJson) as Seat[], [seatsJson]);
  const forms = useForms(members);
  const names = useMemo(() => new Set(Object.keys(forms)), [forms]);
  // each member's role, rebuilt only when a role changes (not on every status change)
  const roleKey = JSON.stringify(members.map((m) => [m.name, roleLabel(m)]));
  const roles = useMemo(() => Object.fromEntries(JSON.parse(roleKey)) as Record<string, string>, [roleKey]);
  const asks = useStore((s) => s.asks[groupId] ?? EMPTY) as Message[];
  const waiting = useMemo(() => new Set(asks.map((m) => m.id)), [asks]);
  const byId = useMemo(() => new Map(messages.map((m) => [m.id, m])), [messages]);
  // decisions answered with an option (the answer's `choice`) or in words (the boss's first reply to it),
  // and the last message of each turn (its summary goes under that one). An answer that only says the
  // option ("B: label", as the daemon words a bare pick) shows in place on its decision, not again as a bubble.
  const { choices, replies, lastOfRun, shown } = useMemo(() => {
    const choices = new Map<number, string>();
    const replies = new Map<number, string>();
    const runs = new Map<number, number>();
    const folded = new Set<number>();
    for (const m of messages) {
      if (m.answer) {
        choices.set(m.answer.ask, m.answer.choice);
        const label = byId.get(m.answer.ask)?.ask?.options.find((o) => o.id === m.answer!.choice)?.label;
        if (label && m.text === `${m.answer.choice}: ${label}` && !m.attachments.length) folded.add(m.id);
      } else if (m.sender === "boss" && m.reply_to && m.text && byId.get(m.reply_to)?.kind === "ask") {
        if (!replies.has(m.reply_to)) replies.set(m.reply_to, m.text);
      }
      if (m.run_id && m.sender !== "boss" && m.kind !== "system") runs.set(m.run_id, m.id);
    }
    const shown = folded.size ? messages.filter((m) => !folded.has(m.id)) : messages;
    return { choices, replies, lastOfRun: new Set(runs.values()), shown };
  }, [messages, byId]);
  // the boss's latest message: the ones before it keep their receipt line without the readers
  const lastOwn = useMemo(() => {
    for (let i = shown.length - 1; i >= 0; i--)
      if (shown[i].sender === "boss" && shown[i].kind !== "system") return shown[i].id;
    return 0;
  }, [shown]);
  // 已读 under every boss message: who it reached (as the daemon routes it, among the members there when it
  // was sent) and who has picked it up
  const receipts = useMemo(() => {
    const out = new Map<number, Receipt>();
    for (const m of messages) {
      if (m.sender !== "boss" || m.kind !== "chat") continue;
      const present = members.filter((x) => Date.parse(x.created_at) <= Date.parse(m.created_at));
      const ment = m.mentions;
      const replied = m.reply_to ? byId.get(m.reply_to)?.sender : undefined;
      const to = ment.includes("all") ? present : present.filter((x) => ment.includes(x.name) || x.name === replied);
      const reached = to.length ? to : present.filter((x) => x.is_lead);
      const names = (read: boolean) =>
        reached
          .filter((x) => x.cursor >= m.id === read)
          .map((x) => x.name)
          .join(",");
      out.set(m.id, { read: names(true), unread: names(false) });
    }
    return out;
  }, [messages, members, byId]);
  // Only new arrivals animate. A conversation opened from the rail is visible immediately.
  const [baseline, setBaseline] = useState<number | null>(null);
  if (baseline === null && loaded) setBaseline(messages[messages.length - 1]?.id ?? 0);
  const ready = baseline !== null;
  const rows = useMemo(() => buildRows(shown), [shown]);
  const latest = useRef(rows);
  latest.current = rows;

  const scroller = useRef<HTMLDivElement>(null);
  // the scroller's width as the list last saw it (reading the element's would lay the page out)
  const width = useRef(700);
  // (the rows are not memoized against the virtualizer's functions: MessageRow is memo'd on its data)
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroller.current,
    getItemKey: (i) => rows[i].key,
    estimateSize: (i) => heights.get(`${groupId}:${rows[i].key}`) ?? estimateRow(rows[i], width.current),
    measureElement: (el, entry, instance) => {
      const h = measureElement(el, entry, instance);
      const key = `${groupId}:${(el as HTMLElement).dataset.key}`;
      // a row is never empty (its top padding at least): 0 is the conversation hidden by a group
      // switch, which keeps the heights it had
      if (h === 0) return heights.get(key) ?? h;
      heights.set(key, h);
      return h;
    },
    overscan: OVERSCAN,
    paddingEnd: PAD_END,
    anchorTo: "end",
    followOnAppend: true,
    initialOffset: (v) => v.getTotalSize(),
  });
  // Rows that change height above the view (drawn for the first time, a turn's steps arriving, a
  // picture) are held by the browser's scroll anchoring: the rows are in the page's flow, and the
  // anchoring moves a running smooth scroll with them, where a write from here would stop it (#374).
  // At the newest message the list keeps the end in view itself, so the anchoring is off there (both
  // would move the rows).
  virtualizer.shouldAdjustScrollPositionOnItemSizeChange = () => false;
  if (virtualizer.scrollRect?.width) width.current = virtualizer.scrollRect.width;
  const atEnd = useRef(true);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    // after the list's own scroll handler (added before this one): its offset is current, and reading
    // it lays nothing out
    const follow = () => {
      const offset = virtualizer.scrollOffset ?? 0;
      const end = virtualizer.getTotalSize() - offset - (virtualizer.scrollRect?.height ?? 0) <= 2;
      if (end === atEnd.current) return;
      atEnd.current = end;
      el.style.overflowAnchor = end ? "none" : "auto";
    };
    el.addEventListener("scroll", follow, { passive: true });
    return () => el.removeEventListener("scroll", follow);
  }, [virtualizer]);
  const items = virtualizer.getVirtualItems();
  // the rows not drawn, as space before and after the drawn ones (the space under the last row is the
  // stream's own padding, part of the list's total as paddingEnd)
  const before = items[0]?.start ?? 0;
  const after = Math.max(0, virtualizer.getTotalSize() - PAD_END - (items[items.length - 1]?.end ?? 0));

  // Activity disconnects layout effects before hiding this group and reconnects them on return: the
  // reading position (or being at the newest message) is kept across the switch.
  const reading = useRef<{ end: boolean; offset: number } | null>(null);
  useLayoutEffect(() => {
    if (scroller.current) scroller.current.style.overflowAnchor = atEnd.current ? "none" : "auto";
    const saved = reading.current;
    if (saved) {
      if (saved.end) virtualizer.scrollToEnd();
      else virtualizer.scrollToOffset(saved.offset);
    }
    return () => {
      // from the list's own state: the element may already be hidden (no size, no offset)
      const offset = virtualizer.scrollOffset ?? 0;
      const end = virtualizer.getTotalSize() - offset - (virtualizer.scrollRect?.height ?? 0) <= 2;
      reading.current = { end, offset };
    };
  }, [virtualizer]);

  // Older pages, asked for while the first rows loaded come near the view.
  const loadingOlder = useRef(false);
  const hasMore = useRef(true);
  const top = items[0]?.index ?? 0;
  useEffect(() => {
    if (!ready || top > PAGE_AHEAD || loadingOlder.current || !hasMore.current) return;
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
  }, [groupId, ready, top, messages.length]);

  // A message asked for from elsewhere (a quote, the pin, the palette): its row is brought into the
  // drawn range; a folded event opens its run.
  useEffect(
    () => registerReveal(groupId, (id) => reveal(virtualizer, latest.current, id, groupId)),
    [groupId, virtualizer],
  );

  const one = (m: Message) => (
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
      readBy={receipts.get(m.id)?.read}
      unreadBy={receipts.get(m.id)?.unread}
      fresh={baseline !== null && m.id > baseline}
      showsRun={lastOfRun.has(m.id)}
    />
  );
  const draw = (r: Row) =>
    r.kind === "day" ? (
      <DayLine m={r.m} />
    ) : r.kind === "message" ? (
      one(r.m)
    ) : (
      <EventGroup groupId={groupId} first={r.items[0].id} count={r.items.length}>
        {r.items.map(one)}
      </EventGroup>
    );

  return (
    <div className="conversation" data-chat-group={groupId}>
      <div className="history" ref={scroller}>
        <div className="stream">
          {loaded && !messages.length && <div className="chat-empty">{t("empty")}</div>}
          {before > 0 && <div className="vspace" style={{ height: before }} />}
          {items.map((item) => {
            const r = rows[item.index];
            return (
              <div
                key={item.key}
                className={r.kind !== "day" && r.tight ? "vrow tight" : "vrow"}
                data-index={item.index}
                data-key={r.key}
                ref={virtualizer.measureElement}
              >
                {draw(r)}
              </div>
            );
          })}
          {after > 0 && <div className="vspace" style={{ height: after }} />}
        </div>
      </div>
      <ChatComposer groupId={groupId} />
    </div>
  );
}

/** A day's divider, with the time of its first message. */
function DayLine({ m }: { m: Message }) {
  const { t } = useTranslation("chat");
  return <div className="notice day">{t("dayTime", { day: dayLabel(m.created_at), time: hhmm(m.created_at) })}</div>;
}

/** Scrolls message `id`'s row into view and resolves with its element (null if not loaded). */
function reveal(
  virtualizer: Virtualizer<HTMLDivElement, Element>,
  rows: Row[],
  id: number,
  groupId: number,
): Promise<HTMLElement | null> {
  const index = rows.findIndex((r) => rowHas(r, id));
  if (index < 0) return Promise.resolve(null);
  const found = () => {
    const el = document.getElementById(chatMessageId(groupId, id));
    // an event folded into a run: open the run so it shows
    const run = el?.closest("details");
    if (run && !run.open) run.open = true;
    return el;
  };
  // The list scrolls to the row by its sizes as they were when it started; the rows drawn on the way
  // may measure differently from their estimates, so the drawn row is centred by its place in the
  // page once it is there (the rows in view then hold still, by the browser's scroll anchoring). A
  // scroll that ends before the row is drawn (another scroll took over, the rows moved under it) is
  // asked again.
  return new Promise((resolve) => {
    const attempt = (left: number) =>
      virtualizer.scrollToIndex(index, {
        align: "center",
        onSettled: () => {
          const el = found();
          if (!el && left > 0) return attempt(left - 1);
          el?.scrollIntoView({ block: "center" });
          resolve(el);
        },
      });
    attempt(3);
  });
}

/** The composer with what it reads of the group (members, cards, paused), so their changes render it alone. */
function ChatComposer({ groupId }: { groupId: number }) {
  const { t } = useTranslation("chat");
  const members = useStore((s) => s.members[groupId] ?? EMPTY) as Member[];
  const cards = useStore((s) => s.cards[groupId] ?? EMPTY) as Card[];
  const forms = useForms(members);
  const paused = useStore((s) => !!s.groups.find((g) => g.id === groupId)?.paused);
  const working = workingMembers(members);
  return (
    <Composer
      groupId={groupId}
      members={members}
      cards={cards}
      forms={forms}
      notice={paused && !working.length ? <div className="composer-notice">{t("paused")}</div> : null}
    />
  );
}
