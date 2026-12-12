// One message in the conversation, with its ghost quick actions.
import { Fragment, memo, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, Flag, Icon } from "../../design";
import { type Card, errorText, type Message } from "../../lib/api";
import { dayLabel, fullTime, hhmm, previewText } from "../../lib/format";
import { channelName } from "../../lib/im";
import { saveToLibrary } from "../../lib/library";
import { noticeDetail, noticeIcon, noticeOf, noticeText } from "../../lib/notice";
import { actions, useStore } from "../../lib/store";
import { Files } from "./Files";
import { MarkdownBody } from "./Markdown";
import { RelayAvatar, RelayFrom, RelayTo } from "./Relay";

/** The lane under a message: its time and buttons, shown on hover / focus. */
function Actions({ m, groupId }: { m: Message; groupId: number }) {
  const { t } = useTranslation(["chat", "common"]);
  const api = useStore((s) => s.api);
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(m.text);
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 1200);
    } catch (e) {
      actions.fail(String((e as Error).message || t("message.copyFailed")));
    }
  };
  return (
    <div className="msg-actions">
      <span className="msg-tools" role="toolbar" aria-label={t("message.actions")}>
        <button className="icon-btn" title={t("message.reply")} onClick={() => actions.reply(groupId, m.id)}>
          <Icon name="reply" size={16} />
        </button>
        <button
          className={`icon-btn ${copied ? "done" : ""}`}
          title={copied ? t("message.copied") : t("message.copy")}
          onClick={copy}
        >
          <Icon name={copied ? "check" : "copy"} size={16} />
        </button>
        {m.attachments.length > 0 && api && (
          // its files kept in the group library (the library's notice in the chat confirms it)
          <button
            className="icon-btn"
            title={t("message.saveToLibrary")}
            onClick={() => void saveToLibrary(api, groupId, m.attachments).catch((e) => actions.fail(errorText(e)))}
          >
            <Icon name="library" size={16} />
          </button>
        )}
        {/* when it was said: with the actions, for every message (the boss's too) */}
        <time className="msg-time" dateTime={m.created_at} title={fullTime(m.created_at)}>
          {hhmm(m.created_at)}
        </time>
      </span>
    </div>
  );
}

/** Who a boss message reached: those who have picked it up, and those who have not yet (names, comma-joined). */
export interface Receipt {
  read: string;
  unread: string;
}

/** 已读 under each boss message: read = the member has taken it into a turn. */
function ReadMark({ r, forms, groupId }: { r: Receipt; forms: Record<string, string>; groupId: number }) {
  const { t } = useTranslation(["chat", "common"]);
  const read = r.read ? r.read.split(",") : [];
  const unread = r.unread ? r.unread.split(",") : [];
  if (!read.length && !unread.length) return null;
  const sep = t("common:listSeparator");
  return (
    <div
      className="read-mark"
      title={[
        read.length ? t("readMark.readBy", { names: read.join(sep) }) : "",
        unread.length ? t("readMark.unreadBy", { names: unread.join(sep) }) : "",
      ]
        .filter(Boolean)
        .join(" · ")}
    >
      {read.length > 0 && (
        <span className="read-avs">
          {read.slice(0, 4).map((n) => (
            <Avatar key={n} form={forms[n]} seed={`${groupId}:${n}`} size="sm" />
          ))}
        </span>
      )}
      {read.length > 0 && <span>{t("readMark.read")}</span>}
      {unread.length > 0 && (
        <span className="t4">
          {read.length ? t("readMark.unreadCount", { count: unread.length }) : t("readMark.unread")}
        </span>
      )}
    </div>
  );
}

