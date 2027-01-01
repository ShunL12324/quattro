// The open work of a chat, in the order the boss needs it: what waits for them, what is stuck, what is worked on, what
// comes next; then a line each for the finished and the dropped tasks. In the Main thread its own tasks come first and
// each thread's after them, under the thread's name.
import {
  memo,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { animate, reduced, roll } from "../../design/motion";
import i18n from "../../i18n";
import { type Card } from "../../lib/api";
import { finishedRows, leafCards, stageCards } from "../../lib/cards";
import { type FailedTask, failedTasks, isConnectionLost } from "../../lib/failed";
import { runError, shownName } from "../../lib/format";
import { actions, finishedCards, projectCards, useStore, useTeam } from "../../lib/store";
import { threadTitle } from "../../lib/threads";
import { useForms } from "../../lib/useForms";
import { PaneState } from "../../ui/PaneState";
import { QuietLine } from "../../ui/QuietLine";
import { ShowMore } from "../../ui/ShowMore";
import { tip } from "../../ui/tooltip";
import { line, questionOf } from "../space/model";
import { Question } from "../space/Question";
import { AliveRow, Face } from "./AliveRow";
import { arrange, type Asked, type Entry } from "./arrange";
import { solesOf } from "./atTask";
import { Dropped } from "./Dropped";
import { Finished } from "./Finished";

/** How many rows a part draws at first, and with each "Show more". */
const DOING = 50;
const TODO = 5;
const PAGE = 50;

interface Asking {
  thread: number;
  ask: number;
  at: { x: number; y: number };
}

/** Why a turn broke off, in one line. */
const whyOf = (f: FailedTask) => (isConnectionLost(f) ? i18n.t("chat:notice.connectionLost") : line(runError(f.error)));

export function TaskList({ groupId }: { groupId: number }) {
  const { t } = useTranslation(["tasks", "common", "app"]);
  const all = useStore((s) => s.cards);
  const groups = useStore((s) => s.groups);
  const everyAsk = useStore((s) => s.asks);
  const members = useTeam(groupId);
  const forms = useForms(members);
  const group = groups.find((g) => g.id === groupId);
  const isThread = group?.project != null;
  const cards = useMemo(() => projectCards({ groups, cards: all }, groupId), [groups, all, groupId]);
  const finished = useMemo(() => finishedCards({ groups, cards: all }, groupId), [groups, all, groupId]);
  const dropped = useMemo(() => stageCards(cards, "dropped"), [cards]);
  const names = useMemo(
    () =>
      new Map(
        groups.filter((g) => g.project === groupId && !g.closed_at && !g.draft).map((g) => [g.id, threadTitle(g)]),
      ),
    [groups, groupId],
  );
  useThreads(groupId, names);

  // the tasks whose last turn failed, split into hard failures and automatic retries (in one string: changes with no other step)
  const failed = useStore((s) =>
    JSON.stringify(
      [groupId, ...names.keys()].flatMap((id) =>
        failedTasks(s, id).map((f) => [f.card, whyOf(f), f.retry?.at ?? null] as const),
      ),
    ),
  );
  const { errors, autoRetries } = useMemo(() => {
    const errs = new Map<number, string>();
    const retries = new Map<number, string>();
    for (const [cardId, why, at] of JSON.parse(failed) as [number, string, string | null][]) {
      if (at) retries.set(cardId, at);
      else errs.set(cardId, why);
    }
    return { errors: errs, autoRetries: retries };
  }, [failed]);
  const { asked, stuck, parts } = useMemo(() => {
    const asks = Object.fromEntries([groupId, ...names.keys()].map((id) => [id, everyAsk[id] ?? []]));
    return arrange(groupId, cards, asks, new Set(errors.keys()));
  }, [groupId, cards, everyAsk, names, errors]);
  const soles = useMemo(() => solesOf(cards), [cards]);

  const list = useRef<HTMLDivElement>(null);
  useGlide(list, cards);
  const [asking, setAsking] = useState<Asking | null>(null);
  if (asking && !asked.some(({ ask }) => ask?.id === asking.ask)) setAsking(null);
  const onAnswer = useCallback(
    (thread: number, ask: number, at: Asking["at"]) =>
      setAsking((was) => (was?.ask === ask ? null : { thread, ask, at })),
    [],
  );
  const [looking, setLooking] = useState(false);

  // (the Main thread lists whole tasks, a thread also what is finished of an open one)
  const rows = useMemo(() => (isThread ? finishedRows(cards) : finished), [isThread, cards, finished]);
  // the same number as over the list, and none where it would only repeat it
  const doneCount = useMemo(() => {
    if (!isThread) return finished.length;
    const leaves = leafCards(cards);
    const done = leaves.filter((c) => c.status === "done").length;
    return done === leaves.length ? undefined : done;
  }, [isThread, finished.length, cards]);

  const [own, ...others] = parts;
  const row = (e: Entry) => (
    <AliveRow key={e.card.id} {...e} autoRetries={autoRetries} soles={soles} members={members} forms={forms} />
  );
  const quiet = !asked.length && !stuck.length && parts.every((p) => !p.doing.length && !p.todo.length);
  return (
    <div className="ptab-body task-tab" ref={list}>
      {asked.length > 0 && (
        <Section name="asked" title={t("common:flag.needs")}>
          {asked.map((a) => (
            <AskRow
              key={a.ask ? `ask-${a.ask.id}` : `task-${a.card!.id}`}
              {...a}
              in={names.get(a.thread)}
              open={!!a.ask && asking?.ask === a.ask.id}
              forms={forms}
              onAnswer={onAnswer}
            />
          ))}
        </Section>
      )}
      {([false, true] as const).map((failed) => {
        const held = stuck.filter((s) => s.failed === failed);
        if (!held.length) return null;
        return (
          <Section
            key={String(failed)}
            name={failed ? "failed" : "stuck"}
            title={t(failed ? "common:flag.failed" : "common:flag.blocked")}
          >
            {held.map(({ card }) => (
              <AliveRow
                key={card.id}
                card={card}
                why={failed ? errors.get(card.id) : line(card.open?.text ?? "")}
                failed={failed}
                where={names.get(card.group_id)}
                soles={soles}
                members={members}
                forms={forms}
              />
            ))}
          </Section>
        );
      })}
      {own.doing.length > 0 && (
        <Section name="doing" title={t("common:stage.doing")} count={own.doing.length}>
          <Rows list={own.doing} first={DOING} row={row} />
        </Section>
      )}
      {own.todo.length > 0 && (
        <Section name="todo" title={t("common:stage.todo")} count={own.todo.length}>
          <Rows list={own.todo} first={TODO} row={row} />
        </Section>
      )}
      {others.map((p) => (
        <Section key={p.thread} name="thread" title={names.get(p.thread) ?? ""}>
          <Rows list={p.doing} first={DOING} row={row} />
          <Rows list={p.todo} first={TODO} row={row} />
        </Section>
      ))}
      {quiet && ((!isThread && finished.length > 0) || (!finished.length && !dropped.length)) && (
        <PaneState text={group?.closed_at ? t("app:flatPlan.closedTitle") : t(finished.length ? "allDone" : "note")} />
      )}
      {(rows.length > 0 || dropped.length > 0) && (
        <div className="task-rest">
          {rows.length > 0 && (
            <QuietLine count={doneCount} onClick={() => setLooking(true)}>
              {t("finished.line")}
            </QuietLine>
          )}
          {dropped.length > 0 && <Dropped groupId={groupId} cards={cards} dropped={dropped} />}
        </div>
      )}
      {asking && (
        <Question
          key={asking.ask}
          thread={asking.thread}
          askId={asking.ask}
          at={asking.at}
          band={list}
          onClose={() => setAsking((now) => (now === asking ? null : now))}
          onAnswered={() => setAsking((now) => (now === asking ? null : now))}
        />
      )}
      {looking && <Finished groupId={groupId} cards={rows} onClose={() => setLooking(false)} />}
    </div>
  );
}

/** The Main thread shows threads nobody has opened yet: who is in them, their tasks, and the questions of each. */
function useThreads(groupId: number, names: ReadonlyMap<number, string>) {
  const connected = useStore((s) => s.connected);
  const threads = [...names.keys()].join();
  useEffect(() => {
    if (!threads || connected === false) return;
    void actions.loadOffice(groupId);
    void actions.loadProjectCards(groupId);
  }, [groupId, threads, connected]);
  const unread = useStore((s) =>
    s.groups
      .filter((g) => (g.id === groupId || names.has(g.id)) && g.waiting && !s.asks[g.id])
      .map((g) => g.id)
      .join(),
  );
  useEffect(() => {
    if (unread && connected !== false) void actions.loadAsks(unread.split(",").map(Number));
  }, [unread, connected]);
}

function Section({
  name,
  title,
  count,
  children,
}: {
  name: "asked" | "stuck" | "failed" | "doing" | "todo" | "thread";
  title: string;
  count?: number;
  children: ReactNode;
}) {
  return (
    <section className="task-section" data-section={name}>
      <h3 className="task-section-title">
        {name === "thread" && <Icon name="chat" size={14} />}
        <span className="clip">{title}</span>
        {count !== undefined && <Count value={count} className="board-count" />}
      </h3>
      <div className="board-stage-list">{children}</div>
    </section>
  );
}

/** The first `first` of them; more on request, and as many as it takes to show the task just left. */
function Rows({ list, first, row }: { list: Entry[]; first: number; row: (e: Entry) => ReactNode }) {
  const [shown, setShown] = useState(first);
  const left = useStore((s) => s.openCard);
  const at = left === null ? -1 : list.findIndex((e) => e.card.id === left || e.kids.some((k) => k.id === left));
  if (at >= shown) setShown(at + 1);
  return (
    <>
      {list.slice(0, shown).map(row)}
      <ShowMore left={list.length - shown} page={PAGE} onMore={() => setShown(shown + PAGE)} />
    </>
  );
}

/** What the boss is asked: the question is the line, the task and who asks stand under it. */
const AskRow = memo(function AskRow({
  thread,
  ask,
  card,
  in: name,
  open,
  forms,
  onAnswer,
}: Asked & {
  /** The thread's name, in the Main thread. */
  in?: string;
  open: boolean;
  forms: Record<string, string>;
  onAnswer: (thread: number, ask: number, at: Asking["at"]) => void;
}) {
  const { t } = useTranslation("tasks");
  const selected = useStore((s) => card !== undefined && s.taskDetail === card.id);
  const who = ask?.sender ?? card?.assignee ?? null;
  const said = ask ? questionOf(ask) : card?.open?.kind === "finished" ? "" : line(card?.open?.text ?? "");
  const text = said || card?.title || "";
  const under = [name, said && card?.title, who && shownName(who)].filter(Boolean).join(" · ");
  const answer = (el: Element) => {
    const r = el.getBoundingClientRect();
    onAnswer(thread, ask!.id, { x: r.left, y: r.bottom });
  };
  return (
    <article className="task-card" data-ask={ask?.id} data-task={card?.id}>
      <div className="task-line two">
        <Face name={who} thread={thread} form={who ? forms[who] : undefined} />
        <button
          type="button"
          className="task-body"
          data-flat-ask={card ? undefined : ""}
          aria-current={selected ? "page" : undefined}
          onClick={(e) => (card ? actions.openCard(card.id) : answer(e.currentTarget))}
          {...tip([text, under].filter(Boolean).join("\n"))}
        >
          <span className="task-copy">
            <span className="task-title clip">{text}</span>
            <small className="clip">{under}</small>
          </span>
        </button>
        {ask && (
          <button
            type="button"
            className="btn primary mini task-answer"
            data-flat-ask=""
            aria-expanded={open}
            onClick={(e) => answer(e.currentTarget)}
          >
            {t("answer")}
          </button>
        )}
      </div>
    </article>
  );
});

/** A number that rolls its changed digits (motion.ts `roll`) instead of jumping. */
function Count({ value, className }: { value: number; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    if (el.dataset.value === undefined) {
      el.dataset.value = String(value);
      el.textContent = String(value);
    } else roll(el, value);
  }, [value]);
  return <span ref={ref} className={className} />;
}

/** When a task is finished and leaves the list, the rows under it glide to their new places. */
function useGlide(list: RefObject<HTMLElement | null>, cards: Card[]) {
  const seen = useRef(new Map<number, number>());
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    // (a subtask moves with its parent)
    const rows = [...el.querySelectorAll<HTMLElement>(".task-card[data-task]:not(.child)")];
    const now = new Map(rows.map((r) => [Number(r.dataset.task), r.offsetTop]));
    const before = seen.current;
    seen.current = now;
    const left = cards.some((c) => c.status === "done" && before.has(c.id) && !now.has(c.id));
    if (!left || reduced()) return;
    for (const row of rows) {
      const y = (before.get(Number(row.dataset.task)) ?? row.offsetTop) - row.offsetTop;
      if (y) animate(row, [{ translate: `0 ${y}px` }, { translate: "none" }], "step", "ease");
    }
  }, [list, cards]);
}
