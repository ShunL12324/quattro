// Rendered row variants (boss, folded between-members, and regular member) and row chrome for MessageRow.
import { type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject, useRef } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, Icon } from "../../design";
import { type Message, sibling } from "../../lib/api";
import { chatMessageId, focusChatMessage } from "../../lib/focus";
import { previewText, shownName } from "../../lib/format";
import { channelName } from "../../lib/im";
import { isPaused } from "../../lib/pause";
import { actions, useStore } from "../../lib/store";
import { threadsOn } from "../../lib/threads";
import { tip } from "../../ui/tooltip";
import { Quiet } from "./Asides";
import { Between } from "./Between";
import { Decision } from "./Decision";
import { Files } from "./Files";
import { Forks } from "./Forks";
import { MarkdownBody } from "./Markdown";
import { MovedFrom, MovedTo, Where } from "./Moved";
import { RelayAvatar, RelayFrom, RelayTo } from "./Relay";
import { toMembers } from "./rows";
import { useNear, useRun } from "./runs";
import { Steps } from "./Steps";

/** Who a boss message reached: those who have picked it up, and those who have not yet (names, comma-joined). */
export interface Receipt {
  read: string;
  unread: string;
}

/** A row's element: an article, a notice or a folded wake-up note. */
export type RowEl = HTMLDivElement & HTMLDetailsElement;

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
export function Quote({ quoted, groupId }: { quoted: Message; groupId: number }) {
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

export function BossMessageRow({
  m,
  groupId,
  forms,
  names,
  rowRef,
  earlier,
  findCurrent,
  unsent,
  copied,
  quote,
  time,
  readBy,
  unreadBy,
  contextMenu,
  onContextMenu,
  onKeyDown,
}: {
  m: Message;
  groupId: number;
  forms: Record<string, string>;
  names: Set<string>;
  rowRef: RefObject<RowEl | null>;
  earlier?: boolean;
  findCurrent: boolean;
  unsent: boolean;
  copied: number;
  quote: ReactNode;
  time: ReactNode;
  readBy?: string;
  unreadBy?: string;
  contextMenu: ReactNode;
  onContextMenu: (e: MouseEvent<HTMLElement>) => void;
  onKeyDown: (e: KeyboardEvent<HTMLElement>) => void;
}) {
  const { t } = useTranslation(["chat", "common"]);
  const movedState = m.meta?.where ? "ask" : m.meta?.moved_to ? "" : undefined;
  return (
    // eslint-disable-next-line jsx-a11y-x/no-noninteractive-element-interactions -- message article exposes context menu on right-click and ContextMenu/Shift+F10 when focused
    <article
      ref={rowRef}
      className={`message own${earlier ? " earlier" : ""}${findCurrent ? " find-current" : ""}`}
      tabIndex={-1}
      id={chatMessageId(groupId, m.id)}
      onContextMenu={onContextMenu}
      onKeyDown={onKeyDown}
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
            <Forks id={m.id} groupId={groupId} except={m.meta?.moved_to && sibling(groupId, m.meta.moved_to.thread)} />
          </div>
          <Avatar form="you" title={t("common:role.you")} />
        </div>
        <div className="receipt" data-moved={movedState}>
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
}

export function BetweenMessageRow({
  m,
  groupId,
  forms,
  names,
  rowRef,
  findCurrent,
  quote,
  contextMenu,
  onContextMenu,
  onKeyDown,
}: {
  m: Message;
  groupId: number;
  forms: Record<string, string>;
  names: Set<string>;
  rowRef: RefObject<RowEl | null>;
  findCurrent: boolean;
  quote: ReactNode;
  contextMenu: ReactNode;
  onContextMenu: (e: MouseEvent<HTMLElement>) => void;
  onKeyDown: (e: KeyboardEvent<HTMLElement>) => void;
}) {
  return (
    // eslint-disable-next-line jsx-a11y-x/no-noninteractive-element-interactions -- message article exposes context menu on right-click and ContextMenu/Shift+F10 when focused
    <article
      ref={rowRef}
      className={findCurrent ? "rp-between find-current" : "rp-between"}
      tabIndex={-1}
      id={chatMessageId(groupId, m.id)}
      onContextMenu={onContextMenu}
      onKeyDown={onKeyDown}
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
}

function SenderAvatar({
  m,
  groupId,
  forms,
  openMember,
}: {
  m: Message;
  groupId: number;
  forms: Record<string, string>;
  openMember: (() => void) | null;
}) {
  const from = m.meta?.from;
  if (from) return <RelayAvatar from={from} groupId={groupId} />;
  if (openMember) {
    // the name beside it is the keyboard's way in: one tab stop per message
    return (
      <button type="button" className="message-who" tabIndex={-1} aria-hidden onClick={openMember}>
        <Avatar form={forms[m.sender]} seed={`${groupId}:${m.sender}`} />
      </button>
    );
  }
  return <Avatar form={forms[m.sender]} seed={`${groupId}:${m.sender}`} title={shownName(m.sender)} />;
}

export function MemberMessageRow({
  m,
  groupId,
  forms,
  role,
  names,
  rowRef,
  waiting,
  choice,
  answeredBelow,
  between,
  showsRun,
  findCurrent,
  copied,
  quote,
  time,
  openMember,
  contextMenu,
  onContextMenu,
  onKeyDown,
}: {
  m: Message;
  groupId: number;
  forms: Record<string, string>;
  role?: string;
  names: Set<string>;
  rowRef: RefObject<RowEl | null>;
  waiting: boolean;
  choice?: string;
  answeredBelow?: boolean;
  between: boolean;
  showsRun: boolean;
  findCurrent: boolean;
  copied: number;
  quote: ReactNode;
  time: ReactNode;
  openMember: (() => void) | null;
  contextMenu: ReactNode;
  onContextMenu: (e: MouseEvent<HTMLElement>) => void;
  onKeyDown: (e: KeyboardEvent<HTMLElement>) => void;
}) {
  const { t } = useTranslation("chat");
  const from = m.meta?.from;
  return (
    // eslint-disable-next-line jsx-a11y-x/no-noninteractive-element-interactions -- message article exposes context menu on right-click and ContextMenu/Shift+F10 when focused
    <article
      ref={rowRef}
      className={findCurrent ? "message find-current" : "message"}
      tabIndex={-1}
      id={chatMessageId(groupId, m.id)}
      onContextMenu={onContextMenu}
      onKeyDown={onKeyDown}
    >
      {/* another group's lead: that group's mark, its lead's own name, where it came from */}
      <SenderAvatar m={m} groupId={groupId} forms={forms} openMember={openMember} />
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
          <Decision
            m={m}
            groupId={groupId}
            waiting={waiting}
            choice={choice}
            answeredBelow={answeredBelow}
            names={names}
          />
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