export const MessageRow = memo(function MessageRow({
  m,
  prev,
  forms,
  names,
  cards,
  groupId,
  needs,
  quoted,
  readBy,
  unreadBy,
}: {
  m: Message;
  prev?: Message;
  forms: Record<string, string>;
  names: Set<string>;
  cards: Card[];
  groupId: number;
  needs: boolean;
  quoted?: Message;
  /** On the boss's messages: who has read it and who has not yet (strings, so the row stays memo'd). */
  readBy?: string;
  unreadBy?: string;
}) {
  // memo'd: the hook re-renders it when the language changes
  const { t } = useTranslation(["chat", "common"]);
  const day = !prev || dayLabel(prev.created_at) !== dayLabel(m.created_at);
  const quoteTxt = quoted ? previewText(quoted).slice(0, 48) : "";
  const quote = quoted && (
    <button
      type="button"
      className="bubble-quote"
      onClick={() => {
        const target = document.getElementById(`m${quoted.id}`);
        target?.focus({ preventScroll: true });
        target?.scrollIntoView({ behavior: "smooth", block: "center" });
      }}
    >
      <Icon name="reply" size={12} />
      <span className="bubble-quote-txt">
        {quoted.sender}
        {quoteTxt ? ` · ${quoteTxt}` : ""}
      </span>
    </button>
  );
  const api = useStore((s) => s.api)!;
  // what a system notice says happened (its code, or an old notice recognised by its text)
  const notice = m.kind === "system" ? noticeOf(m) : null;
  const failedMember = notice?.code === "turn_failed" ? notice.params.member : null;
  // a wake-up's note is the member's own shorthand: one line, the note when the reader asks for it
  const detail = noticeDetail(notice);
  const [open, setOpen] = useState(false);
  // retry only while that member is still here and still failed (an old notice keeps just the log)
  const from = m.meta?.from;
  const canRetry = useStore(
    (s) => !!failedMember && !!s.members[groupId]?.some((x) => x.name === failedMember && x.status === "error"),
  );
  return (
    <Fragment>
      {day && <div className="rule">{dayLabel(m.created_at)}</div>}
      {m.kind === "system" ? (
        <div id={`m${m.id}`} tabIndex={-1} className={`event ${failedMember ? "event--danger" : ""}`}>
          {/* a notice from the app, not a voice in the conversation: centred and quiet */}
          {detail ? (
            <button
              type="button"
              className="event-pill event-pill--more"
              aria-expanded={open}
              title={t(open ? "notice.less" : "notice.more")}
              onClick={() => setOpen((o) => !o)}
            >
              <Icon name={noticeIcon(notice)} size={13} />
              <span className="event-text event-text--line">{noticeText(m)}</span>
              <span className="event-time">{hhmm(m.created_at)}</span>
            </button>
          ) : (
            <span className="event-pill">
              <Icon name={noticeIcon(notice)} size={13} />
              <span className="event-text">{noticeText(m)}</span>
              <span className="event-time">{hhmm(m.created_at)}</span>
            </span>
          )}
          {detail && open && <span className="event-detail">{detail}</span>}
          {failedMember && (
            <span className="event-acts">
              <button className="btn btn--sm btn--ghost" onClick={() => actions.showMemberLog(failedMember)}>
                {t("notice.log")}
              </button>
              {canRetry && (
                <button
                  className="btn btn--sm btn--ghost"
                  onClick={() =>
                    void api
                      .memberAction(groupId, failedMember, "retry")
                      .catch((e) => actions.fail(String((e as Error).message)))
                  }
                >
                  {t("common:action.retry")}
                </button>
              )}
            </span>
          )}
        </div>
      ) : m.sender === "boss" ? (
        <div className="msg msg--boss" tabIndex={-1} id={`m${m.id}`}>
          {/* the lane under the bubble spans it: a "via" tag at its left edge; the time and buttons, then 已读, at its right */}
          <div className="boss-col">
            <div className="bubble">
              {quote}
              {m.text && <MarkdownBody text={m.text} names={names} cards={cards} />}
              <Files paths={m.attachments} groupId={groupId} />
              <RelayTo m={m} groupId={groupId} />
            </div>
            <div className="boss-lane">
              {m.meta?.via && (
                <span className="im-tag">
                  {m.meta.voice
                    ? t("message.viaVoice", { channel: channelName(m.meta.via) })
                    : t("message.via", { channel: channelName(m.meta.via) })}
                </span>
              )}
              <Actions m={m} groupId={groupId} />
              {readBy !== undefined && (
                <ReadMark r={{ read: readBy, unread: unreadBy ?? "" }} forms={forms} groupId={groupId} />
              )}
            </div>
          </div>
        </div>
      ) : (
        <div className={`msg ${needs ? "msg--needs" : ""}`} tabIndex={-1} id={`m${m.id}`}>
          {/* another group's lead: that group's mark, its lead's own name, where it came from */}
          {from ? (
            <RelayAvatar group={from.group} />
          ) : (
            <Avatar form={forms[m.sender]} seed={`${groupId}:${m.sender}`} title={m.sender} />
          )}
          <div className="msg-main">
            <div className="msg-head">
              <span className="msg-name">{from ? from.lead : m.sender}</span>
              <RelayFrom m={m} groupId={groupId} />
              {needs && <Flag kind="needs" />}
              {m.meta?.im && (
                <span className="im-tag">{t("message.pushedTo", { channel: channelName(m.meta.im) })}</span>
              )}
              {m.kind === "ask" && !needs && (
                <span className="decided">
                  <Icon name="check" size={12} />
                  {t("message.decided")}
                </span>
              )}
            </div>
            {quote}
            {m.text && (
              <div className="msg-body">
                <MarkdownBody text={m.text} names={names} cards={cards} />
              </div>
            )}
            <Files paths={m.attachments} groupId={groupId} />
            <RelayTo m={m} groupId={groupId} />
            <Actions m={m} groupId={groupId} />
          </div>
        </div>
      )}
    </Fragment>
  );
});
