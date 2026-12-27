// One row of the conversation (design/js/pages/main.js message(), system()): a member's message with
// its head line (name, role, time and actions on hover), the boss's bubble with its receipt line, or a
// quiet centred notice. (A day's divider is a row of its own: ChatView.)
import { memo, type ReactNode, type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, Icon } from "../../design";
import { arrive } from "../../design/motion";
import { errorText, type Message, sibling, UNSENT } from "../../lib/api";
import { chatMessageId, focusChatMessage } from "../../lib/focus";
import { askPrompt, fullTime, hhmm, previewText, shownName } from "../../lib/format";
import { channelName } from "../../lib/im";
import { saveToLibrary } from "../../lib/library";
import { noticeDetail, noticeIcon, noticeKind, noticeOf, noticeText, noticeTone } from "../../lib/notice";
import { isPaused } from "../../lib/pause";
import { actions, useStore } from "../../lib/store";
import { threadsOn } from "../../lib/threads";
import { type Action, ContextMenu } from "../../ui/Actions";
import { anchorFromElement, isContextMenuKey } from "../../ui/contextMenu";
import { tip } from "../../ui/tooltip";
import { ChatMessageContext } from "../media/chatMedia";
import { Quiet } from "./Asides";
import { Between } from "./Between";
import { Decision } from "./Decision";
import { Failure } from "./Failure";
import { Files } from "./Files";
import { Forks } from "./Forks";
import { MarkdownBody } from "./Markdown";
import { moveAction } from "./moveAction";
import { MovedFrom, MovedTo, Where } from "./Moved";
import { RelayAvatar, RelayFrom, RelayTo } from "./Relay";
import { betweenMembers, foldsAway, keyOf, toMembers } from "./rows";
import { useNear, useRun } from "./runs";
import { Steps } from "./Steps";

/** Primary hover action (reply) + transient copied confirmation, kept inside the row's own space.
 *  Secondary actions (copy, save to library, view member profile) live in the row's right-click menu. */
function MessageActions({ m, groupId, copied }: { m: Message; groupId: number; copied: number }) {
  const { t } = useTranslation("chat");
  const threads = useStore((s) => threadsOn(s.groups, groupId));
  return (
    <span className="actions line" role="toolbar" aria-label={t("message.actions")}>
      {copied > 0 && (
        <small className="copied" role="status">
          {t("message.copied")}
        </small>
      )}
      <button
        type="button"
        className="tool mini"
        {...tip(t("message.reply"))}
        aria-label={t("message.reply")}
        onClick={() => actions.reply(groupId, m.id)}
      >
        <Icon name="reply" size={15} />
      </button>
      {threads && (
        <button
          type="button"
          className="tool mini"
          {...tip(t("message.fork"))}
          aria-label={t("message.fork")}
          onClick={() => actions.fork(groupId, m.id)}
        >
          <Icon name="branch" size={15} />
        </button>
      )}
    </span>
  );
}

/** Who a boss message reached: those who have picked it up, and those who have not yet (names, comma-joined). */
export interface Receipt {
  read: string;
  unread: string;
}

/** 已读 in the receipt line: read = the member has taken it into a turn. */
function ReadMark({ r, forms, groupId }: { r: Receipt; forms: Record<string, string>; groupId: number }) {
  const { t } = useTranslation(["chat", "common"]);
  const paused = useStore((s) => isPaused(s.pause, s.groups, groupId));
  const read = r.read ? r.read.split(",") : [];
  const unread = r.unread ? r.unread.split(",") : [];
  if (!read.length && !unread.length) return null;
  const sep = t("common:listSeparator");
  const waits = paused && t("readMark.waits");
  return (
    <span
      className="read-mark"
      {...tip(
        [
          read.length ? t("readMark.readBy", { names: read.join(sep) }) : "",
          unread.length ? t("readMark.unreadBy", { names: unread.join(sep) }) : "",
        ]
          .filter(Boolean)
          .join(" · "),
      )}
    >
      {read.length > 0 && <Icon name="seen" size={14} />}
      {read.length > 0 && (
        <span className="read-avs faces">
          {read.slice(0, 4).map((n) => (
            <Avatar key={n} form={forms[n]} seed={`${groupId}:${n}`} size="sm" />
          ))}
        </span>
      )}
      {read.length > 0 && <span className="seen">{t("readMark.read")}</span>}
      {unread.length > 0 && (
        <span>
          {waits || (read.length ? t("readMark.unreadCount", { count: unread.length }) : t("readMark.unread"))}
        </span>
      )}
    </span>
  );
}

