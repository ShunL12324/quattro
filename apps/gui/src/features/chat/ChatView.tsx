// The conversation: message list (sticks to the bottom) with the floating composer.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { formsFor } from "../../design/helpers";
import { type Card, type Member, type Message, type Turn } from "../../lib/api";
import { actions, EMPTY, useStore, workingMembers } from "../../lib/store";
import { Composer } from "./Composer";
import { MessageRow, type Receipt } from "./MessageRow";
export function ChatView({ groupId }: { groupId: number }) {
  const messages = useStore((s) => s.messages[groupId] ?? EMPTY);
  const loaded = useStore((s) => !!s.loaded[groupId]);
  const members = useStore((s) => s.members[groupId] ?? EMPTY) as Member[];
  const cards = useStore((s) => s.cards[groupId] ?? EMPTY) as Card[];
  const forms = useMemo(() => formsFor(members), [members]);
  const names = useMemo(() => new Set(members.map((m) => m.name)), [members]);
  const asks = useStore((s) => s.asks[groupId] ?? EMPTY) as Message[];
  const waiting = useMemo(() => new Set(asks.map((m) => m.id)), [asks]);
  const working = workingMembers(members);
  // turns that changed files: the chip goes under the member's last message of that turn
  const api = useStore((s) => s.api)!;
  const runSeq = useStore((s) => s.runSeq);
  const [turns, setTurns] = useState<Turn[]>([]);
  useEffect(() => {
    let live = true;
    api.turns(groupId).then(
      (t) => live && setTurns(t),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [api, groupId, runSeq]);
  const turnOf = useMemo(() => {
    const out = new Map<number, Turn>();
    for (const t of turns) {
      const from = Date.parse(t.started_at);
      const to = t.ended_at ? Date.parse(t.ended_at) + 2000 : Infinity;
      const last = [...messages]
        .reverse()
        .find((m) => m.sender === t.member && Date.parse(m.created_at) >= from && Date.parse(m.created_at) <= to);
      if (last && !out.has(last.id)) out.set(last.id, t);
    }
    return out;
  }, [turns, messages]);
  const paused = useStore((s) => !!s.groups.find((g) => g.id === groupId)?.paused);
  const byId = useMemo(() => new Map(messages.map((m) => [m.id, m])), [messages]);
  // 已读 under the boss's latest message: who it reached (as the daemon routes it) and who has picked it up
  const receipt = useMemo((): { id: number; r: Receipt } | null => {
    let last: Message | undefined;
    for (let i = messages.length - 1; i >= 0 && !last; i--) if (messages[i].sender === "boss") last = messages[i];
    if (!last) return null;
    const ment = last.mentions;
    const to = ment.includes("all")
      ? members
      : members.filter((x) => ment.includes(x.name) || x.name === (last.reply_to && byId.get(last.reply_to)?.sender));
    const reached = to.length ? to : members.filter((x) => x.is_lead);
    const read = reached.filter((x) => x.cursor >= last.id).map((x) => x.name);
    const unread = reached.filter((x) => x.cursor < last.id).map((x) => x.name);
    return { id: last.id, r: { read: read.join(","), unread: unread.join(",") } };
  }, [messages, members, byId]);

  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const col = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const loadingOlder = useRef(false);
  const hasMore = useRef(true);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [messages.length, working.length, groupId]);
  useEffect(() => {
    const el = scroller.current;
    const inner = content.current;
    if (!el || !inner) return;
    const ro = new ResizeObserver(() => {
      if (stick.current) el.scrollTop = el.scrollHeight;
    });
    ro.observe(inner);
    ro.observe(el);
    // the composer floats over the conversation; the scroller reserves its height at the bottom
    const dock = col.current?.querySelector<HTMLElement>(".composer-wrap");
    // writing the padding resizes the observed scroller, so it lands on the next frame
    let frame = 0;
    const reserve = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        el.style.setProperty("--dock-h", `${dock?.offsetHeight ?? 0}px`);
        if (stick.current) el.scrollTop = el.scrollHeight;
      });
    });
    if (dock) reserve.observe(dock);
    return () => {
      cancelAnimationFrame(frame);
      ro.disconnect();
      reserve.disconnect();
    };
  }, [groupId]);
  useEffect(() => {
    stick.current = true;
    loadingOlder.current = false;
    hasMore.current = true;
  }, [groupId]);

  return (
    <div className="chat-col" ref={col}>
      <div
        className="chat-scroll"
        ref={scroller}
        onScroll={async (e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
          if (!loadingOlder.current && hasMore.current && el.scrollTop < 60 && messages.length >= 100) {
            loadingOlder.current = true;
            const h = el.scrollHeight;
            try {
              if (await actions.loadOlder(groupId)) requestAnimationFrame(() => (el.scrollTop += el.scrollHeight - h));
              else hasMore.current = false;
            } catch (err) {
              actions.fail(String((err as Error).message));
            } finally {
              loadingOlder.current = false;
            }
          }
        }}
      >
        <div className="chat" ref={content}>
          {loaded && !messages.length && <div className="chat-empty">说一句你要什么，lead 会接手。</div>}
          {messages.map((m, i) => (
            <MessageRow
              key={m.id}
              m={m}
              prev={messages[i - 1]}
              forms={forms}
              names={names}
              cards={cards}
              groupId={groupId}
              needs={waiting.has(m.id)}
              turn={turnOf.get(m.id)}
              quoted={m.reply_to ? byId.get(m.reply_to) : undefined}
              receipt={receipt?.id === m.id ? receipt.r : undefined}
            />
          ))}
        </div>
      </div>
      <Composer
        groupId={groupId}
        members={members}
        cards={cards}
        forms={forms}
        typing={
          paused && !working.length ? (
            <div className="typing typing--paused">
              成员之间的接力到了上限，团队先停下了。你说一句话，它们就会继续。
            </div>
          ) : null
        }
      />
    </div>
  );
}
