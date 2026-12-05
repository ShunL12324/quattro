// One message in the conversation, with its ghost quick actions.
import { Fragment, memo, useEffect, useRef, useState } from "react";

import { Avatar, Flag, Icon } from "../../design";
import { type Card, type Message } from "../../lib/api";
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
}: {
  m: Message;
  prev?: Message;
  forms: Record<string, string>;
  names: Set<string>;
  cards: Card[];
  groupId: number;
  needs: boolean;
  quoted?: Message;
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
          <span>{m.text}</span>
        </div>
      ) : m.sender === "boss" ? (
        <div className="msg msg--boss" tabIndex={-1} id={`m${m.id}`}>
          <div className="bubble">
            {quote}
            {m.text && <MarkdownBody text={m.text} names={names} cards={cards} />}
            <Files paths={m.attachments} />
          </div>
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
              <span className="msg-time">{hhmm(m.created_at)}</span>
            </div>
            {quote}
            {m.text && (
              <div className="msg-body">
                <MarkdownBody text={m.text} names={names} cards={cards} />
              </div>
            )}
            <Files paths={m.attachments} />
            <Actions m={m} groupId={groupId} />
          </div>
        </div>
      )}
    </Fragment>
  );
});