/** The quoted message a reply answers: a line that jumps to it. */
function Quote({ quoted, groupId }: { quoted: Message; groupId: number }) {
  const { t } = useTranslation("common");
  const text = previewText(quoted).slice(0, 80);
  const who = quoted.sender === "boss" ? t("role.you") : shownName(quoted.sender);
  return (
    <button type="button" className="quote" onClick={() => void focusChatMessage(groupId, quoted.id, "smooth")}>
      <Icon name="reply" size={14} />
      <span className="clip">
        {who}
        {text ? ` · ${text}` : ""}
      </span>
    </button>
  );
}

/** The turn that posted a message, read when the row nears the view. */
function RunSummary({ groupId, runId, member }: { groupId: number; runId: number; member: string }) {
  const slot = useRef<HTMLDivElement>(null);
  const near = useNear(slot, true);
  const run = useRun(groupId, runId, member, near);
  return <div ref={slot}>{run && <Steps run={run} />}</div>;
}

/** A row's element: an article, a notice or a folded wake-up note. */
type RowEl = HTMLDivElement & HTMLDetailsElement;

/** An event from the app (design .event-line): an icon for its kind and one quiet line; its kind in
 *  words and the whole of it in the tip (also on a click). A failed turn says more (Failure). */
function Notice({ m, groupId, rowRef }: { m: Message; groupId: number; rowRef: RefObject<RowEl | null> }) {
  const notice = noticeOf(m);
  return notice?.code === "turn_failed" ? (
    <Failure m={m} groupId={groupId} failed={notice.params} rowRef={rowRef} />
  ) : (
    <Event m={m} groupId={groupId} rowRef={rowRef} />
  );
}

function Event({ m, groupId, rowRef }: { m: Message; groupId: number; rowRef: RefObject<RowEl | null> }) {
  const { t } = useTranslation("chat");
  const notice = noticeOf(m);
  const detail = noticeDetail(notice);
  const thread =
    notice?.code === "thread_closed" || notice?.code === "thread_started"
      ? sibling(groupId, notice.params.thread)
      : null;
  const threadHere = useStore((s) => thread !== null && s.groups.some((g) => g.id === thread));
  const text = noticeText(m);
  const when = hhmm(m.created_at);
  const tone = noticeTone(notice);
  // the tip names the kind of event first (派发任务 · 20:09), then says it in full
  const kind = noticeKind(notice);
  const full = detail ? `${kind} · ${when}\n${text} · ${detail}` : `${kind} · ${fullTime(m.created_at)}\n${text}`;
  const [menuPos, setMenuPos] = useState<{ x: number; y: number } | null>(null);
  const menuItems: Action[] = [
    {
      id: "copy",
      label: t("message.copy"),
      icon: "copy",
      key: "C",
      onSelect: () =>
        void navigator.clipboard
          .writeText(detail ? `${text} · ${detail}` : text)
          .catch((e) => actions.fail((e as Error).message || t("message.copyFailed"))),
    },
  ];
  return (
    // eslint-disable-next-line jsx-a11y-x/no-static-element-interactions -- notice row exposes context menu on right-click and ContextMenu/Shift+F10 when focused
    <div
      ref={rowRef}
      className={`event-line${tone ? ` tone-${tone}` : ""}`}
      id={chatMessageId(groupId, m.id)}
      tabIndex={-1}
      onContextMenu={(e) => {
        e.preventDefault();
        setMenuPos({ x: e.clientX, y: e.clientY });
      }}
      onKeyDown={(e) => {
        if (!isContextMenuKey(e)) return;
        e.preventDefault();
        setMenuPos(anchorFromElement(e.currentTarget));
      }}
    >
      <button type="button" className="event-text" {...tip(full)}>
        <Icon name={noticeIcon(notice)} size={15} />
        <span className="clip">{text}</span>
      </button>
      {threadHere && (
        <div className="event-actions line">
          <button type="button" className="btn ghost mini" onClick={() => void actions.open(thread!)}>
            {t("notice.openThread")}
          </button>
        </div>
      )}
      {menuPos && (
        <ContextMenu
          label={t("message.actions")}
          items={menuItems}
          pos={menuPos}
          onClose={(refocus) => {
            setMenuPos(null);
            if (refocus) rowRef.current?.focus({ preventScroll: true });
          }}
        />
      )}
    </div>
  );
}

