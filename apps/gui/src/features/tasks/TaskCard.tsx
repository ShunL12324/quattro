// A task card in the 任务 tab. Folded it shows what matters at a glance (title, flags, what it waits
// on, owner and what the owner is doing, the stage as a small drawn track); a finished card, and a
// subtask inside its parent, fold further, to one line. A parent shows its subtasks inside it with a
// progress bar. A click unfolds a card in place: the drawn stage track, who and when, the cards it
// is linked to, the description, the messages that mention it and what the boss can do with it.
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, EngineMark, Flag, Icon, WorkDot } from "../../design";
import { stageName, STAGES, STATUS_STAGE } from "../../design/helpers";
import { type Card, type CardStatus, ENGINES, type Member, type Message } from "../../lib/api";
import { fullTime, hhmm, previewText, shortWhen } from "../../lib/format";
import { actions, EMPTY, useStore } from "../../lib/store";
import { MarkdownBody } from "../chat/Markdown";
import { StageMark, StageTrack } from "./StageArt";
import { CardLinks, SubtaskProgress, Subtasks, WaitChip } from "./TaskLinks";

const RELATED_SHOWN = 3;
/** A description taller than this folds, its last lines fading out (unless only a little is hidden). */
const FOLD_H = 180;
const FOLD_SLACK = 48;

export function TaskCard({
  card,
  members,
  forms,
  busy,
  nested = false,
}: {
  card: Card;
  members: Member[];
  forms: Record<string, string>;
  /** Members running now, with their current step. */
  busy: Map<string, string>;
  /** A subtask inside its parent. */
  nested?: boolean;
}) {
  const { t } = useTranslation(["tasks", "common"]);
  const open = useStore((s) => s.cardsOpen.includes(card.id));
  const marked = useStore((s) => s.openCard === card.id);
  const all = useStore((s) => s.cards[card.group_id] ?? EMPTY) as Card[];
  const ref = useRef<HTMLElement>(null);
  const stage = STATUS_STAGE[card.status];
  const done = card.status === "done";
  const line = !open && (done || nested);
  const kids = useMemo(() => {
    const ids = card.children ?? [];
    return ids.length ? all.filter((c) => ids.includes(c.id)) : (EMPTY as Card[]);
  }, [all, card.children]);
  const waiting = done ? (EMPTY as number[]) : (card.waiting_on ?? (EMPTY as number[]));
  // the owner is running now: its current step (only for cards in progress)
  const activity = card.assignee && card.status === "doing" ? busy.get(card.assignee) : undefined;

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
        <span className="owner-act">
          <WorkDot />
        </span>
      )}
      {!(card.assignee in forms) && (
        <span className="left-tag" title={t("leftTitle", { name: card.assignee })}>
          {t("left")}
        </span>
      )}
    </span>
  ) : (
    <span className="owner t4">{t("unassigned")}</span>
  );

  return (
    <article
      ref={ref}
      id={`task-${card.id}`}
      className={`tcard ${line ? "tcard--line" : ""} ${nested ? "tcard--sub" : ""} ${kids.length ? "tcard--parent" : ""} ${open ? "is-open" : ""} ${marked ? "is-marked" : ""}`}
    >
      <button
        type="button"
        className="tcard-head"
        aria-expanded={open}
        title={open ? t("common:action.collapse") : t("common:action.expand")}
        onClick={() => actions.toggleCard(card.id)}
      >
        {line ? (
          <>
            <StageMark stage={stage} size={14} live={running} />
            {nested && <span className="task-id">#{card.id}</span>}
            <span className="tcard-line-title">{card.title}</span>
            <WaitChip ids={waiting} short />
            {card.assignee && (
              <Avatar
                form={forms[card.assignee]}
                seed={`${card.group_id}:${card.assignee}`}
                size="sm"
                typing={running}
                title={card.assignee}
              />
            )}
            {kids.length > 0 && (
              <span className="kid-count">
                {kids.length}/{kids.length}
              </span>
            )}
            {done && !nested && (
              <span className="tcard-when" title={t("doneAt", { time: fullTime(card.updated_at) })}>
                {shortWhen(card.updated_at)}
              </span>
            )}
          </>
        ) : (
          <>
            <span className="task-title">{card.title}</span>
            {/* one row: who · flags and what it waits on · the stage (or a parent's progress) · #id */}
            <span className="task-meta">
              {kids.length ? (
                <span className="kid-owners">
                  {[...new Set(kids.map((k) => k.assignee).filter((n): n is string => !!n))].map((n) => (
                    <Avatar key={n} form={forms[n]} seed={`${card.group_id}:${n}`} size="sm" title={n} />
                  ))}
                </span>
              ) : (
                owner
              )}
              <span className="task-flags">
                {card.flags.map((f) => (
                  <Flag key={f} kind={f} />
                ))}
                <WaitChip ids={waiting} />
              </span>
              {kids.length ? (
                <SubtaskProgress kids={kids} />
              ) : (
                !open && (
                  <span className="tcard-mini" title={stageName(stage)}>
                    <StageTrack stage={stage} mini live={running} />
                  </span>
                )
              )}
              <span className="task-id">#{card.id}</span>
            </span>
          </>
        )}
      </button>
      {open && <TaskBody card={card} members={members} forms={forms} live={running} parent={kids.length > 0} />}
      {kids.length > 0 && !line && (
        <Subtasks open={open}>
          {kids.map((k) => (
            <TaskCard key={k.id} card={k} members={members} forms={forms} busy={busy} nested />
          ))}
        </Subtasks>
      )}
    </article>
  );
}

