// The open work of a chat, in the order the boss needs it: what waits for them, what is stuck, what came out since they
// last looked, what is worked on, what comes next; then a line each for the finished and the dropped tasks. In the Main thread its own tasks come first and
// each thread's after them, under the thread's name.
import { memo, type ReactNode, type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { animate, reduced, roll } from "../../design/motion";
import i18n from "../../i18n";
import { type Card } from "../../lib/api";
import { finishedRows, leafCards, stageCards } from "../../lib/cards";
import { type FailedTask, failedTasks, failureTitle, isConnectionLost } from "../../lib/failed";
import { goTo } from "../../lib/focus";
import { shownName } from "../../lib/format";
import { actions, finishedCards, lastReadOf, projectCards, type Teammate, useStore, useTeam } from "../../lib/store";
import { threadTitle } from "../../lib/threads";
import { useForms } from "../../lib/useForms";
import { PaneState } from "../../ui/PaneState";
import { ShowMore } from "../../ui/ShowMore";
import { line, questionOf } from "../space/model";
import { AliveRow } from "./AliveRow";
import { arrange, type Arranged, type Asked, type Entry, isNext } from "./arrange";
import { solesOf } from "./atTask";
import { ChatLink } from "./ChatLink";
import { Dropped } from "./Dropped";
import { Face } from "./Face";
import { Finished } from "./Finished";
import { HostedContext } from "./hosted";
import { NewResults } from "./NewResults";
import { TaskShell, UnderName } from "./TaskShell";

/** How many rows a part draws at first, and with each "Show more". */
const DOING = 50;
const TODO = 5;
const PAGE = 50;

/** Why a turn broke off, in one line. */
const whyOf = (f: FailedTask) =>
  isConnectionLost(f) ? i18n.t("chat:notice.connectionLost") : line(failureTitle(f.engine, f.error));

export function TaskList({ groupId }: { groupId: number }) {
  const { t } = useTranslation(["tasks", "common", "app"]);
  const all = useStore((s) => s.cards);
  const groups = useStore((s) => s.groups);
  const everyAsk = useStore((s) => s.asks);
  const read = useStore(lastReadOf);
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
  const arranged = useMemo(() => {
    const asks = Object.fromEntries([groupId, ...names.keys()].map((id) => [id, everyAsk[id] ?? []]));
    return arrange(groupId, cards, asks, new Set(errors.keys()), read);
  }, [groupId, cards, everyAsk, names, errors, read]);
  const { asked, stuck, fresh, parts } = arranged;
  const soles = useMemo(() => solesOf(cards), [cards]);

  const list = useRef<HTMLDivElement>(null);
  useGlide(list, cards, fresh);
  // (the Main thread lists whole tasks, a thread also what is finished of an open one)
  const rows = useMemo(
    () => (isThread ? finishedRows(cards) : finished).filter((c) => !fresh.includes(c)),
    [isThread, cards, finished, fresh],
  );
  // the same number as over the list without the new results, and none where it would only repeat it
  const doneCount = useMemo(() => {
    if (!isThread) return rows.length;
    const leaves = leafCards(cards);
    const done = leaves.filter((c) => c.status === "done");
    const shown = done.filter((c) => !fresh.includes(c)).length;
    return shown === leaves.length ? undefined : shown;
  }, [isThread, rows.length, cards, fresh]);

  const [own, ...others] = parts;
  const { opened, hosted } = useOpened(cards, arranged, rows, dropped);
  const row = (e: Entry) => (
    <AliveRow key={e.card.id} {...e} autoRetries={autoRetries} soles={soles} members={members} forms={forms} />
  );
  const failures = stuck.filter((s) => s.failed);
  const blocked = stuck.filter((s) => !s.failed);
  const held = (card: Card, failed: boolean) => (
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
  );
  const quiet =
    !asked.length && !stuck.length && !fresh.length && parts.every((p) => !p.doing.length && !p.todo.length);
  return (
    <HostedContext value={hosted}>
      <div className="ptab-body task-tab" ref={list}>
        {(asked.length > 0 || failures.length > 0) && (
          <Section name="asked" title={t("needYou")}>
            {asked.map((a) => (
              <AskRow
                key={a.card ? a.card.id : `ask-${a.ask!.id}`}
                {...a}
                where={names.get(a.thread)}
                members={members}
                forms={forms}
              />
            ))}
            {failures.map(({ card }) => held(card, true))}
          </Section>
        )}
        {blocked.length > 0 && (
          <Section name="stuck" title={t("common:flag.blocked")}>
            {blocked.map(({ card }) => held(card, false))}
          </Section>
        )}
        {fresh.length > 0 && (
          <Section name="result" title={t("app:threads.parts.result")}>
            <NewResults cards={fresh} opened={opened} names={names} members={members} forms={forms} />
          </Section>
        )}
        {own.doing.length > 0 && (
          <Section name="doing" title={t("common:stage.doing")} count={own.doing.length}>
            <Rows list={own.doing} first={DOING} opened={opened} row={row} />
          </Section>
        )}
        {own.todo.length > 0 && (
          <Section name="todo" title={t("common:stage.todo")} count={own.todo.length}>
            <Rows list={own.todo} first={TODO} opened={opened} row={row} />
          </Section>
        )}
        {others.map((p) => (
          <Section key={p.thread} name="thread" title={names.get(p.thread) ?? ""}>
            <Rows list={p.doing} first={DOING} opened={opened} row={row} />
            <Rows list={p.todo} first={TODO} opened={opened} row={row} />
          </Section>
        ))}
        {quiet && ((!isThread && finished.length > 0) || (!finished.length && !dropped.length)) && (
          <PaneState
            text={group?.closed_at ? t("app:flatPlan.closedTitle") : t(finished.length ? "allDone" : "note")}
          />
        )}
        {(rows.length > 0 || dropped.length > 0) && (
          <div className="task-rest">
            {rows.length > 0 && (
              <Finished
                groupId={groupId}
                cards={rows}
                count={doneCount}
                opened={opened}
                members={members}
                forms={forms}
              />
            )}
            {dropped.length > 0 && <Dropped groupId={groupId} cards={cards} dropped={dropped} opened={opened} />}
          </div>
        )}
      </div>
    </HostedContext>
  );
}

/** The row of the unfolded task: its own, else its parent's (`hosted` then stands under that one: TaskShell.tsx). */
function useOpened(cards: Card[], { asked, stuck, fresh, parts }: Arranged, finished: Card[], dropped: Card[]) {
  const id = useStore((s) => s.taskDetail);
  return useMemo((): { opened?: number; hosted: Card | null } => {
    if (id === null) return { hosted: null };
    const listed =
      asked.some((a) => a.card?.id === id) ||
      stuck.some((s) => s.card.id === id) ||
      fresh.some((c) => c.id === id) ||
      parts.some((p) =>
        [...p.doing, ...p.todo].some((e) => e.card.id === id || (!isNext(e) && e.kids.some((k) => k.id === id))),
      ) ||
      finished.some((c) => c.id === id) ||
      dropped.some((c) => c.id === id);
    const card = listed ? undefined : cards.find((c) => c.id === id);
    return card?.parent ? { opened: card.parent, hosted: card } : { opened: id, hosted: null };
  }, [id, cards, asked, stuck, fresh, parts, finished, dropped]);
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
  name: "asked" | "stuck" | "result" | "doing" | "todo" | "thread";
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

/** The first `first` of them; more on request, and as many as it takes to show the one that is `opened`. */
function Rows({
  list,
  first,
  opened,
  row,
}: {
  list: Entry[];
  first: number;
  opened?: number;
  row: (e: Entry) => ReactNode;
}) {
  const [shown, setShown] = useState(first);
  const at =
    opened === undefined ? -1 : list.findIndex((e) => e.card.id === opened || e.kids.some((k) => k.id === opened));
  if (at >= shown) setShown(at + 1);
  return (
    <>
      {list.slice(0, shown).map(row)}
      <ShowMore left={list.length - shown} page={PAGE} onMore={() => setShown(shown + PAGE)} />
    </>
  );
}

/** What the boss is asked. The question stands in the chat and is answered there: the row leads to it. */
const AskRow = memo(function AskRow({
  thread,
  ask,
  card,
  where,
  members,
  forms,
}: Asked & {
  /** The thread's name, in the Main thread. */
  where?: string;
  members: Teammate[];
  forms: Record<string, string>;
}) {
  const { t } = useTranslation("tasks");
  const name = ask?.sender ?? card?.assignee ?? null;
  const who = name ? shownName(name) : undefined;
  const question = ask ? questionOf(ask) : card?.open?.kind === "finished" ? "" : line(card?.open?.text ?? "");
  const show = () => void goTo(thread, ask?.id);
  // (where its words are not known there is no message to lead to, only the chat it was asked in)
  const link = (
    <ChatLink tone="warn" hint={question || undefined} onClick={show}>
      {t("questionInChat")}
    </ChatLink>
  );
  if (card)
    return (
      <TaskShell
        card={card}
        members={members}
        forms={forms}
        ask={ask?.id}
        hint={[`#${card.id} ${card.title}`, question].filter(Boolean).join("\n")}
        who={who}
        where={where}
        link={link}
      >
        <span className="task-title">{card.title}</span>
      </TaskShell>
    );
  return (
    <article className="task-card" data-ask={ask?.id}>
      <div className="task-line two linked">
        <Face name={name} thread={thread} form={name ? forms[name] : undefined} />
        <button type="button" className="task-body" onClick={show}>
          <span className="task-title">{question}</span>
        </button>
        <UnderName who={who} where={where} link={link} />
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

/** When a task is finished and leaves the list, or is handed in and moves up, the rows glide to their new places. */
function useGlide(list: RefObject<HTMLElement | null>, cards: Card[], fresh: Card[]) {
  const seen = useRef(new Map<number, number>());
  const was = useRef(fresh);
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    // (a subtask moves with its parent)
    const rows = [...el.querySelectorAll<HTMLElement>(".task-card[data-task]:not(.child)")];
    const now = new Map(rows.map((r) => [Number(r.dataset.task), r.offsetTop]));
    const before = seen.current;
    seen.current = now;
    const came = fresh.some((c) => before.has(c.id) && !was.current.some((w) => w.id === c.id));
    was.current = fresh;
    const left = cards.some((c) => c.status === "done" && before.has(c.id) && !now.has(c.id));
    if (!(left || came) || reduced()) return;
    for (const row of rows) {
      const y = (before.get(Number(row.dataset.task)) ?? row.offsetTop) - row.offsetTop;
      if (y) animate(row, [{ translate: `0 ${y}px` }, { translate: "none" }], "step", "ease");
    }
  }, [list, cards, fresh]);
}
