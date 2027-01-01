// A task that is alive, in the list of open work: the face of who is at it, its title, and under that what they do now
// (or what it is held up by). One not begun is a single line, with the task it waits for under it.
import { memo } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, Icon } from "../../design";
import { type Card, type Member } from "../../lib/api";
import { cardStanding } from "../../lib/cards";
import { shownName } from "../../lib/format";
import { LONG } from "../../lib/span";
import { actions, findCard, liveKey, type Teammate, useStore } from "../../lib/store";
import { Since } from "../../ui/Since";
import { tip } from "../../ui/tooltip";
import { currentAction, waitingText } from "../runs/format";
import { ActionLine } from "../runs/RunParts";
import { line } from "../space/model";
import { isNext } from "./arrange";
import { TreeJoint } from "./TaskRing";
import { usePart } from "./usePart";
import { useTaskRow } from "./useTaskRow";

/** A row lists this many open subtasks at a time. */
const SUBTASKS = 20;
const NONE: Card[] = [];

/** The member at a task: a click opens their window. */
export function Face({ name, thread, form }: { name: string | null; thread: number; form?: string }) {
  const { t } = useTranslation("tasks");
  if (!name)
    return (
      <span className="task-face" {...tip(t("unassigned"))}>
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

const memberOf = (s: { members: Record<number, Member[]> }, card: Card) =>
  card.assignee ? s.members[card.group_id]?.find((m) => m.name === card.assignee) : undefined;

/** How a task nobody is at right now stands, in words: its open point, else how far it is, else what its member
 *  waits for. */
function useStanding(card: Card, sole: boolean, progress: string, m: Member | undefined): string {
  const { t } = useTranslation("tasks");
  const held = card.open && card.open.kind !== "problem" ? card.open : null;
  if (held) {
    const what = t(`open.${held.kind}`);
    const said = held.kind === "question" ? line(held.text ?? "") : "";
    return said ? t("saidOpen", { what, text: said }) : what;
  }
  if (progress) return progress;
  return m?.status !== "working" && m?.waiting && sole ? waitingText(m.waiting, true) : "";
}

/** Under the title: who, and what they do at it right now, else how it stands; at the right, since when. It reads the
 *  one member itself, so that a step of theirs draws nothing but this. */
function Doing({ card, sole, progress }: { card: Card; sole: boolean; progress: string }) {
  const { t } = useTranslation("tasks");
  const m = useStore((s) => memberOf(s, card));
  const run = useStore((s) => (card.assignee ? s.liveRuns[liveKey(card.group_id, card.assignee)] : undefined));
  const how = cardStanding(card);
  const who = card.assignee ? shownName(card.assignee) : t("unassigned");
  // (with several tasks in progress only the turn says which one they are at)
  const here = m?.status === "working" && how !== "handed" && (run?.card_id != null ? run.card_id === card.id : sole);
  const rest = useStanding(card, sole, progress, m);
  return (
    <>
      <span className="task-copy">
        <span className="task-title clip">{card.title}</span>
        <small className="task-now">
          <span className="task-who">{who}</span>
          {here ? <ActionLine action={currentAction(m)} live /> : rest && <span className="clip">{rest}</span>}
        </small>
      </span>
      {here &&
        (m.action?.since ? (
          <Since at={m.action.since} from={60} long={LONG.step} />
        ) : (
          run && <Since at={run.started_at} from={600} />
        ))}
    </>
  );
}

/** The tasks it waits for, by name: the first in the row, all of them on hover. */
function useWaits(card: Card): string[] {
  const ids = card.waiting_on ?? [];
  const names = useStore((s) => JSON.stringify(ids.map((id) => findCard(s, id, card.group_id)?.title ?? `#${id}`)));
  return JSON.parse(names) as string[];
}

/** The words of a row. */
function Copy(props: {
  card: Card;
  next: boolean;
  sole: boolean;
  done: number;
  all: number;
  why?: string;
  who: string;
  /** `who` is a thread's name, which gives way to the reason. */
  clips: boolean;
  waits: string[];
}) {
  const { card, next, sole, done, all, why, who, clips, waits } = props;
  const { t } = useTranslation("tasks");
  if (next)
    return (
      <>
        {waits.length > 0 ? (
          <span className="task-copy">
            <span className="task-title clip">{card.title}</span>
            <small className="task-now">
              <span className="clip">{t("waitsOn", { ids: waits[0] })}</span>
              {waits.length > 1 && <span className="task-more-waits">+{waits.length - 1}</span>}
            </small>
          </span>
        ) : (
          <span className="task-title clip">{card.title}</span>
        )}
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
  return <Doing card={card} sole={sole} progress={all > 0 ? t("progress", { done, total: all }) : ""} />;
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
  a.where === b.where &&
  a.members === b.members &&
  a.forms === b.forms &&
  [a.card, ...(a.kids ?? NONE)].every((c) => a.soles.has(c.id) === b.soles.has(c.id));

export const AliveRow = memo(function AliveRow(props: AliveRowProps) {
  const { card, kids = NONE, done = 0, all = 0, why, where, soles, members, forms, child = false } = props;
  const { t } = useTranslation(["tasks", "common"]);
  const selected = useStore((s) => s.taskDetail === card.id);
  const [shown, more] = usePart(kids, SUBTASKS);
  const next = why === undefined && isNext({ card, kids });
  // (its subtasks are not listed yet: it answers for them)
  const { ref, button, marked, form, menu, onContextMenu, onKeyDown } = useTaskRow(
    card,
    members,
    forms,
    next ? kids : NONE,
  );
  // among subtasks every row has a face, so that their titles stand in line
  const face = !next || child;
  const waits = useWaits(card);
  const owner = card.assignee ? shownName(card.assignee) : t("unassigned");
  const hint = [
    `#${card.id} ${card.title}`,
    where,
    owner,
    why,
    waits.length > 0 && t("waitsOnTitle", { ids: waits.join(t("common:listSeparator")) }),
  ];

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
        <div className={`task-line ${next && !waits.length ? "" : "two"}`}>
          {face && (
            <Face name={card.assignee} thread={card.group_id} form={card.assignee ? forms[card.assignee] : undefined} />
          )}
          <button
            ref={button}
            type="button"
            className="task-body"
            aria-current={selected ? "page" : undefined}
            onClick={() => actions.openCard(card.id)}
            onKeyDown={onKeyDown}
            {...tip(hint.filter(Boolean).join(" · "))}
          >
            <Copy
              card={card}
              next={next}
              sole={soles.has(card.id)}
              done={done}
              all={all}
              why={why}
              who={where ?? owner}
              clips={!!where}
              waits={waits}
            />
          </button>
        </div>
      )}
      {!next && kids.length > 0 && (
        <div className="task-children" role="group" aria-label={t("subtasksOf", { title: card.title })}>
          {shown.map((k) => (
            <AliveRow key={k.id} card={k} soles={soles} members={members} forms={forms} child />
          ))}
        </div>
      )}
      {!next && more}
      {menu}
    </article>
  );
}, same);