/** The unfolded part: stage track, facts, description, related messages, actions. */
function TaskBody({
  card,
  members,
  forms,
  live,
  parent,
}: {
  card: Card;
  members: Member[];
  forms: Record<string, string>;
  live: boolean;
  /** It has subtasks: its stage follows theirs, nobody moves it by hand. */
  parent: boolean;
}) {
  const { t } = useTranslation(["tasks", "common"]);
  const api = useStore((s) => s.api)!;
  const cards = useStore((s) => s.cards[card.group_id] ?? EMPTY) as Card[];
  const messages = useStore((s) => s.messages[card.group_id] ?? EMPTY) as Message[];
  const names = useMemo(() => new Set(Object.keys(forms)), [forms]);
  const [busy, setBusy] = useState(false);
  const [allRelated, setAllRelated] = useState(false);
  // the ones the daemon finds in the whole history: the chat holds only its latest pages
  const [found, setFound] = useState<Message[]>(EMPTY as Message[]);
  useEffect(() => {
    let live = true;
    api.messages(card.group_id, { card: card.id, limit: 1000 }).then(
      (list) => live && setFound(list),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [api, card.group_id, card.id]);
  const related = useMemo(() => {
    const re = new RegExp(`(^|[^\\w&/#])#(?:card-)?${card.id}\\b`);
    const byId = new Map([...found, ...messages].map((m) => [m.id, m]));
    return [...byId.values()]
      .filter((m) => m.text.split(/(```[\s\S]*?```|`[^`\n]*`)/g).some((part, i) => i % 2 === 0 && re.test(part)))
      .sort((a, b) => b.id - a.id);
  }, [found, messages, card.id]);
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
      <StageTrack stage={STATUS_STAGE[card.status]} labels={STAGES.map((_, i) => stageName(i))} live={live} />
      <div className="facts">
        <span className="k">{t("facts.owner")}</span>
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
            <span className="t4">{t("unassigned")}</span>
          )}
        </span>
        <span className="k">{t("facts.created")}</span>
        <span className="v" title={fullTime(card.created_at)}>
          {card.created_by} · {hhmm(card.created_at)}
        </span>
        <span className="k">{card.status === "done" ? t("facts.finished") : t("facts.updated")}</span>
        <span className="v" title={fullTime(card.updated_at)}>
          {hhmm(card.updated_at)}
        </span>
      </div>
      <CardLinks card={card} cards={cards} />
      <div className="tcard-sec">
        <span className="tcard-sec-h">{t("body")}</span>
        {card.body.trim() ? (
          <Fold>
            <div className="md">
              <MarkdownBody text={card.body} names={names} cards={cards} />
            </div>
          </Fold>
        ) : (
          <span className="t4">{t("noBody")}</span>
        )}
      </div>
      <div className="tcard-sec">
        <span className="tcard-sec-h">
          {t("related")} <span className="t4">{related.length}</span>
        </span>
        {related.length ? (
          <div className="sheet-msgs">
            {shown.map((m) => (
              <button
                key={m.id}
                type="button"
                className="sheet-msg"
                onClick={async () => {
                  const go = (behavior: ScrollBehavior) => {
                    const target = document.getElementById(`m${m.id}`);
                    target?.focus({ preventScroll: true });
                    target?.scrollIntoView({ behavior, block: "center" });
                  };
                  if (document.getElementById(`m${m.id}`)) return go("smooth");
                  // one from before the chat's loaded pages: load back to it first, then jump
                  // once the new rows are laid out (a smooth scroll would be pulled back to the
                  // bottom the chat keeps to while they land)
                  await actions.loadThrough(card.group_id, m.id).catch(() => undefined);
                  requestAnimationFrame(() => requestAnimationFrame(() => go("instant")));
                }}
              >
                <b>{m.sender}</b>
                <span className="t4"> · {hhmm(m.created_at)}</span>
                <span className="sheet-preview">{previewText(m).slice(0, 160)}</span>
              </button>
            ))}
            {related.length > RELATED_SHOWN && (
              <button type="button" className="tcard-more" onClick={() => setAllRelated((v) => !v)}>
                {allRelated ? t("relatedRecent") : t("relatedAll", { count: related.length })}
              </button>
            )}
          </div>
        ) : (
          <span className="t4">{t("noRelated")}</span>
        )}
      </div>
      <div className="sheet-actions">
        <span className="t3 sheet-hint">{parent ? t("parentHint") : t("actionsHint")}</span>
        {parent ? null : card.status !== "done" ? (
          <button type="button" className="btn btn--sm" disabled={busy} onClick={() => void move("done")}>
            <Icon name="check" size={14} />
            {t("complete")}
          </button>
        ) : (
          <button type="button" className="btn btn--sm" disabled={busy} onClick={() => void move("doing")}>
            <Icon name="retry" size={14} />
            {t("reopen")}
          </button>
        )}
        <button type="button" className="btn btn--sm btn--ghost" onClick={() => actions.toggleCard(card.id)}>
          {t("common:action.collapse")}
        </button>
      </div>
    </div>
  );
}

/** Long text folded to its first lines, fading out at the bottom; a click unfolds it, and it folds again. */
function Fold({ children }: { children: ReactNode }) {
  const { t } = useTranslation("common");
  const box = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const [full, setFull] = useState(0);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    const el = inner.current!;
    const measure = () => setFull(el.offsetHeight);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const tall = full > FOLD_H + FOLD_SLACK;
  const toggle = () => {
    // folding again: keep the description's top in view
    if (open) box.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    setOpen(!open);
  };
  return (
    <div ref={box} className={`fold ${tall ? "is-tall" : ""} ${open ? "is-open" : ""}`}>
      <div
        className="fold-clip"
        style={tall ? { maxHeight: open ? full : FOLD_H } : undefined}
        // the faded text unfolds on a click too (links inside keep working)
        onClick={(e) => tall && !open && !(e.target as HTMLElement).closest("a, button") && setOpen(true)}
      >
        <div ref={inner}>{children}</div>
      </div>
      {tall && (
        <button type="button" className="fold-toggle" aria-expanded={open} onClick={toggle}>
          <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden>
            <path d="M3 4.6l3 3 3-3" />
          </svg>
          {open ? t("action.collapse") : t("action.expand")}
        </button>
      )}
    </div>
  );
}