/** Consecutive ordinary events folded into one line, 'N 条动态 ›' (design .event-group). */
export function EventGroup({
  groupId,
  first,
  count,
  children,
}: {
  groupId: number;
  first: number;
  count: number;
  children: ReactNode;
}) {
  const { t } = useTranslation("chat");
  return (
    <details className="event-group" id={`${chatMessageId(groupId, first)}-events`}>
      <summary className="event-text">
        <Icon name="history" size={14} />
        <span>{t("notice.events", { count })}</span>
        <Icon name="chevron-right" size={12} />
      </summary>
      <div className="event-lines stack">{children}</div>
    </details>
  );
}

/** New messages that have arrived on screen, by group and id. */
const arrived = new Set<string>();

export const MessageRow = memo(function MessageRow({
  m,
  forms,
  role,
  names,
  groupId,
  earlier,
  waiting,
  choice,
  reply,
  quoted,
  readBy,
  unreadBy,
  fresh,
  showsRun,
  findCurrent = false,
}: {
  m: Message;
  forms: Record<string, string>;
  /** The sender's title or role (members only). */
  role?: string;
  names: Set<string>;
  groupId: number;
  /** A boss message with a later one below it: its receipt line stays without the readers. */
  earlier?: boolean;
  /** A decision still waiting on the boss. */
  waiting: boolean;
  /** On a decision: the option the boss picked. */
  choice?: string;
  /** On a decision: the boss's answer in words (their reply to it), when not an option. */
  reply?: string;
  quoted?: Message;
  /** On the boss's messages: who has read it and who has not yet (strings, so the row stays memo'd). */
  readBy?: string;
  unreadBy?: string;
  /** Arrived while the conversation was open: it enters with design's arrival. */
  fresh: boolean;
  /** The last message of its turn: the turn's summary goes under it. */
  showsRun: boolean;
  /** Active match of the in-conversation find bar (design/css/find.css .find-current). */
  findCurrent?: boolean;
}) {
  // memo'd: the hook re-renders it when the language changes
  const { t } = useTranslation(["chat", "common"]);
  const threads = useStore((s) => threadsOn(s.groups, groupId));
  const api = useStore((s) => s.api);
  const row = useRef<RowEl>(null);
  const [menuPos, setMenuPos] = useState<{ x: number; y: number; text?: string } | null>(null);
  const [copied, setCopied] = useState(0);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(0), 1200);
    return () => clearTimeout(timer);
  }, [copied]);
  useLayoutEffect(() => {
    // once: a row drawn again as it scrolls back into view does not arrive again
    if (fresh && !arrived.has(`${groupId}:${keyOf(m)}`)) {
      arrived.add(`${groupId}:${keyOf(m)}`);
      // A sent line comes from the composer. Replies settle a shorter distance.
      arrive(row.current, 0, m.sender === "boss" ? 12 : 4);
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- arrival animation runs once on mount for fresh messages
  const from = m.meta?.from;
  const quote = quoted && <Quote groupId={groupId} quoted={quoted} />;
  const time = (
    <time dateTime={m.created_at} {...tip(fullTime(m.created_at))}>
      {hhmm(m.created_at)}
    </time>
  );

  // `text`: what was selected in this message when its menu opened; 复制 then copies that alone
  const copyMessage = async (text?: string) => {
    try {
      await navigator.clipboard.writeText(text || askPrompt(m));
      setCopied((n) => n + 1);
    } catch (e) {
      actions.fail((e as Error).message || t("message.copyFailed"));
    }
  };

  // on its way to the daemon: nothing can refer to it yet
  const unsent = m.id >= UNSENT;
  const openContext = (e: React.MouseEvent<HTMLElement>) => {
    if ((e.target as HTMLElement).closest("input, textarea")) return;
    e.preventDefault();
    if (unsent) return;
    const sel = window.getSelection();
    const text = sel && !sel.isCollapsed && row.current?.contains(sel.anchorNode) ? sel.toString().trim() : "";
    setMenuPos({ x: e.clientX, y: e.clientY, text });
  };

  const keyContext = (e: React.KeyboardEvent<HTMLElement>) => {
    if (!isContextMenuKey(e)) return;
    if ((e.target as HTMLElement).closest("input, textarea")) return;
    e.preventDefault();
    if (!unsent) setMenuPos(anchorFromElement(e.currentTarget));
  };

  const contextItems: Action[] = [
    {
      id: "reply",
      label: t("message.reply"),
      icon: "reply",
      key: "R",
      onSelect: () => actions.reply(groupId, m.id),
    },
    {
      id: "copy",
      label: t("message.copy"),
      icon: "copy",
      key: "C",
      onSelect: () => void copyMessage(menuPos?.text),
    },
  ];
  if (threads)
    contextItems.push({
      id: "fork",
      label: t("message.fork"),
      icon: "branch",
      key: "B",
      onSelect: () => actions.fork(groupId, m.id),
    });
  if (menuPos) contextItems.push(...moveAction(groupId, m));
  if (m.attachments.length > 0 && api) {
    contextItems.push({
      id: "save",
      label: t("message.saveToLibrary"),
      icon: "library",
      key: "S",
      onSelect: () => void saveToLibrary(api, groupId, m.attachments).catch((e) => actions.fail(errorText(e))),
    });
  }
  // the sender's portrait and name open its details (a member still in the group)
  const openMember = m.sender !== "boss" && !from && forms[m.sender] ? () => actions.openMember(m.sender) : null;

  const contextMenu = menuPos && (
    <ContextMenu
      label={t("message.actions")}
      items={contextItems}
      pos={menuPos}
      onClose={(refocus) => {
        setMenuPos(null);
        if (refocus) row.current?.focus({ preventScroll: true });
      }}
    />
  );

  // said between members, not to the boss
  const between = betweenMembers(m, names);
  let body;
  if (m.kind === "system") {
    body = <Notice m={m} groupId={groupId} rowRef={row} />;
  } else if (m.sender === "boss") {
    body = (
      // eslint-disable-next-line jsx-a11y-x/no-noninteractive-element-interactions -- message article exposes context menu on right-click and ContextMenu/Shift+F10 when focused
      <article
        ref={row}
        className={`message own${earlier ? " earlier" : ""}${findCurrent ? " find-current" : ""}`}
        tabIndex={-1}
        id={chatMessageId(groupId, m.id)}
        onContextMenu={openContext}
        onKeyDown={keyContext}
      >
        <div className="message-in">
          {quote}
          <div className="own-row">
            {!unsent && <MessageActions m={m} groupId={groupId} copied={copied} />}
            <div className="own-content">
              {m.text && (
                <div className="text bubble">
                  <MarkdownBody text={m.text} names={names} />
                </div>
              )}
              <Files
                paths={m.attachments}
                groupId={groupId}
                messageId={m.id}
                sender={m.sender}
                createdAt={m.created_at}
              />
              <RelayTo m={m} groupId={groupId} />
              <Forks
                id={m.id}
                groupId={groupId}
                except={m.meta?.moved_to && sibling(groupId, m.meta.moved_to.thread)}
              />
            </div>
            <Avatar form="you" title={t("common:role.you")} />
          </div>
          <div className="receipt" data-moved={m.meta?.where ? "ask" : m.meta?.moved_to ? "" : undefined}>
            {m.meta?.via && (
              <span className="im-tag">
                {m.meta.voice
                  ? t("message.viaVoice", { channel: channelName(m.meta.via) })
                  : t("message.via", { channel: channelName(m.meta.via) })}
              </span>
            )}
            <MovedFrom m={m} groupId={groupId} />
            {time}
            {m.meta?.moved_to && <MovedTo m={m} groupId={groupId} />}
            {m.meta?.where && <Where m={m} groupId={groupId} />}
            {readBy !== undefined && !m.meta?.moved_to && !m.meta?.where && (
              <ReadMark r={{ read: readBy, unread: unreadBy ?? "" }} forms={forms} groupId={groupId} />
            )}
          </div>
        </div>
        {contextMenu}
      </article>
    );
  } else if (foldsAway(m, names)) {
    // one of a folded stretch (Talk)
    body = (
      // eslint-disable-next-line jsx-a11y-x/no-noninteractive-element-interactions -- message article exposes context menu on right-click and ContextMenu/Shift+F10 when focused
      <article
        ref={row}
        className={findCurrent ? "rp-between find-current" : "rp-between"}
        tabIndex={-1}
        id={chatMessageId(groupId, m.id)}
        onContextMenu={openContext}
        onKeyDown={keyContext}
      >
        <Between m={m} to={toMembers(m, names)} groupId={groupId} form={forms[m.sender]}>
          {quote}
          {m.text && (
            <Quiet text={m.text} whole={findCurrent}>
              <MarkdownBody text={m.text} names={names} />
            </Quiet>
          )}
          <Files paths={m.attachments} groupId={groupId} messageId={m.id} sender={m.sender} createdAt={m.created_at} />
          <RelayTo m={m} groupId={groupId} />
          <Forks id={m.id} groupId={groupId} />
        </Between>
        {contextMenu}
      </article>
    );
  } else {
    body = (
      // eslint-disable-next-line jsx-a11y-x/no-noninteractive-element-interactions -- message article exposes context menu on right-click and ContextMenu/Shift+F10 when focused
      <article
        ref={row}
        className={findCurrent ? "message find-current" : "message"}
        tabIndex={-1}
        id={chatMessageId(groupId, m.id)}
        onContextMenu={openContext}
        onKeyDown={keyContext}
      >
        {/* another group's lead: that group's mark, its lead's own name, where it came from */}
        {from ? (
          <RelayAvatar from={from} groupId={groupId} />
        ) : openMember ? (
          // the name beside it is the keyboard's way in: one tab stop per message
          <button type="button" className="message-who" tabIndex={-1} aria-hidden onClick={openMember}>
            <Avatar form={forms[m.sender]} seed={`${groupId}:${m.sender}`} />
          </button>
        ) : (
          <Avatar form={forms[m.sender]} seed={`${groupId}:${m.sender}`} title={shownName(m.sender)} />
        )}
        <div className="message-in">
          <div className="by">
            {openMember ? (
              <button
                type="button"
                className="message-name"
                aria-label={t("message.viewMember", { name: shownName(m.sender) })}
                onClick={openMember}
              >
                <b>{shownName(m.sender)}</b>
              </button>
            ) : (
              <b>{from ? from.lead : shownName(m.sender)}</b>
            )}
            {!from && role && <small className="clip sender-role">{role}</small>}
            <RelayFrom m={m} groupId={groupId} />
            {m.meta?.im && <span className="im-tag">{t("message.pushedTo", { channel: channelName(m.meta.im) })}</span>}
            {time}
            <MessageActions m={m} groupId={groupId} copied={copied} />
          </div>
          {quote}
          {m.kind === "ask" ? (
            <Decision m={m} groupId={groupId} waiting={waiting} choice={choice} reply={reply} names={names} />
          ) : (
            m.text &&
            (between ? (
              <Quiet text={m.text} whole={findCurrent}>
                <MarkdownBody text={m.text} names={names} />
              </Quiet>
            ) : (
              <div className="text">
                <MarkdownBody text={m.text} names={names} />
              </div>
            ))
          )}
          <Files paths={m.attachments} groupId={groupId} messageId={m.id} sender={m.sender} createdAt={m.created_at} />
          <RelayTo m={m} groupId={groupId} />
          <Forks id={m.id} groupId={groupId} />
          {showsRun && m.run_id != null && m.run_id > 0 && (
            <RunSummary groupId={groupId} runId={m.run_id} member={m.sender} />
          )}
        </div>
        {contextMenu}
      </article>
    );
  }
  return <ChatMessageContext value={m.id}>{body}</ChatMessageContext>;
});
