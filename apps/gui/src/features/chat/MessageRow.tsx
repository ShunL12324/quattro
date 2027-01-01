// One row of the conversation (design/js/pages/main.js message(), system()): a member's message with
// its head line (name, role, time and actions on hover), the boss's bubble with its receipt line, or a
// quiet centred notice. (A day's divider is a row of its own: ChatView.)
import type { TFunction } from "i18next";
import { memo, type ReactNode, type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { arrive } from "../../design/motion";
import { type Api, errorText, type Message, sibling, UNSENT } from "../../lib/api";
import { chatMessageId } from "../../lib/focus";
import { askPrompt, fullTime, hhmm } from "../../lib/format";
import { saveToLibrary } from "../../lib/library";
import { noticeDetail, noticeIcon, noticeKind, noticeOf, noticeText, noticeTone } from "../../lib/notice";
import { actions, useStore } from "../../lib/store";
import { threadsOn } from "../../lib/threads";
import { type Action, ContextMenu } from "../../ui/Actions";
import { anchorFromElement, isContextMenuKey } from "../../ui/contextMenu";
import { tip } from "../../ui/tooltip";
import { ChatMessageContext } from "../media/chatMedia";
import { Failure } from "./Failure";
import {
  BetweenMessageRow,
  BossMessageRow,
  MemberMessageRow,
  Quote,
  type Receipt,
  type RowEl,
} from "./MessageRowParts";
import { moveAction } from "./moveAction";
import { betweenMembers, foldsAway, keyOf } from "./rows";

export type { Receipt };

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

function buildContextItems(opts: {
  m: Message;
  groupId: number;
  threads: boolean;
  api: Api | null;
  menuPos: { x: number; y: number; text?: string } | null;
  copyMessage: (text?: string) => Promise<void>;
  t: TFunction<["chat", "common"]>;
}): Action[] {
  const { m, groupId, threads, api, menuPos, copyMessage, t } = opts;
  const items: Action[] = [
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
  if (threads) {
    items.push({
      id: "fork",
      label: t("message.fork"),
      icon: "branch",
      key: "B",
      onSelect: () => actions.fork(groupId, m.id),
    });
  }
  if (menuPos) items.push(...moveAction(groupId, m));
  if (m.attachments.length > 0 && api) {
    items.push({
      id: "save",
      label: t("message.saveToLibrary"),
      icon: "library",
      key: "S",
      onSelect: () => void saveToLibrary(api, groupId, m.attachments).catch((e) => actions.fail(errorText(e))),
    });
  }
  return items;
}

/** New messages that have arrived on screen, by group and id. */
const arrived = new Set<string>();

interface MessageRowProps {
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
  /** On a decision: the boss answered in words, which stand in their own message further down. */
  answeredBelow?: boolean;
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
}

export const MessageRow = memo(function MessageRow({
  m,
  forms,
  role,
  names,
  groupId,
  earlier,
  waiting,
  choice,
  answeredBelow,
  quoted,
  readBy,
  unreadBy,
  fresh,
  showsRun,
  findCurrent = false,
}: MessageRowProps) {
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

  const contextItems = buildContextItems({ m, groupId, threads, api, menuPos, copyMessage, t });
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

  // the sender's portrait and name open its details (a member still in the group)
  const openMember =
    m.sender !== "boss" && !m.meta?.from && forms[m.sender] ? () => actions.openMember(m.sender) : null;

  let body: ReactNode;
  if (m.kind === "system") {
    body = <Notice m={m} groupId={groupId} rowRef={row} />;
  } else if (m.sender === "boss") {
    body = (
      <BossMessageRow
        m={m}
        groupId={groupId}
        forms={forms}
        names={names}
        rowRef={row}
        earlier={earlier}
        findCurrent={findCurrent}
        unsent={unsent}
        copied={copied}
        quote={quote}
        time={time}
        readBy={readBy}
        unreadBy={unreadBy}
        contextMenu={contextMenu}
        onContextMenu={openContext}
        onKeyDown={keyContext}
      />
    );
  } else if (foldsAway(m, names)) {
    // one of a folded stretch (Talk)
    body = (
      <BetweenMessageRow
        m={m}
        groupId={groupId}
        forms={forms}
        names={names}
        rowRef={row}
        findCurrent={findCurrent}
        quote={quote}
        contextMenu={contextMenu}
        onContextMenu={openContext}
        onKeyDown={keyContext}
      />
    );
  } else {
    body = (
      <MemberMessageRow
        m={m}
        groupId={groupId}
        forms={forms}
        role={role}
        names={names}
        rowRef={row}
        waiting={waiting}
        choice={choice}
        answeredBelow={answeredBelow}
        between={betweenMembers(m, names)}
        showsRun={showsRun}
        findCurrent={findCurrent}
        copied={copied}
        quote={quote}
        time={time}
        openMember={openMember}
        contextMenu={contextMenu}
        onContextMenu={openContext}
        onKeyDown={keyContext}
      />
    );
  }
  return <ChatMessageContext value={m.id}>{body}</ChatMessageContext>;
});
