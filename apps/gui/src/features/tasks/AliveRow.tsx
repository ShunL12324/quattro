// A task that is alive, in the list of open work: the face of who is at it, its title, and under that what they do now
// (or what it is held up by). Under one not begun stands the task it waits for, else who has it.
import { memo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, Icon } from "../../design";
import { type Card, type Member } from "../../lib/api";
import { retryingCard, retryTurn } from "../../lib/failed";
import { shownName, triesAgainText } from "../../lib/format";
import { LONG } from "../../lib/span";
import { actions, type Teammate, useStore } from "../../lib/store";
import { Since } from "../../ui/Since";
import { tip } from "../../ui/tooltip";
import { useNow } from "../chat/runs";
import { currentAction, waitingText } from "../runs/format";
import { ActionLine } from "../runs/RunParts";
import { line } from "../space/model";
import { isNext } from "./arrange";
import { useAtTask } from "./atTask";
import { TreeJoint } from "./TaskRing";
import { usePart } from "./usePart";
import { useTaskRow } from "./useTaskRow";
import { useWaits } from "./useWaits";

/** A row lists this many open subtasks at a time. */
const SUBTASKS = 20;
const NONE: Card[] = [];

/** The member at a task: a click opens their window. */
export function Face({ name, thread, form }: { name: string | null; thread: number; form?: string }) {
  const { t } = useTranslation("tasks");
  if (!name)
    return (
      <span className="task-face" {...tip(t("nobody"))}>
        <Icon name="person" size={16} />
      </span>
    );
  return (
    <button
      type="button"
      className="task-face"
      aria-label={shownName(name)}
      onClick={() => actions.openMember(name, thread)}
      {...tip(shownName(name))}
    >
      <Avatar form={form} seed={`${thread}:${name}`} />
    </button>
  );
}

/** How a task nobody is at right now stands, in words: its open point, else how far it is, else what its member
 *  waits for. */
function useStanding(card: Card, sole: boolean, progress: string, m: Member | undefined): string {
  const { t } = useTranslation("tasks");
  const held = card.open && card.open.kind !== "problem" ? card.open : null;
  const waiting = !held && !progress && m?.status !== "working" && sole ? (m?.waiting ?? null) : null;
  const now = useNow(!!waiting?.until, 60_000);
  if (held) {
    const what = t(`open.${held.kind}`);
    const said = held.kind === "question" ? line(held.text ?? "") : "";
    return said ? t("saidOpen", { what, text: said }) : what;
  }
  if (progress) return progress;
  return waiting ? waitingText(waiting, true, now) : "";
}

/** Under the title: who, and what they do at it right now, else how it stands; at the right, since when. It reads the
 *  one member itself, so that a step of theirs draws nothing but this. */
function Doing({
  card,
  sole,
  progress,
  retrying,
  autoRetry,
}: {
  card: Card;
  sole: boolean;
  progress: string;
  retrying: boolean;
  autoRetry?: string;
}) {
  const { t } = useTranslation(["tasks", "chat"]);
  const { m, run, here } = useAtTask(card, sole);
  const who = card.assignee ? shownName(card.assignee) : t("nobody");
  const rest = useStanding(card, sole, progress, m);
  return (
    <>
      <span className="task-copy">
        <span className="task-title clip">{card.title}</span>
        <small className="task-now">
          <span className="task-who">{who}</span>
          {here ? (
            <ActionLine action={currentAction(m)} live />
          ) : retrying ? (
            <span className="task-retrying clip">{t("chat:notice.retrying")}</span>
          ) : autoRetry ? (
            <span className="clip">{triesAgainText(autoRetry)}</span>
          ) : (
            rest && <span className="clip">{rest}</span>
          )}
        </small>
      </span>
      {here &&
        (m.action?.since ? (
          <Since at={m.action.since} from={60} long={LONG.step} hint={t("stepTime", { count: LONG.step / 60 })} />
        ) : (
          run && <Since at={run.started_at} from={600} />
        ))}
    </>
  );
}

/** The words of a row. */
function Copy(props: {
  card: Card;
  next: boolean;
  sole: boolean;
  done: number;
  all: number;
  why?: string;
  retrying: boolean;
  autoRetry?: string;
  who: string;
  /** `who` is a thread's name, which gives way to the reason. */
  clips: boolean;
  waits: string[];
}) {
  const { card, next, sole, done, all, why, retrying, autoRetry, who, clips, waits } = props;
  const { t } = useTranslation("tasks");
  if (next)
    return (
      <>
        <span className="task-copy">
          <span className="task-title clip">{card.title}</span>
          <small className="task-now">
            <span className="clip">{waits.length > 0 ? t("waitsOn", { ids: waits[0] }) : who}</span>
            {waits.length > 1 && <span className="task-more-waits">+{waits.length - 1}</span>}
          </small>
        </span>
        {all > 0 && (
          <small className="task-count">
            {done}/{all}
          </small>
        )}
      </>
    );
  if (why !== undefined)
    return (
      <span className="task-copy">
        <span className="task-title clip">{card.title}</span>
        <small className="task-now">
          <span className={clips ? "task-who clip" : "task-who"}>{who}</span>
          {why && <span className="task-held clip">{why}</span>}
        </small>
      </span>
    );
  return (
    <Doing
      card={card}
      sole={sole}
      progress={all > 0 ? t("progress", { done, total: all }) : ""}
      retrying={retrying}
      autoRetry={autoRetry}
    />
  );
}

