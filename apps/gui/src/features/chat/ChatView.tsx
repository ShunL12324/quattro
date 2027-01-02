// The conversation (design .conversation): the message stream, which keeps to the bottom, and the dock
// with the composer below it. The stream is a virtual list (@tanstack/react-virtual): only the rows
// near the view are in the page, each measured once drawn, however long the conversation. It is
// anchored to its end: it opens at the newest message and follows new ones while the reader is there;
// older pages arriving above and rows growing out of view keep the reader's rows where they are.
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import type { Message } from "../../lib/api";
import { dayLabel, hhmm } from "../../lib/format";
import { usePrefs } from "../../lib/prefs";
import { PaneState } from "../../ui/PaneState";
import { Asides } from "./Asides";
import { ChatComposer, JumpLatest } from "./ChatDock";
import { syncHeightsFontKey } from "./chatScrollDom";
import { ChatLoading } from "./ChatStates";
import { isFollowupRow, useChatViewData } from "./chatViewData";
import { NewThread } from "./Forks";
import { EventGroup, MessageRow } from "./MessageRow";
import type { Row } from "./rows";
import { Talk } from "./Talk";
import { useChatScroll } from "./useChatScroll";

export function ChatView({ groupId }: { groupId: number }) {
  const { t } = useTranslation("chat");
  const { uiSize, chatSize } = usePrefs();
  const fontKey = `${uiSize}:${chatSize}`;
  syncHeightsFontKey(fontKey);

  // the first message of the part this view works with (./part); 0: all that are held
  const [from, setFrom] = useState(0);
  const scroller = useRef<HTMLDivElement>(null);
  const streamRef = useRef<HTMLDivElement>(null);
  const afterList = useRef<HTMLSpanElement>(null);
  const data = useChatViewData(groupId, from);
  const scroll = useChatScroll({
    groupId,
    fontKey,
    chatSize,
    from,
    setFrom,
    taken: data.taken,
    sending: data.sending,
    part: data.part,
    shown: data.shown,
    rows: data.rows,
    names: data.names,
    byId: data.byId,
    ready: data.ready,
    findHere: data.findHere,
    findCurrentId: data.findCurrentId,
    findTerm: data.findTerm,
    findHitIds: data.findHitIds,
    scroller,
    streamRef,
    afterList,
  });

  const one = (m: Message) => {
    const receipt = data.receiptOf(m);
    return (
      <MessageRow
        key={m.id}
        m={m}
        forms={data.forms}
        role={data.roles[m.sender]}
        names={data.names}
        groupId={groupId}
        earlier={m.id < data.lastOwn && m.sender === "boss"}
        waiting={data.waiting.has(m.id)}
        choice={data.choices.get(m.id)}
        answeredBelow={data.replies.has(m.id)}
        quoted={m.reply_to ? data.byId.get(m.reply_to) : undefined}
        readBy={receipt?.read}
        unreadBy={receipt?.unread}
        fresh={data.baseline !== null && m.id > data.baseline}
        showsRun={data.lastOfRun.has(m.id)}
        findCurrent={data.findCurrentId === m.id}
      />
    );
  };

  const draw = (r: Row, index: number) =>
    r.kind === "day" ? (
      <DayLine m={r.m} />
    ) : r.kind === "message" ? (
      one(r.m)
    ) : r.kind === "talk" ? (
      <Talk
        groupId={groupId}
        items={r.items}
        names={data.names}
        forms={data.forms}
        hold={scroll.holdRow}
        onToggle={scroll.onTalkToggle}
      >
        {one}
      </Talk>
    ) : r.kind === "asides" ? (
      <Asides
        groupId={groupId}
        items={r.items}
        form={data.forms[r.items[0].sender]}
        last={data.rows.slice(index + 1).every((x) => x.kind === "asides")}
      />
    ) : (
      <EventGroup groupId={groupId} first={r.items[0].id} count={r.items.length}>
        {r.items.map(one)}
      </EventGroup>
    );

  return (
    <div className="conversation" data-chat-group={groupId}>
      {/* eslint-disable-next-line jsx-a11y-x/no-noninteractive-element-interactions -- role="feed" is keyboard-focusable and navigable per WAI-ARIA Feed pattern */}
      <div
        className="history"
        ref={scroller}
        role="feed"
        aria-label={t("history")}
        // eslint-disable-next-line jsx-a11y-x/no-noninteractive-tabindex -- role="feed" is keyboard-focusable per WAI-ARIA Feed pattern
        tabIndex={0}
        onFocus={scroll.keys.onFocus}
        onBlur={scroll.keys.onBlur}
        onKeyDown={scroll.keys.onKeyDown}
      >
        <div className="stream" ref={streamRef}>
          {!data.loaded && !data.messages.length && <ChatLoading />}
          {data.loaded &&
            !data.messages.length &&
            (data.begins ? (
              <NewThread groupId={groupId} />
            ) : data.closed ? (
              <PaneState text={t("closedThread.empty")} />
            ) : (
              <PaneState text={t("emptyLine")} />
            ))}
          {scroll.before > 0 && <div className="vspace" style={{ height: scroll.before }} />}
          {scroll.items.map((item) => {
            const r = data.rows[item.index];
            const continued = isFollowupRow(r, data.rows[item.index - 1]);
            return (
              <div
                key={item.key}
                className={r.kind !== "day" && r.tight ? "vrow tight" : "vrow"}
                data-followup={continued || undefined}
                data-index={item.index}
                data-key={r.key}
                ref={scroll.rowRef}
              >
                {draw(r, item.index)}
              </div>
            );
          })}
          {scroll.after > 0 && <div className="vspace" style={{ height: scroll.after }} />}
        </div>
      </div>
      {/* eslint-disable-next-line jsx-a11y-x/no-noninteractive-tabindex -- focus sentinel so Shift+Tab from the composer enters the virtualized feed */}
      <span ref={afterList} tabIndex={0} aria-hidden="true" onFocus={scroll.keys.onAfterFocus} />
      <ChatComposer
        groupId={groupId}
        jumpLatest={
          <JumpLatest
            show={scroll.showLatest}
            unread={scroll.awayUnread}
            mention={scroll.awayMention}
            onClick={scroll.handleJumpLatest}
          />
        }
      />
    </div>
  );
}

/** A day's divider, with the time of its first message. */
function DayLine({ m }: { m: Message }) {
  const { t } = useTranslation("chat");
  return <div className="notice day">{t("dayTime", { day: dayLabel(m.created_at), time: hhmm(m.created_at) })}</div>;
}
