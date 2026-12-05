// The conversation: messages with inline @ mentions and #card refs, attachments,
// reply quotes, ghost quick actions, and the "XXX 正在输入" row above the composer.
import { Fragment, memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import Markdown, { defaultUrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";
import { inTauri, type Card, type Member, type Message } from "./api";
import { Avatar, Flag, Icon, Pips, STATUS_STAGE, formsFor } from "./design";
import { actions, typingFor, useStore, waitingOnBoss } from "./store";
import { dayLabel, fileName, hhmm, previewText } from "./ui";
import { Composer } from "./composer";

const EMPTY: never[] = [];

/** Turns @name and #N / #card-N into links the renderer draws as tokens (outside code). */
function tokenize(text: string, names: Set<string>, cards: Set<number>) {
  return text
    .split(/(```[\s\S]*?```|`[^`\n]*`)/g)
    .map((part, i) =>
      i % 2
        ? part
        : part
            .replace(/(^|[^\w/])@([a-z][\w-]*)/g, (m, p, n) => (names.has(n) || n === "boss" || n === "all" ? `${p}[@${n}](mention:${n})` : m))
            .replace(/(^|[^\w&/#])#(?:card-)?(\d+)\b/g, (m, p, id) => (cards.has(+id) ? `${p}[#${id}](card:${id})` : m)),
    )
    .join("");
}

export function MarkdownBody({ text, names, cards }: { text: string; names: Set<string>; cards: Card[] }) {
  const ids = useMemo(() => new Set(cards.map((c) => c.id)), [cards]);
  const md = useMemo(() => tokenize(text, names, ids), [text, names, ids]);
  return (
    <Markdown remarkPlugins={[remarkGfm]} urlTransform={(url) => /^(mention:[a-z][\w-]*|card:\d+)$/.test(url) ? url : defaultUrlTransform(url)}
      components={{
        a: ({ href = "", children }) => {
          if (href.startsWith("mention:")) {
            const n = href.slice(8);
            return <span className={`mention ${n === "boss" ? "mention--boss" : ""}`}>{children}</span>;
          }
          if (href.startsWith("card:")) {
            const c = cards.find((x) => x.id === +href.slice(5));
            return c ? (
              <button type="button" className="taskref" title={`#${c.id} ${c.title}`} onClick={() => actions.openCard(c.id)}><Pips stage={STATUS_STAGE[c.status]} bare /><span className="taskref-txt">#{c.id} {c.title}</span></button>
            ) : <>{children}</>;
          }
          return (
            <a href={href} target="_blank" rel="noreferrer" onClick={(e) => {
              if (!inTauri || !/^(https?:|mailto:)/i.test(href)) return;
              e.preventDefault();
              void import("@tauri-apps/plugin-opener").then((m) => m.openUrl(href)).catch((err) => actions.fail(String(err?.message ?? err)));
            }}>{children}</a>
          );
        },
        table: ({ children }) => <div className="md-table"><table>{children}</table></div>,
      }}>
      {md}
    </Markdown>
  );
}

const isImage = (p: string) => /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(p);
export function Files({ paths }: { paths: string[] }) {
  if (!paths.length) return null;
  return (
    <div className="bubble-files">
      {paths.map((p) => (
        <span className="att" key={p} title={p}>
          <span className="att-thumb"><Icon name={isImage(p) ? "image" : "file"} size={14} /></span>
          <span className="att-name">{fileName(p)}</span>
        </span>
      ))}
    </div>
  );
}

function Actions({ m, groupId }: { m: Message; groupId: number }) {
  const api = useStore((s) => s.api)!;
  const [copied, setCopied] = useState(false);
  const [carding, setCarding] = useState(false);
  const [carded, setCarded] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(m.text);
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 1200);
    } catch (e) {
      actions.fail(String((e as Error).message || "复制失败"));
    }
  };
  const toCard = async () => {
    if (carding || carded) return;
    setCarding(true);
    const firstLine = m.text.split("\n").map((l) => l.trim()).find(Boolean);
    const title = (firstLine || (m.attachments[0] ? fileName(m.attachments[0]) : `来自 ${m.sender} 的消息 #${m.id}`)).slice(0, 80);
    try {
      await api.createCard(groupId, title, `来自 ${m.sender} 的消息 #${m.id}:\n\n${m.text}`);
      setCarded(true);
    } catch (e) {
      actions.fail(String((e as Error).message || "创建任务卡失败"));
    } finally {
      setCarding(false);
    }
  };
  return (
    <div className="msg-actions" role="toolbar" aria-label="消息操作">
      <button className="icon-btn" title="回复这条" onClick={() => actions.reply(groupId, m.id)}><Icon name="reply" size={16} /></button>
      <button className={`icon-btn ${copied ? "done" : ""}`} title={copied ? "已复制" : "复制"} onClick={copy}>
        <Icon name={copied ? "check" : "copy"} size={16} />
      </button>
      <button className={`icon-btn ${carded ? "done" : ""}`} aria-busy={carding} title={carded ? "已转成任务卡" : "转成任务卡"} onClick={toCard}>
        <Icon name={carded ? "check" : "tasks"} size={16} />
      </button>
    </div>
  );
}

