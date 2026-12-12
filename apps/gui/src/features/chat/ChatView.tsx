// The conversation (design .conversation): the message stream, which keeps to the bottom, and the dock
// with the composer below it.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { useForms } from "../../design/helpers";
import { cascade } from "../../design/motion";
import { type Card, errorText, type Member, type Message } from "../../lib/api";
import { roleLabel } from "../../lib/format";
import { actions, EMPTY, useStore, workingMembers } from "../../lib/store";
import { Composer } from "./Composer";
import { MessageRow, type Receipt } from "./MessageRow";

export function ChatView({ groupId }: { groupId: number }) {
  const { t } = useTranslation("chat");
  const messages = useStore((s) => s.messages[groupId] ?? EMPTY);
  const loaded = useStore((s) => !!s.loaded[groupId]);
  const members = useStore((s) => s.members[groupId] ?? EMPTY) as Member[];
  const cards = useStore((s) => s.cards[groupId] ?? EMPTY) as Card[];
  const forms = useForms(members);
  const names = useMemo(() => new Set(Object.keys(forms)), [forms]);
  // each member's role, rebuilt only when a role changes (not on every status change)
  const roleKey = JSON.stringify(members.map((m) => [m.name, roleLabel(m)]));
  const roles = useMemo(() => Object.fromEntries(JSON.parse(roleKey)) as Record<string, string>, [roleKey]);
  const asks = useStore((s) => s.asks[groupId] ?? EMPTY) as Message[];
  const waiting = useMemo(() => new Set(asks.map((m) => m.id)), [asks]);
  const working = workingMembers(members);
  const paused = useStore((s) => !!s.groups.find((g) => g.id === groupId)?.paused);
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
  // rows newer than what the first load brought arrive with motion; the first load cascades its last rows
  const [baseline, setBaseline] = useState<number | null>(null);
  if (baseline === null && loaded) setBaseline(messages[messages.length - 1]?.id ?? 0);
  const ready = baseline !== null;

  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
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
    // the stream grows (a message, a turn's summary) or the scroller shrinks (the dock grows)
    const ro = new ResizeObserver(() => {
      if (stick.current) el.scrollTop = el.scrollHeight;
    });
    ro.observe(inner);
    ro.observe(el);
    return () => ro.disconnect();
  }, [groupId]);
  useLayoutEffect(() => {
    if (ready) cascade(Array.from(content.current?.children ?? []).slice(-4), 35);
  }, [ready]);
  useEffect(() => {
    stick.current = true;
    loadingOlder.current = false;
    hasMore.current = true;
  }, [groupId]);

  return (
    <div className="chat-col">
      <div
        className="chat-scroll"
        ref={scroller}
        // a jump to a message (a quote, a task's related message) focuses its row first: the chat
        // stops keeping to the bottom, which would pull it back while rows load and lay out
        onFocus={(e) => {
          if (/^m\d+$/.test(e.target.id)) stick.current = false;
        }}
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
              actions.fail(errorText(err));
            } finally {
              loadingOlder.current = false;
            }
          }
        }}
      >
        <div className="chat" ref={content}>
          {loaded && !messages.length && <div className="chat-empty">{t("empty")}</div>}
          {shown.map((m, i) => (
            <MessageRow
              key={m.id}
              m={m}
              prev={shown[i - 1]}
              forms={forms}
              role={roles[m.sender]}
              names={names}
              cards={cards}
              groupId={groupId}
              waiting={waiting.has(m.id)}
              choice={choices.get(m.id)}
              reply={replies.get(m.id)}
              quoted={m.reply_to ? byId.get(m.reply_to) : undefined}
              readBy={receipts.get(m.id)?.read}
              unreadBy={receipts.get(m.id)?.unread}
              fresh={baseline !== null && m.id > baseline}
              showsRun={lastOfRun.has(m.id)}
            />
          ))}
        </div>
      </div>
      <Composer
        groupId={groupId}
        members={members}
        cards={cards}
        forms={forms}
        notice={paused && !working.length ? <div className="composer-notice">{t("paused")}</div> : null}
      />
    </div>
  );
}
