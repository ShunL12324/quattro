// A task card in the 任务 tab. Folded it shows what matters at a glance (title, flags, owner and what
// the owner is doing, the stage as a small drawn track); a finished card folds further, to one line.
// A click unfolds it in place: the drawn stage track, who and when, the description, the messages
// that mention it and what the boss can do with it.
import { useEffect, useMemo, useRef, useState } from "react";

import { Avatar, EngineMark, Flag, Icon, WorkDot } from "../../design";
import { STAGES, STATUS_STAGE } from "../../design/helpers";
import { type Card, type CardStatus, ENGINES, type Member, type Message } from "../../lib/api";
import { activityLabel, fullTime, hhmm, previewText } from "../../lib/format";
import { actions, EMPTY, useStore } from "../../lib/store";
import { MarkdownBody } from "../chat/Markdown";
import { StageMark, StageTrack } from "./StageArt";

/** When a finished card finished: the time today, the date before. */
function when(iso: string) {
  const d = new Date(iso);
  if (isNaN(+d)) return iso.slice(0, 10);
  return d.toDateString() === new Date().toDateString() ? hhmm(iso) : `${d.getMonth() + 1}/${d.getDate()}`;
}

const RELATED_SHOWN = 3;

export function TaskCard({
  card,
  members,
  forms,
  activity,
}: {
  card: Card;
  members: Member[];
  forms: Record<string, string>;
  /** The owner is running now: its current step (only for cards in progress). */
  activity?: string;
}) {
  const open = useStore((s) => s.cardsOpen.includes(card.id));
  const marked = useStore((s) => s.openCard === card.id);
  const ref = useRef<HTMLElement>(null);
  const stage = STATUS_STAGE[card.status];
  const done = card.status === "done";

  // a card pointed at from elsewhere comes into view
  useEffect(() => {
    if (marked) ref.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [marked]);

  const running = activity !== undefined;
  const owner = card.assignee ? (
    <span className="owner">
      <Avatar form={forms[card.assignee]} seed={`${card.group_id}:${card.assignee}`} size="sm" typing={running} />
      <span className="owner-txt">{card.assignee}</span>
      {running && (
        <span className="owner-act" title={activity || undefined}>
          <WorkDot />
          {activityLabel(activity)}
        </span>
      )}
      {!(card.assignee in forms) && (
        <span className="left-tag" title={`${card.assignee} 已离开群`}>
          （已离群）
        </span>
      )}
    </span>
  ) : (
    <span className="t4">未分派</span>
  );

  return (
    <article
      ref={ref}
      id={`task-${card.id}`}
      className={`tcard ${done && !open ? "tcard--line" : ""} ${open ? "is-open" : ""} ${marked ? "is-marked" : ""}`}
    >
      <button
        type="button"
        className="tcard-head"
        aria-expanded={open}
        title={open ? "收起" : "展开"}
        onClick={() => actions.toggleCard(card.id)}
      >
        {done && !open ? (
          <>
            <StageMark stage={2} size={14} />
            <span className="tcard-line-title">{card.title}</span>
            {card.assignee && (
              <Avatar form={forms[card.assignee]} seed={`${card.group_id}:${card.assignee}`} size="sm" />
            )}
            <span className="tcard-when" title={`完成于 ${fullTime(card.updated_at)}`}>
              {when(card.updated_at)}
            </span>
          </>
        ) : (
          <>
            <span className="task-head">
              <span className="task-title">{card.title}</span>
              <span className="task-id">#{card.id}</span>
            </span>
            {card.flags.length > 0 && (
              <span className="task-flags">
                {card.flags.map((f) => (
                  <Flag key={f} kind={f} />
                ))}
              </span>
            )}
            <span className="task-meta">
              {owner}
              {!open && (
                <span className="tcard-mini" title={STAGES[stage]}>
                  <StageTrack stage={stage} mini />
                </span>
              )}
            </span>
          </>
        )}
      </button>
      {open && <TaskBody card={card} members={members} forms={forms} />}
    </article>
  );
}

/** The unfolded part: stage track, facts, description, related messages, actions. */
function TaskBody({ card, members, forms }: { card: Card; members: Member[]; forms: Record<string, string> }) {
  const api = useStore((s) => s.api)!;
  const cards = useStore((s) => s.cards[card.group_id] ?? EMPTY) as Card[];
  const messages = useStore((s) => s.messages[card.group_id] ?? EMPTY) as Message[];
  const names = useMemo(() => new Set(Object.keys(forms)), [forms]);
  const [busy, setBusy] = useState(false);
  const [allRelated, setAllRelated] = useState(false);
  const related = useMemo(() => {
    const re = new RegExp(`(^|[^\\w&/#])#(?:card-)?${card.id}\\b`);
    return messages
      .filter((m) => m.text.split(/(```[\s\S]*?```|`[^`\n]*`)/g).some((part, i) => i % 2 === 0 && re.test(part)))
      .reverse();
  }, [messages, card.id]);
  const owner = members.find((m) => m.name === card.assignee);
  const move = async (status: CardStatus) => {
    if (busy) return;
    setBusy(true);
    try {
      await api.updateCard(card.group_id, card.id, { status });
    } catch (e) {
      actions.fail(String((e as Error).message));
    } finally {
      setBusy(false);
    }
  };
  const shown = allRelated ? related : related.slice(0, RELATED_SHOWN);

  return (
    <div className="tcard-body">
      <StageTrack stage={STATUS_STAGE[card.status]} labels={[...STAGES]} />
      <div className="facts">
        <span className="k">负责人</span>
        <span className="v">
          {card.assignee ? (
            <>
              <span>{card.assignee}</span>
              {owner && (
                <>
                  <span className="t4">·</span>
                  <EngineMark id={owner.engine} size={12} />
                  <span className="t3">{ENGINES.find((e) => e[0] === owner.engine)?.[1]}</span>
                </>
              )}
            </>
          ) : (
            <span className="t4">未分派</span>
          )}
        </span>
        <span className="k">建卡</span>
        <span className="v" title={fullTime(card.created_at)}>
          {card.created_by} · {hhmm(card.created_at)}
        </span>
        <span className="k">{card.status === "done" ? "完成" : "更新"}</span>
        <span className="v" title={fullTime(card.updated_at)}>
          {hhmm(card.updated_at)}
        </span>
      </div>
      <div className="tcard-sec">
        <span className="tcard-sec-h">说明</span>
        <div className="md">
          {card.body.trim() ? (
            <MarkdownBody text={card.body} names={names} cards={cards} />
          ) : (
            <span className="t4">还没有说明</span>
          )}
        </div>
      </div>
      <div className="tcard-sec">
        <span className="tcard-sec-h">
          相关消息 <span className="t4">{related.length}</span>
        </span>
        {related.length ? (
          <div className="sheet-msgs">
            {shown.map((m) => (
              <button
                key={m.id}
                type="button"
                className="sheet-msg"
                onClick={() => {
                  const target = document.getElementById(`m${m.id}`);
                  target?.focus({ preventScroll: true });
                  target?.scrollIntoView({ behavior: "smooth", block: "center" });
                }}
              >
                <b>{m.sender}</b>
                <span className="t4"> · {hhmm(m.created_at)}</span>
                <span className="sheet-preview">{previewText(m).slice(0, 160)}</span>
              </button>
            ))}
            {related.length > RELATED_SHOWN && (
              <button type="button" className="tcard-more" onClick={() => setAllRelated((v) => !v)}>
                {allRelated ? "只看最近的" : `全部 ${related.length} 条`}
              </button>
            )}
          </div>
        ) : (
          <span className="t4">群里还没有提到这张卡</span>
        )}
      </div>
      <div className="sheet-actions">
        <span className="t3">通常由 lead 推进。你也可以：</span>
        <span className="grow" />
        {card.status !== "done" ? (
          <button type="button" className="btn btn--sm" disabled={busy} onClick={() => void move("done")}>
            <Icon name="check" size={14} />
            完成
          </button>
        ) : (
          <button type="button" className="btn btn--sm" disabled={busy} onClick={() => void move("doing")}>
            <Icon name="retry" size={14} />
            重新打开
          </button>
        )}
        <button type="button" className="btn btn--sm btn--ghost" onClick={() => actions.toggleCard(card.id)}>
          收起
        </button>
      </div>
    </div>
  );
}
