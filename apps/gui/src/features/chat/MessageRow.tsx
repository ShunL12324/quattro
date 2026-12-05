// One message in the conversation, with its ghost quick actions.
import { Fragment, memo, useEffect, useRef, useState } from "react";

import { Avatar, Flag, Icon } from "../../design";
import { type Card, type Message, type Turn } from "../../lib/api";
import { dayLabel, fileName, hhmm, previewText } from "../../lib/format";
import { actions, useStore } from "../../lib/store";
import { Files } from "./Files";
import { MarkdownBody } from "./Markdown";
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
    const firstLine = m.text
      .split("\n")
      .map((l) => l.trim())
      .find(Boolean);
    const title = (
      firstLine || (m.attachments[0] ? fileName(m.attachments[0]) : `来自 ${m.sender} 的消息 #${m.id}`)
    ).slice(0, 80);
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
      <button className="icon-btn" title="回复这条" onClick={() => actions.reply(groupId, m.id)}>
        <Icon name="reply" size={16} />
      </button>
      <button className={`icon-btn ${copied ? "done" : ""}`} title={copied ? "已复制" : "复制"} onClick={copy}>
        <Icon name={copied ? "check" : "copy"} size={16} />
      </button>
      <button
        className={`icon-btn ${carded ? "done" : ""}`}
        aria-busy={carding}
        title={carded ? "已转成任务卡" : "转成任务卡"}
        onClick={toCard}
      >
        <Icon name={carded ? "check" : "tasks"} size={16} />
      </button>
      {/* when it was said: with the actions, for every message (the boss's too) */}
      <time className="msg-time" dateTime={m.created_at} title={new Date(m.created_at).toLocaleString()}>
        {hhmm(m.created_at)}
      </time>
    </div>
  );
}

/** Who a boss message reached: those who have picked it up, and those who have not yet (names, comma-joined). */
export interface Receipt {
  read: string;
  unread: string;
}

/** 已读 under the boss's latest message: read = the member has taken it into a turn (it is responding). */
function ReadMark({ r, forms, groupId }: { r: Receipt; forms: Record<string, string>; groupId: number }) {
  const read = r.read ? r.read.split(",") : [];
  const unread = r.unread ? r.unread.split(",") : [];
  if (!read.length && !unread.length) return null;
  return (
    <div
      className="read-mark"
      title={[read.length ? `${read.join("、")} 已读` : "", unread.length ? `${unread.join("、")} 未读` : ""]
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
      {read.length > 0 && <span>已读</span>}
      {unread.length > 0 && <span className="t4">{read.length ? `${unread.length} 人未读` : "未读"}</span>}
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
  turn,
  quoted,
  receipt,
}: {
  m: Message;
  prev?: Message;
  forms: Record<string, string>;
  names: Set<string>;
  cards: Card[];
  groupId: number;
  needs: boolean;
  /** The turn this message ended, when it changed files (the 改动 chip). */
  turn?: Turn;
  quoted?: Message;
  /** Set on the boss's latest message: who has read it. */
  receipt?: Receipt;
}) {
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
  const failedMember = m.kind === "system" ? (m.text.match(/^(\S+) 这一轮失败了/)?.[1] ?? null) : null;
  // retry only while that member is still here and still failed (an old notice keeps just the log)
  const canRetry = useStore(
    (s) => !!failedMember && !!s.members[groupId]?.some((x) => x.name === failedMember && x.status === "error"),
  );
  return (
    <Fragment>
      {day && <div className="rule">{dayLabel(m.created_at)}</div>}
      {m.kind === "system" ? (
        <div
          id={`m${m.id}`}
          tabIndex={-1}
          className={`event ${/fail|error|失败|退出码/i.test(m.text) ? "event--danger" : ""}`}
        >
          <Icon
            name={
              /fail|error|失败|退出码/i.test(m.text)
                ? "warning"
                : /added|recruit|加入|招募/i.test(m.text)
                  ? "recruit"
                  : /removed|dismiss|离开|移出/i.test(m.text)
                    ? "person"
                    : "lamp"
            }
            size={14}
          />
          <span className="grow">{m.text}</span>
          {failedMember && (
            <span className="event-acts">
              <button className="btn btn--sm btn--ghost" onClick={() => actions.showMemberLog(failedMember)}>
                看日志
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
                  重试
                </button>
              )}
            </span>
          )}
        </div>
      ) : m.sender === "boss" ? (
        <div className="msg msg--boss" tabIndex={-1} id={`m${m.id}`}>
          <div className="bubble">
            {quote}
            {m.text && <MarkdownBody text={m.text} names={names} cards={cards} />}
            <Files paths={m.attachments} />
          </div>
          {receipt && <ReadMark r={receipt} forms={forms} groupId={groupId} />}
          <Actions m={m} groupId={groupId} />
        </div>
      ) : (
        <div className={`msg ${needs ? "msg--needs" : ""}`} tabIndex={-1} id={`m${m.id}`}>
          <Avatar form={forms[m.sender]} seed={`${groupId}:${m.sender}`} title={m.sender} />
          <div className="msg-main">
            <div className="msg-head">
              <span className="msg-name">{m.sender}</span>
              {needs && <Flag kind="needs" />}
              {m.kind === "ask" && !needs && (
                <span className="decided">
                  <Icon name="check" size={12} />
                  已决定
                </span>
              )}
            </div>
            {quote}
            {m.text && (
              <div className="msg-body">
                <MarkdownBody text={m.text} names={names} cards={cards} />
              </div>
            )}
            <Files paths={m.attachments} />
            {turn && (
              <button
                className="turn-chip"
                title={turn.files.length === 1 ? "看这个文件改了什么" : "看这一轮改了哪些文件"}
                onClick={() => actions.showChanges(true, turn.run, turn.files.length === 1 ? turn.files[0].path : null)}
              >
                <Icon name="branch" size={12} />
                本轮改动 · {turn.files.length} 个文件
              </button>
            )}
            <Actions m={m} groupId={groupId} />
          </div>
        </div>
      )}
    </Fragment>
  );
});