const Row = memo(function Row({ m, prev, forms, names, cards, groupId, needs, quoted }: {
  m: Message; prev?: Message; forms: Record<string, string>; names: Set<string>; cards: Card[]; groupId: number; needs: boolean; quoted?: Message;
}) {
  const day = !prev || dayLabel(prev.created_at) !== dayLabel(m.created_at);
  const quoteTxt = quoted ? previewText(quoted).slice(0, 48) : "";
  const quote = quoted && (
    <button type="button" className="bubble-quote" onClick={() => {
      const target = document.getElementById(`m${quoted.id}`);
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ behavior: "smooth", block: "center" });
    }}><Icon name="reply" size={12} /><span className="bubble-quote-txt">{quoted.sender}{quoteTxt ? ` · ${quoteTxt}` : ""}</span></button>
  );
  return (
    <Fragment>
      {day && <div className="rule">{dayLabel(m.created_at)}</div>}
      {m.kind === "system" ? (
        <div id={`m${m.id}`} tabIndex={-1} className={`event ${/fail|error|失败|退出码/i.test(m.text) ? "event--danger" : ""}`}>
          <Icon name={/fail|error|失败|退出码/i.test(m.text) ? "warning" : /added|recruit|加入|招募/i.test(m.text) ? "recruit" : /removed|dismiss|离开|移出/i.test(m.text) ? "person" : "lamp"} size={14} />
          <span>{m.text}</span>
        </div>
      ) : m.sender === "boss" ? (
        <div className="msg msg--boss" tabIndex={-1} id={`m${m.id}`}>
          <div className="bubble">{quote}{m.text && <MarkdownBody text={m.text} names={names} cards={cards} />}<Files paths={m.attachments} /></div>
          <Actions m={m} groupId={groupId} />
        </div>
      ) : (
        <div className={`msg ${needs ? "msg--needs" : ""}`} tabIndex={-1} id={`m${m.id}`}>
          <Avatar form={forms[m.sender]} seed={`${groupId}:${m.sender}`} title={m.sender} />
          <div className="msg-main">
            <div className="msg-head"><span className="msg-name">{m.sender}</span>{needs && <Flag kind="needs" />}<span className="msg-time">{hhmm(m.created_at)}</span></div>
            {quote}
            {m.text && <div className="msg-body"><MarkdownBody text={m.text} names={names} cards={cards} /></div>}
            <Files paths={m.attachments} />
            <Actions m={m} groupId={groupId} />
          </div>
        </div>
      )}
    </Fragment>
  );
});

export function Typing({ names, forms }: { names: string[]; forms: Record<string, string> }) {
  if (!names.length) return null;
  return (
    <div className="typing">
      <span className="typing-avs">{names.map((n) => <Avatar key={n} form={forms[n]} size="sm" typing />)}</span>
      <span className="typing-txt"><b>{names.join("、")}</b> 正在输入</span>
      <span className="q4"><i /><i /><i /><i /></span>
    </div>
  );
}

export function ChatView({ groupId }: { groupId: number }) {
  const messages = useStore((s) => s.messages[groupId] ?? EMPTY);
  const loaded = useStore((s) => !!s.loaded[groupId]);
  const members = useStore((s) => s.members[groupId] ?? EMPTY) as Member[];
  const cards = useStore((s) => s.cards[groupId] ?? EMPTY) as Card[];
  const forms = useMemo(() => formsFor(members), [members]);
  const names = useMemo(() => new Set(members.map((m) => m.name)), [members]);
  const waiting = useMemo(() => new Set(waitingOnBoss(messages).map((m) => m.id)), [messages]);
  const typing = typingFor(messages, members);
  const byId = useMemo(() => new Map(messages.map((m) => [m.id, m])), [messages]);

  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const col = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const loadingOlder = useRef(false);
  const hasMore = useRef(true);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [messages.length, typing.length, groupId]);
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
    const reserve = new ResizeObserver(() => {
      el.style.setProperty("--dock-h", `${dock?.offsetHeight ?? 0}px`);
      if (stick.current) el.scrollTop = el.scrollHeight;
    });
    if (dock) reserve.observe(dock);
    return () => { ro.disconnect(); reserve.disconnect(); };
  }, [groupId]);
  useEffect(() => { stick.current = true; loadingOlder.current = false; hasMore.current = true; }, [groupId]);

  return (
    <div className="chat-col" ref={col}>
      <div className="chat-scroll" ref={scroller}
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
        }}>
        <div className="chat" ref={content}>
          {loaded && !messages.length && <div className="chat-empty">说一句你要什么，lead 会接手。</div>}
          {messages.map((m, i) => (
            <Row key={m.id} m={m} prev={messages[i - 1]} forms={forms} names={names} cards={cards} groupId={groupId}
              needs={waiting.has(m.id)} quoted={m.reply_to ? byId.get(m.reply_to) : undefined} />
          ))}
        </div>
      </div>
      <Composer groupId={groupId} members={members} cards={cards} forms={forms} typing={<Typing names={typing} forms={forms} />} />
    </div>
  );
}
