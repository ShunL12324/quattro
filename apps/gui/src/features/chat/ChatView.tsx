// The conversation (design .conversation): the message stream, which keeps to the bottom, and the dock
// with the composer below it.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { useForms } from "../../design/helpers";
import { type Card, errorText, type Member, type Message } from "../../lib/api";
import { chatMessageId } from "../../lib/focus";
import { dayKey, roleLabel } from "../../lib/format";
import { noticeOf } from "../../lib/notice";
import { actions, EMPTY, getState, useStore, workingMembers } from "../../lib/store";
import { Composer } from "./Composer";
import { EventGroup, MessageRow, type Receipt } from "./MessageRow";
import { MessageStream } from "./MessageStream";
import { atEnd, captureAnchor, restoreAnchor, type ScrollAnchor, toEnd } from "./scrollAnchor";

const INITIAL_ROWS = 4;
const OLDER_ROWS = 24;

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
  // Keep all loaded data for decisions and quotes, but only mount older rows when requested.
  const [firstId, setFirstId] = useState<number | null>(null);
  const jump = useStore((s) => (s.chatJump?.groupId === groupId ? s.chatJump.id : null));
  const initial = shown[Math.max(0, shown.length - INITIAL_ROWS)]?.id;
  if (jump !== null && initial !== undefined && jump < (firstId ?? initial)) setFirstId(jump);
  const start = Math.max(
    0,
    shown.findIndex((m) => m.id >= (firstId ?? initial ?? 0)),
  );
  const first = shown[start]?.id;
  const parts = useMemo(() => foldEvents(shown, start), [shown, start]);

  const scroller = useRef<HTMLDivElement>(null);
  const reading = useRef<ScrollAnchor>(null);
  // Activity disconnects layout effects before hiding this group and reconnects them on return.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    restoreAnchor(el, reading.current);
    return () => {
      reading.current = captureAnchor(el);
    };
  }, []);
  // Following the newest message: when the rows at the end grow (a picture, a turn's steps), they stay
  // in view. (Rows growing above the view hold still by themselves.)
  const following = useRef(true);
  useLayoutEffect(() => {
    const el = scroller.current;
    const stream = el?.firstElementChild;
    if (!el || !stream) return;
    const follow = new ResizeObserver(() => following.current && toEnd(el));
    follow.observe(stream);
    return () => follow.disconnect();
  }, []);
  const loadingOlder = useRef(false);
  const hasMore = useRef(true);
  useEffect(() => {
    const el = scroller.current;
    const row = first === undefined ? null : document.getElementById(chatMessageId(groupId, first));
    if (!ready || !row || !el) return;
    let active = true;
    const observer = new IntersectionObserver(
      async ([entry]) => {
        if (!entry.isIntersecting || loadingOlder.current || (!start && !hasMore.current)) return;
        if (start === 0 && messages.length < INITIAL_ROWS) return;
        loadingOlder.current = true;
        try {
          // Fill a short viewport in small batches. Paging back deliberately can reveal more.
          const filling = atEnd(el);
          const count = filling ? INITIAL_ROWS : OLDER_ROWS;
          let older = shown[Math.max(0, start - count)]?.id;
          if (!start) {
            if (!(await actions.loadOlder(groupId, count))) {
              hasMore.current = false;
              return;
            }
            older = getState().messages[groupId]?.[0]?.id;
          }
          if (!active || older === undefined) return;
          setFirstId(older);
        } catch (err) {
          if (active) actions.fail(errorText(err));
        } finally {
          loadingOlder.current = false;
        }
      },
      // a screen ahead, so the next page is usually in before the reader reaches the top
      { root: el, rootMargin: "100% 0px 0px 0px" },
    );
    // Observe the date divider at the beginning. A tall first message can fill the screen on its own.
    observer.observe(row.previousElementSibling ?? row);
    return () => {
      active = false;
      observer.disconnect();
    };
  }, [groupId, ready, first, start, shown, messages.length]);

  return (
    <div className="conversation" data-chat-group={groupId}>
      <div
        className="history"
        ref={scroller}
        onScroll={(e) => {
          following.current = atEnd(e.currentTarget);
          // Keep the reader's rows when they move up.
          if (!following.current && firstId === null && first !== undefined) setFirstId(first);
        }}
      >
        <MessageStream history={scroller} first={first} last={shown[shown.length - 1]?.id}>
          {loaded && !messages.length && <div className="chat-empty">{t("empty")}</div>}
          {/* runs of ordinary events fold into one 'N 条动态' line (design .event-group); a day, a
           * message or a failure ends a run, and the first row shown is never folded (paging
           * watches it) */}
          {parts.map((part) => {
            const one = (m: Message, i: number) => (
              <MessageRow
                key={m.id}
                m={m}
                prev={i ? shown[start + i - 1] : undefined}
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
            return part.length === 1 ? (
              one(part[0].m, part[0].i)
            ) : (
              <EventGroup key={`g${part[0].m.id}`} groupId={groupId} first={part[0].m.id} count={part.length}>
                {part.map(({ m, i }) => one(m, i))}
              </EventGroup>
            );
          })}
        </MessageStream>
      </div>
      <ChatComposer groupId={groupId} />
    </div>
  );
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

/** An ordinary event: an app notice that is not a failure (failures keep their actions in view). */
const ordinary = (m: Message) => m.kind === "system" && noticeOf(m)?.code !== "turn_failed";

/** The rows to draw from `start`, with consecutive ordinary events of one day gathered (2 or more). */
function foldEvents(shown: Message[], start: number) {
  const parts: { m: Message; i: number }[][] = [];
  let run: { m: Message; i: number }[] = [];
  const flush = () => {
    if (run.length > 1) parts.push(run);
    else for (const r of run) parts.push([r]);
    run = [];
  };
  shown.slice(start).forEach((m, i) => {
    const prev = i ? shown[start + i - 1] : undefined;
    const startsDay = !prev || dayKey(prev.created_at) !== dayKey(m.created_at);
    if (i > 0 && !startsDay && ordinary(m)) run.push({ m, i });
    else {
      flush();
      parts.push([{ m, i }]);
    }
  });
  flush();
  return parts;
}