interface AliveRowProps {
  card: Card;
  /** Its subtasks under it. */
  kids?: Card[];
  /** Finished subtasks, and all of them. */
  done?: number;
  all?: number;
  /** What holds it up ("" where nobody said), in place of what its member does. */
  why?: string;
  /** Its last turn failed: it can run again from here. */
  failed?: boolean;
  /** Tasks waiting for an automatic retry (`cardId -> ISO time`). */
  autoRetries?: ReadonlyMap<number, string>;
  /** The thread it is in, where the list has several: said in place of its member, whose face stands there. */
  where?: string;
  /** The tasks that are the only one in progress of their member. */
  soles: ReadonlySet<number>;
  members: Teammate[];
  forms: Record<string, string>;
  /** Whether it stands under its parent. */
  child?: boolean;
}

const sameKids = (a: Card[] = NONE, b: Card[] = NONE) => a.length === b.length && a.every((k, i) => k === b[i]);
const same = (a: AliveRowProps, b: AliveRowProps) =>
  a.card === b.card &&
  sameKids(a.kids, b.kids) &&
  a.done === b.done &&
  a.all === b.all &&
  a.why === b.why &&
  a.failed === b.failed &&
  a.autoRetries === b.autoRetries &&
  a.where === b.where &&
  a.members === b.members &&
  a.forms === b.forms &&
  [a.card, ...(a.kids ?? NONE)].every((c) => a.soles.has(c.id) === b.soles.has(c.id));

function RetryTaskButton({ card, failed, retrying }: { card: Card; failed?: boolean; retrying: boolean }) {
  const { t } = useTranslation("common");
  if (!failed || retrying || !card.assignee) return null;
  return (
    <button
      type="button"
      className="btn mini task-answer"
      onClick={() => void retryTurn(card.group_id, card.assignee!, { cardId: card.id })}
    >
      <Icon name="retry" size={14} />
      {t("action.retry")}
    </button>
  );
}

function SubtaskRows({
  card,
  kids,
  shown,
  more,
  next,
  autoRetries,
  soles,
  members,
  forms,
}: {
  card: Card;
  kids: Card[];
  shown: Card[];
  more: ReactNode;
  next: boolean;
  autoRetries?: ReadonlyMap<number, string>;
  soles: ReadonlySet<number>;
  members: Teammate[];
  forms: Record<string, string>;
}) {
  const { t } = useTranslation("tasks");
  if (next || kids.length === 0) return null;
  return (
    <>
      <div className="task-children" role="group" aria-label={t("subtasksOf", { title: card.title })}>
        {shown.map((k) => (
          <AliveRow key={k.id} card={k} autoRetries={autoRetries} soles={soles} members={members} forms={forms} child />
        ))}
      </div>
      {more}
    </>
  );
}
function aliveHint({
  card,
  where,
  owner,
  retrying,
  autoRetry,
  why,
  waits,
  retryingWord,
  waitsText,
}: {
  card: Card;
  where?: string;
  owner: string;
  retrying: boolean;
  autoRetry?: string;
  why?: string;
  waits: string[];
  retryingWord: string;
  waitsText: string;
}) {
  const status = retrying ? retryingWord : autoRetry ? triesAgainText(autoRetry) : why;
  return [`#${card.id} ${card.title}`, where, owner, status, waits.length > 0 && waitsText].filter(Boolean).join(" · ");
}

export const AliveRow = memo(function AliveRow(props: AliveRowProps) {
  const {
    card,
    kids = NONE,
    done = 0,
    all = 0,
    why,
    failed,
    autoRetries,
    where,
    soles,
    members,
    forms,
    child = false,
  } = props;
  const { t } = useTranslation(["tasks", "common", "chat"]);
  const selected = useStore((s) => s.taskDetail === card.id);
  const retrying = useStore((s) => !!card.assignee && retryingCard(s, card.group_id, card.assignee) === card.id);
  const autoRetry = !retrying ? autoRetries?.get(card.id) : undefined;
  const [shown, more] = usePart(kids, SUBTASKS);
  const next = why === undefined && !retrying && !autoRetry && isNext({ card, kids });
  // (its subtasks are not listed yet: it answers for them)
  const { ref, button, marked, form, menu, onContextMenu, onKeyDown } = useTaskRow(
    card,
    members,
    forms,
    next ? kids : NONE,
  );
  const waits = useWaits(card);
  const owner = card.assignee ? shownName(card.assignee) : t("nobody");
  const hint = aliveHint({
    card,
    where,
    owner,
    retrying,
    autoRetry,
    why,
    waits,
    retryingWord: t("chat:notice.retrying"),
    waitsText: t("waitsOnTitle", { ids: waits.join(t("common:listSeparator")) }),
  });

  return (
    <article
      ref={ref}
      id={`task-${card.id}`}
      data-task={card.id}
      className={`task-card ${child ? "child" : ""} ${marked ? "marked" : ""}`}
      onContextMenu={onContextMenu}
    >
      {child && <TreeJoint span={13} />}
      {form ?? (
        <div className="task-line two">
          <Face name={card.assignee} thread={card.group_id} form={card.assignee ? forms[card.assignee] : undefined} />
          <button
            ref={button}
            type="button"
            className="task-body"
            aria-current={selected ? "page" : undefined}
            onClick={() => actions.openCard(card.id)}
            onKeyDown={onKeyDown}
            {...tip(hint)}
          >
            <Copy
              card={card}
              next={next}
              sole={soles.has(card.id)}
              done={done}
              all={all}
              why={retrying ? undefined : why}
              retrying={retrying}
              autoRetry={autoRetry}
              who={where ?? owner}
              clips={!!where}
              waits={waits}
            />
          </button>
          <RetryTaskButton card={card} failed={failed} retrying={retrying} />
        </div>
      )}
      <SubtaskRows
        card={card}
        kids={kids}
        shown={shown}
        more={more}
        next={next}
        autoRetries={autoRetries}
        soles={soles}
        members={members}
        forms={forms}
      />
      {menu}
    </article>
  );
}, same);
